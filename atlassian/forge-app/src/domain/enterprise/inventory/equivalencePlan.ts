/**
 * Cross-environment equivalence plan between TWO verified inventory documents (R77 WS2, XP16). PURE, read only, no Jira call, no storage, no write port.
 * It sits on top of `migration.ts` (the name matcher and the id remap) and adds ONE thing: a per-section plan of what must still be established before two environments can be called equivalent.
 *
 * Rules (pinned by tests):
 *  - Ids are per site and are NEVER matched. A name found on both sides is a CANDIDATE (label NOT_EQUIVALENT_UNTIL_MAPPED); no section, and no plan, ever says "equivalent", "ready" or "in sync".
 *  - A section is PLANNED only when both sides are COMPLETE, every item carries a usable id and a name, and no id repeats on a side. Anything else is NOT_COMPARABLE with the reason (including items
 *    without an id: dropping them silently would turn an unread object into a statement about the rest). NOT_COMPARABLE is never "no change" and never "no difference".
 *  - Every dataset that was not read, or not read in full, on either side is named in `unreadDatasets` (the optional sections that are absent from a file, and the datasets no inventory holds).
 *  - Documents are verified (`verifyDocument`: document hash, record hash, list hashes, 4 MiB cap) BEFORE they reach this module; `planEquivalenceFromDocuments` does both steps and refuses on the first failure.
 */
import { contentHashOf } from '../canonical';
import { verifyDocument, MAX_DOCUMENT_BYTES, type InventoryDocument, type VerifyCode } from './transfer';
import { computeReadiness, DATASET_IDS, PAGE, MATCH_STATEMENT, NOT_JCMA_STATEMENT, type Computed, type DatasetId, type DatasetReadiness } from './migration';
import type { ReviewDisplay, ReviewRow } from './display';

export const EQUIVALENCE_SCHEMA = 'ft.equivalence-plan@1' as const;
export const EQUIVALENCE_STATEMENT = `${MATCH_STATEMENT} This plan lists, per section, what has to be checked before two environments can be called equivalent. It never states that two environments are equivalent, ready or in sync, and it executes nothing. ${NOT_JCMA_STATEMENT}`;

/** What an administrator must still verify in Jira for a section, because the inventory file does not hold it. Fixed text, no inference. */
const TO_ESTABLISH: Readonly<Record<DatasetId, string>> = Object.freeze({
  fields: 'Compare field contexts, options, default values and screen placement in both sites; a same-named field can be configured differently.',
  trashedFields: 'Decide per field whether the trashed field matters in the target; only id, name and trashed date are held.',
  groupCatalogue: 'Compare group membership and the roles, permissions and filters that reference each group; membership is not held.',
  issueTypes: 'Compare issue type schemes, workflow mappings and screens for each issue type; only name, subtask flag and scope are held.',
  schemes: 'Compare the grants inside each permission scheme and the projects that use it; only scheme names and project counts are held.',
  workflows: 'Compare transitions, conditions, validators, post functions and statuses of each workflow; only counts are held.',
  workflowSchemes: 'Compare which workflow each issue type uses and which projects use the scheme; only the mapping count is held.',
  issueTypeSchemes: 'Compare the issue types inside each scheme and the projects that use it.',
  screens: 'Compare the tabs and the fields on each screen.',
  screenSchemes: 'Compare which screen is used for which operation and the projects that use the scheme.',
  notificationSchemes: 'Compare the events and their recipients; recipients are not held.',
  fieldContexts: 'Compare the context scope (projects, issue types) and the options of each context.',
});

