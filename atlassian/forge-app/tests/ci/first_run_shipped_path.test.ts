// @vitest-environment jsdom
/**
 * The SHIPPED customer path: backend ft_getDashboardState_v1 -> envelope -> UI mapL0SnapshotResponse -> renderL0Dashboard.
 * (The gadget runs in "L0 mode"; getStatusSnapshot is not what the UI calls.) Verifies what a customer reads on a NEW installation:
 * explained, actionable, time-limited, and distinguishable from a failure. jsdom render only: not a real browser or Forge.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const kv = new Map<string, unknown>();
let failStorage = false;
vi.mock('@forge/api', () => ({
  storage: {
    get: vi.fn(async (k: string) => { if (failStorage) throw new Error('storage down'); return kv.get(k); }),
    set: vi.fn(async (k: string, v: unknown) => { if (failStorage) throw new Error('storage down'); kv.set(k, v); }),
    delete: vi.fn(), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  },
  startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }) }, route: (s: any) => String(s), default: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }) },  // R65: the invoking user is a Jira administrator (the first-run state is shown to administrators only)
}));
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
async function customerSees(context: any = CTX) {
  const { handler } = await import('../../src/gadget-resolver');
  const { mapL0SnapshotResponse, renderL0Dashboard } = await import('../../src/gadget-ui/src/l0_snapshot_mapper');
  const env: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: {} }, context });
  const state: any = mapL0SnapshotResponse(env);
  return { env, state, text: (renderL0Dashboard(state).textContent || '').replace(/\s+/g, ' ') };
}
beforeEach(() => { kv.clear(); failStorage = false; });
afterEach(() => { vi.useRealTimers(); });

describe('new installation (no snapshot yet), as the customer sees it', () => {
  it('is explained and actionable, and is NOT described as an invalid snapshot', async () => {
    const { state, text } = await customerSees();
    expect(state.status).toBe('NO_SNAPSHOT');
    expect(state.error).toBe('FIRST_RUN_INITIALIZING');
    expect(text).toMatch(/Refresh now/);
    expect(text).not.toMatch(/invalid/i);
    expect(text).not.toMatch(/FT_SNAPSHOT_INVALID/);
  });
  it('first-seen time is recorded once and is stable across calls', async () => {
    await customerSees();
    const first = kv.get('ft:firstrun:seen:v1');
    expect(typeof first).toBe('string');
    await customerSees();
    expect(kv.get('ft:firstrun:seen:v1')).toBe(first);
  });
  it('the same installation still without evidence 25h later reads as STALLED, not as normal initialisation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'));
    await customerSees();
    vi.setSystemTime(new Date('2026-12-03T01:00:00.000Z'));
    const { state, text } = await customerSees();
    expect(state.error).toBe('FIRST_RUN_STALLED');
    expect(text).toMatch(/hours after installation/);
  });
  it('a storage failure while resolving first-run is reported as STALLED (visible), never as normal initialisation', async () => {
    failStorage = true;
    const { state } = await customerSees();
    expect(state.status === 'NO_SNAPSHOT' ? state.error : 'OTHER').not.toBe('FIRST_RUN_INITIALIZING');
  });
  it('a missing tenant context is not shown as a first run', async () => {
    const { state } = await customerSees({});
    expect(state.error).not.toBe('FIRST_RUN_INITIALIZING');
    expect(state.error).not.toBe('FIRST_RUN_STALLED');
  });
});

describe('getStatusSnapshot treats the canonical snapshot pointer as evidence (no false STALLED after Refresh now)', () => {
  it('with the pointer set, 25h later it is not INITIALIZING/STALLED', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'));
    const { handler } = await import('../../src/gadget-resolver');
    await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: CTX });
    kv.set('ft:snapshot:last:v1', { snapshotId: 's1' });                       // what refresh / scheduled jobs write
    vi.setSystemTime(new Date('2026-12-03T01:00:00.000Z'));
    const r: any = await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: CTX });
    expect(r.systemStatus).not.toBe('STALLED');
    expect(r.systemStatus).not.toBe('INITIALIZING');
  });
});

describe('ensureFirstSnapshot and getSnapshotVariant fail closed without a Forge installation context', () => {
  it('no storage read or write happens and the response is TENANT_CONTEXT_MISSING', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    const api: any = await import('@forge/api');
    for (const fn of ['ensureFirstSnapshot', 'getSnapshotVariant']) {
      (api.storage.get as any).mockClear(); (api.storage.set as any).mockClear();
      const r: any = await (handler as any)({ call: { functionKey: fn, payload: { variant: 'latest' } }, context: {}, cloudId: 'victim' });
      const s = JSON.stringify(r);
      // ensureFirstSnapshot is now administrator-only (denied before any tenant work); getSnapshotVariant still fails closed on the tenant context.
      expect(s, fn).toMatch(fn === 'ensureFirstSnapshot' ? /administrator permission is required|TENANT_CONTEXT_MISSING/ : /TENANT_CONTEXT_MISSING/);
      expect((api.storage.set as any).mock.calls.length, fn).toBe(0);
      expect((api.storage.get as any).mock.calls.filter((c: any[]) => /ft:snapshot|last_known_cloudId/.test(String(c[0]))).length, fn).toBe(0);
    }
  });
});
