/**
 * auditRetentionModule (R76 AUDIT3): the customer-visible, configurable retention of the persisted audit trail.
 *
 *  ft_auditRetention_v1  {action:'GET'}                                       the settings, bounds, the COMPUTED effective retention, drops, projection, truncation warning and projected cost
 *                        {action:'PREVIEW', ttlDays, cap}                     what a proposal would cost and whether it is a reduction or an increase (no change)
 *                        {action:'SET', ttlDays, cap, acknowledgeProjectedCost?, expectedSeq}   applies it. REDUCTIONS are always allowed (any licence state, nothing to acknowledge); an INCREASE needs a valid
 *                                                                           entitlement AND acknowledgeProjectedCost:true (the bounded operating-cost control). Compare-and-set on seq: a stale view is refused.
 *
 * Class ADMIN on the FREE-floor capability DELETE_EVIDENCE (deleting history is a privacy-preserving act and must never be paywalled); the entitlement test for an increase is done HERE from the central decision's
 * entitlement state. The mutation is MANDATORY-audited by the registry hook (AUDIT_RETENTION_CHANGED; GET and PREVIEW record nothing). A reduction takes effect at once for up to AUDIT_TRIM_ROUNDS * AUDIT_TRIM_BATCH
 * events (the maintenance step does the rest) and the dropped counters, head truncation flag and the warning make it visible; nothing is silently kept longer or shorter than stated.
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { AUDIT_TTL_REQUEST_MAX_DAYS, projectEffective, AUDIT_CAP_MAX, AUDIT_CAP_MIN, AUDIT_RETENTION_DEFAULTS, AUDIT_TTL_MAX_DAYS, AUDIT_TTL_MIN_DAYS, classifyChange, projectCost, validateRetentionSettings, type AuditRetentionRecord } from '../../../domain/enterprise/auditRetention';
import { paidFeaturesAllowed } from '../../../domain/enterprise/entitlement';
import { licenceRefusalFields } from '../../../domain/enterprise/licenceLapsePolicy';
import { readRetentionSettings } from '../../../infra/enterprise/auditRetentionStore';
import { normalizeInstallation } from '../../../domain/enterprise/assurance/authorize';

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const ok = (call: EnterpriseCall, data: unknown) => ({ ok: true as const, data, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() });
const bad = (call: EnterpriseCall, code: string, message: string, extra: Json = {}) => ({ ok: false as const, code, message, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), ...extra });
const BOUNDS = Object.freeze({ ttlDaysMin: AUDIT_TTL_MIN_DAYS, ttlDaysMax: AUDIT_TTL_MAX_DAYS, capMin: AUDIT_CAP_MIN, capMax: AUDIT_CAP_MAX, defaults: AUDIT_RETENTION_DEFAULTS });
const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  INVALID_INPUT: 'Unsupported request.', SETTINGS_INVALID: 'Enter whole numbers for the age limit (days) and the event cap.',
  TTL_OUT_OF_RANGE: `The age limit must be between ${AUDIT_TTL_MIN_DAYS} and ${AUDIT_TTL_MAX_DAYS} days.`, CAP_OUT_OF_RANGE: `The event cap must be between ${AUDIT_CAP_MIN} and ${AUDIT_CAP_MAX} events.`,
  RETENTION_STORE_UNAVAILABLE: 'The retention setting cannot be stored in this deployment. Nothing was changed.', AUDIT_TRAIL_UNAVAILABLE: 'The audit trail cannot be read. Try again shortly.',
  INCREASE_NEEDS_ENTITLEMENT: 'Raising the retention needs an active licence or trial. You can always reduce it.', INCREASE_NEEDS_COST_ACKNOWLEDGEMENT: 'Raising the retention stores and trims more data. Review the projected cost and confirm it.',
  STALE_VIEW: 'The setting changed since you opened it. Reload and review it again.', SETTING_UNREADABLE: 'The stored setting could not be read. The defaults are being enforced; try again shortly.',
});

export function createAuditRetentionModule(): EnterpriseResolverModule {
  async function current(call: EnterpriseCall) {
    const store = call.deps.auditRetention; const r = await readRetentionSettings(store);
    const status = call.deps.audit ? await call.deps.audit.retentionStatus() : null;
    return { r, status };
  }
  async function handler(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request); const action = p.action;
    const allowed = action === 'GET' ? ['action'] : action === 'PREVIEW' ? ['action', 'ttlDays', 'cap'] : action === 'SET' ? ['action', 'ttlDays', 'cap', 'acknowledgeProjectedCost', 'expectedSeq'] : null;
    if (!allowed || Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'INVALID_INPUT', MESSAGES.INVALID_INPUT);
    if (!call.deps.audit) return bad(call, 'AUDIT_TRAIL_UNAVAILABLE', MESSAGES.AUDIT_TRAIL_UNAVAILABLE);
    const { r, status } = await current(call);
    if (status === null || 'status' in status) return bad(call, 'AUDIT_TRAIL_UNAVAILABLE', MESSAGES.AUDIT_TRAIL_UNAVAILABLE, { retryable: true });
    const view = { settings: r.settings, seq: r.seq, changedAtUtc: r.changedAtUtc, settingReadable: r.readable, bounds: BOUNDS, retention: status };
    if (action === 'GET') return ok(call, view);
    if (Number.isInteger(p.ttlDays) && (p.ttlDays as number) > AUDIT_TTL_MAX_DAYS && (p.ttlDays as number) <= AUDIT_TTL_REQUEST_MAX_DAYS && Number.isInteger(p.cap)) {   // R77: unsatisfiable, refused WITH the truthful computed value
      const capOk = validateRetentionSettings({ ttlDays: AUDIT_TTL_MAX_DAYS, cap: p.cap }); const truth = projectEffective(capOk.ok ? capOk.value : r.settings, status.eventsPerDay);
      return bad(call, 'RETENTION_UNSATISFIABLE', `${p.ttlDays} days cannot be kept: the platform stores a record for at most ${AUDIT_TTL_MAX_DAYS} days. With these settings the audit log would be kept ${truth.isUpperBound ? 'at most ' : 'about '}${truth.effectiveDays} days.`, { requestedTtlDays: p.ttlDays, truthful: truth });
    }
    const v = validateRetentionSettings({ ttlDays: p.ttlDays, cap: p.cap });
    if (v.ok === false) return bad(call, v.code, MESSAGES[v.code]);
    const change = classifyChange(r.settings, v.value);
    const cost = projectCost(v.value, status.eventsPerDay);
    if (action === 'PREVIEW') return ok(call, { ...view, proposal: { settings: v.value, change, cost, needsEntitlement: change === 'INCREASE', needsCostAcknowledgement: change === 'INCREASE', projected: projectEffective(v.value, status.eventsPerDay) } });
    // SET
    const store = call.deps.auditRetention; if (!store) return bad(call, 'RETENTION_STORE_UNAVAILABLE', MESSAGES.RETENTION_STORE_UNAVAILABLE);
    if (!r.readable) return bad(call, 'SETTING_UNREADABLE', MESSAGES.SETTING_UNREADABLE, { retryable: true });
    if (!Number.isInteger(p.expectedSeq) || p.expectedSeq !== r.seq) return bad(call, 'STALE_VIEW', MESSAGES.STALE_VIEW, { status: 'CONFLICT', headVersion: r.seq });
    if (change === 'UNCHANGED') return ok(call, { status: 'UNCHANGED', ...view });
    if (change === 'INCREASE') {   // a reduction never reaches these checks: it is allowed in every licence state, with nothing to acknowledge
      if (!call.authz || !paidFeaturesAllowed({ state: call.authz.entitlement } as never)) return bad(call, 'INCREASE_NEEDS_ENTITLEMENT', MESSAGES.INCREASE_NEEDS_ENTITLEMENT, { status: 'LICENSE_REQUIRED', cost, ...licenceRefusalFields(call.authz?.licenceCode) });
      if (p.acknowledgeProjectedCost !== true) return bad(call, 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT', MESSAGES.INCREASE_NEEDS_COST_ACKNOWLEDGEMENT, { cost });
    }
    const next: AuditRetentionRecord = { seq: r.seq + 1, ttlDays: v.value.ttlDays, cap: v.value.cap, changedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() };
    let cas; try { cas = await store.compareAndSet(r.seq, next); } catch { return bad(call, 'SETTING_UNREADABLE', MESSAGES.SETTING_UNREADABLE, { retryable: true }); }
    if (!cas.ok) return bad(call, 'STALE_VIEW', MESSAGES.STALE_VIEW, { status: 'CONFLICT', headVersion: cas.current.seq });
    // a reduction is enforced now, bounded (the maintenance step finishes it); no audit event is emitted by the trim (the change itself is audited by the hook)
    const tenant = call.auth ? normalizeInstallation(call.auth.tenantId) ?? call.auth.tenantId : null;
    let trim: 'APPLIED_NOW' | 'DEFERRED_TO_MAINTENANCE' = 'DEFERRED_TO_MAINTENANCE';   // stated, never assumed: the maintenance step finishes whatever this bounded run leaves
    if (change === 'REDUCTION' && tenant) { try { const rec = await call.deps.audit.reconcile(tenant); trim = rec.failed === 0 ? 'APPLIED_NOW' : 'DEFERRED_TO_MAINTENANCE'; } catch (e) { trim = 'DEFERRED_TO_MAINTENANCE'; void e; } }
    const after = await call.deps.audit.retentionStatus();
    return ok(call, { status: 'APPLIED', change, settings: v.value, seq: next.seq, changedAtUtc: next.changedAtUtc, bounds: BOUNDS, retention: 'status' in after ? status : after, cost, projected: projectEffective(v.value, status.eventsPerDay), ...(change === 'REDUCTION' ? { trim } : {}) });
  }
  const cls = { class: 'ADMIN' as const, capability: 'DELETE_EVIDENCE' as const };
  return { name: 'audit-retention', resolvers: { ft_auditRetention_v1: handler }, classification: { ft_auditRetention_v1: cls } };
}
export const auditRetentionModule: EnterpriseResolverModule = createAuditRetentionModule();
