/**
 * Governance dashboard and paged-list service (R66 integration E): turns the data of the reader ports into the view models the UI renders. Server side only.
 *
 *  - Every number comes from a reader port. A port that is unavailable gives the section state NOT_AVAILABLE (text NOT_AVAILABLE_TEXT), never a zero or an empty
 *    list that looks like "nothing found". A reader that throws gives the section state ERROR with a fixed code; nothing is swallowed.
 *  - Licensed sections are gated by the central authorisation decision BEFORE the reader is called (nothing is read before an ALLOW).
 *  - Risk trends use comparable snapshots only (isEvidencePairComparable); persistence is established only against an earlier comparable snapshot.
 *  - No composite score exists anywhere in the output (viewModels.ts pins that).
 */
import { isSeverity, UNKNOWN_SEVERITY_ORDERED_AS } from '../severity';
import { isEvidencePairComparable, type EvidenceRef } from '../evidenceRef';
import { effectiveRiskStatus, type ExceptionTerm, type RiskStatus } from '../exceptionStatus';
import type { AuthDecision, AuthDenialReason } from '../sharedContracts';
import { RETENTION_STATE_TEXT } from '../retention';
import {
  pageAuditHistory, pageCampaigns, pageDecisions, pageExceptions, pageRemediation, pageRisks, SEVERITY_ORDER,
  type AuditRowDto, type CampaignRowDto, type DecisionRowDto, type ExceptionRowDto, type PageResult, type RemediationRowDto, type RequestedPage, type RiskRowDto, type Severity,
} from './pagination';
import { buildDashboardViewModel, type DashboardInput, type RiskSnapshotDto, type RisksDto, type Section, type TileViewModel } from './viewModels';
import { NOT_AVAILABLE_TEXT, type EvidenceSnapshotView, type ReportingPorts } from './readerPorts';
import type { DashboardData, ExportAvailability, RetentionDisplay } from './wire';

export const RISK_HISTORY_SNAPSHOTS = 6;
export const DASHBOARD_PAGE_LIMIT = 25;
export const STALE_AFTER_MS = 7 * 86_400_000;
export const EXCEPTION_WARNING_DAYS = 14;
export const EXPORT_NOT_AVAILABLE_TEXT = 'NOT AVAILABLE: no committed sharded run exists to export in the enterprise format. Evidence packs of earlier snapshots use the existing format 4 export.';

export type GateResult = { status: 'DENIED'; reason: AuthDenialReason } | { status: 'LICENSE_REQUIRED'; text: string };
/** Maps a denial to a section state; the text for LICENSE_REQUIRED comes from the shared denial envelope (supplied by the resolver module). */
export type SectionGate = (decision: AuthDecision) => GateResult | null;
export interface DashboardAuth { readonly campaigns: AuthDecision; readonly audit: AuthDecision }

const READER_FAILED = 'READER_FAILED';
/** Diagnostic only: a reader failure was previously swallowed with no trace (hosted "Scheduled collection could not be loaded (READER_FAILED)" could not be explained). Logs the reader name and an internal CODE (never a message body, key or identity). */
function logReaderFailure(reader: string, e: unknown): void {
  const m = e instanceof Error ? e.message : '';
  const code = /^[A-Z][A-Z0-9_]{2,60}(?::[A-Za-z0-9_.-]{1,40})?$/.test(m) ? m : 'UNCLASSIFIED';
  console.warn(`[FT_READER_FAILED] ${JSON.stringify({ reader, code, kind: e instanceof Error ? e.name.slice(0, 40) : 'non-error' })}`);
}
const EXPORT_AVAILABILITY_UNKNOWN_TEXT = 'Export availability could not be determined (the evidence reader failed); try again.';
const notAvailable = <T>(): Section<T> => ({ status: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT });
const iso = (ms: number): string => new Date(ms).toISOString();

async function guarded<T>(gate: SectionGate, decision: AuthDecision, read: () => Promise<Section<T>>): Promise<Section<T>> {
  const g = gate(decision);
  if (g) return g as Section<T>;
  try { return await read(); } catch (e) { return { status: 'ERROR', code: READER_FAILED }; }
}

