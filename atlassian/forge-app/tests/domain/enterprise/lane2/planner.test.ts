/**
 * Lane 2 / (5) coverage-aware collection planner: what is attemptable per execution context (ADMIN_INITIATED vs SCHEDULED_APP), the corrective-release
 * coverage invariants (never COMPLETE from pagination end alone; carried-forward and stale labelled with readAt), freshness / staleness rules, and the
 * hand-off to Lane 1's evidence sufficiency check (scheduled-context evidence can never act as a baseline).
 */
import { describe, it, expect } from 'vitest';
import {
  planCollection, finalizeDatasetCoverage, carriedForwardCoverage, notAttemptedCoverage, assessFreshness, withFreshness, defaultStalenessRules, maxAgeMs, contributesComplete, runCompleteness,
  effectiveState, toEvidenceCoverageSummary, worseOf, type DatasetFacts, type DatasetCoverageRecord, type PreviousDataset,
} from '../../../../src/domain/enterprise/collection/planner';
import { isEvidenceSufficient, isEvidencePairComparable, APP_LISTING_ONLY_BASIS } from '../../../../src/domain/enterprise/evidenceRef';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { DAY_MS, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const prev = (over: Partial<PreviousDataset> = {}): PreviousDataset => ({ runId: 'run-1', contextKind: 'SCHEDULED_APP', state: 'COMPLETE', readAtMs: NOW - DAY_MS, basis: 'B', reason: null, ...over });
const byKind = (p: ReturnType<typeof planCollection>) => Object.fromEntries(p.items.map(i => [i.kind, i]));

describe('what is attemptable per execution context', () => {
  it('ADMIN_INITIATED FULL: every dataset is collected (grants as the administrator); projects can reach COMPLETE; the ceiling is COMPLETE everywhere', () => {
    const p = planCollection({ contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL' });
    expect(p.datasets).toEqual(['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles', 'globalAdminGroups']);
    expect(p.notAttempted).toEqual([]);
    const k = byKind(p);
    expect(k.accounts).toMatchObject({ identity: 'asApp', ceiling: 'COMPLETE' });
    expect(k.projects).toMatchObject({ identity: 'asApp', ceiling: 'COMPLETE', basis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID' });
    for (const g of ['permissionSchemes', 'projectSchemeMapping', 'projectRoles']) expect(k[g]).toMatchObject({ action: 'COLLECT', identity: 'asUser', ceiling: 'COMPLETE' });
  });
  it('SCHEDULED_APP FULL with nothing proven: accounts and the APP listing only; projects capped at UNKNOWN (APP_LISTING_ONLY); grants NOT attempted (no quota spent on unproven endpoints)', () => {
    const p = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'FULL' });
    const k = byKind(p);
    expect(k.accounts).toMatchObject({ action: 'COLLECT', identity: 'asApp', ceiling: 'COMPLETE' });
    expect(k.projects).toMatchObject({ action: 'COLLECT', identity: 'asApp', ceiling: 'PARTIAL', basis: APP_LISTING_ONLY_BASIS, reason: 'APP_VISIBILITY_ONLY' });
    for (const g of ['permissionSchemes', 'projectSchemeMapping', 'projectRoles']) expect(k[g]).toMatchObject({ action: 'NOT_ATTEMPTED', identity: null, ceiling: 'UNKNOWN', reason: 'APP_READABILITY_UNVERIFIED' });
    expect(p.datasets).toEqual(expect.arrayContaining(['accounts', 'projects']));
    expect(p.datasets).not.toContain('projectSchemeMapping');
    expect(p.notAttempted.map(n => n.kind).sort()).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    for (const d of p.items) expect(d.identity === 'asUser').toBe(false);                 // a scheduled plan never plans an asUser read
  });
  it('a DENIED app read is NO_ADMIN_CONTEXT; a SUPPORTED one is collected asApp (and the projects ceiling stays UNKNOWN)', () => {
    const p = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'FULL', appReadability: { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'DENIED', projectRoles: 'DENIED' } });
    const k = byKind(p);
    expect(k.permissionSchemes).toMatchObject({ action: 'COLLECT', identity: 'asApp', ceiling: 'COMPLETE' });
    expect(k.projectSchemeMapping).toMatchObject({ action: 'NOT_ATTEMPTED', reason: 'NO_ADMIN_CONTEXT' });
    expect(k.projectRoles).toMatchObject({ action: 'NOT_ATTEMPTED', reason: 'NO_ADMIN_CONTEXT' });
    expect(k.projects.ceiling).toBe('PARTIAL');            // never COMPLETE from the schedule alone
  });
  it('SHALLOW collects accounts and projects only; deep datasets are carried forward from the SAME context or not attempted; global-admin detection is a FULL step', () => {
    const p = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'SHALLOW', previous: { permissionSchemes: prev() } });
    expect(p.datasets).toEqual(['accounts', 'projects']);
    const k = byKind(p);
    expect(k.permissionSchemes).toMatchObject({ action: 'CARRY_FORWARD', carriedFrom: { runId: 'run-1' } });
    expect(k.projectSchemeMapping).toMatchObject({ action: 'NOT_ATTEMPTED', reason: 'NOT_IN_SHALLOW_PLAN' });
    expect(k.globalAdminGroups).toBeUndefined();
  });
  it('NEVER carries a dataset forward across contexts: one record is one context (an administrator dataset is not borrowed by a scheduled run, nor the reverse)', () => {
    const sched = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'SHALLOW', previous: { permissionSchemes: prev({ contextKind: 'ADMIN_INITIATED' }) } });
    expect(byKind(sched).permissionSchemes).toMatchObject({ action: 'NOT_ATTEMPTED', reason: 'CROSS_CONTEXT_CARRY_FORWARD_REFUSED' });
    const admin = planCollection({ contextKind: 'ADMIN_INITIATED', collectionKind: 'SHALLOW', previous: { projectRoles: prev({ contextKind: 'SCHEDULED_APP' }), permissionSchemes: prev({ contextKind: 'ADMIN_INITIATED' }) } });
    expect(byKind(admin).projectRoles).toMatchObject({ action: 'NOT_ATTEMPTED', reason: 'CROSS_CONTEXT_CARRY_FORWARD_REFUSED' });
    expect(byKind(admin).permissionSchemes.action).toBe('CARRY_FORWARD');
  });
  it('rejects an invalid plan input', () => {
    expect(() => planCollection(null as any)).toThrow('PLAN_INPUT_INVALID');
    expect(() => planCollection({ contextKind: 'WEB' as any, collectionKind: 'FULL' })).toThrow('PLAN_INPUT_INVALID');
    expect(() => planCollection({ contextKind: 'ADMIN_INITIATED', collectionKind: 'DEEP' as any })).toThrow('PLAN_INPUT_INVALID');
  });
});

