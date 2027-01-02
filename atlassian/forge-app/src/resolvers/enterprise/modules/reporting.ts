/**
 * Reporting resolver module (R66 integration E): the governance dashboard, the six paged lists and the paged export, registered through the enterprise registry.
 * `export const reportingModule` (default ports: the REAL evidence and collection readers over `deps.kv`; governance readers unavailable until Integration C/D land) and
 * `createReportingModule(provider)` (tests and the coordinator inject the ports). The coordinator adds the module to `modules.ts`; this file does not.
 *
 *   key                              class           capability          storage read (through the ports)
 *   ft_getGovernanceDashboard_v1     ADMIN           VIEW_EVIDENCE       legacy snapshot index/values, committed runs (job, manifests, chunk keys), job records; licensed sections only after their own ALLOW
 *   ft_listGovernanceRisks_v1        ADMIN           VIEW_EVIDENCE       as above (+ exceptions only when VIEW_CAMPAIGNS is allowed)
 *   ft_listGovernanceCampaigns_v1    ADMIN_LICENSED  VIEW_CAMPAIGNS      CampaignReader (Integration C)
 *   ft_listGovernanceDecisions_v1    ADMIN_LICENSED  VIEW_CAMPAIGNS      DecisionReader (Integration D)
 *   ft_listGovernanceExceptions_v1   ADMIN_LICENSED  VIEW_CAMPAIGNS      DecisionReader
 *   ft_listGovernanceRemediation_v1  ADMIN_LICENSED  VIEW_CAMPAIGNS      DecisionReader
 *   ft_listGovernanceAudit_v1        ADMIN_LICENSED  VIEW_AUDIT_HISTORY  DecisionReader
 *   ft_exportOpen_v1 / _Page_v1      ADMIN           EXPORT_EVIDENCE     job record, manifests, run manifest, chunk keys; chunk values lazily per page
 *
 * Rules:
 *  - The registry guard decides first (identity, tenant, administrator, licence by class); a handler runs only after an ALLOW for ITS capability. Nothing here reads a
 *    client hint: the request payload is only ever parsed as data (strict whitelist, no unknown key is ignored).
 *  - The dashboard asks the central decision for VIEW_CAMPAIGNS and VIEW_AUDIT_HISTORY itself and gives the section gates to the service, which checks them BEFORE it calls
 *    a licensed reader (an unlicensed administrator causes zero licensed reads).
 *  - The format 5 export of EXISTING evidence is FREE FLOOR in every licence state (FEATURE_POLICY EXPORT_PACK_V5 FREE, capability EXPORT_EVIDENCE FREE): it registers as ADMIN and the
 *    handler asks the feature gate (or, without one, the central EXPORT_EVIDENCE decision). Authority = administrator permission + installation isolation + existing evidence; no licence read.
 *  - Every export response carries an audit event; it is handed to `ports.onAudit` BEFORE the response is returned. A sink that fails fails the call (nothing leaves
 *    the server unrecorded) and the guard reports the failure through its onError hook.
 *  - No resolver here writes storage.
 */
