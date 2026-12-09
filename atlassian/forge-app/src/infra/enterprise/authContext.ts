/**
 * `buildAuthContext` and the runtime authoriser (R66 runtime builder F): the per-invocation path identity -> tenant -> administrator/role -> licence -> separation.
 *
 *  - identity: ONLY `request.context.accountId` (payload, call.payload and top-level fields are ignored); the actor comes from the injected actor service.
 *  - tenant: ONLY the installation context (`cloudId` / `installContext`), never the payload.
 *  - administrator: the live tri-state probe, ONE request per decision (onceProbe), no cross-request cache; a failed check is retryable, not a verdict.
 *  - role slots (DELEGATED authority, R67): ONLY from `deps.roleSlots` (the stored, administrator-granted assignments, read FRESH at issue time: no cache, so a revocation or an
 *    expiry bites on the next invocation); never from the payload; read only for a persistable actor (an ephemeral pseudonym matches no stored assignment). A delegate who holds the
 *    slot of a DELEGATED capability is authorised for exactly that capability without being a Jira administrator; every other capability still needs the verified administrator.
 *  - licence: read lazily through `deps.license` AFTER the administrator check, so a non-administrator learns nothing about entitlement.
 *  - capabilities of the context: the central decision per capability (administrator, licence and tier folded in). Lifetime short (default 60 s); invocation id
 *    from the platform when exposed (UNVERIFIED) else derived from the per-invocation sealer.
 * No module-level state: everything lives in the call.
 */
