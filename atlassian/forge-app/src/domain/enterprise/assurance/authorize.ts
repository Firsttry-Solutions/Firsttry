/**
 * Lane 5 / authorisation decision module: the central `authorize(capability, ctx)` that implements the shared `AuthDecision` contract.
 *
 * Rules (r63 sections 3.2, 5.1 to 5.3; CLAUDE.md "no permission logic in pages or components"):
 *  - DENY BY DEFAULT. An unknown capability, a missing context, a missing identity, an unreadable permission answer: all deny. Denial is a value.
 *  - ORDER: identity, then tenant, then administrator (or role slot), then license, then separation of duties. A later check runs only when every earlier
 *    one passed, so nothing sensitive is read before an ALLOW and a non-administrator never learns entitlement detail (the license is not even parsed).
 *  - NO CACHING: the administrator permission is asked of the injected `PermissionProbe` on every call. A permission revoked between two calls is
 *    visible on the second. Nothing in this module keeps state.
 *  - NO CLIENT HINTS: the context is built from the server-side resolver context (`buildAuthorizationInputs`). Payload fields, spread request fields,
 *    `view.getContext()` values and any "isAdmin" / "role" / "license" supplied by a client are never read.
 *  - No raw Atlassian identifier enters or leaves this module: the actor is the opaque `ActorRef` pseudonym derived by the caller.
 *  - Scheduled and asynchronous invocations have no user: they must not call this module for an administrator decision (see licensing.scheduledRunGate).
 *
 * An unknown capability name is denied with UNKNOWN_CAPABILITY (shared contract, R66; it was ROLE_NOT_ASSIGNED before the code existed).
 * The input type of this module is `AuthorizationInputs` (what the central layer needs to DECIDE). The shared sealed `AuthContext` (sharedContracts) is what a
 * successful decision is turned into for the rest of the lanes; this module does not seal anything.
 */
import { AUTH_DENIAL_REASONS, AUTH_ROLE_SLOTS, CAPABILITIES, DELEGATED_CAPABILITY_ROLE, type AuditEvent, type AuthDecision, type AuthDenialReason, type Capability, type Clock } from '../sharedContracts';
import { NO_ACTOR, parseActorRef, type ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import { CAPABILITY_TIER, FEATURE_POLICY, type FeatureId, type Tier } from '../capabilityTiers';
import { classifyEntitlement, readLicenseSnapshot, type EntitlementAssessment } from '../entitlement';
import { effectivePaidAccess, type LicensingConfig } from './licensing';
import { licenceWorkDecision, normaliseLicenceEvidence, platformContextEvidence, unavailableEvidence, type LicenceEvidence, type LicenceWorkClass } from '../licenceFreshness';

// ---- requirement table ----------------------------------------------------------------------------------------------------------------------------------

/** R67: one role-slot list for every lane: the shared contract's (sharedContracts AUTH_ROLE_SLOTS). */
export const ROLE_SLOTS = AUTH_ROLE_SLOTS;
export type RoleSlot = typeof AUTH_ROLE_SLOTS[number];
export type Access = 'PUBLIC' | 'ADMIN' | 'ADMIN_OR_ROLE';
export interface CapabilityRequirement { readonly access: Access; readonly roleSlot: RoleSlot | null; readonly separation: boolean }

const req = (access: Access, roleSlot: RoleSlot | null = null, separation = false): CapabilityRequirement => Object.freeze({ access, roleSlot, separation });
/**
 * One row per shared capability. The tier comes from licensing.CAPABILITY_TIER (a single table for the free floor). Every enterprise capability is
 * administrator-only unless the capability is DELEGATED (sharedContracts DELEGATED_CAPABILITY_ROLE, the one table): a delegated capability is allowed to a holder of its role slot
 * (stored assignment, verified at issue time) with `policy.roleDelegationEnabled`, and to a verified administrator otherwise.
 */
export const CAPABILITY_REQUIREMENTS: Readonly<Record<Capability, CapabilityRequirement>> = Object.freeze({
  VIEW_PUBLIC_STATUS: req('PUBLIC'),
  VIEW_EVIDENCE: req('ADMIN'),
  COLLECT: req('ADMIN'),
  EXPORT_EVIDENCE: req('ADMIN'),
  DELETE_EVIDENCE: req('ADMIN'),
  CONFIGURE: req('ADMIN'),
  VIEW_CAMPAIGNS: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.VIEW_CAMPAIGNS),
  MANAGE_CAMPAIGNS: req('ADMIN'),
  REVIEW: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.REVIEW),
  APPROVE: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.APPROVE, true),
  MANAGE_EXCEPTIONS: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.MANAGE_EXCEPTIONS),
  MANAGE_REMEDIATION: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.MANAGE_REMEDIATION),
  VIEW_AUDIT_HISTORY: req('ADMIN_OR_ROLE', DELEGATED_CAPABILITY_ROLE.VIEW_AUDIT_HISTORY),
});