// ---- risks ---------------------------------------------------------------------------------------------------------------------------------------

const idOf = (f: { findingId: string; projectId: string }): string => `${f.findingId}:${f.projectId}`;
const withFindings = (s: readonly EvidenceSnapshotView[]): EvidenceSnapshotView[] => s.filter(x => x.findingsAvailable);
const toTerms = (ex: readonly ExceptionRowDto[]): ExceptionTerm[] => ex.map(e => ({ exceptionId: e.exceptionId, findingId: e.findingId, projectId: e.projectId, acceptedAtUtc: e.acceptedAtUtc, expiresAtUtc: e.expiresAtUtc }));

export interface RiskInputs { snapshots: readonly EvidenceSnapshotView[]; exceptions: readonly ExceptionRowDto[]; asOfUtc: string }

/** Rows of the risks of the NEWEST snapshot that carries findings. Status comes from the central exception semantics (an expired exception never suppresses). */
export function riskRows(i: RiskInputs): RiskRowDto[] {
  const snaps = withFindings(i.snapshots); const latest = snaps[snaps.length - 1];
  if (!latest) return [];
  const terms = toTerms(i.exceptions);
  return latest.findings.map((f): RiskRowDto => {
    const present = snaps.filter(s => s.findings.some(x => idOf(x) === idOf(f)));
    const status: RiskStatus = effectiveRiskStatus({ findingId: f.findingId, projectId: f.projectId, observedIn: latest.ref }, terms, i.asOfUtc, null).status;
    return {
      riskId: idOf(f), findingId: f.findingId, projectId: f.projectId, severity: f.severity, status,
      firstSeenUtc: present[0].ref.collectedAtUtc, lastSeenUtc: latest.ref.collectedAtUtc, snapshotsPresent: present.length, evidence: { snapshotId: latest.ref.snapshotId, contentHash: latest.ref.contentHash },
    };
  });
}

const zeroBy = (): Record<Severity, number> => ({ CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 });
const isOpenStatus = (s: RiskStatus): boolean => s === 'RISK_OPEN' || s === 'RISK_ACCEPTED_EXPIRED_OPEN';

export function risksDto(i: RiskInputs, topRisks: RisksDto['topRisks']): RisksDto {
  const snaps = withFindings(i.snapshots); const terms = toTerms(i.exceptions);
  const series: RiskSnapshotDto[] = snaps.map((s, idx) => {
    const prev = idx > 0 ? snaps[idx - 1] : null;
    const comparable = prev !== null && isEvidencePairComparable(prev.ref, s.ref).comparable;
    const prevIds = comparable ? new Set((prev as EvidenceSnapshotView).findings.map(idOf)) : new Set<string>();
    let open = 0, persistent = 0, notVerifiable = 0; const by = zeroBy();
    for (const f of s.findings) {
      const st = effectiveRiskStatus({ findingId: f.findingId, projectId: f.projectId, observedIn: s.ref }, terms, s.ref.collectedAtUtc, null).status;
      if (st === 'NOT_VERIFIABLE') notVerifiable++;
      if (isOpenStatus(st)) { open++; by[isSeverity(f.severity) ? f.severity : UNKNOWN_SEVERITY_ORDERED_AS]++; if (prevIds.has(idOf(f))) persistent++; }
    }
    return { evidence: s.ref, open, persistent, notVerifiable, bySeverity: by };
  });
  return { staleAfterMs: STALE_AFTER_MS, snapshots: series, topRisks };
}

// ---- dashboard -----------------------------------------------------------------------------------------------------------------------------------

export interface DashboardBuild { data: DashboardData; input: DashboardInput }