export type SectionState = 'PLANNED' | 'NOT_COMPARABLE';
export interface Candidate { readonly name: string; readonly sourceId: string; readonly targetId: string; readonly basis: 'NAME_EXACT' | 'NAME_NORMALISED'; readonly label: 'CANDIDATE_NOT_EQUIVALENT_UNTIL_MAPPED' }
export interface SectionPlan {
  readonly dataset: DatasetId; readonly label: string; readonly state: SectionState; readonly reason: string | null;
  /** Always NOT_ESTABLISHED: this module has no way to establish equivalence from names. */
  readonly equivalence: 'NOT_ESTABLISHED';
  readonly source: { readonly state: string; readonly count: number }; readonly target: { readonly state: string; readonly count: number };
  readonly candidates: { readonly total: number; readonly items: readonly Candidate[]; readonly truncated: boolean };
  readonly counts: { readonly candidates: number; readonly typeConflicts: number; readonly ambiguousNames: number; readonly onlyInSource: number; readonly onlyInTarget: number } | null;
  readonly toEstablish: string;
}
export type PlanStatus = 'NOT_ASSESSABLE' | 'PLANNED';
export interface UnreadDataset { readonly dataset: string; readonly reason: string }
export interface EquivalencePlan {
  readonly schema: typeof EQUIVALENCE_SCHEMA; readonly mode: 'DRY_RUN'; readonly execution: 'NONE'; readonly status: PlanStatus;
  readonly basis: { readonly readinessHash: string; readonly sourceDocumentHash: string; readonly targetDocumentHash: string };
  readonly sections: readonly SectionPlan[];
  readonly totals: { readonly planned: number; readonly notComparable: number };
  readonly unreadDatasets: readonly UnreadDataset[];
  readonly statement: string; readonly planHash: string;
}

const EMPTY_CANDS = { total: 0, items: [] as Candidate[], truncated: false };
const ids = (d: DatasetReadiness, f: Computed['full'][number], side: 'S' | 'T'): { total: number; distinct: number } => {
  // every item of a side is in exactly one of: matches, conflicts, ambiguous, only-in-this-side; a repeated id therefore shows as total > distinct
  const all: string[] = side === 'S'
    ? [...f.matches.map((x) => x.sourceId), ...f.conflicts.map((x) => x.sourceId), ...f.ambiguous.flatMap((x) => x.sourceIds), ...f.onlyS.map((x) => x.id)]
    : [...f.matches.map((x) => x.targetId), ...f.conflicts.map((x) => x.targetId), ...f.ambiguous.flatMap((x) => x.targetIds), ...f.onlyT.map((x) => x.id)];
  void d; return { total: all.length, distinct: new Set(all).size };
};

function sectionOf(f: Computed['full'][number]): SectionPlan {
  const r = f.r; const base = { dataset: r.dataset, label: r.label, equivalence: 'NOT_ESTABLISHED' as const, source: { state: r.source.state, count: r.source.count }, target: { state: r.target.state, count: r.target.count }, toEstablish: TO_ESTABLISH[r.dataset] };
  const nc = (reason: string): SectionPlan => ({ ...base, state: 'NOT_COMPARABLE', reason, candidates: EMPTY_CANDS, counts: null });
  if (r.state !== 'COMPARED') return nc(r.reason ?? 'SECTION_NOT_COMPARED');
  if (r.source.malformedItems > 0 || r.target.malformedItems > 0) return nc('ITEMS_WITHOUT_USABLE_ID_OR_NAME');   // never plan around objects that could not be identified
  const s = ids(r, f, 'S'), t = ids(r, f, 'T');
  if (s.total !== s.distinct || t.total !== t.distinct) return nc('DUPLICATE_IDS_ON_A_SIDE');
  const cands: Candidate[] = f.matches.map((m) => ({ name: m.name, sourceId: m.sourceId, targetId: m.targetId, basis: m.basis, label: 'CANDIDATE_NOT_EQUIVALENT_UNTIL_MAPPED' as const }));
  return { ...base, state: 'PLANNED', reason: null, candidates: { total: cands.length, items: cands.slice(0, PAGE), truncated: cands.length > PAGE }, counts: { candidates: cands.length, typeConflicts: f.conflicts.length, ambiguousNames: f.ambiguous.length, onlyInSource: f.onlyS.length, onlyInTarget: f.onlyT.length } };
}