// ---- injected context -------------------------------------------------------------------------------------------------------------------------------------

export type ProbeOutcome = 'GRANTED' | 'DENIED' | 'ERROR' | 'MALFORMED';
const PROBE_OUTCOMES: readonly string[] = ['GRANTED', 'DENIED', 'ERROR', 'MALFORMED'];
/** Asks Jira whether the INVOKING user holds the global administrator permission. The implementation (api.asUser) lives outside the domain layer. */
export interface PermissionProbe { administrator(): Promise<ProbeOutcome> | ProbeOutcome }
export type SeparationOutcome = 'DIFFERENT_ACTOR' | 'SAME_ACTOR' | 'UNKNOWN';
/** Hook that compares the acting user with the originator of the subject being approved. It receives the pseudonym only. */
export type SeparationCheck = (actor: ActorRef) => Promise<SeparationOutcome> | SeparationOutcome;
export interface AuthPolicy { readonly roleDelegationEnabled: boolean }
export interface InstallationBinding { readonly contextInstallation: string | null; readonly resourceInstallation: string | null }

export interface AuthorizationInputs {
  /** Pseudonym derived server-side from the resolver context identity; null when there is none. */
  readonly actor: ActorRef | null;
  readonly installation: InstallationBinding;
  readonly permissions: PermissionProbe;
  /** Role slots held by the actor, loaded server-side (never from the client). Anything that is not a list of known slots is "none". */
  readonly roleSlots: unknown;
  /** The raw `context.license` value of the server-side resolver context (parsed only after the administrator check). */
  readonly license: unknown;
  readonly nowMs: number;
  readonly policy: AuthPolicy;
  readonly separation: SeparationCheck | null;
  /** Optional lapse memory and grace configuration (licensing.ts). Absent means no grace. */
  readonly licensing?: { readonly observation: unknown; readonly config: LicensingConfig };
  /** R76d: what the operation being authorised IS for the licence (licenceLapsePolicy.ts). Absent = NEW_PAID_WORK (fail closed). */
  readonly workClass?: LicenceWorkClass;
  /**
   * R76f: the licence EVIDENCE provider (value + freshness + provenance), called lazily AFTER the administrator check and at most once per invocation by the caller's memo. When present it is authoritative: a throw,
   * a rejection or a malformed answer is UNAVAILABLE, never FRESH. When absent, `license` is by construction the trusted `request.context.license` value (buildAuthorizationInputs reads nothing else) and counts as
   * platform-context evidence. The production builder (infra/enterprise/authContext.ts) always supplies it. Never taken from a client.
   */
  readonly licence?: LicenceEvidenceProvider;
}
export type LicenceEvidenceProvider = () => Promise<LicenceEvidence> | LicenceEvidence;

// ---- installation identity ----------------------------------------------------------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARI_RE = /^ari:cloud:[a-z-]+::site\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** Bare cloud id or `ari:cloud:<product>::site/<id>` to the bare lower-case id; anything else is null. */
export function normalizeInstallation(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (UUID_RE.test(v)) return v;
  const m = ARI_RE.exec(v);
  return m ? m[1] : null;
}

// ---- decision ---------------------------------------------------------------------------------------------------------------------------------------------

const deny = (capability: Capability | null, reason: AuthDenialReason): AuthDecision => Object.freeze({ allow: false as const, capability, reason });
const allow = (capability: Capability): AuthDecision => Object.freeze({ allow: true as const, capability });