export async function buildGovernanceDashboard(ports: ReportingPorts, auth: DashboardAuth, gate: SectionGate, nowMs: number): Promise<DashboardBuild> {
  const asOfUtc = iso(nowMs);
  // Exceptions are read first (when licensed and available): the risk status uses them. No exception is ever invented.
  const exceptionsSec = await guarded<{ page: ReturnType<typeof pageOf<ExceptionRowDto>>; expiryWarningDays: number }>(gate, auth.campaigns, async () => {
    const r = await ports.decisions.exceptions();
    if (!r.available) return notAvailable();
    const p = pageExceptions(r.value.rows, { limit: DASHBOARD_PAGE_LIMIT });
    if (!p.ok) return { status: 'ERROR', code: p.code };
    return { status: 'OK', data: { page: p.page, expiryWarningDays: r.value.expiryWarningDays } };
  });
  let exceptionRows: ExceptionRowDto[] = [];
  let exceptionsReadFailed = false;
  if (exceptionsSec.status === 'OK') { const o = await safeOutcome(() => ports.decisions.exceptions()); if ('code' in o) exceptionsReadFailed = true; else if (o.value.available) exceptionRows = o.value.value.rows; }

  let snapshotsList: Awaited<ReturnType<ReportingPorts['evidence']['recentSnapshots']>> | null = null; let evidenceFailure: Section<never> | null = null;
  try { snapshotsList = await ports.evidence.recentSnapshots(RISK_HISTORY_SNAPSHOTS); } catch (e) { evidenceFailure = { status: 'ERROR', code: READER_FAILED }; }
  const snaps = snapshotsList ? snapshotsList.snapshots : [];

  const datasets: Section<DashboardInput['datasets'] extends Section<infer T> ? T : never> = evidenceFailure ?? { status: 'OK', data: snaps.length === 0 ? [] : [...snaps[snaps.length - 1].datasets] };
  let risks: Section<RisksDto>;
  if (evidenceFailure) risks = evidenceFailure;
  else if (exceptionsReadFailed) risks = { status: 'ERROR', code: READER_FAILED };   // risk rows without the exceptions overlay would show accepted risks as open
  else if (snaps.length > 0 && withFindings(snaps).length === 0) risks = { status: 'NOT_AVAILABLE', text: 'NOT AVAILABLE: findings are not derived for this evidence layout.' };
  else {
    const rows = riskRows({ snapshots: snaps, exceptions: exceptionRows, asOfUtc });
    const p = pageRisks(rows, { limit: DASHBOARD_PAGE_LIMIT });
    risks = p.ok ? { status: 'OK', data: risksDto({ snapshots: snaps, exceptions: exceptionRows, asOfUtc }, p.page) } : { status: 'ERROR', code: p.code };
  }

  const campaigns = await guarded<NonNullable<DashboardInput['campaigns'] extends Section<infer T> ? T : never>>(gate, auth.campaigns, async () => {
    const r = await ports.campaigns.campaigns();
    if (!r.available) return notAvailable();
    const p = pageCampaigns(r.value.rows, { limit: DASHBOARD_PAGE_LIMIT });
    return p.ok ? { status: 'OK', data: { page: p.page, activeTotal: r.value.activeTotal, overdueTotal: r.value.overdueTotal } } : { status: 'ERROR', code: p.code };
  });
  const remediation = await guarded<NonNullable<DashboardInput['remediation'] extends Section<infer T> ? T : never>>(gate, auth.campaigns, async () => {
    const r = await ports.decisions.remediation();
    if (!r.available) return notAvailable();
    const p = pageRemediation(r.value.rows, { limit: DASHBOARD_PAGE_LIMIT });
    return p.ok ? { status: 'OK', data: { page: p.page, verifiedMaxAgeMs: r.value.verifiedMaxAgeMs } } : { status: 'ERROR', code: p.code };
  });
  const audit = await guarded<NonNullable<DashboardInput['audit'] extends Section<infer T> ? T : never>>(gate, auth.audit, async () => {
    const r = await ports.decisions.audit();
    return r.available ? { status: 'OK', data: r.value.availability } : notAvailable();
  });
  let collection: DashboardInput['collection'];
  try {
    const h = await ports.collection.health();
    collection = { status: 'OK', data: h ?? { scheduleEnabled: false, expectedIntervalMs: null, lastSuccessAtUtc: null, lastFailureAtUtc: null, lastFailureCode: null, consecutiveFailures: 0, recentRuns: [], evidence: null } };
  } catch (e) { collection = { status: 'ERROR', code: READER_FAILED }; logReaderFailure('collection.health', e); }

  const input: DashboardInput = { asOfUtc, access: { allow: true }, datasets, risks, campaigns, exceptions: exceptionsSec as DashboardInput['exceptions'], remediation, collection, audit };
  const viewModel = buildDashboardViewModel(input);

  const retention = await retentionDisplay(ports);
  const exportAvailability = await exportAvailabilityOf(ports);
  const governanceWired = [campaigns, remediation, audit].some(s => s.status === 'OK');
  return {
    input,
    data: {
      viewModel, retention, exportAvailability,
      provenance: {
        evidence: 'STORED_EVIDENCE', governanceRecords: governanceWired ? 'READER_WIRED' : 'NOT_AVAILABLE',
        text: governanceWired ? 'Evidence figures come from the stored evidence of this site. Governance records come from the records stored by this app.' : 'Evidence figures come from the stored evidence of this site. No governance records are available: ' + NOT_AVAILABLE_TEXT + '.',
      },
    },
  };
}
const pageOf = <T>(p: { items: T[] }) => p;
async function safeOutcome<T>(fn: () => Promise<T>): Promise<{ value: T } | { code: string }> { try { return { value: await fn() }; } catch (e) { return { code: READER_FAILED }; } }
async function safe<T>(fn: () => Promise<T>): Promise<T | null> { const o = await safeOutcome(fn); return 'value' in o ? o.value : null; }

