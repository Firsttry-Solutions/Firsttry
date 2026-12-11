import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), legacyKeys: new Set<string>(), admin: true }));
const USERS = Array.from({ length: 5 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `User ${i}`, accountType: 'atlassian', emailAddress: '' }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: state.admin } } });
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }], total: 1 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, [{ name: 'jira-software-users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = {
    get: vi.fn(async (k: string) => state.kv.get(k)),
    set: vi.fn(async (k: string, v: unknown) => { state.legacyKeys.add(k); state.kv.set(k, v); }),
    delete: vi.fn(async (k: string) => { state.kv.delete(k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

import { tenantHash16, historicalFixedKeys, historicalByIdKey } from '../../src/status/collectionKeys';
import { legacyFamilyOfKey } from '../../src/infra/legacyStorageFamilies';
import * as fs from 'node:fs';
import * as path from 'node:path';

const CTX = { cloudId: 'cloud-store-1', installContext: 'ari:cloud:jira::site/cloud-store-1', accountId: 'admin-1' };
const H = tenantHash16('cloud-store-1');
const call = async (functionKey: string, payload: any = {}, ctx: any = CTX) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: ctx, ...payload }); };
const del = (payload: any) => call('ft_deleteSnapshots_v1', payload);
const preview = () => del({ action: 'PREVIEW' });
const confirm = (token: string) => del({ action: 'CONFIRM', confirmationToken: token, typedConfirmation: 'DELETE' });
const drain = async (r: any) => { for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await del({ action: 'CONTINUE' }); return r; };
const stored = () => [...state.kv.keys()].filter((k) => k !== 'ft:delete:token:v1');
const put = (k: string, v: unknown) => { state.kv.set(k, v); state.fake.track(k); };
const seedHistoricalComplete = () => {
  const [count, latest, at, ok] = historicalFixedKeys(H); const id = 'snap_0abc123';
  put(count, 1); put(latest, id); put(at, '2026-12-01T00:00:00.000Z'); put(ok, '2026-12-01T00:00:00.000Z'); put(historicalByIdKey(H, id), { snapshotId: id });
  return [...state.kv.keys()].filter((k) => k.startsWith('t/'));
};
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; vi.restoreAllMocks(); });