import { safeToken } from '../../../shared/safeLog';
import { authorityOfRunManifests } from '../../../domain/enterprise/collection/authority';
import { readerKindOfCall, runDisclosure } from '../../../infra/enterprise/disclosureGuard';
import { tenantSlotOf } from '../../../infra/enterprise/collectionRuntime';
import type { AuditEvent, AuthDecision, AuthDenialReason, Capability } from '../../../domain/enterprise/sharedContracts';
import type { FeatureId } from '../../../domain/enterprise/capabilityTiers';
import { denialEnvelope } from '../licensedAdminOnly';
import { effectiveReportOptions } from './reportSettings'
import { readScheduledOutcomes } from '../../../infra/enterprise/scheduleRuntime';
import type { EnterpriseCall, EnterpriseDeps, EnterpriseHandler, EnterpriseKeyClassification, EnterpriseResolverModule } from '../registry';
import { GOVERNANCE_RESOLVERS } from '../../../domain/enterprise/reporting/wire';
import { buildGovernanceDashboard, listPage, type ListKind, type SectionGate } from '../../../domain/enterprise/reporting/dashboardService';
import { exportOpen, exportPage, type ExportDeps } from '../../../domain/enterprise/reporting/exportProtocol';
import { EXPORT_MAX_PAGES } from '../../../domain/enterprise/reporting/exportPlan';
import { NO_GOVERNANCE_EXPORT, UNAVAILABLE_CAMPAIGNS, UNAVAILABLE_DECISIONS, type ReportingPorts } from '../../../domain/enterprise/reporting/readerPorts';
import { createCollectionStatusReader, createEvidenceReader } from '../../../infra/enterprise/reportingReaders';
import { createCampaignReader, createDecisionReader, createGovernanceExportReader } from '../../../infra/enterprise/governanceReaders';
import { createShardedEvidenceDocumentPort } from '../../../infra/enterprise/shardedEvidenceDocument';
import { assembleHistoryInput, type ExporterAuthority, type KeyedHash, type RemediationHistoryReadPort } from '../../../domain/enterprise/reporting/remediationHistoryExport';
import { remediationSubjectOf } from './remediation';
import { EXPORT_DELEGATION_ENABLED } from '../../../domain/enterprise/reporting/exportDelegation';
import type { KeyedRefProvider } from '../../../infra/enterprise/keyedRefProvider';
import { createRemediationHistoryReader } from '../../../infra/enterprise/remediationHistoryReader';
import { auditExcerptInput } from '../../../infra/enterprise/auditCallSite';
import { ADMIN_SCOPE_DECLARATION } from '../../../infra/enterprise/packCoverageWiring';
import { createExportSource, type EvidenceDocumentPort, type PackCoverageDeps } from '../../../infra/enterprise/exportSource';
import { BACKEND_APP_VERSION, BACKEND_GIT_SHA_SHORT } from '../../../build/buildIdentityBackend.gen';

/**
 * S1b (delegated readers): a delegated role (reviewer, auditor role slot, ...) reads campaign, decision, exception, remediation and audit views through the central capability check, but a
 * delegate is not a verified administrator, so the citation of the underlying snapshot (its id and content hash, whose authority a key-only citation cannot establish) is not disclosed to it.
 * Counts and table rows (workflow records) are unchanged; every evidence array is emptied and marked. A verified administrator receives the citations as before.
 */
export const EVIDENCE_NOT_DISCLOSED_TO_ROLE = 'EVIDENCE_REFERENCE_NOT_DISCLOSED_TO_THIS_ROLE';
export function withholdCitationsFromDelegates<T>(data: T, call: { authz?: { adminCheck?: unknown } | undefined; auth?: unknown; auditor?: unknown }): T {
  if (readerKindOfCall({ authz: call.authz, auth: call.auth as never, auditor: call.auditor }) === 'VERIFIED_ADMIN') return data;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'evidence' && Array.isArray(x)) { o.evidence = []; if (x.length > 0 && (o.evidenceUnavailable === undefined || o.evidenceUnavailable === null)) o.evidenceUnavailable = EVIDENCE_NOT_DISCLOSED_TO_ROLE; }
        else if (k === 'evidenceUnavailable' && o.evidenceUnavailable !== undefined) continue;
        else o[k] = walk(x);
      }
      return o;
    }
    return v;
  };
  return walk(data) as T;
}

export const REPORTING_KEYS: readonly string[] = Object.freeze(Object.values(GOVERNANCE_RESOLVERS));

