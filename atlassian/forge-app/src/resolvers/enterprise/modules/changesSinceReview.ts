/**
 * changesSinceReviewModule (R77 CR-14, A9, A10). Administrator-only. Reads and writes STORED FirstTry evidence only: no Jira call, no collection, no new scope, no outbound notification, no person identifier stored.
 *
 *  ft_getChangesSinceReview_v1   ADMIN VIEW_EVIDENCE            {offset?, limit?, includeAcknowledged?}                 permission-relevant configuration changes between the designated baseline (or the two newest collections) and the newest collection, paged; coverage, UNKNOWN and the attribution slot stated.
 *  ft_designateBaseline_v1       ADMIN_LICENSED CONFIGURE       {runId, expectedSeq}                                    designates a committed run (listed in `candidates`) as the reviewed baseline; immutable version, idempotent, audited.
 *  ft_acknowledgeChanges_v1      ADMIN_LICENSED CONFIGURE       {baselineSeq, driftHash, reasonCode, note?, expectedSeq} acknowledges the change set that was shown (bound by its hash); a later different change set reappears; audited.
 */
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { acknowledgeChanges, changesSinceReview, designateBaseline } from '../../../infra/enterprise/changesService';
import { validateAckRequest, validateDesignateRequest, validatePageRequest } from '../../../domain/enterprise/changes/changesSinceReview';
import { changesDisplay } from '../../../domain/enterprise/changes/display';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));
/** Subject is a hash/sequence reference only: never a run content, note or person. */
const auditOf = (c: EnterpriseCall, kind: string, subject: string, reason: string): AuditEvent => {
  const occurredAtUtc = at(c); const body = { kind, occurredAtUtc, subject, reason };
  return { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor: NO_ACTOR, capability: 'COLLECT', outcome: 'ALLOWED', subjectRef: subject, evidenceContentHash: null, reasonCode: reason };
};

export function createChangesSinceReviewModule(): EnterpriseResolverModule {
  const get: EnterpriseHandler = async (request, call) => {
    const v = validatePageRequest(payloadOf(request)); if (v.ok === false) return bad(call, 'REQUEST_INVALID', v.reasons);
    const r = await changesSinceReview(call.deps.kv, at(call), v.value);
    if (r.code) return bad(call, r.code);
    return ok(call, withFallbackDisclosure({ ...r.view, ...(r.evidence ? { evidence: r.evidence } : {}), display: changesDisplay(r.view) }, call.deps.clock.nowMs()));
  };
  const designate: EnterpriseHandler = async (request, call) => {
    const v = validateDesignateRequest(payloadOf(request)); if (v.ok === false) return bad(call, 'REQUEST_INVALID', v.reasons);
    const r = await designateBaseline(call.deps.kv, at(call), v.value);
    if (r.status === 'REFUSED') return bad(call, r.code, r.reasons ?? []);
    const view = { seq: r.entry.seq, runId: r.entry.runId, collectedAtUtc: r.entry.collectedAtUtc, designatedAtUtc: r.entry.designatedAtUtc };
    if (r.status === 'REPLAY') return ok(call, { status: 'REPLAY', baseline: view });
    const event = auditOf(call, 'REVIEW_BASELINE_DESIGNATED', `baseline#${r.entry.seq}`, 'DESIGNATED'); emit(event);
    return ok(call, { status: 'APPLIED', baseline: view, auditEventIds: [event.eventId] });
  };
  const acknowledge: EnterpriseHandler = async (request, call) => {
    const v = validateAckRequest(payloadOf(request)); if (v.ok === false) return bad(call, 'REQUEST_INVALID', v.reasons);
    const r = await acknowledgeChanges(call.deps.kv, at(call), v.value);
    if (r.status === 'REFUSED') return bad(call, r.code, r.reasons ?? []);
    const e = r.entry; const out = { seq: e.seq, baselineSeq: e.baselineSeq, driftHash: e.driftHash, reasonCode: e.reasonCode, itemCount: e.itemCount, acknowledgedAtUtc: e.acknowledgedAtUtc };
    if (r.status === 'REPLAY') return ok(call, { status: 'REPLAY', acknowledgement: out });
    const event = auditOf(call, 'DRIFT_ACKNOWLEDGED', `ack#${e.seq}`, e.reasonCode); emit(event);
    return ok(call, { status: 'APPLIED', acknowledgement: out, auditEventIds: [event.eventId] });
  };
  return {
    name: 'changes-since-review',
    resolvers: { ft_getChangesSinceReview_v1: get, ft_designateBaseline_v1: designate, ft_acknowledgeChanges_v1: acknowledge },
    classification: { ft_getChangesSinceReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_designateBaseline_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' }, ft_acknowledgeChanges_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' } },
  };
}
export const changesSinceReviewModule: EnterpriseResolverModule = createChangesSinceReviewModule();
