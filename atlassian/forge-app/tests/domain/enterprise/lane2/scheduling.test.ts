/**
 * Lane 2 / (6) scheduling contracts: schedule configuration validator (opt-in default OFF, size-class minimum intervals, licence gating, kill switch,
 * server-side authorisation, version compare-and-set), deterministic hashed slot assignment, run ledger of SCHEDULE_RUN governance records,
 * missed-run / failure / interruption detection from the ledger alone.
 */
import { describe, it, expect } from 'vitest';
import {
  entitlementOf, scheduleMayRun, validateScheduleConfig, DEFAULT_SCHEDULE_CONFIG, FREQUENCIES, minIntervalMs, assignSlot, latestSlotStart, nextSlotStart, slotIdOf,
  buildRunLedgerRecord, ledgerHeads, isSlotDue, analyzeRunLedger, validateRunLedgerPayload, LEDGER_VALIDATORS, type ScheduleContext, type ScheduleConfig, type HealthInput, type LedgerStatus,
} from '../../../../src/domain/enterprise/collection/scheduling';
import { appendRecord, validateGovernanceRecord, type GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { DAY_MS, HOUR_MS, SIZE_CLASS_POLICY, classifySize } from '../../../../src/domain/enterprise/collection/policy';
import type { LicenseSnapshot } from '../../../../src/domain/enterprise/sharedContracts';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const lic = (over: Partial<LicenseSnapshot> = {}): LicenseSnapshot => ({ present: true, active: true, isEvaluation: false, trialEndDate: null, subscriptionEndDate: null, ...over });

describe('licence gating input', () => {
  it('entitlement from the server-read snapshot: LICENSED, TRIAL, UNLICENSED; anything not positively active fails closed (UNKNOWN)', () => {
    expect(entitlementOf(lic())).toBe('LICENSED');
    expect(entitlementOf(lic({ isEvaluation: true }))).toBe('TRIAL');
    expect(entitlementOf(lic({ active: false }))).toBe('UNLICENSED');
    expect(entitlementOf(lic({ active: null }))).toBe('UNKNOWN');
    expect(entitlementOf(lic({ present: false }))).toBe('UNKNOWN');
    for (const bad of [null, undefined, {}, 'active', 7]) expect(entitlementOf(bad as any)).toBe('UNKNOWN');
    expect(scheduleMayRun('LICENSED')).toBe(true); expect(scheduleMayRun('TRIAL')).toBe(true);
    expect(scheduleMayRun('UNLICENSED')).toBe(false); expect(scheduleMayRun('UNKNOWN')).toBe(false);
  });
});

describe('schedule configuration validator', () => {
  const ctx = (over: Partial<ScheduleContext> = {}): ScheduleContext => ({
    sizeClass: 'small', entitlement: 'LICENSED', killSwitch: { collectionEnabled: true, scheduleEnabled: true }, current: DEFAULT_SCHEDULE_CONFIG,
    auth: { allow: true, capability: 'CONFIGURE' }, actor: NO_ACTOR, nowMs: NOW, ...over,
  });
  it('the default is OFF (opt-in): daily shallow, disabled, version 0', () => {
    expect(DEFAULT_SCHEDULE_CONFIG).toMatchObject({ enabled: false, frequency: 'DAILY', collectionKind: 'SHALLOW', version: 0, intervalMs: DAY_MS });
  });
  it('accepts an explicit opt-in, bumps the version and returns an AuditEvent; the input object is not mutated', () => {
    const input = Object.freeze({ enabled: true, frequency: 'DAILY', collectionKind: 'SHALLOW', expectedVersion: 0 });
    const r = validateScheduleConfig(input, ctx());
    expect(r.status).toBe('ACCEPTED');
    const c = (r as any).config as ScheduleConfig;
    expect(c).toMatchObject({ enabled: true, version: 1, intervalMs: DAY_MS });
    expect((r as any).audit).toMatchObject({ kind: 'SCHEDULE_CONFIG_CHANGED', outcome: 'ALLOWED', capability: 'CONFIGURE', reasonCode: 'ENABLED' });
  });
  it('authorisation first: no ALLOW for CONFIGURE means a DENIED audit event and the input is not even examined', () => {
    for (const auth of [{ allow: false, capability: 'CONFIGURE', reason: 'NOT_ADMINISTRATOR' }, { allow: true, capability: 'COLLECT' }, null, undefined, { allow: 'true' }]) {
      const r = validateScheduleConfig({ enabled: true, expectedVersion: 0, garbage: 1 }, ctx({ auth: auth as any }));
      expect(r).toMatchObject({ status: 'REJECTED', errors: ['UNAUTHORISED'], audit: { outcome: 'DENIED', capability: 'CONFIGURE' } });
    }
  });
  it('rejects invalid input: unknown fields, wrong types, missing expectedVersion, non-object', () => {
    for (const bad of [null, [], 'x', 5, { enabled: 'yes', expectedVersion: 0 }, { expectedVersion: 0, extra: 1 }, { enabled: true }, { expectedVersion: -1 }, { expectedVersion: 0, frequency: 'YEARLY' }, { expectedVersion: 0, collectionKind: 'DEEP' }, { expectedVersion: 0.5 }]) {
      expect(validateScheduleConfig(bad, ctx()).status).toBe('REJECTED');
    }
  });
  it('never an hourly or five-minute cadence', () => {
    for (const f of ['HOURLY', 'FIVE_MINUTE', 'hour', 'EVERY_HOUR', 'minute']) expect(validateScheduleConfig({ expectedVersion: 0, frequency: f }, ctx())).toMatchObject({ status: 'REJECTED', errors: ['FREQUENCY_NOT_ALLOWED'] });
    expect(Object.keys(FREQUENCIES).sort()).toEqual(['DAILY', 'EVERY_2_DAYS', 'MONTHLY', 'WEEKLY']);
  });
  it('minimum interval by size class and collection kind (SCALE 3.4): a daily FULL is below every minimum; XL shallow needs 38 h (EVERY_2_DAYS), XL full needs 16.8 d (MONTHLY)', () => {
    const e = (input: any, size: any) => (validateScheduleConfig({ expectedVersion: 0, ...input }, ctx({ sizeClass: size })) as any);
    expect(e({ collectionKind: 'FULL', frequency: 'DAILY' }, 'small').errors).toEqual(['INTERVAL_BELOW_MINIMUM_FOR_SMALL_FULL']);
    expect(e({ collectionKind: 'FULL', frequency: 'WEEKLY' }, 'small').status).toBe('ACCEPTED');
    expect(e({ collectionKind: 'FULL', frequency: 'WEEKLY' }, 'xl').errors).toEqual(['INTERVAL_BELOW_MINIMUM_FOR_XL_FULL']);
    expect(e({ collectionKind: 'FULL', frequency: 'MONTHLY' }, 'xl').status).toBe('ACCEPTED');
    expect(e({ collectionKind: 'SHALLOW', frequency: 'DAILY' }, 'xl').errors).toEqual(['INTERVAL_BELOW_MINIMUM_FOR_XL_SHALLOW']);
    expect(e({ collectionKind: 'SHALLOW', frequency: 'EVERY_2_DAYS' }, 'xl').status).toBe('ACCEPTED');
    expect(minIntervalMs('SHALLOW', 'xl')).toBe(38 * HOUR_MS);
    expect(minIntervalMs('FULL', 'xl')).toBe(Math.round(16.8 * DAY_MS));
    expect(minIntervalMs('FULL', 'medium')).toBe(7 * DAY_MS);
    for (const size of ['small', 'medium', 'large'] as const) expect(minIntervalMs('SHALLOW', size)).toBe(24 * HOUR_MS);
  });
  it('enabling needs a LICENSED or TRIAL entitlement and the kill switches off; disabling is always allowed (no licence, kill switch irrelevant)', () => {
    const on = { enabled: true, expectedVersion: 0 };
    for (const entitlement of ['UNLICENSED', 'UNKNOWN'] as const) expect((validateScheduleConfig(on, ctx({ entitlement })) as any).errors).toEqual(['LICENSE_REQUIRED']);
    expect(validateScheduleConfig(on, ctx({ entitlement: 'TRIAL' })).status).toBe('ACCEPTED');
    expect((validateScheduleConfig(on, ctx({ killSwitch: { collectionEnabled: false, scheduleEnabled: true } })) as any).errors).toEqual(['KILL_SWITCH_ON']);
    expect((validateScheduleConfig(on, ctx({ killSwitch: { collectionEnabled: true, scheduleEnabled: false } })) as any).errors).toEqual(['KILL_SWITCH_ON']);
    expect((validateScheduleConfig(on, ctx({ entitlement: 'UNLICENSED', killSwitch: { collectionEnabled: false, scheduleEnabled: false } })) as any).errors).toEqual(['KILL_SWITCH_ON', 'LICENSE_REQUIRED']);
    const enabled: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, enabled: true, version: 3 };
    const off = validateScheduleConfig({ enabled: false, expectedVersion: 3 }, ctx({ current: enabled, entitlement: 'UNLICENSED', killSwitch: { collectionEnabled: false, scheduleEnabled: false } }));
    expect(off).toMatchObject({ status: 'ACCEPTED', config: { enabled: false, version: 4 }, audit: { reasonCode: 'DISABLED' } });
  });
  it('the version is a compare-and-set: a stale expectedVersion is VERSION_CONFLICT and changes nothing', () => {
    const cur: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, version: 5 };
    expect((validateScheduleConfig({ enabled: true, expectedVersion: 4 }, ctx({ current: cur })) as any).errors).toContain('VERSION_CONFLICT');
    expect(validateScheduleConfig({ enabled: true, expectedVersion: 5 }, ctx({ current: cur })).status).toBe('ACCEPTED');
  });
  it('a partial update keeps the other current values', () => {
    const cur: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, enabled: true, frequency: 'WEEKLY', collectionKind: 'FULL', intervalMs: 7 * DAY_MS, version: 2 };
    const r = validateScheduleConfig({ expectedVersion: 2, enabled: false }, ctx({ current: cur })) as any;
    expect(r.config).toMatchObject({ enabled: false, frequency: 'WEEKLY', collectionKind: 'FULL', intervalMs: 7 * DAY_MS, version: 3 });
  });
});

