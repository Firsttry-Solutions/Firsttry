/**
 * opsInboxModule (R77 OPS-JOURNEY 2): the OPERATIONAL RECOMMENDATION INBOX. One list of the typed recommendations the control engine holds (drift recommendations raised by the scheduled step, clean-up recommendations raised by the journey)
 * and the decisions an administrator can take on them: approve, reject, cancel. Decisions are made BY THE CONTROL ENGINE (separation of duties, expiry, hash-bound approval); this module only carries them.
 *   - ft_opsInboxList_v1   (free floor, read-only): works in the shipped build, needs storage only.
 *   - ft_opsInboxApprove_v1 (licensed): approves a recommendation that carries NO governed plan (drift and review items). It records the decision; it changes nothing in Jira. A clean-up recommendation is approved with its plan
 *                            (ft_opsJourneyApprove_v1 / ft_opsBulkApprove_v1), never on its own.
 *   - ft_opsInboxReject_v1  (free floor): rejects a PROPOSED recommendation with a reason code. Never blocked by a licence lapse.
 *   - ft_opsInboxCancel_v1  (free floor): withdraws a clean-up recommendation AND its governed plan (needs the execution adapter, else ENTERPRISE_ADAPTER_NOT_WIRED); a plan that is not cancellable is refused and nothing else is touched.
 * Identification and approval are never remediation: the list shows the control-engine summary, where only an independently verified change counts.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { cancelTrash, getTrash, type Refusal } from '../../../domain/enterprise/writes/trashField';
import { approve, countsAsRemediation, isFail, reject, summarise, type Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { isSameActor } from '../../../domain/enterprise/actorRef';
import { listRecommendations, loadRecommendation } from '../../../infra/enterprise/opintelStore';
import { CHANGE_ID, REC_ID, bad, contextOf, depsOf, nowUtc, ok, payloadOf, recSummary, refusal, save, str, loadRec, type Json } from './opsJourney';

export const REJECT_REASONS: readonly string[] = Object.freeze(['REJECTED_BY_ADMIN', 'NOT_RELEVANT', 'ALREADY_HANDLED', 'WILL_NOT_ACT']);
const KIND_OK = (r: Recommendation): boolean => r.proposal.kind.startsWith('DRIFT_') || r.proposal.kind === 'POLICY_VIOLATION' || (r.proposal.kind === 'CLEAN_UP_CANDIDATE' && r.proposal.subject.section === 'custom_field');
const planTag = (r: Recommendation): string | null => r.proposal.evidence.find((e) => e.startsWith('plan:')) ?? null;
const ORDER: Readonly<Record<string, number>> = { PROPOSED: 0, APPROVED: 1, EXECUTED_UNVERIFIED: 2, EXECUTION_FAILED: 2, VERIFICATION_FAILED: 2, HANDED_OFF: 2, REGRESSED: 3, VERIFIED: 4, PROVEN: 4, MONITORING: 4, REJECTED: 5, EXPIRED: 5 };
const actionsOf = (r: Recommendation): string[] => { const s = r.lifecycle.state; const plan = planTag(r) !== null; const a: string[] = []; if (s === 'PROPOSED') { a.push('REJECT'); if (!plan) a.push('APPROVE'); } if (plan && (s === 'PROPOSED' || s === 'APPROVED')) a.push('CANCEL'); return a; };
/** Where a CLEAN_UP item is proposed from: a policy violation goes through its own key (which records the promotion link and re-checks exceptions), every other clean-up through the journey key. */
const proposeVia = (r: Recommendation): string | null => r.proposal.intent !== 'CLEAN_UP' ? null : r.proposal.kind === 'POLICY_VIOLATION' ? 'ft_policyEnforcePropose_v1' : 'ft_opsJourneyPropose_v1';
const item = (r: Recommendation) => ({ ...recSummary(r), proposeVia: proposeVia(r), source: r.proposal.basis.source, intent: r.proposal.intent, rationale: r.proposal.rationale, evidenceHash: r.proposal.basis.evidenceHash, evidenceRefs: r.proposal.evidence.length, hasPlan: planTag(r) !== null, actions: actionsOf(r), countsAsRemediation: countsAsRemediation(r) });

