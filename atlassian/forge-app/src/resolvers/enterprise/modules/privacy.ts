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
 *  ft_privacyFreeText_v1       {action:'SCAN', cursor?} | {action:'REDACT', scope:'FLAGGED'|'ALL_TEXT', typedConfirmation:'REDACT', cursor?}   free text inside hashed records: pattern scan (read) and certified redaction with the content-hash cascade (R76 PRIV4); REDACT is MANDATORY-audited without attribution
 *  ft_identityConsentGet_v1    {}                                         the customer's identity-persistence consent: effective state, reason, the consent TEXT (purpose, consequences, safeguards) and its hash
 *  ft_identityConsentSet_v1    {action:'ENABLE'|'DISABLE', ...}           ENABLE needs the text hash, purpose + consequence acknowledgements and the typed word ENABLE; DISABLE needs nothing and is never refused
 *                                                                         (R76 IDENT: default OFF, licence never sets it, any licence state may disable, audited, no identity stored in the record)
 * The target is NEVER typed identity: SELF is derived server-side from the trusted context, LISTED is an opaque selector re-resolved server-side, ALL needs no identity. No handler reads an account
 * id or pseudonym from the payload. Receipt: counts only, returned in the response, not stored.
 */
import { randomBytes } from 'node:crypto';
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { createActorLinkStore } from '../../../infra/enterprise/actorLinkStore';
import { confirmErasure, continueErasure, erasureStatus, listActors, previewErasure, type ErasurePorts, type SelfResolution } from '../../../infra/enterprise/identityErasureService';
import { SELECTOR_RE, TARGET_KINDS, type TargetKind } from '../../../domain/enterprise/identityErasure';
import { CONSENT_CONFIRM_WORD, CONSENT_TEXT, CONSENT_TEXT_HASH, CONSENT_TEXT_VERSION, effectiveConsent, planConsentChange, type ConsentRequest, type IdentityConsentRecord } from '../../../domain/enterprise/identityConsent';
import { readConsentSafe } from '../../../infra/enterprise/identityConsentStore';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { redactAckNotes } from '../../../infra/enterprise/ackNoteRedaction';
import { redactFreeText, type RedactionPorts, type RunCursor } from '../../../infra/enterprise/freeTextRedactionService';
import { DISCOVERY_START, planFreeTextErasure, scanFreeText, type DiscoveryCursor } from '../../../infra/enterprise/freeTextDiscovery';
import type { RedactionScope } from '../../../domain/enterprise/freeTextRedaction';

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

