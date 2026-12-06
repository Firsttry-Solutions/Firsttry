/**
 * Authorisation inputs and segregation of duties for decisions, approvals, exceptions and remediation. Pure: no I/O, no ambient clock, no identity storage and
 * NO module-level state (no registry, no cache): everything is recomputed from the arguments on every call, so nothing survives between Forge invocations.
 *
 * A frozen or sealed object alone is not authorisation. A context exists only if `issueAuthContext` was called (by the trusted server-side authorisation layer)
 * with VERIFIED inputs: the tenant/installation id from the Forge context, the actor derived server-side, the administrator check result as a tri-state
 * (GRANTED | DENIED | ERROR | MALFORMED: only GRANTED mints a context), the role slots, the exact capability set, the invocation id and the issue time.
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
import { CAPABILITIES, type AuthDecision, type AuthDenialReason, type Capability } from '../sharedContracts';
import { ROLE_SLOTS, isValidInstantMs, type RoleSlot, type SeparationFlag } from './constants';

/** Keyed hash provider (for example HMAC-SHA256 hex under a per-installation secret), supplied by the caller per invocation. Deterministic per secret and message. */
export interface AuthSealer { seal(message: string): string }
export type AdminCheckResult = 'GRANTED' | 'DENIED' | 'ERROR' | 'MALFORMED';
export const ADMIN_CHECK_RESULTS: readonly AdminCheckResult[] = ['GRANTED', 'DENIED', 'ERROR', 'MALFORMED'];

/** Denial reasons not yet in sharedContracts (the integration owner is adding them there). Defined locally as an adapter constant; widen AuthDecision when they land. */
export const LOCAL_DENIAL_REASONS = ['STALE_AUTHORITY', 'UNKNOWN_CAPABILITY'] as const;
export type LocalDenialReason = typeof LOCAL_DENIAL_REASONS[number];
export type DecisionAuthReason = AuthDenialReason | LocalDenialReason;
export type DecisionAuthDecision = { allow: true; capability: Capability; reason?: undefined } | { allow: false; capability: Capability | null; reason: DecisionAuthReason };

/** Default and ceiling for the lifetime of one context: a context is for one short request, not a session. */
export const DEFAULT_AUTH_LIFETIME_MS = 60_000;

export interface AuthContext {
  readonly tenantId: string; readonly invocationId: string; readonly actor: ActorRef; readonly roles: readonly RoleSlot[]; readonly capabilities: readonly Capability[];
  readonly issuedAtMs: number; readonly expiresAtMs: number; readonly seal: string;
}
/** Everything the verifier knows from its own request context: never read from the context being verified. */
export interface AuthVerifier { readonly sealer: AuthSealer; readonly tenantId: string; readonly invocationId: string; readonly maxLifetimeMs?: number }
export interface IssueInputs {
  tenantId: string; invocationId: string; actor: ActorRef; adminCheck: AdminCheckResult; roles: readonly string[]; capabilities: readonly string[]; issuedAtMs: number; lifetimeMs?: number;
}
export type IssueResult = { ok: true; context: AuthContext; reason?: undefined } | { ok: false; reason: AuthDenialReason; context?: undefined };

const SEAL_RE = /^[0-9a-f]{64}$/;
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const INVOCATION_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{7,127}$/;

const sealMessage = (c: Omit<AuthContext, 'seal'>): string => canonicalJson({
  domain: 'ft-authctx:v2', tenantId: c.tenantId, invocationId: c.invocationId, actor: { kind: c.actor.kind, ref: c.actor.ref }, roles: c.roles, capabilities: c.capabilities, issuedAtMs: c.issuedAtMs, expiresAtMs: c.expiresAtMs,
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
 * administrator check that is not GRANTED returns the matching denial and mints nothing.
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
  if (!ADMIN_CHECK_RESULTS.includes(inputs.adminCheck)) return { ok: false, reason: 'MALFORMED_PERMISSION_RESPONSE' };
  if (inputs.adminCheck === 'DENIED') return { ok: false, reason: 'NOT_ADMINISTRATOR' };
  if (inputs.adminCheck === 'ERROR') return { ok: false, reason: 'PERMISSION_CHECK_FAILED' };
  if (inputs.adminCheck === 'MALFORMED') return { ok: false, reason: 'MALFORMED_PERMISSION_RESPONSE' };
  if (a.value.kind !== 'PSEUDONYM') return { ok: false, reason: 'NO_IDENTITY' };
  const body = {
    tenantId: inputs.tenantId, invocationId: inputs.invocationId, actor: a.value, roles: Object.freeze(sortedUnique(inputs.roles as RoleSlot[])), capabilities: Object.freeze(sortedUnique(inputs.capabilities as Capability[])),
    issuedAtMs: inputs.issuedAtMs, expiresAtMs: inputs.issuedAtMs + life,
  };
  return { ok: true, context: Object.freeze({ ...body, seal: computeSeal(sealer, body) }) };
}

/** Role slot each capability needs. Capabilities not listed are not owned by this lane and are denied. */
export const CAPABILITY_ROLE: Readonly<Partial<Record<Capability, RoleSlot>>> = Object.freeze({
  REVIEW: 'REVIEWER', APPROVE: 'APPROVER', MANAGE_EXCEPTIONS: 'EXCEPTION_MANAGER', MANAGE_REMEDIATION: 'REMEDIATION_MANAGER',
});

export type VerifyResult = { valid: true; context: AuthContext; reason?: undefined } | { valid: false; reason: DecisionAuthReason; context?: undefined };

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
  if (capability === 'VIEW_AUDIT_HISTORY') return c.roles.length > 0 ? { allow: true, capability } : deny('ROLE_NOT_ASSIGNED');
  const need = CAPABILITY_ROLE[capability];
  return need && c.roles.includes(need) ? { allow: true, capability } : deny('ROLE_NOT_ASSIGNED');
}

export const SOD_MODES = ['SEPARATION_REQUIRED', 'SINGLE_ADMIN_ALLOWED'] as const;
export interface SodConfig { readonly mode: typeof SOD_MODES[number] }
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
  return cfg.mode === 'SINGLE_ADMIN_ALLOWED' ? { allow: true, separation: 'SINGLE_ADMIN' } : { allow: false, reason: 'SELF_APPROVAL_PROHIBITED' };
}