/** Guard for the keys that need an attributable administrator but NOT the execution adapter. */
const lite = (allowed: readonly string[], fn: (p: Json, ctx: NonNullable<ReturnType<typeof contextOf>>, call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  try { return await fn(p, ctx, call); } catch (e) { void e; return bad(call, 'INBOX_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
};

const list: EnterpriseHandler = async (request, call) => {
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  try {
    const ls = await listRecommendations(call.deps.kv); const mine = ls.recommendations.filter(KIND_OK);
    const items = [...mine].sort((a, b) => (ORDER[a.lifecycle.state] ?? 9) - (ORDER[b.lifecycle.state] ?? 9) || (a.recId < b.recId ? -1 : 1)).map(item);
    return ok(call, { items, summary: summarise(mine), invalidRecords: ls.invalid.length, truncated: ls.truncated, executionAvailable: !!call.deps.opsJourney,
      statement: 'Identification, approval and an unverified execution are never counted as a clean-up; only a change that an independent read-back verified is.' });
  } catch (e) { void e; return bad(call, 'INBOX_READ_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
};
const decide = (kind: 'APPROVE' | 'REJECT'): EnterpriseHandler => lite(kind === 'APPROVE' ? ['recId'] : ['recId', 'reasonCode'], async (p, ctx, call) => {
  const l = await loadRec(call, str(p.recId)); if ('err' in l) return l.err; if (!KIND_OK(l.rec)) return bad(call, 'RECOMMENDATION_NOT_IN_INBOX');
  if (planTag(l.rec) !== null) return bad(call, 'RECOMMENDATION_HAS_PLAN', [kind === 'APPROVE' ? 'APPROVE_WITH_THE_PLAN' : 'CANCEL_THE_PLAN'], { explanation: kind === 'APPROVE' ? 'A clean-up is approved together with its plan by a different administrator (single field or bulk chunk).' : 'This recommendation has a governed plan; cancel the plan instead so that nothing is left pending.' });
  let next;
  if (kind === 'APPROVE') next = approve(l.rec, ctx.actor, nowUtc(call));
  else { const code = p.reasonCode === undefined ? 'REJECTED_BY_ADMIN' : str(p.reasonCode); if (!REJECT_REASONS.includes(code)) return bad(call, 'REQUEST_INVALID', ['REASON_CODE_INVALID']); next = reject(l.rec, ctx.actor, nowUtc(call), code); }
  if (isFail(next)) return bad(call, next.code, [next.detail.slice(0, 80)]);
  const e = await save(call, next.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e]);
  return ok(call, { recommendation: item(next.rec), statement: kind === 'APPROVE' ? 'Approval recorded. This changes nothing in Jira; no governed change was started.' : 'Rejected. Nothing was changed.' });
});
const cancel: EnterpriseHandler = async (request, call) => {
  const w = call.deps.opsJourney; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  return lite(['recId', 'changeId'], async (p, ctx, c) => {
    const changeId = str(p.changeId); if (!CHANGE_ID.test(changeId) || !REC_ID.test(str(p.recId))) return bad(c, 'REQUEST_INVALID', ['ID_INVALID']);
    const l = await loadRec(c, str(p.recId)); if ('err' in l) return l.err; const tag = planTag(l.rec); if (tag === null) return bad(c, 'RECOMMENDATION_HAS_NO_PLAN', ['USE_REJECT']);
    const deps = depsOf(w, c); const g = await getTrash(deps, ctx, { changeId }); if (g.ok !== true) return refusal(c, g as Refusal);
    if (`plan:${g.view.planHash.slice(0, 16)}` !== tag || !g.view.items.some((i) => i.fieldId === String(l.rec.proposal.change?.fieldId ?? ''))) return bad(c, 'RECOMMENDATION_PLAN_MISMATCH');
    const r = await cancelTrash(deps, ctx, { changeId }); if (r.ok !== true) return refusal(c, r as Refusal);
    const out: Json[] = []; const errs: string[] = [];
    for (const rec of (await listRecommendations(c.deps.kv)).recommendations) {   // every recommendation of THIS plan that is still PROPOSED is withdrawn; approved ones expire (the engine has no APPROVED -> REJECTED step)
      if (planTag(rec) !== tag || !g.view.items.some((i) => i.fieldId === String(rec.proposal.change?.fieldId ?? ''))) continue;
      if (rec.lifecycle.state !== 'PROPOSED') { out.push({ ...item(rec), note: 'The plan is cancelled; this recommendation was already past PROPOSED and will expire unused.' }); continue; }
      const rj = reject(rec, ctx.actor, nowUtc(c), 'CANCELLED_BY_ADMIN'); if (isFail(rj)) { errs.push(rj.code); continue; } const e = await save(c, rj.rec); if (e) errs.push(e); else out.push(item(rj.rec));
    }
    return ok(c, { view: r.view, recommendations: out, errors: errs, statement: 'The plan is cancelled. A field already in the trash stays there; the reversal is listed in the plan view.' });
  })(request, call);
};

export const opsInboxModule: EnterpriseResolverModule = {
  name: 'ops-inbox',
  resolvers: { ft_opsInboxList_v1: list, ft_opsInboxApprove_v1: decide('APPROVE'), ft_opsInboxReject_v1: decide('REJECT'), ft_opsInboxCancel_v1: cancel },
  separation: {
    // Central rule for APPROVE: the approver must differ from the recorded proposer of the recommendation (a system job proposer is nobody, so any administrator may approve); unreadable = UNKNOWN (refused). The control engine enforces it again.
    ft_opsInboxApprove_v1: async ({ request, actor, deps }) => {
      const id = payloadOf(request).recId; if (typeof id !== 'string' || !REC_ID.test(id) || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      let l: Awaited<ReturnType<typeof loadRecommendation>>; try { l = await loadRecommendation(deps.kv, id); } catch (e) { void e; return 'UNKNOWN'; }
      if (l.status !== 'FOUND') return 'UNKNOWN'; const by = l.rec.lifecycle.proposedBy;
      return by.kind === 'PSEUDONYM' && isSameActor(actor, by) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
    },
  },
  classification: {
    ft_opsInboxList_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_opsInboxApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_opsInboxReject_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },   // a decision NOT to act never needs a licence
    ft_opsInboxCancel_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
export const OPS_INBOX_LAPSE_CLASS: Readonly<Record<string, 'CONTINUE_AUTHORISED_WORK' | 'FREE_FLOOR' | 'EVIDENCE_ACCESS'>> = Object.freeze({
  ft_opsInboxList_v1: 'EVIDENCE_ACCESS', ft_opsInboxApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsInboxReject_v1: 'FREE_FLOOR', ft_opsInboxCancel_v1: 'FREE_FLOOR',
});