const isKnownCapability = (c: unknown): c is Capability => typeof c === 'string' && (CAPABILITIES as readonly string[]).includes(c);
const validActor = (a: unknown): ActorRef | null => {
  const p = parseActorRef(a);
  return p.ok && p.value.kind === 'PSEUDONYM' ? p.value : null;
};

async function runProbe(probe: PermissionProbe | undefined): Promise<ProbeOutcome> {
  if (!probe || typeof probe.administrator !== 'function') return 'ERROR';
  let out: unknown;
  try {
    out = await probe.administrator();
  } catch {
    return 'ERROR';          // a failing permission check is the explicit denial value PERMISSION_CHECK_FAILED, not an exception and never an allow
  }
  return typeof out === 'string' && PROBE_OUTCOMES.includes(out) ? (out as ProbeOutcome) : 'MALFORMED';
}

function heldSlot(roleSlots: unknown, slot: RoleSlot): boolean {
  return Array.isArray(roleSlots) && roleSlots.some((r) => r === slot);
}

async function runSeparation(hook: SeparationCheck | null, actor: ActorRef): Promise<SeparationOutcome> {
  if (typeof hook !== 'function') return 'UNKNOWN';
  try {
    const out = await hook(actor);
    return out === 'DIFFERENT_ACTOR' || out === 'SAME_ACTOR' ? out : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';        // separation that cannot be proven is refused (explicit SELF_APPROVAL_PROHIBITED), never assumed
  }
}

async function evidenceOf(ctx: AuthorizationInputs): Promise<LicenceEvidence> {
  if (ctx.licence === undefined) return platformContextEvidence(ctx.license);
  if (typeof ctx.licence !== 'function') return unavailableEvidence('LICENCE_EVIDENCE_PORT_ABSENT');
  try { return normaliseLicenceEvidence(await ctx.licence()); } catch { return unavailableEvidence('LICENCE_EVIDENCE_PORT_FAILED'); }   // never FRESH on failure
}

async function licenseAllows(ctx: AuthorizationInputs): Promise<{ ok: boolean; assessment: EntitlementAssessment }> {
  const ev = await evidenceOf(ctx);
  const a = classifyEntitlement(readLicenseSnapshot(ev.raw), ctx.nowMs, ev.status);
  const access = ctx.licensing ? effectivePaidAccess(a, ctx.licensing.observation, ctx.nowMs, ctx.licensing.config) : effectivePaidAccess(a, null, ctx.nowMs, { lapseGraceMs: 0, transitionNoticeMs: 0 });
  // R76d: the lapse policy (licenceWorkDecision) is applied HERE, on the resolver path: existing-evidence work stays allowed on a lapse, in-flight work continues in the stale window, new paid work is refused.
  const ok = access.paid === 'ALLOWED' || access.paid === 'GRACE' || licenceWorkDecision(a, ctx.workClass ?? 'NEW_PAID_WORK').allowed;
  return { ok, assessment: a };
}

