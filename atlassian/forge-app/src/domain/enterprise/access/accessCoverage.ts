/**
 * Effective-access COVERAGE and HISTORICAL COMPLETENESS (R77, XP07 / F03 / F06 / G17). Pure; no Forge import; no new data is read: it only states, from facts that the EXISTING access-intelligence engine,
 * the stored extended datasets and the retained collections already hold, which layers of "who can reach what" were evaluated, which were only partly read, which were never collected, and which no engine reads.
 *
 * Rules that the tests pin:
 *  - a layer is EVALUATED only when its own dataset is COMPLETE; PARTIAL, NOT_PERMITTED, NOT_COLLECTED, NOT_READ and UNREADABLE are different words and none of them is "no access";
 *  - the overall coverage is COMPLETE only when EVERY layer is EVALUATED. Layers that are not read as part of a collection (nested groups, app permissions) or only on request (group membership, issue-level security, per-person access) are always listed, so the overall
 *    coverage of this release can never be COMPLETE;
 *  - two collections are COMPARABLE only when both read every project's grants completely; otherwise the pair is NOT_COMPARABLE with its reasons, never a "no change";
 *  - history is a series of OBSERVATIONS at collection times. It is never continuous and a gap or an unreadable collection is stated, not filled.
 */
import { NOT_EVALUATED } from './accessIntelligence';

export type LayerState = 'EVALUATED' | 'PARTIAL' | 'NOT_COLLECTED' | 'NOT_PERMITTED' | 'NOT_READ' | 'UNREADABLE';
export type LayerSource = 'STORED_COLLECTION' | 'STORED_EXTENDED_DATASET' | 'LIVE_READ_ONLY' | 'NO_ENGINE';
export interface CoverageLayer { readonly id: string; readonly label: string; readonly state: LayerState; readonly source: LayerSource; readonly detail: string }
export type Overall = 'NOT_AVAILABLE' | 'PARTIAL' | 'COMPLETE';
export type HistoryState = 'NONE' | 'SINGLE_OBSERVATION' | 'PARTIAL_HISTORY' | 'OBSERVED_SERIES';
export type Comparability = 'COMPARABLE' | 'NOT_COMPARABLE';

