/** Lane 2 read-only status views: job status DTO (C2 getJobStatus) and stale-control indicators (S05). */
import { describe, it, expect } from 'vitest';
import { toJobStatus, collectionStatusView } from '../../../../src/domain/enterprise/collection/status';
import { defaultStalenessRules, type DatasetCoverageRecord } from '../../../../src/domain/enterprise/collection/planner';
import { initialControl, setQuota } from '../../../../src/domain/enterprise/collection/installationControl';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { DAY_MS, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { T0, newJob, acquire, advance, apply } from './support/fixtures.mts';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const rec = (kind: any, over: Partial<DatasetCoverageRecord> = {}): DatasetCoverageRecord => ({ kind, state: 'COMPLETE', freshness: 'FRESH', readAtMs: NOW - HOUR_MS, identity: 'asApp', basis: 'B', reason: null, contextKind: 'ADMIN_INITIATED', carriedFromRunId: null, derivedFrom: null, ...over });
const rules = defaultStalenessRules(DAY_MS, 7 * DAY_MS);

describe('getJobStatus DTO', () => {
  it('exposes state, progress per dataset, resume time, points this hour and the last error code; never a holder, a fencing token, a lineage or evidence', () => {
    const { job, holder } = acquire(newJob({ notAttempted: [{ kind: 'projectRoles', reason: 'NO_ADMIN_CONTEXT' }] }), T0 + 1000);
    const cp = advance(job.checkpoint, 'accounts', 50);
    const j = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: true, points: 101, nowMs: T0 + 2000, expectedSeq: job.seq });
    const s = toJobStatus(j, T0 + 3000);
    expect(s).toMatchObject({ jobId: j.jobId, state: 'RUNNING', terminal: false, contextKind: 'ADMIN_INITIATED', pointsThisHour: 101, attempts: 0, batches: 1 });
    expect(s.progress.find(p => p.dataset === 'accounts')).toMatchObject({ status: 'IN_PROGRESS', recordsCollected: 50, chunksWritten: 1 });
    expect(s.progress.some(p => p.dataset === 'projectRoles')).toBe(false);
    expect(s.notAttempted).toEqual([{ kind: 'projectRoles', reason: 'NO_ADMIN_CONTEXT' }]);
    const text = JSON.stringify(s);
    for (const secret of [holder.holderId, j.lineageId, 'leaseGeneration', 'holderId', 'checkpointHash', 'bufferHash']) expect(text).not.toContain(secret);
    expect(Object.isFrozen(s)).toBe(true);
    expect(toJobStatus(j, T0 + 3 * HOUR_MS).pointsThisHour).toBe(0);
  });
});

