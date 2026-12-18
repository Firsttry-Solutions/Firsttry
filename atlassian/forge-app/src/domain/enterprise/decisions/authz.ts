/**
 * Authorisation inputs and segregation of duties for decisions, approvals, exceptions and remediation. Pure: no I/O, no ambient clock, no identity storage and
 * NO module-level state (no registry, no cache): everything is recomputed from the arguments on every call, so nothing survives between Forge invocations.
 *
 * A frozen or sealed object alone is not authorisation. A context exists only if `issueAuthContext` was called (by the trusted server-side authorisation layer)
 * with VERIFIED inputs: the tenant/installation id from the Forge context, the actor derived server-side, the administrator check result as a tri-state
 * (shared AdminCheck VERIFIED_ADMIN | NOT_ADMIN | CHECK_FAILED | MALFORMED: an administrator-only capability mints only for VERIFIED_ADMIN; a DELEGATED capability (shared
 * DELEGATED_CAPABILITY_ROLE) mints for a holder of its role slot, read from a stored assignment, without any administrator check), the role slots, the exact capability set, the invocation id and the issue time.
 * The context carries a SEAL: a keyed hash (injected `AuthSealer`, secret behind the interface, supplied per invocation) over the canonical form of ALL of those
 * fields, so:
 *   - PROVENANCE: a hand-built object or a seal made with another secret fails verification;
 *   - TENANT BINDING: the verifier states the expected tenant; another tenant's context is refused TENANT_MISMATCH;
 *   - ACTOR BINDING: changing the actor invalidates the seal (attribution cannot be moved to another actor);
 *   - CAPABILITY BINDING: the capability set is sealed, and authorize(capability) requires the capability to be in it (and the role slot for it);
 *   - REQUEST LIFETIME: the seal covers issuedAt and expiresAt (short lifetime, default 60 s, injected maximum); an expired context, a context from the future
 *     (clock regression) or one issued under a different invocation id is refused STALE_AUTHORITY even with a valid seal. A revoked administrator is modelled by
 *     lifetime and invocation: the next invocation issues a new context from a fresh check (DENIED/ERROR/MALFORMED mint nothing), and the old one is dead.
 * The actor comes from the context only; no request field carries an actor.
 *
 * Separation of duties is a pure function of ActorRefs. The SAME underlying actor is compared across ALL role slots of a context and every contributor in the
 * lineage (an actor occupying REVIEWER and APPROVER is one actor). An unattributed actor (NONE) proves no separation and is denied. The single-administrator
 * policy is an explicit opt-in configuration value and yields the permanent flag SINGLE_ADMIN, never SEPARATED.
 */
import { canonicalJson } from '../canonical';
import { isSameActor, parseActorRef, type ActorRef } from '../actorRef';
import {
  ADMIN_CHECKS, ADMIN_CHECK_DENIAL, AUTH_CONTEXT_DEFAULT_LIFETIME_MS, AUTH_CONTEXT_SEAL_DOMAIN, CAPABILITIES, DELEGATED_CAPABILITY_ROLE, SYSTEM_CAPABILITIES, SYSTEM_CONTEXT_SEAL_DOMAIN, type SystemCapability, type SystemContext, type AuthContext, type AuthContextIssueInputs, type AuthContextIssueResult, type AuthContextVerdict, type AuthDecision, type AuthDenialReason,
  type AuthSealer, type AuthVerifier, type Capability,
} from '../sharedContracts';
import { ROLE_SLOTS, isValidInstantMs, type RoleSlot, type SeparationFlag } from './constants';
import { SOD_MODES, type SodConfig } from '../policyDefaults';

/**
 * R66: the sealed-context TYPES and the administrator tri-state are the shared contract (sharedContracts: AuthContext, AuthSealer, AuthVerifier, AuthContextIssueInputs,
 * AuthContextIssueResult, AuthContextVerdict, AdminCheck). This module is the sealed IMPLEMENTATION of that contract; the names below are aliases, not second definitions.
 * The shared denial reasons STALE_AUTHORITY and UNKNOWN_CAPABILITY replaced the lane-local ones.
 */
