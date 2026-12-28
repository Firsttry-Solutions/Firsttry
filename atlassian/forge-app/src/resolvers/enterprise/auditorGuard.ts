/**
 * Auditor guard (G20): the server-side reauthorisation of EVERY call to a GRANTED_AUDITOR key. It is NOT the administrator path: a caller needs no Jira administrator permission, only a
 * live, in-scope grant (domain/enterprise/auditorGrants.ts) that is re-read from the ledger on this very call. Order (fail closed at every step, nothing read before an ALLOW):
 *   1 feature switch (default OFF)  2 store present  3 verified account id from the SERVER context (never the payload)  4 installation from the SERVER context  5 persistable identity
 *   (a non-persistable identity matches no stored grant: customer-controlled identity persistence)  6 fresh ledger read  7 evaluateAuditorAccess (installation, actor, revoked, expired, class,
 *   export, campaign)  8 audit event of the outcome (use or denial), BEFORE the handler runs.
 * A caller who holds no grant learns nothing (generic refusal); a holder of an expired/revoked/out-of-scope grant learns only that fact about their own grant.
 * No licence step: reading and exporting EXISTING stored evidence is the free floor in every licence state; the handlers never start collection.
 */
import { storageReadEnvelope } from './licensedAdminOnly';
import { evaluateAuditorAccess, type AuditorDecision, type AuditorGrantEntry, type AuditorNeed } from '../../domain/enterprise/auditorGrants';
import { buildAuthorizationInputs } from '../../domain/enterprise/assurance/authorize';
import { canonicalJson, sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR, type ActorRef } from '../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import type { EnterpriseCall, EnterpriseDeps } from './registry';

export interface AuditorGuardOptions { deps: EnterpriseDeps; key: string; need: NonNullable<import('./registry').EnterpriseKeyClassification['auditorNeed']>; onError?: (name: string, stage: 'AUTHORIZE' | 'AUDIT' | 'HANDLER', error: unknown) => void }
type Auditor = NonNullable<EnterpriseCall['auditor']>;

const refusal = (status: 'FORBIDDEN' | 'NOT_AVAILABLE' | 'PERMISSION_CHECK_UNAVAILABLE', debugCode: string, reason: string, nextStep: string, retryable = false) => Object.freeze({ ok: false as const, status, reason, debugCode, retryable, nextStep });
export const AUDITOR_GENERIC = refusal('FORBIDDEN', 'AUDITOR_ACCESS_REQUIRED', 'Auditor access is required for this action.', 'Ask a Jira administrator to grant you auditor access to the evidence you need to review.');
export const AUDITOR_DISABLED = refusal('NOT_AVAILABLE', 'AUDITOR_ACCESS_DISABLED', 'Delegated auditor access is not enabled for this installation.', 'A Jira administrator can enable delegated auditor access for this site.');
export const AUDITOR_AUTHORITY_UNVERIFIED = refusal('FORBIDDEN', 'AUDITOR_EVIDENCE_AUTHORITY_UNVERIFIED', 'This evidence cannot be shown: how it was collected could not be established.', 'A Jira administrator can review it, or fresh evidence can be collected.');
export const AUDITOR_UNAVAILABLE = refusal('PERMISSION_CHECK_UNAVAILABLE', 'AUDITOR_CHECK_FAILED', 'Your access could not be checked right now. Please try again.', 'Reload the page and try again.', true);
const SPECIFIC: Readonly<Record<string, ReturnType<typeof refusal>>> = Object.freeze({
  EXPIRED: refusal('FORBIDDEN', 'AUDITOR_GRANT_EXPIRED', 'Your auditor access has expired.', 'Ask a Jira administrator to issue a new grant.'),
  REVOKED: refusal('FORBIDDEN', 'AUDITOR_GRANT_REVOKED', 'Your auditor access has been withdrawn.', 'Ask a Jira administrator if you still need access.'),
  OUT_OF_SCOPE: refusal('FORBIDDEN', 'AUDITOR_SCOPE_EXCLUDES_THIS', 'Your auditor access does not include this evidence.', 'Ask a Jira administrator to issue a grant that includes it.'),
  EXPORT_NOT_GRANTED: refusal('FORBIDDEN', 'AUDITOR_EXPORT_NOT_GRANTED', 'Your auditor access is read-only: export has not been authorised.', 'Ask a Jira administrator to authorise export if you need a downloadable pack.'),
  CAMPAIGN_OUT_OF_SCOPE: refusal('FORBIDDEN', 'AUDITOR_CAMPAIGN_OUT_OF_SCOPE', 'Your auditor access is limited to other campaigns.', 'Ask a Jira administrator to issue a grant for this campaign.'),
  CAMPAIGN_FILTER_REQUIRED: refusal('FORBIDDEN', 'AUDITOR_CAMPAIGN_FILTER_REQUIRED', 'Your auditor access is limited to named campaigns; choose one of them.', 'Open the list for one of your campaigns.'),
});
export const auditorRefusalOf = (d: Extract<AuditorDecision, { allow: false }>) => SPECIFIC[d.code] ?? AUDITOR_GENERIC;

