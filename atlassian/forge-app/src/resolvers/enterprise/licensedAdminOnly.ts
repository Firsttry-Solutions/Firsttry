/**
 * `licensedAdminOnly` (R66): the licensed-capability enforcement wrapper for enterprise resolvers, as a PURE wrapper factory. It imports nothing from Forge, reads no
 * storage and holds no state: every dependency (the central decision, the audit sink) is injected, so the same code runs in tests and, later, behind
 * `resolver.define` in the registry.
 *
 * Contract (r63 3.2, CLAUDE.md "all protected actions enforce authorisation server-side"):
 *  - The wrapper is built for ONE capability whose base tier is PAID (CAPABILITY_TIER). Building it for a FREE capability throws at definition time: a free
 *    capability must never be given a licence gate by accident (and a paid one must never be defined without it).
 *  - Order inside the central decision (assurance/authorize.ts): identity, tenant, administrator, licence, separation of duties. The handler is called ONLY
 *    after an ALLOW. A denial is a value; the wrapper never throws and never calls the handler on a denial.
 *  - A failed or malformed administrator check (PERMISSION_CHECK_FAILED / MALFORMED_PERMISSION_RESPONSE) is NOT reported as "you are not an administrator": the
 *    envelope says the permission could not be established, is retryable, and carries no verdict (finding F06G; shared contract ADMIN_CHECK_IS_VERDICT).
 *  - A handler that throws becomes a customer-safe error envelope (same behaviour as the shipped `safeResolver`); a failing audit sink never changes the outcome
 *    of the call but is reported through `deps.onError` (never swallowed silently; without a hook an audit failure propagates).
 *  - FREE-floor capabilities keep the shipped `adminOnly` wrapper; this module only adds `createCapabilityGuard` for the registry's ADMIN class so the same
 *    envelope vocabulary is used.
 */
import { CAPABILITIES, type AuditEvent, type AuthDecision, type AuthDenialReason, type Capability } from '../../domain/enterprise/sharedContracts';
import { CAPABILITY_TIER, FEATURE_POLICY, type FeatureId, type Tier } from '../../domain/enterprise/capabilityTiers';
import type { Authority, GuardedDecision } from './authority';
import { LICENCE_DENIAL_TEXT, type LicenceDenialCode } from '../../domain/enterprise/licenceLapsePolicy';

/** The handler receives the request and, after an ALLOW from the runtime authoriser, the request-scoped authority (sealed context, verifier, attribution). */
export type ResolverHandler = (request: unknown, authority?: Authority) => Promise<unknown>;

export interface DenialEnvelope {
  readonly ok: false;
  readonly status: 'FORBIDDEN' | 'LICENSE_REQUIRED' | 'PERMISSION_CHECK_UNAVAILABLE' | 'UNKNOWN_CAPABILITY' | 'STALE_AUTHORITY' | 'SELF_APPROVAL_PROHIBITED';
  readonly reason: string;
  readonly debugCode: AuthDenialReason;
  /** True when the caller may simply try again (the permission could not be established); false for a verdict. */
  readonly retryable: boolean;
  /** Set only when the permission could not be established (finding F06G): the stable client-facing code for "try again", never a verdict. */
  readonly errorCode?: 'ADMIN_CHECK_UNAVAILABLE';
  /** What the person can do next (R68 UX): a plain sentence, never a permission decision. */
  readonly nextStep: string;
  /** R76d: why the licence refused (stale, expired, inactive, malformed, unknown, never licensed). Bounded code only; present for LICENSE_REQUIRED after the administrator check. */
  readonly licenceCode?: LicenceDenialCode;
  /** R76d: RETRY (licence status unavailable/unreadable/stale) or CHECK_SUBSCRIPTION (expired/inactive/required). Never an empty success. */
  readonly recoveryCode?: 'RETRY' | 'CHECK_SUBSCRIPTION';
}
export interface ErrorEnvelope { readonly ok: false; readonly status: 'ERROR'; readonly reason: string; readonly debugCode: string; readonly code?: string; readonly retryable?: boolean; readonly resumeAfterMs?: number }

export interface GuardDeps {
  /** The central decision (Lane 5 `authorize` bound to the inputs built from this request). May throw: a throw is converted to PERMISSION_CHECK_FAILED. */
  authorize(capability: Capability, request: unknown): Promise<AuthDecision | GuardedDecision>;
  /** Optional audit sink; receives one value per call. */
  audit?(event: { name: string; capability: Capability; decision: AuthDecision }): Promise<AuditEvent | void> | AuditEvent | void;
  /** Receives every failure that the wrapper converts into a value (decision threw, audit sink failed, handler threw): reported, never swallowed. The call outcome is the explicit envelope. */
  onError?(name: string, stage: 'AUTHORIZE' | 'AUDIT' | 'HANDLER', error: unknown): void;
}

