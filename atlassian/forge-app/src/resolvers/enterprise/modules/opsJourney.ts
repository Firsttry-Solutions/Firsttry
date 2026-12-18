/**
 * opsJourneyModule (R77 OPS-JOURNEY): the FIRST COMPLETE customer journey for an unused / duplicate custom field, as ten administrator keys over EXISTING engines (no new engine):
 *   collect (read inventory, finding + coverage limits)  ->  propose (impact assessment, hash-sealed plan, typed recommendation)  ->  approve (a DIFFERENT administrator, bound to the plan hash)
 *   ->  execute (dry run by default; a real run needs the explicit confirmation; governed trash workflow C3)  ->  verify (an INDEPENDENT fresh read)  ->  monitor (recurrence).
 * DEFAULT OFF and NOT WIRED IN PRODUCTION: the journey port (reads + the one trash write; variants/ops-journey/, needs a scope that exists only in a non-shipped manifest variant) and the change store arrive through the
 * optional `deps.opsJourney`, which the Forge shell does not set; without it every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. The flag ENTERPRISE_WRITE_TRASH_FIELD (exact `true`) and the
 * installation kill switch are checked by the workflow on every call. The central guard has already decided administrator, licence class (KEY_LAPSE_CLASS) and persistable attribution; the workflow re-checks them.
 * Remediation is counted only by the control engine: an APPLIED execution AND an independent read-back after it that shows the field TRASHED.
 */
import { isSameActor } from '../../../domain/enterprise/actorRef';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { EFFECTS_HASH, TRASH_EFFECTS, SCOPES_REQUIRED, WRITE_DISCLOSURE, approveTrash, cancelTrash, executeTrash, getTrash, proposeTrash, type PlanView, type Refusal } from '../../../domain/enterprise/writes/trashField';
import { TRASH_MAX_ITEMS_PER_DAY, WRITE_FLAG_TRASH_FIELD, writeFlagEnabled, type WriteContext } from '../../../domain/enterprise/writes/writePort';
import { CHANGE_SCHEMA as RESTORE_SCHEMA, planHashOf as restorePlanHashOf, type ChangeRecord as RestoreRecord } from '../../../domain/enterprise/writes/restoreField';
import { scopeDigestOf } from '../../../domain/enterprise/auditEvent';
import { impactOf, monitorRecurrence, readBackHash } from '../../../domain/enterprise/opintel/journey';
import type { SnapshotFinding } from '../../../domain/enterprise/opintel/inventoryIdentify';
import { latestFinding } from '../../../infra/enterprise/opintelInventory';
import { approve, buildRecommendation, countsAsRemediation, handoffOf, isFail, markHandedOff, recordExecution, recordMonitoring, recordProof, recordVerification, reject, summarise, type Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { listRecommendations, loadRecommendation, saveRecommendationVersion } from '../../../infra/enterprise/opintelStore';

export type Json = Record<string, unknown>;
export type W = NonNullable<EnterpriseCall['deps']['opsJourney']>;
export const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
export const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const nowUtc = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
export const bad = (c: EnterpriseCall, code: string, reasons: string[] = [], extra: Json = {}) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: nowUtc(c), ...extra });
export const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: nowUtc(c), data });
export const refusal = (c: EnterpriseCall, f: Refusal) => ({ ok: false as const, code: f.code, message: f.code, reasons: f.detail ? [String(f.detail).slice(0, 80)] : [], licenceCode: f.licenceCode, retryAfterSeconds: f.retryAfterSec, generatedAtUtc: nowUtc(c) });
export const FIELD_ID = /^customfield_[0-9]{1,10}$/; export const CHANGE_ID = /^wc_[0-9a-f]{32}$/; export const REC_ID = /^rec_[0-9a-f]{32}$/;

export function contextOf(call: EnterpriseCall): WriteContext | null {
  const tenantId = call.auth?.tenantId; const attr = call.attribution;
  if (!tenantId || !attr || !attr.persistable || attr.storedActor.kind !== 'PSEUDONYM' || !call.authz) return null;
  return { tenantId, actor: attr.storedActor, administrator: call.authz.adminCheck === 'VERIFIED_ADMIN', entitlement: { state: 'LICENSED', reason: 'ACTIVE' } };
}
export const depsOf = (w: W, call: EnterpriseCall) => ({
  store: w.store, port: w.port(), audit: { append: async (i: Parameters<NonNullable<EnterpriseCall['deps']['audit']>['append']>[0]) => { if (!call.deps.audit) throw new Error('AUDIT_UNAVAILABLE'); await call.deps.audit.append(i); } },
  nowMs: () => call.deps.clock.nowMs(), env: () => call.deps.flagEnv?.() ?? {}, killSwitchAllows: w.killSwitchAllows,
});

