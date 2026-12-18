/**
 * verificationPolicyModule (R76b): the installation's CUSTOMER VERIFICATION POLICY. Registered through registerEnterpriseModules (modules.ts).
 *
 *  ft_getVerificationPolicy_v1  ADMIN VIEW_EVIDENCE (FREE floor: reading the policy in force is never paywalled; it is also the stored-read after a lapse)   {}
 *                               the policy in force (CUSTOMER version / DEFAULT / FALLBACK_STRICTEST with the reason), the product default, the floors, and the CONTROL CLASSIFICATION table
 *                               (which control classes are MANDATORY_INDEPENDENT and can never be weakened). No identity is returned; the change attribution is only RECORDED / ERASED_OR_MISSING.
 *  ft_setVerificationPolicy_v1  ADMIN_LICENSED CONFIGURE (PAID; CHOICE: policy editing is a configuration feature like retention/evaluation-policy authoring, so it follows CONFIGURE. The FLOORS and the
 *                               mandatory classes apply with or without a licence: a lapsed installation keeps the strict defaults, it only cannot edit)   {expectedVersion, params}
 *                               POLICY_CHANGE is a MATERIAL action: refused unless an accountable person may be stored (IDENTITY_PERSISTENCE_NOT_APPROVED), administrator only, a NEW immutable version N+1
 *                               (compare-and-set on expectedVersion: a stale or concurrent change is POLICY_CHANGED, a repeat is REPLAY), audit event, the response names the re-evaluation trigger POLICY_CHANGED.
 *                               Weakening a floor or a mandatory class is REFUSED with its own reason code.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { attributionRefusal } from '../../../domain/enterprise/actionAttribution';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { CONTROL_CLASSES, CONTROL_CLASSIFICATION, PRODUCT_DEFAULT_POLICY, STRICTEST_POLICY, policySummary } from '../../../domain/enterprise/verificationPolicy';
import { changeAttributionOf, changeAttributionSealingOf, proposeVerificationPolicy, resolveVerificationPolicy } from '../../../infra/enterprise/customerVerificationPolicy';
import { persistenceStillAllowed } from '../../../infra/enterprise/identityConsentStore';

import { SEALING_STATEMENT } from '../../../domain/enterprise/attributionMigration';
type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const at = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
export const POLICY_STATEMENT = 'This is a FirstTry verification policy: it says who must verify a correction. It is not a certification, not a compliance rating and not a statement that any obligation is met.';
const emit = (e: AuditEvent): void => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));

const get: EnterpriseHandler = async (request, call) => {
  if (Object.keys(plain(plain(request)?.payload) ?? {}).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const e = await resolveVerificationPolicy(call.deps.kv); const attribution = await changeAttributionOf(call.deps.kv, e); const attributionSealing = await changeAttributionSealingOf(call.deps.kv, e);
  return ok(call, {
    statement: POLICY_STATEMENT, summary: policySummary(e.source, e.version),
    effective: { source: e.source, policyId: e.policyId, version: e.version, contentHash: e.contentHash, activatedAtUtc: e.activatedAtUtc, fallbackReason: e.fallbackReason, changeAttribution: attribution, changeAttributionSealing: attributionSealing, changeAttributionSealingNote: SEALING_STATEMENT, params: e.params },
    productDefault: PRODUCT_DEFAULT_POLICY, strictestFallback: STRICTEST_POLICY,
    floors: { criticalAlwaysHumanAndIndependent: true, mandatoryClassesAlwaysHumanAndIndependent: true },
    classification: CONTROL_CLASSES.map((c) => ({ controlClass: c, requirement: CONTROL_CLASSIFICATION[c] })),
  });
};

const set: EnterpriseHandler = async (request, call) => {
  const p = plain(plain(request)?.payload);
  if (!p || Object.keys(p).some((k) => !['expectedVersion', 'params'].includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
  if (!Number.isInteger(p.expectedVersion) || (p.expectedVersion as number) < 0 || (p.expectedVersion as number) > 1_000_000) return bad(call, 'REQUEST_INVALID', ['EXPECTED_VERSION_INVALID']);
  const refusal = attributionRefusal('POLICY_CHANGE', !!call.attribution && call.attribution.persistable);   // material: needs an accountable person
  if (refusal) return bad(call, refusal);
  if (!(await persistenceStillAllowed(call.deps))) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');   // R76 IDENT: consent withdrawn after authorisation
  if (call.authz && call.authz.adminCheck !== 'VERIFIED_ADMIN') return bad(call, 'ADMINISTRATOR_REQUIRED');   // a delegate never changes the policy
  const actor = (call.attribution as NonNullable<EnterpriseCall['attribution']>).storedActor;
  const nonce = sha256Hex(call.deps.sealer().seal(`vpolicy-link-nonce:v1|${p.expectedVersion as number}|${canonicalJson(p.params as never)}`)).slice(0, 32);
  const r = await proposeVerificationPolicy(call.deps.kv, { params: p.params, expectedVersion: p.expectedVersion as number, actor, nowIso: at(call), linkNonce: nonce });
  const subject = r.status === 'REFUSED' ? 'verification-policy' : `verification-policy@${r.version}`;
  const body = { kind: 'VERIFICATION_POLICY_CHANGED', occurredAtUtc: at(call), subject, outcome: r.status === 'REFUSED' ? 'FAILED' : 'ALLOWED', reason: r.status === 'REFUSED' ? r.code : r.status };
  const event: AuditEvent = { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc: body.occurredAtUtc, kind: body.kind, actor, capability: 'CONFIGURE', outcome: body.outcome as AuditEvent['outcome'], subjectRef: subject, evidenceContentHash: r.status === 'REFUSED' ? null : r.contentHash, reasonCode: body.reason };
  emit(event);
  if (r.status === 'REFUSED') return bad(call, r.code === 'POLICY_CHANGED' ? 'CONFLICT' : 'REQUEST_REFUSED', [r.code, ...r.reasons]);
  return ok(call, { status: r.status, version: r.version, contentHash: r.contentHash, previousVersion: r.previousVersion, reevaluationTriggers: r.status === 'APPLIED' ? ['POLICY_CHANGED'] : [], auditEventIds: [event.eventId] });
};

export const verificationPolicyModule: EnterpriseResolverModule = {
  name: 'verification-policy',
  resolvers: { ft_getVerificationPolicy_v1: get, ft_setVerificationPolicy_v1: set },
  classification: {
    ft_getVerificationPolicy_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_setVerificationPolicy_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
  },
};
