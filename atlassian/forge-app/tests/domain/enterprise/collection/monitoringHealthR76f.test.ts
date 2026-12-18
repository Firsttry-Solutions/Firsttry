/** R76f monitoring health model: every explicit state, unresolved conditions never aged out, status-write dedupe. Pure. */
import { describe, it, expect } from 'vitest';
import { buildMonitoringHealth, MONITORING_HEALTH_STATES, LICENCE_UNKNOWN_CODE, type MonitoringHealthInput } from '../../../../src/domain/enterprise/collection/monitoringHealth';
import { foldStatus, FAILURE_COALESCE_MS, healthConditionsOf, monitoringView, readPumpStatus, noteLicenceContext, clearLicenceContext, PUMP_STATUS_KEY, LICENCE_CONTEXT_STEP } from '../../../../src/infra/enterprise/pumpStatus';
import { DEFAULT_FLAGS } from '../../../../src/domain/enterprise/collection/controlFlags';

const NOW = Date.UTC(2026, 11, 8, 12); const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const OK_SCHED = { state: 'OK', lastSuccessAtUtc: iso(NOW - 3_600_000), nextExpectedSlotUtc: iso(NOW + DAY), consecutiveFailures: 0 };
const base: MonitoringHealthInput = { nowMs: NOW, scheduleEnabled: true, collectionEnabled: true, everOptedIn: true, licence: 'ENTITLED', scheduler: OK_SCHED, evidenceStale: false, conditions: [] };
const h = (o: Partial<MonitoringHealthInput>) => buildMonitoringHealth({ ...base, ...o });
const cond = (code: string, step = 'E.evaluateExceptions', o = {}) => ({ step, code, count: 3, firstSeenUtc: iso(NOW - 5 * DAY), lastSeenUtc: iso(NOW - 3 * DAY), essential: false, ...o });

