/**
 * Coverage-aware collection planner (E03 + E02 invariants; r64_scheduled_execution_feasibility.md sections 3, 4.2, 4.3; SCALE 1.8 to 1.10).
 *
 * 1. `planCollection`: for each dataset and execution context, what is ATTEMPTABLE and what is the best coverage state it can ever reach (`ceiling`).
 *      ADMIN_INITIATED  every dataset (asUser for grants after the server-side isJiraAdmin check); projects can reach COMPLETE through the admin listing comparison.
 *      SCHEDULED_APP    asApp only: accounts (COMPLETE possible), the app project listing (ceiling UNKNOWN, basis APP_LISTING_ONLY: NEVER COMPLETE from the schedule),
 *                       and the grant datasets ONLY where the app's read access was proven (`appReadability`); an unproven or denied dataset is NOT_ATTEMPTED with
 *                       a reason (NO_ADMIN_CONTEXT / APP_READABILITY_UNVERIFIED), so no quota is spent on a request known or presumed to be refused.
 *    A SHALLOW plan collects accounts and projects only; deep datasets are CARRIED_FORWARD from the last run of the SAME context (never across contexts: one
 *    record is one context) or NOT_ATTEMPTED.
 * 2. `finalizeDatasetCoverage`: the corrective-release invariants as code.
 *      - COMPLETE is never derived from the end of pagination or an HTTP 200 alone: accounts need an empty-page end without anomaly; projects need the administrator
 *        listing comparison with identical project IDs; grant datasets need every project read.
 *      - the result is capped by the plan's ceiling (a scheduled run cannot claim more than its context can establish);
 *      - an anomaly or an interrupted listing is UNKNOWN; a failed read is FAILED; a carried-forward dataset keeps its ORIGINAL readAt and is labelled
 *        CARRIED_FORWARD (or STALE past its maximum age) and never contributes COMPLETE.
 * 3. Freshness: `assessFreshness` (staleness rules of FEAS 4.3), `toEvidenceCoverageSummary` (what Lane 1's isEvidenceSufficient may see: a COMPLETE dataset that is
 *    not FRESH is reported as UNKNOWN, so carried-forward or stale evidence can never satisfy a baseline, a verification or a drift comparison).
 * Personal data: counts and reason codes only.
 */
import { COVERAGE_DATASETS, overallState, type CoverageState } from '../../../resolvers/coverage';
import type { CollectionContext, DatasetName, EvidenceCoverageSummary } from '../evidenceRef';
import { APP_LISTING_ONLY_BASIS } from '../evidenceRef';
import type { CollectionKind } from './jobModel';
import { type ProgressKey } from './checkpoint';
import { COLLECTION_POLICY, DAY_MS } from './policy';

export type DatasetIdentityKind = 'asUser' | 'asApp';
export type Freshness = 'FRESH' | 'CARRIED_FORWARD' | 'STALE' | 'UNAVAILABLE';
export type AppReadability = 'SUPPORTED' | 'DENIED' | 'UNVERIFIED';
export type AppReadableKey = 'permissionSchemes' | 'projectSchemeMapping' | 'projectRoles' | 'globalAdminGroups';
export const DEEP_DATASETS: readonly DatasetName[] = ['permissionSchemes', 'projectSchemeMapping', 'projectRoles'];
export const SHALLOW_DATASETS: readonly DatasetName[] = ['accounts', 'projects'];

export interface PreviousDataset { readonly runId: string; readonly contextKind: CollectionContext; readonly state: CoverageState; readonly readAtMs: number; readonly basis: string; readonly reason: string | null }
export interface PlanInput {
  readonly contextKind: CollectionContext;
  readonly collectionKind: CollectionKind;
  /** Proven read access of the app identity (from the S08 spike or a runtime probe). Default for every key: UNVERIFIED. */
  readonly appReadability?: Partial<Record<AppReadableKey, AppReadability>>;
  /** The last COMMITTED run's datasets (any context; a different context is ignored with a reason, never merged). */
  readonly previous?: Partial<Record<DatasetName, PreviousDataset>>;
}
export interface DatasetPlanItem {
  readonly kind: ProgressKey;
  readonly action: 'COLLECT' | 'CARRY_FORWARD' | 'NOT_ATTEMPTED';
  readonly identity: DatasetIdentityKind | null;
  /** Best coverage state this dataset can reach in this context. */
  readonly ceiling: CoverageState;
  readonly basis: string;
  readonly reason: string | null;
  readonly carriedFrom: { readonly runId: string; readonly readAtMs: number; readonly state: CoverageState } | null;
}
export interface CollectionPlan {
  readonly contextKind: CollectionContext;
  readonly collectionKind: CollectionKind;
  readonly items: readonly DatasetPlanItem[];
  /** Datasets this job collects (the job plan). */
  readonly datasets: readonly ProgressKey[];
  /** Datasets this job does not collect, with the reason; carried-forward ones are listed in `items` only. */
  readonly notAttempted: ReadonlyArray<{ readonly kind: ProgressKey; readonly reason: string }>;
}