describe('stale-control indicators', () => {
  const all = (over: Partial<DatasetCoverageRecord> = {}) => COVERAGE_DATASETS.map(k => rec(k, over));
  const sched = (state: string, extra: any = {}) => ({ state, blockedBy: 'NONE', lastSuccessAtUtc: null, lastCompleteSuccessAtUtc: null, consecutiveFailures: 0, missedSlots: [], interruptedSlots: [], recommended: [], nextExpectedSlotUtc: null, problems: [], ...extra }) as any;
  it('all complete and fresh: no indicator, COMPLETE', () => {
    const v = collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: sched('OK', { lastSuccessAtUtc: '2026-12-06T04:00:00Z', nextExpectedSlotUtc: '2026-12-07T04:00:00Z' }), control: initialControl(6) });
    expect(v.indicators).toEqual([]);
    expect(v.runCompleteness).toBe('COMPLETE');
    expect(v.datasets.every(d => d.contributesComplete)).toBe(true);
    expect(v.scheduler?.nextExpectedSlotUtc).toBe('2026-12-07T04:00:00Z');
  });
  it('a stale dataset is STALE and never contributes COMPLETE; carried forward and missing datasets are flagged; the run is PARTIAL', () => {
    const records = [rec('accounts', { readAtMs: NOW - 40 * DAY_MS }), rec('projects', { freshness: 'CARRIED_FORWARD' }), rec('permissionSchemes'), rec('projectSchemeMapping')];     // projectRoles missing
    const v = collectionStatusView({ records, rules, nowMs: NOW, scheduler: null, control: null });
    expect(v.indicators).toEqual(expect.arrayContaining(['STALE', 'CARRIED_FORWARD', 'NOT_COLLECTED']));
    expect(v.datasets.find(d => d.kind === 'accounts')).toMatchObject({ freshness: 'STALE', contributesComplete: false });
    expect(v.datasets.find(d => d.kind === 'projectRoles')).toMatchObject({ state: 'UNKNOWN', freshness: 'UNAVAILABLE', contextKind: 'NONE' });
    expect(v.runCompleteness).toBe('PARTIAL');
    expect(v.scheduler).toBeNull();
  });
  it('a degraded coverage state and every scheduler problem surface as an indicator; a PARTIAL schedule never reads as OK', () => {
    const v = collectionStatusView({ records: [...all().filter(r => r.kind !== 'projects'), rec('projects', { state: 'PARTIAL', reason: 'PROJECTS_NOT_VISIBLE_TO_APP' })], rules, nowMs: NOW, scheduler: sched('PARTIAL'), control: null });
    expect(v.indicators).toEqual(expect.arrayContaining(['COVERAGE_DEGRADED', 'SCHEDULE_PARTIAL']));
    for (const [state, ind] of [['OVERDUE', 'SCHEDULE_OVERDUE'], ['FAILING', 'SCHEDULE_FAILING'], ['BREAKER_OPEN', 'SCHEDULE_BREAKER_OPEN'], ['LEDGER_INVALID', 'SCHEDULE_LEDGER_INVALID']] as const) {
      expect(collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: sched(state), control: null }).indicators).toContain(ind);
    }
    for (const [blockedBy, ind] of [['UNLICENSED', 'BLOCKED_UNLICENSED'], ['KILL_SWITCH', 'BLOCKED_KILL_SWITCH'], ['CONFIG_DISABLED', 'BLOCKED_DISABLED']] as const) {
      expect(collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: sched('DISABLED', { blockedBy }), control: null }).indicators).toContain(ind);
    }
  });
  it('waiting for quota is visible with the resume time while the stop is in the future', () => {
    const c = initialControl(6);
    const waiting = setQuota(c, { ...c.quota, stopUntilMs: NOW + 40 * 60_000 }).control as any;
    const v = collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: null, control: waiting });
    expect(v).toMatchObject({ waitingForQuotaUntilMs: NOW + 40 * 60_000 });
    expect(v.indicators).toContain('WAITING_FOR_QUOTA');
    expect(collectionStatusView({ records: all(), rules, nowMs: NOW + HOUR_MS, scheduler: null, control: waiting }).waitingForQuotaUntilMs).toBeNull();
  });
});

import { changeFlags, DEFAULT_FLAGS, MIN_POINTS_PER_HOUR, type FlagsRecord } from '../../../../src/domain/enterprise/collection/controlFlags';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';