/** Next step per reason (plain language; no permission is granted or implied by this text). */
const NEXT_STEP: Readonly<Record<AuthDenialReason, string>> = Object.freeze({
  NO_IDENTITY: 'Sign in to Jira as a Jira administrator, then open this page again.',
  NOT_ADMINISTRATOR: 'Ask a Jira administrator (Settings > User management) to open this page or to grant you the administrator permission.',
  PERMISSION_CHECK_FAILED: 'Reload the page and try again. If it keeps failing, check Atlassian status and then contact support.',
  MALFORMED_PERMISSION_RESPONSE: 'Reload the page and try again. If it keeps failing, contact support with the time of the attempt.',
  ROLE_NOT_ASSIGNED: 'Ask a Jira administrator to assign you the review role for this work.',
  SELF_APPROVAL_PROHIBITED: 'Ask a different authorised person to approve this item.',
  LICENSE_REQUIRED: 'An administrator can check the app subscription in Jira Settings > Apps > Manage apps.',
  TENANT_MISMATCH: 'Open the app from the Jira site where it is installed, as a Jira administrator.',
  UNKNOWN_CAPABILITY: 'Reload the page; if this action is still missing, contact support.',
  STALE_AUTHORITY: 'Reload the page and repeat the action.',
});
const MESSAGES: Readonly<Record<AuthDenialReason, { status: DenialEnvelope['status']; reason: string; retryable: boolean }>> = Object.freeze({
  NO_IDENTITY: { status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', retryable: false },
  NOT_ADMINISTRATOR: { status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', retryable: false },
  PERMISSION_CHECK_FAILED: { status: 'PERMISSION_CHECK_UNAVAILABLE', reason: 'Your permission could not be checked right now. Please try again.', retryable: true },
  MALFORMED_PERMISSION_RESPONSE: { status: 'PERMISSION_CHECK_UNAVAILABLE', reason: 'Your permission could not be checked right now. Please try again.', retryable: true },
  ROLE_NOT_ASSIGNED: { status: 'FORBIDDEN', reason: 'You do not hold the role this action requires.', retryable: false },
  SELF_APPROVAL_PROHIBITED: { status: 'SELF_APPROVAL_PROHIBITED', reason: 'This action needs a different person than the one who prepared the work.', retryable: false },
  LICENSE_REQUIRED: { status: 'LICENSE_REQUIRED', reason: 'This feature needs an active FirstTry subscription. Stored evidence, collection, export and deletion remain available.', retryable: false },
  TENANT_MISMATCH: { status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', retryable: false },
  UNKNOWN_CAPABILITY: { status: 'UNKNOWN_CAPABILITY', reason: 'This action is not available.', retryable: false },
  STALE_AUTHORITY: { status: 'STALE_AUTHORITY', reason: 'Your session authority expired. Please try again.', retryable: true },
});

/** The only mapping from a denial to the envelope a client sees. A reason outside the contract maps to the most conservative envelope (non-retryable FORBIDDEN). */
export function denialEnvelope(reason: AuthDenialReason): DenialEnvelope {
  const m = MESSAGES[reason] ?? MESSAGES.NOT_ADMINISTRATOR;
  const unavailable = reason === 'PERMISSION_CHECK_FAILED' || reason === 'MALFORMED_PERMISSION_RESPONSE';
  return Object.freeze({ ok: false as const, status: m.status, reason: m.reason, debugCode: MESSAGES[reason] ? reason : 'NOT_ADMINISTRATOR', retryable: m.retryable, nextStep: NEXT_STEP[MESSAGES[reason] ? reason : 'NOT_ADMINISTRATOR'], ...(unavailable ? { errorCode: 'ADMIN_CHECK_UNAVAILABLE' as const } : {}) });
}

const isCapability = (c: unknown): c is Capability => typeof c === 'string' && (CAPABILITIES as readonly string[]).includes(c);
/** A storage-read pause (this installation's per-minute read budget is used up) or a read refused as too large is a NAMED answer with the time to retry, never the generic error. Nothing was read or changed. */
export const storageReadEnvelope = (name: string, e: unknown): ErrorEnvelope | null => {
  const x = e as { code?: unknown; resumeAfterMs?: unknown; retryable?: unknown } | null;
  if (!x || typeof x !== 'object') return null;
  if (x.code === 'KV_READ_BUDGET' && typeof x.resumeAfterMs === 'number') return Object.freeze({ ok: false as const, status: 'ERROR' as const, reason: 'This installation has used its storage reads for the current minute. Please try again shortly; nothing was changed.', debugCode: `${name}_KV_READ_BUDGET`, code: 'KV_READ_BUDGET', retryable: true, resumeAfterMs: x.resumeAfterMs });
  if (typeof x.code === 'string' && /^(READ_UNITS_EXCEED_BUDGET|PRESENTATION_READ_TOO_LARGE|EXPORT_READ_TOO_LARGE|EVALUATION_READ_TOO_LARGE|FINAL_CHECK_TOO_LARGE)$/.test(x.code)) return Object.freeze({ ok: false as const, status: 'ERROR' as const, reason: 'This evidence is larger than one minute of storage reads allows, so it was not read. It is not lost.', debugCode: `${name}_${x.code}`, code: x.code, retryable: false });
  return null;
};
const errorEnvelope = (name: string): ErrorEnvelope => Object.freeze({ ok: false as const, status: 'ERROR' as const, reason: 'Service temporarily unavailable. Please try again.', debugCode: `${name}_ERR` });

/** Effective tier: a feature may only RAISE the tier of its capability (format-5 export, scheduled collection), never lower it. */
export function effectiveTier(capability: Capability, feature?: FeatureId): Tier {
  if (feature === undefined) return CAPABILITY_TIER[capability];
  const p = FEATURE_POLICY[feature];
  if (!p || p.capability !== capability) throw new Error(`GUARD_FEATURE_MISMATCH:${String(feature)}`);
  return p.tier === 'PAID' || CAPABILITY_TIER[capability] === 'PAID' ? 'PAID' : 'FREE';
}

function build(requiredTier: Tier, deps: GuardDeps) {
  if (!deps || typeof deps.authorize !== 'function') throw new Error('GUARD_DEPS_INVALID');
  return function guard(name: string, capability: Capability, handler: ResolverHandler, opts: { feature?: FeatureId } = {}): ResolverHandler {
    if (typeof name !== 'string' || name === '') throw new Error('GUARD_NAME_INVALID');
    if (!isCapability(capability)) throw new Error('GUARD_CAPABILITY_UNKNOWN');
    if (typeof handler !== 'function') throw new Error('GUARD_HANDLER_INVALID');
    const tier = effectiveTier(capability, opts.feature);
    if (tier !== requiredTier) throw new Error(`GUARD_TIER_MISMATCH:${capability}:${tier}`);
    return async (request: unknown): Promise<unknown> => {
      let decision: AuthDecision | GuardedDecision;
      try {
        decision = await deps.authorize(capability, request);
      } catch (e) {
        if (deps.onError) deps.onError(name, 'AUTHORIZE', e);
        decision = { allow: false, capability, reason: 'PERMISSION_CHECK_FAILED' };   // a failing decision is an explicit denial value, never an allow and never an exception to the client
      }
      if (deps.audit) {
        try { await deps.audit({ name, capability, decision }); } catch (e) { if (deps.onError) deps.onError(name, 'AUDIT', e); else throw e; }
      }
      if (!decision || typeof decision !== 'object' || decision.allow !== true) {
        const base = denialEnvelope(decision && typeof decision === 'object' && 'reason' in decision ? (decision.reason as AuthDenialReason) : 'NO_IDENTITY');
        const code = (decision as GuardedDecision | undefined)?.licenceCode;
        const t = base.status === 'LICENSE_REQUIRED' && typeof code === 'string' ? LICENCE_DENIAL_TEXT[code] : undefined;
        return t ? Object.freeze({ ...base, reason: t.reason, nextStep: t.nextStep, licenceCode: code as LicenceDenialCode, recoveryCode: t.recovery }) : base;
      }
      if (decision.capability !== capability) return denialEnvelope('ROLE_NOT_ASSIGNED');   // an allow for another capability is not an allow for this one
      const g = decision as GuardedDecision;
      if (g.refusal) return g.refusal;   // administrator-verified and licensed, but refused before the handler (for example identity persistence not approved): nothing ran
      try {
        return await handler(request, g.authority);
      } catch (e) {
        if (deps.onError) deps.onError(name, 'HANDLER', e);
        return storageReadEnvelope(name, e) ?? errorEnvelope(name);
      }
    };
  };
}

/** Wrapper for a PAID capability: administrator first, then the licence (both inside `deps.authorize`). */
export function createLicensedAdminOnly(deps: GuardDeps): (name: string, capability: Capability, handler: ResolverHandler, opts?: { feature?: FeatureId }) => ResolverHandler {
  return build('PAID', deps);
}
/** Wrapper for a FREE-floor capability of an enterprise module (administrator only; never licence-gated). */
export function createCapabilityGuard(deps: GuardDeps): (name: string, capability: Capability, handler: ResolverHandler, opts?: { feature?: FeatureId }) => ResolverHandler {
  return build('FREE', deps);
}