const emit = (e: AuditEvent): void => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));
export function auditorEvent(deps: EnterpriseDeps, kind: string, key: string, outcome: AuditEvent['outcome'], actor: ActorRef, reasonCode: string | null, subjectRef: string | null): AuditEvent {
  const occurredAtUtc = new Date(deps.clock.nowMs()).toISOString();
  const body = { kind, key, outcome, reasonCode, subjectRef, occurredAtUtc, actor: actor.kind === 'PSEUDONYM' ? actor.ref : null };
  return { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor, capability: null, outcome, subjectRef, evidenceContentHash: null, reasonCode };
}
export { emit as emitAuditorEvent };

export function createAuditorGuard(o: AuditorGuardOptions) {
  const { deps, key } = o;
  return async function guard(request: unknown, run: (auditor: Auditor) => Promise<unknown>): Promise<unknown> {
    const sealer = deps.sealer();
    let actor: ActorRef = NO_ACTOR;
    const record = (outcome: AuditEvent['outcome'], reason: string | null, subject: string | null, kind: string): void => {
      try { emit(auditorEvent(deps, kind, key, outcome, actor, reason, subject)); } catch (e) { o.onError?.(key, 'AUDIT', e); }
    };
    try {
      if (!deps.auditorAccessEnabled || deps.auditorAccessEnabled() !== true) return AUDITOR_DISABLED;
      if (!deps.auditors) return AUDITOR_UNAVAILABLE;
      // installation and account id: the SAME server-context derivation the administrator path uses (only request.context; the payload and top-level fields are never read)
      let accountId: string | null = null;
      const inputs = buildAuthorizationInputs(request, { deriveActor: (a: string) => { accountId = a; return NO_ACTOR; }, probe: {} as never, roleSlots: [], policy: { roleDelegationEnabled: false }, nowMs: deps.clock.nowMs(), separation: null, resourceInstallation: null });
      const tenantId = inputs.installation.contextInstallation;
      if (accountId === null || tenantId === null) { record('DENIED', 'NO_VERIFIED_IDENTITY_OR_TENANT', null, 'AUDITOR_ACCESS_DENIED'); return AUDITOR_GENERIC; }
      // Unlicensed-access modules (jira:globalPage with `unlicensedAccess`, optional, owner decision): an AUTHENTICATED unlicensed person is accepted ONLY through the same grant check as everyone else.
      // Anonymous callers carry the shared placeholder id `unidentified` / accountType `anonymous` and JSM customers carry `customer`: both are refused before any ledger read (never a person, never grantable).
      const ctx = (request as { context?: { accountType?: unknown } } | null)?.context; const acctType = ctx && typeof ctx === 'object' ? ctx.accountType : undefined;
      if (accountId === 'unidentified' || acctType === 'anonymous' || acctType === 'customer') { record('DENIED', 'NOT_AN_AUTHENTICATED_PERSON', null, 'AUDITOR_ACCESS_DENIED'); return AUDITOR_GENERIC; }
      if (deps.actors.prepare) await deps.actors.prepare();
      const ephemeral = { hmacSha256Hex: (m: string) => sealer.seal(`auditor-ephemeral:v1|${m}`) };
      const resolution = deps.actors.resolve ? deps.actors.resolve(accountId, ephemeral) : null;
      if (!resolution || resolution.persistable !== true) { record('DENIED', 'IDENTITY_NOT_PERSISTABLE', null, 'AUDITOR_ACCESS_DENIED'); return AUDITOR_GENERIC; }
      actor = resolution.storedActor;
      const decideNow = async (need: AuditorNeed): Promise<AuditorDecision> => evaluateAuditorAccess(await deps.auditors!.read(), actor, tenantId, deps.clock.nowMs(), need);   // fresh read EVERY time
      const d = await decideNow({ evidenceClass: o.need.evidenceClass, ...(o.need.export === true ? { export: true } : {}), ...(o.need.campaignDeferred === true ? { campaignDeferred: true } : {}) });
      if (d.allow === false) { record('DENIED', d.code, null, 'AUDITOR_ACCESS_DENIED'); return auditorRefusalOf(d); }
      record('ALLOWED', null, d.entry.grantId, 'AUDITOR_ACCESS_USED');
      const auditor: Auditor = { grant: d.entry as AuditorGrantEntry, tenantId, actorRef: actor, recheck: decideNow };
      try { return await run(auditor); } catch (e) { o.onError?.(key, 'HANDLER', e); return storageReadEnvelope(key, e) ?? Object.freeze({ ok: false as const, status: 'ERROR' as const, reason: 'Service temporarily unavailable. Please try again.', debugCode: `${key}_ERR` }); }
    } catch (e) {
      o.onError?.(key, 'AUTHORIZE', e);   // a failing check is an explicit retryable denial value, never an allow
      return AUDITOR_UNAVAILABLE;
    }
  };
}