/** Guard shared by every key: wired, no unknown request fields, an attributable verified administrator. */
export const run = (allowed: readonly string[], fn: (p: Json, ctx: WriteContext, w: W, call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
  const w = call.deps.opsJourney; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  try { return await fn(p, ctx, w, call); } catch (e) { void e; return bad(call, 'JOURNEY_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }   // reported as a value: never "done"
};

/** DISCOVER (shipped build): the newest STORED inventory snapshot of the durable collector (ft_collectInventory_v1: paged, resumable, complete-or-UNKNOWN), never a capped live read. Needs only storage and the clock, so it works when the execution adapter is not wired. */
export async function stored(call: EnterpriseCall): Promise<{ f: SnapshotFinding } | { out: ReturnType<typeof bad> }> {
  const l = await latestFinding(call.deps.kv, call.deps.clock.nowMs());
  if (l.status === 'NO_SNAPSHOT') return { out: bad(call, 'NO_INVENTORY_SNAPSHOT', ['NO_STORED_INVENTORY'], { nextStep: 'Collect the inventory first (the existing inventory collection, ft_collectInventory_v1). It reads Jira with read scopes only, in resumable pages, and stores a versioned snapshot.' }) };
  if (l.status === 'UNREADABLE') return { out: bad(call, 'INVENTORY_SNAPSHOT_UNREADABLE', [l.code], { nextStep: 'Collect the inventory again.' }) };
  return { f: l.result };
}

export const recSummary = (r: Recommendation) => ({ recId: r.recId, proposalHash: r.proposalHash, state: r.lifecycle.state, version: r.lifecycle.version, kind: r.proposal.kind, subject: r.proposal.subject, change: r.proposal.change, limitations: r.proposal.limitations, expiresAtUtc: r.proposal.expiresAtUtc,
  executedOutcome: r.lifecycle.execution?.outcome ?? null, verification: r.lifecycle.verification?.outcome ?? null, proofRef: r.lifecycle.proofRef, countsAsRemediation: countsAsRemediation(r), history: r.lifecycle.history.slice(-8) });
/** Stores the next version of a recommendation. A refused or conflicting save is reported, never hidden. */
export async function save(call: EnterpriseCall, r: Recommendation): Promise<string | null> { const s = await saveRecommendationVersion(call.deps.kv, r); return s.status === 'REFUSED' ? s.code ?? 'REC_STORE_REFUSED' : null; }
export async function loadRec(call: EnterpriseCall, id: string): Promise<{ rec: Recommendation } | { err: ReturnType<typeof bad> }> {
  if (!REC_ID.test(id)) return { err: bad(call, 'REQUEST_INVALID', ['RECOMMENDATION_ID_INVALID']) };
  const l = await loadRecommendation(call.deps.kv, id);
  if (l.status === 'FOUND') return { rec: l.rec }; return { err: bad(call, l.status === 'NOT_FOUND' ? 'RECOMMENDATION_NOT_FOUND' : 'RECOMMENDATION_INVALID', [l.status === 'INVALID' ? l.code : 'NOT_FOUND']) };
}
export const fieldOf = (r: Recommendation): string => String(r.proposal.change?.fieldId ?? '');
const refOk = (r: Recommendation, view: PlanView): boolean => view.items.length === 1 && view.items[0].fieldId === fieldOf(r) && r.proposal.evidence.includes(`plan:${view.planHash.slice(0, 16)}`);
const statusOf = async (w: W, call: EnterpriseCall) => {
  const flagOn = writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_TRASH_FIELD); const switchOn = flagOn ? await w.killSwitchAllows() : false;
  return { status: !flagOn ? 'DISABLED_BY_DEPLOYMENT' : !switchOn ? 'SWITCHED_OFF' : 'AVAILABLE', flagEnabled: flagOn, switchOn, effects: TRASH_EFFECTS, effectsHash: EFFECTS_HASH, scopes: SCOPES_REQUIRED, disclosure: WRITE_DISCLOSURE, caps: { perChange: 1, perDay: TRASH_MAX_ITEMS_PER_DAY },
    statement: 'This journey finds a custom field that nothing uses, shows what is and is NOT known, and can move it to the Jira trash after two administrators agree. It reads configuration only (no issue data, no person data). It is not a backup and not an undo.' };
};

const switchHandler = (enable: boolean): EnterpriseHandler => run([], async (_p, _ctx, w, call) => {
  if (!writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_TRASH_FIELD)) return bad(call, 'WRITE_DISABLED');
  return ok(call, { switchOn: await w.setSwitch(enable) });
});


/**
 * COMPENSATION LINK (WC-C2 -> WC-C3). A completed restore (re-exposure of a trashed field) can be reversed ONLY by proposing the same governed trash again: this checks the restore record and the live field, then the ordinary clean-up
 * proposal runs unchanged (stored finding, saved-filter scan, impact, two administrators, confirmation, read-back). It never executes anything and never relaxes a clean-up check. Refusal codes are fixed.
 * The restore plan's hash and the exact item travel in the recommendation (evidence `restore-plan:<16 hex>` and change.restorePlanHash), so the trash is traceable to the restore it compensates.
 */
const HASH64 = /^[0-9a-f]{64}$/;
const sameIds = (a: readonly string[] | null, b: readonly string[] | null): boolean => a !== null && b !== null && a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
export async function checkCompensation(call: EnterpriseCall, ctx: WriteContext, w: W, fieldId: string, c: unknown): Promise<{ refuse: ReturnType<typeof bad> } | { restoreChangeId: string; restorePlanHash: string }> {
  const no = (code: string, reason: string) => ({ refuse: bad(call, code, [reason], { explanation: 'A restore can be compensated only by a separately proposed, separately approved clean-up of the exact restored field; this request is refused and nothing was changed.' }) });
  const q = plain(c); if (!q || Object.keys(q).some((k) => k !== 'restoreChangeId' && k !== 'restorePlanHash')) return no('COMPENSATION_REQUEST_INVALID', 'SHAPE');
  const id = str(q.restoreChangeId); const hash = str(q.restorePlanHash); if (!CHANGE_ID.test(id) || !HASH64.test(hash)) return no('COMPENSATION_REQUEST_INVALID', 'ID_OR_HASH_SHAPE');
  const reader = w.restoreRecords; if (!reader) return no('COMPENSATION_RESTORE_NOT_WIRED', 'NO_RESTORE_RECORD_READER');
  let rec: RestoreRecord | null; try { rec = (await reader.get(scopeDigestOf(ctx.tenantId), id))?.record ?? null; } catch (e) { void e; return no('COMPENSATION_RESTORE_UNREADABLE', 'STORE_READ_FAILED'); }
  if (!rec || rec.schema !== RESTORE_SCHEMA || rec.plan?.scope !== scopeDigestOf(ctx.tenantId)) return no('COMPENSATION_RESTORE_NOT_FOUND', 'NOT_A_RESTORE_RECORD_OF_THIS_INSTALLATION');   // a record of another capability or installation reads as none
  if (rec.planHash !== hash || restorePlanHashOf(rec.plan) !== rec.planHash || (rec.rollback && rec.rollback.basedOnPlanHash !== rec.planHash)) return no('COMPENSATION_PLAN_HASH_MISMATCH', 'RESTORE_PLAN_HASH');
  if (rec.state !== 'COMPLETED') return no('COMPENSATION_RESTORE_NOT_COMPLETED', rec.state);
  const idx = rec.plan.items.findIndex((i) => i.fieldId === fieldId); const item = idx < 0 ? null : rec.plan.items[idx]; const done = idx < 0 ? null : rec.items[idx];
  if (!item || !done) return no('COMPENSATION_ITEM_NOT_IN_RESTORE', 'FIELD_NOT_IN_PLAN');
  if (item.preState !== 'TRASHED') return no('COMPENSATION_NOT_A_RESTORE', 'PRE_STATE_NOT_TRASHED');
  if (done.status !== 'RESTORED_VERIFIED' || !done.after) return no('COMPENSATION_ITEM_NOT_VERIFIED', done.status);
  const d = depsOf(w, call); const f = await d.port.readField(fieldId); if (f.status !== 'OK') return no('COMPENSATION_STATE_UNKNOWN', `FIELD_${f.status}`);
  if (f.value.state !== 'ACTIVE') return no('COMPENSATION_FIELD_NOT_ACTIVE', f.value.state);
  const a = await d.port.readAssociations(fieldId); if (a.status !== 'OK') return no('COMPENSATION_STATE_UNKNOWN', `ASSOCIATIONS_${a.status}`);
  const live = a.value; const after = done.after;
  if (!sameIds(live.contextIds, after.contextIds) || !sameIds(live.projectIds, after.projectIds) || !sameIds(live.screenIds, after.screenIds) || after.truncated) return no('COMPENSATION_FIELD_CHANGED_SINCE_RESTORE', 'ASSOCIATIONS_DIFFER_FROM_RESTORE_READ_BACK');
  if ((live.contextIds?.length ?? 0) + (live.projectIds?.length ?? 0) + (live.screenIds?.length ?? 0) > 0) return no('COMPENSATION_FIELD_NOW_IN_USE', 'FIELD_IS_EXPOSED_DETACH_FIRST');
  return { restoreChangeId: id, restorePlanHash: hash };
}

export const opsJourneyModule: EnterpriseResolverModule = {
  name: 'ops-journey',
  resolvers: {
    // Free-floor read: finding + coverage limits. Changes nothing.
    ft_opsJourneyCollect_v1: async (request, call) => {
      const p = payloadOf(request); if (Object.keys(p).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      try { const c = await stored(call); return 'out' in c ? c.out : ok(call, { finding: c.f.finding, snapshot: c.f.snapshot, source: 'STORED_INVENTORY_SNAPSHOT', executionAvailable: !!call.deps.opsJourney }); } catch (e) { void e; return bad(call, 'INVENTORY_READ_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
    },
    ft_opsJourneyPropose_v1: run(['fieldId', 'acknowledgeEffects', 'compensates'], async (p, ctx, w, call) => {
      const fieldId = str(p.fieldId); if (!FIELD_ID.test(fieldId)) return bad(call, 'REQUEST_INVALID', ['FIELD_ID_INVALID']);
      let comp: { restoreChangeId: string; restorePlanHash: string } | null = null;
      if (p.compensates !== undefined) { const cc = await checkCompensation(call, ctx, w, fieldId, p.compensates); if ('refuse' in cc) return cc.refuse; comp = cc; }
      const deps = depsOf(w, call); const sc = await stored(call); if ('out' in sc) return sc.out; const c = { finding: sc.f.finding, entries: sc.f.entries };
      const cand = c.finding.candidates.find((x) => x.fieldId === fieldId);
      if (!cand) { const ex = c.finding.excluded.find((x) => x.fieldId === fieldId); return bad(call, 'FIELD_NOT_A_CANDIDATE', [ex ? ex.reason : 'NOT_IN_INVENTORY'], { explanation: ex ? ex.explanation : 'This field is not in the inventory that was just read.' }); }
      // Dependency scan (saved filters visible to the acting administrator): complete or UNKNOWN. UNKNOWN refuses; a reference refuses. Private filters of other people are never visible (listed as NOT INSPECTED).
      const dep = await deps.port.dependencies.readFilterReferences(fieldId, cand.name);
      if (dep.status !== 'OK') return bad(call, 'FIELD_DEPENDENCY_UNKNOWN', [dep.status === 'ERROR' && dep.detail ? dep.detail : dep.status], { explanation: 'The saved-filter scan could not be completed, so the field is NOT assumed unreferenced.' });
      if (dep.value.referencingFilterIds.length > 0) return bad(call, 'FIELD_REFERENCED_BY_FILTER', [`${dep.value.referencingFilterIds.length} saved filter(s)`], { explanation: 'A saved filter refers to this field.' });
      const r = await proposeTrash(deps, ctx, { fieldIds: [fieldId], acknowledgeEffects: str(p.acknowledgeEffects) }); if (r.ok !== true) return refusal(call, r as Refusal);
      const view = r.view; const impact = impactOf(fieldId, view.items[0].before, dep.value.referencingFilterIds.length);
      const entry = c.entries.find((e) => e.fieldId === fieldId);
      const built = buildRecommendation({ kind: 'CLEAN_UP_CANDIDATE', intent: 'CLEAN_UP', subject: { section: 'custom_field', id: fieldId, name: cand.name }, basis: { source: 'DUPLICATE_UNUSED', evidenceHash: c.finding.inventoryHash, fromRef: null, toRef: null },
        rationale: cand.explanation, evidence: [cand.reason, `plan:${view.planHash.slice(0, 16)}`, `impact:${impact.verdict}`, ...(comp ? [`restore-plan:${comp.restorePlanHash.slice(0, 16)}`] : [])], limitations: c.finding.coverageLimitations, change: { operation: 'TRASH_FIELD', fieldId, fieldType: entry?.fieldType ?? 'unknown', ...(comp ? { compensatesRestoreChange: comp.restoreChangeId, restorePlanHash: comp.restorePlanHash } : {}) }, proposedBy: ctx.actor, nowUtc: nowUtc(call) });
      if (isFail(built)) return bad(call, 'RECOMMENDATION_REFUSED', [built.code], { view, note: 'The plan exists (nothing was changed); cancel it or re-propose.' });
      const e = await save(call, built.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e], { view });
      return ok(call, { view, impact, recommendation: recSummary(built.rec), finding: c.finding, created: r.created });
    }),
    ft_opsJourneyApprove_v1: run(['changeId', 'planHash', 'recId'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const l = await loadRec(call, str(p.recId)); if ('err' in l) return l.err;
      const g = await getTrash(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
      if (!refOk(l.rec, g.view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH');
      const ap = approve(l.rec, ctx.actor, nowUtc(call)); if (isFail(ap)) return bad(call, ap.code, [ap.detail.slice(0, 80)]);   // control-engine separation + expiry
      const a = await approveTrash(deps, ctx, { changeId: str(p.changeId), planHash: str(p.planHash) }); if (a.ok !== true) return refusal(call, a as Refusal);
      const e = await save(call, ap.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e], { view: a.view });
      return ok(call, { view: a.view, recommendation: recSummary(ap.rec) });
    }),
    ft_opsJourneyExecute_v1: run(['changeId', 'recId', 'mode', 'confirm'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const mode = p.mode === 'EXECUTE' ? 'EXECUTE' : p.mode === undefined || p.mode === 'DRY_RUN' ? 'DRY_RUN' : null; if (!mode) return bad(call, 'MODE_INVALID');
      const l = await loadRec(call, str(p.recId)); if ('err' in l) return l.err;
      if (mode === 'DRY_RUN') { const d = await executeTrash(deps, ctx, { changeId: str(p.changeId) }); return d.ok === true ? ok(call, { ...d, recommendation: recSummary(l.rec) }) : refusal(call, d as Refusal); }
      if (l.rec.lifecycle.state !== 'APPROVED') return bad(call, 'RECOMMENDATION_NOT_APPROVED', [l.rec.lifecycle.state]);
      const cf = plain(p.confirm); if (!cf) return bad(call, 'CONFIRMATION_MISSING');
      const ho = handoffOf(l.rec, nowUtc(call)); if (isFail(ho)) return bad(call, ho.code, [ho.detail.slice(0, 80)]);
      const r = await executeTrash(deps, ctx, { changeId: str(p.changeId), mode: 'EXECUTE', confirm: { planHash: str(cf.planHash), effectsHash: str(cf.effectsHash), actions: Array.isArray(cf.actions) ? (cf.actions as unknown[]).map(String) : [], itemCount: Number(cf.itemCount), fieldIds: Array.isArray(cf.fieldIds) ? (cf.fieldIds as unknown[]).map(String) : [] } });
      if (r.ok !== true) return refusal(call, r as Refusal);   // refused before any write: the recommendation stays APPROVED
      const view = (r as { view: PlanView }).view;
      if (!refOk(l.rec, view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH', [], { view });
      if (!['COMPLETED', 'PARTIAL', 'FAILED', 'STOPPED'].includes(view.state)) return ok(call, { ...r, recommendation: recSummary(l.rec), statement: `The run is ${view.state}; nothing was recorded as executed. Run it again to resume.` });
      const h = markHandedOff(l.rec, nowUtc(call)); if (isFail(h)) return bad(call, h.code, [], { view });
      const ex = recordExecution(h.rec, { proposalHash: l.rec.proposalHash, outcome: view.state === 'COMPLETED' ? 'APPLIED' : view.state === 'PARTIAL' ? 'PARTIAL' : 'FAILED', receiptRef: view.changeId, executedAtUtc: nowUtc(call) }, nowUtc(call)); if (isFail(ex)) return bad(call, ex.code, [], { view });
      const e1 = await save(call, h.rec); const e2 = e1 ? null : await save(call, ex.rec); if (e1 || e2) return bad(call, 'RECOMMENDATION_NOT_STORED', [String(e1 ?? e2)], { view });
      return ok(call, { ...r, recommendation: recSummary(ex.rec), statement: 'Executed, NOT yet verified. Run the independent verification to learn whether Jira now shows the field in the trash.' });
    }),
    // VERIFY + PROVE: an independent fresh read after execution. A successful write call is never proof.
    ft_opsJourneyVerify_v1: run(['recId', 'changeId'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const l = await loadRec(call, str(p.recId)); if ('err' in l) return l.err;
      const g = await getTrash(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
      if (!refOk(l.rec, g.view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH');
      const fieldId = fieldOf(l.rec); const rb = await deps.port.readField(fieldId);
      if (rb.status !== 'OK') return bad(call, 'READ_BACK_UNAVAILABLE', [rb.status], { note: 'Nothing was verified. Try again.' });
      const v = recordVerification(l.rec, { observedEvidenceHash: readBackHash(fieldId, rb.value.state, rb.value.name), observedAtUtc: nowUtc(call), independent: true, conditionHolds: rb.value.state === 'TRASHED' }, nowUtc(call)); if (isFail(v)) return bad(call, v.code, [v.detail.slice(0, 80)]);
      let rec = v.rec; const errs: (string | null)[] = [await save(call, rec)];
      if (rec.lifecycle.state === 'VERIFIED') { const pr = recordProof(rec, view0(g.view), nowUtc(call)); if (!isFail(pr)) { rec = pr.rec; errs.push(await save(call, rec)); } }
      if (errs.some((x) => x)) return bad(call, 'RECOMMENDATION_NOT_STORED', errs.filter((x): x is string => !!x));
      return ok(call, { recommendation: recSummary(rec), evidence: { fieldId, observedState: rb.value.state, readBackHash: readBackHash(fieldId, rb.value.state, rb.value.name), planHash: g.view.planHash, changeId: g.view.changeId, auditChainRef: g.view.changeId, rollback: g.view.rollback }, verified: rec.lifecycle.state === 'PROVEN',
        statement: rec.lifecycle.state === 'PROVEN' ? 'Verified: a separate read of Jira shows the field in the trash. The reversal (restore) is described, not automated.' : 'NOT verified: Jira does not show the field in the trash, or the execution was not fully applied. This is not counted as a clean-up.' });
    }),
    // MONITOR: recurrence. A later inventory read; a field active again regresses the record.
    ft_opsJourneyMonitor_v1: run(['recId'], async (p, ctx, w, call) => {
      void ctx; const deps = depsOf(w, call); const l = await loadRec(call, str(p.recId)); if ('err' in l) return l.err;
      const fieldId = fieldOf(l.rec); const sc = await stored(call); if ('out' in sc) return sc.out; const c = { finding: sc.f.finding };
      const rb = await deps.port.readField(fieldId); if (rb.status !== 'OK') return bad(call, 'READ_BACK_UNAVAILABLE', [rb.status]);
      const rep = monitorRecurrence(fieldId, { name: l.rec.proposal.subject.name ?? '', fieldType: String(l.rec.proposal.change?.fieldType ?? '') }, rb.value.state, c.finding);
      const m = recordMonitoring(l.rec, { conditionStillHolds: rep.conditionStillHolds, observedAtUtc: nowUtc(call) }, nowUtc(call)); if (isFail(m)) return bad(call, m.code, [m.detail.slice(0, 80)]);
      const e = await save(call, m.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e]);
      return ok(call, { recommendation: recSummary(m.rec), recurrence: rep, newFinding: { candidates: c.finding.candidates, coverageLimitations: c.finding.coverageLimitations }, snapshot: sc.f.snapshot });
    }),
    ft_opsJourneyCancel_v1: run(['changeId', 'recId'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const r = await cancelTrash(deps, ctx, { changeId: str(p.changeId) }); if (r.ok !== true) return refusal(call, r as Refusal);
      let recOut: unknown = null; if (p.recId !== undefined) { const l = await loadRec(call, str(p.recId)); if ('rec' in l && l.rec.lifecycle.state === 'PROPOSED') { const rj = reject(l.rec, ctx.actor, nowUtc(call), 'CANCELLED_BY_ADMIN'); if (!isFail(rj)) { await save(call, rj.rec); recOut = recSummary(rj.rec); } } }
      return ok(call, { view: r.view, recommendation: recOut });
    }),
    // No ids: status + the list of recommendations. With changeId and/or recId: the stored records.
    ft_opsJourneyGet_v1: async (request, call) => {
      const w = call.deps.opsJourney;
      const p = payloadOf(request); if (Object.keys(p).some((k) => k !== 'changeId' && k !== 'recId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      if (p.changeId === undefined && p.recId === undefined) {
        const ls = await listRecommendations(call.deps.kv); const mine = ls.recommendations.filter((r) => r.proposal.kind === 'CLEAN_UP_CANDIDATE' && r.proposal.subject.section === 'custom_field');
        return ok(call, { ...(w ? await statusOf(w, call) : { status: 'EXECUTION_NOT_AVAILABLE', executionAvailable: false, statement: 'This installation identifies unused custom fields from the stored inventory and lists recommendations. Moving a field to the trash is not available here.' }), executionAvailable: !!w, recommendations: mine.map(recSummary), summary: summarise(mine), invalidRecords: ls.invalid.length, truncated: ls.truncated });
      }
      if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
      return run(['changeId', 'recId'], async (q, ctx, w2, c) => {
        const out: Json = {}; if (q.recId !== undefined) { const l = await loadRec(c, str(q.recId)); if ('err' in l) return l.err; out.recommendation = recSummary(l.rec); }
        if (q.changeId !== undefined) { const g = await getTrash(depsOf(w2, c), ctx, { changeId: str(q.changeId) }); if (g.ok !== true) return refusal(c, g as Refusal); out.view = g.view; }
        return ok(c, out);
      })(request, call);
    },
    ft_opsJourneyEnable_v1: switchHandler(true),
    ft_opsJourneyDisable_v1: switchHandler(false),
  },
  separation: {
    // Central rule for APPROVE: the approver must differ from the recorded proposer; unreadable = UNKNOWN (refused). The workflow and the control engine enforce the same rule again.
    ft_opsJourneyApprove_v1: (a) => changeSeparation(a),
  },
  classification: {
    ft_opsJourneyCollect_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },   // identification is a read of the customer's own configuration: free floor
    ft_opsJourneyGet_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_opsJourneyPropose_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsJourneyApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_opsJourneyExecute_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsJourneyVerify_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsJourneyMonitor_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsJourneyEnable_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_opsJourneyDisable_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },   // the kill switch works in every licence state
    ft_opsJourneyCancel_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
const view0 = (v: PlanView): string => v.changeId;
/** Separation of duties for any key that approves one governed change (`changeId` in the payload): proposer unreadable = UNKNOWN (refused). */
export async function changeSeparation({ request, actor, deps }: { request: unknown; actor: { kind: string }; deps: EnterpriseCall['deps'] }): Promise<'SAME_ACTOR' | 'DIFFERENT_ACTOR' | 'UNKNOWN'> {
  const id = payloadOf(request).changeId; const w = deps.opsJourney; if (!w || typeof id !== 'string' || !CHANGE_ID.test(id)) return 'UNKNOWN';
  let proposer: Awaited<ReturnType<typeof w.proposerOf>>; try { proposer = await w.proposerOf(id); } catch (e) { void e; return 'UNKNOWN'; }
  if (!proposer || proposer.kind !== 'PSEUDONYM' || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
  return isSameActor(actor as never, proposer) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
}
/** Lapse class of every key (licence gating; pinned equal to KEY_LAPSE_CLASS by a test). */
export const OPS_JOURNEY_LAPSE_CLASS: Readonly<Record<string, 'NEW_PAID_WORK' | 'CONTINUE_AUTHORISED_WORK' | 'FREE_FLOOR' | 'EVIDENCE_ACCESS'>> = Object.freeze({
  ft_opsJourneyCollect_v1: 'FREE_FLOOR', ft_opsJourneyGet_v1: 'EVIDENCE_ACCESS', ft_opsJourneyPropose_v1: 'NEW_PAID_WORK', ft_opsJourneyApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsJourneyExecute_v1: 'NEW_PAID_WORK',
  ft_opsJourneyVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsJourneyMonitor_v1: 'NEW_PAID_WORK', ft_opsJourneyEnable_v1: 'NEW_PAID_WORK', ft_opsJourneyDisable_v1: 'FREE_FLOOR', ft_opsJourneyCancel_v1: 'FREE_FLOOR',
});
