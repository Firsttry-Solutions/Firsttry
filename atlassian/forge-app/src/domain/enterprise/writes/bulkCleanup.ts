/**
 * Governed BULK ADMINISTRATION, narrowest supported slice (R77 operational execution, requirement XP14): safe UNUSED / DUPLICATE custom-field clean-up, executed PER CHUNK through the existing governed trash workflow (C3, trashField.ts).
 * PURE domain logic over injected ports: no I/O, no clock, no platform import. Pipeline:
 *   DISCOVER   `recommendFieldCleanup` reads an inventory of fields (ids, names, types, KNOWN association lists) and classifies every field: candidate or excluded WITH A REASON.
 *   ANALYSE    dependency/impact: a field is a candidate only when contexts, projects and screens are ALL known and empty (a list that could not be read is UNKNOWN, never "none"); a duplicate is proposed only when a same-name
 *              same-type sibling is in use, so something carries on serving the name. Field VALUES stored on issues are NOT read anywhere: that effect stays UNKNOWN in the C3 effects list the operator must acknowledge.
 *   RECOMMEND  chunks of at most TRASH_MAX_ITEMS_PER_EXECUTION fields; a daily-cap schedule; a hash-sealed recommendation. `execution: 'NONE'`: a recommendation changes nothing.
 *   APPROVE    every chunk is its OWN C3 plan with its OWN independent approval (separation of duties, hash-bound). There is no "approve all".
 *   EXECUTE    `executeBulkCleanup` runs chunks one after another; each needs its OWN explicit confirmation supplied by a person (never generated here); the kill switch is read before every chunk and again by the engine before every
 *              item; the run STOPS at the first chunk that is not COMPLETED and every later chunk is reported NOT_ATTEMPTED.
 *   VERIFY     each item is verified by a read-back inside the C3 engine (the field must read TRASHED); a successful write call is never proof.
 *   PROVE      `summariseBulkCleanup` aggregates per-chunk outcomes from the per-chunk audit chains. It states `atomic: false`: a bulk run is NEVER atomic and has no automated rollback; each applied item has a described,
 *              not-automated inverse (restore) inside its own chunk view.
 * Idempotency: change ids and per-item keys are deterministic from the plan hash, so a replayed propose or execute returns the same record and sends no second write.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { cancelTrash, approveTrash, executeTrash, proposeTrash, EFFECTS_HASH, type ExecuteResult, type PlanView, type Refusal, type Result, type WorkflowDeps } from './trashField';
import { TRASH_MAX_ITEMS_PER_DAY, TRASH_MAX_ITEMS_PER_EXECUTION, type FieldAssociations, type PortOutcome, type WriteContext } from './writePort';
import { personDataIn, safeLabel } from './governedWriteEngine';

const FIELD_ID = /^customfield_[0-9]{1,10}$/;
export interface FieldInventoryEntry { readonly fieldId: string; readonly name: string; readonly fieldType: string; readonly state: 'ACTIVE' | 'TRASHED'; readonly associations: FieldAssociations; readonly associationsTruncated?: boolean }
/** Reference of the custom field by SAVED FILTERS, read from the platform. Only a COMPLETE scan answers OK; the scope says which filters the scan could see (never all of them: private filters of other people are not visible). */
export interface FieldDependencyPort { readFilterReferences(fieldId: string, fieldName: string): Promise<PortOutcome<{ readonly referencingFilterIds: readonly string[]; readonly scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' }>> }
/** What is NOT inspected, whatever the checks say: "apparently unused" is never conclusively safe. */
export const NOT_INSPECTED: readonly string[] = Object.freeze(['STORED_ISSUE_FIELD_VALUES', 'AUTOMATION_RULES', 'PRIVATE_FILTERS_OF_OTHER_USERS', 'DASHBOARD_GADGETS_AND_BOARDS', 'FIELD_CONFIGURATIONS_AND_SCREEN_SCHEMES_BEYOND_THE_FIELD_SCREENS_READ', 'EXTERNAL_INTEGRATIONS']);
export type CleanupReason = 'UNUSED_NO_ASSOCIATIONS' | 'DUPLICATE_NAME_AND_TYPE_UNUSED_SIBLING_IN_USE';
export type ExclusionReason = 'NOT_A_CUSTOM_FIELD_ID' | 'ALREADY_TRASHED' | 'ASSOCIATIONS_UNKNOWN' | 'ASSOCIATIONS_TRUNCATED' | 'IN_USE' | 'DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY' | 'PERSON_DATA_IN_NAME' | 'LIVE_RECHECK_IN_USE' | 'LIVE_RECHECK_UNKNOWN' | 'LIVE_RECHECK_REFERENCED_BY_FILTER' | 'LIVE_RECHECK_DEPENDENCY_UNKNOWN';
export interface CleanupCandidate { readonly fieldId: string; readonly name: string; readonly fieldType: string; readonly reason: CleanupReason; /** an apparently-unused field is never conclusively safe */ readonly assessment: 'APPARENTLY_UNUSED_NOT_CONCLUSIVE' }
export interface CleanupExclusion { readonly fieldId: string; readonly reason: ExclusionReason }
export interface CleanupChunk { readonly index: number; readonly fieldIds: readonly string[]; readonly dayOffset: number }
export interface CleanupRecommendation {
  readonly schema: 'ft.bulkCleanupRecommendation@1'; readonly execution: 'NONE'; readonly candidates: readonly CleanupCandidate[]; readonly excluded: readonly CleanupExclusion[]; readonly chunks: readonly CleanupChunk[];
  readonly caps: { readonly perChunk: number; readonly perDay: number }; readonly unknownEffects: readonly string[]; readonly notInspected: readonly string[]; readonly conclusive: false; readonly executionAuthority: 'NONE_RECOMMENDATION_ONLY'; readonly atomic: false; readonly recommendationHash: string; readonly bulkId: string;
}
const refused = <T>(r: Result<T>): r is Refusal => r.ok === false;
const num = (id: string): number => Number(id.slice('customfield_'.length));
const known = (l: readonly string[] | null): l is readonly string[] => l !== null;
const unused = (a: FieldAssociations): boolean => known(a.contextIds) && known(a.projectIds) && known(a.screenIds) && a.contextIds.length === 0 && a.projectIds.length === 0 && a.screenIds.length === 0;
const unknownAssoc = (a: FieldAssociations): boolean => !known(a.contextIds) || !known(a.projectIds) || !known(a.screenIds);
const dupKey = (e: FieldInventoryEntry): string => `${e.name.trim().toLowerCase()}\n${e.fieldType}`;
export const UNKNOWN_EFFECTS: readonly string[] = Object.freeze(['VALUES_STORED_ON_ISSUES_ARE_NOT_READ', 'SAVED_FILTERS_AND_AUTOMATIONS_REFERENCING_THE_FIELD_ARE_NOT_READ', 'DATA_RECOVERABILITY_AFTER_TRASH_IS_ONLY_AS_DOCUMENTED_BY_THE_PLATFORM']);

/** DISCOVER + ANALYSE + RECOMMEND. Deterministic: same inventory, same recommendation hash. */
export function recommendFieldCleanup(inventory: readonly FieldInventoryEntry[]): CleanupRecommendation {
  const excluded: CleanupExclusion[] = []; const cands: CleanupCandidate[] = []; const live: FieldInventoryEntry[] = [];
  for (const e of [...inventory].sort((a, b) => (a.fieldId < b.fieldId ? -1 : a.fieldId > b.fieldId ? 1 : 0))) {
    if (!FIELD_ID.test(e.fieldId)) { excluded.push({ fieldId: String(e.fieldId).slice(0, 40), reason: 'NOT_A_CUSTOM_FIELD_ID' }); continue; }
    if (e.state !== 'ACTIVE') { excluded.push({ fieldId: e.fieldId, reason: 'ALREADY_TRASHED' }); continue; }
    if (personDataIn({ n: e.name })) { excluded.push({ fieldId: e.fieldId, reason: 'PERSON_DATA_IN_NAME' }); continue; }
    live.push(e);
  }
  const groups = new Map<string, FieldInventoryEntry[]>(); for (const e of live) { const k = dupKey(e); const g = groups.get(k) ?? []; g.push(e); groups.set(k, g); }
  for (const e of live) {
    if (unknownAssoc(e.associations)) { excluded.push({ fieldId: e.fieldId, reason: 'ASSOCIATIONS_UNKNOWN' }); continue; }
    if (e.associationsTruncated === true) { excluded.push({ fieldId: e.fieldId, reason: 'ASSOCIATIONS_TRUNCATED' }); continue; }
    if (!unused(e.associations)) { excluded.push({ fieldId: e.fieldId, reason: 'IN_USE' }); continue; }
    const sibs = (groups.get(dupKey(e)) ?? []).filter((s) => s.fieldId !== e.fieldId);
    if (sibs.length === 0) { cands.push({ fieldId: e.fieldId, name: safeLabel(e.name), fieldType: e.fieldType, reason: 'UNUSED_NO_ASSOCIATIONS', assessment: 'APPARENTLY_UNUSED_NOT_CONCLUSIVE' }); continue; }
    if (sibs.some((s) => !unknownAssoc(s.associations) && !unused(s.associations))) cands.push({ fieldId: e.fieldId, name: safeLabel(e.name), fieldType: e.fieldType, reason: 'DUPLICATE_NAME_AND_TYPE_UNUSED_SIBLING_IN_USE', assessment: 'APPARENTLY_UNUSED_NOT_CONCLUSIVE' });
    else excluded.push({ fieldId: e.fieldId, reason: 'DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY' });   // nothing would keep serving the name: a person decides, the tool does not
  }
  cands.sort((a, b) => num(a.fieldId) - num(b.fieldId)); excluded.sort((a, b) => (a.fieldId < b.fieldId ? -1 : a.fieldId > b.fieldId ? 1 : 0));
  return seal(cands, excluded);
}
function seal(cands: readonly CleanupCandidate[], excluded: readonly CleanupExclusion[]): CleanupRecommendation {
  const chunks: CleanupChunk[] = []; for (let i = 0; i < cands.length; i += TRASH_MAX_ITEMS_PER_EXECUTION) chunks.push({ index: chunks.length, fieldIds: cands.slice(i, i + TRASH_MAX_ITEMS_PER_EXECUTION).map((c) => c.fieldId), dayOffset: 0 });
  let used = 0, day = 0; const scheduled = chunks.map((c) => { if (used + c.fieldIds.length > TRASH_MAX_ITEMS_PER_DAY) { day += 1; used = 0; } used += c.fieldIds.length; return { ...c, dayOffset: day }; });   // the engine enforces the cap; the schedule only tells the operator when the next chunk may run
  const body = { schema: 'ft.bulkCleanupRecommendation@1' as const, candidates: cands, excluded, chunks: scheduled, notInspected: NOT_INSPECTED };
  const recommendationHash = sha256Hex(canonicalJson(body));
  return { ...body, execution: 'NONE', caps: { perChunk: TRASH_MAX_ITEMS_PER_EXECUTION, perDay: TRASH_MAX_ITEMS_PER_DAY }, unknownEffects: UNKNOWN_EFFECTS, notInspected: NOT_INSPECTED, conclusive: false, executionAuthority: 'NONE_RECOMMENDATION_ONLY', atomic: false, recommendationHash, bulkId: `bk_${sha256Hex(`ft-bulk:v1\n${recommendationHash}`).slice(0, 32)}` };
}

export type ChunkStatus = 'PROPOSED' | 'PROPOSE_REFUSED' | 'IMPACT_CHANGED_CANCELLED' | 'APPROVED' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'PAUSED' | 'REFUSED' | 'NOT_ATTEMPTED';
export interface ChunkRun { readonly index: number; readonly fieldIds: readonly string[]; readonly status: ChunkStatus; readonly changeId: string | null; readonly planHash: string | null; readonly code: string | null; readonly view: PlanView | null }
export interface BulkProposal { readonly bulkId: string; readonly recommendationHash: string; readonly recommendation: CleanupRecommendation; readonly chunks: readonly ChunkRun[] }

/** Live impact re-check, then one C3 proposal per chunk. A chunk whose live state no longer matches the recommendation is dropped or cancelled, never proposed as it was. */
export async function proposeBulkCleanup(deps: WorkflowDeps, ctx: WriteContext, rec: CleanupRecommendation, dependencies: FieldDependencyPort | undefined): Promise<BulkProposal> {
  const dropped: CleanupExclusion[] = []; const keep: CleanupCandidate[] = [];
  for (const c of rec.candidates) {
    const a = await deps.port.readAssociations(c.fieldId);
    if (a.status !== 'OK' || unknownAssoc(a.value)) { dropped.push({ fieldId: c.fieldId, reason: 'LIVE_RECHECK_UNKNOWN' }); continue; }
    if (!unused(a.value)) { dropped.push({ fieldId: c.fieldId, reason: 'LIVE_RECHECK_IN_USE' }); continue; }
    // A material dependency that cannot be assessed refuses the candidate: no dependency port, a failing scan or an incomplete one is UNKNOWN, never "none".
    let d: PortOutcome<{ readonly referencingFilterIds: readonly string[] }>; try { d = dependencies ? await dependencies.readFilterReferences(c.fieldId, c.name) : { status: 'ERROR', transient: false }; } catch { d = { status: 'ERROR', transient: true }; }
    if (d.status !== 'OK') { dropped.push({ fieldId: c.fieldId, reason: 'LIVE_RECHECK_DEPENDENCY_UNKNOWN' }); continue; }
    if (d.value.referencingFilterIds.length > 0) { dropped.push({ fieldId: c.fieldId, reason: 'LIVE_RECHECK_REFERENCED_BY_FILTER' }); continue; }
    keep.push(c);
  }
  const effective = dropped.length === 0 ? rec : seal(keep, [...rec.excluded, ...dropped].sort((a, b) => (a.fieldId < b.fieldId ? -1 : a.fieldId > b.fieldId ? 1 : 0)));
  const runs: ChunkRun[] = [];
  for (const ch of effective.chunks) {
    const p: Result<{ readonly view: PlanView; readonly created: boolean }> = await proposeTrash(deps, ctx, { fieldIds: ch.fieldIds, acknowledgeEffects: EFFECTS_HASH });
    if (refused(p)) { runs.push({ index: ch.index, fieldIds: ch.fieldIds, status: 'PROPOSE_REFUSED', changeId: null, planHash: null, code: p.code, view: null }); continue; }
    const changed = p.view.items.some((i) => !unused({ contextIds: i.before.contextIds, projectIds: i.before.projectIds, screenIds: i.before.screenIds }));
    if (changed) { const c = await cancelTrash(deps, ctx, { changeId: p.view.changeId }); runs.push({ index: ch.index, fieldIds: ch.fieldIds, status: 'IMPACT_CHANGED_CANCELLED', changeId: p.view.changeId, planHash: p.view.planHash, code: refused(c) ? c.code : null, view: refused(c) ? p.view : c.view }); continue; }
    runs.push({ index: ch.index, fieldIds: ch.fieldIds, status: 'PROPOSED', changeId: p.view.changeId, planHash: p.view.planHash, code: null, view: p.view });
  }
  return { bulkId: effective.bulkId, recommendationHash: effective.recommendationHash, recommendation: effective, chunks: runs };
}

/** Independent approval of every proposed chunk by ONE other administrator; each is bound to its own plan hash. A refusal of one chunk does not approve or block the others. */
export async function approveBulkCleanup(deps: WorkflowDeps, ctx: WriteContext, proposal: BulkProposal): Promise<BulkProposal> {
  const runs: ChunkRun[] = [];
  for (const ch of proposal.chunks) {
    if (ch.status !== 'PROPOSED' || ch.changeId === null || ch.planHash === null) { runs.push(ch); continue; }
    const a = await approveTrash(deps, ctx, { changeId: ch.changeId, planHash: ch.planHash });
    runs.push(refused(a) ? { ...ch, status: 'REFUSED', code: a.code } : { ...ch, status: 'APPROVED', view: a.view, code: null });
  }
  return { ...proposal, chunks: runs };
}

/** The explicit confirmation a person supplies for ONE chunk (exactly what executeTrash requires); never built by this module. */
export interface ChunkConfirmation { readonly effectsHash: string; readonly planHash: string; readonly actions: readonly string[]; readonly itemCount: number; readonly fieldIds: readonly string[] }
export type BulkStopReason = 'KILL_SWITCH_OFF' | 'CHUNK_NOT_COMPLETED' | 'CONFIRMATION_MISSING' | null;
export interface BulkRun { readonly bulkId: string; readonly chunks: readonly ChunkRun[]; readonly stoppedBecause: BulkStopReason }

const statusOfView = (v: PlanView): ChunkStatus => (v.state === 'COMPLETED' ? 'COMPLETED' : v.state === 'PARTIAL' ? 'PARTIAL' : v.state === 'PAUSED' ? 'PAUSED' : 'FAILED');
/** Executes approved chunks in order. Stops at the first chunk that is not COMPLETED; the rest are NOT_ATTEMPTED with the reason. A replay of a finished chunk returns its recorded view and sends nothing. */
export async function executeBulkCleanup(deps: WorkflowDeps, ctx: WriteContext, proposal: BulkProposal, confirmations: Readonly<Record<string, ChunkConfirmation>>): Promise<BulkRun> {
  const runs: ChunkRun[] = []; let stop: BulkStopReason = null;
  for (const ch of proposal.chunks) {
    if (stop !== null || ch.changeId === null) { runs.push(ch.status === 'APPROVED' ? { ...ch, status: 'NOT_ATTEMPTED', code: stop } : ch); continue; }
    if (ch.status !== 'APPROVED' && ch.status !== 'COMPLETED') { runs.push(ch); continue; }   // refused / cancelled chunks stay as they are and do not stop the others
    const conf = confirmations[ch.changeId];
    if (!conf) { stop = 'CONFIRMATION_MISSING'; runs.push({ ...ch, status: 'NOT_ATTEMPTED', code: stop }); continue; }
    let allowed: boolean; try { allowed = await deps.killSwitchAllows(); } catch { allowed = false; }   // an unreadable switch is a closed switch
    if (!allowed) { stop = 'KILL_SWITCH_OFF'; runs.push({ ...ch, status: 'NOT_ATTEMPTED', code: stop }); continue; }
    const r: Result<ExecuteResult> = await executeTrash(deps, ctx, { changeId: ch.changeId, mode: 'EXECUTE', confirm: conf });
    if (refused(r)) { stop = r.code === 'KILL_SWITCH_OFF' ? 'KILL_SWITCH_OFF' : 'CHUNK_NOT_COMPLETED'; runs.push({ ...ch, status: 'REFUSED', code: r.code }); continue; }
    const st = statusOfView(r.view); runs.push({ ...ch, status: st, code: null, view: r.view }); if (st !== 'COMPLETED') stop = 'CHUNK_NOT_COMPLETED';
  }
  return { bulkId: proposal.bulkId, chunks: runs, stoppedBecause: stop };
}

export type BulkVerdict = 'ALL_VERIFIED' | 'PARTIAL' | 'NONE_APPLIED' | 'INCOMPLETE';
export interface BulkSummary { readonly bulkId: string; readonly verdict: BulkVerdict; readonly atomic: false; readonly rollback: 'NOT_AUTOMATED_PER_ITEM_INVERSE_DESCRIBED_IN_CHUNK_VIEWS'; readonly itemsVerified: number; readonly itemsNotVerified: number; readonly chunksByStatus: Readonly<Record<string, number>>; readonly stoppedBecause: BulkStopReason; readonly evidence: readonly { readonly index: number; readonly changeId: string | null; readonly planHash: string | null; readonly state: string | null }[] }
/** PROVE: the aggregate is computed from the recorded chunk views only; it claims nothing the per-chunk read-backs did not verify. */
export function summariseBulkCleanup(run: BulkRun): BulkSummary {
  let ok = 0, bad = 0; const by: Record<string, number> = {};
  for (const c of run.chunks) {
    by[c.status] = (by[c.status] ?? 0) + 1;
    if (c.view && (c.status === 'COMPLETED' || c.status === 'PARTIAL' || c.status === 'FAILED' || c.status === 'PAUSED')) for (const i of c.view.items) { if (i.status === 'TRASHED_VERIFIED') ok += 1; else bad += 1; }
    else if (c.status === 'NOT_ATTEMPTED' || c.status === 'REFUSED') bad += c.fieldIds.length;
  }
  const attempted = run.chunks.filter((c) => c.status === 'COMPLETED' || c.status === 'PARTIAL' || c.status === 'FAILED' || c.status === 'PAUSED' || c.status === 'REFUSED' || c.status === 'NOT_ATTEMPTED');
  const verdict: BulkVerdict = ok === 0 ? 'NONE_APPLIED' : bad === 0 && attempted.length > 0 && attempted.every((c) => c.status === 'COMPLETED') ? 'ALL_VERIFIED' : run.stoppedBecause !== null && bad > 0 ? 'INCOMPLETE' : 'PARTIAL';
  return { bulkId: run.bulkId, verdict, atomic: false, rollback: 'NOT_AUTOMATED_PER_ITEM_INVERSE_DESCRIBED_IN_CHUNK_VIEWS', itemsVerified: ok, itemsNotVerified: bad, chunksByStatus: by, stoppedBecause: run.stoppedBecause, evidence: run.chunks.map((c) => ({ index: c.index, changeId: c.changeId, planHash: c.planHash, state: c.view?.state ?? null })) };
}