/** What one stored deep collection says about its own coverage (read by the existing run reader; no project or group is named here). */
export interface RunCoverage {
  readonly runId: string; readonly collectedAtUtc: string;
  /** S1b: authority derived at read time (never stored, never a grant) and its plain-language qualification. */
  readonly authority?: string; readonly authorityNotice?: string | null;
  /** false: the run could not be read or verified; nothing about it is known. */
  readonly readable: boolean;
  readonly grantsStatus: 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED' | null;
  readonly projectsEvaluated: number; readonly projectsNotEvaluated: number;
  readonly datasets: Readonly<Record<string, string>>;
}
export interface ExtendedState { readonly state: 'COMPLETE' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN' | 'DISABLED'; readonly collectedAtUtc: string | null }
export interface CoverageInput {
  /** newest first; only collections that hold the deep datasets (permission schemes, project-scheme mapping, project roles) */
  readonly deepRuns: readonly RunCoverage[]; readonly nonDeepRuns: number;
  /** more deep collections exist than were read, or the list of collections itself was cut */
  readonly historyTruncated: boolean;
  /** the stored `groupMemberCounts` dataset: null when it was never collected */
  readonly groupMemberCounts: ExtendedState | null;
  readonly retentionDays: number;
}
export interface PairVerdict { readonly fromRunId: string; readonly toRunId: string; readonly fromUtc: string; readonly toUtc: string; readonly comparability: Comparability; readonly reasons: readonly string[] }
export interface HistoryCoverage {
  readonly state: HistoryState; readonly runsRead: number; readonly unreadable: number; readonly nonDeepRuns: number; readonly truncated: boolean; readonly retentionDays: number;
  readonly oldestUtc: string | null; readonly newestUtc: string | null; readonly pairs: readonly PairVerdict[]; readonly statement: string;
}
export interface AccessCoverage {
  readonly status: 'NOT_AVAILABLE' | 'OK'; readonly reason: string | null;
  readonly overall: Overall; readonly fullCoverage: boolean; readonly layers: readonly CoverageLayer[]; readonly history: HistoryCoverage;
  readonly latest: { readonly runId: string; readonly collectedAtUtc: string; readonly projectsEvaluated: number; readonly projectsNotEvaluated: number } | null;
  readonly statement: string;
}

export const COVERAGE_STATEMENT = 'This states what was read, not what people can open. "Not evaluated", "not collected", "not read" and "unreadable" are never the same as "no access": each means that nothing is known about that layer. Not a certification.';
export const HISTORY_STATEMENT = 'History is a series of observations made when a collection ran. Access can change between two collections and change back; nothing is known about the time before the oldest retained collection or between collections.';
export const MAX_PAIRS = 12;

const fromDatasetState = (s: string | undefined): LayerState => (s === 'COMPLETE' ? 'EVALUATED' : s === 'PARTIAL' ? 'PARTIAL' : s === 'NOT_PERMITTED' ? 'NOT_PERMITTED' : 'UNREADABLE');
const noteOf = (layer: string): string => NOT_EVALUATED.find((x) => x.layer === layer)?.reason ?? 'Not read by any part of this release.';

/** A run reads its grants completely only when the grant analysis is EVALUATED, no project failed, and the datasets it rests on are COMPLETE. */
export function grantsComplete(r: RunCoverage): boolean {
  return r.readable && r.grantsStatus === 'EVALUATED' && r.projectsNotEvaluated === 0 && ['permissionSchemes', 'projectSchemeMapping', 'projectRoles'].every((k) => r.datasets[k] === 'COMPLETE');
}

export function pairVerdict(from: RunCoverage, to: RunCoverage): PairVerdict {
  const reasons: string[] = [];
  if (!from.readable) reasons.push('FROM_RUN_UNREADABLE'); else if (!grantsComplete(from)) reasons.push('FROM_RUN_GRANTS_PARTIAL');
  if (!to.readable) reasons.push('TO_RUN_UNREADABLE'); else if (!grantsComplete(to)) reasons.push('TO_RUN_GRANTS_PARTIAL');
  return { fromRunId: from.runId, toRunId: to.runId, fromUtc: from.collectedAtUtc, toUtc: to.collectedAtUtc, comparability: reasons.length === 0 ? 'COMPARABLE' : 'NOT_COMPARABLE', reasons };
}

export function historyOf(i: CoverageInput): HistoryCoverage {
  const runs = i.deepRuns; const unreadable = runs.filter((r) => !r.readable).length;
  const asc = [...runs].reverse();   // oldest first
  const pairs = asc.slice(1).map((r, k) => pairVerdict(asc[k], r)).slice(-MAX_PAIRS);
  const anyBad = unreadable > 0 || i.historyTruncated || pairs.some((p) => p.comparability === 'NOT_COMPARABLE') || (asc.length === 1 && !grantsComplete(asc[0]));
  const state: HistoryState = runs.length === 0 ? 'NONE' : runs.length === 1 ? (anyBad ? 'PARTIAL_HISTORY' : 'SINGLE_OBSERVATION') : anyBad ? 'PARTIAL_HISTORY' : 'OBSERVED_SERIES';
  const sorted = runs.map((r) => r.collectedAtUtc).sort();
  return { state, runsRead: runs.length, unreadable, nonDeepRuns: i.nonDeepRuns, truncated: i.historyTruncated, retentionDays: i.retentionDays,
    oldestUtc: sorted[0] ?? null, newestUtc: sorted[sorted.length - 1] ?? null, pairs, statement: HISTORY_STATEMENT };
}

export function layersOf(i: CoverageInput): CoverageLayer[] {
  const latest = i.deepRuns.find((r) => r.readable) ?? null;
  const out: CoverageLayer[] = [];
  if (!latest) {
    const why = i.deepRuns.length === 0 ? 'No stored collection holds the permission datasets.' : 'The stored collections that hold the permission datasets could not be read.';
    out.push({ id: 'PERMISSION_SCHEME_GRANTS', label: 'Permission scheme grants per project', state: i.deepRuns.length === 0 ? 'NOT_COLLECTED' : 'UNREADABLE', source: 'STORED_COLLECTION', detail: `${why} Nothing is known about who is granted access; this is not "no access".` });
    out.push({ id: 'PROJECT_ROLE_ACTORS', label: 'Project role actors (groups in roles)', state: i.deepRuns.length === 0 ? 'NOT_COLLECTED' : 'UNREADABLE', source: 'STORED_COLLECTION', detail: why });
  } else {
    const g = latest.grantsStatus; const n = latest.projectsEvaluated, f = latest.projectsNotEvaluated;
    const gs: LayerState = g === 'NOT_EVALUATED' || g === null ? 'UNREADABLE' : f === 0 && g === 'EVALUATED' && latest.datasets.permissionSchemes === 'COMPLETE' && latest.datasets.projectSchemeMapping === 'COMPLETE' ? 'EVALUATED' : 'PARTIAL';
    out.push({ id: 'PERMISSION_SCHEME_GRANTS', label: 'Permission scheme grants per project', state: gs, source: 'STORED_COLLECTION',
      detail: gs === 'EVALUATED' ? `Grants of ${n} project(s) were all read in full in the newest collection (${latest.collectedAtUtc}).` : gs === 'PARTIAL' ? `Grants of ${n} project(s) were read; ${f} project(s) were NOT evaluated (hidden from the collecting administrator or unreadable). Projects not evaluated are unknown, not "no access".` : 'The grant analysis of the newest collection holds no evaluated project. Nothing is known about who is granted access.' });
    const rs = fromDatasetState(latest.datasets.projectRoles);
    out.push({ id: 'PROJECT_ROLE_ACTORS', label: 'Project role actors (groups in roles)', state: rs, source: 'STORED_COLLECTION', detail: rs === 'EVALUATED' ? 'Project roles and their group actors were all read in full. Individual users in roles are counted, never named.' : `The project roles dataset is ${latest.datasets.projectRoles ?? 'UNKNOWN'}: groups that reach a project through a role may be missing from every view.` });
  }
  const m = i.groupMemberCounts;
  const ms: LayerState = m === null ? 'NOT_COLLECTED' : m.state === 'DISABLED' ? 'NOT_COLLECTED' : fromDatasetState(m.state);
  out.push({ id: 'GROUP_MEMBER_COUNTS', label: 'Number of people in each group (counts only)', state: ms, source: 'STORED_EXTENDED_DATASET',
    detail: ms === 'EVALUATED' ? 'Member COUNTS per group were read. Who is in a group is not stored.' : ms === 'NOT_COLLECTED' ? 'Not collected: this optional dataset is off by default and needs read permissions that the shipped installation does not hold. Group sizes are unknown.' : ms === 'NOT_PERMITTED' ? 'FirstTry does not have permission to read group member counts. Group sizes are unknown; this is not an empty group.' : ms === 'PARTIAL' ? 'Only some groups were counted; counts are lower bounds.' : 'The stored group member counts could not be read.' });
  out.push({ id: 'SHARED_FILTERS_DASHBOARDS', label: 'Shared filters and dashboards', state: 'NOT_COLLECTED', source: 'LIVE_READ_ONLY',
    detail: 'Read live on request by the sharing inventory and not stored with a collection, so no historical collection can say how an item was shared. Only items the reading administrator can see are covered.' });
  out.push({ id: 'GROUP_MEMBERSHIP', label: 'Who is in a group', state: 'NOT_COLLECTED', source: 'LIVE_READ_ONLY', detail: 'Membership is never stored. The groups of ONE person can be read live on request, in Effective access of one person; the members of a group are not listed and no collection records them.' });
  out.push({ id: 'NESTED_GROUPS', label: 'Nested groups', state: 'NOT_READ', source: 'NO_ENGINE', detail: noteOf('Nested groups') });
  out.push({ id: 'ISSUE_LEVEL_SECURITY', label: 'Issue-level security', state: 'NOT_COLLECTED', source: 'LIVE_READ_ONLY', detail: 'Not stored with a collection. The security levels visible to you can be read live per project on request, in Issue-level security by project; who is in a level and which issues are secured are not read.' });
  out.push({ id: 'APP_PERMISSIONS', label: 'App-based permissions', state: 'NOT_READ', source: 'NO_ENGINE', detail: noteOf('App-based permissions and app access') });
  out.push({ id: 'PER_USER_EFFECTIVE_ACCESS', label: 'Effective access of one person', state: 'NOT_COLLECTED', source: 'LIVE_READ_ONLY', detail: `${noteOf('Individual users')} The grant paths that reach one person through their groups can be read live on request; individual-user grants and project-role users stay counted, never named, so the answer is never "no access".` });
  return out;
}

export function coverageOf(i: CoverageInput): AccessCoverage {
  const history = historyOf(i);
  if (i.deepRuns.length === 0) {
    const layers = layersOf(i);
    return { status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS', overall: 'NOT_AVAILABLE', fullCoverage: false, layers, history, latest: null, statement: `${COVERAGE_STATEMENT} Run a full collection first.` };
  }
  const layers = layersOf(i); const latest = i.deepRuns.find((r) => r.readable) ?? null;
  const full = layers.every((l) => l.state === 'EVALUATED');
  return { status: 'OK', reason: null, overall: full ? 'COMPLETE' : 'PARTIAL', fullCoverage: full, layers, history,
    latest: latest ? { runId: latest.runId, collectedAtUtc: latest.collectedAtUtc, projectsEvaluated: latest.projectsEvaluated, projectsNotEvaluated: latest.projectsNotEvaluated } : null, statement: COVERAGE_STATEMENT };
}