/** What a finished accounts listing establishes, and no more: every page was read in order up to an empty page and no shift between pages (a repeated or skipped record) was seen. Accounts added or removed while the pages were read cannot be excluded: an account removed and another added at the same position leaves no trace. */
export const ACCOUNTS_BASIS = 'ALL_PAGES_READ_NO_SHIFT_SEEN';
/** The coverage basis stored with the evidence: what was established, then when the first and the last accepted read of the dataset happened (the last is the seal, which follows the last read in the same step). */
export const readTimesBasis = (basis: string, firstMs: number | null | undefined, lastMs: number): string => `${basis.slice(0, 200)};first_read=${typeof firstMs === 'number' && Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : 'unknown'};last_read=${new Date(lastMs).toISOString()}`.slice(0, 300);
/** The disclosure that belongs to an accounts listing read page by page; shown wherever the accounts coverage is shown. */
export const ACCOUNTS_PAGING_DISCLOSURE = 'Accounts added or removed while the pages were read cannot be excluded.';
const iso = (basis: string, tag: string): string => { const m = new RegExp(`;${tag}=([0-9T:.-]+Z|unknown)`).exec(basis); return m ? m[1] : 'unknown'; };
/** The one sentence every surface (screen, coverage.csv, PDF, sharded summary) shows about a dataset's coverage basis: what was established, when it was first and last read, and for accounts what a paged read cannot exclude. */
export const basisStatement = (kind: string, basis: string): string =>
  `Basis: ${basis.split(';')[0] || 'UNSPECIFIED'}. Read from ${iso(basis, 'first_read')} to ${iso(basis, 'last_read')}.${kind === 'accounts' ? ` ${ACCOUNTS_PAGING_DISCLOSURE}` : ''}`;
export const firstReadOfBasis = (basis: string): number | null => { const m = /;first_read=([0-9T:.-]+Z)/.exec(basis); const t = m ? Date.parse(m[1]) : NaN; return Number.isFinite(t) ? t : null; };
const item = (kind: ProgressKey, action: DatasetPlanItem['action'], identity: DatasetIdentityKind | null, ceiling: CoverageState, basis: string, reason: string | null, carriedFrom: DatasetPlanItem['carriedFrom'] = null): DatasetPlanItem =>
  Object.freeze({ kind, action, identity, ceiling, basis, reason, carriedFrom });