describe('coverage invariants: COMPLETE is never derived from the end of pagination alone', () => {
  const adminPlan = planCollection({ contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL' });
  const schedPlan = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'FULL' });
  const item = (p: typeof adminPlan, k: string) => p.items.find(i => i.kind === k)!;
  const ctx = { nowMs: NOW, readAtMs: NOW - 5_000 };
  const fin = (p: typeof adminPlan, f: DatasetFacts, c: 'ADMIN_INITIATED' | 'SCHEDULED_APP' = 'ADMIN_INITIATED') => finalizeDatasetCoverage(item(p, f.kind), f, ctx, c);

  it('accounts: COMPLETE only when the listing ended on an empty page without anomaly; an anomaly is UNKNOWN; an interrupted or not-ended listing is UNKNOWN; a failure is FAILED', () => {
    const base = { kind: 'accounts' as const, endedOnEmptyPage: true, anomaly: null, failureCode: null, interrupted: false };
    expect(fin(adminPlan, base)).toMatchObject({ state: 'COMPLETE', freshness: 'FRESH', readAtMs: ctx.readAtMs, identity: 'asApp' });
    expect(fin(adminPlan, { ...base, anomaly: 'REPEATED_PAGE' })).toMatchObject({ state: 'UNKNOWN', reason: 'ACCOUNT_LISTING_REPEATED_PAGE' });
    expect(fin(adminPlan, { ...base, endedOnEmptyPage: false })).toMatchObject({ state: 'UNKNOWN' });
    expect(fin(adminPlan, { ...base, interrupted: true })).toMatchObject({ state: 'UNKNOWN' });
    expect(fin(adminPlan, { ...base, failureCode: 'RATE_LIMITED' })).toMatchObject({ state: 'FAILED', reason: 'ACCOUNT_LISTING_RATE_LIMITED' });
  });
  it('projects (administrator context): COMPLETE only with the administrator listing compared and the same project IDs; pagination end alone is UNKNOWN; hidden projects PARTIAL; every comparison failure is explicit', () => {
    const base = { kind: 'projects' as const, paginationEnded: true, anomaly: null, failureCode: null, interrupted: false };
    const cmp = (over: Partial<NonNullable<Extract<DatasetFacts, { kind: 'projects' }>['adminComparison']>> = {}) => ({ attempted: true, failureCode: null, anomaly: null, sameProjectIds: true, notVisibleToAppCount: 0, appOnlyCount: 0, ...over });
    expect(fin(adminPlan, { ...base, adminComparison: cmp() })).toMatchObject({ state: 'COMPLETE', reason: null });
    expect(fin(adminPlan, { ...base, adminComparison: null })).toMatchObject({ state: 'UNKNOWN', reason: 'APP_VISIBILITY_ONLY' });     // no comparison = never COMPLETE
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ attempted: false }) })).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_NOT_ATTEMPTED' });
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ notVisibleToAppCount: 3, sameProjectIds: false }) })).toMatchObject({ state: 'PARTIAL', reason: 'PROJECTS_NOT_VISIBLE_TO_APP' });
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ appOnlyCount: 1, sameProjectIds: false }) })).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_NOT_SUPERSET_OF_APP_LISTING' });
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ failureCode: 'HTTP_403' }) })).toMatchObject({ state: 'FAILED', reason: 'ADMIN_LISTING_HTTP_403' });
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ anomaly: 'EMPTY_PAGE_NOT_LAST' }) })).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_EMPTY_PAGE_NOT_LAST' });
    expect(fin(adminPlan, { ...base, adminComparison: cmp({ sameProjectIds: false }) })).toMatchObject({ state: 'UNKNOWN', reason: 'PROJECT_IDS_NOT_COMPARED' });
    expect(fin(adminPlan, { ...base, anomaly: 'TOTAL_EXCEEDED', adminComparison: cmp() })).toMatchObject({ state: 'UNKNOWN', reason: 'APP_LISTING_TOTAL_EXCEEDED' });
    expect(fin(adminPlan, { ...base, interrupted: true, adminComparison: cmp() })).toMatchObject({ state: 'UNKNOWN' });
    expect(fin(adminPlan, { ...base, failureCode: 'HTTP_500', adminComparison: cmp() })).toMatchObject({ state: 'FAILED' });
  });
  it('projects (SCHEDULED_APP): capped at UNKNOWN whatever the collector claims, even with a claimed admin comparison; a derived statement from an earlier administrator run can say PARTIAL, never COMPLETE, and is labelled with its source', () => {
    const base = { kind: 'projects' as const, paginationEnded: true, anomaly: null, failureCode: null, interrupted: false };
    const lying = { attempted: true, failureCode: null, anomaly: null, sameProjectIds: true, notVisibleToAppCount: 0, appOnlyCount: 0 };
    const r = fin(schedPlan, { ...base, adminComparison: lying }, 'SCHEDULED_APP');
    expect(r).toMatchObject({ state: 'UNKNOWN', reason: 'APP_VISIBILITY_ONLY', basis: APP_LISTING_ONLY_BASIS, contextKind: 'SCHEDULED_APP' });
    expect(fin(schedPlan, { ...base, adminComparison: null }, 'SCHEDULED_APP').state).toBe('UNKNOWN');
    const derived = fin(schedPlan, { ...base, adminComparison: null, derivedAdminComparison: { runId: 'run-admin-1', readAtMs: NOW - 3 * DAY_MS, missingCount: 7 } }, 'SCHEDULED_APP');
    expect(derived).toMatchObject({ state: 'PARTIAL', reason: 'DERIVED_FROM_EARLIER_ADMIN_RUN:PROJECTS_NOT_VISIBLE_TO_APP', derivedFrom: { runId: 'run-admin-1', readAtMs: NOW - 3 * DAY_MS } });
    const none = fin(schedPlan, { ...base, adminComparison: null, derivedAdminComparison: { runId: 'run-admin-1', readAtMs: NOW - 3 * DAY_MS, missingCount: 0 } }, 'SCHEDULED_APP');
    expect(none.state).toBe('UNKNOWN');                                                      // nothing missing in the old comparison still does not make today's listing complete
  });
  it('the grant datasets: permission schemes need schemes read; mapping and roles are COMPLETE only when every project was read, PARTIAL when some failed, FAILED when none was read', () => {
    expect(fin(adminPlan, { kind: 'permissionSchemes', schemesRead: 6, failureCode: null })).toMatchObject({ state: 'COMPLETE' });
    expect(fin(adminPlan, { kind: 'permissionSchemes', schemesRead: 0, failureCode: null })).toMatchObject({ state: 'FAILED', reason: 'PERMISSION_SCHEMES_NOT_READ' });
    expect(fin(adminPlan, { kind: 'permissionSchemes', schemesRead: 0, failureCode: 'HTTP_403' })).toMatchObject({ state: 'FAILED', reason: 'PERMISSION_SCHEMES_HTTP_403' });
    const m = (over: any = {}) => ({ kind: 'projectSchemeMapping' as const, attempted: 25, read: 25, failed: 0, interrupted: false, failureCode: null, ...over });
    expect(fin(adminPlan, m())).toMatchObject({ state: 'COMPLETE' });
    expect(fin(adminPlan, m({ read: 22, failed: 3 }))).toMatchObject({ state: 'PARTIAL', reason: 'PROJECT_SCHEME_FAILURES:3_OF_25' });
    expect(fin(adminPlan, m({ read: 0, failed: 25 }))).toMatchObject({ state: 'FAILED' });
    expect(fin(adminPlan, m({ read: 10, failed: 0, interrupted: true }))).toMatchObject({ state: 'PARTIAL', reason: 'PROJECT_SCHEME_INTERRUPTED' });
    expect(fin(adminPlan, m({ read: 10 }))).toMatchObject({ state: 'PARTIAL', reason: 'PROJECT_SCHEME_NOT_ALL_READ' });
    expect(fin(adminPlan, m({ attempted: 0, read: 0 }))).toMatchObject({ state: 'UNKNOWN', reason: 'PROJECT_SCHEME_NO_PROJECTS_ATTEMPTED' });
    const r = { kind: 'projectRoles' as const, attempted: 25, read: 25, failed: 0, interrupted: false, failureCode: null };
    expect(fin(adminPlan, r)).toMatchObject({ state: 'COMPLETE' });
    expect(fin(adminPlan, { ...r, failureCode: 'HTTP_403', read: 5 })).toMatchObject({ state: 'PARTIAL', reason: 'PROJECT_ROLES_HTTP_403' });
  });
  it('a record can never be more favourable than its plan ceiling (a context cannot establish more than it can)', () => {
    const cappedPlan = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'FULL', appReadability: { permissionSchemes: 'SUPPORTED' } });
    const ok = finalizeDatasetCoverage(cappedPlan.items.find(i => i.kind === 'permissionSchemes')!, { kind: 'permissionSchemes', schemesRead: 3, failureCode: null }, ctx, 'SCHEDULED_APP');
    expect(ok.state).toBe('COMPLETE');
    expect(worseOf('COMPLETE', 'UNKNOWN')).toBe('UNKNOWN');
    expect(worseOf('FAILED', 'COMPLETE')).toBe('FAILED');
  });
  it('refuses to finalize a dataset that was not collected, or facts for another dataset', () => {
    expect(() => finalizeDatasetCoverage(item(schedPlan, 'projectRoles'), { kind: 'projectRoles', attempted: 1, read: 1, failed: 0, interrupted: false, failureCode: null }, ctx, 'SCHEDULED_APP')).toThrow('FINALIZE_INPUT_INVALID');
    expect(() => finalizeDatasetCoverage(item(adminPlan, 'accounts'), { kind: 'permissionSchemes', schemesRead: 1, failureCode: null }, ctx, 'ADMIN_INITIATED')).toThrow('FINALIZE_INPUT_INVALID');
  });
});

