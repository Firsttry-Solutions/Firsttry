// @vitest-environment jsdom
/**
 * The REAL gadget (main.ts, real safeInvoke) driven against the REAL deletion resolver on an in-memory KVS. A second "tab" is a direct client of the
 * same resolver. Every test asserts the actual storage state, not only the text on screen. Local reproduction only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const FIRST_RUN = {
  envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE',
  error: { code: 'FT_SNAPSHOT_INVALID', message: 'x', details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING', reason: 'No evidence snapshot has been collected yet.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};
const h = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>(), actions: [] as string[], handler: null as any }));
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  h.fake = createFakeKvs(() => ({ get: async (k: string) => h.backing.get(k), set: async (k: string, v: unknown) => { h.backing.set(k, v); }, delete: async (k: string) => { h.backing.delete(k); } }));
  return { kvs: h.fake.kvs, default: h.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: h.fake.Filter, FilterConditions: h.fake.FilterConditions };
});
vi.mock('@forge/api', () => ({ storage: { get: async (k: string) => h.legacy.get(k), set: async (k: string, v: unknown) => { h.legacy.set(k, v); }, delete: async (k: string) => { h.legacy.delete(k); } } }));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string, payload: any) => {
    if (resolver === 'ft_deleteSnapshots_v1') { h.actions.push(payload?.action); return h.handler({ payload, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' } }); }
    return resolver === 'ft_getDashboardState_v1' ? FIRST_RUN : { ok: true };
  }),
  view: { getContext: vi.fn(async () => ({})) },
  requestJira: vi.fn(),
}));

import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { handler, DELETE_JOB_KEY, DELETE_TOKEN_KEY, revokeDeletionConfirmation } from '../../src/resolvers/ft_deleteSnapshots_v1';
h.handler = handler;

const key = (n: number) => `${SNAPSHOT_KEY_PREFIX}${1_800_000_000_000 + n}`;
const put = (k: string, v: unknown = { v: 1 }) => { h.backing.set(k, v); h.fake.track(k); };
const state = () => JSON.stringify([...h.backing.entries()].filter(([k]) => k !== DELETE_TOKEN_KEY && !k.startsWith('ft:scan:lock') && !k.startsWith('__entity__:ftlock')).sort(([a], [b]) => a.localeCompare(b)));
const el = (id: string) => document.getElementById(id) as any;
const status = () => (el('ft-delete-status')?.textContent || '').replace(/\s+/g, ' ');
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const click = async (id: string) => { el(id).click(); await wait(250); };
async function boot() {
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  for (let i = 0; i < 60; i++) { await wait(25); if (el('ft-delete-preview-btn')) break; }
  await wait(100);
}
const seed = (n: number) => { for (let i = 0; i < n; i++) put(key(i)); put('ft:snapshot:last:v1', { snapshotId: key(0) }); put('ft:unrelated:setting', { keep: true }); };

beforeEach(() => { h.backing.clear(); h.legacy.clear(); h.fake.reset(); h.actions.length = 0; });

describe('real gadget + real resolver', () => {
  it('tab A reviews; tab B reviews (replacing the confirmation); tab A confirms: refused on screen AND nothing deleted, no job', async () => {
    seed(4); await boot();
    await click('ft-delete-preview-btn');                                  // tab A
    const b: any = await handler({ payload: { action: 'PREVIEW' }, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' } });   // tab B
    expect(b.status).toBe('PREVIEW');
    const before = state();
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(status()).toMatch(/does not match|expired|already used/i);
    expect(state()).toBe(before); expect(h.backing.has(DELETE_JOB_KEY)).toBe(false);
    expect(h.actions).toEqual(['PREVIEW', 'CONFIRM']);
  });
  it('tab A reviews; a collection in tab B changes the dataset; tab A confirms: refused on screen AND nothing deleted', async () => {
    seed(4); await boot();
    await click('ft-delete-preview-btn');
    put(key(99)); put('ft:snapshot:last:v1', { snapshotId: key(99) }); await revokeDeletionConfirmation();   // what a collection does
    const before = state();
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(status()).toMatch(/changed|expired|already used|does not match/i);
    expect(state()).toBe(before); expect(h.backing.has(DELETE_JOB_KEY)).toBe(false);
  });
  it('the same refusal holds when the dataset changed WITHOUT a revocation (the fingerprint alone must catch it)', async () => {
    seed(4); await boot();
    await click('ft-delete-preview-btn');
    put(key(98));
    const before = state();
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(status()).toMatch(/changed after the preview/i);
    expect(state()).toBe(before); expect(h.backing.has(DELETE_JOB_KEY)).toBe(false);
  });
  it('an expired confirmation: refused on screen and nothing deleted', async () => {
    seed(4); await boot(); await click('ft-delete-preview-btn');
    const rec: any = h.backing.get(DELETE_TOKEN_KEY); h.backing.set(DELETE_TOKEN_KEY, { ...rec, expiresAtMs: Date.now() - 1 });
    const before = state();
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn');
    expect(status()).toMatch(/expired|already used|does not match/i); expect(state()).toBe(before);
  });
  it('a valid review and confirmation deletes exactly the snapshot data, keeps unrelated settings, and the screen says so', async () => {
    seed(4); await boot(); await click('ft-delete-preview-btn');
    el('ft-delete-confirm-input').value = 'DELETE'; await click('ft-delete-confirm-btn'); await wait(300);
    expect(status()).toMatch(/Reload this page/i);
    expect([...h.backing.keys()].filter((k) => k !== DELETE_TOKEN_KEY)).toEqual(['ft:unrelated:setting']);
    expect(h.backing.has(DELETE_JOB_KEY)).toBe(false);
  });
  it('a job opened earlier is resumed ONLY by the explicit button: Review shows it, nothing is deleted until Resume deletion is clicked, and no CONFIRM is ever sent', async () => {
    seed(260);
    const t: any = await handler({ payload: { action: 'PREVIEW' }, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' } });
    const c: any = await handler({ payload: { action: 'CONFIRM', confirmationToken: t.confirmationToken, typedConfirmation: 'DELETE' }, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' } });
    expect(c.status).toBe('IN_PROGRESS');
    await boot();                                                          // a fresh page load
    const beforeReview = state();
    await click('ft-delete-preview-btn');
    expect(status()).toMatch(/already in progress/i);
    expect(state()).toBe(beforeReview);                                    // reviewing deleted nothing
    expect(el('ft-delete-confirm-btn').hidden).toBe(true);
    await click('ft-delete-resume-btn'); await wait(500);
    expect(status()).toMatch(/Reload this page/i);
    expect([...h.backing.keys()].filter((k) => k !== DELETE_TOKEN_KEY)).toEqual(['ft:unrelated:setting']);
    expect(h.actions).not.toContain('CONFIRM');
  });
});