import { normalizeInstallation } from '../../../domain/enterprise/assurance/authorize';
/** The installation id of the request context, the SAME derivation the campaign module uses for its attribution scope (cloudId and installContext must agree). */
const installationOf = (request: unknown): string | null => {
  const c = request && typeof request === 'object' ? (request as { context?: { cloudId?: unknown; installContext?: unknown } }).context : undefined;
  const given = c && typeof c === 'object' ? [c.cloudId, c.installContext].filter((x) => x !== undefined).map(normalizeInstallation) : [];
  return given.length > 0 && given.every((x) => x !== null && x === given[0]) ? given[0] : null;
};
export function createPrivacyModule(ports?: PrivacyPorts): EnterpriseResolverModule {
  const runtimeOf = (call: EnterpriseCall, request?: unknown): PrivacyRuntime => {
    if (ports) return ports.runtime(call);
    const d = call.deps;
    if (!d.governance) throw new Error('ENTERPRISE_ADAPTER_NOT_WIRED:governance');
    return {
      store: d.governance, kv: d.kv, links: createActorLinkStore(d.kv), clock: d.clock, ...(d.roles ? { roles: d.roles } : {}), ...(d.auditors ? { auditors: d.auditors } : {}), ...(d.audit && call.auth ? { audit: { store: d.audit, tenantId: call.auth.tenantId } } : {}), random: (n) => Uint8Array.from(randomBytes(n)),
      ...(d.identityExtras ? d.identityExtras(installationOf(request)) : {}),
      adminId: ctxAccount,
      self: async (request) => { const a = ctxAccount(request); if (a === null || !d.actors.deriveForErasure) return { status: 'UNAVAILABLE' }; const r = await d.actors.deriveForErasure(a); return r.status === 'OK' ? (r.actor.kind === 'PSEUDONYM' ? { status: 'OK', ref: r.actor.ref } : { status: 'UNAVAILABLE' }) : { status: r.status }; },
    };
  };
  const fromService = (call: EnterpriseCall, r: { ok: boolean } & Json) => (r.ok ? ok(call, r) : bad(call, String(r.code), String(r.message), r.retryable ? { retryable: true } : {}));

  async function list(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    const rt = runtimeOf(call, request); return fromService(call, await listActors(rt, await rt.self(request)) as never);
  }
  async function preview(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['target', 'selector']).length > 0 || !(TARGET_KINDS as readonly string[]).includes(p.target as string)) return bad(call, 'INVALID_INPUT', 'target must be SELF, LISTED or ALL.');
    if ((p.target === 'LISTED') !== (p.selector !== undefined) || (p.selector !== undefined && (typeof p.selector !== 'string' || !SELECTOR_RE.test(p.selector)))) return bad(call, 'INVALID_INPUT', 'A selector from the list is required for LISTED, and only for LISTED.');
    const rt = runtimeOf(call, request); const adminId = rt.adminId(request); if (adminId === null) return bad(call, 'NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.');
    return fromService(call, await previewErasure(rt, { adminId, target: p.target as TargetKind, ...(p.selector !== undefined ? { selector: p.selector as string } : {}), self: await rt.self(request) }) as never);
  }
  async function confirm(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['confirmationToken', 'typedConfirmation']).length > 0) return bad(call, 'INVALID_INPUT', 'Unsupported request.');
    const rt = runtimeOf(call, request); const adminId = rt.adminId(request); if (adminId === null) return bad(call, 'NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.');
    return fromService(call, await confirmErasure(rt, { adminId, token: p.confirmationToken, typed: p.typedConfirmation, self: await rt.self(request) }) as never);
  }
  async function cont(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    return fromService(call, await continueErasure(runtimeOf(call, request)) as never);
  }
  async function status(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    return fromService(call, await erasureStatus(runtimeOf(call, request)) as never);
  }
  // ---- free text inside hashed records (R76 PRIV4): scan (read) and certified redaction (mutation), same administrator + FREE-floor class as the erasure keys ----------------------------------------------
  const FT_CONFIRM_WORD = 'REDACT';
  const cursorOf = (v: unknown, shape: 'scan' | 'run'): DiscoveryCursor | RunCursor | null | 'INVALID' => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) return 'INVALID';
    const o = v as { familyIndex?: unknown; listCursor?: unknown }; const keys = Object.keys(o).sort().join(',');
    if (o.listCursor !== null && (typeof o.listCursor !== 'string' || o.listCursor.length > 512)) return 'INVALID';
    if (shape === 'run') return keys === 'listCursor' ? { listCursor: o.listCursor as string | null } : 'INVALID';
    return keys === 'familyIndex,listCursor' && Number.isInteger(o.familyIndex) && (o.familyIndex as number) >= 0 && (o.familyIndex as number) <= 5 ? { familyIndex: o.familyIndex as number, listCursor: o.listCursor as string | null } : 'INVALID';
  };
  async function freeText(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['action', 'scope', 'cursor', 'typedConfirmation']).length > 0 || (p.action !== 'SCAN' && p.action !== 'REDACT')) return bad(call, 'INVALID_INPUT', 'action must be SCAN or REDACT.');
    const rt = runtimeOf(call, request);
    if (p.action === 'SCAN') {
      if (p.scope !== undefined || p.typedConfirmation !== undefined) return bad(call, 'INVALID_INPUT', 'SCAN takes only an optional cursor.');
      const c = cursorOf(p.cursor, 'scan'); if (c === 'INVALID') return bad(call, 'INVALID_INPUT', 'The cursor is not valid.');
      const rep = await scanFreeText({ store: rt.store, kv: rt.kv as never }, (c as DiscoveryCursor | null) ?? DISCOVERY_START);
      return ok(call, { ...rep, plan: planFreeTextErasure(rep), redactionAvailable: true, confirmWord: FT_CONFIRM_WORD });
    }
    if (p.scope !== 'FLAGGED' && p.scope !== 'ALL_TEXT') return bad(call, 'INVALID_INPUT', 'scope must be FLAGGED or ALL_TEXT.');
    if (p.typedConfirmation !== FT_CONFIRM_WORD) return bad(call, 'CONFIRMATION_REQUIRED', `Type ${FT_CONFIRM_WORD} to confirm. Nothing was changed.`);
    const c = cursorOf(p.cursor, 'run'); if (c === 'INVALID') return bad(call, 'INVALID_INPUT', 'The cursor is not valid.');
    const full = rt.kv as RedactionPorts['kv'];
    if (typeof full.get !== 'function' || typeof full.set !== 'function') return bad(call, 'REDACTION_STORE_UNAVAILABLE', 'Free-text redaction is not available in this deployment. Nothing was changed.');
    const ports: RedactionPorts = { store: rt.store, kv: full, nowMs: () => rt.clock.nowMs(), signer: rt.transform ? rt.transform.signer : async () => null };
    const rep = await redactFreeText(ports, { scope: p.scope as RedactionScope, cursor: c as RunCursor | null });
    // R77 A10: the drift-acknowledgement notes are redacted in place by the same action (same scope words); the report names them separately
    const ackNotes = await redactAckNotes(full, new Date(rt.clock.nowMs()).toISOString(), { mode: p.scope as RedactionScope });
    return ok(call, { ...rep, ackNotes });
  }
  // ---- identity-persistence consent (R76 IDENT) --------------------------------------------------------------------------------------------------------
  const CONSENT_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
    ACTION_INVALID: 'Choose ENABLE or DISABLE.', CONSENT_TEXT_MISMATCH: 'The consent text changed or was not the one shown. Reload and read it again; nothing was changed.',
    PURPOSE_NOT_ACKNOWLEDGED: 'Confirm that you have read the purpose. Nothing was changed.', CONSEQUENCES_NOT_ACKNOWLEDGED: 'Confirm that you have read the consequences. Nothing was changed.',
    CONFIRMATION_REQUIRED: `Type ${CONSENT_CONFIRM_WORD} to confirm. Nothing was changed.`, CONSENT_STORE_UNAVAILABLE: 'The consent setting cannot be stored in this deployment, so it stays OFF.',
    CONSENT_STATE_UNREADABLE: 'The stored consent setting could not be read, so it is treated as OFF. Try again shortly.', CONCURRENT_OPERATION: 'The setting was changed at the same moment. Reload and review it again.',
  });
  const consentView = (call: EnterpriseCall, rec: IdentityConsentRecord | null) => {
    const eff = effectiveConsent(rec);
    return { enabled: eff.enabled, reason: eff.reason, seq: rec?.seq ?? 0, changedAtUtc: rec && rec.changedAtMs > 0 ? new Date(rec.changedAtMs).toISOString() : null,
      textVersion: CONSENT_TEXT_VERSION, textHash: CONSENT_TEXT_HASH, consentedTextVersion: rec?.textVersion ?? null, text: CONSENT_TEXT, confirmWord: CONSENT_CONFIRM_WORD,
      licenceIndependent: true, pilotFlagOn: call.deps.actors.legacyEnabled?.() === true };
  };
  const consentAudit = (call: EnterpriseCall, kind: string, outcome: AuditEvent['outcome'], reason: string, seq: number): AuditEvent => {
    const occurredAtUtc = new Date(call.deps.clock.nowMs()).toISOString(); const body = { kind, occurredAtUtc, outcome, reason, seq };
    const e: AuditEvent = { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor: NO_ACTOR, capability: 'DELETE_EVIDENCE', outcome, subjectRef: null, evidenceContentHash: null, reasonCode: reason };
    console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));
    return e;
  };
  async function consentGet(request: unknown, call: EnterpriseCall) {
    if (noExtra(payloadOf(request), []).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    return ok(call, consentView(call, await readConsentSafe(call.deps.identityConsent)));
  }
  async function consentSet(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['action', 'acknowledgedTextHash', 'acknowledgePurpose', 'acknowledgeConsequences', 'typedConfirmation']).length > 0) return bad(call, 'INVALID_INPUT', 'Unsupported request.');
    const store = call.deps.identityConsent;
    if (!store) return bad(call, 'CONSENT_STORE_UNAVAILABLE', CONSENT_MESSAGES.CONSENT_STORE_UNAVAILABLE);
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = await readConsentSafe(store);
      if (cur === null) return bad(call, 'CONSENT_STATE_UNREADABLE', CONSENT_MESSAGES.CONSENT_STATE_UNREADABLE, { retryable: true });
      const plan = planConsentChange(cur, p as unknown as ConsentRequest, call.deps.clock.nowMs());
      if (plan.status === 'REFUSED') { const audit = consentAudit(call, 'IDENTITY_CONSENT_REFUSED', 'DENIED', plan.code, cur.seq); return bad(call, plan.code, CONSENT_MESSAGES[plan.code] ?? plan.code, { auditEventId: audit.eventId }); }
      if (plan.status === 'UNCHANGED') return ok(call, { status: 'UNCHANGED', ...consentView(call, plan.record) });
      let cas; try { cas = await store.compareAndSet(cur.seq, plan.record); } catch { return bad(call, 'CONSENT_STATE_UNREADABLE', CONSENT_MESSAGES.CONSENT_STATE_UNREADABLE, { retryable: true }); }
      if (!cas.ok) continue;   // lost the race: re-read and re-plan (an identical change already applied becomes UNCHANGED)
      const audit = consentAudit(call, plan.auditKind, 'ALLOWED', plan.record.state, plan.record.seq);
      return ok(call, { status: 'APPLIED', ...consentView(call, plan.record), auditEventIds: [audit.eventId] });
    }
    return bad(call, 'CONCURRENT_OPERATION', CONSENT_MESSAGES.CONCURRENT_OPERATION, { retryable: true });
  }
  const cls = { class: 'ADMIN' as const, capability: 'DELETE_EVIDENCE' as const };
  return {
    name: 'privacy',
    resolvers: { ft_privacyEraseList_v1: list, ft_privacyErasePreview_v1: preview, ft_privacyEraseConfirm_v1: confirm, ft_privacyEraseContinue_v1: cont, ft_privacyEraseStatus_v1: status, ft_identityConsentGet_v1: consentGet, ft_identityConsentSet_v1: consentSet, ft_privacyFreeText_v1: freeText },
    classification: { ft_privacyEraseList_v1: cls, ft_privacyErasePreview_v1: cls, ft_privacyEraseConfirm_v1: cls, ft_privacyEraseContinue_v1: cls, ft_privacyEraseStatus_v1: cls, ft_identityConsentGet_v1: cls, ft_identityConsentSet_v1: cls, ft_privacyFreeText_v1: cls },
  };
}
export const privacyModule: EnterpriseResolverModule = createPrivacyModule();
