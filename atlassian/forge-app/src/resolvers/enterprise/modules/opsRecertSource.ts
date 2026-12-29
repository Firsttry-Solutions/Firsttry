/**
 * opsRecertSourceModule (R77 OPINTEL, recertification DATA SOURCE). Feeds the recertification state machine (domain/enterprise/opintel/recertification.ts) from stored records.
 *   - ft_recertObserve_v1 (free floor, read-only): derives ONE observation from the newest committed deep run (stored evidence, no Jira call) and stores it. COMPLETE or UNKNOWN, never guessed.
 *   - ft_recertDecide_v1  (licensed, person-attributed): appends one decision (CONFIRM_ACCESS / REVOKE_REQUESTED / ACCEPT_RISK / DEFER) to the decision ledger for an entitlement the latest observation saw.
 *   - ft_recertApproveRisk_v1 (licensed, person-attributed, APPROVE with a separation hook): a DIFFERENT administrator approves the latest ACCEPT_RISK decision of an entitlement, so it can leave DUE.
 *   - ft_recertStatus_v1  (read-only): evaluates the state machine over the ledger and the observations. A revocation is VERIFIED only by a LATER COMPLETE observation showing the entitlement absent.
 * A decision is a record, not a change: nothing here touches Jira, and a revocation request never counts as a revocation. ACCEPT_RISK is recorded UNAPPROVED and stays DUE until a different administrator approves it (ft_recertApproveRisk_v1).
 */
