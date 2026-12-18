/**
 * R65 shared enterprise contracts (TYPES AND CONSTANTS ONLY: no logic, no I/O). Owned by Lane 1; any change goes through the integration owner.
 * Every lane depends on exactly these shapes for authorisation, licensing, jobs, audit history and API envelopes. Existing Lane 1 modules own
 * resource identity (projectIdentity), actor identity (actorRef), evidence references (evidenceRef), manifests (shardedEvidence),
 * coverage states (src/resolvers/coverage.ts) and governance records (governanceRecord); they are re-exported here by name so lanes import one place.
 */
import { PLATFORM_LIMITS } from './platformLimits';
export type { ActorRef } from './actorRef';
export type { EvidenceRef, CollectionContext, EvidencePurpose } from './evidenceRef';
export type { RecordKind } from './governanceRecord';

/** Collection job states (Lane 2 owns the transition logic; every lane reads these names). COMMITTED means the Lane 1 manifest commit succeeded. */
export const JOB_STATES = ['QUEUED', 'RUNNING', 'CHECKPOINTED', 'WAITING_QUOTA', 'RETRYING', 'PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED'] as const;
export type JobStateName = typeof JOB_STATES[number];
export const TERMINAL_JOB_STATES: readonly JobStateName[] = ['PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED'];

/** Server-side capabilities. Authorisation is decided ONLY on the server from verified context; a client-supplied hint never grants any capability. */
export const CAPABILITIES = [
  'VIEW_PUBLIC_STATUS', 'VIEW_EVIDENCE', 'COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE', 'CONFIGURE',
  'VIEW_CAMPAIGNS', 'MANAGE_CAMPAIGNS', 'REVIEW', 'APPROVE', 'MANAGE_EXCEPTIONS', 'MANAGE_REMEDIATION', 'VIEW_AUDIT_HISTORY',
] as const;
export type Capability = typeof CAPABILITIES[number];

// R66: UNKNOWN_CAPABILITY (a capability name outside CAPABILITIES; previously reported as ROLE_NOT_ASSIGNED) and STALE_AUTHORITY (a sealed AuthContext past its expiry or issued in the future) added.
export const AUTH_DENIAL_REASONS = ['NO_IDENTITY', 'NOT_ADMINISTRATOR', 'PERMISSION_CHECK_FAILED', 'MALFORMED_PERMISSION_RESPONSE', 'ROLE_NOT_ASSIGNED', 'SELF_APPROVAL_PROHIBITED', 'LICENSE_REQUIRED', 'TENANT_MISMATCH', 'UNKNOWN_CAPABILITY', 'STALE_AUTHORITY'] as const;
export type AuthDenialReason = typeof AUTH_DENIAL_REASONS[number];
/** Result of an authorisation decision. Denial is a value, never a thrown error; nothing sensitive is read before an ALLOW where the capability requires it. */
/** R66: `capability` is null on a denial only when the requested name is not a Capability (reason UNKNOWN_CAPABILITY): an unknown name is never typed as one. */
export type AuthDecision = { allow: true; capability: Capability } | { allow: false; capability: Capability | null; reason: AuthDenialReason };

// ---- R66: ONE shared authorisation context shape (types and constants only; the sealed implementation is Lane 3B's, the decision logic is Lane 5's) ----------------

/**
 * Result of the single Jira administrator check (`GET /rest/api/3/mypermissions?permissions=ADMINISTER` as the invoking user). TRI-STATE plus MALFORMED:
 * a check that FAILED (429, 5xx, network, thrown error) or returned an undocumented shape is NOT a denial and is NOT "not an administrator": the authority is
 * UNKNOWN, the operation fails closed, and the caller reports a retryable condition rather than a permission verdict (finding F06G).
 */