export function planCollection(input: PlanInput): CollectionPlan {
  if (!input || (input.contextKind !== 'ADMIN_INITIATED' && input.contextKind !== 'SCHEDULED_APP') || (input.collectionKind !== 'SHALLOW' && input.collectionKind !== 'FULL')) throw new Error('PLAN_INPUT_INVALID');
  const { contextKind, collectionKind } = input;
  const admin = contextKind === 'ADMIN_INITIATED';
  const read = (k: AppReadableKey): AppReadability => input.appReadability?.[k] ?? 'UNVERIFIED';
  const items: DatasetPlanItem[] = [];

  const carry = (kind: DatasetName, notCollectedReason: string, ceiling: CoverageState, basis: string): DatasetPlanItem => {
    const prev = input.previous?.[kind];
    if (!prev) return item(kind, 'NOT_ATTEMPTED', null, ceiling, basis, notCollectedReason);
    if (prev.contextKind !== contextKind) return item(kind, 'NOT_ATTEMPTED', null, ceiling, basis, 'CROSS_CONTEXT_CARRY_FORWARD_REFUSED');
    return item(kind, 'CARRY_FORWARD', null, ceiling, basis, null, { runId: prev.runId, readAtMs: prev.readAtMs, state: prev.state });
  };
  const appGrant = (kind: AppReadableKey & DatasetName, basis: string): DatasetPlanItem => {
    const r = read(kind);
    if (r === 'SUPPORTED') return item(kind, 'COLLECT', 'asApp', 'COMPLETE', basis, null);
    return carry(kind, r === 'DENIED' ? 'NO_ADMIN_CONTEXT' : 'APP_READABILITY_UNVERIFIED', 'UNKNOWN', 'NOT_ATTEMPTED_IN_CONTEXT');
  };

  // Shallow datasets: always collected.
  items.push(item('accounts', 'COLLECT', 'asApp', 'COMPLETE', ACCOUNTS_BASIS, null));
  items.push(admin
    ? item('projects', 'COLLECT', 'asApp', 'COMPLETE', 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', null)
    // Ceiling PARTIAL, not COMPLETE: the schedule alone can never establish completeness; the only better-than-UNKNOWN statement it may carry is a PARTIAL derived
    // from an EARLIER administrator run (labelled so, FEAS 3 and 4.2).
    : item('projects', 'COLLECT', 'asApp', 'PARTIAL', APP_LISTING_ONLY_BASIS, 'APP_VISIBILITY_ONLY'));

  // Deep datasets.
  if (collectionKind === 'SHALLOW') {
    // The ceiling of a carried dataset is what its context could establish: administrator COMPLETE; scheduled COMPLETE only where the app's read was proven.
    for (const k of DEEP_DATASETS) items.push(carry(k, 'NOT_IN_SHALLOW_PLAN', admin || read(k as AppReadableKey) === 'SUPPORTED' ? 'COMPLETE' : 'UNKNOWN', 'CARRIED_FORWARD_OR_NOT_COLLECTED'));
  } else if (admin) {
    items.push(item('permissionSchemes', 'COLLECT', 'asUser', 'COMPLETE', 'GET /permissionscheme?expand=all', null));
    items.push(item('projectSchemeMapping', 'COLLECT', 'asUser', 'COMPLETE', 'GET /project/{key}/permissionscheme', null));
    items.push(item('projectRoles', 'COLLECT', 'asUser', 'COMPLETE', 'GET /project/{key}/role and /role/{id}', null));
  } else {
    items.push(appGrant('permissionSchemes', 'GET /permissionscheme?expand=all (asApp)'));
    items.push(appGrant('projectSchemeMapping', 'GET /project/{key}/permissionscheme (asApp)'));
    items.push(appGrant('projectRoles', 'GET /project/{key}/role and /role/{id} (asApp)'));
  }
  // Auxiliary step: global-admin detection (asApp; no coverage dataset).
  if (collectionKind === 'FULL') {
    const r = admin ? 'SUPPORTED' : (input.appReadability?.globalAdminGroups ?? 'SUPPORTED');
    items.push(r === 'SUPPORTED' ? item('globalAdminGroups', 'COLLECT', 'asApp', 'COMPLETE', 'GET /user/groups per account (asApp)', null) : item('globalAdminGroups', 'NOT_ATTEMPTED', null, 'UNKNOWN', 'NOT_ATTEMPTED_IN_CONTEXT', r === 'DENIED' ? 'NO_ADMIN_CONTEXT' : 'APP_READABILITY_UNVERIFIED'));
  }
  const datasets = items.filter(i => i.action === 'COLLECT').map(i => i.kind);
  const notAttempted = items.filter(i => i.action === 'NOT_ATTEMPTED' && i.reason !== null).map(i => ({ kind: i.kind, reason: i.reason as string }));
  return Object.freeze({ contextKind, collectionKind, items: Object.freeze(items), datasets: Object.freeze(datasets), notAttempted: Object.freeze(notAttempted) });
}

// ---- finalizing a dataset's coverage -------------------------------------------------------------------------------------------------------------

const RANK: Record<CoverageState, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
export const worseOf = (a: CoverageState, b: CoverageState): CoverageState => (RANK[a] >= RANK[b] ? a : b);

export interface DatasetCoverageRecord {
  readonly kind: DatasetName;
  readonly state: CoverageState;
  readonly freshness: Freshness;
  readonly readAtMs: number | null;
  readonly identity: DatasetIdentityKind | null;
  /** S1: derived (never stored, never caller-supplied) collection authority of the sealed dataset; absent for carried or unavailable records. Evidence metadata, not a grant. */
  readonly authority?: import('./authority').CollectionAuthority;
  readonly basis: string;
  /** The first accepted read of this dataset as stored WITH the evidence (manifest basis `first_read=`); null/absent = not stored (never replaced by the seal time). */
  readonly firstReadAtMs?: number | null;
  readonly reason: string | null;
  readonly contextKind: CollectionContext;
  readonly carriedFromRunId: string | null;
  /** Statement derived from an EARLIER administrator run (labelled so; never makes a scheduled dataset COMPLETE). */
  readonly derivedFrom: { readonly runId: string; readonly readAtMs: number } | null;
}

/** Facts a collector reports per dataset. Each field is a fact; the verdict is computed here, never claimed by the collector. */
export type DatasetFacts =
  | { readonly kind: 'accounts'; readonly endedOnEmptyPage: boolean; readonly anomaly: string | null; readonly failureCode: string | null; readonly interrupted: boolean }
  | { readonly kind: 'projects'; readonly paginationEnded: boolean; readonly anomaly: string | null; readonly failureCode: string | null; readonly interrupted: boolean;
      readonly adminComparison: { readonly attempted: boolean; readonly failureCode: string | null; readonly anomaly: string | null; readonly sameProjectIds: boolean; readonly notVisibleToAppCount: number; readonly appOnlyCount: number } | null;
      readonly derivedAdminComparison?: { readonly runId: string; readonly readAtMs: number; readonly missingCount: number } | null }
  | { readonly kind: 'permissionSchemes'; readonly schemesRead: number; readonly failureCode: string | null }
  | { readonly kind: 'projectSchemeMapping' | 'projectRoles'; readonly attempted: number; readonly read: number; readonly failed: number; readonly interrupted: boolean; readonly failureCode: string | null };

export interface FinalizeContext { readonly nowMs: number; readonly readAtMs: number }

function verdict(f: DatasetFacts, planItem: DatasetPlanItem): { state: CoverageState; reason: string | null; basis: string; derivedFrom: DatasetCoverageRecord['derivedFrom'] } {
  const basis = planItem.basis;
  const mk = (state: CoverageState, reason: string | null, derivedFrom: DatasetCoverageRecord['derivedFrom'] = null) => ({ state, reason, basis, derivedFrom });
  switch (f.kind) {
    case 'accounts':
      if (f.failureCode) return mk('FAILED', `ACCOUNT_LISTING_${f.failureCode}`);
      if (f.anomaly) return mk('UNKNOWN', `ACCOUNT_LISTING_${f.anomaly}`);
      if (f.interrupted || !f.endedOnEmptyPage) return mk('UNKNOWN', 'ACCOUNT_LISTING_INTERRUPTED_OR_NOT_ENDED');
      return mk('COMPLETE', null);
    case 'projects': {
      if (f.failureCode) return mk('FAILED', `APP_LISTING_${f.failureCode}`);
      if (f.anomaly) return mk('UNKNOWN', `APP_LISTING_${f.anomaly}`);
      if (f.interrupted || !f.paginationEnded) return mk('UNKNOWN', 'APP_LISTING_INTERRUPTED_OR_NOT_ENDED');
      const c = f.adminComparison;
      if (planItem.basis === APP_LISTING_ONLY_BASIS || c === null) {
        // A scheduled (app-only) listing: completeness cannot be established by the schedule. A derived statement from an earlier administrator run may say PARTIAL, never COMPLETE.
        const d = f.derivedAdminComparison;
        if (d && d.missingCount > 0) return mk('PARTIAL', 'DERIVED_FROM_EARLIER_ADMIN_RUN:PROJECTS_NOT_VISIBLE_TO_APP', { runId: d.runId, readAtMs: d.readAtMs });
        return mk('UNKNOWN', 'APP_VISIBILITY_ONLY', d ? { runId: d.runId, readAtMs: d.readAtMs } : null);
      }
      if (!c.attempted) return mk('UNKNOWN', 'ADMIN_LISTING_NOT_ATTEMPTED');
      if (c.failureCode) return mk('FAILED', `ADMIN_LISTING_${c.failureCode}`);
      if (c.anomaly) return mk('UNKNOWN', `ADMIN_LISTING_${c.anomaly}`);
      if (c.appOnlyCount > 0) return mk('UNKNOWN', 'ADMIN_LISTING_NOT_SUPERSET_OF_APP_LISTING');
      if (c.notVisibleToAppCount > 0) return mk('PARTIAL', 'PROJECTS_NOT_VISIBLE_TO_APP');
      return c.sameProjectIds ? mk('COMPLETE', null) : mk('UNKNOWN', 'PROJECT_IDS_NOT_COMPARED');
    }
    case 'permissionSchemes':
      if (f.failureCode) return mk('FAILED', `PERMISSION_SCHEMES_${f.failureCode}`);
      return f.schemesRead > 0 ? mk('COMPLETE', null) : mk('FAILED', 'PERMISSION_SCHEMES_NOT_READ');
    default: {
      const g = f as Extract<DatasetFacts, { kind: 'projectSchemeMapping' | 'projectRoles' }>;
      const tag = g.kind === 'projectRoles' ? 'PROJECT_ROLES' : 'PROJECT_SCHEME';
      if (g.failureCode) return mk(g.read > 0 ? 'PARTIAL' : 'FAILED', `${tag}_${g.failureCode}`);
      if (g.interrupted) return mk(g.read > 0 ? 'PARTIAL' : 'UNKNOWN', `${tag}_INTERRUPTED`);
      if (g.failed > 0) return mk(g.read > 0 ? 'PARTIAL' : 'FAILED', `${tag}_FAILURES:${g.failed}_OF_${g.attempted}`);
      if (g.read < g.attempted) return mk('PARTIAL', `${tag}_NOT_ALL_READ`);
      return g.attempted === 0 ? mk('UNKNOWN', `${tag}_NO_PROJECTS_ATTEMPTED`) : mk('COMPLETE', null);
    }
  }
}

/** Coverage record of a COLLECTED dataset: facts in, capped verdict out. */
export function finalizeDatasetCoverage(planItem: DatasetPlanItem, facts: DatasetFacts, ctx: FinalizeContext, contextKind: CollectionContext): DatasetCoverageRecord {
  if (planItem.action !== 'COLLECT' || planItem.kind === 'globalAdminGroups' || planItem.kind !== facts.kind) throw new Error('FINALIZE_INPUT_INVALID');
  const v = verdict(facts, planItem);
  // Capped by the plan's ceiling: a context can never establish more than its ceiling, whatever the collector claims.
  const state = worseOf(v.state, planItem.ceiling);
  const reason = state !== v.state && v.reason === null ? `CAPPED_BY_CONTEXT_CEILING:${planItem.reason ?? planItem.basis}` : v.reason;
  return Object.freeze({ kind: planItem.kind, state, freshness: 'FRESH' as Freshness, readAtMs: ctx.readAtMs, identity: planItem.identity, basis: planItem.basis, reason, contextKind, carriedFromRunId: null, derivedFrom: v.derivedFrom });
}

/** Coverage record of a CARRIED-FORWARD dataset: the original state and readAt are kept; freshness is CARRIED_FORWARD (STALE past the maximum age, set by assessFreshness). */
export function carriedForwardCoverage(planItem: DatasetPlanItem, contextKind: CollectionContext): DatasetCoverageRecord {
  if (planItem.action !== 'CARRY_FORWARD' || !planItem.carriedFrom || planItem.kind === 'globalAdminGroups') throw new Error('CARRY_FORWARD_INPUT_INVALID');
  const c = planItem.carriedFrom;
  return Object.freeze({ kind: planItem.kind, state: worseOf(c.state, planItem.ceiling), freshness: 'CARRIED_FORWARD' as Freshness, readAtMs: c.readAtMs, identity: null, basis: planItem.basis, reason: 'CARRIED_FORWARD', contextKind, carriedFromRunId: c.runId, derivedFrom: null });
}

/** A dataset the run did not read and could not carry: UNKNOWN, no readAt, UNAVAILABLE. */
export function notAttemptedCoverage(planItem: DatasetPlanItem, contextKind: CollectionContext): DatasetCoverageRecord {
  if (planItem.action !== 'NOT_ATTEMPTED' || planItem.kind === 'globalAdminGroups') throw new Error('NOT_ATTEMPTED_INPUT_INVALID');
  return Object.freeze({ kind: planItem.kind, state: 'UNKNOWN' as CoverageState, freshness: 'UNAVAILABLE' as Freshness, readAtMs: null, identity: null, basis: planItem.basis, reason: planItem.reason, contextKind, carriedFromRunId: null, derivedFrom: null });
}

// ---- freshness ---------------------------------------------------------------------------------------------------------------------------------

export interface StalenessRules {
  /** Interval of the scheduled shallow collection and of the full reconciliation (ms). */
  readonly shallowIntervalMs: number;
  readonly fullIntervalMs: number;
  /** Maximum age of administrator-run datasets (FEAS 4.3: 30 days). */
  readonly adminMaxAgeMs: number;
}
export const defaultStalenessRules = (shallowIntervalMs: number, fullIntervalMs: number): StalenessRules => ({ shallowIntervalMs, fullIntervalMs, adminMaxAgeMs: 30 * DAY_MS });

/** Maximum age before a dataset of this kind and context is STALE (FEAS 4.3 and SCALE 1.8): scheduled shallow 2 x interval, scheduled deep 2 x reconciliation interval, administrator 30 days. */
export function maxAgeMs(kind: DatasetName, contextKind: CollectionContext, rules: StalenessRules): number {
  if (contextKind === 'ADMIN_INITIATED') return rules.adminMaxAgeMs;
  return (SHALLOW_DATASETS.includes(kind) ? rules.shallowIntervalMs : rules.fullIntervalMs) * 2;
}

/** Freshness at `nowMs`. A readAt in the future beyond the skew tolerance (a clock error) fails closed as STALE; inside the tolerance the age is zero. */
export function assessFreshness(rec: Pick<DatasetCoverageRecord, 'kind' | 'contextKind' | 'readAtMs' | 'freshness'>, nowMs: number, rules: StalenessRules): Freshness {
  if (rec.readAtMs === null || rec.freshness === 'UNAVAILABLE') return 'UNAVAILABLE';
  if (rec.readAtMs > nowMs + COLLECTION_POLICY.clockSkewToleranceMs) return 'STALE';
  const age = Math.max(0, nowMs - rec.readAtMs);
  if (age > maxAgeMs(rec.kind, rec.contextKind, rules)) return 'STALE';
  return rec.freshness === 'CARRIED_FORWARD' ? 'CARRIED_FORWARD' : 'FRESH';
}

/** The record with its freshness re-assessed at `nowMs` (a dataset that was FRESH when read becomes STALE when old). */
export const withFreshness = (rec: DatasetCoverageRecord, nowMs: number, rules: StalenessRules): DatasetCoverageRecord => ({ ...rec, freshness: assessFreshness(rec, nowMs, rules) });

/** True only for a dataset that is COMPLETE and FRESH: the only kind that may support a decision, baseline or verification. */
export const contributesComplete = (r: Pick<DatasetCoverageRecord, 'state' | 'freshness'>): boolean => r.state === 'COMPLETE' && r.freshness === 'FRESH';

/** A run is COMPLETE only when every coverage dataset is present, COMPLETE and FRESH. */
export function runCompleteness(records: readonly DatasetCoverageRecord[]): 'COMPLETE' | 'PARTIAL' {
  return COVERAGE_DATASETS.every(k => { const r = records.find(x => x.kind === k); return !!r && contributesComplete(r); }) ? 'COMPLETE' : 'PARTIAL';
}

/** The state Lane 1's evidence sufficiency check may see for a dataset: a COMPLETE dataset that is not FRESH is UNKNOWN (carried-forward and stale evidence is never a verification). */
export const effectiveState = (r: Pick<DatasetCoverageRecord, 'state' | 'freshness'>): CoverageState => (r.state === 'COMPLETE' && r.freshness !== 'FRESH' ? 'UNKNOWN' : r.state);

/** EvidenceCoverageSummary (Lane 1) for a set of dataset records. A missing dataset is UNKNOWN. */
export function toEvidenceCoverageSummary(records: readonly DatasetCoverageRecord[], facts: { legacy?: boolean; historyTruncated?: boolean; projectIdentityPresent: boolean }): EvidenceCoverageSummary {
  const datasets = Object.fromEntries(COVERAGE_DATASETS.map(k => { const r = records.find(x => x.kind === k); return [k, r ? effectiveState(r) : 'UNKNOWN']; })) as Record<DatasetName, CoverageState>;
  const projects = records.find(r => r.kind === 'projects');
  const basis = (projects?.basis ?? 'UNSPECIFIED').replace(/[^A-Z0-9_]/g, '_').toUpperCase().slice(0, 100) || 'UNSPECIFIED';
  return { legacy: facts.legacy === true, overall: overallState(Object.fromEntries(COVERAGE_DATASETS.map(k => [k, { state: datasets[k] }]))), datasets, projectsBasis: basis, historyTruncated: facts.historyTruncated === true, projectIdentityPresent: facts.projectIdentityPresent };
}