describe('size class', () => {
  it('classifies by the larger of accounts and projects (never under-classified); unknown or invalid counts classify as the largest class', () => {
    expect(classifySize({ accounts: 50, projects: 30 })).toBe('small');
    expect(classifySize({ accounts: 50, projects: 400 })).toBe('medium');
    expect(classifySize({ accounts: 20_000, projects: 100 })).toBe('large');
    expect(classifySize({ accounts: 100, projects: 10_000 })).toBe('xl');
    expect(classifySize({ accounts: Number.NaN, projects: 1 })).toBe('xl');
    expect(classifySize({ accounts: -1, projects: 1 })).toBe('xl');
    expect(classifySize(null as any)).toBe('xl');
    expect(SIZE_CLASS_POLICY.small.hourlyPointCap).toBeLessThan(SIZE_CLASS_POLICY.large.hourlyPointCap + 1);
  });
});

describe('deterministic hashed slot assignment', () => {
  it('the same installation key always gets the same slot; different keys spread over hours, minutes and day phases; the slot is not derived from the clock', () => {
    const a = assignSlot('inst-aaaa', 'DAILY'), b = assignSlot('inst-aaaa', 'DAILY');
    expect(a).toEqual(b);
    const hours = new Set<number>(), minutes = new Set<number>(), phases = new Set<number>(), jitters = new Set<number>();
    for (let i = 0; i < 400; i++) { const s = assignSlot(`inst-${i}`, 'WEEKLY'); hours.add(s.hourOfDay); minutes.add(s.minuteOfHour); phases.add(s.phaseDays); jitters.add(s.startJitterMs); expect(s.hourOfDay).toBeLessThan(24); expect(s.minuteOfHour).toBeLessThan(60); expect(s.phaseDays).toBeLessThan(7); expect(s.startJitterMs).toBeLessThan(900_000); }
    expect(hours.size).toBe(24); expect(minutes.size).toBeGreaterThan(55); expect(phases.size).toBe(7); expect(jitters.size).toBeGreaterThan(300);
    expect(() => assignSlot('', 'DAILY')).toThrow('JITTER_INPUT_INVALID');
  });
  it('the load is spread: 1,000 installations put at most ~6% of them in any one hour of the day (no thundering herd at :00)', () => {
    const per = new Array(24).fill(0);
    for (let i = 0; i < 1000; i++) per[assignSlot(`install-${i}`, 'DAILY').hourOfDay]++;
    expect(Math.max(...per) / 1000).toBeLessThan(0.065);
    expect(Math.min(...per)).toBeGreaterThan(20);
  });
  it('latestSlotStart is on the period grid at the assigned hour and minute and never after now; next is exactly one period later; ids are UTC with whole seconds', () => {
    for (const f of ['DAILY', 'EVERY_2_DAYS', 'WEEKLY', 'MONTHLY'] as const) for (let i = 0; i < 40; i++) {
      const a = assignSlot(`k-${i}`, f);
      const start = latestSlotStart(NOW + i * 7_000_000, a);
      expect(start).toBeLessThanOrEqual(NOW + i * 7_000_000);
      expect(NOW + i * 7_000_000 - start).toBeLessThan(a.periodDays * DAY_MS);
      const d = new Date(start);
      expect([d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]).toEqual([a.hourOfDay, a.minuteOfHour, 0]);
      expect(nextSlotStart(NOW + i * 7_000_000, a)).toBe(start + a.periodDays * DAY_MS);
      expect(slotIdOf(start)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
      expect((Math.floor(start / DAY_MS) - a.phaseDays) % a.periodDays).toBe(0);
    }
    expect(() => latestSlotStart(Number.NaN, assignSlot('k', 'DAILY'))).toThrow('SLOT_INPUT_INVALID');
  });
});

describe('run ledger of SCHEDULE_RUN governance records', () => {
  const T = (ms: number) => new Date(ms).toISOString();
  const SLOT_ID = '2026-12-06T04:30:00Z';
  const mk = (status: LedgerStatus, previous: GovernanceRecord | null, at: number, extra: any = {}, slot = SLOT_ID, kind: any = 'SHALLOW') => {
    const r = buildRunLedgerRecord({ scheduleKey: 'daily', slotStartUtc: slot, status, collectionKind: kind, createdAtUtc: T(at), previous, ...extra });
    if (!r.ok) throw new Error(`ledger fixture: ${(r.errors ?? []).join()}`);
    return r.value;
  };
  it('a slot lineage: PLANNED -> STARTED -> COMPLETE, each a NEW record that supersedes the previous; ids derive from (kind, schedule key, slot, status, sequence)', () => {
    const p = mk('PLANNED', null, NOW);
    const s = mk('STARTED', p, NOW + 1000, { jobId: 'a'.repeat(64) });
    const c = mk('COMPLETE', s, NOW + 5000, { jobId: 'a'.repeat(64), runCompleteness: 'COMPLETE' });
    expect([p.payload.seqInSlot, s.payload.seqInSlot, c.payload.seqInSlot]).toEqual([1, 2, 3]);
    expect(s.supersedes).toEqual({ recordId: p.recordId, contentHash: p.contentHash });
    expect(c.supersedes?.recordId).toBe(s.recordId);
    expect(c.actor).toEqual(NO_ACTOR);
    expect(new Set([p.recordId, s.recordId, c.recordId]).size).toBe(3);
    expect(appendRecord([p], s, { payloadValidators: LEDGER_VALIDATORS }).status).toBe('APPENDED');
    expect(appendRecord([p, s, c], s, { payloadValidators: LEDGER_VALIDATORS }).status).toBe('REPLAY');              // a duplicate invocation maps to the SAME record
  });
  it('duplicate invocation of the same slot and status builds the byte-identical record; a different job id for the same key is an idempotency conflict', () => {
    const a = mk('STARTED', null, NOW, { jobId: 'a'.repeat(64) }), b = mk('STARTED', null, NOW, { jobId: 'a'.repeat(64) });
    expect(a.contentHash).toBe(b.contentHash);
    const other = mk('STARTED', null, NOW, { jobId: 'b'.repeat(64) });
    expect(appendRecord([a], other, { payloadValidators: LEDGER_VALIDATORS })).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
  it('refuses an illegal status change, a first record that is not PLANNED/STARTED/SKIPPED, a record for another slot, and an invalid payload', () => {
    const p = mk('PLANNED', null, NOW), done = mk('COMPLETE', mk('STARTED', p, NOW + 1), NOW + 2, { runCompleteness: 'PARTIAL' });
    const attempt = (i: any) => buildRunLedgerRecord({ scheduleKey: 'daily', slotStartUtc: SLOT_ID, collectionKind: 'SHALLOW', createdAtUtc: T(NOW + 10), previous: null, ...i });
    expect(attempt({ status: 'COMPLETE', runCompleteness: 'COMPLETE' }).errors).toContain('LEDGER_FIRST_RECORD_STATUS_INVALID');
    expect(attempt({ status: 'STARTED', previous: done }).errors?.[0]).toBe('LEDGER_ILLEGAL_STATUS_CHANGE:COMPLETE_TO_STARTED');
    expect(attempt({ status: 'COMPLETE', previous: p, runCompleteness: 'COMPLETE' }).errors?.[0]).toBe('LEDGER_ILLEGAL_STATUS_CHANGE:PLANNED_TO_COMPLETE');
    expect(attempt({ status: 'STARTED', slotStartUtc: '2026-12-07T04:30:00Z', previous: p }).errors).toContain('LEDGER_PREVIOUS_FOR_OTHER_SLOT');
    expect(attempt({ status: 'SKIPPED', reason: 'WHY_NOT' }).ok).toBe(false);
    expect(attempt({ status: 'COMPLETE', previous: mk('STARTED', null, NOW) }).errors).toContain('LEDGER_COMPLETE_WITHOUT_COMPLETENESS');
    expect(attempt({ status: 'STARTED', slotStartUtc: '2026-02-31T04:30:00Z' }).ok).toBe(false);
    expect(attempt({ status: 'STARTED', scheduleKey: 'has space' }).ok).toBe(false);
    expect(validateRunLedgerPayload({ nope: 1 } as any)).toEqual(['LEDGER_PAYLOAD_FIELDS']);
  });
  it('a ledger record carries no personal data and validates as a governance record', () => {
    const r = mk('STARTED', null, NOW, { jobId: 'c'.repeat(64) });
    expect(validateGovernanceRecord(r, { payloadValidators: LEDGER_VALIDATORS }).ok).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/accountId|@/);
  });
  it('ledgerHeads returns the head per slot and reports a broken lineage (dangling supersedes, two heads, wrong kind)', () => {
    const p = mk('PLANNED', null, NOW), s = mk('STARTED', p, NOW + 1);
    const other = mk('STARTED', null, NOW + 2, {}, '2026-12-05T04:30:00Z');
    const { heads, problems } = ledgerHeads([p, s, other]);
    expect(problems).toEqual([]);
    expect(heads.get(SLOT_ID)?.recordId).toBe(s.recordId);
    expect(heads.size).toBe(2);
    expect(ledgerHeads([s]).problems.some(x => x.startsWith('DANGLING_SUPERSEDES'))).toBe(true);
    const forked = mk('FAILED', p, NOW + 3, { reason: 'X_ERR' });
    expect(ledgerHeads([p, s, forked]).problems.some(x => x.startsWith('FORK') || x.startsWith('LEDGER_SLOT_HAS_TWO_HEADS'))).toBe(true);
    expect(ledgerHeads([{ junk: true }]).problems).toContain('RECORD_INVALID');
  });
  it('isSlotDue: due once per slot, not before the schedule was enabled, not when already attempted (the trigger only wakes; the ledger decides)', () => {
    const a = assignSlot('inst-x', 'DAILY');
    const start = latestSlotStart(NOW, a); const id = slotIdOf(start);
    expect(isSlotDue({ nowMs: NOW, assignment: a, heads: new Map(), enabledSinceMs: start - DAY_MS })).toEqual({ due: true, slotStartUtc: id, reason: 'DUE' });
    expect(isSlotDue({ nowMs: NOW, assignment: a, heads: new Map(), enabledSinceMs: start + 1 })).toMatchObject({ due: false, reason: 'BEFORE_ENABLED' });
    const rec = mk('STARTED', null, start, {}, id);
    expect(isSlotDue({ nowMs: NOW, assignment: a, heads: new Map([[id, rec]]), enabledSinceMs: 0 })).toMatchObject({ due: false, reason: 'ALREADY_ATTEMPTED' });
  });
});

describe('missed-run and failure detection from the ledger alone', () => {
  const assignment = assignSlot('inst-health', 'DAILY');
  const cfg: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, enabled: true, version: 1 };
  const T = (ms: number) => new Date(ms).toISOString();
  const slotMs = (back: number) => latestSlotStart(NOW, assignment) - back * DAY_MS;
  const rec = (back: number, steps: Array<[LedgerStatus, any?]>) => {
    const start = slotMs(back), id = slotIdOf(start);
    let prev: GovernanceRecord | null = null; const out: GovernanceRecord[] = []; let t = start + 60_000;
    for (const [status, extra] of steps) {
      const r = buildRunLedgerRecord({ scheduleKey: 'daily', slotStartUtc: id, status, collectionKind: 'SHALLOW', createdAtUtc: T(t), previous: prev, ...(extra ?? {}) });
      if (!r.ok) throw new Error((r.errors ?? []).join());
      out.push(r.value); prev = r.value; t += 60_000;
    }
    return out;
  };
  const ok = (back: number, completeness: 'COMPLETE' | 'PARTIAL' = 'COMPLETE') => rec(back, [['STARTED'], ['COMPLETE', { runCompleteness: completeness }]]);
  const base = (records: GovernanceRecord[], over: Partial<HealthInput> = {}): HealthInput => ({
    records, config: cfg, assignment, nowMs: NOW, enabledSinceMs: slotMs(2) - 1, entitlement: 'LICENSED', killSwitch: { collectionEnabled: true, scheduleEnabled: true }, startedStaleAfterMs: 30 * 60_000, ...over,
  });

  it('OK with the last success and the next expected slot; never run is NEVER_RUN; a disabled schedule is DISABLED with no next run', () => {
    const h = analyzeRunLedger(base([...ok(0), ...ok(1), ...ok(2)]));
    expect(h).toMatchObject({ state: 'OK', blockedBy: 'NONE', consecutiveFailures: 0, missedSlots: [] });
    expect(h.lastSuccessAtUtc).toBeTruthy();
    expect(h.nextExpectedSlotUtc).toBe(slotIdOf(nextSlotStart(NOW, assignment)));
    expect(analyzeRunLedger(base([], { enabledSinceMs: NOW - 2 * HOUR_MS }))).toMatchObject({ state: 'NEVER_RUN' });
    expect(analyzeRunLedger(base([...ok(0)], { config: { ...cfg, enabled: false } }))).toMatchObject({ state: 'DISABLED', blockedBy: 'CONFIG_DISABLED', nextExpectedSlotUtc: null });
  });
  it('a PARTIAL run never shows green: the state is PARTIAL while the last success was partial; the last COMPLETE success is tracked separately', () => {
    const h = analyzeRunLedger(base([...ok(0, 'PARTIAL'), ...ok(1, 'COMPLETE')]));
    expect(h.state).toBe('PARTIAL');
    expect(h.lastCompleteSuccessAtUtc).not.toBeNull();
    expect(h.lastCompleteSuccessAtUtc).not.toBe(h.lastSuccessAtUtc);
    expect(analyzeRunLedger(base([...ok(0, 'PARTIAL')])).lastCompleteSuccessAtUtc).toBeNull();
  });
  it('a missed slot (no record at all, past the grace period) is detected, recommended as SKIPPED(MISSED_SLOT) and makes the state FAILING; the platform gives no delivery receipt, the ledger is the only evidence', () => {
    const h = analyzeRunLedger(base([...ok(1), ...ok(2)]));
    expect(h.missedSlots).toContain(slotIdOf(slotMs(0)));
    expect(h.state).toBe('FAILING');
    expect(h.recommended).toContainEqual({ slotStartUtc: slotIdOf(slotMs(0)), status: 'SKIPPED', reason: 'MISSED_SLOT' });
    const early = analyzeRunLedger(base([...ok(1), ...ok(2)], { nowMs: latestSlotStart(NOW, assignment) + 30 * 60_000 }));
    expect(early.missedSlots).toEqual([]);                                   // inside the grace period the slot is not yet missed
  });
  it('an unfinished STARTED attempt older than timeout + margin is INTERRUPTED (recommended), a fresh STARTED is not', () => {
    const stale = analyzeRunLedger(base([...ok(1), ...rec(0, [['STARTED']])]));
    expect(stale.interruptedSlots).toEqual([slotIdOf(slotMs(0))]);
    expect(stale.recommended).toContainEqual({ slotStartUtc: slotIdOf(slotMs(0)), status: 'INTERRUPTED', reason: 'STARTED_NOT_FINISHED' });
    expect(stale.state).toBe('FAILING');
    const fresh = analyzeRunLedger(base([...ok(1), ...rec(0, [['STARTED']])], { nowMs: slotMs(0) + 5 * 60_000 }));
    expect(fresh.interruptedSlots).toEqual([]);
  });
  it('consecutive failures open the circuit breaker (default 3) and block further scheduling; SKIPPED is neither a success nor a failure; a COMPLETE resets the count', () => {
    const fails = [0, 1, 2].flatMap(b => rec(b, [['STARTED'], ['FAILED', { reason: 'HTTP_500' }]]));
    const h = analyzeRunLedger(base([...ok(3), ...fails]));
    expect(h).toMatchObject({ state: 'BREAKER_OPEN', consecutiveFailures: 3, blockedBy: 'BREAKER_OPEN', nextExpectedSlotUtc: null });
    const two = [0, 1].flatMap(b => rec(b, [['STARTED'], ['FAILED', { reason: 'HTTP_500' }]]));
    expect(analyzeRunLedger(base([...ok(2), ...two]))).toMatchObject({ state: 'FAILING', consecutiveFailures: 2 });
    const skipped = rec(0, [['SKIPPED', { reason: 'UNLICENSED' }]]);
    const withSkip = analyzeRunLedger(base([...ok(1), ...skipped]));
    expect(withSkip.consecutiveFailures).toBe(0);
    expect(withSkip.state).toBe('OK');
    expect(analyzeRunLedger(base([...ok(0), ...rec(1, [['STARTED'], ['FAILED', { reason: 'X' }]]), ...rec(2, [['STARTED'], ['FAILED', { reason: 'X' }]])])).consecutiveFailures).toBe(0);
    expect(analyzeRunLedger(base([...ok(3), ...fails], { breakerThreshold: 5 })).state).toBe('FAILING');
  });
  it('OVERDUE: no successful run within 2 intervals raises a visible state even when nothing failed visibly', () => {
    const only = analyzeRunLedger(base([...ok(3)], { enabledSinceMs: slotMs(3) + 1, graceMs: 100 * DAY_MS }));
    expect(only.state).toBe('OVERDUE');
    expect(only.lastSuccessAtUtc).not.toBeNull();
    // with the normal grace period the same silence is MISSED slots, which count as failures (and open the breaker after three)
    const silent = analyzeRunLedger(base([...ok(4)], { enabledSinceMs: slotMs(3) + 1 }));
    expect(silent.missedSlots.length).toBe(3);
    expect(silent.state).toBe('BREAKER_OPEN');
  });
  it('blocked by an unlicensed entitlement or a kill switch: no next expected run is promised (not supportable), the ledger is still analysed', () => {
    const lic2 = analyzeRunLedger(base([...ok(0)], { entitlement: 'UNLICENSED' }));
    expect(lic2).toMatchObject({ blockedBy: 'UNLICENSED', nextExpectedSlotUtc: null });
    expect(analyzeRunLedger(base([...ok(0)], { killSwitch: { collectionEnabled: false, scheduleEnabled: true } })).blockedBy).toBe('KILL_SWITCH');
  });
  it('a tampered or truncated ledger is LEDGER_INVALID with the problems listed; nothing is concluded from it', () => {
    const records = [...ok(1), ...ok(0)];
    const truncated = records.filter(r => (r.payload as any).status !== 'STARTED');          // the superseded STARTED records are missing
    const h = analyzeRunLedger(base(truncated));
    expect(h.state).toBe('LEDGER_INVALID');
    expect(h.problems.some(p => p.startsWith('DANGLING_SUPERSEDES'))).toBe(true);
    const tampered = records.map((r, i) => (i === 1 ? { ...r, payload: { ...r.payload, status: 'FAILED' } } : r));
    expect(analyzeRunLedger(base(tampered)).state).toBe('LEDGER_INVALID');
    expect(analyzeRunLedger(base([{ garbage: 1 } as any])).state).toBe('LEDGER_INVALID');
  });
});