export const ADMIN_CHECKS = ['VERIFIED_ADMIN', 'NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED'] as const;
export type AdminCheck = typeof ADMIN_CHECKS[number];
/** Which outcomes are an actual permission verdict. Only NOT_ADMIN says the user lacks the permission; CHECK_FAILED and MALFORMED say the permission could not be established. */
export const ADMIN_CHECK_IS_VERDICT: Readonly<Record<AdminCheck, boolean>> = Object.freeze({ VERIFIED_ADMIN: true, NOT_ADMIN: true, CHECK_FAILED: false, MALFORMED: false });
/** Denial reason an administrator-only operation returns for each outcome (null = no denial from this check). */
export const ADMIN_CHECK_DENIAL: Readonly<Record<AdminCheck, AuthDenialReason | null>> = Object.freeze({
  VERIFIED_ADMIN: null, NOT_ADMIN: 'NOT_ADMINISTRATOR', CHECK_FAILED: 'PERMISSION_CHECK_FAILED', MALFORMED: 'MALFORMED_PERMISSION_RESPONSE',
});

/**
 * The same tri-state under the names Lane 5 (`ProbeOutcome`) and Lane 3B (`AdminCheckResult`) used before R66: GRANTED, DENIED, ERROR, MALFORMED. Kept so the three
 * lanes convert at one place instead of each inventing a mapping.
 */
export const ADMIN_CHECK_FROM_PROBE: Readonly<Record<'GRANTED' | 'DENIED' | 'ERROR' | 'MALFORMED', AdminCheck>> = Object.freeze({ GRANTED: 'VERIFIED_ADMIN', DENIED: 'NOT_ADMIN', ERROR: 'CHECK_FAILED', MALFORMED: 'MALFORMED' });

