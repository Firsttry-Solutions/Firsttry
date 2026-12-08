/**
 * privacyModule (R76 continuation B): the administrator entry points of IDENTITY ERASURE. Registered through the enterprise registry (modules.ts); every call passes the shared guard first
 * (verified administrator from the server-side context, tenant, central decision). All five keys are class ADMIN on the FREE-floor capability DELETE_EVIDENCE with attribution NONE: privacy is
 * independent of the paid entitlement and of the identity-persistence switch (an expired licence, a lapsed trial or flag OFF never blocks an erasure).
 *
 *  ft_privacyEraseList_v1      {}                                         actor list: opaque selector, label "Actor N", isYou, counts per location. Never a pseudonym, account id or name.
 *  ft_privacyErasePreview_v1   {target:'SELF'|'LISTED'|'ALL', selector?}   counts per location + single-use confirmation token (10 min, bound to the administrator)
 *  ft_privacyEraseConfirm_v1   {confirmationToken, typedConfirmation:'ERASE'}   opens the job (one at a time per installation) and runs a bounded step; replay is idempotent
 *  ft_privacyEraseContinue_v1  {}                                         resumes the open job (lease + compare-and-set); returns the receipt when verification closes it
 *  ft_privacyEraseStatus_v1    {}                                         job / confirmation state, counts only
 * The target is NEVER typed identity: SELF is derived server-side from the trusted context, LISTED is an opaque selector re-resolved server-side, ALL needs no identity. No handler reads an account
 * id or pseudonym from the payload. Receipt: counts only, returned in the response, not stored.
 */
import { randomBytes } from 'node:crypto';
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { createActorLinkStore } from '../../../infra/enterprise/actorLinkStore';
import { confirmErasure, continueErasure, erasureStatus, listActors, previewErasure, type ErasurePorts, type SelfResolution } from '../../../infra/enterprise/identityErasureService';
import { SELECTOR_RE, TARGET_KINDS, type TargetKind } from '../../../domain/enterprise/identityErasure';

export interface PrivacyRuntime extends ErasurePorts { self(request: unknown): Promise<SelfResolution>; adminId(request: unknown): string | null }
export interface PrivacyPorts { runtime(call: EnterpriseCall): PrivacyRuntime }

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const noExtra = (p: Json, allowed: readonly string[]): string[] => Object.keys(p).filter((k) => !allowed.includes(k));
const ctxAccount = (request: unknown): string | null => {
  const c = request && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  const a = c && typeof c === 'object' ? (c as { accountId?: unknown }).accountId : undefined;
  return typeof a === 'string' && a !== 'unknown' && a.length > 0 ? a : null;
};
const ok = (call: EnterpriseCall, data: unknown) => ({ ok: true as const, data, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() });
const bad = (call: EnterpriseCall, code: string, message: string, extra: Json = {}) => ({ ok: false as const, code, message, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), ...extra });

export function createPrivacyModule(ports?: PrivacyPorts): EnterpriseResolverModule {
  const runtimeOf = (call: EnterpriseCall): PrivacyRuntime => {
    if (ports) return ports.runtime(call);
    const d = call.deps;
    if (!d.governance) throw new Error('ENTERPRISE_ADAPTER_NOT_WIRED:governance');
    return {
      store: d.governance, kv: d.kv, links: createActorLinkStore(d.kv), clock: d.clock, ...(d.roles ? { roles: d.roles } : {}), ...(d.auditors ? { auditors: d.auditors } : {}), random: (n) => Uint8Array.from(randomBytes(n)),
      adminId: ctxAccount,
      self: async (request) => { const a = ctxAccount(request); if (a === null || !d.actors.deriveForErasure) return { status: 'UNAVAILABLE' }; const r = await d.actors.deriveForErasure(a); return r.status === 'OK' ? (r.actor.kind === 'PSEUDONYM' ? { status: 'OK', ref: r.actor.ref } : { status: 'UNAVAILABLE' }) : { status: r.status }; },
    };
  };
  const fromService = (call: EnterpriseCall, r: { ok: boolean } & Json) => (r.ok ? ok(call, r) : bad(call, String(r.code), String(r.message), r.retryable ? { retryable: true } : {}));

  async function list(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    const rt = runtimeOf(call); return fromService(call, await listActors(rt, await rt.self(request)) as never);
  }
  async function preview(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['target', 'selector']).length > 0 || !(TARGET_KINDS as readonly string[]).includes(p.target as string)) return bad(call, 'INVALID_INPUT', 'target must be SELF, LISTED or ALL.');
    if ((p.target === 'LISTED') !== (p.selector !== undefined) || (p.selector !== undefined && (typeof p.selector !== 'string' || !SELECTOR_RE.test(p.selector)))) return bad(call, 'INVALID_INPUT', 'A selector from the list is required for LISTED, and only for LISTED.');
    const rt = runtimeOf(call); const adminId = rt.adminId(request); if (adminId === null) return bad(call, 'NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.');
    return fromService(call, await previewErasure(rt, { adminId, target: p.target as TargetKind, ...(p.selector !== undefined ? { selector: p.selector as string } : {}), self: await rt.self(request) }) as never);
  }
  async function confirm(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['confirmationToken', 'typedConfirmation']).length > 0) return bad(call, 'INVALID_INPUT', 'Unsupported request.');
    const rt = runtimeOf(call); const adminId = rt.adminId(request); if (adminId === null) return bad(call, 'NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.');
    return fromService(call, await confirmErasure(rt, { adminId, token: p.confirmationToken, typed: p.typedConfirmation, self: await rt.self(request) }) as never);
  }
  async function cont(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    return fromService(call, await continueErasure(runtimeOf(call)) as never);
  }
  async function status(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    return fromService(call, await erasureStatus(runtimeOf(call)) as never);
  }
  const cls = { class: 'ADMIN' as const, capability: 'DELETE_EVIDENCE' as const };
  return {
    name: 'privacy',
    resolvers: { ft_privacyEraseList_v1: list, ft_privacyErasePreview_v1: preview, ft_privacyEraseConfirm_v1: confirm, ft_privacyEraseContinue_v1: cont, ft_privacyEraseStatus_v1: status },
    classification: { ft_privacyEraseList_v1: cls, ft_privacyErasePreview_v1: cls, ft_privacyEraseConfirm_v1: cls, ft_privacyEraseContinue_v1: cls, ft_privacyEraseStatus_v1: cls },
  };
}
export const privacyModule: EnterpriseResolverModule = createPrivacyModule();
