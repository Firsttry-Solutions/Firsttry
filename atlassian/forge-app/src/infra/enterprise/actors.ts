/**
 * ActorRef derivation from the VERIFIED resolver context accountId, only through an injected ActorHmac, behind the feature flag ENTERPRISE_IDENTITY_PERSISTENCE
 * (default OFF) (R66 runtime builder F). Real actor identity persistence is NOT approved (data-handling assessment pending).
 *
 *  OFF (default)  `derive` is NONE for everyone and the per-install secret provider is never consulted. Authorisation of the invocation uses an EPHEMERAL pseudonym
 *                 (HMAC under the per-invocation key: stable inside the invocation, unlinkable across invocations, not persistable); every person-attributed write is
 *                 refused by the registry with IDENTITY_PERSISTENCE_NOT_APPROVED.
 *  ON             requires a per-install HMAC secret provider (`InstallActorSecretProvider`). That provider is NOT BUILT here: BLOCKED(identity approval). Without it the
 *                 state is SECRET_UNAVAILABLE (never regenerated silently). Tests inject synthetic providers.
 * No raw accountId, name or e-mail is stored, logged or put in an error or state value (fixed codes only).
 */
import { derivePseudonym, NO_ACTOR, type ActorHmac, type ActorRef } from '../../domain/enterprise/actorRef';
import type { ActorState } from '../../resolvers/enterprise/authority';

export const IDENTITY_PERSISTENCE_FLAG_NAME = 'ENTERPRISE_IDENTITY_PERSISTENCE';
export interface IdentityFlags { identityPersistenceEnabled(): boolean }
export const IDENTITY_FLAGS_OFF: IdentityFlags = Object.freeze({ identityPersistenceEnabled: () => false });
export function identityFlagsFromEnv(env: Readonly<Record<string, string | undefined>>): IdentityFlags {
  const on = env !== null && typeof env === 'object' && env[IDENTITY_PERSISTENCE_FLAG_NAME] === 'ON';
  return Object.freeze({ identityPersistenceEnabled: () => on });
}

/** Per-install secret provider (NOT BUILT: BLOCKED(identity approval)). */
export interface InstallActorSecretProvider { actorHmac(): ActorHmac; /** R76: read-only load of an existing secret for ERASURE (independent of the identity flag); false = none exists. Absent for synthetic providers. */ prepareExisting?(): Promise<boolean>; /** R68: loads (or creates) the secret for THIS invocation; absent for synthetic providers. */ prepare?(): Promise<void> }

export interface ActorResolution { readonly state: ActorState; readonly authActor: ActorRef; readonly storedActor: ActorRef; readonly persistable: boolean }
export interface ActorService {
  /** The stored actor: NONE unless persistence is enabled and the provider works. */
  derive(accountId: string): ActorRef;
  /** R68: called once per invocation before `resolve`/`derive` when persistence is ON; a failure leaves the state SECRET_UNAVAILABLE (never throws). */
  prepare(): Promise<void>;
  /** `ephemeral` is the per-invocation HMAC used for authorisation when nothing may be persisted. */
  resolve(accountId: unknown, ephemeral: ActorHmac): ActorResolution;
  /**
   * R76 privacy: the stored pseudonym of an account for ERASURE, independent of the identity flag (privacy capabilities never depend on a switch or a licence). Loads an EXISTING install secret only
   * (never creates one). NO_SECRET = none exists, so no pseudonym of any account was ever stored; UNAVAILABLE = the secret could not be read (never reported as "nothing to erase").
   */
  deriveForErasure(accountId: unknown): Promise<{ status: 'OK'; actor: ActorRef } | { status: 'NO_SECRET' | 'UNAVAILABLE' | 'INVALID_ACCOUNT' }>;
}

const ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;
const none = (state: ActorState): ActorResolution => Object.freeze({ state, authActor: NO_ACTOR, storedActor: NO_ACTOR, persistable: false });

export function createActorService(deps: { flags: IdentityFlags; installSecret: InstallActorSecretProvider | null }): ActorService {
  const stable = (accountId: string): ActorRef | null => {
    if (!deps.flags.identityPersistenceEnabled() || deps.installSecret === null) return null;
    try { return derivePseudonym(accountId, deps.installSecret.actorHmac()); } catch (e) { return null; }   // reported as the explicit state SECRET_UNAVAILABLE by resolve()
  };
  return Object.freeze({
    prepare: async (): Promise<void> => { if (!deps.flags.identityPersistenceEnabled() || deps.installSecret === null || typeof deps.installSecret.prepare !== 'function') return; try { await deps.installSecret.prepare(); } catch { /* reported as SECRET_UNAVAILABLE by resolve(): actorHmac() refuses until a prepare succeeded */ } },
    deriveForErasure: async (accountId: unknown) => {
      if (typeof accountId !== 'string' || accountId === 'unknown' || !ACCOUNT_INPUT.test(accountId)) return { status: 'INVALID_ACCOUNT' as const };
      const p = deps.installSecret; if (p === null) return { status: 'NO_SECRET' as const };
      try {
        if (typeof p.prepareExisting === 'function') { if (!(await p.prepareExisting())) return { status: 'NO_SECRET' as const }; }
        else if (typeof p.prepare === 'function') await p.prepare();
        return { status: 'OK' as const, actor: derivePseudonym(accountId, p.actorHmac()) };
      } catch { return { status: 'UNAVAILABLE' as const }; }
    },
    derive: (accountId: string): ActorRef => (typeof accountId === 'string' && ACCOUNT_INPUT.test(accountId) ? (stable(accountId) ?? NO_ACTOR) : NO_ACTOR),
    resolve: (accountId: unknown, ephemeral: ActorHmac): ActorResolution => {
      if (typeof accountId !== 'string' || accountId === 'unknown' || !ACCOUNT_INPUT.test(accountId)) return none('NO_VERIFIED_IDENTITY');
      const eph = derivePseudonym(accountId, ephemeral);
      if (!deps.flags.identityPersistenceEnabled()) return Object.freeze({ state: 'IDENTITY_PERSISTENCE_NOT_APPROVED' as const, authActor: eph, storedActor: NO_ACTOR, persistable: false });
      const s = stable(accountId);
      if (s === null) return Object.freeze({ state: 'SECRET_UNAVAILABLE' as const, authActor: eph, storedActor: NO_ACTOR, persistable: false });
      return Object.freeze({ state: 'PERSISTABLE' as const, authActor: s, storedActor: s, persistable: true });
    },
  });
}