import type { EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { RECERT_OUTCOMES, RECERT_STATEMENT, evaluateRecertification } from '../../../domain/enterprise/opintel/recertification';
import { RECERT_REASON_CODES, MAX_KEY_LENGTH, approvalIdOf, recertInputs } from '../../../domain/enterprise/opintel/recertSource';
import { approveRisk, collectObservation, decisionOf, loadApprovals, loadDecisions, loadObservations, recordDecision } from '../../../infra/enterprise/opintelRecert';
import { isSameActor } from '../../../domain/enterprise/actorRef';
import { bad, contextOf, nowUtc, ok, payloadOf, str } from './opsJourney';

const guard = (allowed: readonly string[], needsActor: boolean, fn: (p: Record<string, unknown>, call: Parameters<EnterpriseHandler>[1]) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (needsActor && !contextOf(call)) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  try { return await fn(p, call); } catch (e) { void e; return bad(call, 'RECERT_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
};

const observationSummary = (o: Awaited<ReturnType<typeof loadObservations>>['observations'][number] | undefined) => (o ? { runId: o.runId, observedAtUtc: o.observedAtUtc, complete: o.complete, reasons: o.reasons, entitlements: o.keys.length, projectsEvaluated: o.projectsEvaluated, projectsNotEvaluated: o.projectsNotEvaluated } : null);
/** The newest decision of each entitlement (bounded), with whether the viewing administrator could approve it (ACCEPT_RISK, not yet approved, not their own decision). */
function latestDecisions(ds: Awaited<ReturnType<typeof loadDecisions>>['decisions'], approvals: ReadonlyMap<string, unknown>, ctx: ReturnType<typeof contextOf>) {
  const by = new Map<string, (typeof ds)[number]>(); for (const d of ds) { const c = by.get(d.key); if (!c || d.seq > c.seq) by.set(d.key, d); }
  return [...by.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, 200).map((d) => { const approved = approvals.has(approvalIdOf(d.key, d.seq)); return { key: d.key, seq: d.seq, outcome: d.outcome, reasonCode: d.reasonCode, decidedAtUtc: d.decidedAtUtc, approved, canApprove: d.outcome === 'ACCEPT_RISK' && !approved && !!ctx && !isSameActor(ctx.actor, d.decidedBy) }; });
}
const observe = guard([], false, async (_p, call) => {
  const r = await collectObservation(call.deps.kv, nowUtc(call));
  if (r.status === 'NO_DEEP_RUN') return ok(call, withFallbackDisclosure({ status: 'UNKNOWN', reason: r.reason, newerRunsSkipped: r.newerRunsSkipped ?? [], statement: 'No committed deep run is stored, so nothing can be observed. This is UNKNOWN, not "no entitlements".' }, call.deps.clock.nowMs()));
  if (r.status === 'RUN_UNREADABLE') return ok(call, { status: 'UNKNOWN', reason: 'RUN_UNREADABLE', statement: 'The collection could not be read. This is UNKNOWN, not "no entitlements".' });
  if (r.status === 'REFUSED') return bad(call, 'OBSERVATION_NOT_STORED', [r.code]);
  const o = r.observation;
  return ok(call, withFallbackDisclosure({ status: r.status, complete: o.complete, reasons: o.reasons, runId: o.runId, collectedAtUtc: r.collectedAtUtc, newerRunsSkipped: r.newerRunsSkipped, observedAtUtc: o.observedAtUtc, entitlements: o.keys.length, projectsEvaluated: o.projectsEvaluated, projectsNotEvaluated: o.projectsNotEvaluated,
    statement: o.complete ? 'Complete observation: every project of the run was evaluated, so an entitlement not listed is observed absent.' : 'INCOMPLETE observation: entitlements listed are present; any entitlement not listed is UNKNOWN, never absent.' }, call.deps.clock.nowMs()));
});
const decide = guard(['key', 'outcome', 'reasonCode'], true, async (p, call) => {
  const ctx = contextOf(call)!; const key = str(p.key); const outcome = str(p.outcome); const reasonCode = p.reasonCode === undefined ? 'ACCESS_STILL_NEEDED' : str(p.reasonCode);
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return bad(call, 'REQUEST_INVALID', ['KEY_INVALID']);
  if (!(RECERT_OUTCOMES as readonly string[]).includes(outcome)) return bad(call, 'REQUEST_INVALID', ['OUTCOME_INVALID']);
  if (!RECERT_REASON_CODES.includes(reasonCode)) return bad(call, 'REQUEST_INVALID', ['REASON_CODE_INVALID']);
  const r = await recordDecision(call.deps.kv, { key, outcome, reasonCode, decidedAtUtc: nowUtc(call), decidedBy: ctx.actor });
  if (r.status === 'REFUSED') return bad(call, r.code === 'NO_OBSERVATION' || r.code === 'ENTITLEMENT_NOT_OBSERVED' ? r.code : 'DECISION_REFUSED', [r.code]);
  if (r.status === 'CONFLICT') return bad(call, 'DECISION_CONFLICT', ['RETRY']);
  return ok(call, { decision: { key: r.record.key, seq: r.record.seq, outcome: r.record.outcome, reasonCode: r.record.reasonCode, decidedAtUtc: r.record.decidedAtUtc, approved: false },
    statement: outcome === 'REVOKE_REQUESTED' ? 'Revocation REQUESTED and recorded. Nothing was changed in Jira; it counts as done only when a later complete observation shows the entitlement absent.' : 'Decision recorded. Nothing was changed in Jira.' });
});
const approveRiskHandler = guard(['key', 'seq'], true, async (p, call) => {
  const ctx = contextOf(call)!; const key = str(p.key); const seq = p.seq;
  if (key.length === 0 || key.length > MAX_KEY_LENGTH || typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return bad(call, 'REQUEST_INVALID', ['KEY_OR_SEQ_INVALID']);
  const r = await approveRisk(call.deps.kv, { key, seq, approvedBy: ctx.actor, approvedAtUtc: nowUtc(call) });
  if (r.status === 'REFUSED') return bad(call, r.code, [r.code]);
  return ok(call, { approval: { key, decisionSeq: seq, approvedAtUtc: r.approval.approvedAtUtc }, statement: 'Risk acceptance approved by a second person. It certifies the entitlement for the validity period; nothing was changed in Jira.' });
});
const status = guard([], false, async (_p, call) => {
  const d = await loadDecisions(call.deps.kv), o = await loadObservations(call.deps.kv); const ap = await loadApprovals(call.deps.kv, d.decisions); const inp = recertInputs(d.decisions, o.observations, ap.approvals);
  if (o.observations.length === 0) return ok(call, { status: 'UNKNOWN', reason: 'NO_OBSERVATION', invalidRecords: d.invalid + o.invalid, statement: 'No observation is stored yet: run the observation first. State is UNKNOWN, not "nothing to recertify".' });
  const rep = evaluateRecertification({ entitlements: inp.entitlements, events: inp.events, observations: inp.observations, nowUtc: nowUtc(call) });
  return ok(call, { status: rep.status, complete: inp.entitlementsComplete && d.invalid === 0 && o.invalid === 0 && !d.truncated && !o.truncated, entitlementsComplete: inp.entitlementsComplete, latestObservationAtUtc: inp.latestObservationAtUtc,
    byState: rep.byState, revokeVerified: rep.revokeVerified, nextCycleCandidates: rep.nextCycleCandidates.slice(0, 200), nextCycleDueUtc: rep.nextCycleDueUtc, rows: rep.rows.slice(0, 500), rowsTruncated: rep.rows.length > 500,
    invalidRecords: d.invalid + o.invalid + ap.invalid, truncated: d.truncated || o.truncated, decisions: latestDecisions(d.decisions, ap.approvals, contextOf(call)), observation: observationSummary(o.observations[o.observations.length - 1]), statement: RECERT_STATEMENT });
});

export const opsRecertSourceModule: EnterpriseResolverModule = {
  name: 'ops-recert',
  resolvers: { ft_recertObserve_v1: observe, ft_recertDecide_v1: decide, ft_recertApproveRisk_v1: approveRiskHandler, ft_recertStatus_v1: status },
  separation: {
    // Central rule for APPROVE: the approver must differ from the decider of the latest decision of that entitlement; unreadable = UNKNOWN (refused). The approval record re-checks it.
    ft_recertApproveRisk_v1: async ({ request, actor, deps }) => {
      const p = payloadOf(request); if (typeof p.key !== 'string' || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      let d: Awaited<ReturnType<typeof decisionOf>>; try { d = await decisionOf(deps.kv, p.key); } catch (e) { void e; return 'UNKNOWN'; }
      if (d === null) return 'UNKNOWN'; return d.decidedBy.kind === 'PSEUDONYM' && isSameActor(actor, d.decidedBy) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
    },
  },
  classification: {
    ft_recertObserve_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },   // a read of stored evidence: free floor
    ft_recertDecide_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_recertApproveRisk_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_recertStatus_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
export const OPS_RECERT_SOURCE_LAPSE_CLASS: Readonly<Record<string, 'CONTINUE_AUTHORISED_WORK' | 'FREE_FLOOR' | 'EVIDENCE_ACCESS' | 'NEW_PAID_WORK'>> = Object.freeze({
  ft_recertObserve_v1: 'FREE_FLOOR', ft_recertStatus_v1: 'EVIDENCE_ACCESS', ft_recertDecide_v1: 'NEW_PAID_WORK', ft_recertApproveRisk_v1: 'CONTINUE_AUTHORISED_WORK',
});
void 0;
