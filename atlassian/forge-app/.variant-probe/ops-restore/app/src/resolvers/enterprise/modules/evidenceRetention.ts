/**
 * evidenceRetentionModule (R77): the customer-visible, configurable retention of RAW EVIDENCE (default 90 days, unchanged).
 *
 *  ft_evidenceRetention_v1  {action:'GET'}                       the stored setting, the ENFORCED value, the offered options, and the shared coverage statements (evidence, point-in-time history per cadence, the platform audit log)
 *                           {action:'PREVIEW', days}             the verdict for a request (ENFORCEABLE / UNSATISFIABLE with the truthful value), change class, privacy consequences; nothing written
 *                           {action:'SET', days, expectedSeq, acknowledgeProjectedCost?, acknowledgePrivacy?}   applies it. REDUCTION: every licence state, nothing to acknowledge. INCREASE: entitlement + both acknowledgements.
 *
 * Applies to evidence written AFTER the change (existing records keep the TTL they were written with and expire on their own schedule; a reduction does not delete anything early: use delete / erase for that).
 * Class ADMIN on the free-floor capability DELETE_EVIDENCE; the change is MANDATORY-audited by the registry hook (GET / PREVIEW record nothing).
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { EVIDENCE_OPTIONS, HISTORY_INDEX_MAX, classifyEvidenceChange, evaluateEvidenceOption, evidenceCoverage, historicalCoverage, PLATFORM_JIRA_AUDIT_LOG, type EvidenceRetentionRecord } from '../../../domain/enterprise/evidenceRetention';
import { evidenceRawDays, EVIDENCE_DEFAULT_DAYS, EVIDENCE_MAX_DAYS } from '../../../domain/enterprise/evidenceTtl';
import { claimText, type RetentionCoverage } from '../../../domain/enterprise/retentionCoverage';
import { paidFeaturesAllowed } from '../../../domain/enterprise/entitlement';
import { licenceRefusalFields } from '../../../domain/enterprise/licenceLapsePolicy';
import { FREQUENCIES } from '../../../domain/enterprise/collection/scheduling';

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const ok = (call: EnterpriseCall, data: unknown) => ({ ok: true as const, data, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() });
const bad = (call: EnterpriseCall, code: string, message: string, extra: Json = {}) => ({ ok: false as const, code, message, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), ...extra });
const DAY_MS = 86_400_000;
export const PRIVACY_CONSEQUENCES: readonly string[] = Object.freeze([
  'Raw evidence snapshots hold pseudonymised access data and may contain names that Jira administrators typed into groups and projects. A longer window keeps that data longer.',
  'Person erasure and free-text redaction work on records, not on raw snapshots: until a snapshot expires, only "delete all stored evidence" removes names from it.',
  'The change applies to evidence collected after it; evidence already stored keeps the expiry it was written with.',
]);
/** Point-in-time coverage per documented collection cadence, from the ENFORCED window (a statement, not a promise: cadence and gaps are the installation\'s). */
const coverageTable = (days: number): Array<{ cadence: string; cadenceDays: number; coverage: RetentionCoverage; text: string }> =>
  Object.entries(FREQUENCIES).map(([name, ms]) => { const c = historicalCoverage({ configuredDays: days, cadenceDays: ms / DAY_MS, gapDays: null }); return { cadence: name, cadenceDays: ms / DAY_MS, coverage: c, text: claimText(c) }; });

