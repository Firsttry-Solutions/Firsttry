/**
 * opsBulkModule (R77 OPS-JOURNEY 2): GOVERNED BULK clean-up of unused / duplicate custom fields as four administrator keys over the EXISTING engines (no new engine): the stored-inventory identification, the OPEXEC bulk coordinator
 * (writes/bulkCleanup.ts: chunks of at most 5, live re-check, saved-filter scan, one governed trash plan C3 per chunk, stop at the first chunk that is not COMPLETED, kill switch read between chunks) and the control engine (one
 * recommendation per field; remediation counts only after an independent read-back). Each chunk is its OWN plan with its OWN approval (a different administrator, bound to that plan's hash) and its OWN typed confirmation:
 * there is no "approve all" and no "confirm all". The server keeps no bulk state: the plan records and the recommendations are the state; the client names the chunks it wants to act on.
 * Same availability as the single-field journey: DEFAULT OFF, needs the optional `deps.opsJourney` (not wired in the shipped shell: every key then answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written).
 */
import { sha256Hex } from '../../../domain/enterprise/canonical';
import type { EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { EFFECTS_HASH, approveTrash, executeTrash, getTrash, type PlanView, type Refusal } from '../../../domain/enterprise/writes/trashField';
import { TRASH_MAX_ITEMS_PER_DAY, TRASH_MAX_ITEMS_PER_EXECUTION } from '../../../domain/enterprise/writes/writePort';
import { executeBulkCleanup, proposeBulkCleanup, recommendFieldCleanup, summariseBulkCleanup, type BulkProposal, type ChunkConfirmation, type ChunkRun, type FieldInventoryEntry } from '../../../domain/enterprise/writes/bulkCleanup';
import { impactOf, readBackHash } from '../../../domain/enterprise/opintel/journey';
import { approve, buildRecommendation, handoffOf, isFail, markHandedOff, recordExecution, recordProof, recordVerification, type Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { listRecommendations } from '../../../infra/enterprise/opintelStore';
import { FIELD_ID, CHANGE_ID, bad, changeSeparation, depsOf, fieldOf, nowUtc, ok, plain, recSummary, refusal, run, save, stored, str, type Json } from './opsJourney';

export const MAX_BULK_FIELDS = TRASH_MAX_ITEMS_PER_DAY;
export const MAX_BULK_CHUNKS = Math.ceil(TRASH_MAX_ITEMS_PER_DAY / TRASH_MAX_ITEMS_PER_EXECUTION);
const dupKey = (e: FieldInventoryEntry): string => `${e.name.trim().toLowerCase()}\n${e.fieldType}`;
const plan16 = (hash: string): string => `plan:${hash.slice(0, 16)}`;
const bulkIdOf = (changeIds: readonly string[]): string => `bk_${sha256Hex(`ft-bulk-run:v1\n${[...changeIds].sort().join('\n')}`).slice(0, 32)}`;

/** The control-engine records of ONE chunk: found by the plan hash they carry as evidence and by field. */
async function recsOfChunk(kv: Parameters<typeof listRecommendations>[0], view: PlanView): Promise<Recommendation[]> {
  const ids = new Set(view.items.map((i) => i.fieldId)); const tag = plan16(view.planHash);
  return (await listRecommendations(kv)).recommendations.filter((r) => r.proposal.kind === 'CLEAN_UP_CANDIDATE' && r.proposal.evidence.includes(tag) && ids.has(fieldOf(r)));
}
const chunkIds = (p: unknown): { ok: true; ids: string[] } | { ok: false } => (Array.isArray(p) && p.length >= 1 && p.length <= MAX_BULK_CHUNKS && p.every((x) => typeof x === 'string' && CHANGE_ID.test(x)) && new Set(p as string[]).size === p.length ? { ok: true, ids: p as string[] } : { ok: false });

const propose: EnterpriseHandler = run(['fieldIds', 'acknowledgeEffects'], async (p, ctx, w, call) => {
  const sel = p.fieldIds; if (!Array.isArray(sel) || sel.length < 1 || sel.length > MAX_BULK_FIELDS || !sel.every((x) => typeof x === 'string' && FIELD_ID.test(x)) || new Set(sel as string[]).size !== sel.length) return bad(call, 'REQUEST_INVALID', ['FIELD_IDS_INVALID']);
  const ids = sel as string[];
  if (str(p.acknowledgeEffects) !== EFFECTS_HASH) return bad(call, 'EFFECTS_NOT_ACKNOWLEDGED');
  const sc = await stored(call); if ('out' in sc) return sc.out;
  const cand = new Map(sc.f.finding.candidates.map((c) => [c.fieldId, c]));
  for (const id of ids) if (!cand.has(id)) { const ex = sc.f.finding.excluded.find((e) => e.fieldId === id); return bad(call, 'FIELD_NOT_A_CANDIDATE', [ex ? ex.reason : 'NOT_IN_INVENTORY'], { fieldId: id, explanation: ex ? ex.explanation : 'This field is not in the stored inventory.', nothingProposed: true }); }
  // The coordinator classifies the selected fields together with every field that shares a name and type with one of them (a duplicate is a candidate only next to an in-use sibling).
  const keys = new Set(sc.f.entries.filter((e) => ids.includes(e.fieldId)).map(dupKey)); const subset = sc.f.entries.filter((e) => ids.includes(e.fieldId) || keys.has(dupKey(e)));
  const rec = recommendFieldCleanup(subset); const got = rec.candidates.map((c) => c.fieldId);
  const extra = got.filter((x) => !ids.includes(x)); const missing = ids.filter((x) => !got.includes(x));
  if (extra.length > 0 || missing.length > 0) return bad(call, 'SELECTION_NOT_CLOSED', [extra.length ? `ALSO_CANDIDATES:${extra.slice(0, 5).join(',')}` : `NOT_CANDIDATES:${missing.slice(0, 5).join(',')}`], { explanation: 'Fields that share a name and type are decided together; add the other unused field(s) or select fewer.', nothingProposed: true });
  const deps = depsOf(w, call); const bp = await proposeBulkCleanup(deps, ctx, rec, deps.port.dependencies);
  const created: Json[] = []; const errors: string[] = [];
  for (const ch of bp.chunks) {
    if (ch.status !== 'PROPOSED' || ch.view === null) continue;
    for (const it of ch.view.items) {
      const c = cand.get(it.fieldId); if (!c) continue;
      const impact = impactOf(it.fieldId, it.before);
      const b = buildRecommendation({ kind: 'CLEAN_UP_CANDIDATE', intent: 'CLEAN_UP', subject: { section: 'custom_field', id: it.fieldId, name: c.name }, basis: { source: 'DUPLICATE_UNUSED', evidenceHash: sc.f.finding.inventoryHash, fromRef: null, toRef: null },
        rationale: c.explanation, evidence: [c.reason, plan16(ch.view.planHash), `bulk:${bp.bulkId.slice(3, 19)}`, `impact:${impact.verdict}`], limitations: sc.f.finding.coverageLimitations, change: { operation: 'TRASH_FIELD', fieldId: it.fieldId, fieldType: c.fieldType }, proposedBy: ctx.actor, nowUtc: nowUtc(call) });
      if (isFail(b)) { errors.push(`${it.fieldId}:${b.code}`); continue; }
      const e = await save(call, b.rec); if (e) errors.push(`${it.fieldId}:${e}`); else created.push(recSummary(b.rec));
    }
  }
  const dropped = bp.recommendation.excluded.filter((e) => ids.includes(e.fieldId));
  return ok(call, { bulkId: bp.bulkId, chunks: bp.chunks.map(chunkOut), dropped, recommendations: created, recommendationErrors: errors, snapshot: sc.f.snapshot, limitations: sc.f.finding.coverageLimitations, notInspected: bp.recommendation.notInspected, atomic: false,
    statement: 'Each chunk is its own plan: a DIFFERENT administrator approves it, and you confirm it. Nothing has been changed in Jira. A bulk run is not atomic and has no automatic undo; a field already in the trash is restored by hand.' });
});
const chunkOut = (c: ChunkRun) => ({ index: c.index, fieldIds: c.fieldIds, status: c.status, changeId: c.changeId, planHash: c.planHash, code: c.code, state: c.view?.state ?? null, items: (c.view?.items ?? []).map((i) => ({ fieldId: i.fieldId, status: i.status })) });

/** Approve ONE chunk (its own plan, its own approval): every recommendation of the chunk is approved by the control engine first (separation + expiry), then the governed plan. */
const approveChunk: EnterpriseHandler = run(['changeId', 'planHash'], async (p, ctx, w, call) => {
  const deps = depsOf(w, call); const g = await getTrash(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
  const recs = await recsOfChunk(call.deps.kv, g.view); if (recs.length !== g.view.items.length) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH', [`${recs.length} of ${g.view.items.length}`]);
  const next: Recommendation[] = [];
  for (const r of recs) { const a = approve(r, ctx.actor, nowUtc(call)); if (isFail(a)) return bad(call, a.code, [a.detail.slice(0, 80)]); next.push(a.rec); }
  const a = await approveTrash(deps, ctx, { changeId: str(p.changeId), planHash: str(p.planHash) }); if (a.ok !== true) return refusal(call, a as Refusal);
  const errs: string[] = []; for (const r of next) { const e = await save(call, r); if (e) errs.push(e); }
  return errs.length ? bad(call, 'RECOMMENDATION_NOT_STORED', errs, { view: a.view }) : ok(call, { view: a.view, recommendations: next.map(recSummary) });
});

const confirmOf = (v: unknown): ChunkConfirmation | null => { const c = plain(v); if (!c) return null; return { planHash: str(c.planHash), effectsHash: str(c.effectsHash), actions: Array.isArray(c.actions) ? (c.actions as unknown[]).map(String) : [], itemCount: Number(c.itemCount), fieldIds: Array.isArray(c.fieldIds) ? (c.fieldIds as unknown[]).map(String) : [] }; };
/** DRY_RUN (default): what each chunk would do, nothing written. EXECUTE: needs a confirmation for EVERY named chunk; chunks run in the order given, stop at the first that is not COMPLETED, the kill switch is read before each. */
const execute: EnterpriseHandler = run(['chunks', 'mode', 'confirmations'], async (p, ctx, w, call) => {
  const mode = p.mode === 'EXECUTE' ? 'EXECUTE' : p.mode === undefined || p.mode === 'DRY_RUN' ? 'DRY_RUN' : null; if (!mode) return bad(call, 'MODE_INVALID');
  const cs = chunkIds(p.chunks); if (!cs.ok) return bad(call, 'REQUEST_INVALID', ['CHUNKS_INVALID']);
  const deps = depsOf(w, call); const views: PlanView[] = [];
  for (const id of cs.ids) { const g = await getTrash(deps, ctx, { changeId: id }); if (g.ok !== true) return refusal(call, g as Refusal); views.push(g.view); }
  if (mode === 'DRY_RUN') {
    const out: Json[] = []; for (const v of views) { const d = await executeTrash(deps, ctx, { changeId: v.changeId }); out.push(d.ok === true ? { changeId: v.changeId, state: v.state, wouldTrash: (d as { wouldTrash?: unknown }).wouldTrash ?? v.items.map((i) => i.fieldId) } : { changeId: v.changeId, refused: (d as Refusal).code }); }
    return ok(call, { mode: 'DRY_RUN', chunks: out, statement: 'Dry run: nothing was changed.' });
  }
  const notReady = views.filter((v) => v.state !== 'APPROVED' && v.state !== 'PAUSED' && v.state !== 'COMPLETED'); if (notReady.length) return bad(call, 'CHUNK_NOT_APPROVED', notReady.map((v) => `${v.changeId}:${v.state}`).slice(0, 5));
  const conf = Array.isArray(p.confirmations) ? p.confirmations.map((x) => ({ id: str(plain(x)?.changeId), c: confirmOf(plain(x)?.confirm) })) : [];
  const confirmations: Record<string, ChunkConfirmation> = {}; for (const x of conf) if (x.c && CHANGE_ID.test(x.id)) confirmations[x.id] = x.c;
  const missing = views.filter((v) => v.state !== 'COMPLETED' && !confirmations[v.changeId]); if (missing.length) return bad(call, 'CONFIRMATION_MISSING', missing.map((v) => v.changeId).slice(0, 5), { nothingChanged: true });
  const recsBefore = new Map<string, Recommendation[]>(); for (const v of views) { const rs = await recsOfChunk(call.deps.kv, v); if (rs.length !== v.items.length) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH', [v.changeId]); recsBefore.set(v.changeId, rs); }
  // every recommendation of every chunk must be APPROVED and hand-off-able BEFORE the first write
  for (const [, rs] of recsBefore) for (const r of rs) { if (r.lifecycle.state === 'APPROVED') { const h = handoffOf(r, nowUtc(call)); if (isFail(h)) return bad(call, h.code, [h.detail.slice(0, 80)], { nothingChanged: true }); } }
  const chunks: ChunkRun[] = views.map((v, i) => ({ index: i, fieldIds: v.items.map((x) => x.fieldId), status: v.state === 'COMPLETED' ? 'COMPLETED' : 'APPROVED', changeId: v.changeId, planHash: v.planHash, code: null, view: v }));
  // The coordinator only reads the chunks and the bulk id; the recommendation text of the original proposal is not needed to run approved chunks.
  const proposal = { bulkId: bulkIdOf(cs.ids), recommendationHash: '', recommendation: null, chunks } as unknown as BulkProposal;
  const r = await executeBulkCleanup(deps, ctx, proposal, confirmations);
  const errs: string[] = [];
  for (const ch of r.chunks) {
    if (ch.view === null || !['COMPLETED', 'PARTIAL', 'FAILED'].includes(ch.view.state)) continue;
    const view = ch.view;
    for (const rec of recsBefore.get(ch.changeId ?? '') ?? []) {
      if (rec.lifecycle.state !== 'APPROVED') continue;                              // a replay of a recorded chunk records nothing twice
      const item = view.items.find((i) => i.fieldId === fieldOf(rec)); const h = markHandedOff(rec, nowUtc(call)); if (isFail(h)) { errs.push(h.code); continue; }
      const ex = recordExecution(h.rec, { proposalHash: rec.proposalHash, outcome: item?.status === 'TRASHED_VERIFIED' ? 'APPLIED' : view.state === 'FAILED' ? 'FAILED' : 'PARTIAL', receiptRef: view.changeId, executedAtUtc: nowUtc(call) }, nowUtc(call)); if (isFail(ex)) { errs.push(ex.code); continue; }
      const e1 = await save(call, h.rec); const e2 = e1 ? e1 : await save(call, ex.rec); if (e2) errs.push(e2);
    }
  }
  const s = summariseBulkCleanup(r);
  return ok(call, { mode: 'EXECUTE', run: { bulkId: r.bulkId, stoppedBecause: r.stoppedBecause, chunks: r.chunks.map(chunkOut) }, summary: s, recordingErrors: errs,
    statement: r.stoppedBecause === null ? 'All named chunks ran. They are NOT yet counted as cleaned up: verify each chunk independently.' : `The run STOPPED (${r.stoppedBecause}); later chunks were not attempted. Chunks that ran are NOT yet counted as cleaned up until verified.` });
});

/** VERIFY + PROVE for ONE chunk: an independent fresh read of every field; only a field that reads TRASHED is counted. */
const verify: EnterpriseHandler = run(['changeId'], async (p, ctx, w, call) => {
  const deps = depsOf(w, call); const g = await getTrash(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
  const recs = await recsOfChunk(call.deps.kv, g.view); if (recs.length === 0) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH', ['NO_RECOMMENDATIONS_FOR_CHUNK']);
  const out: Json[] = []; let verified = 0;
  for (const rec of recs) {
    const id = fieldOf(rec); const rb = await deps.port.readField(id);
    if (rb.status !== 'OK') { out.push({ fieldId: id, verified: false, reason: `READ_BACK_${rb.status}` }); continue; }
    const v = recordVerification(rec, { observedEvidenceHash: readBackHash(id, rb.value.state, rb.value.name), observedAtUtc: nowUtc(call), independent: true, conditionHolds: rb.value.state === 'TRASHED' }, nowUtc(call));
    if (isFail(v)) { out.push({ fieldId: id, verified: false, reason: v.code }); continue; }
    let r2 = v.rec; const e1 = await save(call, r2); let e2: string | null = null;
    if (!e1 && r2.lifecycle.state === 'VERIFIED') { const pr = recordProof(r2, g.view.changeId, nowUtc(call)); if (!isFail(pr)) { r2 = pr.rec; e2 = await save(call, r2); } }
    const done = !e1 && !e2 && r2.lifecycle.state === 'PROVEN'; if (done) verified++;
    out.push({ fieldId: id, verified: done, observedState: rb.value.state, recommendation: recSummary(r2), ...(e1 || e2 ? { reason: 'RECOMMENDATION_NOT_STORED' } : {}) });
  }
  return ok(call, { changeId: g.view.changeId, planHash: g.view.planHash, fields: out, verifiedCount: verified, notVerifiedCount: out.length - verified,
    statement: verified === out.length ? 'Verified: separate reads of Jira show every field of this chunk in the trash. Restoring is described, not automated.' : 'Not every field is verified. Only fields shown as verified count as cleaned up.' });
});

export const opsBulkModule: EnterpriseResolverModule = {
  name: 'ops-bulk',
  resolvers: { ft_opsBulkPropose_v1: propose, ft_opsBulkApprove_v1: approveChunk, ft_opsBulkExecute_v1: execute, ft_opsBulkVerify_v1: verify },
  separation: { ft_opsBulkApprove_v1: (a) => changeSeparation(a) },
  classification: {
    ft_opsBulkPropose_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsBulkApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_opsBulkExecute_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsBulkVerify_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
  },
};
/** Lapse class of every key (licence gating; pinned equal to KEY_LAPSE_CLASS by a test). A lapsed licence stops NEW bulk work; approval and verification of work already authorised continue; the kill switch and cancel stay in the single-field journey (free floor). */
export const OPS_BULK_LAPSE_CLASS: Readonly<Record<string, 'NEW_PAID_WORK' | 'CONTINUE_AUTHORISED_WORK'>> = Object.freeze({
  ft_opsBulkPropose_v1: 'NEW_PAID_WORK', ft_opsBulkApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsBulkExecute_v1: 'NEW_PAID_WORK', ft_opsBulkVerify_v1: 'CONTINUE_AUTHORISED_WORK',
});