export type { AuthContext, AuthSealer, AuthVerifier } from '../sharedContracts';
export type IssueInputs = AuthContextIssueInputs;
export type IssueResult = AuthContextIssueResult;
export type VerifyResult = AuthContextVerdict;
export type DecisionAuthReason = AuthDenialReason;
export type DecisionAuthDecision = AuthDecision;
/** Default lifetime of one context: shared contract constant. */
export const DEFAULT_AUTH_LIFETIME_MS = AUTH_CONTEXT_DEFAULT_LIFETIME_MS;

const SEAL_RE = /^[0-9a-f]{64}$/;
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const INVOCATION_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{7,127}$/;

const sealMessage = (c: Omit<AuthContext, 'seal'>): string => canonicalJson({
  domain: AUTH_CONTEXT_SEAL_DOMAIN, tenantId: c.tenantId, invocationId: c.invocationId, actor: { kind: c.actor.kind, ref: c.actor.ref }, roles: c.roles, capabilities: c.capabilities, issuedAtMs: c.issuedAtMs, expiresAtMs: c.expiresAtMs,
});
function computeSeal(sealer: AuthSealer, c: Omit<AuthContext, 'seal'>): string {
  if (!sealer || typeof sealer.seal !== 'function') throw new Error('AUTH_SEALER_MISSING');
  const out = sealer.seal(sealMessage(c));
  if (typeof out !== 'string' || !SEAL_RE.test(out)) throw new Error('AUTH_SEAL_INVALID');
  return out;
}
const sortedUnique = <T extends string>(a: readonly T[]): T[] => [...new Set(a)].sort() as T[];

/**
 * The only way to obtain an AuthContext. Programming errors (malformed ids, unknown role or capability, bad time or lifetime) throw fixed codes; a verified
 * administrator check that is not VERIFIED_ADMIN returns the matching denial and mints nothing.
 */
export function issueAuthContext(inputs: IssueInputs, sealer: AuthSealer, maxLifetimeMs: number = DEFAULT_AUTH_LIFETIME_MS): IssueResult {
  if (!inputs || typeof inputs !== 'object') throw new Error('AUTH_INPUT_INVALID');
  if (typeof inputs.tenantId !== 'string' || !TENANT_RE.test(inputs.tenantId)) throw new Error('AUTH_TENANT_INVALID');
  if (typeof inputs.invocationId !== 'string' || !INVOCATION_RE.test(inputs.invocationId)) throw new Error('AUTH_INVOCATION_INVALID');
  const a = parseActorRef(inputs.actor);
  if (!a.ok) throw new Error('AUTH_ACTOR_INVALID');
  if (!Array.isArray(inputs.roles) || inputs.roles.some(r => !ROLE_SLOTS.includes(r as RoleSlot))) throw new Error('AUTH_ROLE_INVALID');
  if (!Array.isArray(inputs.capabilities) || inputs.capabilities.some(c => !(CAPABILITIES as readonly string[]).includes(c))) throw new Error('AUTH_CAPABILITY_INVALID');
  if (!isValidInstantMs(inputs.issuedAtMs)) throw new Error('AUTH_TIME_INVALID');
  const life = inputs.lifetimeMs === undefined ? Math.min(DEFAULT_AUTH_LIFETIME_MS, maxLifetimeMs) : inputs.lifetimeMs;
  if (!Number.isInteger(maxLifetimeMs) || maxLifetimeMs < 1 || !Number.isInteger(life) || life < 1 || life > maxLifetimeMs) throw new Error('AUTH_LIFETIME_INVALID');
  if (!(ADMIN_CHECKS as readonly string[]).includes(inputs.adminCheck)) return { ok: false, reason: 'MALFORMED_PERMISSION_RESPONSE' };
  // R67: a context is minted for (a) a VERIFIED_ADMIN, or (b) a DELEGATE: every requested capability is a delegated one (DELEGATED_CAPABILITY_ROLE) whose role slot the caller
  // passes in `roles` (read from stored, verified assignments at issue time). An admin-only capability in the set always needs VERIFIED_ADMIN; for a delegate the administrator
  // check is irrelevant (it is not asked, and a failed one is not a verdict on the delegate). Nothing else mints: NOT_ADMIN, CHECK_FAILED and MALFORMED without a role-backed set mint nothing.
  const delegated = inputs.capabilities.length > 0 && (inputs.capabilities as Capability[]).every(c => { const need = DELEGATED_CAPABILITY_ROLE[c]; return need !== undefined && (inputs.roles as string[]).includes(need); });
  if (inputs.adminCheck !== 'VERIFIED_ADMIN' && !delegated) return { ok: false, reason: ADMIN_CHECK_DENIAL[inputs.adminCheck] as AuthDenialReason };   // a failed check is NOT reported as NOT_ADMIN
  if (a.value.kind !== 'PSEUDONYM') return { ok: false, reason: 'NO_IDENTITY' };
  const body = {
    tenantId: inputs.tenantId, invocationId: inputs.invocationId, actor: a.value, roles: Object.freeze(sortedUnique(inputs.roles as RoleSlot[])), capabilities: Object.freeze(sortedUnique(inputs.capabilities as Capability[])),
    issuedAtMs: inputs.issuedAtMs, expiresAtMs: inputs.issuedAtMs + life,
  };
  return { ok: true, context: Object.freeze({ ...body, seal: computeSeal(sealer, body) }) };
}

