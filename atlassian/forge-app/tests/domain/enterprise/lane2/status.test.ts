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

import { classifyDegradation, DEGRADATION_CODES, DEGRADATION_NEXT_STEP } from '../../../../src/domain/enterprise/collection/degradation';
describe('R77 D3 typed reason for degraded coverage', () => {
  const c = (reason: unknown, state: unknown = 'PARTIAL', retryAtUtc: string | null = null) => classifyDegradation({ state, reason, retryAtUtc })?.code;
  it('maps every reason string the collectors produce to one typed code; COMPLETE has none', () => {
    expect(classifyDegradation({ state: 'COMPLETE', reason: null })).toBeNull();
    const table: Array<[string, string]> = [
      ['NOT_COLLECTED', 'NOT_YET_COLLECTED'], ['ADMIN_LISTING_NOT_ATTEMPTED', 'NOT_YET_COLLECTED'], ['ACCESS_GRANTS_NOT_COLLECTED', 'NOT_YET_COLLECTED'], ['SNAPSHOT_PREDATES_ACCESS_GRANTS', 'NOT_YET_COLLECTED'],
      ['ADMIN_LISTING_RATE_LIMITED', 'RATE_LIMITED'], ['HTTP_429', 'RATE_LIMITED'], ['QUOTA_EXHAUSTED', 'RATE_LIMITED'],
      ['PROJECTS_NOT_VISIBLE_TO_APP', 'NOT_PERMITTED'], ['NO_ADMIN_CONTEXT', 'NOT_PERMITTED'], ['ADMIN_LISTING_HTTP_403', 'NOT_PERMITTED'], ['HTTP_401', 'NOT_PERMITTED'],
      ['CONFIG_DISABLED', 'DATASET_DISABLED'], ['DATASET_DISABLED', 'DATASET_DISABLED'],
      ['PROJECT_LIMIT_EXCEEDED', 'TRUNCATED_AT_CAP'], ['TIME_BUDGET_EXCEEDED', 'TRUNCATED_AT_CAP'], ['FT_ACCESS_USERS_PAGE_LIMIT', 'TRUNCATED_AT_CAP'], ['EARLIER_HISTORY_TRUNCATED', 'TRUNCATED_AT_CAP'],
      ['ADMIN_LISTING_HTTP_500', 'PLATFORM_ERROR'], ['HTTP_404', 'PLATFORM_ERROR'], ['JIRA_TIMEOUT', 'PLATFORM_ERROR'], ['ACCOUNT_LISTING_EMPTY_PAGE_NOT_LAST', 'PLATFORM_ERROR'], ['PROJECT_SCHEME_FAILURES:HTTP_500', 'PLATFORM_ERROR'], ['PERMISSION_SCHEMES_NOT_READ', 'PLATFORM_ERROR'],
    ];
    for (const [r, want] of table) expect(c(r), r).toBe(want);
  });
  it('unknown, hostile, oversize or missing reasons and unknown states fall back to UNKNOWN and are never echoed', () => {
    for (const r of [null, undefined, '', 'SOMETHING_NEW', 'NOT_RATE_LIMITEDX', 'LEGACY_ASSERTED_NOT_VERIFIED', '<img src=x onerror=alert(1)> RATE_LIMITED', 'RATE_LIMITED'.padEnd(500, 'X'), 42, {}, ['RATE_LIMITED']]) expect(c(r), String(r)).toBe('UNKNOWN');
    for (const st of ['WEIRD', undefined, null, 7, 'complete']) { expect(classifyDegradation({ state: st, reason: 'RATE_LIMITED' })?.code, String(st)).toBe('UNKNOWN'); }
    const d = classifyDegradation({ state: 'FAILED', reason: 'SOMETHING_NEW_SECRET' })!;
    expect(JSON.stringify(d)).not.toContain('SECRET');
  });
  it('closed code set pinned to the next-step table; RATE_LIMITED states the retry time or that it was not recorded', () => {
    expect(Object.keys(DEGRADATION_NEXT_STEP).sort()).toEqual([...DEGRADATION_CODES].sort());
    expect(DEGRADATION_CODES).toEqual(['NOT_PERMITTED', 'RATE_LIMITED', 'TRUNCATED_AT_CAP', 'DATASET_DISABLED', 'PLATFORM_ERROR', 'NOT_YET_COLLECTED', 'UNKNOWN']);
    expect(classifyDegradation({ state: 'FAILED', reason: 'HTTP_429', retryAtUtc: '2026-12-06T12:40:00.000Z' })!.nextStep).toContain('Retry at or after 2026-12-06T12:40:00.000Z');
    expect(classifyDegradation({ state: 'FAILED', reason: 'HTTP_429' })!.nextStep).toContain('not recorded');
  });
  it('shown per dataset in the coverage view; a missing record is NOT_YET_COLLECTED; no sentence overclaims', () => {
    const records = [rec('accounts'), rec('projects', { state: 'PARTIAL', reason: 'PROJECTS_NOT_VISIBLE_TO_APP' }), rec('permissionSchemes', { state: 'FAILED', reason: 'ADMIN_LISTING_RATE_LIMITED' }), rec('projectSchemeMapping', { state: 'UNKNOWN', reason: null })];   // projectRoles missing
    const c0 = initialControl(6); const ctl = setQuota(c0, { ...c0.quota, stopUntilMs: NOW + 600_000, lastStopReason: 'RATE_LIMITED' }).control as any;
    const v = collectionStatusView({ records, rules, nowMs: NOW, scheduler: null, control: ctl });
    const by = (k: string) => v.datasets.find(d => d.kind === k)!.degradation;
    expect(by('accounts')).toBeNull();
    expect(by('projects')!.code).toBe('NOT_PERMITTED');
    expect(by('permissionSchemes')).toMatchObject({ code: 'RATE_LIMITED' }); expect(by('permissionSchemes')!.nextStep).toContain(new Date(NOW + 600_000).toISOString());
    expect(by('projectSchemeMapping')!.code).toBe('UNKNOWN');
    expect(by('projectRoles')!.code).toBe('NOT_YET_COLLECTED');
    const text = JSON.stringify([v.rateLimit.statement, ...Object.values(DEGRADATION_NEXT_STEP), ...v.datasets.map(d => d.degradation?.nextStep)]);
    for (const banned of [/tamper[- ]evident/i, /complete deletion/i, /all[- ]clear(?! )/i, /fully covered/i, /guarantee/i]) expect(text).not.toMatch(banned);
  });
});
