/**
 * Request-scoped authority types shared by the registry, the guard and the runtime authorisation adapters (R66 runtime builder F). TYPES ONLY: no logic, no state.
 *
 * `Authority` is what a successful central decision hands to the handler of ONE invocation: the sealed AuthContext, the verifier that can re-check it (same
 * per-invocation sealer, tenant and invocation id) and the attribution state. It must never be persisted: the seal key is ephemeral (see infra/enterprise/sealer.ts),
 * so a stored copy cannot verify in any later invocation.
 */
import type { ActorRef } from '../../domain/enterprise/actorRef';
import type { LicenceDenialCode } from '../../domain/enterprise/licenceLapsePolicy';
import type { AdminCheck, AuthContext, AuthDecision, AuthVerifier } from '../../domain/enterprise/sharedContracts';

/**
 * State of the actor identity for this invocation.
 *  NO_VERIFIED_IDENTITY                  no verified accountId in the server context (scheduled, queue, malformed): nothing can be authorised
 *  IDENTITY_PERSISTENCE_NOT_APPROVED     flag OFF (default): authorisation uses an EPHEMERAL pseudonym; no actor may be persisted
 *  SECRET_UNAVAILABLE                    flag ON but the per-install secret provider is missing or faulty: as above, never regenerated silently
 *  PERSISTABLE                           flag ON with a working per-install provider (BLOCKED(identity approval): not built in this branch; tests use synthetic providers)
 */
export type ActorState = 'NO_VERIFIED_IDENTITY' | 'IDENTITY_PERSISTENCE_NOT_APPROVED' | 'SECRET_UNAVAILABLE' | 'PERSISTABLE';

export interface Attribution {
  readonly state: ActorState;
  /** True only when `storedActor` is a stable per-install pseudonym that may be written to a record. */
  readonly persistable: boolean;
  /** The ONLY actor value a handler may store: NONE unless `persistable`. (`AuthContext.actor` is the ephemeral authorisation actor and must not be stored.) */
  readonly storedActor: ActorRef;
}

/** `adminCheck`: VERIFIED_ADMIN when the administrator probe answered yes in THIS invocation; NOT_ADMIN for a DELEGATE (authority = a verified stored role assignment; the probe was not asked and no administrator claim is made). */
export interface Authority { readonly context: AuthContext; readonly verifier: AuthVerifier; readonly attribution: Attribution; readonly adminCheck: AdminCheck }

/** Envelope for an allowed, administrator-verified call that is refused before the handler for a reason that is not an authorisation denial. */
export interface RefusalEnvelope {
  readonly ok: false;
  readonly status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' | 'IDENTITY_SECRET_UNAVAILABLE';
  readonly reason: string;
  readonly debugCode: string;
  readonly retryable: boolean;
}

/** A decision as the guard consumes it: the shared AuthDecision, plus (on an allow) the authority for the handler and an optional pre-handler refusal. */
export type GuardedDecision = AuthDecision & { readonly authority?: Authority; readonly refusal?: RefusalEnvelope; /** R76d: bounded licence reason of a LICENSE_REQUIRED denial (administrator-verified callers only). */ readonly licenceCode?: LicenceDenialCode };

export type AttributionClass = 'NONE' | 'PERSON_ATTRIBUTED_WRITE';
