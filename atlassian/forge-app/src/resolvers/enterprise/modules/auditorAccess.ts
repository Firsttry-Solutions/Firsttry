/**
 * Delegated auditor access module (G20, R76). Design and platform constraints: docs/enterprise/G20_DELEGATED_AUDITOR_ACCESS.md.
 *
 *   ADMINISTRATOR keys (class ADMIN: a verified Jira administrator, the existing guard; an auditor can never call them)
 *     ft_auditorGrant_v1       EXPORT_EVIDENCE  grant read-only auditor access to ONE Atlassian account: evidence classes, optional campaigns, optional export, REQUIRED expiry (max 90 days)
 *     ft_auditorRevoke_v1      EXPORT_EVIDENCE  revoke a grant by id (allowed in every licence state and when the feature switch is OFF: it only reduces access)
 *     ft_auditorGrantList_v1   VIEW_EVIDENCE    every grant of this installation (ids, scope, expiry, state); no identity
 *   AUDITOR keys (audience GRANTED_AUDITOR: NO Jira administrator needed; every call re-reads the grant: auditorGuard.ts)
 *     ft_auditorMyAccess_v1    own live grants          ft_auditorSnapshots_v1   SNAPSHOTS         risk list from stored snapshots
 *     ft_auditorPacks_v1       PACKS  pack inventory    ft_auditorAudit_v1       AUDIT_HISTORY     audit-history list
 *     ft_auditorDecisions_v1   AUDIT_HISTORY (campaign-restrictable)                               ft_auditorRemediation_v1 REMEDIATION_HISTORY
 *     ft_auditorExportOpen_v1 / ft_auditorExportPage_v1   PACKS + explicit export permission
 * The read and export handlers are the EXISTING reporting handlers (same DTOs, same export protocol) invoked with a deps object whose authorisation is the grant: only the capabilities the
 * grant's classes map to are allowed (VIEW_EVIDENCE is NEVER allowed, so the remediation-history section of a pack is exported as the viewer-scoped subset, which is empty until a viewer-authorised
 * Jira read is wired). Nothing here starts collection, analysis, a campaign or a remediation history; nothing reads the licence (free floor).
 */
import type { AuditEvent, AuthDecision, Capability } from '../../../domain/enterprise/sharedContracts';
import { planAuditorGrant, planAuditorRevoke, type AuditorGrantEntry, type AuditorEvidenceClass } from '../../../domain/enterprise/auditorGrants';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { GOVERNANCE_RESOLVERS } from '../../../domain/enterprise/reporting/wire';
import type { EnterpriseCall, EnterpriseDeps, EnterpriseHandler, EnterpriseKeyClassification, EnterpriseResolverModule } from '../registry';
import { AUDITOR_DISABLED, auditorEvent, auditorRefusalOf, emitAuditorEvent } from '../auditorGuard';
import { createReportingModule, defaultReportingPorts, type ReportingModulePorts } from './reporting';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json | null => { const p = plain(r) ? (r as { payload?: unknown }).payload : undefined; return p === undefined || p === null ? {} : plain(p); };
const ENVELOPE = new Set(['uiReqId', 'correlationId', 'ui_req_id', 'correlation_id']);
const only = (p: Json, allowed: readonly string[]): boolean => Object.keys(p).every((k) => allowed.includes(k) || ENVELOPE.has(k));
const iso = (ms: number): string => new Date(ms).toISOString();
const bad = (call: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, status: 'REQUEST_INVALID' as const, code, message: code, reason: code, debugCode: code, reasons, retryable: false, generatedAtUtc: iso(call.deps.clock.nowMs()) });
const ACCOUNT = /^[A-Za-z0-9:_.-]{1,128}$/;
const EXPIRY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const status = (e: AuditorGrantEntry, nowMs: number): 'REVOKED' | 'EXPIRED' | 'SCHEDULED' | 'ACTIVE' => (e.revokedAtMs !== null ? 'REVOKED' : nowMs >= e.expiresAtMs ? 'EXPIRED' : nowMs < e.grantedAtMs ? 'SCHEDULED' : 'ACTIVE');
const view = (e: AuditorGrantEntry, nowMs: number) => ({
  grantId: e.grantId, state: status(e, nowMs), classes: [...e.classes], campaigns: [...e.campaigns], exportAllowed: e.exportAllowed,
  grantedAtUtc: iso(e.grantedAtMs), expiresAtUtc: iso(e.expiresAtMs), revokedAtUtc: e.revokedAtMs === null ? null : iso(e.revokedAtMs),
});