/** Builds the plan from an already computed readiness. The readiness hash binds the documents; this plan adds integrity rules and the per-section "what is still to establish". */
export function buildEquivalencePlan(c: Computed): EquivalencePlan {
  const sections = DATASET_IDS.map((id) => sectionOf(c.full.find((f) => f.r.dataset === id)!));
  const planned = sections.filter((s) => s.state === 'PLANNED').length;
  const unread: UnreadDataset[] = [
    ...sections.filter((s) => s.state === 'NOT_COMPARABLE').map((s) => ({ dataset: s.label, reason: s.reason ?? 'NOT_COMPARABLE' })),
    ...c.readiness.unknown.map((u) => ({ dataset: u.dataset, reason: u.missing })),
  ];
  const seen = new Set<string>(); const unreadDatasets = unread.filter((u) => { const k = `${u.dataset}|${u.reason}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const body = {
    schema: EQUIVALENCE_SCHEMA, mode: 'DRY_RUN' as const, execution: 'NONE' as const, status: (planned === 0 ? 'NOT_ASSESSABLE' : 'PLANNED') as PlanStatus,
    basis: { readinessHash: c.readiness.readinessHash, sourceDocumentHash: c.readiness.source.documentHash, targetDocumentHash: c.readiness.target.documentHash },
    sections, totals: { planned, notComparable: sections.length - planned }, unreadDatasets, statement: EQUIVALENCE_STATEMENT,
  };
  return { ...body, planHash: contentHashOf(body) };
}

export type EquivalenceRefusal = { readonly ok: false; readonly code: 'PAYLOAD_TOO_LARGE' | 'DOCUMENT_INVALID' | 'SOURCE_AND_TARGET_IDENTICAL'; readonly side: 'SOURCE' | 'TARGET' | null; readonly detail: VerifyCode | null };
/** Verifies BOTH documents (tamper, shape, hash, size) and only then plans. The first failure refuses; nothing is compared from an unverified file. */
export function planEquivalenceFromDocuments(source: unknown, target: unknown): { ok: true; plan: EquivalencePlan; computed: Computed } | EquivalenceRefusal {
  const size = (() => { try { return JSON.stringify(source).length + JSON.stringify(target).length; } catch { return Infinity; } })();
  if (size > MAX_DOCUMENT_BYTES) return { ok: false, code: 'PAYLOAD_TOO_LARGE', side: null, detail: null };
  const vs = verifyDocument(source); if (vs.ok === false) return { ok: false, code: 'DOCUMENT_INVALID', side: 'SOURCE', detail: vs.code };
  const vt = verifyDocument(target); if (vt.ok === false) return { ok: false, code: 'DOCUMENT_INVALID', side: 'TARGET', detail: vt.code };
  const ds = source as InventoryDocument, dt = target as InventoryDocument;
  const c = computeReadiness({ payload: vs.payload, lists: ds.lists, documentHash: ds.documentHash, exportedAtUtc: ds.exportedAtUtc }, { payload: vt.payload, lists: dt.lists, documentHash: dt.documentHash, exportedAtUtc: dt.exportedAtUtc });
  if ('refused' in c) return { ok: false, code: c.refused, side: null, detail: null };
  return { ok: true, plan: buildEquivalencePlan(c), computed: c };
}

const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
export function equivalenceDisplay(p: EquivalencePlan): ReviewDisplay {
  return { id: 'equivalenceplan', title: 'Cross-environment equivalence plan (nothing is changed, nothing is established)', statement: p.statement, sections: [
    { heading: `Status ${p.status}: ${p.totals.planned} section(s) planned, ${p.totals.notComparable} not comparable`, rows: p.sections.map((s) => (s.state === 'PLANNED'
      ? row(s.counts!.typeConflicts + s.counts!.ambiguousNames + s.counts!.onlyInSource > 0 ? 'ATTENTION' : 'OBSERVED', `${s.label}: ${s.counts!.candidates} name candidate(s), equivalence not established`, `Type conflicts ${s.counts!.typeConflicts}; ambiguous names ${s.counts!.ambiguousNames}; only in source ${s.counts!.onlyInSource}; only in target ${s.counts!.onlyInTarget}. Still to check: ${s.toEstablish}`)
      : row('UNKNOWN', `${s.label}: not comparable`, `${s.reason}. This is not a statement that nothing differs. Still to check: ${s.toEstablish}`))) },
    { heading: 'Not read or not read in full (UNKNOWN)', rows: p.unreadDatasets.map((u) => row('UNKNOWN', u.dataset, u.reason)) },
  ] };
}
