/**
 * Change-impact and dependency analysis for a field, screen, workflow or permission scheme (R77 OPINTEL, XP04). PURE, read-only, stored data only: it reads what FirstTry already holds
 * (the stored inventory's field entries, the stored extended datasets, the grant analysis of a committed deep run). No Jira call, no new scope, no person data.
 *
 * What it will and will not say:
 *  - OBSERVED dependents are facts in the stored data (a project that uses this permission scheme; a workflow scheme whose default workflow is this workflow).
 *  - UPPER_BOUND items are counts that cannot be attributed to the target (the stored screen-scheme record says how many screens it references, not which).
 *  - Every report lists the surfaces it did NOT read (automation, filters, boards, dashboards, issue data, apps, issue-type mappings, ...). `observedDependents: 0` therefore never means "safe to change";
 *    the wording is "no dependent observed in the data that was read". No score, no rating, no saving, no safety claim.
 *  - A dataset that is not COMPLETE is listed with its state and the analysis that needed it says INSUFFICIENT_DATA for that part; it is never treated as empty.
 */
import type { ProjectAccess } from '../grantAnalysis';
import type { ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import type { CoverageState, ExtendedDatasetId, ExtendedEntry } from '../inventory/extendedDatasets';
import type { FieldEntry } from '../inventory/inventory';
import { buildRecommendation, type Outcome, type Recommendation } from './controlEngine';

export const IMPACT_TARGET_KINDS = ['FIELD', 'SCREEN', 'WORKFLOW', 'PERMISSION_SCHEME'] as const;
export type ImpactTargetKind = typeof IMPACT_TARGET_KINDS[number];
export const MAX_IMPACT_ITEMS = 50;
export interface ImpactCapture { readonly collectedAtUtc: string | null; readonly state: CoverageState; readonly reason: string | null; readonly items: readonly unknown[] }
export interface ImpactInput {
  readonly target: { readonly kind: ImpactTargetKind; readonly id: string };
  readonly fields: readonly FieldEntry[] | null; readonly fieldsComplete: boolean;
  readonly datasets: Readonly<Partial<Record<ExtendedDatasetId, ImpactCapture | null>>>;
  readonly projects: readonly ProjectAccess[] | null;
}
export type ImpactItemBasis = 'OBSERVED' | 'UPPER_BOUND_UNATTRIBUTED';
export interface ImpactItem { readonly relation: string; readonly ref: string; readonly name: string | null; readonly basis: ImpactItemBasis; readonly detail: string | null }
export interface ImpactCoverage { readonly dataset: string; readonly state: CoverageState | 'MISSING' | 'COMPLETE'; readonly reason: string | null }
export interface ImpactReport {
  readonly schema: 'ft.opintel.impact@1'; readonly target: { readonly kind: ImpactTargetKind; readonly id: string; readonly name: string | null };
  readonly status: 'ANALYSED' | 'TARGET_NOT_FOUND' | 'INSUFFICIENT_DATA' | 'INPUT_INVALID';
  readonly reason: string | null;
  readonly observedDependents: number; readonly items: readonly ImpactItem[]; readonly omitted: number;
  readonly coverage: readonly ImpactCoverage[]; readonly notRead: readonly string[]; readonly statement: string; readonly impactHash: string;
}
export const IMPACT_STATEMENT = 'Dependents listed are those observed in the stored data FirstTry read. Surfaces in notRead were not read, so zero observed dependents does not mean a change is safe. This is an analysis, not an approval, a score or a prediction.';
const NOT_READ_COMMON: readonly string[] = Object.freeze(['Automation rules', 'Saved filters, boards and dashboards', 'Issue data and JQL', 'Installed apps', 'Workflow validators, conditions and post-functions']);
const NOT_READ: Readonly<Record<ImpactTargetKind, readonly string[]>> = Object.freeze({
  FIELD: ['Which screens and contexts hold the field (only counts are stored)', ...NOT_READ_COMMON],
  SCREEN: ['Which screen schemes reference the screen (only the number of screens per scheme is stored)', ...NOT_READ_COMMON],
  WORKFLOW: ['Issue type to workflow mappings of workflow schemes (only their number is stored)', 'Which projects use each workflow scheme', ...NOT_READ_COMMON],
  PERMISSION_SCHEME: ['Application-role and group membership (who is in a group)', 'Issue-level security', 'App-based permissions', 'Nested groups'],
});
const byRef = (a: ImpactItem, b: ImpactItem): number => (a.relation < b.relation ? -1 : a.relation > b.relation ? 1 : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
const entries = (c: ImpactCapture | null | undefined): readonly ExtendedEntry[] => (c ? (c.items as readonly ExtendedEntry[]).filter((x) => !!x && typeof x.i === 'string') : []);
const covOf = (name: string, c: ImpactCapture | null | undefined): ImpactCoverage => (c ? { dataset: name, state: c.state, reason: c.reason } : { dataset: name, state: 'MISSING', reason: 'NOT_COLLECTED' });
const complete = (c: ImpactCapture | null | undefined): c is ImpactCapture => !!c && c.state === 'COMPLETE';

function seal(target: ImpactReport['target'], status: ImpactReport['status'], reason: string | null, items: ImpactItem[], coverage: ImpactCoverage[]): ImpactReport {
  const sorted = [...items].sort(byRef); const shown = sorted.slice(0, MAX_IMPACT_ITEMS);
  const body = { schema: 'ft.opintel.impact@1' as const, target, status, reason, observedDependents: items.filter((x) => x.basis === 'OBSERVED').length, items: shown, omitted: sorted.length - shown.length, coverage, notRead: NOT_READ[target.kind] ?? [], statement: IMPACT_STATEMENT };
  return { ...body, impactHash: sha256Hex(canonicalJson(body)) };
}

export function analyseChangeImpact(i: ImpactInput): ImpactReport {
  const k = i.target.kind, id = i.target.id;
  const t0 = { kind: k, id, name: null as string | null };
  if (!(IMPACT_TARGET_KINDS as readonly string[]).includes(k)) return seal(t0, 'INPUT_INVALID', 'TARGET_KIND_UNKNOWN', [], []);
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.:\- ]{1,100}$/.test(id)) return seal(t0, 'INPUT_INVALID', 'TARGET_ID_INVALID', [], []);
  const items: ImpactItem[] = []; const cov: ImpactCoverage[] = [];

  if (k === 'FIELD') {
    if (i.fields === null || !i.fieldsComplete) return seal(t0, 'INSUFFICIENT_DATA', 'FIELD_INVENTORY_NOT_COMPLETE', [], [{ dataset: 'fields', state: i.fields === null ? 'MISSING' : 'PARTIAL', reason: 'FIELD_LIST_NOT_COMPLETE' }]);
    cov.push({ dataset: 'fields', state: 'COMPLETE', reason: null });
    const f = i.fields.find((x) => x.i === id); if (!f) return seal(t0, 'TARGET_NOT_FOUND', 'FIELD_NOT_IN_STORED_INVENTORY', [], cov);
    const t = { ...t0, name: f.n };
    if (f.s !== null) items.push({ relation: 'ON_SCREENS', ref: 'screens', name: null, basis: 'UPPER_BOUND_UNATTRIBUTED', detail: `${f.s} screen(s) hold this field; which ones is not stored` });
    if (f.x !== null) items.push({ relation: 'FIELD_CONTEXTS', ref: 'contexts', name: null, basis: 'UPPER_BOUND_UNATTRIBUTED', detail: `${f.x} context(s) configure this field; which projects and issue types they cover is not stored` });
    if (f.c) items.push({ relation: 'LOCKED', ref: 'locked', name: null, basis: 'OBSERVED', detail: 'the field is locked by the platform or an app; a change may be refused or reverted by the owner of the lock' });
    if (f.u === 'TRACKED') items.push({ relation: 'FIELD_USAGE', ref: 'usage', name: null, basis: 'OBSERVED', detail: 'the platform reports the field as tracked in use' });
    return seal(t, 'ANALYSED', null, items, cov);
  }
  if (k === 'SCREEN') {
    const sc = i.datasets.screens, ss = i.datasets.screenSchemes; cov.push(covOf('screens', sc), covOf('screenSchemes', ss));
    if (!complete(sc)) return seal(t0, 'INSUFFICIENT_DATA', 'SCREENS_NOT_COMPLETE', [], cov);
    const s = entries(sc).find((x) => x.i === id); if (!s) return seal(t0, 'TARGET_NOT_FOUND', 'SCREEN_NOT_IN_STORED_DATASET', [], cov);
    const t = { ...t0, name: s.n };
    if (!complete(ss)) return seal(t, 'INSUFFICIENT_DATA', 'SCREEN_SCHEMES_NOT_COMPLETE', [], cov);
    for (const x of entries(ss)) if ((x.a ?? 0) > 0) items.push({ relation: 'SCREEN_SCHEME_MAY_REFERENCE', ref: x.i, name: x.n, basis: 'UPPER_BOUND_UNATTRIBUTED', detail: `references ${x.a} screen(s) (not named); used by ${x.b ?? 'an unknown number of'} issue type screen scheme(s)` });
    return seal(t, 'ANALYSED', null, items, cov);
  }
  if (k === 'WORKFLOW') {
    const wf = i.datasets.workflows, ws = i.datasets.workflowSchemes; cov.push(covOf('workflows', wf), covOf('workflowSchemes', ws));
    if (!complete(wf)) return seal(t0, 'INSUFFICIENT_DATA', 'WORKFLOWS_NOT_COMPLETE', [], cov);
    const w = entries(wf).find((x) => x.i === id); if (!w) return seal(t0, 'TARGET_NOT_FOUND', 'WORKFLOW_NOT_IN_STORED_DATASET', [], cov);
    const t = { ...t0, name: w.n };
    if (!complete(ws)) return seal(t, 'INSUFFICIENT_DATA', 'WORKFLOW_SCHEMES_NOT_COMPLETE', [], cov);
    for (const x of entries(ws)) {
      if (x.c !== null && x.c !== undefined && x.c === w.n) items.push({ relation: 'DEFAULT_WORKFLOW_OF_SCHEME', ref: x.i, name: x.n, basis: 'OBSERVED', detail: 'this workflow is the default workflow of the scheme' });
      else if ((x.a ?? 0) > 0) items.push({ relation: 'SCHEME_MAY_MAP_ISSUE_TYPES', ref: x.i, name: x.n, basis: 'UPPER_BOUND_UNATTRIBUTED', detail: `scheme has ${x.a} issue type mapping(s); which workflow each maps to is not stored` });
    }
    if ((w.b ?? 0) > 0) items.push({ relation: 'TRANSITIONS', ref: 'transitions', name: null, basis: 'OBSERVED', detail: `${w.b} transition(s) and ${w.a ?? 'an unknown number of'} status(es) would be affected by editing the workflow` });
    return seal(t, 'ANALYSED', null, items, cov);
  }
  // PERMISSION_SCHEME
  if (i.projects === null) return seal(t0, 'INSUFFICIENT_DATA', 'NO_COMMITTED_GRANT_ANALYSIS', [], [{ dataset: 'grantAnalysis', state: 'MISSING', reason: 'NO_COMMITTED_DEEP_RUN' }]);
  cov.push({ dataset: 'grantAnalysis', state: 'COMPLETE', reason: null });
  const using = i.projects.filter((p) => p.schemeId === id); if (using.length === 0) return seal(t0, 'TARGET_NOT_FOUND', 'SCHEME_USED_BY_NO_EVALUATED_PROJECT', [], cov);
  const t = { ...t0, name: using[0].schemeName };
  for (const p of using) {
    items.push({ relation: 'PROJECT_USES_SCHEME', ref: p.key, name: p.name, basis: 'OBSERVED', detail: null });
    for (const [perm, a] of [['BROWSE_PROJECTS', p.browse], ['ADMINISTER_PROJECTS', p.administer]] as const) {
      if (a.anyone) items.push({ relation: `${perm}_HELD_BY_ANYONE`, ref: p.key, name: null, basis: 'OBSERVED', detail: 'including people who are not logged in' });
      if (a.anyLoggedIn) items.push({ relation: `${perm}_HELD_BY_ANY_LOGGED_IN`, ref: p.key, name: null, basis: 'OBSERVED', detail: null });
      for (const g of a.groups) items.push({ relation: `${perm}_HELD_BY_GROUP`, ref: `${p.key}:${g.name}`, name: g.name, basis: 'OBSERVED', detail: g.via });
      if (a.directUserGrants + a.roleUserActors > 0) items.push({ relation: `${perm}_HELD_BY_INDIVIDUALS`, ref: p.key, name: null, basis: 'OBSERVED', detail: `${a.directUserGrants + a.roleUserActors} individual(s), counted not named` });
    }
  }
  return seal(t, 'ANALYSED', null, items, cov);
}