async function decide(capability: Capability, tier: Tier, ctx: AuthorizationInputs): Promise<AuthDecision> {
  if (!ctx || typeof ctx !== 'object') return deny(capability, 'NO_IDENTITY');
  const r = CAPABILITY_REQUIREMENTS[capability];
  // 1. identity (a public capability does not need one)
  const actor = validActor(ctx.actor);
  if (r.access !== 'PUBLIC' && actor === null) return deny(capability, 'NO_IDENTITY');
  // 2. tenant: the installation must be established from the server-side context, and a resource must belong to it
  const inst = ctx.installation;
  const here = inst && typeof inst === 'object' ? normalizeInstallation(inst.contextInstallation) : null;
  if (here === null) return deny(capability, 'TENANT_MISMATCH');
  if (inst.resourceInstallation !== null && inst.resourceInstallation !== undefined && normalizeInstallation(inst.resourceInstallation) !== here) return deny(capability, 'TENANT_MISMATCH');
  // 3. administrator or role slot
  if (r.access !== 'PUBLIC') {
    const roleOk = r.access === 'ADMIN_OR_ROLE' && ctx.policy?.roleDelegationEnabled === true && r.roleSlot !== null && heldSlot(ctx.roleSlots, r.roleSlot);
    if (!roleOk) {
      const p = await runProbe(ctx.permissions);
      if (p === 'ERROR') return deny(capability, 'PERMISSION_CHECK_FAILED');
      if (p === 'MALFORMED') return deny(capability, 'MALFORMED_PERMISSION_RESPONSE');
      if (p === 'DENIED') return deny(capability, r.access === 'ADMIN_OR_ROLE' && ctx.policy?.roleDelegationEnabled === true ? 'ROLE_NOT_ASSIGNED' : 'NOT_ADMINISTRATOR');
    }
  }
  // 4. license (only now: a non-administrator never reaches this line)
  if (tier === 'PAID' && !(await licenseAllows(ctx)).ok) return deny(capability, 'LICENSE_REQUIRED');
  // 5. separation of duties, last, because the hook may read a record
  if (r.separation) {
    if ((await runSeparation(ctx.separation, actor as ActorRef)) !== 'DIFFERENT_ACTOR') return deny(capability, 'SELF_APPROVAL_PROHIBITED');
  }
  return allow(capability);
}

/** The central decision. `capability` is the shared contract name; the tier is the base tier of that capability. */
export async function authorize(capability: Capability, ctx: AuthorizationInputs): Promise<AuthDecision> {
  if (!isKnownCapability(capability)) return deny(null, 'UNKNOWN_CAPABILITY');   // an unknown name is never typed as a Capability
  return decide(capability, CAPABILITY_TIER[capability], ctx);
}

/** Decision for a named feature: the feature may only RAISE the tier of its capability (format-5 export, scheduled collection), never lower it. */
export async function authorizeFeature(feature: FeatureId, ctx: AuthorizationInputs): Promise<AuthDecision> {
  const p = FEATURE_POLICY[feature];
  if (!p) throw new Error('FEATURE_UNKNOWN');
  if (p.capability === null) throw new Error('FEATURE_HAS_NO_CAPABILITY');
  const tier: Tier = p.tier === 'PAID' || CAPABILITY_TIER[p.capability] === 'PAID' ? 'PAID' : 'FREE';
  return decide(p.capability, tier, ctx);
}

/** The entitlement detail an ADMINISTRATOR may see (state banner); null for anyone else, so a non-administrator learns nothing about the license. */
export async function entitlementDetailForAdministrator(ctx: AuthorizationInputs): Promise<EntitlementAssessment | null> {
  if (!ctx || typeof ctx !== 'object' || validActor(ctx.actor) === null) return null;
  const here = ctx.installation && typeof ctx.installation === 'object' ? normalizeInstallation(ctx.installation.contextInstallation) : null;
  if (here === null) return null;
  if ((await runProbe(ctx.permissions)) !== 'GRANTED') return null;
  return (await licenseAllows(ctx)).assessment;
}

// ---- audit ---------------------------------------------------------------------------------------------------------------------------------------------

export async function authorizeAudited(capability: Capability, ctx: AuthorizationInputs, clock: Clock): Promise<{ decision: AuthDecision; event: AuditEvent }> {
  const now = clock.nowMs();
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new Error('AUTH_CLOCK_INVALID');
  const decision = await authorize(capability, ctx);
  const actor = ctx && typeof ctx === 'object' ? (validActor(ctx.actor) ?? NO_ACTOR) : NO_ACTOR;
  const occurredAtUtc = new Date(now).toISOString();
  const outcome: AuditEvent['outcome'] = decision.allow ? 'ALLOWED' : 'DENIED';
  const reasonCode = decision.allow ? null : (decision as { reason: AuthDenialReason }).reason;
  const body = { kind: 'AUTHORIZATION_DECISION', occurredAtUtc, actor, capability: decision.capability ?? null, outcome, reasonCode };
  const event: AuditEvent = { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind: 'AUTHORIZATION_DECISION', actor, capability: isKnownCapability(decision.capability) ? decision.capability : null, outcome, subjectRef: null, evidenceContentHash: null, reasonCode };
  return { decision, event };
}

