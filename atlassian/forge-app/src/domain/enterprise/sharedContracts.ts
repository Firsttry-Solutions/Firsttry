/**
 * R65 shared enterprise contracts (TYPES AND CONSTANTS ONLY: no logic, no I/O). Owned by Lane 1; any change goes through the integration owner.
 * Every lane depends on exactly these shapes for authorisation, licensing, jobs, audit history and API envelopes. Existing Lane 1 modules own
 * resource identity (projectIdentity), actor identity (actorRef), evidence references (evidenceRef), manifests (shardedEvidence),
 * coverage states (src/resolvers/coverage.ts) and governance records (governanceRecord); they are re-exported here by name so lanes import one place.
 */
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

export const AUTH_DENIAL_REASONS = ['NO_IDENTITY', 'NOT_ADMINISTRATOR', 'PERMISSION_CHECK_FAILED', 'MALFORMED_PERMISSION_RESPONSE', 'ROLE_NOT_ASSIGNED', 'SELF_APPROVAL_PROHIBITED', 'LICENSE_REQUIRED', 'TENANT_MISMATCH'] as const;
export type AuthDenialReason = typeof AUTH_DENIAL_REASONS[number];
/** Result of an authorisation decision. Denial is a value, never a thrown error; nothing sensitive is read before an ALLOW where the capability requires it. */
export type AuthDecision = { allow: true; capability: Capability } | { allow: false; capability: Capability; reason: AuthDenialReason };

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