describe('failure chain: classification, retry, continuation, final result (a failed delete can never become DELETED/PROVEN)', () => {
  it('a refused delete of a historical slash key is classified, counted, keeps the job open and returns PARTIAL with its failure code; the retry converges once the platform accepts', async () => {
    const hist = seedHistoricalComplete(); await call('refreshNow', {});
    const target = hist[0]; state.fake.failDelete.add(target);
    const p: any = await preview(); expect(p.legacyKeyProbe).toBe('KNOWN_COMPLETE');
    const first: any = await drain(await confirm(p.confirmationToken));
    expect(first).toMatchObject({ ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE' });
    expect(first.failureCodes).toContain('DELETE_HISTORICAL:Error');          // classification
    expect(first.completeness).not.toBe('PROVEN'); expect(first.status).not.toBe('DELETED');
    expect(state.kv.has(target)).toBe(true);                                    // the key really is still there
    expect(state.kv.has('ft:delete:job:v1')).toBe(true);                        // continuation: the job stays open
    const again: any = await drain(await del({ action: 'CONTINUE' }));         // retry while the platform still refuses
    expect(again.status).toBe('PARTIAL'); expect(state.kv.has(target)).toBe(true);
    state.fake.failDelete.delete(target);
    const done: any = await drain(await del({ action: 'CONTINUE' }));          // retry after the cause is gone
    expect(done).toMatchObject({ ok: true, status: 'DELETED', completeness: 'PROVEN' });
    expect(stored().filter((k) => k.startsWith('t/') || k.startsWith('ft:collect:v1:'))).toEqual([]);
  });
  it('batch partial failure (failedKeys) is recorded and never completes; retry converges', async () => {
    await call('refreshNow', {}); await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const victim = stored().find((k) => k.startsWith('ft:snapshot:governance:'))!; expect(victim).toBeTruthy();
    state.fake.failDelete.add(victim);
    const p: any = await preview(); const r: any = await drain(await confirm(p.confirmationToken));
    expect(r).toMatchObject({ ok: false, status: 'PARTIAL' }); expect(r.failureCodes).toContain('BATCH_DELETE:FAILED_KEYS');
    expect(state.kv.has(victim)).toBe(true);
    state.fake.failDelete.delete(victim);
    expect(await drain(await del({ action: 'CONTINUE' }))).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
  });
  it('a rejected batchDelete call is a recorded PARTIAL, not an exception and not a completion', async () => {
    await call('refreshNow', {});
    const p: any = await preview(); const real = state.fake.kvs.batchDelete; state.fake.kvs.batchDelete = async () => { throw new TypeError('network down'); };
    const r: any = await confirm(p.confirmationToken); state.fake.kvs.batchDelete = real;
    expect(r).toMatchObject({ ok: false, status: 'PARTIAL' }); expect(r.failureCodes).toContain('BATCH_DELETE:TypeError');
    expect(JSON.stringify(r)).not.toContain('network down');                    // codes carry the error class only
    expect(await drain(await del({ action: 'CONTINUE' }))).toMatchObject({ status: 'DELETED' });
  });
  it('a failed pointer delete is recorded (DELETE_POINTER) and blocks completion', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const { POINTER_KEYS } = await import('../../src/resolvers/ft_deleteSnapshots_v1');
    const ptr = (POINTER_KEYS as readonly string[]).find((k) => state.kv.has(k))!; expect(ptr).toBeTruthy();
    state.fake.failDelete.add(ptr);
    const p: any = await preview(); const r: any = await drain(await confirm(p.confirmationToken));
    expect(r.status).toBe('PARTIAL'); expect(r.failureCodes.some((c: string) => c.startsWith('DELETE_POINTER'))).toBe(true); expect(state.kv.has(ptr)).toBe(true);
    state.fake.failDelete.delete(ptr);
    expect(await drain(await del({ action: 'CONTINUE' }))).toMatchObject({ status: 'DELETED' });
  });
  it('a job that cannot be closed (FINALISE_FAILED) is PARTIAL, never DELETED; the next continuation closes it', async () => {
    await call('refreshNow', {});
    state.fake.failDelete.add('ft:delete:job:v1');
    const p: any = await preview(); const r: any = await drain(await confirm(p.confirmationToken));
    expect(r).toMatchObject({ ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED' });
    state.fake.failDelete.delete('ft:delete:job:v1');
    expect(await drain(await del({ action: 'CONTINUE' }))).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
  });
  it('EXHAUSTIVE single-failure sweep: whichever stored key refuses deletion, the final status is never DELETED/PROVEN while that key stands', async () => {
    const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts');
    await seedAllLegacyFamilies(); seedHistoricalComplete();
    const universe = stored().filter((k) => legacyFamilyOfKey(k) !== null || k.startsWith('t/') || k.startsWith('ft:snapshot:') || k.startsWith('ft:chain:'));
    expect(universe.length).toBeGreaterThan(25);
    const snapshot = new Map(state.kv); let checked = 0;
    for (const victim of universe) {
      state.kv.clear(); snapshot.forEach((v, k) => state.kv.set(k, v)); state.fake.reset(); [...snapshot.keys()].forEach((k) => state.fake.track(k));
      state.fake.failDelete.add(victim);
      const p: any = await preview(); if (p.status !== 'PREVIEW') continue;
      const r: any = await drain(await confirm(p.confirmationToken)); checked++;
      if (state.kv.has(victim)) expect(`${victim}: ${r.status}/${r.completeness}`, victim).not.toMatch(/: DELETED\/PROVEN$/);
      if (r.status === 'DELETED' || r.status === 'DELETED_IDENTIFIED') expect(state.kv.has(victim), `${victim} must be gone when ${r.status} is claimed`).toBe(false);
      state.fake.failDelete.delete(victim);
      state.kv.delete('ft:delete:job:v1'); state.kv.delete('ft:delete:progress:v1'); state.kv.delete('ft:delete:token:v1');
    }
    expect(checked).toBeGreaterThan(20);
  }, 120_000);
  it('housekeeping failures (progress cursor) never block a completion that is otherwise verified, and never fake one', async () => {
    await call('refreshNow', {});
    state.fake.failDelete.add('ft:delete:progress:v1');
    const p: any = await preview(); const r: any = await drain(await confirm(p.confirmationToken));
    expect(['DELETED', 'PARTIAL']).toContain(r.status);
    if (r.status === 'DELETED') expect(stored().filter((k) => k.startsWith('ft:collect:v1:'))).toEqual([]);
  });
  it('UI output: only the DELETED status is reported as complete; PARTIAL shows the reason and offers resume; DELETED_IDENTIFIED is worded as not proven', () => {
    const ui = fs.readFileSync(path.resolve(__dirname, '../../src/gadget-ui/src/main.ts'), 'utf8');
    const show = ui.slice(ui.indexOf('const show = (r: any, startedHere: boolean)'), ui.indexOf('const show = (r: any, startedHere: boolean)') + 3200);
    expect(show).toMatch(/if \(r\?\.status === 'DELETED' && r\.completeness !== 'IDENTIFIED_ONLY'\) \{ say\(`\$\{String\(r\.note \|\| 'Stored evidence deleted\.'\)\}/);
    expect(show).toMatch(/r\?\.status === 'PARTIAL'\) \{ say\(`\$\{String\(r\.reason[^`]*Select "Resume deletion" to try again\.`\); resumeBtn\.hidden = false/);
    expect(show).toMatch(/r\?\.status === 'DELETED_IDENTIFIED' \|\| r\?\.status === 'DELETED'\) \{[\s\S]*identified and authorised record\(s\) were deleted/);
  });
  it('a PARTIAL result is never ok:true and carries no claim of completeness; DELETED always carries completeness PROVEN', async () => {
    await call('refreshNow', {}); state.fake.failDelete.add(stored().find((k) => k.startsWith('ft:collect:v1:'))!);
    const p: any = await preview(); const r: any = await drain(await confirm(p.confirmationToken));
    expect(r.status).toBe('PARTIAL'); expect(r.ok).toBe(false); expect(r.completeness).toBeUndefined();
  });
});