/** Role slot each capability needs: the ONE shared table (sharedContracts DELEGATED_CAPABILITY_ROLE). Capabilities not listed are administrator-only and are denied here. */
export const CAPABILITY_ROLE: Readonly<Partial<Record<Capability, RoleSlot>>> = DELEGATED_CAPABILITY_ROLE;


/** Verify provenance (seal), tenant, invocation and lifetime. Never trusts the context's own fields: they are re-parsed and the seal recomputed. */
export function verifyAuthContext(ctx: unknown, v: AuthVerifier, nowMs: number): VerifyResult {
  const no = (reason: DecisionAuthReason): VerifyResult => ({ valid: false, reason });
  if (!v || typeof v.tenantId !== 'string' || typeof v.invocationId !== 'string' || !v.sealer) throw new Error('AUTH_VERIFIER_INVALID');
  if (typeof ctx !== 'object' || ctx === null) return no('ROLE_NOT_ASSIGNED');
  const c = ctx as Record<string, unknown>;
  const a = parseActorRef(c.actor);
  const strs = (x: unknown): x is string[] => Array.isArray(x) && x.every(i => typeof i === 'string');
  if (!a.ok || !strs(c.roles) || !strs(c.capabilities) || c.roles.some(r => !ROLE_SLOTS.includes(r as RoleSlot)) || c.capabilities.some(k => !(CAPABILITIES as readonly string[]).includes(k))
    || typeof c.tenantId !== 'string' || typeof c.invocationId !== 'string' || !isValidInstantMs(c.issuedAtMs) || !isValidInstantMs(c.expiresAtMs) || typeof c.seal !== 'string' || !SEAL_RE.test(c.seal)) return no('ROLE_NOT_ASSIGNED');
  const body = { tenantId: c.tenantId, invocationId: c.invocationId, actor: a.value, roles: c.roles as RoleSlot[], capabilities: c.capabilities as Capability[], issuedAtMs: c.issuedAtMs as number, expiresAtMs: c.expiresAtMs as number };
  if (computeSeal(v.sealer, body) !== c.seal) return no('ROLE_NOT_ASSIGNED');
  if (body.tenantId !== v.tenantId) return no('TENANT_MISMATCH');
  const max = v.maxLifetimeMs ?? DEFAULT_AUTH_LIFETIME_MS;
  if (body.invocationId !== v.invocationId || !isValidInstantMs(nowMs) || nowMs < body.issuedAtMs || nowMs >= body.expiresAtMs || body.expiresAtMs - body.issuedAtMs > max) return no('STALE_AUTHORITY');
  if (a.value.kind !== 'PSEUDONYM') return no('NO_IDENTITY');
  return { valid: true, context: ctx as AuthContext };
}