describe('kill-switch flags (administrator only, audited, versioned)', () => {
  const ctx = (over: any = {}) => ({ current: DEFAULT_FLAGS, sizeClass: 'small' as const, auth: { allow: true, capability: 'CONFIGURE' } as const, actor: NO_ACTOR, nowMs: NOW, ...over });
  it('defaults: collection enabled (the free floor), scheduled collection OFF (opt-in), no administrator cap', () => {
    expect(DEFAULT_FLAGS).toMatchObject({ collectionEnabled: true, scheduleEnabled: false, maxPointsPerHour: null, version: 0 });
  });
  it('an accepted change bumps the version, keeps the other values and returns an AuditEvent naming what changed', () => {
    const r = changeFlags({ expectedVersion: 0, collectionEnabled: false }, ctx()) as any;
    expect(r.status).toBe('ACCEPTED');
    expect(r.flags).toMatchObject({ version: 1, collectionEnabled: false, scheduleEnabled: false });
    expect(r.audit).toMatchObject({ kind: 'FLAGS_CHANGED', outcome: 'ALLOWED', capability: 'CONFIGURE', reasonCode: 'COLLECTIONENABLED' });
    const r2 = changeFlags({ expectedVersion: 1, scheduleEnabled: true, maxPointsPerHour: 800 }, ctx({ current: r.flags, licence: { state: 'LICENSED', reason: 'ACTIVE_PAID' } })) as any;
    expect(r2.flags).toMatchObject({ version: 2, collectionEnabled: false, scheduleEnabled: true, maxPointsPerHour: 800 });
    expect(changeFlags({ expectedVersion: 2, maxPointsPerHour: null }, ctx({ current: r2.flags, licence: { state: 'LICENSED', reason: 'ACTIVE_PAID' } })).status).toBe('ACCEPTED');
  });
  it('authorisation first (DENIED audit, input not examined); stale version, no-op, cap above the class cap or below the floor, unknown fields and wrong types are rejected', () => {
    for (const auth of [{ allow: false, capability: 'CONFIGURE', reason: 'NOT_ADMINISTRATOR' }, { allow: true, capability: 'COLLECT' }, null, undefined]) {
      expect(changeFlags({ junk: 1 }, ctx({ auth }))).toMatchObject({ status: 'REJECTED', errors: ['UNAUTHORISED'], audit: { outcome: 'DENIED' } });
    }
    expect((changeFlags({ expectedVersion: 5, collectionEnabled: false }, ctx()) as any).errors).toContain('VERSION_CONFLICT');
    expect((changeFlags({ expectedVersion: 0 }, ctx()) as any).errors).toContain('NO_CHANGE_REQUESTED');
    expect((changeFlags({ expectedVersion: 0, maxPointsPerHour: 1600 }, ctx()) as any).errors).toContain('MAX_POINTS_ABOVE_CLASS_CAP');
    expect(changeFlags({ expectedVersion: 0, maxPointsPerHour: 1600 }, ctx({ sizeClass: 'medium' })).status).toBe('ACCEPTED');
    for (const bad of [{ expectedVersion: 0, maxPointsPerHour: MIN_POINTS_PER_HOUR - 1 }, { expectedVersion: 0, maxPointsPerHour: 1.5 }, { expectedVersion: 0, collectionEnabled: 'no' }, { expectedVersion: 0, extra: true }, { collectionEnabled: false }, null, [], 'x']) {
      expect(changeFlags(bad, ctx()).status).toBe('REJECTED');
    }
  });
});