import { authorize as centralAuthorize, authorizeFeature, buildAuthorizationInputs, type AuthorizationInputs, type ProbeOutcome } from '../../domain/enterprise/assurance/authorize';
import { issueAuthContext } from '../../domain/enterprise/decisions/authz';
import { CAPABILITIES, ADMIN_CHECK_FROM_PROBE, ADMIN_IMPLIED_ROLES, DELEGATED_CAPABILITY_ROLE, AUTH_CONTEXT_DEFAULT_LIFETIME_MS, AUTH_ROLE_SLOTS, type AuthRoleSlot, type AuthDecision, type AuthDenialReason, type Capability } from '../../domain/enterprise/sharedContracts';
import { CAPABILITY_TIER, FEATURE_POLICY } from '../../domain/enterprise/capabilityTiers';
import type { EnterpriseDeps, AuthRequirement } from '../../resolvers/enterprise/registry';
import type { Authority, Attribution, GuardedDecision, RefusalEnvelope } from '../../resolvers/enterprise/authority';
import { onceProbe } from './permissionProbe';
import { resolveLicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import { licenceDenialCode, type LicenceDenialCode } from '../../domain/enterprise/licenceLapsePolicy';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { type LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { effectiveConsent } from '../../domain/enterprise/identityConsent';
import { readConsentSafe } from './identityConsentStore';
import { registeredOrOff } from './accountRegister';

const deny = (capability: Capability, reason: AuthDenialReason, licenceCode?: LicenceDenialCode): GuardedDecision => Object.freeze({ allow: false as const, capability, reason, ...(licenceCode ? { licenceCode } : {}) });
const READ_CAPABILITIES: readonly Capability[] = ['VIEW_EVIDENCE', 'VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY', 'EXPORT_EVIDENCE'];
const READ_SAFE_CLASSES: readonly string[] = ['EVIDENCE_ACCESS', 'EVIDENCE_EXPORT', 'EVIDENCE_VERIFICATION', 'FREE_FLOOR'];
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{7,127}$/;

export const IDENTITY_NOT_APPROVED_ENVELOPE: RefusalEnvelope = Object.freeze({
  ok: false as const, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' as const, retryable: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED',
  reason: 'Recording who performed this action is not enabled for this installation. No change was made.',
});
export const IDENTITY_SECRET_ENVELOPE: RefusalEnvelope = Object.freeze({
  ok: false as const, status: 'IDENTITY_SECRET_UNAVAILABLE' as const, retryable: false, debugCode: 'IDENTITY_SECRET_UNAVAILABLE',
  reason: 'Recording who performed this action is unavailable for this installation right now. No change was made.',
});

/**
 * Build the authority for ONE invocation and ONE required capability. Returns the guarded decision: a denial value, or an allow carrying the sealed context.
 * Programming errors (malformed ids from a broken port) throw; the guard turns a throw into the explicit retryable PERMISSION_CHECK_FAILED denial.
 */
export async function buildAuthContext(request: unknown, deps: EnterpriseDeps, capability: Capability, requirement: AuthRequirement = { attribution: 'PERSON_ATTRIBUTED_WRITE', separation: null }): Promise<GuardedDecision> {
  const sealer = deps.sealer();                                   // fresh per-invocation key
  const nowMs = deps.clock.nowMs();
  const ctx = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  const accountId = ctx !== null && typeof ctx === 'object' ? (ctx as { accountId?: unknown }).accountId : undefined;
  const ephemeral = { hmacSha256Hex: (m: string) => sealer.seal(`actor-ephemeral:v1|${m}`) };
  // R76 IDENT: the customer's consent is read FRESH on every invocation (no cache: a withdrawal bites on the very next call). A failed, corrupt or superseded record is OFF (fail closed).
  const consented = effectiveConsent(await readConsentSafe(deps.identityConsent)).enabled;
  if (deps.actors.prepare) await deps.actors.prepare(consented);   // R68: loads the per-install secret for this invocation (pilot flag ON, or the customer consent)
  const resolution = deps.actors.resolve
    ? deps.actors.resolve(accountId, ephemeral, consented)
    : (() => { const a = typeof accountId === 'string' ? deps.actors.derive(accountId, consented) : NO_ACTOR; return { state: a.kind === 'PSEUDONYM' ? 'PERSISTABLE' as const : 'NO_VERIFIED_IDENTITY' as const, authActor: a, storedActor: a, persistable: a.kind === 'PSEUDONYM' }; })();
  const persistenceGate = requirement.attribution === 'PERSON_ATTRIBUTED_WRITE' && !resolution.persistable;
  const probe = onceProbe(deps.permissions.forRequest ? deps.permissions.forRequest(request) : deps.permissions);
  const separation = persistenceGate ? () => 'DIFFERENT_ACTOR' as const : requirement.separation;   // when the persistence gate will refuse anyway, do not report a separation error instead

  const sc = ctx !== null && typeof ctx === 'object' ? (ctx as { cloudId?: unknown; installContext?: unknown }) : {};
  // the licence is deliberately NOT part of the request handed to the builder: it is read lazily (getter below) only after the administrator is verified
  const base0 = buildAuthorizationInputs({ context: { accountId, cloudId: sc.cloudId, installContext: sc.installContext } }, { deriveActor: () => resolution.authActor, probe, roleSlots: [], policy: { roleDelegationEnabled: true }, nowMs, separation, resourceInstallation: null });
  // DELEGATED authority: the stored assignments of THIS actor in THIS installation, read fresh now. Only for a persistable actor with an established tenant; a malformed answer is a failed check.
  let stored: AuthRoleSlot[] = [];
  const tenant0 = base0.installation.contextInstallation;
  if (resolution.persistable && deps.roleSlots && tenant0 !== null) {
    const slots = await deps.roleSlots({ tenantId: tenant0, actor: resolution.storedActor, request });
    if (!Array.isArray(slots) || slots.some((s) => !(AUTH_ROLE_SLOTS as readonly string[]).includes(s))) return deny(capability, 'PERMISSION_CHECK_FAILED');
    stored = [...new Set(slots)].sort() as AuthRoleSlot[];
  }
  const base: AuthorizationInputs = { ...base0, roleSlots: stored };
  // R76d: the lapse class and the evidence freshness reach the central decision for the REQUESTED capability only (every other capability of the sealed context is decided as new paid work).
  // R76f: the licence EVIDENCE (value + freshness + provenance) is resolved lazily, AFTER the administrator check, at most ONCE per invocation (memo), through the required `deps.license.evidence` port. An absent port, a throw, a
  // rejection or a malformed answer is UNAVAILABLE, never FRESH. The raw request value is never read here.
  let memo: Promise<LicenceEvidence> | null = null;
  const evidence = (): Promise<LicenceEvidence> => (memo ??= resolveLicenceEvidence(deps.license, request));
  const withLicense = (licensing?: AuthorizationInputs['licensing']): AuthorizationInputs => ({ ...base, licensing, license: undefined, licence: evidence });
  const decide = (c: Capability, inputs: AuthorizationInputs): Promise<AuthDecision> => {
    // R76f: a stored-evidence READ key (class EVIDENCE_ACCESS / EVIDENCE_EXPORT / EVIDENCE_VERIFICATION / FREE_FLOOR) is free after a lapse, so the READ capabilities its handler uses (for example VIEW_AUDIT_HISTORY inside
    // the decisions reads) carry the same work class in the sealed context; every WRITE capability of the context stays decided as new paid work.
    const readSafe = requirement.workClass !== undefined && READ_SAFE_CLASSES.includes(requirement.workClass) && READ_CAPABILITIES.includes(c);
    const scoped = (c === capability || readSafe) && requirement.workClass ? Object.create(inputs, { workClass: { enumerable: true, value: requirement.workClass } }) as AuthorizationInputs : inputs;
    return c === capability && requirement.feature ? authorizeFeature(requirement.feature, scoped) : centralAuthorize(c, scoped);
  };

  let inputs = withLicense();
  let decision = await decide(capability, inputs);
  const tierPaid = requirement.feature ? (FEATURE_POLICY[requirement.feature].tier === 'PAID' || CAPABILITY_TIER[capability] === 'PAID') : CAPABILITY_TIER[capability] === 'PAID';
  if (decision.allow === false && decision.reason === 'LICENSE_REQUIRED' && tierPaid && deps.licensing && deps.licensing.config.lapseGraceMs > 0 && deps.licensing.loadObservation) {
    const observation = await deps.licensing.loadObservation();   // only after an administrator was verified (licence step reached)
    inputs = withLicense({ observation, config: deps.licensing.config });
    decision = await decide(capability, inputs);
  }
  if (decision.allow === false) {
    // R76d: an administrator-verified licence refusal carries a bounded reason code (stale, expired, inactive, malformed, unknown); read only here, after the administrator check passed.
    const ev = decision.reason === 'LICENSE_REQUIRED' ? await evidence() : null;
    const code = ev ? licenceDenialCode(classifyEntitlement(readLicenseSnapshot(ev.raw), nowMs, ev.status)) : undefined;
    return deny(capability, decision.reason, code);
  }

  // R76 PRIV4 (candidate, reporting ON only): a person whose stable pseudonym may now be persisted is registered for the Atlassian personal-data reporting API FIRST; a failure refuses (retryable), nothing is written.
  if (resolution.persistable && requirement.attribution === 'PERSON_ATTRIBUTED_WRITE' && !(await registeredOrOff(deps.actors, accountId))) return deny(capability, 'PERMISSION_CHECK_FAILED');
  // Allowed: mint the request-scoped sealed context.
  const outcome = await probe.outcome();
  // A delegate's decision never asked the administrator probe (outcome null): that is "no administrator claim" (NOT_ADMIN), never a failed check and never an admin verdict.
  const adminCheck = outcome === null ? 'NOT_ADMIN' : ADMIN_CHECK_FROM_PROBE[outcome as ProbeOutcome];
  const tenantId = inputs.installation.contextInstallation as string;
  const granted: Capability[] = [];
  // An administrator context carries every capability the central decision allows. A DELEGATE's context carries ONLY the delegated capabilities whose role slot he holds (never a public or
  // administrator-only one), decided WITHOUT asking the administrator probe again (a delegate's invocation makes no Jira call for authorisation).
  for (const c of CAPABILITIES) {
    const slot = DELEGATED_CAPABILITY_ROLE[c];
    const eligible = adminCheck === 'VERIFIED_ADMIN' || (slot !== undefined && stored.includes(slot));
    if (eligible && (c === capability || (await decide(c, inputs).then((d) => d.allow, () => false)))) granted.push(c);   // R76 final closure: an unreadable licence only drops the OTHER (paid) capabilities of the sealed context; it never fails a free-floor decision (export of existing evidence)
  }
  // roles of the context: the stored slots of the delegate; a VERIFIED administrator additionally holds every delegated slot implicitly (separation still depends on the actors being different).
  const roles: AuthRoleSlot[] = [...new Set([...stored, ...(adminCheck === 'VERIFIED_ADMIN' ? ADMIN_IMPLIED_ROLES : [])])].sort() as AuthRoleSlot[];
  const platformId = deps.platformInvocationId ? deps.platformInvocationId(request) : null;
  const invocationId = typeof platformId === 'string' && TOKEN.test(platformId) ? platformId : sealer.seal('invocation-id:v1').slice(0, 32);
  const lifetimeMs = AUTH_CONTEXT_DEFAULT_LIFETIME_MS;
  const issued = issueAuthContext({ tenantId, invocationId, actor: resolution.authActor, adminCheck, roles, capabilities: granted, issuedAtMs: nowMs, lifetimeMs }, sealer, lifetimeMs);
  if (!issued.ok) return deny(capability, issued.reason);
  const attribution: Attribution = Object.freeze({ state: resolution.state, persistable: resolution.persistable, storedActor: resolution.storedActor });
  const authority: Authority = Object.freeze({ context: issued.context, verifier: Object.freeze({ sealer, tenantId, invocationId, maxLifetimeMs: lifetimeMs }), attribution, adminCheck });
  const refusal = persistenceGate ? (resolution.state === 'SECRET_UNAVAILABLE' ? IDENTITY_SECRET_ENVELOPE : IDENTITY_NOT_APPROVED_ENVELOPE) : undefined;
  return Object.freeze({ allow: true as const, capability, authority, ...(refusal ? { refusal } : {}) });
}

/** The `EnterpriseDeps.authorize` implementation: bound to the deps object, no state of its own. */
export const runtimeAuthorize = (deps: EnterpriseDeps) => (capability: Capability, request: unknown, requirement?: AuthRequirement): Promise<GuardedDecision> => buildAuthContext(request, deps, capability, requirement);