export function authorize(ctx: unknown, capability: Capability, v: AuthVerifier, nowMs: number): DecisionAuthDecision {
  const deny = (reason: DecisionAuthReason): DecisionAuthDecision => ({ allow: false, capability: (CAPABILITIES as readonly string[]).includes(capability) ? capability : null, reason });
  if (!(CAPABILITIES as readonly string[]).includes(capability)) return deny('UNKNOWN_CAPABILITY');
  const ver = verifyAuthContext(ctx, v, nowMs);
  if (ver.valid === false) return deny(ver.reason as DecisionAuthReason);
  const c = ver.context as AuthContext;
  if (!c.capabilities.includes(capability)) return deny('ROLE_NOT_ASSIGNED');
  const need = CAPABILITY_ROLE[capability];
  return need && c.roles.includes(need) ? { allow: true, capability } : deny('ROLE_NOT_ASSIGNED');
}

/** R66: the SoD modes and the config shape are the shared policy defaults (policyDefaults.ts): SEPARATION_REQUIRED by default, single administrator only by explicit opt-in. */
export { SOD_MODES } from '../policyDefaults';
export type { SodConfig } from '../policyDefaults';
export type SeparationVerdict = { allow: true; separation: Exclude<SeparationFlag, 'NOT_APPLICABLE'>; reason?: undefined } | { allow: false; reason: AuthDenialReason; separation?: undefined };

/**
 * May `approver` approve work that `contributors` produced? `contributors` must be EVERY actor who recorded a decision in the lineage (not only the last), so an
 * approver who was the reviewer through an earlier record, or who holds several role slots, is not separated. Any unattributed party denies: separation that
 * cannot be shown is not claimed.
 */