import { rateLimitView, MAX_RETRY_WINDOW_MS } from '../../../../src/domain/enterprise/collection/rateLimitView';
describe('R77 A5 rate-limit state in the coverage view', () => {
  const all = () => COVERAGE_DATASETS.map(k => rec(k));
  const withStop = (stopUntilMs: number, lastStopReason: string | null = 'RATE_LIMITED') => { const c = initialControl(6); return setQuota(c, { ...c.quota, stopUntilMs, lastStopReason }).control as any; };
  it('an active quota stop is PAUSED with the retry window and never implies completeness', () => {
    const v = collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: null, control: withStop(NOW + 40 * 60_000) });
    expect(v.rateLimit).toMatchObject({ state: 'PAUSED', basis: 'QUOTA_STOP', retryAtUtc: new Date(NOW + 40 * 60_000).toISOString(), retryInSeconds: 2400, completeness: 'NOT_ESTABLISHED', stopReason: 'RATE_LIMITED' });
    expect(v.rateLimit.statement).toMatch(/incomplete/);
    expect(v.indicators).toContain('WAITING_FOR_QUOTA');
  });
  it('an expired stop is NONE and NONE is not an all-clear', () => {
    const v = collectionStatusView({ records: all(), rules, nowMs: NOW + HOUR_MS, scheduler: null, control: withStop(NOW + 40 * 60_000) });
    expect(v.rateLimit).toMatchObject({ state: 'NONE', completeness: 'NOT_STATED', retryAtUtc: null });
    expect(v.rateLimit.statement).toMatch(/says nothing about whether the evidence is complete/);
  });
  it('a dataset limited by rate limiting without a stop is DEGRADED, names the datasets and does not invent a retry time', () => {
    const v = collectionStatusView({ records: [...all().filter(r => r.kind !== 'projects'), rec('projects', { state: 'FAILED', reason: 'ADMIN_LISTING_RATE_LIMITED' })], rules, nowMs: NOW, scheduler: null, control: initialControl(6) });
    expect(v.rateLimit).toMatchObject({ state: 'DEGRADED', basis: 'DATASET_REASON', retryAtUtc: null, retryInSeconds: null, datasetsAffected: ['projects'], completeness: 'NOT_ESTABLISHED' });
    expect(v.runCompleteness).toBe('PARTIAL');
  });
  it('a waiting job resume time is PAUSED; the earliest future one is used; past values are ignored', () => {
    const r = rateLimitView({ nowMs: NOW, stopUntilMs: 0, lastStopReason: null, waitResumeAfterMs: [NOW - 5, NOW + 90_000, NOW + 30_000], datasets: [] });
    expect(r).toMatchObject({ state: 'PAUSED', basis: 'JOB_WAIT', retryInSeconds: 30, stopReason: null });
  });
  it('hostile stored values: absurd window is capped and disclosed; NaN, negative, non-integer, wrong types and unsafe reason strings are ignored', () => {
    const far = rateLimitView({ nowMs: NOW, stopUntilMs: NOW + 400 * 86_400_000, lastStopReason: 'RATE_LIMITED', datasets: [] });
    expect(far).toMatchObject({ state: 'PAUSED', retryWindowCapped: true, retryInSeconds: MAX_RETRY_WINDOW_MS / 1000 }); expect(far.statement).toMatch(/no earlier than/);
    for (const bad of [NaN, -1, 1.5, '9999999999999', null, undefined, Infinity, {}]) expect(rateLimitView({ nowMs: NOW, stopUntilMs: bad, lastStopReason: 'x y', waitResumeAfterMs: [bad as any], datasets: [] }).state, String(bad)).toBe('NONE');
    expect(rateLimitView({ nowMs: NOW, stopUntilMs: NOW + 1000, lastStopReason: '<script>alert(1)</script>', datasets: [] }).stopReason).toBeNull();
  });
  it('no holder, job, lineage or point count is exposed and datasets matched by RATE_LIMITED/QUOTA/HTTP_429 only (a look-alike word is not a match)', () => {
    const r = rateLimitView({ nowMs: NOW, stopUntilMs: NOW + 1000, lastStopReason: null, datasets: [{ kind: 'a', reason: 'HTTP_429' }, { kind: 'b', reason: 'QUOTA_EXHAUSTED' }, { kind: 'c', reason: 'NOT_RATE_LIMITEDX' }, { kind: 'd', reason: 'HTTP_4290' }] });
    expect(r.datasetsAffected).toEqual(['a', 'b']);
    expect(Object.keys(r).sort()).toEqual(['basis', 'completeness', 'datasetsAffected', 'retryAtUtc', 'retryInSeconds', 'retryWindowCapped', 'state', 'statement', 'stopReason']);
  });
  it('installation isolation: the view is a pure function of one installation inputs (two installations, no cross-read)', () => {
    const a = collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: null, control: withStop(NOW + 60_000) });
    const b = collectionStatusView({ records: all(), rules, nowMs: NOW, scheduler: null, control: initialControl(6) });
    expect(a.rateLimit.state).toBe('PAUSED'); expect(b.rateLimit.state).toBe('NONE');
  });
});