export function createEvidenceRetentionModule(): EnterpriseResolverModule {
  const view = async (call: EnterpriseCall) => {
    let rec: EvidenceRetentionRecord | null = null; let readable = true;
    try { rec = call.deps.evidenceRetention ? await call.deps.evidenceRetention.read() : { seq: 0, days: EVIDENCE_DEFAULT_DAYS, changedAtUtc: null }; } catch (e) { readable = false; void e; }
    const enforced = evidenceRawDays(); const ev = evidenceCoverage(enforced);
    return { settings: { days: rec ? rec.days : EVIDENCE_DEFAULT_DAYS }, seq: rec ? rec.seq : 0, changedAtUtc: rec ? rec.changedAtUtc : null, settingReadable: readable, enforcedDays: enforced,
      options: { offered: EVIDENCE_OPTIONS, default: EVIDENCE_DEFAULT_DAYS, platformCeilingDays: EVIDENCE_MAX_DAYS, requestMaxDays: 730, historyIndexMax: HISTORY_INDEX_MAX },
      coverage: { evidence: ev, evidenceText: claimText(ev), historical: coverageTable(enforced), platformAuditLog: PLATFORM_JIRA_AUDIT_LOG, platformAuditLogText: claimText(PLATFORM_JIRA_AUDIT_LOG) },
      appliesTo: 'EVIDENCE_COLLECTED_AFTER_THE_CHANGE', privacy: PRIVACY_CONSEQUENCES };
  };
  async function handler(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request); const action = p.action;
    const allowed = action === 'GET' ? ['action'] : action === 'PREVIEW' ? ['action', 'days'] : action === 'SET' ? ['action', 'days', 'expectedSeq', 'acknowledgeProjectedCost', 'acknowledgePrivacy'] : null;
    if (!allowed || Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'INVALID_INPUT', 'Unsupported request.');
    const v = await view(call);
    if (action === 'GET') return ok(call, v);
    const verdict = evaluateEvidenceOption(p.days);
    if (verdict.status === 'INVALID') return bad(call, 'DAYS_INVALID', `Choose one of ${EVIDENCE_OPTIONS.join(', ')} days.`, { reason: verdict.reason });
    if (verdict.status === 'UNSATISFIABLE') {   // the truthful value, computed: never clipped silently, never advertised
      const t = evidenceCoverage(verdict.truthfulDays);
      return bad(call, 'RETENTION_UNSATISFIABLE', `${verdict.requestedDays} days cannot be kept: the platform stores a record for at most ${verdict.truthfulDays} days. ${claimText(t)}`, { requestedDays: verdict.requestedDays, truthful: t, reason: verdict.reason });
    }
    const change = classifyEvidenceChange(v.settings.days, verdict.days);
    const proposal = { days: verdict.days, change, needsEntitlement: change === 'INCREASE', needsCostAcknowledgement: change === 'INCREASE', needsPrivacyAcknowledgement: change === 'INCREASE',
      meteringChange: 'NONE (reads and writes per collection do not depend on how long data is kept; stored bytes at rest grow, and no stored-GB price is published)', historical: coverageTable(verdict.days), privacy: PRIVACY_CONSEQUENCES };
    if (action === 'PREVIEW') return ok(call, { ...v, proposal });
    const store = call.deps.evidenceRetention; if (!store) return bad(call, 'RETENTION_STORE_UNAVAILABLE', 'The retention setting cannot be stored in this deployment. Nothing was changed.');
    if (!v.settingReadable) return bad(call, 'SETTING_UNREADABLE', `The stored setting could not be read. The default (${EVIDENCE_DEFAULT_DAYS} days) is enforced; try again shortly.`, { retryable: true });
    if (!Number.isInteger(p.expectedSeq) || p.expectedSeq !== v.seq) return bad(call, 'STALE_VIEW', 'The setting changed since you opened it. Reload and review it again.', { status: 'CONFLICT', headVersion: v.seq });
    if (change === 'UNCHANGED') return ok(call, { status: 'UNCHANGED', ...v });
    if (change === 'INCREASE') {   // a reduction never reaches these checks (every licence state, nothing to acknowledge)
      if (!call.authz || !paidFeaturesAllowed({ state: call.authz.entitlement } as never)) return bad(call, 'INCREASE_NEEDS_ENTITLEMENT', 'Keeping evidence longer needs an active licence or trial. You can always reduce it.', { status: 'LICENSE_REQUIRED', ...licenceRefusalFields(call.authz?.licenceCode) });
      if (p.acknowledgeProjectedCost !== true) return bad(call, 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT', 'Review the projected storage and confirm it.', { proposal });
      if (p.acknowledgePrivacy !== true) return bad(call, 'INCREASE_NEEDS_PRIVACY_ACKNOWLEDGEMENT', 'Keeping evidence longer keeps pseudonymised access data and administrator-typed names longer. Read the consequences and confirm.', { privacy: PRIVACY_CONSEQUENCES });
    }
    const next: EvidenceRetentionRecord = { seq: v.seq + 1, days: verdict.days, changedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() };
    let cas; try { cas = await store.compareAndSet(v.seq, next); } catch (e) { void e; return bad(call, 'SETTING_UNREADABLE', 'The stored setting could not be read. Nothing was changed.', { retryable: true }); }
    if (!cas.ok) return bad(call, 'STALE_VIEW', 'The setting changed since you opened it. Reload and review it again.', { status: 'CONFLICT', headVersion: cas.current.seq });
    return ok(call, { status: 'APPLIED', change, ...(await view(call)), seq: next.seq, enforcedAfterNextInvocation: verdict.days });
  }
  const cls = { class: 'ADMIN' as const, capability: 'DELETE_EVIDENCE' as const };
  return { name: 'evidence-retention', resolvers: { ft_evidenceRetention_v1: handler }, classification: { ft_evidenceRetention_v1: cls } };
}
export const evidenceRetentionModule: EnterpriseResolverModule = createEvidenceRetentionModule();