export function evaluateSeparation(approver: ActorRef, contributors: readonly ActorRef[], cfg: SodConfig): SeparationVerdict {
  if (!cfg || !SOD_MODES.includes(cfg.mode)) return { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
  if (!approver || approver.kind !== 'PSEUDONYM' || !Array.isArray(contributors) || contributors.length === 0 || contributors.some(c => !c || c.kind !== 'PSEUDONYM')) return { allow: false, reason: 'NO_IDENTITY' };
  if (!contributors.some(c => isSameActor(approver, c))) return { allow: true, separation: 'SEPARATED' };
  return cfg.mode === 'SINGLE_ADMIN_ALLOWED' && cfg.explicitOptIn === true ? { allow: true, separation: 'SINGLE_ADMIN' } : { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
}

/** R77 FUTUREINT: the same verdict as evaluateSeparation, from the bounded contributor index answer (whether the approver is a contributor; whether any contributor exists). */
export function evaluateSeparationIndexed(approver: ActorRef, idx: { readonly approverIsContributor: boolean; readonly hasContributors: boolean }, cfg: SodConfig): SeparationVerdict {
  if (!cfg || !SOD_MODES.includes(cfg.mode)) return { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
  if (!approver || approver.kind !== 'PSEUDONYM' || !idx || idx.hasContributors !== true) return { allow: false, reason: 'NO_IDENTITY' };
  if (!idx.approverIsContributor) return { allow: true, separation: 'SEPARATED' };
  return cfg.mode === 'SINGLE_ADMIN_ALLOWED' && cfg.explicitOptIn === true ? { allow: true, separation: 'SINGLE_ADMIN' } : { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
}

// ---- SYSTEM authority (scheduled / asynchronous workers) --------------------------------------------------------------------------------------------------

const SYS_CAP_RE = SYSTEM_CAPABILITIES as readonly string[];
const sysMessage = (c: Omit<SystemContext, 'seal'>): string => canonicalJson({ domain: SYSTEM_CONTEXT_SEAL_DOMAIN, tenantId: c.tenantId, invocationId: c.invocationId, capabilities: c.capabilities, issuedAtMs: c.issuedAtMs, expiresAtMs: c.expiresAtMs });
function sysSeal(sealer: AuthSealer, c: Omit<SystemContext, 'seal'>): string {
  if (!sealer || typeof sealer.seal !== 'function') throw new Error('AUTH_SEALER_MISSING');
  const out = sealer.seal(sysMessage(c));
  if (typeof out !== 'string' || !SEAL_RE.test(out)) throw new Error('AUTH_SEAL_INVALID');
  return out;
}
/**
 * The only way to obtain a SystemContext: for a scheduled or asynchronous worker. It has no actor, no administrator check and no human capability; the tenant is the installation of
 * the invocation; the same per-invocation sealing, tenant, invocation and lifetime binding as a human context. It can never be passed where a human AuthContext is required (different
 * seal domain, different capability universe).
 */
export function issueSystemContext(inputs: { tenantId: string; invocationId: string; capabilities: readonly string[]; issuedAtMs: number; lifetimeMs?: number }, sealer: AuthSealer, maxLifetimeMs: number = DEFAULT_AUTH_LIFETIME_MS): SystemContext {
  if (!inputs || typeof inputs !== 'object') throw new Error('AUTH_INPUT_INVALID');
  if (typeof inputs.tenantId !== 'string' || !TENANT_RE.test(inputs.tenantId)) throw new Error('AUTH_TENANT_INVALID');
  if (typeof inputs.invocationId !== 'string' || !INVOCATION_RE.test(inputs.invocationId)) throw new Error('AUTH_INVOCATION_INVALID');
  if (!Array.isArray(inputs.capabilities) || inputs.capabilities.length === 0 || inputs.capabilities.some(c => !SYS_CAP_RE.includes(c))) throw new Error('AUTH_CAPABILITY_INVALID');
  if (!isValidInstantMs(inputs.issuedAtMs)) throw new Error('AUTH_TIME_INVALID');
  const life = inputs.lifetimeMs === undefined ? Math.min(DEFAULT_AUTH_LIFETIME_MS, maxLifetimeMs) : inputs.lifetimeMs;
  if (!Number.isInteger(maxLifetimeMs) || maxLifetimeMs < 1 || !Number.isInteger(life) || life < 1 || life > maxLifetimeMs) throw new Error('AUTH_LIFETIME_INVALID');
  const body = { tenantId: inputs.tenantId, invocationId: inputs.invocationId, capabilities: Object.freeze(sortedUnique(inputs.capabilities as SystemCapability[])), issuedAtMs: inputs.issuedAtMs, expiresAtMs: inputs.issuedAtMs + life };
  return Object.freeze({ ...body, seal: sysSeal(sealer, body) });
}
/** Decision for a system capability: provenance (seal), tenant, invocation, lifetime, then the sealed capability set. A human context is never accepted (it has no system seal). */
export function authorizeSystem(ctx: unknown, capability: SystemCapability, v: AuthVerifier, nowMs: number): { allow: true; capability: SystemCapability } | { allow: false; capability: SystemCapability | null; reason: AuthDenialReason } {
  const no = (reason: AuthDenialReason) => ({ allow: false as const, capability: SYS_CAP_RE.includes(capability) ? capability : null, reason });
  if (!SYS_CAP_RE.includes(capability)) return no('UNKNOWN_CAPABILITY');
  if (!v || typeof v.tenantId !== 'string' || typeof v.invocationId !== 'string' || !v.sealer) throw new Error('AUTH_VERIFIER_INVALID');
  if (typeof ctx !== 'object' || ctx === null) return no('ROLE_NOT_ASSIGNED');
  const c = ctx as Record<string, unknown>;
  if (!Array.isArray(c.capabilities) || c.capabilities.some(k => typeof k !== 'string' || !SYS_CAP_RE.includes(k)) || typeof c.tenantId !== 'string' || typeof c.invocationId !== 'string' || !isValidInstantMs(c.issuedAtMs) || !isValidInstantMs(c.expiresAtMs) || typeof c.seal !== 'string' || !SEAL_RE.test(c.seal)) return no('ROLE_NOT_ASSIGNED');
  const body = { tenantId: c.tenantId, invocationId: c.invocationId, capabilities: c.capabilities as SystemCapability[], issuedAtMs: c.issuedAtMs as number, expiresAtMs: c.expiresAtMs as number };
  if (sysSeal(v.sealer, body) !== c.seal) return no('ROLE_NOT_ASSIGNED');
  if (body.tenantId !== v.tenantId) return no('TENANT_MISMATCH');
  const max = v.maxLifetimeMs ?? DEFAULT_AUTH_LIFETIME_MS;
  if (body.invocationId !== v.invocationId || !isValidInstantMs(nowMs) || nowMs < body.issuedAtMs || nowMs >= body.expiresAtMs || body.expiresAtMs - body.issuedAtMs > max) return no('STALE_AUTHORITY');
  return body.capabilities.includes(capability) ? { allow: true, capability } : no('ROLE_NOT_ASSIGNED');
}