describe('state table', () => {
  const rows: Array<[string, Partial<MonitoringHealthInput>, string]> = [
    ['switched off after being on', { scheduleEnabled: false, scheduler: null }, 'DISABLED'],
    ['collection kill switch on', { collectionEnabled: false }, 'DISABLED'],
    ['never opted in', { scheduleEnabled: false, everOptedIn: false, scheduler: null }, 'NEVER_OPTED_IN'],
    ['licence inactive', { licence: 'INACTIVE' }, 'UNLICENSED'], ['licence expired', { licence: 'EXPIRED' }, 'UNLICENSED'], ['never licensed', { licence: 'NEVER_LICENSED' }, 'UNLICENSED'],
    ['licence stale', { licence: 'STALE' }, 'LICENCE_UNAVAILABLE'], ['licence malformed', { licence: 'MALFORMED' }, 'LICENCE_UNAVAILABLE'], ['licence unavailable', { licence: 'UNAVAILABLE' }, 'LICENCE_UNAVAILABLE'],
    ['scheduled licence context unresolved (even if the admin context is licensed)', { conditions: [cond(LICENCE_UNKNOWN_CODE, LICENCE_CONTEXT_STEP)] }, 'LICENCE_UNAVAILABLE'],
    ['scheduler failing', { scheduler: { ...OK_SCHED, state: 'FAILING', consecutiveFailures: 2 } }, 'FAILING'], ['breaker open', { scheduler: { ...OK_SCHED, state: 'BREAKER_OPEN' } }, 'FAILING'], ['ledger invalid', { scheduler: { ...OK_SCHED, state: 'LEDGER_INVALID' } }, 'FAILING'],
    ['unresolved step failure', { conditions: [cond('HISTORY_RECONCILE_FAILED')] }, 'FAILING'],
    ['overdue', { scheduler: { ...OK_SCHED, state: 'OVERDUE' } }, 'OVERDUE'],
    ['stale signal from coverage', { evidenceStale: true }, 'STALE'],
    ['stale by age (last success older than the freshness rule)', { scheduler: { ...OK_SCHED, lastSuccessAtUtc: iso(NOW - 8 * DAY) } }, 'STALE'],
    ['partial', { scheduler: { ...OK_SCHED, state: 'PARTIAL' } }, 'PARTIAL'],
    ['awaiting first run', { scheduler: { state: 'NEVER_RUN', lastSuccessAtUtc: null, nextExpectedSlotUtc: iso(NOW + DAY), consecutiveFailures: 0 } }, 'AWAITING_FIRST_RUN'],
    ['no records yet and one missed slot is not a failure', { ledgerRecordCount: 0, scheduler: { state: 'FAILING', lastSuccessAtUtc: null, nextExpectedSlotUtc: null, consecutiveFailures: 1 } }, 'AWAITING_FIRST_RUN'],
    ['no records but several missed slots is still FAILING (pump not running)', { ledgerRecordCount: 0, scheduler: { state: 'FAILING', lastSuccessAtUtc: null, nextExpectedSlotUtc: null, consecutiveFailures: 3 } }, 'FAILING'],
    ['healthy', {}, 'HEALTHY'],
  ];
  for (const [name, o, want] of rows) it(`${name} -> ${want}`, () => { const r = h(o); expect(r.state).toBe(want); expect(r.healthy).toBe(want === 'HEALTHY'); expect(r.nextAction.length).toBeGreaterThan(10); if (want !== 'HEALTHY' && want !== 'AWAITING_FIRST_RUN') expect(r.blockageReason, 'blockage reason is stated').toBeTruthy(); });
  it('every declared state is produced by at least one row (negative control against a dead state)', () => { const got = new Set(rows.map(([, o]) => h(o).state)); for (const s of MONITORING_HEALTH_STATES) expect(got.has(s), s).toBe(true); });
  it('latest successful collection, next expected slot and blockage are exposed', () => { const r = h({ licence: 'EXPIRED' }); expect(r).toMatchObject({ lastSuccessfulCollectionAtUtc: OK_SCHED.lastSuccessAtUtc, nextExpectedSlotUtc: OK_SCHED.nextExpectedSlotUtc, blockageCode: 'LICENCE_EXPIRED' }); });
});

describe('an unresolved condition is never healthy, however old', () => {
  it('a 5-day-old error (first seen 5 days ago, last seen 3 days ago) is FAILING, not healthy', () => { const r = h({ conditions: [cond('SOME_ERROR')] }); expect(r.state).toBe('FAILING'); expect(r.healthy).toBe(false); expect(r.conditions[0]).toMatchObject({ unresolved: true, count: 3, firstSeenUtc: iso(NOW - 5 * DAY), lastSeenUtc: iso(NOW - 3 * DAY) }); });
  it('conditions stay visible even while monitoring is switched off', () => { expect(h({ scheduleEnabled: false, conditions: [cond(LICENCE_UNKNOWN_CODE, LICENCE_CONTEXT_STEP)] }).conditions).toHaveLength(1); });
  it('monitoringView does not age out the licence-context condition (the old 2-day fade rendered it OK)', () => {
    const rec = { v: 1 as const, updatedAtUtc: iso(NOW - 10 * DAY), deferred: [], steps: { [LICENCE_CONTEXT_STEP]: { code: LICENCE_UNKNOWN_CODE, count: 4, firstFailedAtUtc: iso(NOW - 10 * DAY), lastFailedAtUtc: iso(NOW - 3 * DAY), lastSuccessAtUtc: null, cursor: null } } };
    const v = monitoringView({ ...DEFAULT_FLAGS, scheduleEnabled: true } as never, rec, NOW);
    expect(v.steps[0]).toMatchObject({ state: 'FAILING', code: LICENCE_UNKNOWN_CODE, failures: 4, firstFailedAtUtc: iso(NOW - 10 * DAY) });
    expect(healthConditionsOf(rec)[0]).toMatchObject({ code: LICENCE_UNKNOWN_CODE, count: 4, firstSeenUtc: iso(NOW - 10 * DAY) });
    expect(buildMonitoringHealth({ ...base, conditions: healthConditionsOf(rec) }).state).toBe('LICENCE_UNAVAILABLE');
  });
});

