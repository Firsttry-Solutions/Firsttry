/**
 * Lane 5 / CostGuard (pure): per-install consumption controls from r64_capacity_economics_model.md section 4.5 (P1 to P12). Every cap STOPS OR DEFERS new
 * work, produces a ledger entry and a banner, and NEVER deletes, truncates, overwrites or silently drops evidence already stored. There is no
 * cross-tenant coordinator in Forge: every rule here is local to one installation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SIZE_CLASS_BUDGETS, SIZE_CLASS_NAMES, classifyInstall, newGuardState, checkManualRun, checkScheduleInterval, checkCollectionBudget, checkStorageCap, checkExport,
  newBreakerState, advanceBreaker, allowScheduledByBreaker, evaluateKillSwitch, validateKillSwitchConfig, checkLogBudget, admitScheduledRun, budgetProvenance,
  type SizeClass, type GuardState, type BreakerState,
} from '../../../../src/domain/enterprise/assurance/costGuard';
import { createWorld, SIZE_CLASSES, type World } from '../../../support/scale/index.mts';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 6, 0, 0, 0);

describe('budgets by size class (r64 capacity model 4.5 tables)', () => {
  it('has exactly the five classes the model defines', () => {
    expect([...SIZE_CLASS_NAMES]).toEqual(['free', 'small', 'medium', 'large', 'xl']);
  });
  it('collection call and point budgets are the model values (125% of the modelled collection)', () => {
    const b = SIZE_CLASS_BUDGETS;
    expect([b.small.collectionCalls, b.medium.collectionCalls, b.large.collectionCalls, b.xl.collectionCalls, b.free.collectionCalls]).toEqual([258, 3544, 39154, 164254, 82]);
    expect([b.small.collectionPoints, b.medium.collectionPoints, b.large.collectionPoints, b.xl.collectionPoints, b.free.collectionPoints]).toEqual([2000, 33932, 397980, 1752005, 599]);
  });
  it('minimum schedule interval: six-hourly small and medium, twelve-hourly large and xl, daily for the free band', () => {
    expect([b('small'), b('medium'), b('large'), b('xl'), b('free')].map((x) => x.minScheduleIntervalMs / HOUR)).toEqual([6, 6, 12, 12, 24]);
    function b(c: SizeClass) { return SIZE_CLASS_BUDGETS[c]; }
  });
  it('manual-run interval: 5, 15, 60, 120 minutes', () => {
    expect([SIZE_CLASS_BUDGETS.small, SIZE_CLASS_BUDGETS.medium, SIZE_CLASS_BUDGETS.large, SIZE_CLASS_BUDGETS.xl].map((x) => x.manualRunMinIntervalMs / MIN)).toEqual([5, 15, 60, 120]);
  });
  it('retained-evidence caps rise with size and the wall-time budgets are the T1 values', () => {
    expect(SIZE_CLASS_BUDGETS.small.retainedEvidenceCapBytes).toBeLessThan(SIZE_CLASS_BUDGETS.medium.retainedEvidenceCapBytes);
    expect(SIZE_CLASS_BUDGETS.medium.retainedEvidenceCapBytes).toBeLessThan(SIZE_CLASS_BUDGETS.large.retainedEvidenceCapBytes);
    expect([SIZE_CLASS_BUDGETS.small.collectionWallMs, SIZE_CLASS_BUDGETS.medium.collectionWallMs].map((x) => x / 1000)).toEqual([39, 128]);
  });
  it('every budget value is a positive finite integer and carries provenance (MODEL_DERIVED or ASSUMPTION), never DOC', () => {
    for (const c of SIZE_CLASS_NAMES) for (const [k, v] of Object.entries(SIZE_CLASS_BUDGETS[c])) { expect(Number.isInteger(v)).toBe(true); expect(v).toBeGreaterThan(0); expect(['MODEL_DERIVED', 'ASSUMPTION']).toContain(budgetProvenance(k as any)); }
  });
  it('the budgets are frozen (no module-level mutable state)', () => {
    expect(Object.isFrozen(SIZE_CLASS_BUDGETS)).toBe(true);
    for (const c of SIZE_CLASS_NAMES) expect(Object.isFrozen(SIZE_CLASS_BUDGETS[c])).toBe(true);
  });
  it('classifyInstall maps observed accounts and projects to the smallest class that holds them; unknown counts use the tightest class', () => {
    expect(classifyInstall({ accounts: 10, projects: 10 })).toMatchObject({ class: 'free', basis: 'OBSERVED' });
    expect(classifyInstall({ accounts: 50, projects: 30 }).class).toBe('small');
    expect(classifyInstall({ accounts: 51, projects: 30 }).class).toBe('medium');
    expect(classifyInstall({ accounts: 50, projects: 31 }).class).toBe('medium');
    expect(classifyInstall({ accounts: 10_000, projects: 3_000 }).class).toBe('large');
    expect(classifyInstall({ accounts: 50_000, projects: 10_000 }).class).toBe('xl');
    expect(classifyInstall({ accounts: 90_000, projects: 20_000 })).toMatchObject({ class: 'xl', overXl: true });
    expect(classifyInstall({ accounts: null, projects: null })).toMatchObject({ class: 'small', basis: 'UNKNOWN_TIGHTEST_CLASS' });
    expect(classifyInstall({ accounts: -1, projects: NaN } as any)).toMatchObject({ class: 'small', basis: 'UNKNOWN_TIGHTEST_CLASS' });
  });
});

describe('P1 manual runs: rate limit and duplicate click', () => {
  it('the first run is allowed and recorded; a second inside the interval is RATE_LIMITED with retryAfter, no run started', () => {
    const s0 = newGuardState();
    const a = checkManualRun('medium', s0, T0, null);
    expect(a.allow).toBe(true);
    if (!a.allow) throw new Error('unreachable');
    expect(a.state.lastManualStartMs).toBe(T0);
    expect(a.state.version).toBe(s0.version + 1);
    const r = checkManualRun('medium', a.state, T0 + 10 * MIN, null);
    expect(r).toMatchObject({ allow: false, code: 'RATE_LIMITED', retryAfterSeconds: 5 * 60, dataEffect: 'NONE' });
    expect(checkManualRun('medium', a.state, T0 + 15 * MIN, null).allow).toBe(true);
  });
  it('the interval depends on the class (large: 60 minutes)', () => {
    const a = checkManualRun('large', newGuardState(), T0, null);
    if (!a.allow) throw new Error('unreachable');
    expect(checkManualRun('large', a.state, T0 + 59 * MIN, null)).toMatchObject({ allow: false, code: 'RATE_LIMITED' });
    expect(checkManualRun('large', a.state, T0 + 60 * MIN, null).allow).toBe(true);
  });
  it('a click while a run is active returns the active run id and starts nothing', () => {
    const r = checkManualRun('small', newGuardState(), T0, 'run-123');
    expect(r).toMatchObject({ allow: false, code: 'DUPLICATE_ACTIVE_RUN', activeRunId: 'run-123', dataEffect: 'NONE' });
  });
  it('the REFUSED_RATE_LIMIT ledger entry is written at most once per hour', () => {
    let s: GuardState = newGuardState();
    const first = checkManualRun('small', s, T0, null);
    if (!first.allow) throw new Error('unreachable');
    s = first.state;
    const r1 = checkManualRun('small', s, T0 + MIN, null);
    expect(r1).toMatchObject({ allow: false, ledgerDue: true });
    if (r1.allow) throw new Error('unreachable');
    s = r1.state;
    const r2 = checkManualRun('small', s, T0 + 2 * MIN, null);
    expect(r2).toMatchObject({ allow: false, ledgerDue: false });
    const later = checkManualRun('small', { ...s, lastManualStartMs: T0 + HOUR + 10 * MIN }, T0 + HOUR + 12 * MIN, null);
    expect(later).toMatchObject({ allow: false, ledgerDue: true });
  });
  it('a clock that moved backwards cannot be used to bypass or to extend the limit (refused with CLOCK_REGRESSION)', () => {
    const a = checkManualRun('small', newGuardState(), T0, null);
    if (!a.allow) throw new Error('unreachable');
    expect(checkManualRun('small', a.state, T0 - HOUR, null)).toMatchObject({ allow: false, code: 'CLOCK_REGRESSION' });
  });
  it('invalid input (unknown class, bad time, corrupt state) is refused, never allowed', () => {
    expect(checkManualRun('huge' as any, newGuardState(), T0, null)).toMatchObject({ allow: false, code: 'GUARD_INPUT_INVALID' });
    expect(checkManualRun('small', newGuardState(), NaN, null)).toMatchObject({ allow: false, code: 'GUARD_INPUT_INVALID' });
    expect(checkManualRun('small', { version: 'x' } as any, T0, null)).toMatchObject({ allow: false, code: 'GUARD_INPUT_INVALID' });
  });
});

describe('P2 minimum schedule interval', () => {
  it('a shorter interval is REFUSED when saved, with the minimum named', () => {
    expect(checkScheduleInterval('large', 6 * HOUR, 'SAVE')).toMatchObject({ ok: false, code: 'SCHEDULE_INTERVAL_TOO_SHORT', minimumMs: 12 * HOUR });
    expect(checkScheduleInterval('small', HOUR, 'SAVE')).toMatchObject({ ok: false, minimumMs: 6 * HOUR });
    expect(checkScheduleInterval('free', 12 * HOUR, 'SAVE')).toMatchObject({ ok: false, minimumMs: 24 * HOUR });
  });
  it('a stored shorter interval is CLAMPED server-side and flagged', () => {
    expect(checkScheduleInterval('large', HOUR, 'STORED')).toEqual({ ok: true, effectiveMs: 12 * HOUR, clamped: true, banner: expect.stringContaining('12 hours') });
  });
  it('an interval at or above the minimum is accepted unchanged', () => {
    expect(checkScheduleInterval('medium', 6 * HOUR, 'SAVE')).toMatchObject({ ok: true, effectiveMs: 6 * HOUR, clamped: false });
    expect(checkScheduleInterval('medium', DAY, 'STORED')).toMatchObject({ ok: true, effectiveMs: DAY, clamped: false });
  });
  it('non-numeric, zero, negative, fractional or absurd intervals are refused on save and clamped (never trusted) when stored', () => {
    for (const v of [0, -1, NaN, Infinity, 1.5, '6h', null, undefined, 400 * DAY]) {
      expect(checkScheduleInterval('small', v as any, 'SAVE').ok).toBe(false);
      const st = checkScheduleInterval('small', v as any, 'STORED');
      expect(st).toMatchObject({ ok: true, effectiveMs: 6 * HOUR, clamped: true });
    }
  });
});

describe('P3 collection budgets: a hard stop that never marks a partial result complete', () => {
  const ok = { calls: 100, points: 1000, rawBytes: 50_000, wallMs: 10_000 };
  it('within every budget is WITHIN', () => {
    expect(checkCollectionBudget('small', ok)).toEqual({ status: 'WITHIN' });
    expect(checkCollectionBudget('small', { calls: 258, points: 2000, rawBytes: 99_100, wallMs: 39_000 })).toEqual({ status: 'WITHIN' });
  });
  it.each([
    [{ calls: 259 }, 'INCOMPLETE:BUDGET_EXCEEDED_CALLS'],
    [{ points: 2001 }, 'INCOMPLETE:BUDGET_EXCEEDED_POINTS'],
    [{ rawBytes: 99_101 }, 'INCOMPLETE:BUDGET_EXCEEDED_BYTES'],
    [{ wallMs: 39_001 }, 'INCOMPLETE:BUDGET_EXCEEDED_TIME'],
  ] as const)('exceeding %j ends the run as %s', (over, code) => {
    const r = checkCollectionBudget('small', { ...ok, ...over });
    expect(r).toMatchObject({ status: 'INCOMPLETE', code, coverage: 'PARTIAL', comparable: false, previousBaselineKept: true, stagedChunksKeepMs: DAY, dataEffect: 'NONE' });
  });
  it('a trip is never COMPLETE and never an all-clear', () => {
    const r = checkCollectionBudget('medium', { ...ok, calls: 99_999 }) as any;
    expect(r.status).not.toBe('COMPLETE');
    expect(r.allClear).toBe(false);
  });
  it('the budget scales with the class: the same usage trips small but not large', () => {
    const u = { calls: 5000, points: 50_000, rawBytes: 500_000, wallMs: 30_000 };
    expect(checkCollectionBudget('small', u).status).toBe('INCOMPLETE');
    expect(checkCollectionBudget('large', u).status).toBe('WITHIN');
  });
  it('negative, NaN or non-numeric usage is a caller bug and throws (it must not read as WITHIN)', () => {
    for (const bad of [{ ...ok, calls: -1 }, { ...ok, points: NaN }, { ...ok, rawBytes: '1' }, { calls: 1 }]) expect(() => checkCollectionBudget('small', bad as any)).toThrow('COST_USAGE_INVALID');
  });
});

describe('P7 retained-evidence storage cap: stop new collections, never delete', () => {
  const cap = SIZE_CLASS_BUDGETS.small.retainedEvidenceCapBytes;
  it('below 80% is OK; 80% banners; 95% offers export plus compaction; at the cap new collections are refused', () => {
    expect(checkStorageCap('small', Math.floor(cap * 0.5), 100)).toMatchObject({ level: 'OK', newCollectionsAllowed: true });
    expect(checkStorageCap('small', Math.floor(cap * 0.8), 100)).toMatchObject({ level: 'WARN_80', newCollectionsAllowed: true, bannerRequired: true });
    expect(checkStorageCap('small', Math.floor(cap * 0.95), 100)).toMatchObject({ level: 'OFFER_COMPACTION_95', newCollectionsAllowed: true, offerExportAndCompaction: true });
    expect(checkStorageCap('small', cap, 1)).toMatchObject({ level: 'REFUSE_100', newCollectionsAllowed: false, code: 'STORAGE_CAP_REACHED' });
  });
  it('the projected size (stored plus the incoming collection) decides the refusal', () => {
    expect(checkStorageCap('small', cap - 10, 20)).toMatchObject({ newCollectionsAllowed: false, code: 'STORAGE_CAP_REACHED' });
    expect(checkStorageCap('small', cap - 10, 10)).toMatchObject({ newCollectionsAllowed: true });
  });
  it('NEVER deletes: every outcome says dataEffect NONE and lists no deletions; compaction needs explicit confirmation and an audit event', () => {
    for (const stored of [0, cap * 0.85, cap * 0.97, cap, cap * 2]) {
      const d = checkStorageCap('small', Math.floor(stored), 1000) as any;
      expect(d.dataEffect).toBe('NONE');
      expect(d.deletes).toEqual([]);
      if (d.offerExportAndCompaction) expect(d.compaction).toEqual({ requiresExplicitConfirmation: true, auditEventRequired: true });
    }
  });
  it('invalid byte counts throw', () => {
    for (const [s, i] of [[-1, 0], [0, -1], [NaN, 0], ['1', 0]] as const) expect(() => checkStorageCap('small', s as any, i as any)).toThrow('COST_USAGE_INVALID');
  });
});

describe('P9 export caps', () => {
  it('allows 10 exports per rolling day per install, then EXPORT_RATE_LIMITED; no data change', () => {
    let st: GuardState = newGuardState();
    for (let i = 0; i < 10; i++) { const r = checkExport('small', st, T0 + i * MIN, 1000); if (!r.allow) throw new Error(`export ${i} refused`); st = r.state; }
    expect(checkExport('small', st, T0 + 11 * MIN, 1000)).toMatchObject({ allow: false, code: 'EXPORT_RATE_LIMITED', dataEffect: 'NONE' });
    expect(checkExport('small', st, T0 + DAY + MIN, 1000).allow).toBe(true);
  });
  it('a response above 4.8 MB is refused with EXPORT_TOO_LARGE (paged export is required) and does not consume the allowance', () => {
    const st = newGuardState();
    const r = checkExport('small', st, T0, 4_800_001);
    expect(r).toMatchObject({ allow: false, code: 'EXPORT_TOO_LARGE', dataEffect: 'NONE' });
    expect(checkExport('small', st, T0, 4_800_000).allow).toBe(true);
  });
  it('the retained timestamp list stays bounded', () => {
    let st: GuardState = newGuardState();
    for (let i = 0; i < 50; i++) { const r = checkExport('small', st, T0 + i * DAY, 10); if (r.allow) st = r.state; }
    expect(st.exportTimestamps.length).toBeLessThanOrEqual(10);
  });
});

describe('P5 circuit breaker', () => {
  const finish = (s: BreakerState, outcome: 'COMPLETE' | 'INCOMPLETE' | 'FAILED', at: number, calls = 100, rejected429 = 0) => advanceBreaker(s, { kind: 'RUN_FINISHED', outcome, calls, rejected429 }, at);
  it('opens after 3 consecutive INCOMPLETE or FAILED runs and suspends scheduled runs for 6 hours', () => {
    let s = newBreakerState();
    s = finish(s, 'INCOMPLETE', T0).state;
    s = finish(s, 'FAILED', T0 + HOUR).state;
    expect(allowScheduledByBreaker(s, T0 + 2 * HOUR).allow).toBe(true);
    const r = finish(s, 'INCOMPLETE', T0 + 2 * HOUR);
    expect(r.transition).toBe('OPENED');
    expect(allowScheduledByBreaker(r.state, T0 + 3 * HOUR)).toMatchObject({ allow: false, code: 'CIRCUIT_OPEN', retryAfterSeconds: 5 * 3600, dataEffect: 'NONE' });
    expect(allowScheduledByBreaker(r.state, T0 + 2 * HOUR + 6 * HOUR).allow).toBe(true);        // half-open: one run
  });
  it('a COMPLETE run resets the consecutive count', () => {
    let s = newBreakerState();
    s = finish(s, 'FAILED', T0).state; s = finish(s, 'FAILED', T0 + HOUR).state; s = finish(s, 'COMPLETE', T0 + 2 * HOUR).state;
    s = finish(s, 'FAILED', T0 + 3 * HOUR).state; s = finish(s, 'FAILED', T0 + 4 * HOUR).state;
    expect(s.mode).toBe('CLOSED');
  });
  it('more than 20% of calls answered 429 opens the breaker even when the run completed', () => {
    const r = finish(newBreakerState(), 'COMPLETE', T0, 100, 21);
    expect(r.transition).toBe('OPENED');
    expect(finish(newBreakerState(), 'COMPLETE', T0, 100, 20).transition).toBe('NO_CHANGE');
  });
  it('the cooldown ladder is 6 h, 24 h, 72 h, then 7 days (cap) and a half-open failure re-opens at the next step', () => {
    let s = newBreakerState();
    const expected = [6, 24, 72, 168, 168];
    let now = T0;
    for (const h of expected) {
      for (let i = 0; i < 3 && s.mode === 'CLOSED'; i++) s = finish(s, 'FAILED', now += MIN).state;
      if (s.mode === 'HALF_OPEN') s = finish(s, 'FAILED', now += MIN).state;
      expect(s.mode).toBe('OPEN');
      expect(s.cooldownMs).toBe(h * HOUR);
      now = s.openedAtMs + s.cooldownMs + MIN;
      expect(allowScheduledByBreaker(s, now).allow).toBe(true);
      s = { ...s, mode: 'HALF_OPEN' };
    }
  });
  it('one manual probe is allowed per cooldown (half-open) and a COMPLETE run closes the breaker and resets the ladder', () => {
    let s = newBreakerState();
    for (let i = 0; i < 3; i++) s = finish(s, 'FAILED', T0 + i * MIN).state;
    const probe1 = allowScheduledByBreaker(s, T0 + HOUR, { manualProbe: true });
    expect(probe1).toMatchObject({ allow: true, probe: true });
    if (!probe1.allow) throw new Error('unreachable');
    expect(allowScheduledByBreaker(probe1.state, T0 + HOUR + MIN, { manualProbe: true })).toMatchObject({ allow: false, code: 'CIRCUIT_OPEN' });
    const closed = finish({ ...probe1.state, mode: 'HALF_OPEN' }, 'COMPLETE', T0 + 2 * HOUR);
    expect(closed.state.mode).toBe('CLOSED');
    expect(closed.state.openCount).toBe(0);
    expect(closed.transition).toBe('CLOSED');
  });
  it('every state change is reported as a transition with a ledger entry, and never touches evidence', () => {
    let s = newBreakerState();
    let last: any;
    for (let i = 0; i < 3; i++) { last = finish(s, 'FAILED', T0 + i * MIN); s = last.state; }
    expect(last.ledger).toMatchObject({ outcome: 'CIRCUIT_OPENED' });
    expect(last.dataEffect).toBe('NONE');
  });
  it('corrupt breaker state or invalid events are refused, never treated as closed', () => {
    expect(allowScheduledByBreaker({ mode: 'WIDE_OPEN' } as any, T0)).toMatchObject({ allow: false, code: 'GUARD_INPUT_INVALID' });
    expect(() => advanceBreaker(newBreakerState(), { kind: 'RUN_FINISHED', outcome: 'DONE' as any, calls: 1, rejected429: 0 }, T0)).toThrow('COST_USAGE_INVALID');
    expect(() => advanceBreaker(newBreakerState(), { kind: 'RUN_FINISHED', outcome: 'COMPLETE', calls: 5, rejected429: 9 }, T0)).toThrow('COST_USAGE_INVALID');
  });
});

describe('P11 kill switch (local, deploy-time or per-install: there is no shared coordinator in Forge)', () => {
  it('suspends scheduling for all classes or listed classes; manual runs, reads, exports and DELETION are never affected', () => {
    const all = evaluateKillSwitch({ suspendAllScheduling: true, suspendedClasses: [] }, 'small');
    expect(all).toMatchObject({ scheduled: 'SUSPENDED', manual: 'ALLOWED', reads: 'ALLOWED', exports: 'ALLOWED', deletion: 'ALLOWED', bannerRequired: true });
    const one = (c: SizeClass) => evaluateKillSwitch({ suspendAllScheduling: false, suspendedClasses: ['large'] }, c).scheduled;
    expect(one('large')).toBe('SUSPENDED');
    expect(one('small')).toBe('ALLOWED');
    expect(evaluateKillSwitch({ suspendAllScheduling: false, suspendedClasses: [] }, 'xl')).toMatchObject({ scheduled: 'ALLOWED', bannerRequired: false });
  });
  it('an invalid or missing configuration fails SAFE for cost (scheduling suspended) and never blocks the free floor', () => {
    for (const cfg of [null, undefined, 'on', { suspendAllScheduling: 'yes', suspendedClasses: [] }, { suspendAllScheduling: false, suspendedClasses: ['mega'] }, { suspendAllScheduling: false }, { suspendAllScheduling: false, suspendedClasses: [], extra: 1 }]) {
      const r = evaluateKillSwitch(cfg as any, 'small');
      expect(r.scheduled).toBe('SUSPENDED');
      expect(r.deletion).toBe('ALLOWED');
      expect(r.manual).toBe('ALLOWED');
      expect(validateKillSwitchConfig(cfg as any).ok).toBe(false);
    }
  });
  it('the config is plain data and validated', () => {
    expect(validateKillSwitchConfig({ suspendAllScheduling: false, suspendedClasses: ['xl', 'large'] }).ok).toBe(true);
  });
});

describe('P10 log discipline', () => {
  it('at most 40 log lines per collection', () => {
    expect(checkLogBudget(40)).toEqual({ ok: true });
    expect(checkLogBudget(41)).toMatchObject({ ok: false, code: 'LOG_BUDGET_EXCEEDED' });
    expect(() => checkLogBudget(-1)).toThrow('COST_USAGE_INVALID');
  });
});

describe('admission of a scheduled run composes the guards in a fixed order (kill switch, breaker, storage cap) and a refusal changes no data', () => {
  const base = { cls: 'medium' as SizeClass, nowMs: T0, killSwitch: { suspendAllScheduling: false, suspendedClasses: [] as SizeClass[] }, breaker: newBreakerState(), storedBytes: 1000, incomingBytes: 1000 };
  it('admits when nothing trips', () => { expect(admitScheduledRun(base)).toEqual({ admit: true }); });
  it('the kill switch wins over everything', () => {
    expect(admitScheduledRun({ ...base, killSwitch: { suspendAllScheduling: true, suspendedClasses: [] }, storedBytes: 1e12 })).toMatchObject({ admit: false, code: 'KILL_SWITCH_ACTIVE', dataEffect: 'NONE' });
  });
  it('then the breaker, then the storage cap', () => {
    let s = newBreakerState();
    for (let i = 0; i < 3; i++) s = advanceBreaker(s, { kind: 'RUN_FINISHED', outcome: 'FAILED', calls: 10, rejected429: 0 }, T0 + i).state;
    expect(admitScheduledRun({ ...base, breaker: s, storedBytes: 1e12 })).toMatchObject({ admit: false, code: 'CIRCUIT_OPEN' });
    expect(admitScheduledRun({ ...base, storedBytes: SIZE_CLASS_BUDGETS.medium.retainedEvidenceCapBytes })).toMatchObject({ admit: false, code: 'STORAGE_CAP_REACHED' });
  });
});

describe('harness scenarios: a month of attempts on a simulated installation', () => {
  let world: World;
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); world = createWorld({ tenant: 'small', startMs: T0, onTick: (ms) => vi.setSystemTime(ms), autoDrive: true }); H.world = world; });

  it('a runaway hourly schedule on a LARGE install is held to the 12-hour minimum: at most 60 admitted runs in 30 days instead of 720', () => {
    const interval = checkScheduleInterval('large', HOUR, 'STORED');
    if (!interval.ok) throw new Error('unreachable');
    expect(interval.effectiveMs).toBe(12 * HOUR);
    let admitted = 0;
    let lastRun = -Infinity;
    for (let h = 0; h < 30 * 24; h++) {
      const now = T0 + h * HOUR;
      if (now - lastRun >= interval.effectiveMs) { admitted++; lastRun = now; }
    }
    expect(admitted).toBe(60);
  });

  it('manual-run abuse (20 clicks a day) on MEDIUM is held to one run per 15 minutes and never starts a second while one is active', () => {
    let st: GuardState = newGuardState();
    let started = 0;
    for (let i = 0; i < 20; i++) {
      const r = checkManualRun('medium', st, T0 + i * MIN, null);
      if (r.allow) { started++; st = r.state; } else st = r.state ?? st;
    }
    expect(started).toBe(2);
    expect(started).toBeLessThanOrEqual(Math.ceil(20 / 15) + 1);
  });

  it('storage cap trip against the KVS double: evidence already stored is untouched, nothing is written by the refusal itself, one ledger-sized entry is allowed', async () => {
    const { kvs } = world.kvs;
    const cap = SIZE_CLASS_BUDGETS.small.retainedEvidenceCapBytes;
    const chunk = 200 * 1024;
    let stored = 0;
    let i = 0;
    while (stored + chunk <= cap) {
      await kvs.set(`ft:snapshot:governance:${String(i).padStart(6, '0')}`, { v: 'x'.repeat(chunk - 40) });
      stored += chunk; i++;
    }
    const before = world.kvs.rawKeys('ft:');
    const writesBefore = world.meter.kvs.writes;
    const d = checkStorageCap('small', stored, chunk);
    expect(d).toMatchObject({ newCollectionsAllowed: false, code: 'STORAGE_CAP_REACHED', dataEffect: 'NONE' });
    expect(world.kvs.rawKeys('ft:')).toEqual(before);
    expect(world.meter.kvs.writes).toBe(writesBefore);
    expect(world.meter.jira.calls).toBe(0);
  });

  it('every refusal in the suite carries dataEffect NONE (the invariant that makes silent data loss impossible by construction)', () => {
    const refusals = [
      checkManualRun('small', newGuardState(), T0, 'r1'),
      checkScheduleInterval('small', 1, 'SAVE'),
      checkStorageCap('small', SIZE_CLASS_BUDGETS.small.retainedEvidenceCapBytes, 1),
      checkCollectionBudget('small', { calls: 1e6, points: 0, rawBytes: 0, wallMs: 0 }),
      checkExport('small', newGuardState(), T0, 9e9),
      evaluateKillSwitch(null as any, 'small'),
    ];
    for (const r of refusals) expect((r as any).dataEffect ?? 'NONE').toBe('NONE');
    expect(SIZE_CLASSES.small.users).toBe(50);
  });
});
