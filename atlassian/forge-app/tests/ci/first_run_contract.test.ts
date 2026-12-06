/**
 * INITIALIZING is a genuine first-run condition (new install, no evidence yet). Contract:
 *  - it is explained (reason text with the action to take);
 *  - it cannot persist forever: after 24h with no evidence it is reported as STALLED;
 *  - a FAILURE is never reported as INITIALIZING (distinguishable);
 *  - evidence completeness is never inferred when no evidence exists.
 * Backend behaviour only: not a browser or Forge verification.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { classifyFirstRun, FIRST_RUN_STALL_AFTER_HOURS } from '../../src/status/firstRunPhase';

const kv = new Map<string, unknown>();
let failStorage = false;
vi.mock('@forge/api', () => ({
  storage: {
    get: vi.fn(async (k: string) => { if (failStorage) throw new Error('storage down'); return kv.get(k); }),
    set: vi.fn(async (k: string, v: unknown) => { if (failStorage) throw new Error('storage down'); kv.set(k, v); }),
    delete: vi.fn(), list: vi.fn(async function* () {}), query: vi.fn(),
  }, api: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }) }, route: (s: any) => String(s), default: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }) },  // R65: the evidence-bearing reads serve administrators only, so the invoking user here is a Jira administrator
}));
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const call = async () => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: CTX }); };

beforeEach(() => { kv.clear(); failStorage = false; });
afterEach(() => { vi.useRealTimers(); });

describe('classifyFirstRun (pure)', () => {
  const T0 = Date.parse('2026-12-02T00:00:00.000Z');
  const seen = '2026-12-02T00:00:00.000Z';
  it('no evidence + recent: INITIALIZING with an actionable reason', () => {
    const r = classifyFirstRun({}, seen, T0 + 3_600_000)!;
    expect(r.phase).toBe('INITIALIZING'); expect(r.reason).toMatch(/Refresh now/);
  });
  it('exact 24h boundary: just under is INITIALIZING, at 24h it is STALLED', () => {
    expect(classifyFirstRun({}, seen, T0 + FIRST_RUN_STALL_AFTER_HOURS * 3_600_000 - 1)!.phase).toBe('INITIALIZING');
    expect(classifyFirstRun({}, seen, T0 + FIRST_RUN_STALL_AFTER_HOURS * 3_600_000)!.phase).toBe('STALLED');
  });
  it('evidence exists (success or stored snapshot): nothing to report', () => {
    expect(classifyFirstRun({ lastSuccessIso: seen }, seen, T0 + 1e9)).toBeNull();
    expect(classifyFirstRun({ lastSnapshotIso: seen }, seen, T0 + 1e9)).toBeNull();
  });
  it('unparseable or missing first-seen time is STALLED, never INITIALIZING', () => {
    for (const bad of [null, undefined, '', 'yesterday', '2026-12-02']) expect(classifyFirstRun({}, bad as any, T0)!.phase).toBe('STALLED');
    expect(classifyFirstRun({}, seen, NaN)!.phase).toBe('STALLED');
  });
});

describe('getStatusSnapshot first-run behaviour', () => {
  it('first load: INITIALIZING, explained, no evidence claimed, not fresh', async () => {
    const r = await call();
    expect(r.systemStatus).toBe('INITIALIZING');
    expect(r.degradedReason).toMatch(/Refresh now/);
    expect(r.snapshots.retainedCount).toBe(0);
    expect(r.export.jsonReady).toBe(false);
    expect(r.freshnessStatus).toBe('STALE');
  });
  it('the same installation with still no evidence 25h later is STALLED (cannot conceal a stalled first run)', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'));
    await call();                                   // first load writes the on-load snapshot
    vi.setSystemTime(new Date('2026-12-03T01:00:00.000Z'));
    const r = await call();
    expect(r.systemStatus).toBe('STALLED');
    expect(r.completenessStatus).toBe('STALLED');
    expect(r.degradedReason).toMatch(/hours after installation/);
  });
  it('a storage failure is reported as ERROR with its own reason, never as INITIALIZING', async () => {
    failStorage = true;
    const r = await call();
    expect(r.health).toBe('ERROR');
    expect(r.systemStatus).toBe('ERROR');
    expect(r.completenessStatus).toBe('ERROR');
    expect(r.degradedReason).toMatch(/storage down|SNAPSHOT|tenant|failed/i);
  });
  it('a missing tenant context is ERROR, never INITIALIZING', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    const r: any = await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: {} });
    expect(r.systemStatus).toBe('ERROR');
    expect(r.tenantAri).toBe('TENANT_CONTEXT_MISSING');
  });
});