describe('status write dedupe keeps firstSeen / lastSeen / count and never hides a failure', () => {
  const blank = { v: 1 as const, updatedAtUtc: iso(0), deferred: [], steps: {} };
  const fail = (code = 'X_FAILED') => [{ step: 'E.evaluateExceptions', status: 'FAILED' as const, detail: code, code }];
  it('a first failure writes; the same failure within the window is coalesced (no write) and stays recorded; after the window it is recorded again with the count raised and firstSeen kept', () => {
    const a = foldStatus(blank, fail(), iso(NOW), {}, []); expect(a.changed).toBe(true);
    const b = foldStatus(a.next, fail(), iso(NOW + 3_600_000), {}, []); expect(b.changed, 'bounded write cost').toBe(false); expect(b.next.steps['E.evaluateExceptions']).toMatchObject({ code: 'X_FAILED', count: 1, firstFailedAtUtc: iso(NOW) });
    const c = foldStatus(a.next, fail(), iso(NOW + FAILURE_COALESCE_MS + 1), {}, []); expect(c.changed).toBe(true); expect(c.next.steps['E.evaluateExceptions']).toMatchObject({ count: 2, firstFailedAtUtc: iso(NOW), lastFailedAtUtc: iso(NOW + FAILURE_COALESCE_MS + 1) });
  });
  it('a DIFFERENT code, and a recovery, always write at once', () => {
    const a = foldStatus(blank, fail(), iso(NOW), {}, []);
    expect(foldStatus(a.next, fail('Y_FAILED'), iso(NOW + 1000), {}, []).changed).toBe(true);
    const ok = foldStatus(a.next, [{ step: 'E.evaluateExceptions', status: 'DONE', detail: 'ok' }], iso(NOW + 1000), {}, []); expect(ok.changed).toBe(true); expect(ok.next.steps['E.evaluateExceptions']).toMatchObject({ code: null, count: 0 });
  });
});

describe('licence-context condition: daily write bound, never aged out, recovered only by a licence seen', () => {
  const mem = () => { const m = new Map<string, unknown>(); let writes = 0; return { kv: { get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => { writes++; m.set(k, v); }, delete: async (k: string) => { m.delete(k); } } as never, writes: () => writes, m }; };
  it('writes at most once per UTC day, keeps firstSeen across many days, and clears only on recovery (one read, no write when nothing is recorded)', async () => {
    const s = mem();
    expect(await clearLicenceContext(s.kv, NOW)).toBe('NONE'); expect(s.writes(), 'a healthy pump writes nothing').toBe(0);
    expect(await noteLicenceContext(s.kv, NOW)).toBe('RECORDED'); expect(await noteLicenceContext(s.kv, NOW + 3_600_000)).toBe('UNCHANGED'); expect(s.writes()).toBe(1);
    expect(await noteLicenceContext(s.kv, NOW + 10 * DAY)).toBe('RECORDED');
    const rec = await readPumpStatus(s.kv); expect(rec.steps[LICENCE_CONTEXT_STEP]).toMatchObject({ code: LICENCE_UNKNOWN_CODE, count: 2, firstFailedAtUtc: iso(NOW) });
    expect(await clearLicenceContext(s.kv, NOW + 11 * DAY)).toBe('RECOVERED'); expect((await readPumpStatus(s.kv)).steps[LICENCE_CONTEXT_STEP]).toMatchObject({ code: null, count: 0 });
    expect(await clearLicenceContext(s.kv, NOW + 12 * DAY)).toBe('NONE'); expect(PUMP_STATUS_KEY).toBeTruthy();
  });
});
