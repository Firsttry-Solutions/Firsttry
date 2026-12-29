/**
 * policyUpgradeModule (R76c): the in-product path to move an installation from an older, explicitly selected evaluation policy version to the latest FirstTry policy.
 *
 *  ft_getPolicyUpgradeNotice_v1   ADMIN VIEW_EVIDENCE  {}   classification (DEFAULT / EXPLICIT / EXPLICIT_UNRESOLVED), the selected and the latest policy (version AND digest), and EXACTLY which checks (rules) the
 *                                 selected version lacks (id, title, severity, plain-language summary). Cheap: reads no evidence. A declined offer is not announced again until a NEWER offer.
 *  ft_getPolicyUpgradePreview_v1  ADMIN VIEW_EVIDENCE  {}   the notice plus the ADVISORY (shadow) evaluation of the missing rules against the newest STORED permission evidence: no collection, no write.
 *  ft_acceptPolicyUpgrade_v1      ADMIN_LICENSED CONFIGURE, PERSON_ATTRIBUTED_WRITE  {expectedSelection, offeredPolicyHash}   MATERIAL (actionAttribution POLICY_CHANGE): creates the customer's policy version
 *                                 N+1 (own parameters kept, missing rules added), selects it (compare-and-set on the selection sequence), records an attributed decision, then re-evaluates the stored evidence as a NEW
 *                                 evaluation. Refused when identity persistence is off.
 *  ft_declinePolicyUpgrade_v1     ADMIN_LICENSED CONFIGURE  {expectedSelection, offeredPolicyHash}   records the decline (attributed when a person may be persisted) so the notice returns only for a newer offer.
 * Nothing here rewrites a stored selection, policy version or evaluation; an explicit selection is never replaced without the confirmation above.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { attributionRefusal } from '../../../domain/enterprise/actionAttribution';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { buildActorLink } from '../../../domain/enterprise/actorLink';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { createActorLinkStore } from '../../../infra/enterprise/actorLinkStore';
import { persistenceStillAllowed } from '../../../infra/enterprise/identityConsentStore';
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { decideUpgrade, noticeView, previewView, readUpgradeState, type DecideResult } from '../../../infra/enterprise/policyUpgradeService';
import { ADVISORY_LABEL } from '../../../domain/enterprise/policyUpgrade';
import { MAX_SELECTIONS } from '../../../domain/enterprise/policySelection';
import { HEX64 } from '../../../domain/enterprise/canonical';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
export const REFUSAL_TEXT: Readonly<Record<string, string>> = Object.freeze({
  IDENTITY_PERSISTENCE_NOT_APPROVED: 'Upgrading the evaluation policy is a material change that must be attributed to an accountable person, and recording a person is not enabled for this installation. Nothing was changed.',
  NO_EXPLICIT_SELECTION: 'This installation follows the latest FirstTry policy; there is nothing to upgrade.',
  SELECTION_NOT_VERIFIED: 'The stored policy selection could not be verified, so no upgrade is offered. The latest policy is evaluated meanwhile.',
  NO_UPGRADE_AVAILABLE: 'Your selected policy already contains every rule of the latest FirstTry policy.',
  CONFLICT: 'The policy changed since this notice was read. Reload and review the notice again; nothing was changed.',
  REQUEST_INVALID: 'The request was not valid. Nothing was changed.',
  SELECTED_POLICY_UNAVAILABLE: 'The selected policy version could not be read. Nothing was changed.',
  ACTOR_LINK_WRITE_FAILED: 'The link to the accountable person could not be saved. Please try again.',
});
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: REFUSAL_TEXT[code] ?? code, reasons, generatedAtUtc: at(c) });
const auditOf = (c: EnterpriseCall, kind: string, subject: string, outcome: AuditEvent['outcome'], reason: string): AuditEvent => {
  const occurredAtUtc = at(c); const body = { kind, occurredAtUtc, subject, outcome, reason };
  return { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor: c.attribution?.persistable ? c.attribution.storedActor : NO_ACTOR, capability: 'CONFIGURE', outcome, subjectRef: subject, evidenceContentHash: null, reasonCode: reason };
};
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));

const notice: EnterpriseHandler = async (request, call) => {
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const st = await readUpgradeState(call.deps.kv);
  return ok(call, { ...noticeView(st), canConfirm: !!call.attribution && call.attribution.persistable, advisoryLabel: ADVISORY_LABEL });
};
const preview: EnterpriseHandler = async (request, call) => {
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const v = await previewView(call.deps.kv, at(call));
  const advisory = withFallbackDisclosure(v.advisory as Record<string, any>, call.deps.clock.nowMs());
  return ok(call, { ...v, advisory, ...(advisory.fallbackNotice ? { fallbackNotice: advisory.fallbackNotice } : {}), canConfirm: !!call.attribution && call.attribution.persistable });
};

function parse(request: unknown, call: EnterpriseCall): { expectedSelection: number; offeredPolicyHash: string } | ReturnType<typeof bad> {
  const p = payloadOf(request);
  if (Object.keys(p).some((k) => !['expectedSelection', 'offeredPolicyHash'].includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (!Number.isInteger(p.expectedSelection) || (p.expectedSelection as number) < 1 || (p.expectedSelection as number) >= MAX_SELECTIONS) return bad(call, 'REQUEST_INVALID', ['EXPECTED_SELECTION_INVALID']);
  if (typeof p.offeredPolicyHash !== 'string' || !HEX64.test(p.offeredPolicyHash)) return bad(call, 'REQUEST_INVALID', ['OFFERED_POLICY_HASH_INVALID']);
  return { expectedSelection: p.expectedSelection as number, offeredPolicyHash: p.offeredPolicyHash };
}
async function decide(decision: 'ACCEPT' | 'DECLINE', request: unknown, call: EnterpriseCall) {
  const parsed = parse(request, call); if ('ok' in parsed) return parsed;
  const persistable = !!call.attribution && call.attribution.persistable;
  if (decision === 'ACCEPT') { const gate = attributionRefusal('POLICY_CHANGE', persistable); if (gate) return bad(call, gate); }   // MATERIAL: an accountable person, or nothing happens
  if (persistable && !(await persistenceStillAllowed(call.deps))) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');   // R76 IDENT: consent withdrawn after authorisation
  const actor = persistable ? (call.attribution as NonNullable<EnterpriseCall['attribution']>).storedActor : NO_ACTOR;
  const links = createActorLinkStore(call.deps.kv); const sealer = call.deps.sealer();
  const r: DecideResult = await decideUpgrade({
    kv: call.deps.kv, nowIso: at(call), decision, expectedSelection: parsed.expectedSelection, offeredPolicyHash: parsed.offeredPolicyHash, actor,
    bindActor: async (rec) => {
      if (rec.actor.kind !== 'PSEUDONYM') return;
      const l = buildActorLink(rec.recordId, rec.actor, sealer.seal(`actlink-nonce:v1|${rec.recordId}`).slice(0, 32));
      if (!l) throw new Error('ACTOR_LINK_INVALID');
      if ((await links.put(l)) === 'EXISTS') { const cur = await links.get(rec.recordId); if (!cur || cur.actorRef !== l.actorRef) throw new Error('ACTOR_LINK_CONFLICT'); }
    },
  });
  if ('code' in r) { emit(auditOf(call, decision === 'ACCEPT' ? 'POLICY_UPGRADE_ACCEPT_REFUSED' : 'POLICY_UPGRADE_DECLINE_REFUSED', `selection#${parsed.expectedSelection}`, 'DENIED', r.code)); return bad(call, r.code, r.reasons); }
  const event = auditOf(call, decision === 'ACCEPT' ? 'POLICY_UPGRADE_ACCEPTED' : 'POLICY_UPGRADE_DECLINED', `${r.from.policyId}@${r.from.version}${r.policy ? `->${r.policy.version}` : ''}#${r.selectionSeq ?? 0}`, 'ALLOWED', r.status === 'REPLAY' ? 'REPLAY' : decision === 'ACCEPT' ? 'POLICY_UPGRADE_ACCEPTED' : 'POLICY_UPGRADE_DECLINED');
  if (r.status === 'APPLIED') emit(event);
  return ok(call, { ...r, auditEventIds: r.status === 'APPLIED' ? [event.eventId] : [], advisoryLabel: ADVISORY_LABEL });
}
const accept: EnterpriseHandler = (request, call) => decide('ACCEPT', request, call);
const decline: EnterpriseHandler = (request, call) => decide('DECLINE', request, call);

export const policyUpgradeModule: EnterpriseResolverModule = {
  name: 'policy-upgrade',
  resolvers: { ft_getPolicyUpgradeNotice_v1: notice, ft_getPolicyUpgradePreview_v1: preview, ft_acceptPolicyUpgrade_v1: accept, ft_declinePolicyUpgrade_v1: decline },
  classification: {
    ft_getPolicyUpgradeNotice_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_getPolicyUpgradePreview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_acceptPolicyUpgrade_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
    ft_declinePolicyUpgrade_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
  },
};