/** A review-only HOLD recommendation when dependents were observed: "check these before changing". Never executable; produces nothing when no dependent was observed or the analysis was not complete. */
export function impactToRecommendation(r: ImpactReport, proposedBy: ActorRef, nowUtc: string): Outcome<{ rec: Recommendation }> {
  if (r.status !== 'ANALYSED') return { ok: false, code: 'ANALYSIS_NOT_COMPLETE', detail: `analysis status is ${r.status}` };
  if (r.observedDependents === 0) return { ok: false, code: 'NO_OBSERVED_DEPENDENT', detail: 'no dependent was observed in the data read; no hold is proposed (this is not a safety statement)' };
  return buildRecommendation({ kind: 'CHANGE_IMPACT_HOLD', intent: 'REVIEW_ONLY', subject: { section: r.target.kind, id: r.target.id, name: r.target.name }, basis: { source: 'CHANGE_IMPACT', evidenceHash: r.impactHash, fromRef: null, toRef: null },
    rationale: `${r.observedDependents} dependent(s) observed for ${r.target.kind} ${r.target.id}; review them before any change.`, evidence: r.items.filter((x) => x.basis === 'OBSERVED').slice(0, 8).map((x) => `${x.relation} ${x.ref}`), limitations: [...r.notRead.slice(0, 4), IMPACT_STATEMENT], proposedBy, nowUtc });
}