async function retentionDisplay(ports: ReportingPorts): Promise<RetentionDisplay | null> {
  const r = await safe(() => ports.evidence.retentionOfLatestRun());
  if (!r) return null;
  return { runId: r.runId, state: r.state, text: RETENTION_STATE_TEXT[r.state], evidenceAsOfUtc: r.evidenceAsOfUtc, ageDays: r.ageDays };
}
async function exportAvailabilityOf(ports: ReportingPorts): Promise<ExportAvailability> {
  const o = await safeOutcome(() => ports.evidence.latestExportableRun());
  if ('code' in o) return { available: false, runRef: null, text: EXPORT_AVAILABILITY_UNKNOWN_TEXT, code: READER_FAILED };   // a failed read is not "no run to export"
  const run = o.value;
  return run ? { available: true, runRef: run, text: 'The newest committed run can be exported in the enterprise pack format.' } : { available: false, runRef: null, text: EXPORT_NOT_AVAILABLE_TEXT };
}

// ---- paged lists -----------------------------------------------------------------------------------------------------------------------------------

export type ListKind = 'risks' | 'campaigns' | 'decisions' | 'exceptions' | 'remediation' | 'audit';
export type ListFailure = { ok: false; code: string; text?: undefined };
export type ListResult = { ok: true; tiles: TileViewModel[]; rowCount: number; nextCursor: string | null; total: number | null } | ListFailure | { ok: false; code: 'NOT_AVAILABLE'; text: string };

const FILTERS: Record<ListKind, Readonly<Record<string, readonly string[] | 'string'>>> = {
  risks: { status: ['RISK_OPEN', 'RISK_ACCEPTED_ACTIVE', 'RISK_ACCEPTED_EXPIRED_OPEN', 'RESOLVED_VERIFIED', 'NOT_VERIFIABLE'], severity: SEVERITY_ORDER },
  campaigns: { state: ['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED'] },
  decisions: { campaignId: 'string', decision: ['ACCEPT_RISK', 'PLAN_REMEDIATION', 'FALSE_POSITIVE', 'DEFER'] },
  exceptions: { expiresBeforeUtc: 'string' },
  remediation: { status: ['PLANNED', 'IN_PROGRESS', 'DONE_UNVERIFIED', 'ABANDONED'] },
  audit: { fromUtc: 'string', toUtc: 'string', outcome: ['ALLOWED', 'DENIED', 'FAILED'] },
};
const UI_ENVELOPE_KEYS = new Set(['uiReqId', 'correlationId', 'ui_req_id', 'correlation_id']);