export interface ReportingModulePorts extends ReportingPorts {
  /** Supplies the format 4 evidence document of a committed sharded run. The default supplies none (the export of a sharded run is then unavailable, never fabricated). */
  readonly evidenceDocuments: EvidenceDocumentPort;
  readonly build: { readonly appVersion: string; readonly buildSha: string };
  /** Feature decision (Lane 5 `authorizeFeature` bound to the request). When absent the module looks for `deps.authorizeFeature`; when neither exists the paid export fails closed. */
  readonly authorizeFeature?: (feature: FeatureId, request: unknown) => Promise<AuthDecision>;
  /** Receives the audit event of every export response before it is returned. */
  readonly onAudit?: (event: AuditEvent) => Promise<void> | void;
  /** R76 format 6: signed coverage manifest dependencies (key, installation digest, scope, pinned heads, chain segment). Absent: format 5 (unsigned) packs, exactly as before. The scope is supplied by the export authorisation (AUDITOR2) AFTER filtering. */
  /** R77 P08: opt-in period coverage in the pack (committed runs and cadence gaps over the review period). A configured cadence (see `cadenceHoursOf`: DAILY / WEEKLY / MONTHLY / custom hours); absent or undefined: no periodCoverage section, packs exactly as before. */
  readonly periodCoverage?: { readonly expectedCadenceHours: number } | ((call: EnterpriseCall, request: unknown) => { readonly expectedCadenceHours: number } | undefined);
  /** R77 P12: opt-in listing of decisions and sign-offs in report.pdf (default off: reports byte-identical to before). */
  readonly listDecisionsInReport?: boolean | ((call: EnterpriseCall, request: unknown) => boolean);
  readonly packCoverage?: PackCoverageDeps | ((call: EnterpriseCall, request: unknown) => PackCoverageDeps | undefined);
  /** R75: the history subset in the pack. `port` defaults to the governance-store reader. `keyed` is the per-install keyed hash (absent: pack-local ordinals instead of keyed references). `canReadIssue` is a FRESH viewer-authorised Jira read for the exporter (never the app); absent: issue ids are never disclosed. `projects`: project visibility of the exporter. */
  readonly remediationHistory?: { readonly port?: RemediationHistoryReadPort; readonly keyed?: KeyedHash | null; readonly canReadIssue?: (issueId: string, request: unknown) => Promise<boolean>; readonly projects?: ExporterAuthority['projects'];
    /** R76: installation-isolated keyed provider (purposes issue-ref / source-head-ref). Default OFF (absent): `keyed` or pack-local ordinals. If prepare() fails the export falls back to ordinals (never fails, never leaks the cause). */
    readonly refKeys?: KeyedRefProvider;
    /** R76: delegated export override (tests / coordinator). Absent: EXPORT_DELEGATION_ENABLED (false = administrator-only). */
    readonly delegation?: boolean } | null;
}
type StoredOptions = Awaited<ReturnType<typeof effectiveReportOptions>>;
export type ReportingPortsProvider = (deps: EnterpriseDeps) => ReportingModulePorts;

export const NO_EVIDENCE_DOCUMENTS: EvidenceDocumentPort = Object.freeze({ evidenceDocument: async () => null });

/** Diagnostic only: the dashboard turns a reader exception into READER_FAILED with no trace (hosted D10 could not be explained). Logs the reader name and an internal CODE (never a message body, key or identity), then rethrows unchanged. */
function loggedCollectionReader<T extends { health(): Promise<unknown> }>(inner: T): T {
  return { ...inner, health: async () => {
    try { return await inner.health(); } catch (e) {
      const m = e instanceof Error ? e.message : '';
      const code = /^[A-Z][A-Z0-9_]{2,60}(?::[A-Za-z0-9_.-]{1,40})?$/.test(m) ? m : 'UNCLASSIFIED';
      console.warn(`[FT_READER_FAILED] ${JSON.stringify({ reader: 'collection.health', code: safeToken(code, 'none'), kind: e instanceof Error ? safeToken(e.name.slice(0, 40), 'none') : 'non-error' })}`);
      throw e;
    }
  } };
}
/** Default ports: real evidence and collection readers over the injected KvStore; governance readers are Integration C/D's and are unavailable until wired. */
export const defaultReportingPorts: ReportingPortsProvider = (deps) => ({
  evidence: createEvidenceReader({ kv: deps.kv, clock: deps.clock }),
  collection: loggedCollectionReader(createCollectionStatusReader({ kv: deps.kv, clock: deps.clock })),
  campaigns: createCampaignReader({ governance: deps.governance, campaigns: deps.campaigns }),
  decisions: createDecisionReader({ governance: deps.governance, campaigns: deps.campaigns }, () => deps.clock.nowMs()),
  governanceExport: createGovernanceExportReader({ governance: deps.governance, campaigns: deps.campaigns }),
  evidenceDocuments: createShardedEvidenceDocumentPort(deps.kv), build: { appVersion: BACKEND_APP_VERSION || 'unknown', buildSha: BACKEND_GIT_SHA_SHORT || 'unknown' },
});