describe('carried-forward, stale and not-attempted datasets', () => {
  const plan = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'SHALLOW', appReadability: { permissionSchemes: 'SUPPORTED' }, previous: { permissionSchemes: prev({ state: 'COMPLETE', readAtMs: NOW - 2 * DAY_MS, runId: 'run-keep' }) } });
  const rules = defaultStalenessRules(DAY_MS, 7 * DAY_MS);
  it('carried forward keeps its ORIGINAL readAt and state, is labelled CARRIED_FORWARD with its source run, and is not COMPLETE-and-FRESH', () => {
    const rec = carriedForwardCoverage(plan.items.find(i => i.kind === 'permissionSchemes')!, 'SCHEDULED_APP');
    expect(rec).toMatchObject({ freshness: 'CARRIED_FORWARD', readAtMs: NOW - 2 * DAY_MS, carriedFromRunId: 'run-keep', state: 'COMPLETE', reason: 'CARRIED_FORWARD' });
    expect(contributesComplete(rec)).toBe(false);
    expect(effectiveState(rec)).toBe('UNKNOWN');
  });
  it('the ceiling still caps a carried-forward state when the app read was never proven (fail closed: a scheduled run cannot carry forward more than its context could establish)', () => {
    const p = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'SHALLOW', previous: { permissionSchemes: prev() } });
    expect(carriedForwardCoverage(p.items.find(i => i.kind === 'permissionSchemes')!, 'SCHEDULED_APP').state).toBe('UNKNOWN');
  });
  it('a not-attempted dataset is UNKNOWN with no readAt and UNAVAILABLE freshness, carrying the reason', () => {
    const p = planCollection({ contextKind: 'SCHEDULED_APP', collectionKind: 'FULL' });
    expect(notAttemptedCoverage(p.items.find(i => i.kind === 'projectRoles')!, 'SCHEDULED_APP')).toMatchObject({ state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtMs: null, reason: 'APP_READABILITY_UNVERIFIED' });
    expect(() => carriedForwardCoverage(p.items.find(i => i.kind === 'accounts')!, 'SCHEDULED_APP')).toThrow('CARRY_FORWARD_INPUT_INVALID');
    expect(() => notAttemptedCoverage(p.items.find(i => i.kind === 'accounts')!, 'SCHEDULED_APP')).toThrow('NOT_ATTEMPTED_INPUT_INVALID');
  });
  it('staleness rules (FEAS 4.3): scheduled shallow 2 x interval, scheduled deep 2 x reconciliation interval, administrator 30 days; STALE never contributes COMPLETE', () => {
    expect(maxAgeMs('accounts', 'SCHEDULED_APP', rules)).toBe(2 * DAY_MS);
    expect(maxAgeMs('projects', 'SCHEDULED_APP', rules)).toBe(2 * DAY_MS);
    expect(maxAgeMs('projectRoles', 'SCHEDULED_APP', rules)).toBe(14 * DAY_MS);
    expect(maxAgeMs('projectRoles', 'ADMIN_INITIATED', rules)).toBe(30 * DAY_MS);
    const mk = (over: Partial<DatasetCoverageRecord>): DatasetCoverageRecord => ({ kind: 'accounts', state: 'COMPLETE', freshness: 'FRESH', readAtMs: NOW - HOUR_MS, identity: 'asApp', basis: 'B', reason: null, contextKind: 'SCHEDULED_APP', carriedFromRunId: null, derivedFrom: null, ...over });
    expect(assessFreshness(mk({}), NOW, rules)).toBe('FRESH');
    expect(assessFreshness(mk({ readAtMs: NOW - 2 * DAY_MS }), NOW, rules)).toBe('FRESH');            // exactly 2 x interval is not yet stale
    expect(assessFreshness(mk({ readAtMs: NOW - 2 * DAY_MS - 1 }), NOW, rules)).toBe('STALE');
    const stale = withFreshness(mk({ readAtMs: NOW - 3 * DAY_MS }), NOW, rules);
    expect(stale.freshness).toBe('STALE');
    expect(contributesComplete(stale)).toBe(false);
    expect(effectiveState(stale)).toBe('UNKNOWN');
    expect(assessFreshness(mk({ kind: 'projectRoles', freshness: 'CARRIED_FORWARD', readAtMs: NOW - 10 * DAY_MS }), NOW, rules)).toBe('CARRIED_FORWARD');
    expect(assessFreshness(mk({ kind: 'projectRoles', freshness: 'CARRIED_FORWARD', readAtMs: NOW - 15 * DAY_MS }), NOW, rules)).toBe('STALE');
    expect(assessFreshness(mk({ readAtMs: null, freshness: 'UNAVAILABLE' }), NOW, rules)).toBe('UNAVAILABLE');
    expect(assessFreshness(mk({ contextKind: 'ADMIN_INITIATED', readAtMs: NOW - 29 * DAY_MS }), NOW, rules)).toBe('FRESH');
    expect(assessFreshness(mk({ contextKind: 'ADMIN_INITIATED', readAtMs: NOW - 31 * DAY_MS }), NOW, rules)).toBe('STALE');
  });
  it('clock regression: a readAt slightly in the future (inside the skew tolerance) is age zero; far in the future fails closed as STALE', () => {
    const mk = (readAtMs: number): DatasetCoverageRecord => ({ kind: 'accounts', state: 'COMPLETE', freshness: 'FRESH', readAtMs, identity: 'asApp', basis: 'B', reason: null, contextKind: 'SCHEDULED_APP', carriedFromRunId: null, derivedFrom: null });
    expect(assessFreshness(mk(NOW + 30_000), NOW, rules)).toBe('FRESH');
    expect(assessFreshness(mk(NOW + 10 * 60_000), NOW, rules)).toBe('STALE');
  });
});