export interface ParsedPageRequest { page: RequestedPage; filter: Record<string, string> }
/** Strict request validation: unknown keys, a malformed limit or cursor, and filter values outside the allowed set are refused (never ignored). */
export function parsePageRequest(kind: ListKind, payload: unknown): { ok: true; value: ParsedPageRequest } | { ok: false; code: 'REQUEST_INVALID' } {
  const bad = { ok: false as const, code: 'REQUEST_INVALID' as const };
  if (payload === undefined || payload === null) return { ok: true, value: { page: {}, filter: {} } };
  if (typeof payload !== 'object' || Array.isArray(payload)) return bad;
  const p = payload as Record<string, unknown>;
  for (const k of Object.keys(p)) if (k !== 'cursor' && k !== 'limit' && k !== 'filter' && !UI_ENVELOPE_KEYS.has(k)) return bad;
  if (p.cursor !== undefined && p.cursor !== null && (typeof p.cursor !== 'string' || p.cursor.length === 0 || p.cursor.length > 2048)) return bad;
  if (p.limit !== undefined && (typeof p.limit !== 'number' || !Number.isInteger(p.limit))) return bad;
  const filter: Record<string, string> = {};
  if (p.filter !== undefined && p.filter !== null) {
    if (typeof p.filter !== 'object' || Array.isArray(p.filter)) return bad;
    const allowed = FILTERS[kind];
    for (const [k, v] of Object.entries(p.filter as Record<string, unknown>)) {
      const rule = allowed[k];
      if (rule === undefined || typeof v !== 'string' || v.length === 0 || v.length > 64) return bad;
      if (rule !== 'string' && !(rule as readonly string[]).includes(v)) return bad;
      filter[k] = v;
    }
  }
  return { ok: true, value: { page: { cursor: (p.cursor ?? null) as string | null, ...(p.limit !== undefined ? { limit: p.limit as number } : {}) }, filter } };
}

const failOf = (code: string): ListFailure => ({ ok: false as const, code });
const tilesFor = (input: DashboardInput, ids: string[]): TileViewModel[] => buildDashboardViewModel(input).tiles.filter(t => ids.includes(t.id));
const loading = { status: 'LOADING' } as const;
const baseInput = (asOfUtc: string): DashboardInput => ({ asOfUtc, access: { allow: true }, datasets: loading, risks: loading, campaigns: loading, exceptions: loading, remediation: loading, collection: loading, audit: loading });