// ---- request parsing -------------------------------------------------------------------------------------------------------------------------------

const ENVELOPE_KEYS = new Set(['uiReqId', 'correlationId', 'ui_req_id', 'correlation_id']);
const RUN_REF = /^[A-Za-z0-9._:-]{8,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The client payload of a Forge resolver request. Only `request.payload` is read as data; nothing from it is ever an authorisation input. */
const payloadOf = (request: unknown): unknown => (isObj(request) ? request.payload : undefined);

const REQUEST_INVALID = Object.freeze({ ok: false as const, status: 'REQUEST_INVALID' as const, reason: 'The request is malformed.', debugCode: 'REQUEST_INVALID', retryable: false });
const invalid = (debugCode = 'REQUEST_INVALID') => ({ ...REQUEST_INVALID, debugCode });
/** Strict: exactly these keys (plus the UI envelope keys) and nothing else. */
function strictPayload(payload: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (payload === undefined || payload === null) return {};
  if (!isObj(payload)) return null;
  for (const k of Object.keys(payload)) if (!allowed.includes(k) && !ENVELOPE_KEYS.has(k)) return null;
  return payload;
}

// ---- decisions -------------------------------------------------------------------------------------------------------------------------------------

const reasonOf = (d: unknown): AuthDenialReason => (isObj(d) && d.allow === false && typeof d.reason === 'string' ? (d.reason as AuthDenialReason) : 'NO_IDENTITY');

/** One central decision for `capability`. A throwing decision is the explicit PERMISSION_CHECK_FAILED denial; an allow for another capability is not an allow. */
async function decide(deps: EnterpriseDeps, capability: Capability, request: unknown, readOnly = false): Promise<AuthDecision> {
  let d: AuthDecision;
  // R76d (M3): `readOnly` = the decision gates a READ of already stored paid-class records (dashboard sections, the risk list's exception data): licenceLapsePolicy EVIDENCE_ACCESS, so a lapse does not hide stored evidence.
  try { d = await deps.authorize(capability, request, readOnly ? { attribution: 'NONE', separation: null, workClass: 'EVIDENCE_ACCESS' } : undefined); } catch (e) { return { allow: false, capability, reason: 'PERMISSION_CHECK_FAILED' }; }
  if (!isObj(d) || d.allow !== true) return { allow: false, capability, reason: reasonOf(d) };
  return d.capability === capability ? d : { allow: false, capability, reason: 'ROLE_NOT_ASSIGNED' };
}
const gate: SectionGate = (d) => (d.allow === true ? null : reasonOf(d) === 'LICENSE_REQUIRED' ? { status: 'LICENSE_REQUIRED', text: denialEnvelope('LICENSE_REQUIRED').reason } : { status: 'DENIED', reason: reasonOf(d) });
const iso = (deps: EnterpriseDeps): string => new Date(deps.clock.nowMs()).toISOString();

// ---- handlers --------------------------------------------------------------------------------------------------------------------------------------

const makeHandlers = (provider: ReportingPortsProvider) => {
  const dashboard: EnterpriseHandler = async (request, call) => {
    if (strictPayload(payloadOf(request), []) === null) return invalid();
    const ports = provider(call.deps);
    const [campaigns, audit] = await Promise.all([decide(call.deps, 'VIEW_CAMPAIGNS', request, true), decide(call.deps, 'VIEW_AUDIT_HISTORY', request, true)]);
    const built = await buildGovernanceDashboard(ports, { campaigns, audit }, gate, call.deps.clock.nowMs());
    return { ok: true, status: 'OK', data: withholdCitationsFromDelegates(built.data, call), generatedAtUtc: iso(call.deps) };
  };

  const list = (kind: ListKind): EnterpriseHandler => async (request, call) => {
    const ports = provider(call.deps);
    // Exceptions are licensed data: the free risk list reads them only when the caller is also allowed VIEW_CAMPAIGNS (otherwise statuses are computed without them, never with a guess).
    const effective: ReportingPorts = kind === 'risks' && !(await decide(call.deps, 'VIEW_CAMPAIGNS', request, true)).allow ? { ...ports, decisions: UNAVAILABLE_DECISIONS } : ports;
    const r = await listPage(effective, kind, payloadOf(request), call.deps.clock.nowMs());
    if (r.ok === true) return { ok: true, status: 'OK', data: { tiles: withholdCitationsFromDelegates(r.tiles, call), rowCount: r.rowCount, nextCursor: r.nextCursor, total: r.total }, generatedAtUtc: iso(call.deps) };
    if (r.code === 'NOT_AVAILABLE') return { ok: false, status: 'NOT_AVAILABLE', reason: r.text ?? 'NOT AVAILABLE', debugCode: 'NOT_AVAILABLE', retryable: false };
    if (r.code === 'SCAN_LIMIT_EXCEEDED') return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please try again.', debugCode: r.code, retryable: false };
    return invalid(r.code);
  };

  /** The paid-feature decision for the format 5 export; resolves to the ALLOW for EXPORT_EVIDENCE or the envelope to return. */
  async function exportAuth(request: unknown, call: EnterpriseCall, ports: ReportingModulePorts): Promise<{ auth: AuthDecision; envelope?: undefined } | { auth?: undefined; envelope: unknown }> {
    const gateFn = ports.authorizeFeature ?? (call.deps as unknown as { authorizeFeature?: ReportingModulePorts['authorizeFeature'] }).authorizeFeature;
    let d: AuthDecision;
    // R76 final closure: export of EXISTING evidence is free floor (FEATURE_POLICY EXPORT_PACK_V5 FREE). Authority = requester permission + installation isolation; the licence is never read. A missing feature gate falls back to the central EXPORT_EVIDENCE decision (never fail-closed on licence).
    try { d = typeof gateFn === 'function' ? await gateFn('EXPORT_PACK_V5', request) : await call.deps.authorize('EXPORT_EVIDENCE', request, { attribution: 'NONE', separation: null, workClass: 'EVIDENCE_EXPORT' }); } catch (e) { d = { allow: false, capability: 'EXPORT_EVIDENCE', reason: 'PERMISSION_CHECK_FAILED' }; }
    if (!d || typeof d !== 'object' || d.allow !== true || d.capability !== 'EXPORT_EVIDENCE') return { envelope: denialEnvelope(reasonOf(d)) };
    return { auth: d };
  }
  /** S1b: server-side disclosure of the loaded run to THIS reader (derived from the sealed call, never the payload). The authority label qualifies or refuses; it never grants. */
  const exportDisclosureOf = (call: EnterpriseCall) => (manifests: ReadonlyArray<{ readonly collectionContext?: unknown; readonly dataset?: { readonly datasetKind?: unknown } }>): string | null => {
    // Fail closed: the reader class is derived ONLY from the sealed call. A call without sealed authority (or with a tenant that cannot be slotted) has no verifiable reader and is refused.
    if (!call.auth || typeof call.auth !== 'object') return 'READER_NOT_VERIFIED_ADMIN';
    if (typeof call.auth.tenantId !== 'string' || call.auth.tenantId === '') return 'TENANT_MISMATCH';
    const slot = tenantSlotOf(call.auth.tenantId);
    if (typeof slot !== 'string' || slot === '') return 'TENANT_MISMATCH';
    const d = runDisclosure(readerKindOfCall({ authz: call.authz, auth: call.auth, auditor: call.auditor, capability: 'EXPORT_EVIDENCE' }), authorityOfRunManifests(manifests), slot);
    return d.allow === true ? null : (d as { reason: string }).reason;
  };
  const exportDeps = (call: EnterpriseCall, ports: ReportingModulePorts, auth: AuthDecision, request: unknown, stored: StoredOptions): ExportDeps => ({
    source: createExportSource({ kv: call.deps.kv, clock: call.deps.clock, evidence: ports.evidenceDocuments, governance: ports.governanceExport, build: ports.build, ...historyOf(call, ports, request), ...coverageOf(call, ports, request), ...periodOf(ports, call, request, stored), ...(stored.driftEvidenceInPack === true ? { driftEvidence: true } : {}), ...((typeof ports.listDecisionsInReport === 'function' ? ports.listDecisionsInReport(call, request) : ports.listDecisionsInReport ?? stored.listDecisionsInReport) === true ? { listDecisionsInReport: true } : {}), ...(call.deps.audit && call.auth ? { auditExcerpt: (period: { startUtc: string; endUtc: string }) => auditExcerptInput(call.deps.audit as NonNullable<typeof call.deps.audit>, (call.auth as NonNullable<typeof call.auth>).tenantId, period) } : {}) }), clock: call.deps.clock, auth,
    disclosure: exportDisclosureOf(call),
  });
  const periodOf = (ports: ReportingModulePorts, call: EnterpriseCall, request: unknown, stored: StoredOptions): { periodCoverage?: { expectedCadenceHours: number; scheduled: () => Promise<{ observedFromUtc: string | null; slots: Array<{ slotStartUtc: string; status: string }> } | null> } } => { const c = typeof ports.periodCoverage === 'function' ? ports.periodCoverage(call, request) : (ports.periodCoverage ?? (stored.expectedCadenceHours !== null ? { expectedCadenceHours: stored.expectedCadenceHours } : undefined)); return c && Number.isFinite(c.expectedCadenceHours) && c.expectedCadenceHours > 0 ? { periodCoverage: { expectedCadenceHours: c.expectedCadenceHours, scheduled: () => readScheduledOutcomes(call.deps.kv) } } : {}; };
  const coverageOf = (call: EnterpriseCall, ports: ReportingModulePorts, request: unknown): { coverage?: PackCoverageDeps } => { const c = (typeof ports.packCoverage === 'function' ? ports.packCoverage(call, request) : ports.packCoverage) ?? (call.deps.packCoverage ? call.deps.packCoverage(call.auth ? call.auth.tenantId : null, ADMIN_SCOPE_DECLARATION) : undefined); return c ? { coverage: c } : {}; };   // R76G: the owner / administrator export covers every class, project and campaign
  /** R75: every authority question is asked of the CURRENT request now (fresh decision per call, never cached, never taken from an earlier export). */
  const historyOf = (call: EnterpriseCall, ports: ReportingModulePorts, request: unknown) => {
    const h = ports.remediationHistory; if (h === null || (h === undefined && !call.deps.governance)) return {};
    const port = h?.port ?? createRemediationHistoryReader({ governance: call.deps.governance, campaigns: call.deps.campaigns, nowMs: () => call.deps.clock.nowMs(), ...(call.deps.campaigns ? { subjectOf: remediationSubjectOf(call.deps.campaigns) } : {}) });
    const authority: ExporterAuthority = { authorize: (c) => decide(call.deps, c, request), ...(h?.projects ? { projects: h.projects } : {}), ...(h?.canReadIssue ? { canReadIssue: (id: string) => h.canReadIssue!(id, request) } : {}) };
    const assemble = async (runId: string) => {
      let keyed: KeyedHash | null = h?.keyed ?? null; let keyedHead: KeyedHash | null | undefined;
      if (h?.refKeys) { try { await h.refKeys.prepare(); keyed = h.refKeys.keyed('issue-ref'); keyedHead = h.refKeys.keyed('source-head-ref'); } catch { keyed = null; keyedHead = null; } }
      return assembleHistoryInput({ port, authority, keyed, ...(keyedHead !== undefined ? { keyedHead } : {}), runId, delegation: h?.delegation ?? EXPORT_DELEGATION_ENABLED });
    };
    return { history: { assemble } };
  };
  async function emit<T extends { audit?: AuditEvent }>(ports: ReportingModulePorts, result: T): Promise<T> {
    if (result.audit && ports.onAudit) await ports.onAudit(result.audit);
    return result;
  }

  const open: EnterpriseHandler = async (request, call) => {
    const p = strictPayload(payloadOf(request), ['runRef']);
    if (p === null || typeof p.runRef !== 'string' || !RUN_REF.test(p.runRef)) return invalid();
    const ports = provider(call.deps);
    const a = await exportAuth(request, call, ports);
    if (a.envelope) return a.envelope;
    return emit(ports, await exportOpen(exportDeps(call, ports, a.auth as AuthDecision, request, await effectiveReportOptions(call.deps.kv)), { runRef: p.runRef }));
  };
  const page: EnterpriseHandler = async (request, call) => {
    const p = strictPayload(payloadOf(request), ['runRef', 'planHash', 'pageIndex']);
    if (p === null || typeof p.runRef !== 'string' || !RUN_REF.test(p.runRef) || typeof p.planHash !== 'string' || !HEX64.test(p.planHash)
      || typeof p.pageIndex !== 'number' || !Number.isInteger(p.pageIndex) || p.pageIndex < 0 || p.pageIndex >= EXPORT_MAX_PAGES) return invalid();
    const ports = provider(call.deps);
    const a = await exportAuth(request, call, ports);
    if (a.envelope) return a.envelope;
    return emit(ports, await exportPage(exportDeps(call, ports, a.auth as AuthDecision, request, await effectiveReportOptions(call.deps.kv)), { runRef: p.runRef, planHash: p.planHash, pageIndex: p.pageIndex }));
  };
  return { dashboard, list, open, page };
};

const classification: Readonly<Record<string, EnterpriseKeyClassification>> = Object.freeze({
  [GOVERNANCE_RESOLVERS.dashboard]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  [GOVERNANCE_RESOLVERS.risks]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  [GOVERNANCE_RESOLVERS.campaigns]: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' },
  [GOVERNANCE_RESOLVERS.decisions]: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' },
  [GOVERNANCE_RESOLVERS.exceptions]: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' },
  [GOVERNANCE_RESOLVERS.remediation]: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' },
  [GOVERNANCE_RESOLVERS.audit]: { class: 'ADMIN_LICENSED', capability: 'VIEW_AUDIT_HISTORY' },
  [GOVERNANCE_RESOLVERS.exportOpen]: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' },
  [GOVERNANCE_RESOLVERS.exportPage]: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' },
});

export function createReportingModule(provider: ReportingPortsProvider): EnterpriseResolverModule {
  if (typeof provider !== 'function') throw new Error('REPORTING_PORTS_PROVIDER_INVALID');
  const h = makeHandlers(provider);
  return Object.freeze({
    name: 'reporting',
    resolvers: Object.freeze({
      [GOVERNANCE_RESOLVERS.dashboard]: h.dashboard,
      [GOVERNANCE_RESOLVERS.risks]: h.list('risks'),
      [GOVERNANCE_RESOLVERS.campaigns]: h.list('campaigns'),
      [GOVERNANCE_RESOLVERS.decisions]: h.list('decisions'),
      [GOVERNANCE_RESOLVERS.exceptions]: h.list('exceptions'),
      [GOVERNANCE_RESOLVERS.remediation]: h.list('remediation'),
      [GOVERNANCE_RESOLVERS.audit]: h.list('audit'),
      [GOVERNANCE_RESOLVERS.exportOpen]: h.open,
      [GOVERNANCE_RESOLVERS.exportPage]: h.page,
    }),
    classification,
  });
}

export const reportingModule: EnterpriseResolverModule = createReportingModule(defaultReportingPorts);
