/**
 * Authorisation inputs and segregation of duties for decisions, approvals, exceptions and remediation. Pure: no I/O, no clock, no identity storage.
 *
 *  - `AuthContext` is built ONLY by `issueAuthContext` (the central authorisation layer calls it after it verified the caller server-side). The issued object is
 *    frozen, its role list is a copy, and it carries a SEAL: a keyed hash over the canonical (actor, roles) computed by an injected `AuthSealer` (the secret lives
 *    behind that interface, never here). This module holds NO module-level state (no registry, no cache): validity is recomputed from the context and the sealer
 *    on every call, so nothing survives between invocations and two tenants with different sealers cannot use each other's contexts. A plain object, a copy
 *    with altered roles or actor, or a lookalike without a valid seal is NOT an AuthContext: `authorize` denies it.
 *  - The actor comes from the context only; no request field carries an actor.
 *  - Separation of duties is a pure function of ActorRefs. Two actors are compared with `isSameActor`; an unattributed actor (NONE) proves no separation and is
 *    denied. The single-administrator policy is an explicit configuration value and yields the permanent flag SINGLE_ADMIN, never SEPARATED.
 */
import { canonicalJson } from '../canonical';
import { isSameActor, parseActorRef, type ActorRef } from '../actorRef';
import type { AuthDecision, AuthDenialReason, Capability } from '../sharedContracts';
import { ROLE_SLOTS, type RoleSlot, type SeparationFlag } from './constants';

/** Keyed hash provider (for example HMAC-SHA256 hex under a per-installation secret). Must be deterministic for a given secret and message. */
export interface AuthSealer { seal(message: string): string }
export interface AuthContext { readonly actor: ActorRef; readonly roles: readonly RoleSlot[]; readonly seal: string }

const SEAL_RE = /^[0-9a-f]{64}$/;
const sealMessage = (actor: ActorRef, roles: readonly string[]): string => canonicalJson({ domain: 'ft-authctx:v1', actor: { kind: actor.kind, ref: actor.ref }, roles });
function computeSeal(sealer: AuthSealer, actor: ActorRef, roles: readonly string[]): string {
  if (!sealer || typeof sealer.seal !== 'function') throw new Error('AUTH_SEALER_MISSING');
  const out = sealer.seal(sealMessage(actor, roles));
  if (typeof out !== 'string' || !SEAL_RE.test(out)) throw new Error('AUTH_SEAL_INVALID');
  return out;
}

export function issueAuthContext(actor: ActorRef, roles: readonly string[], sealer: AuthSealer): AuthContext {
  const a = parseActorRef(actor);
  if (!a.ok) throw new Error('AUTH_ACTOR_INVALID');
  if (!Array.isArray(roles) || roles.some(r => !ROLE_SLOTS.includes(r as RoleSlot))) throw new Error('AUTH_ROLE_INVALID');
  const sorted = Object.freeze([...new Set(roles as RoleSlot[])].sort());
  return Object.freeze({ actor: a.value, roles: sorted, seal: computeSeal(sealer, a.value, sorted) });
}

/** True only for a context whose seal verifies under `sealer`. Recomputed on every call; the context's own fields are re-parsed, never trusted. */
export function isIssuedAuthContext(ctx: unknown, sealer: AuthSealer): ctx is AuthContext {
  if (typeof ctx !== 'object' || ctx === null) return false;
  const c = ctx as { actor?: unknown; roles?: unknown; seal?: unknown };
  const a = parseActorRef(c.actor);
  if (!a.ok || !Array.isArray(c.roles) || c.roles.some(r => !ROLE_SLOTS.includes(r as RoleSlot)) || typeof c.seal !== 'string' || !SEAL_RE.test(c.seal)) return false;
  return computeSeal(sealer, a.value, c.roles as string[]) === c.seal;
}

/** Role slot each capability needs. Capabilities not listed are not owned by this lane and are denied. */
export const CAPABILITY_ROLE: Readonly<Partial<Record<Capability, RoleSlot>>> = Object.freeze({
  REVIEW: 'REVIEWER', APPROVE: 'APPROVER', MANAGE_EXCEPTIONS: 'EXCEPTION_MANAGER', MANAGE_REMEDIATION: 'REMEDIATION_MANAGER',
});

export function authorize(ctx: unknown, capability: Capability, sealer: AuthSealer): AuthDecision {
  const deny = (reason: AuthDenialReason): AuthDecision => ({ allow: false, capability, reason });
  if (!isIssuedAuthContext(ctx, sealer)) return deny('ROLE_NOT_ASSIGNED');
  if (ctx.actor.kind !== 'PSEUDONYM') return deny('NO_IDENTITY');
  if (capability === 'VIEW_AUDIT_HISTORY') return ctx.roles.length > 0 ? { allow: true, capability } : deny('ROLE_NOT_ASSIGNED');
  const need = CAPABILITY_ROLE[capability];
  return need && ctx.roles.includes(need) ? { allow: true, capability } : deny('ROLE_NOT_ASSIGNED');
}

export const SOD_MODES = ['SEPARATION_REQUIRED', 'SINGLE_ADMIN_ALLOWED'] as const;
export interface SodConfig { readonly mode: typeof SOD_MODES[number] }
export type SeparationVerdict = { allow: true; separation: Exclude<SeparationFlag, 'NOT_APPLICABLE'>; reason?: undefined } | { allow: false; reason: AuthDenialReason; separation?: undefined };

/**
 * May `approver` approve work that `contributors` produced? `contributors` must be EVERY actor who recorded a decision in the lineage (not only the last), so an
 * approver who was the reviewer through an earlier record is not separated. Any unattributed party denies: separation that cannot be shown is not claimed.
 */
export function evaluateSeparation(approver: ActorRef, contributors: readonly ActorRef[], cfg: SodConfig): SeparationVerdict {
  if (!cfg || !SOD_MODES.includes(cfg.mode)) return { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
  if (!approver || approver.kind !== 'PSEUDONYM' || !Array.isArray(contributors) || contributors.length === 0 || contributors.some(c => !c || c.kind !== 'PSEUDONYM')) return { allow: false, reason: 'NO_IDENTITY' };
  if (!contributors.some(c => isSameActor(approver, c))) return { allow: true, separation: 'SEPARATED' };
  return cfg.mode === 'SINGLE_ADMIN_ALLOWED' ? { allow: true, separation: 'SINGLE_ADMIN' } : { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
}