// ---- building the context from a resolver request -------------------------------------------------------------------------------------------------

const ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;
export interface AuthorizationInputsDeps {
  deriveActor(accountId: string): ActorRef;
  probe: PermissionProbe;
  roleSlots: unknown;
  policy: AuthPolicy;
  nowMs: number;
  separation: SeparationCheck | null;
  resourceInstallation: string | null;
  licensing?: AuthorizationInputs['licensing'];
}

/**
 * Build the authorisation context from a Forge resolver request. ONLY `request.context` is read (accountId, cloudId, installContext, license). The
 * payload, `request.call.payload` and every top-level request field are ignored, because a client controls them. A derivation failure of the injected
 * `deriveActor` (for example a secret provider fault) propagates: it is not turned into an identity.
 */
export function buildAuthorizationInputs(request: unknown, deps: AuthorizationInputsDeps): AuthorizationInputs {
  const c = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  const sc = c !== null && typeof c === 'object' ? (c as { accountId?: unknown; cloudId?: unknown; installContext?: unknown; license?: unknown }) : {};
  const actor = typeof sc.accountId === 'string' && ACCOUNT_INPUT.test(sc.accountId) ? deps.deriveActor(sc.accountId) : null;
  const given = [sc.cloudId, sc.installContext].filter((x) => x !== undefined).map(normalizeInstallation);
  const installation = given.length > 0 && given.every((x) => x !== null && x === given[0]) ? given[0] : null;
  return {
    actor, installation: { contextInstallation: installation, resourceInstallation: deps.resourceInstallation },
    permissions: deps.probe, roleSlots: deps.roleSlots, license: sc.license, nowMs: deps.nowMs, policy: deps.policy, separation: deps.separation, licensing: deps.licensing,
  };
}

// ---- interpreting the Jira mypermissions answer ---------------------------------------------------------------------------------------------------

export interface MyPermissionsResponseLike { ok: boolean; status?: number; json(): Promise<unknown> }
/**
 * Pure reading of `GET /rest/api/3/mypermissions?permissions=ADMINISTER`. GRANTED only for `havePermission === true`; a non-OK status (429, 5xx, 401,
 * 403) is ERROR so that a throttled or failing check is never reported as "not an administrator" (finding F06G); a body that is not the documented shape
 * is MALFORMED. The transport itself (api.asUser().requestJira) stays outside the domain layer.
 */
export async function interpretMyPermissionsResponse(responseOrPromise: MyPermissionsResponseLike | Promise<MyPermissionsResponseLike>): Promise<ProbeOutcome> {
  let resp: MyPermissionsResponseLike;
  try {
    resp = await responseOrPromise;
  } catch {
    return 'ERROR';
  }
  if (!resp || typeof resp !== 'object' || resp.ok !== true) return 'ERROR';
  let body: unknown;
  try {
    body = await resp.json();
  } catch {
    return 'MALFORMED';
  }
  const perms = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as { permissions?: unknown }).permissions : undefined;
  const admin = perms !== null && typeof perms === 'object' && !Array.isArray(perms) ? (perms as { ADMINISTER?: unknown }).ADMINISTER : undefined;
  const have = admin !== null && typeof admin === 'object' && !Array.isArray(admin) ? (admin as { havePermission?: unknown }).havePermission : undefined;
  if (have === true) return 'GRANTED';
  if (have === false) return 'DENIED';
  return 'MALFORMED';
}

// Compile-time and load-time guard: the denial reasons the module can return must all be members of the shared contract.
const USED_REASONS: readonly AuthDenialReason[] = ['NO_IDENTITY', 'NOT_ADMINISTRATOR', 'PERMISSION_CHECK_FAILED', 'MALFORMED_PERMISSION_RESPONSE', 'ROLE_NOT_ASSIGNED', 'SELF_APPROVAL_PROHIBITED', 'LICENSE_REQUIRED', 'TENANT_MISMATCH', 'UNKNOWN_CAPABILITY'];
for (const r of USED_REASONS) if (!AUTH_DENIAL_REASONS.includes(r)) throw new Error('AUTH_REASON_NOT_IN_CONTRACT');