/** deps whose authorisation IS the grant: exactly the listed capabilities are allowed (never VIEW_EVIDENCE, never a paid capability), and the EXPORT_PACK_V5 feature only for an export grant. */
function grantDeps(deps: EnterpriseDeps, allow: readonly Capability[], exportOk: boolean): EnterpriseDeps {
  const decide = (capability: Capability): AuthDecision => (allow.includes(capability) ? { allow: true, capability } : { allow: false, capability, reason: 'ROLE_NOT_ASSIGNED' });
  return {
    ...deps,
    authorize: async (capability) => decide(capability) as never,
    authorizeFeature: async (feature) => (exportOk && feature === 'EXPORT_PACK_V5' ? decide('EXPORT_EVIDENCE') : { allow: false, capability: 'EXPORT_EVIDENCE', reason: 'ROLE_NOT_ASSIGNED' }) as never,
  };
}

export function createAuditorAccessModule(): EnterpriseResolverModule {
  // The EXISTING reporting handlers, constructed over ports that audit every export and that mark the exporter as a delegate (viewer-scoped remediation subset).
  const reporting = createReportingModule((deps): ReportingModulePorts => ({
    ...defaultReportingPorts(deps),
    remediationHistory: { delegation: true },
    onAudit: (event: AuditEvent) => { emitAuditorEvent({ ...event, kind: 'AUDITOR_EXPORT_RESPONSE' }); },
  }));
  const inner = (key: string): EnterpriseHandler => reporting.resolvers[key];
  const through = (key: string, allow: readonly Capability[], exportOk = false): EnterpriseHandler => async (request, call) => {
    if (!call.auditor) return AUDITOR_DISABLED;
    return inner(key)(request, { ...call, deps: grantDeps(call.deps, allow, exportOk) });
  };

  // ---- administrator keys ---------------------------------------------------------------------------------------------------------------------------
  const grant: EnterpriseHandler = async (request, call) => {
    const d = call.deps;
    if (!d.auditorAccessEnabled || d.auditorAccessEnabled() !== true) return AUDITOR_DISABLED;
    const p = payloadOf(request);
    if (!p || !only(p, ['requestId', 'accountId', 'classes', 'campaigns', 'exportAllowed', 'expiresAtUtc'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    if (typeof p.accountId !== 'string' || !ACCOUNT.test(p.accountId)) return bad(call, 'REQUEST_INVALID', ['ACCOUNT_INVALID']);
    if (typeof p.expiresAtUtc !== 'string' || !EXPIRY.test(p.expiresAtUtc) || Number.isNaN(Date.parse(p.expiresAtUtc))) return bad(call, 'REQUEST_INVALID', ['EXPIRY_INVALID']);
    if (!d.auditors) return bad(call, 'AUDITOR_STORE_UNAVAILABLE');
    if (!call.attribution || !call.attribution.persistable || !call.auth) return { ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED', retryable: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED', reason: 'Recording who holds auditor access needs identity recording to be enabled for this installation. No change was made.' };
    const by = call.attribution.storedActor; const tenantId = call.auth.tenantId;
    const target = d.actors.derive(p.accountId);
    for (let attempt = 0; attempt < 3; attempt++) {
      const ledger = await d.auditors.read(); const now = d.clock.nowMs();
      const plan = planAuditorGrant(ledger, { requestId: p.requestId, actor: target, classes: p.classes, campaigns: p.campaigns, exportAllowed: p.exportAllowed, expiresAtMs: Date.parse(p.expiresAtUtc), tenantId }, by, now);
      if (plan.status === 'REFUSED') { emitAuditorEvent(auditorEvent(d, 'AUDITOR_GRANT_REFUSED', call.key, 'DENIED', by, plan.code, null)); return bad(call, 'REQUEST_REFUSED', [plan.code]); }
      if (plan.status === 'REPLAY') return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { status: 'REPLAY', grant: view(plan.entry, now) } };
      const cas = await d.auditors.compareAndSet(ledger.version, plan.ledger);
      if (cas.ok === false) continue;   // lost the race: re-read and re-plan (an identical request already applied becomes a REPLAY)
      const ev = auditorEvent(d, 'AUDITOR_GRANT_CREATED', call.key, 'ALLOWED', by, plan.entry.exportAllowed ? 'WITH_EXPORT' : 'READ_ONLY', plan.entry.grantId);
      emitAuditorEvent(ev);
      return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { status: 'APPLIED', grant: view(plan.entry, now), auditEventIds: [ev.eventId] } };
    }
    return { ok: false, status: 'CONFLICT', debugCode: 'CONFLICT', reason: 'CONFLICT', retryable: true };
  };
  const revoke: EnterpriseHandler = async (request, call) => {
    const d = call.deps;   // deliberately NO feature-switch and NO licence check: revoking only reduces access
    const p = payloadOf(request);
    if (!p || !only(p, ['requestId', 'grantId'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    if (!d.auditors) return bad(call, 'AUDITOR_STORE_UNAVAILABLE');
    if (!call.attribution || !call.attribution.persistable || !call.auth) return { ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED', retryable: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED', reason: 'Recording who withdrew auditor access needs identity recording to be enabled for this installation. No change was made.' };
    const by = call.attribution.storedActor; const tenantId = call.auth.tenantId;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ledger = await d.auditors.read(); const now = d.clock.nowMs();
      const plan = planAuditorRevoke(ledger, { requestId: p.requestId, grantId: p.grantId, tenantId }, by, now);
      if (plan.status === 'REFUSED') return bad(call, 'REQUEST_REFUSED', [plan.code]);
      if (plan.status === 'REPLAY') return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { status: 'REPLAY', grant: view(plan.entry, now) } };
      const cas = await d.auditors.compareAndSet(ledger.version, plan.ledger);
      if (cas.ok === false) continue;
      const ev = auditorEvent(d, 'AUDITOR_GRANT_REVOKED', call.key, 'ALLOWED', by, null, plan.entry.grantId);
      emitAuditorEvent(ev);
      return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { status: 'APPLIED', grant: view(plan.entry, now), auditEventIds: [ev.eventId] } };
    }
    return { ok: false, status: 'CONFLICT', debugCode: 'CONFLICT', reason: 'CONFLICT', retryable: true };
  };
  const list: EnterpriseHandler = async (request, call) => {
    const d = call.deps; const p = payloadOf(request);
    if (!p || !only(p, [])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const enabled = !!d.auditorAccessEnabled && d.auditorAccessEnabled() === true;
    if (!d.auditors) return { ok: true, status: 'OK', generatedAtUtc: iso(d.clock.nowMs()), data: { enabled, available: false, grants: [] } };
    const ledger = await d.auditors.read(); const now = d.clock.nowMs();
    const tenant = call.auth?.tenantId;
    const grants = ledger.entries.filter((e) => tenant === undefined || e.tenantId === tenant).map((e) => view(e, now));
    return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { enabled, available: true, grants, evidenceClasses: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'], maxDays: 90 } };
  };

  // ---- auditor keys -----------------------------------------------------------------------------------------------------------------------------------
  const myAccess: EnterpriseHandler = async (_request, call) => {
    const a = call.auditor; if (!a) return AUDITOR_DISABLED;
    const now = call.deps.clock.nowMs(); const ledger = await call.deps.auditors!.read();
    const mine = ledger.entries.filter((e) => e.actor === (a.actorRef as { ref: string }).ref && e.tenantId === a.tenantId && e.revokedAtMs === null && e.grantedAtMs <= now && now < e.expiresAtMs);
    return { ok: true, status: 'OK', generatedAtUtc: iso(now), data: { grants: mine.map((e) => view(e, now)) } };
  };
  const packs: EnterpriseHandler = async (_request, call) => {
    const a = call.auditor; if (!a) return AUDITOR_DISABLED;
    const ports = defaultReportingPorts(call.deps);
    const [run, retention] = await Promise.all([ports.evidence.latestExportableRun(), ports.evidence.retentionOfLatestRun()]);
    return { ok: true, status: 'OK', generatedAtUtc: iso(call.deps.clock.nowMs()), data: { exportableRunRef: run, retention, exportAllowed: a.grant.exportAllowed } };
  };
  const decisions: EnterpriseHandler = async (request, call) => {
    const a = call.auditor; if (!a) return AUDITOR_DISABLED;
    const p = payloadOf(request);
    if (!p) return bad(call, 'REQUEST_INVALID', ['PAYLOAD_INVALID']);
    // campaign-restricted grants: the campaign filter is REQUIRED and is checked against a FRESH read of the grant now (never against the client's idea of its scope)
    const restricted = a.grant.campaigns.length > 0;
    const filter = plain(p.filter); const campaignId = filter && typeof filter.campaignId === 'string' ? filter.campaignId : undefined;   // the ONLY campaign dimension of the list: payload.filter.campaignId (enforced by the list itself)
    if (restricted || campaignId !== undefined) {
      const re = await a.recheck({ evidenceClass: 'AUDIT_HISTORY', ...(campaignId !== undefined ? { campaignId } : {}) });
      if (re.allow === false) { emitAuditorEvent(auditorEvent(call.deps, 'AUDITOR_ACCESS_DENIED', call.key, 'DENIED', a.actorRef, re.code, null)); return auditorRefusalOf(re); }
    }
    return inner(GOVERNANCE_RESOLVERS.decisions)(request, { ...call, deps: grantDeps(call.deps, [], false) });
  };

  const AUD = (cls: AuditorEvidenceClass | 'ANY', extra: { export?: boolean; campaignDeferred?: boolean } = {}, capability: Capability = 'VIEW_EVIDENCE'): EnterpriseKeyClassification =>
    ({ class: 'ADMIN', capability, audience: 'GRANTED_AUDITOR', auditorNeed: { evidenceClass: cls, ...extra }, attribution: 'NONE' });
  const ADM = (capability: Capability): EnterpriseKeyClassification => ({ class: 'ADMIN', capability });
  return Object.freeze({
    name: 'auditor-access',
    resolvers: Object.freeze({
      ft_auditorGrant_v1: grant, ft_auditorRevoke_v1: revoke, ft_auditorGrantList_v1: list,
      ft_auditorMyAccess_v1: myAccess,
      ft_auditorSnapshots_v1: through(GOVERNANCE_RESOLVERS.risks, []),
      ft_auditorPacks_v1: packs,
      ft_auditorAudit_v1: through(GOVERNANCE_RESOLVERS.audit, []),
      ft_auditorDecisions_v1: decisions,
      ft_auditorRemediation_v1: through(GOVERNANCE_RESOLVERS.remediation, []),
      ft_auditorExportOpen_v1: through(GOVERNANCE_RESOLVERS.exportOpen, ['EXPORT_EVIDENCE'], true),
      ft_auditorExportPage_v1: through(GOVERNANCE_RESOLVERS.exportPage, ['EXPORT_EVIDENCE'], true),
    }),
    classification: Object.freeze({
      ft_auditorGrant_v1: ADM('EXPORT_EVIDENCE'), ft_auditorRevoke_v1: ADM('EXPORT_EVIDENCE'), ft_auditorGrantList_v1: ADM('VIEW_EVIDENCE'),
      ft_auditorMyAccess_v1: AUD('ANY'), ft_auditorSnapshots_v1: AUD('SNAPSHOTS'), ft_auditorPacks_v1: AUD('PACKS'), ft_auditorAudit_v1: AUD('AUDIT_HISTORY'),
      ft_auditorDecisions_v1: AUD('AUDIT_HISTORY', { campaignDeferred: true }), ft_auditorRemediation_v1: AUD('REMEDIATION_HISTORY'),
      ft_auditorExportOpen_v1: AUD('PACKS', { export: true }, 'EXPORT_EVIDENCE'), ft_auditorExportPage_v1: AUD('PACKS', { export: true }, 'EXPORT_EVIDENCE'),
    }),
  });
}
export const auditorAccessModule: EnterpriseResolverModule = createAuditorAccessModule();
export const AUDITOR_KEYS: readonly string[] = Object.freeze(Object.keys(auditorAccessModule.resolvers));