describe('hand-off to Lane 1: scheduled-context and non-fresh evidence can never act as a baseline', () => {
  const completeRec = (kind: any, ctxKind: 'ADMIN_INITIATED' | 'SCHEDULED_APP' = 'ADMIN_INITIATED', over: Partial<DatasetCoverageRecord> = {}): DatasetCoverageRecord => ({ kind, state: 'COMPLETE', freshness: 'FRESH', readAtMs: NOW, identity: 'asApp', basis: kind === 'projects' ? 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID' : 'B', reason: null, contextKind: ctxKind, carriedFromRunId: null, derivedFrom: null, ...over });
  const ref = (summary: ReturnType<typeof toEvidenceCoverageSummary>, context: 'ADMIN_INITIATED' | 'SCHEDULED_APP', id = 'snap-1', at = '2026-12-06T10:00:00.000Z') => ({
    snapshotId: id, contentHash: sha256Hex(id), hashKind: 'CONTENT_HASH' as const, evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: context, collectedAtUtc: at, coverage: summary,
  });
  it('an all-COMPLETE and FRESH administrator run is sufficient for every purpose and runCompleteness is COMPLETE', () => {
    const recs = COVERAGE_DATASETS.map(k => completeRec(k));
    expect(runCompleteness(recs)).toBe('COMPLETE');
    const s = toEvidenceCoverageSummary(recs, { projectIdentityPresent: true });
    expect(s.overall).toBe('COMPLETE');
    for (const purpose of ['BASELINE_FOR_DECISION', 'VERIFY_REMEDIATION', 'DRIFT_COMPARE'] as const) expect(isEvidenceSufficient(ref(s, 'ADMIN_INITIATED'), purpose).sufficient).toBe(true);
  });
  it('a scheduled run (projects UNKNOWN on the app listing, grants not attempted) is NOT sufficient for a baseline, a verification or a drift comparison; its claim cannot be inflated', () => {
    const recs = [completeRec('accounts', 'SCHEDULED_APP'), completeRec('projects', 'SCHEDULED_APP', { state: 'UNKNOWN', basis: APP_LISTING_ONLY_BASIS, reason: 'APP_VISIBILITY_ONLY' }),
      ...(['permissionSchemes', 'projectSchemeMapping', 'projectRoles'] as const).map(k => completeRec(k, 'SCHEDULED_APP', { state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtMs: null }))];
    expect(runCompleteness(recs)).toBe('PARTIAL');
    const s = toEvidenceCoverageSummary(recs, { projectIdentityPresent: true });
    expect(s.overall).toBe('UNKNOWN');
    expect(s.projectsBasis).toBe(APP_LISTING_ONLY_BASIS);
    for (const purpose of ['BASELINE_FOR_DECISION', 'VERIFY_REMEDIATION', 'DRIFT_COMPARE'] as const) {
      const r = isEvidenceSufficient(ref(s, 'SCHEDULED_APP'), purpose);
      expect(r.sufficient).toBe(false);
      expect(r.reasons.some(x => x.code === 'DATASET_NOT_COMPLETE')).toBe(true);
    }
    expect(isEvidenceSufficient(ref(s, 'SCHEDULED_APP'), 'BASELINE_FOR_DECISION').reasons.some(x => x.code === 'SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE')).toBe(true);
    // a hand-forged "all COMPLETE" summary with the app-listing basis is rejected by Lane 1's own consistency rule
    const forged = { ...s, datasets: Object.fromEntries(COVERAGE_DATASETS.map(k => [k, 'COMPLETE'])), overall: 'COMPLETE' } as any;
    expect(isEvidenceSufficient(ref(forged, 'SCHEDULED_APP'), 'BASELINE_FOR_DECISION').sufficient).toBe(false);
  });
  it('a COMPLETE dataset that is carried forward or stale is reported to Lane 1 as UNKNOWN, so it can satisfy no purpose', () => {
    for (const freshness of ['CARRIED_FORWARD', 'STALE'] as const) {
      const recs = COVERAGE_DATASETS.map(k => completeRec(k, 'ADMIN_INITIATED', k === 'projectRoles' ? { freshness } : {}));
      expect(runCompleteness(recs)).toBe('PARTIAL');
      const s = toEvidenceCoverageSummary(recs, { projectIdentityPresent: true });
      expect(s.datasets.projectRoles).toBe('UNKNOWN');
      expect(isEvidenceSufficient(ref(s, 'ADMIN_INITIATED'), 'BASELINE_FOR_DECISION')).toMatchObject({ sufficient: false, reasons: expect.arrayContaining([{ code: 'DATASET_NOT_COMPLETE', dataset: 'projectRoles' }]) });
    }
  });
  it('a dataset missing from the records is UNKNOWN; legacy, truncated history and missing project identity flow through', () => {
    const recs = COVERAGE_DATASETS.filter(k => k !== 'projectRoles').map(k => completeRec(k));
    expect(toEvidenceCoverageSummary(recs, { projectIdentityPresent: true }).datasets.projectRoles).toBe('UNKNOWN');
    const all = COVERAGE_DATASETS.map(k => completeRec(k));
    const s = toEvidenceCoverageSummary(all, { legacy: true, historyTruncated: true, projectIdentityPresent: false });
    expect(s).toMatchObject({ legacy: true, historyTruncated: true, projectIdentityPresent: false });
  });
  it('a scheduled pair is not a drift pair and never comparable with an administrator run (difference of coverage, not drift)', () => {
    const adminRecs = COVERAGE_DATASETS.map(k => completeRec(k));
    const a = ref(toEvidenceCoverageSummary(adminRecs, { projectIdentityPresent: true }), 'ADMIN_INITIATED', 'snap-a', '2026-12-05T10:00:00.000Z');
    const b = ref(toEvidenceCoverageSummary(adminRecs, { projectIdentityPresent: true }), 'SCHEDULED_APP', 'snap-b', '2026-12-06T10:00:00.000Z');
    expect(isEvidencePairComparable(a, b)).toMatchObject({ comparable: false, reasons: [{ code: 'CONTEXT_MISMATCH' }] });
  });
});