/** Non-administrator role slots held by an actor (data resolved server-side, never a client hint). `ADMINISTRATOR` is deliberately NOT a slot: administrator authority comes only from the verified administrator check (AdminCheck VERIFIED_ADMIN). */
export const AUTH_ROLE_SLOTS = ['REVIEWER', 'APPROVER', 'AUDITOR', 'READ_ONLY', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER'] as const;
export type AuthRoleSlot = typeof AUTH_ROLE_SLOTS[number];

/**
 * R67 (one contract): the capabilities that may be DELEGATED to a person who is not a Jira administrator, and the role slot that carries each. Reviewer, approver,
 * exception manager, remediation manager and auditor are derived from VERIFIED server-side role assignments (stored, read at issue time); every capability NOT in this
 * table is administrator-only and needs AdminCheck VERIFIED_ADMIN. Broad Jira administration is never needed (and never granted) to take part in a review.
 * A verified administrator holds every slot of this table implicitly (ADMIN_IMPLIED_ROLES); independent approval still depends on the actors being different.
 */
export const DELEGATED_CAPABILITY_ROLE: Readonly<Partial<Record<(typeof CAPABILITIES)[number], (typeof AUTH_ROLE_SLOTS)[number]>>> = Object.freeze({
  VIEW_CAMPAIGNS: 'AUDITOR', VIEW_AUDIT_HISTORY: 'AUDITOR', REVIEW: 'REVIEWER', APPROVE: 'APPROVER', MANAGE_EXCEPTIONS: 'EXCEPTION_MANAGER', MANAGE_REMEDIATION: 'REMEDIATION_MANAGER',
});
export const ADMIN_IMPLIED_ROLES: readonly (typeof AUTH_ROLE_SLOTS)[number][] = Object.freeze(['APPROVER', 'AUDITOR', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER', 'REVIEWER'] as const);

/**
 * R67: SYSTEM capabilities of scheduled and asynchronous workers. They have NO user (no asUser, no person, no administrator check) and are a DIFFERENT set from the
 * human capabilities: a system context can never carry a human capability and a human context can never carry a system one. Defined centrally; the pump maintenance
 * steps each require their own. R74: SYSTEM_EVALUATE_EXCEPTIONS (governance-by-exception evaluation of stored evidence into the finding ledger) and SYSTEM_GENERATE_BRIEFINGS (management-briefing
 * generation from stored evidence and the ledger) are NARROW: neither implies the other, neither reads Jira or any viewer-restricted data, neither acts as a user. R75: SYSTEM_RECONCILE_REMEDIATION_HISTORY (anchors already-stored remediation link events in the formal history; reads stored ledgers only, no Jira, no viewer data, never binds a person) is equally narrow. R76c: SYSTEM_BACKFILL_PRIORITY_INDEX (derives the campaign priority-index shards and manifest from stored item records; read-only on every record, no Jira, no viewer data, no actor) is equally narrow.
 */
export const SYSTEM_CAPABILITIES = ['SYSTEM_COLLECT_SCHEDULED', 'SYSTEM_RECONCILE_DRAFTS', 'SYSTEM_EXPIRE_EXCEPTIONS', 'SYSTEM_REEVALUATE', 'SYSTEM_ADVANCE_RECURRENCE', 'SYSTEM_EVALUATE_EXCEPTIONS', 'SYSTEM_GENERATE_BRIEFINGS', 'SYSTEM_RECORD_OBSERVED_VERIFICATION', 'SYSTEM_RECONCILE_REMEDIATION_HISTORY', 'SYSTEM_ENFORCE_RETENTION', 'SYSTEM_PRIVACY_MAINTENANCE', 'SYSTEM_BACKFILL_PRIORITY_INDEX', 'SYSTEM_DELIVER_ALERTS', 'SYSTEM_SCHEDULED_BACKUP'] as const;
export type SystemCapability = typeof SYSTEM_CAPABILITIES[number];
export const SYSTEM_CONTEXT_SEAL_DOMAIN = 'ft-sysctx:v1';
export interface SystemContext {
  readonly tenantId: string; readonly invocationId: string; readonly capabilities: readonly SystemCapability[]; readonly issuedAtMs: number; readonly expiresAtMs: number; readonly seal: string;
}

/** Default lifetime of one AuthContext (one short request, not a session) and the hard ceiling (one invocation: async/scheduled invocations may run up to 900 s, platformLimits asyncInvocationMs). */
export const AUTH_CONTEXT_DEFAULT_LIFETIME_MS = 60_000;
export const AUTH_CONTEXT_MAX_LIFETIME_MS = PLATFORM_LIMITS.asyncInvocationMs;
/** Domain separation label of the seal message. */
export const AUTH_CONTEXT_SEAL_DOMAIN = 'ft-authctx:v2';
/** Fields covered by the seal (canonical JSON of `{ domain, ...these }`, sorted keys). `seal` itself is never covered. */
export const AUTH_CONTEXT_SEALED_FIELDS = ['tenantId', 'invocationId', 'actor', 'roles', 'capabilities', 'issuedAtMs', 'expiresAtMs'] as const;

/**
 * The ONE authorisation context every lane consumes (reconciled R66 from Lane 3B's sealed implementation and Lane 5's decision inputs). It is issued ONLY by the
 * central authorisation layer after it verified the caller server-side: either a VERIFIED_ADMIN, or (R67 delegation) a DELEGATE whose every requested capability is a delegated one
 * (DELEGATED_CAPABILITY_ROLE) backed by a role slot read from a stored, administrator-granted assignment at issue time; any administrator-only capability needs VERIFIED_ADMIN and any
 * other outcome mints nothing. It is
 * frozen, and it is SEALED: `seal` is a keyed hash (an injected per-invocation `AuthSealer`; the secret never appears in domain code) over the canonical claims, so
 * a copy with altered fields, a lookalike or a context minted by a client does not verify. No module-level registry exists: validity is recomputed on every call.
 *  - `tenantId`: the installation identity from the server-side resolver context (never from a request field); a context of another tenant is TENANT_MISMATCH.
 *  - `actor`: opaque ActorRef (a scheduled/async invocation has no user and never receives administrator authority).
 *  - `capabilities`: the capabilities the central layer granted for THIS invocation (administrator check, role slots and licence already folded in).
 *  - `issuedAtMs` / `expiresAtMs`: validity window; outside it, or under another invocation id, the authority is STALE_AUTHORITY.
 *  - `invocationId`: correlation id of the invocation that issued it (audit events and idempotency scoping); not a secret and not an identity.
 */
export interface AuthContext {
  readonly tenantId: string;
  readonly invocationId: string;
  readonly actor: import('./actorRef').ActorRef;
  readonly roles: readonly AuthRoleSlot[];
  readonly capabilities: readonly Capability[];
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly seal: string;
}
/** The claims before sealing. */
export type AuthContextClaims = Omit<AuthContext, 'seal'>;
/** Keyed hash provider (for example HMAC-SHA256 hex under a per-installation secret). Deterministic for a given secret and message; returns 64 lower-case hex characters. */
export interface AuthSealer { seal(message: string): string }
/** What the central layer verified before asking for a context. `adminCheck` is the tri-state result; anything but VERIFIED_ADMIN mints nothing. */
export interface AuthContextIssueInputs {
  tenantId: string; invocationId: string; actor: import('./actorRef').ActorRef; adminCheck: AdminCheck; roles: readonly string[]; capabilities: readonly string[]; issuedAtMs: number; lifetimeMs?: number;
}
export type AuthContextIssueResult = { ok: true; context: AuthContext; reason?: undefined } | { ok: false; reason: AuthDenialReason; context?: undefined };
/** Everything the verifier knows from ITS OWN request context (never read from the context being verified). */
export interface AuthVerifier { readonly sealer: AuthSealer; readonly tenantId: string; readonly invocationId: string; readonly maxLifetimeMs?: number }
export type AuthContextVerdict = { valid: true; context: AuthContext; reason?: undefined } | { valid: false; reason: AuthDenialReason; context?: undefined };
/** Contract of the sealing implementation (Lane 3B). `verify` never trusts a field it did not recompute and never throws for a malformed context (it returns an invalid verdict). */
export interface AuthContextSealing {
  issue(inputs: AuthContextIssueInputs, sealer: AuthSealer, maxLifetimeMs?: number): AuthContextIssueResult;
  verify(ctx: unknown, verifier: AuthVerifier, nowMs: number): AuthContextVerdict;
}

/** Licence snapshot as read server-side from the Forge resolver context (never from client input). `active` is the only documented field. */
export interface LicenseSnapshot { present: boolean; active: boolean | null; isEvaluation: boolean | null; trialEndDate: string | null; subscriptionEndDate: string | null }
export type EntitlementState = 'LICENSED' | 'TRIAL' | 'UNLICENSED' | 'UNKNOWN';

/** One audit-history event (append-only; carried as a Lane 1 governance record payload). No raw account identifiers. */
export interface AuditEvent {
  eventId: string;
  occurredAtUtc: string;
  kind: string;
  actor: import('./actorRef').ActorRef;
  capability: Capability | null;
  outcome: 'ALLOWED' | 'DENIED' | 'FAILED';
  subjectRef: string | null;
  evidenceContentHash: string | null;
  reasonCode: string | null;
}

/** Stable API envelope for every enterprise resolver. */
export type ApiEnvelope<T> = { ok: true; data: T; generatedAtUtc: string } | { ok: false; code: string; message: string; generatedAtUtc: string };
/** Cursor pagination contract (bounded pages; no unbounded list responses). */
export interface PageRequest { cursor: string | null; limit: number }
export interface Page<T> { items: T[]; nextCursor: string | null; total: number | null; truncated: boolean }
export const MAX_PAGE_LIMIT = 100;

/** Time source and request budget are injected, never ambient. */
export interface Clock { nowMs(): number }
export interface RequestBudget { tryAcquire(points: number): { granted: true } | { granted: false; retryAfterSeconds: number | null } }

// ---- R65 additions (Lane 1 publication slice; ADDITIVE type re-exports only, no existing export changed) ----
export type { PublicationResult, ResumeResult, PublicationPhase, PublicationState } from './publication';
export type { DeletionPlan, DeleteResult, RemovalVerdict, RetentionSweepPlan, TtlAssignment } from './runKeys';
export type { DatasetDescriptor, RunDescriptor } from './dualRead';
export type { ResourceIdentity, ResourceKind } from './resourceIdentity';
export type { KvStore, Fence, ChainPort, ChainRegistration, PublicationDeps } from './kvPort';