/** One page of one list. The caller has ALREADY obtained the ALLOW for the capability of the list; nothing is read here before that. */
export async function listPage(ports: ReportingPorts, kind: ListKind, payload: unknown, nowMs: number): Promise<ListResult> {
  const parsed = parsePageRequest(kind, payload);
  if (parsed.ok === false) return failOf(parsed.code);
  const { page, filter } = parsed.value; const asOfUtc = iso(nowMs);
  type Done = { ok: true; rows: number; next: string | null; total: number | null };
  const done = <T>(p: PageResult<T>): Done | ListFailure => (p.ok ? { ok: true as const, rows: p.page.items.length, next: p.page.nextCursor, total: p.page.total } : failOf(p.code));
  switch (kind) {
    case 'risks': {
      const l = await ports.evidence.recentSnapshots(RISK_HISTORY_SNAPSHOTS);
      const ex = await ports.decisions.exceptions();
      const exceptions = ex.available ? ex.value.rows : [];
      const inputs = { snapshots: l.snapshots, exceptions, asOfUtc };
      const p = pageRisks(riskRows(inputs), page, { ...(filter.status ? { status: filter.status as RiskStatus } : {}), ...(filter.severity ? { severity: filter.severity as Severity } : {}) });
      const d = done(p); if (d.ok === false) return d;
      const dto = risksDto(inputs, (p as { ok: true; page: RisksDto['topRisks'] }).page);
      return { ok: true, tiles: tilesFor({ ...baseInput(asOfUtc), risks: { status: 'OK', data: dto } }, ['RISKS']), rowCount: d.rows, nextCursor: d.next, total: d.total };
    }
    case 'campaigns': {
      const r = await ports.campaigns.campaigns();
      if (!r.available) return { ok: false, code: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT };
      const p = pageCampaigns(r.value.rows, page, filter.state ? { state: filter.state as CampaignRowDto['state'] } : {});
      const d = done(p); if (d.ok === false) return d;
      const sec: Section<{ page: (typeof p extends { ok: true; page: infer P } ? P : never); activeTotal: number | null; overdueTotal: number | null }> = { status: 'OK', data: { page: (p as { ok: true; page: never }).page, activeTotal: r.value.activeTotal, overdueTotal: r.value.overdueTotal } };
      return { ok: true, tiles: tilesFor({ ...baseInput(asOfUtc), campaigns: sec as DashboardInput['campaigns'] }, ['CAMPAIGNS', 'REVIEW_PROGRESS']), rowCount: d.rows, nextCursor: d.next, total: d.total };
    }
    case 'decisions': {
      const r = await ports.decisions.decisions();
      if (!r.available) return { ok: false, code: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT };
      const d = done(pageDecisions(r.value as DecisionRowDto[], page, { ...(filter.campaignId ? { campaignId: filter.campaignId } : {}), ...(filter.decision ? { decision: filter.decision as DecisionRowDto['decision'] } : {}) }));
      return d.ok === true ? { ok: true, tiles: [], rowCount: d.rows, nextCursor: d.next, total: d.total } : d;
    }
    case 'exceptions': {
      const r = await ports.decisions.exceptions();
      if (!r.available) return { ok: false, code: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT };
      const p = pageExceptions(r.value.rows, page, filter.expiresBeforeUtc ? { expiresBeforeUtc: filter.expiresBeforeUtc } : {});
      const d = done(p); if (d.ok === false) return d;
      return { ok: true, tiles: tilesFor({ ...baseInput(asOfUtc), exceptions: { status: 'OK', data: { page: (p as { ok: true; page: never }).page, expiryWarningDays: r.value.expiryWarningDays } } as DashboardInput['exceptions'] }, ['EXCEPTIONS']), rowCount: d.rows, nextCursor: d.next, total: d.total };
    }
    case 'remediation': {
      const r = await ports.decisions.remediation();
      if (!r.available) return { ok: false, code: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT };
      const p = pageRemediation(r.value.rows as RemediationRowDto[], page, filter.status ? { status: filter.status as RemediationRowDto['status'] } : {});
      const d = done(p); if (d.ok === false) return d;
      return { ok: true, tiles: tilesFor({ ...baseInput(asOfUtc), remediation: { status: 'OK', data: { page: (p as { ok: true; page: never }).page, verifiedMaxAgeMs: r.value.verifiedMaxAgeMs } } as DashboardInput['remediation'] }, ['REMEDIATION']), rowCount: d.rows, nextCursor: d.next, total: d.total };
    }
    case 'audit': {
      const r = await ports.decisions.audit();
      if (!r.available) return { ok: false, code: 'NOT_AVAILABLE', text: NOT_AVAILABLE_TEXT };
      const d = done(pageAuditHistory(r.value.rows as AuditRowDto[], page, { ...(filter.fromUtc ? { fromUtc: filter.fromUtc } : {}), ...(filter.toUtc ? { toUtc: filter.toUtc } : {}), ...(filter.outcome ? { outcome: filter.outcome as AuditRowDto['outcome'] } : {}) }));
      return d.ok === true ? { ok: true, tiles: [], rowCount: d.rows, nextCursor: d.next, total: d.total } : d;
    }
  }
}

export type { EvidenceRef };
