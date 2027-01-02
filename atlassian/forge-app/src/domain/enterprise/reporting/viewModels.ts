/**
 * Governance dashboard VIEW MODELS: pure functions from server DTOs to display models. No I/O, no clock (the as-of time is an input), no permission logic
 * (an AuthDecision-derived `access` value is an input; a denial hides every value), no state-transition logic.
 *
 * Properties of this module (the tests pin each of them):
 *  - NO composite compliance score, grade or rating. Counts and states only, each with the evidence it comes from.
 *  - Every metric carries its evidence citation(s) or states why it has none (`evidenceUnavailable`), and at least one limitation.
 *  - Trends are shown only between COMPARABLE snapshots (Lane 1 isEvidencePairComparable); across a break the change is "Not compared" with the reason.
 *  - Unknown, partial, stale, legacy and failed states are shown as such and never as good news. A count of zero on incomplete coverage is worded as
 *    "none found in the parts that were read".
 *  - A remediation result is shown as resolved ONLY when its evidence is sufficient for VERIFY_REMEDIATION (Lane 1 isEvidenceSufficient) and current;
 *    otherwise it is shown as not verifiable, whatever the DTO says.
 *  - Display states: LOADING, DENIED, ERROR, EMPTY, PARTIAL, STALE, READY. Status is carried by a text label AND a symbol, never by colour alone.
 * The UI components (src/gadget-ui/src/enterprise) render these models and decide nothing.
 */
import { isSeverity } from '../severity';
import { COVERAGE_DATASETS, LEGACY_STATEMENT, type CoverageState } from '../../../resolvers/coverage';
import type { AuthDenialReason, Page } from '../sharedContracts';
import type { JobStateName } from '../sharedContracts';
import { isEvidencePairComparable, isEvidenceSufficient, type DatasetName, type EvidenceRef } from '../evidenceRef';
import { parseUtcIso } from '../canonical';
import { authorityNotice, authorityOfRef } from '../collection/authority';
import type { RiskStatus } from '../exceptionStatus';
import { SEVERITY_ORDER, type CampaignRowDto, type EvidenceKey, type ExceptionRowDto, type PageKind, type RemediationRowDto, type RiskRowDto, type Severity } from './pagination';

export type Section<T> = { status: 'LOADING' } | { status: 'DENIED'; reason: AuthDenialReason } | { status: 'ERROR'; code: string } | { status: 'OK'; data: T }
  /** R66: the server states that no data exists for this section (no governance data collected, or no adapter is wired). Never rendered as zero. */
  | { status: 'NOT_AVAILABLE'; text: string }
  /** R66: the server states that this section needs an active subscription (text supplied by the server's denial envelope). */
  | { status: 'LICENSE_REQUIRED'; text: string };

export interface DatasetStatusDto { kind: DatasetName; coverage: CoverageState; reason: string | null; collectedAtUtc: string | null; maxAgeMs: number; evidence: EvidenceRef | null }
export interface RiskSnapshotDto { evidence: EvidenceRef; open: number; persistent: number; notVerifiable: number; bySeverity: Record<Severity, number> }
export interface RisksDto { staleAfterMs: number; /** Chronological, oldest first. */ snapshots: RiskSnapshotDto[]; topRisks: Page<RiskRowDto> }
export interface CampaignsDto { page: Page<CampaignRowDto>; activeTotal: number | null; overdueTotal: number | null }
export interface ExceptionsDto { page: Page<ExceptionRowDto>; expiryWarningDays: number }
export interface RemediationDto { page: Page<RemediationRowDto>; verifiedMaxAgeMs: number }
export interface CollectionHealthDto { scheduleEnabled: boolean; expectedIntervalMs: number | null; lastSuccessAtUtc: string | null; lastFailureAtUtc: string | null; lastFailureCode: string | null; consecutiveFailures: number; recentRuns: Array<{ state: JobStateName; startedAtUtc: string }>; evidence: EvidenceRef | null;
  /** REL-24: stored collection records THIS version cannot read (a newer or otherwise different version wrote them): how many, and the closed codes. Never empty, finished or complete: the page says it. */
  unreadable?: { jobs: number; records: string[]; codes: string[] } }
export interface AuditAvailabilityDto { available: boolean; oldestEventAtUtc: string | null; newestEventAtUtc: string | null; totalEvents: number | null; retentionDays: number; exportable: boolean; chainLinksVerified: boolean | null }
export interface DashboardInput {
  asOfUtc: string;
  /** From the server's AuthDecision for VIEW_EVIDENCE / VIEW_CAMPAIGNS; the view model never decides it. */
  access: { allow: boolean; reason?: AuthDenialReason };
  datasets: Section<DatasetStatusDto[]>; risks: Section<RisksDto>; campaigns: Section<CampaignsDto>; exceptions: Section<ExceptionsDto>;
  remediation: Section<RemediationDto>; collection: Section<CollectionHealthDto>; audit: Section<AuditAvailabilityDto>;
}

export const TILE_IDS = ['DATASET_COVERAGE', 'RISKS', 'CAMPAIGNS', 'REVIEW_PROGRESS', 'EXCEPTIONS', 'REMEDIATION', 'COLLECTION_HEALTH', 'AUDIT_EVIDENCE'] as const;
export type TileId = typeof TILE_IDS[number];
export type TileState = 'LOADING' | 'DENIED' | 'ERROR' | 'EMPTY' | 'PARTIAL' | 'STALE' | 'READY';
export type StatusKind = 'ok' | 'attention' | 'unknown' | 'denied' | 'info' | 'pending';
export interface EvidenceCitation { evidenceId: string; contentHash: string; collectedAtUtc: string | null; coverageLabel: string | null }
export interface MetricViewModel { id: string; label: string; value: string; detail: string | null; evidence: EvidenceCitation[]; evidenceUnavailable: string | null; limitations: string[] }
export interface RowViewModel { id: string; cells: string[]; statusLabel: string | null; statusKind: StatusKind | null }
export interface TrendRow { id: string; label: string; comparable: boolean; change: string; detail: string | null }
export interface TileViewModel {
  id: TileId; title: string; state: TileState; statusKind: StatusKind; statusSymbol: string; statusLabel: string; summary: string;
  metrics: MetricViewModel[];
  table: { caption: string; columns: string[]; rows: RowViewModel[] } | null;
  trend: { caption: string; rows: TrendRow[] } | null;
  pager: { kind: PageKind; nextCursor: string | null; total: number | null; shown: number } | null;
  evidence: EvidenceCitation[]; limitations: string[]; notice: string | null;
  /** Presentation flags decided here so a component never branches on a state value. */
  busy: boolean; emphasis: boolean; showEvidence: boolean;
}
export interface DashboardViewModel { asOfUtc: string; banner: string; tiles: TileViewModel[] }

export const BANNER = 'These tiles show counts and states together with the evidence they come from. There is no combined rating: a count says nothing about the parts of the site that were not read.';
const SYMBOL: Record<StatusKind, string> = { ok: '✓', attention: '!', unknown: '?', denied: '×', info: 'i', pending: '…' };
const STATE_LABEL: Record<TileState, string> = { LOADING: 'Loading', DENIED: 'Not permitted', ERROR: 'Could not be loaded', EMPTY: 'No data yet', PARTIAL: 'Partly established', STALE: 'Out of date', READY: 'Current' };
const STATE_KIND: Record<TileState, StatusKind> = { LOADING: 'pending', DENIED: 'denied', ERROR: 'unknown', EMPTY: 'info', PARTIAL: 'attention', STALE: 'attention', READY: 'ok' };
const TITLES: Record<TileId, string> = {
  DATASET_COVERAGE: 'Evidence coverage and freshness', RISKS: 'Open and persistent risks', CAMPAIGNS: 'Review campaigns', REVIEW_PROGRESS: 'Review progress',
  EXCEPTIONS: 'Exceptions and expiry', REMEDIATION: 'Remediation progress', COLLECTION_HEALTH: 'Scheduled collection', AUDIT_EVIDENCE: 'Audit evidence availability',
};
const DATASET_LABEL: Record<DatasetName, string> = { accounts: 'Accounts', projects: 'Projects', projectSchemeMapping: 'Project-to-scheme mapping', projectRoles: 'Project roles', permissionSchemes: 'Permission schemes' };
const SEVERITY_LABEL: Record<Severity, string> = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low', INFO: 'Informational' };
const RISK_LABEL = (s: RiskStatus, evidenceId: string): string => s === 'RISK_OPEN' ? 'Open' : s === 'RISK_ACCEPTED_ACTIVE' ? 'Accepted until expiry' : s === 'RISK_ACCEPTED_EXPIRED_OPEN' ? 'Acceptance expired: open again' : s === 'RESOLVED_VERIFIED' ? `Resolved (checked against evidence ${evidenceId}; coverage limits apply)` : s === 'NOT_VERIFIABLE' ? 'Cannot be verified' : 'Unknown status';

// ---- helpers ---------------------------------------------------------------------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatUtcLabel(iso: unknown): string {
  const ms = parseUtcIso(iso);
  if (ms === null) return 'unknown';
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}
const dayOf = (iso: unknown): string => { const ms = parseUtcIso(iso); return ms === null ? 'unknown' : formatUtcLabel(iso).split(',')[0]; };
const ageLabel = (ms: number): string => { const d = Math.floor(ms / 86_400_000); if (d >= 1) return `${d} day${d === 1 ? '' : 's'} ago`; const h = Math.floor(ms / 3_600_000); return h >= 1 ? `${h} hour${h === 1 ? '' : 's'} ago` : 'less than an hour ago'; };
const thousands = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const isStr = (s: unknown): s is string => typeof s === 'string' && s.length > 0;
const safeCode = (c: unknown): string => (typeof c === 'string' && /^[A-Z0-9_]{3,64}$/.test(c) ? c : 'UNKNOWN');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function cite(e: EvidenceRef): EvidenceCitation {
  return { evidenceId: e.snapshotId, contentHash: e.contentHash, collectedAtUtc: e.collectedAtUtc, coverageLabel: e.coverage.legacy ? 'Legacy (completeness not verified)' : authorityOfRef(e) === 'LEGACY_UNKNOWN' ? `Coverage state: ${e.coverage.overall} (collection authority not established)` : `Coverage state: ${e.coverage.overall}` };
}
const citeKey = (k: EvidenceKey): EvidenceCitation => ({ evidenceId: k.snapshotId, contentHash: k.contentHash, collectedAtUtc: null, coverageLabel: null });
const uniq = (cs: EvidenceCitation[], max = 12): EvidenceCitation[] => { const seen = new Set<string>(); const out: EvidenceCitation[] = []; for (const c of cs) { const k = `${c.evidenceId}|${c.contentHash}`; if (!seen.has(k) && out.length < max) { seen.add(k); out.push(c); } } return out; };
const validKey = (k: unknown): k is EvidenceKey => !!k && typeof k === 'object' && isStr((k as EvidenceKey).snapshotId) && /^[0-9a-f]{64}$/.test(String((k as EvidenceKey).contentHash));

function tile(id: TileId, state: TileState, p: Partial<TileViewModel> = {}): TileViewModel {
  const kind = p.statusKind ?? STATE_KIND[state];
  return { id, title: TITLES[id], state, statusKind: kind, statusSymbol: SYMBOL[kind], statusLabel: p.statusLabel ?? STATE_LABEL[state], summary: p.summary ?? '', metrics: p.metrics ?? [], table: p.table ?? null, trend: p.trend ?? null, pager: p.pager ?? null, evidence: p.evidence ?? [], limitations: p.limitations ?? ['A tile shows what the evidence it cites shows, and nothing else.'], notice: p.notice ?? null,
    busy: state === 'LOADING', emphasis: kind === 'attention', showEvidence: state !== 'LOADING' && state !== 'DENIED' && state !== 'ERROR' };
}
const metric = (id: string, label: string, value: string, o: { detail?: string | null; evidence?: EvidenceCitation[]; unavailable?: string; limitations: string[] }): MetricViewModel => {
  const evidence = uniq(o.evidence ?? []);
  return { id, label, value, detail: o.detail ?? null, evidence, evidenceUnavailable: evidence.length > 0 ? null : (o.unavailable ?? 'No evidence reference is recorded for this value.'), limitations: o.limitations };
};

const INCOMPLETE_NOTE = 'Coverage of this evidence is not complete: counts say nothing about the parts of the site that were not read.';
// S1b: a snapshot whose collection authority cannot be established (legacy hash/schema; the stored context is only a schema placeholder) always carries the approved notice.
const authorityUnknown = (e: EvidenceRef): boolean => authorityOfRef(e) === 'LEGACY_UNKNOWN';
const coverageOk = (e: EvidenceRef) => !e.coverage.legacy && e.coverage.overall === 'COMPLETE';
const coverageLimitation = (e: EvidenceRef | null): string[] => {
  if (!e) return ['No evidence reference is available for this value.'];
  const base = e.coverage.legacy ? [LEGACY_STATEMENT + '.'] : e.coverage.overall !== 'COMPLETE' ? [INCOMPLETE_NOTE] : ['Covers what the app could read: accounts returned by Jira user search and the projects visible to the app.'];
  return authorityUnknown(e) ? [...base, authorityNotice('LEGACY_UNKNOWN') as string] : base;
};

function nonSection(id: TileId, s: Section<unknown>): TileViewModel | null {
  if (!s || typeof s !== 'object') return tile(id, 'ERROR', { summary: 'Could not be loaded (SECTION_MISSING).' });
  if (s.status === 'LOADING') return tile(id, 'LOADING', { summary: 'Loading. No values are shown until the evidence has been read.' });
  if (s.status === 'DENIED') return deniedTile(id);
  if (s.status === 'ERROR') return tile(id, 'ERROR', { summary: `Could not be loaded (${safeCode((s as { code?: unknown }).code)}).` });
  if (s.status === 'NOT_AVAILABLE') return tile(id, 'EMPTY', { statusLabel: 'Not available', summary: typeof (s as { text?: unknown }).text === 'string' && (s as { text: string }).text !== '' ? (s as { text: string }).text : 'NOT AVAILABLE', limitations: ['Nothing is shown for a section that has no data. A missing section is not a count of zero.'] });
  if (s.status === 'LICENSE_REQUIRED') return tile(id, 'DENIED', { statusLabel: 'Subscription required', summary: typeof (s as { text?: unknown }).text === 'string' && (s as { text: string }).text !== '' ? (s as { text: string }).text : 'This feature needs an active subscription.', limitations: ['Nothing is shown for a feature that needs a subscription.'] });
  return s.status === 'OK' ? null : tile(id, 'ERROR', { summary: 'Could not be loaded (SECTION_STATUS_UNKNOWN).' });
}
const deniedTile = (id: TileId) => tile(id, 'DENIED', { summary: 'You do not have permission to see this. No values are shown.', limitations: ['Nothing is shown to a viewer who is not permitted to see it.'] });

// ---- tiles ------------------------------------------------------------------------------------------------------------------------------------------

function freshnessOf(d: DatasetStatusDto, asOf: number): 'FRESH' | 'STALE' | 'UNKNOWN' {
  const at = parseUtcIso(d.collectedAtUtc);
  if (at === null || at > asOf || !Number.isFinite(d.maxAgeMs) || d.maxAgeMs <= 0) return 'UNKNOWN';
  return asOf - at > d.maxAgeMs ? 'STALE' : 'FRESH';
}

function datasetTile(data: DatasetStatusDto[], asOf: number): TileViewModel {
  if (!Array.isArray(data) || data.length === 0) return tile('DATASET_COVERAGE', 'EMPTY', { summary: 'No dataset has been collected yet, so there is no coverage to show.', limitations: ['Coverage is shown only for evidence that has been collected.'] });
  const rows: RowViewModel[] = []; let complete = 0, stale = 0, unknownAge = 0; let oldest: number | null = null; const cites: EvidenceCitation[] = [];
  for (const kind of COVERAGE_DATASETS) {
    const d = data.find(x => x && x.kind === kind);
    if (!d) { rows.push({ id: kind, cells: [DATASET_LABEL[kind], 'Not collected', 'Age unknown', 'unknown'], statusLabel: 'Not established', statusKind: 'unknown' }); unknownAge++; continue; }
    const cov: CoverageState = d.coverage === 'COMPLETE' || d.coverage === 'PARTIAL' || d.coverage === 'FAILED' ? d.coverage : 'UNKNOWN';
    const fr = freshnessOf(d, asOf);
    if (cov === 'COMPLETE') complete++;
    if (fr === 'STALE') stale++; if (fr === 'UNKNOWN') unknownAge++;
    const at = parseUtcIso(d.collectedAtUtc); if (at !== null && (oldest === null || at < oldest)) oldest = at;
    if (d.evidence) cites.push(cite(d.evidence));
    const covLabel = cov === 'COMPLETE' ? 'Complete for what the app can read' : cov === 'PARTIAL' ? 'Partly read' : cov === 'FAILED' ? 'Read failed' : 'Not established';
    const frLabel = fr === 'FRESH' ? 'Current' : fr === 'STALE' ? 'Out of date' : 'Age unknown';
    rows.push({ id: kind, cells: [DATASET_LABEL[kind], covLabel + (d.reason ? ` (${d.reason})` : ''), frLabel, formatUtcLabel(d.collectedAtUtc)], statusLabel: cov === 'COMPLETE' ? (fr === 'FRESH' ? 'Complete for what the app can read, evidence current' : fr === 'STALE' ? 'Complete for what the app can read, evidence out of date' : 'Complete for what the app can read, age unknown') : covLabel, statusKind: cov === 'COMPLETE' && fr === 'FRESH' ? 'ok' : cov === 'COMPLETE' ? 'attention' : cov === 'FAILED' ? 'attention' : 'attention' });
  }
  const state: TileState = complete < COVERAGE_DATASETS.length || unknownAge > 0 ? 'PARTIAL' : stale > 0 ? 'STALE' : 'READY';
  const lim = ['Coverage and age are those recorded by the collector for each dataset. A dataset the app could not read is shown as such, not as empty.'];
  const ev = uniq(cites);
  const un = 'No evidence reference is recorded for these datasets.';
  return tile('DATASET_COVERAGE', state, {
    summary: `${complete} of ${COVERAGE_DATASETS.length} datasets are complete for what the app can read${stale > 0 ? `; ${plural(stale, 'dataset')} out of date` : ''}${unknownAge > 0 ? `; the age of ${plural(unknownAge, 'dataset')} could not be established` : ''}.`,
    statusLabel: state === 'READY' ? 'Complete for what the app can read, evidence current' : undefined,
    metrics: [
      metric('complete', 'Datasets complete for what the app can read', `${complete} of ${COVERAGE_DATASETS.length}`, { evidence: ev, unavailable: un, limitations: lim }),
      metric('stale', 'Datasets out of date', String(stale), { evidence: ev, unavailable: un, limitations: lim }),
      metric('oldest', 'Oldest collection', oldest === null ? 'unknown' : formatUtcLabel(new Date(oldest).toISOString()), { evidence: ev, unavailable: un, limitations: lim }),
    ],
    table: { caption: 'Coverage and freshness per dataset', columns: ['Dataset', 'Coverage', 'Freshness', 'Collected'], rows },
    evidence: ev, limitations: lim,
    notice: state === 'PARTIAL' ? 'Some datasets are not completely read or their age is not established. Findings and counts say nothing about the parts that were not read.' : null,
  });
}

const PAIR_REASON: Record<string, string> = {
  OLDER_INSUFFICIENT: 'coverage is not sufficient in the earlier snapshot', NEWER_INSUFFICIENT: 'coverage is not sufficient in the later snapshot', CONTEXT_MISMATCH: 'different collection context',
  SCHEMA_VERSION_MISMATCH: 'different evidence schema version', HASH_KIND_MISMATCH: 'different hash kind', NOT_CHRONOLOGICAL: 'snapshots are not in time order', SAME_SNAPSHOT: 'same snapshot',
};

function riskTile(d: RisksDto, asOf: number): TileViewModel {
  const snaps = Array.isArray(d?.snapshots) ? d.snapshots.filter(s => s && s.evidence && isCount(s.open) && isCount(s.persistent) && isCount(s.notVerifiable) && s.bySeverity) : [];
  if (snaps.length === 0) return tile('RISKS', 'EMPTY', { summary: 'No evidence snapshots are available, so no risk counts can be shown.', limitations: ['Risk counts come only from collected evidence.'] });
  const latest = snaps[snaps.length - 1]; const e = latest.evidence; const cites = [cite(e)];
  const lim = [...coverageLimitation(e), 'Counts are of findings from permission-scheme grants; they are not a measure of overall security.'];
  const ageMs = asOf - (parseUtcIso(e.collectedAtUtc) ?? NaN);
  const partial = !coverageOk(e);
  const stale = !partial && Number.isFinite(ageMs) && Number.isFinite(d.staleAfterMs) && ageMs > d.staleAfterMs;
  const state: TileState = partial ? 'PARTIAL' : stale ? 'STALE' : 'READY';
  const pairs: TrendRow[] = []; let comparableCount = 0;
  for (let i = 1; i < snaps.length; i++) {
    const o = snaps[i - 1], n = snaps[i];
    const cmp = isEvidencePairComparable(o.evidence, n.evidence);
    const label = `${dayOf(o.evidence.collectedAtUtc)} to ${dayOf(n.evidence.collectedAtUtc)}`;
    if (cmp.comparable) { comparableCount++; const diff = n.open - o.open; pairs.push({ id: `${o.evidence.snapshotId}>${n.evidence.snapshotId}`, label, comparable: true, change: diff === 0 ? 'No change in open' : diff > 0 ? `${diff} more open` : `${-diff} fewer open`, detail: null }); }
    else pairs.push({ id: `${o.evidence.snapshotId}>${n.evidence.snapshotId}`, label, comparable: false, change: 'Not compared', detail: `Not comparable: ${[...new Set(cmp.reasons.map(r => PAIR_REASON[r.code] ?? r.code))].join('; ')}.` });
  }
  const dist = SEVERITY_ORDER.map(s => `${SEVERITY_LABEL[s]} ${isCount(latest.bySeverity[s]) ? latest.bySeverity[s] : 0}`).join(', ');
  const rows = (Array.isArray(d.topRisks?.items) ? d.topRisks.items : []).filter(r => r && isStr(r.riskId));   // R76c: a row with an unknown severity is shown (labelled), never dropped
  const noneSummary = latest.open === 0 ? (partial ? 'No open risks were found in the parts that were read; this says nothing about the parts that were not read.' : 'No open risks among the checks that were evaluated.') : `${plural(latest.open, 'open risk')} in the evidence shown${partial ? ', which does not cover every part of the site' : ''}.`;
  const trendCites = snaps.slice(-12).map(s => cite(s.evidence));
  return tile('RISKS', state, {
    summary: noneSummary,
    metrics: [
      metric('open', 'Open risks', String(latest.open), { detail: `Evidence collected ${formatUtcLabel(e.collectedAtUtc)}`, evidence: cites, limitations: lim }),
      metric('persistent', 'Persistent risks', String(latest.persistent), { detail: 'Also present in the earlier comparable evidence', evidence: cites, limitations: [...lim, 'Persistence is established only against an earlier comparable snapshot.'] }),
      metric('not_verifiable', 'Cannot be verified', String(latest.notVerifiable), { detail: 'Findings whose state could not be checked against sufficient evidence', evidence: cites, limitations: lim }),
      metric('distribution', 'Open risks by severity', dist, { evidence: cites, limitations: lim }),
      metric('trend', 'Trend over comparable snapshots', pairs.length === 0 ? 'No earlier snapshot to compare' : `${plural(comparableCount, 'comparable comparison')} of ${pairs.length}`, { evidence: trendCites, limitations: ['Only snapshots with sufficient coverage, the same collection context and the same schema are compared. Across a break nothing is claimed.'] }),
    ],
    trend: pairs.length > 0 ? { caption: 'Change in open risks between consecutive snapshots', rows: pairs } : null,
    table: { caption: 'Highest-severity risks on this page', columns: ['Severity', 'Finding', 'Project ID', 'Status', 'Last seen'], rows: rows.map(r => ({ id: r.riskId, cells: [isSeverity(r.severity) ? SEVERITY_LABEL[r.severity] : 'Unknown severity', r.findingId, r.projectId, RISK_LABEL(r.status, r.evidence?.snapshotId ?? 'unknown'), dayOf(r.lastSeenUtc)], statusLabel: RISK_LABEL(r.status, r.evidence?.snapshotId ?? 'unknown'), statusKind: r.status === 'RISK_OPEN' || r.status === 'RISK_ACCEPTED_EXPIRED_OPEN' ? 'attention' : r.status === 'RESOLVED_VERIFIED' ? 'ok' : r.status === 'NOT_VERIFIABLE' ? 'unknown' : 'info' })) },
    pager: d.topRisks ? { kind: 'RISKS', nextCursor: d.topRisks.nextCursor ?? null, total: isCount(d.topRisks.total) ? d.topRisks.total : null, shown: rows.length } : null,
    evidence: cites,
    limitations: d.topRisks?.nextCursor ? [...lim, `Showing one page of ${d.topRisks.total ?? 'more'} risks; use the page control for the next page.`] : lim,
    notice: partial ? (e.coverage.legacy ? `${LEGACY_STATEMENT}. Coverage of the evidence shown is not complete.` : INCOMPLETE_NOTE) : null,
  });
}

const campaignRows = (d: CampaignsDto): CampaignRowDto[] => (Array.isArray(d?.page?.items) ? d.page.items : []).filter(r => r && isStr(r.campaignId) && isStr(r.title) && ['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED'].includes(r.state) && isCount(r.itemsTotal) && isCount(r.itemsDecided) && isCount(r.itemsApproved) && parseUtcIso(r.dueAtUtc) !== null && validKey(r.evidence));

function campaignTile(d: CampaignsDto, asOf: number): TileViewModel {
  const raw = Array.isArray(d?.page?.items) ? d.page.items.length : 0; const rows = campaignRows(d);
  if (raw === 0 && d?.page?.total === 0) return tile('CAMPAIGNS', 'EMPTY', { summary: 'No campaigns have been created.', limitations: ['Campaigns are created by an administrator; none exist.'] });
  const more = !!d?.page?.nextCursor; const invalid = raw - rows.length;
  const overdueOf = (r: CampaignRowDto) => r.state === 'ACTIVE' && (parseUtcIso(r.dueAtUtc) as number) < asOf;
  const pageActive = rows.filter(r => r.state === 'ACTIVE').length, pageOverdue = rows.filter(overdueOf).length;
  const activeSrv = isCount(d.activeTotal), overdueSrv = isCount(d.overdueTotal);
  const partial = (more && (!activeSrv || !overdueSrv)) || invalid > 0 || (d.activeTotal !== null && !activeSrv) || (d.overdueTotal !== null && !overdueSrv);
  const lim = ['Campaign state is as recorded; a campaign is overdue when it is active and its due date has passed.'];
  const cites = rows.map(r => citeKey(r.evidence));
  const un = 'No campaign with an evidence reference is on this page.';
  const active = activeSrv ? d.activeTotal as number : pageActive, overdue = overdueSrv ? d.overdueTotal as number : pageOverdue;
  return tile('CAMPAIGNS', partial ? 'PARTIAL' : 'READY', {
    statusKind: overdue > 0 ? 'attention' : undefined, statusLabel: overdue > 0 ? `Needs attention: ${overdue} overdue` : undefined,
    summary: `${plural(active, 'campaign')} active, ${overdue} overdue${partial ? ' (counts may cover this page only)' : ''}.`,
    metrics: [
      metric('active', 'Active campaigns', String(active), { detail: activeSrv ? 'Counted by the server across the whole list' : 'This page only', evidence: cites, unavailable: un, limitations: lim }),
      metric('overdue', 'Overdue campaigns', String(overdue), { detail: overdueSrv ? 'Counted by the server across the whole list' : 'This page only', evidence: cites, unavailable: un, limitations: lim }),
    ],
    table: { caption: 'Campaigns on this page', columns: ['Campaign', 'State', 'Due', 'Items decided'], rows: rows.map(r => {
      const od = overdueOf(r);
      const label = od ? `Overdue (due ${dayOf(r.dueAtUtc)})` : r.state === 'ACTIVE' ? `Active, due ${dayOf(r.dueAtUtc)}` : r.state === 'COMPLETED' ? 'Completed' : r.state === 'PLANNED' ? 'Planned' : 'Cancelled';
      return { id: r.campaignId, cells: [r.title, r.state === 'ACTIVE' ? 'Active' : r.state === 'COMPLETED' ? 'Completed' : r.state === 'PLANNED' ? 'Planned' : 'Cancelled', dayOf(r.dueAtUtc), `${r.itemsDecided} of ${r.itemsTotal}`], statusLabel: label, statusKind: od ? 'attention' : r.state === 'COMPLETED' ? 'ok' : 'info' };
    }) },
    pager: { kind: 'CAMPAIGNS', nextCursor: d.page.nextCursor ?? null, total: isCount(d.page.total) ? d.page.total : null, shown: rows.length },
    evidence: uniq(cites), limitations: more ? [...lim, 'Only one page of campaigns is shown; use the page control for the next page.'] : lim,
    notice: invalid > 0 ? `${plural(invalid, 'campaign record')} could not be shown because the data was malformed.` : partial ? 'Counts cover the campaigns on this page only.' : null,
  });
}

function progressTile(d: CampaignsDto): TileViewModel {
  const rows = campaignRows(d).filter(r => r.state === 'ACTIVE' || r.state === 'COMPLETED');
  const raw = Array.isArray(d?.page?.items) ? d.page.items.length : 0;
  const total = rows.reduce((a, r) => a + r.itemsTotal, 0), decided = rows.reduce((a, r) => a + r.itemsDecided, 0), approved = rows.reduce((a, r) => a + r.itemsApproved, 0);
  if (rows.length === 0 || total === 0) return tile('REVIEW_PROGRESS', 'EMPTY', { summary: 'No review items exist yet, so there is no progress to show.', limitations: ['Progress is counted over the review items of active and completed campaigns.'] });
  const more = !!d.page.nextCursor || raw > rows.length;
  const lim = ['Items decided means a decision is recorded; items approved means a different reviewer has approved it. Neither says the underlying risk is gone.', ...(more ? [`Counts cover the campaigns on this page only (${rows.length} of ${isCount(d.page.total) ? d.page.total : 'more'}).`] : [])];
  const cites = rows.map(r => citeKey(r.evidence)); const un = 'No campaign with an evidence reference is on this page.';
  return tile('REVIEW_PROGRESS', more ? 'PARTIAL' : 'READY', {
    summary: `${decided} of ${total} review items decided, ${approved} approved.`,
    metrics: [metric('decided', 'Items decided', `${decided} of ${total}`, { evidence: cites, unavailable: un, limitations: lim }), metric('approved', 'Items approved', `${approved} of ${total}`, { evidence: cites, unavailable: un, limitations: lim })],
    evidence: uniq(cites), limitations: lim, notice: more ? 'Progress covers the campaigns on this page only.' : null,
  });
}

function exceptionTile(d: ExceptionsDto, asOf: number): TileViewModel {
  const raw = Array.isArray(d?.page?.items) ? d.page.items : [];
  const rows = raw.filter(r => r && isStr(r.exceptionId) && parseUtcIso(r.expiresAtUtc) !== null && validKey(r.evidence));
  if (raw.length === 0 && d?.page?.total === 0) return tile('EXCEPTIONS', 'EMPTY', { summary: 'No exceptions are recorded.', limitations: ['An exception records a decision to accept a risk for a limited time.'] });
  const warnDays = isCount(d.expiryWarningDays) && d.expiryWarningDays > 0 ? d.expiryWarningDays : 14; const warnMs = warnDays * 86_400_000;
  let active = 0, expiring = 0, expired = 0;
  const trows: RowViewModel[] = rows.map(r => {
    const left = (parseUtcIso(r.expiresAtUtc) as number) - asOf;
    let label: string, kind: StatusKind;
    if (left <= 0) { expired++; label = 'Expired: risk is open again'; kind = 'attention'; }
    else { active++; if (left <= warnMs) { expiring++; const days = Math.floor(left / 86_400_000); label = days >= 1 ? `Expires in ${plural(days, 'day')}` : `Expires in ${plural(Math.max(1, Math.floor(left / 3_600_000)), 'hour')}`; kind = 'attention'; } else { label = `Active until ${dayOf(r.expiresAtUtc)}`; kind = 'info'; } }
    return { id: r.exceptionId, cells: [r.findingId, r.projectId, dayOf(r.acceptedAtUtc), dayOf(r.expiresAtUtc)], statusLabel: label, statusKind: kind };
  });
  const more = !!d.page.nextCursor || raw.length > rows.length;
  const lim = ['An exception records a decision to accept a risk; it does not resolve the risk. When it expires the risk is shown as open again.', ...(more ? ['Counts cover the exceptions on this page only.'] : [])];
  const cites = rows.map(r => citeKey(r.evidence)); const un = 'No exception with an evidence reference is on this page.';
  return tile('EXCEPTIONS', more ? 'PARTIAL' : 'READY', {
    statusKind: expired > 0 || expiring > 0 ? 'attention' : undefined, statusLabel: expired > 0 ? `Needs attention: ${expired} expired` : expiring > 0 ? `Needs attention: ${expiring} expiring` : undefined,
    summary: `${active} active, ${expiring} expiring within ${plural(warnDays, 'day')}, ${expired} expired.`,
    metrics: [
      metric('active', 'Active exceptions', String(active), { evidence: cites, unavailable: un, limitations: lim }),
      metric('expiring', `Expiring within ${plural(warnDays, 'day')}`, String(expiring), { evidence: cites, unavailable: un, limitations: lim }),
      metric('expired', 'Expired exceptions', String(expired), { detail: 'The risk is open again', evidence: cites, unavailable: un, limitations: lim }),
    ],
    table: { caption: 'Exceptions on this page, soonest expiry first', columns: ['Finding', 'Project ID', 'Accepted', 'Expires'], rows: trows },
    pager: { kind: 'EXCEPTIONS', nextCursor: d.page.nextCursor ?? null, total: isCount(d.page.total) ? d.page.total : null, shown: rows.length },
    evidence: uniq(cites), limitations: lim, notice: more ? 'Counts cover the exceptions on this page only.' : null,
  });
}

function remediationLabel(r: RemediationRowDto, asOf: number, maxAgeMs: number): { label: string; kind: StatusKind; bucket: 'resolved' | 'not_verifiable' | 'present' | 'other' } {
  const v = r.verification;
  if (!v) return { label: r.status === 'PLANNED' ? `Planned for ${dayOf(r.plannedForUtc)}` : r.status === 'IN_PROGRESS' ? 'In progress' : r.status === 'DONE_UNVERIFIED' ? 'Done, not yet checked' : 'Abandoned', kind: 'info', bucket: 'other' };
  if (v.state === 'RESOLVED_VERIFIED') {
    const suff = isEvidenceSufficient(v.evidence, 'VERIFY_REMEDIATION');
    if (!suff.sufficient) return { label: 'Cannot be verified: evidence coverage is not sufficient', kind: 'unknown', bucket: 'not_verifiable' };
    const at = parseUtcIso(v.evidence.collectedAtUtc);
    if (at === null || at > asOf || asOf - at > maxAgeMs) return { label: 'Cannot be verified: evidence is too old or its time is not established', kind: 'unknown', bucket: 'not_verifiable' };
    // S1b: a VERIFIED record is never rewritten; where its original verification basis cannot be established the assurance is qualified here, at read time.
    const auth = authorityOfRef(v.evidence);
    if (auth === 'LEGACY_UNKNOWN') return { label: 'Recorded as resolved; the original verification basis could not be established (collection authority unknown), so this is not independent assurance', kind: 'unknown', bucket: 'not_verifiable' };
    if (auth === 'INVOKING_USER_UNVERIFIED') return { label: `Resolved (checked against snapshot ${v.evidence.snapshotId}; coverage limits apply; part of the collection is not attested, so this is not independent assurance)`, kind: 'unknown', bucket: 'other' };
    return { label: `Resolved (checked against snapshot ${v.evidence.snapshotId}; coverage limits apply)`, kind: 'ok', bucket: 'resolved' };
  }
  if (v.state === 'RISK_REMAINS') return { label: 'Risk still present', kind: 'attention', bucket: 'present' };
  if (v.state === 'NOT_VISIBLE') return { label: 'Not visible to the app (not resolved)', kind: 'unknown', bucket: 'other' };
  if (v.state === 'COVERAGE_INCOMPLETE') return { label: 'Cannot be verified: coverage incomplete', kind: 'unknown', bucket: 'not_verifiable' };
  return { label: 'Check failed: the project could not be read', kind: 'unknown', bucket: 'not_verifiable' };
}

function remediationTile(d: RemediationDto, asOf: number): TileViewModel {
  const raw = Array.isArray(d?.page?.items) ? d.page.items : [];
  const rows = raw.filter(r => r && isStr(r.remediationId) && ['PLANNED', 'IN_PROGRESS', 'DONE_UNVERIFIED', 'ABANDONED'].includes(r.status) && parseUtcIso(r.plannedForUtc) !== null && validKey(r.evidence));
  if (raw.length === 0 && d?.page?.total === 0) return tile('REMEDIATION', 'EMPTY', { summary: 'No remediation records exist.', limitations: ['Remediation records are plans entered by administrators; the app changes nothing in Jira.'] });
  const maxAge = Number.isFinite(d.verifiedMaxAgeMs) && d.verifiedMaxAgeMs > 0 ? d.verifiedMaxAgeMs : 30 * 86_400_000;
  const counts = { resolved: 0, not_verifiable: 0, present: 0, open: 0 };
  const cites: EvidenceCitation[] = [];
  const trows: RowViewModel[] = rows.map(r => {
    const x = remediationLabel(r, asOf, maxAge);
    if (x.bucket === 'resolved') counts.resolved++; else if (x.bucket === 'not_verifiable') counts.not_verifiable++; else if (x.bucket === 'present') counts.present++;
    if (r.status === 'PLANNED' || r.status === 'IN_PROGRESS') counts.open++;
    cites.push(citeKey(r.evidence)); if (r.verification && x.bucket !== 'other') { const v = validateCite(r.verification.evidence); if (v) cites.push(v); }
    return { id: r.remediationId, cells: [r.findingId, r.projectId, r.status === 'PLANNED' ? 'Planned' : r.status === 'IN_PROGRESS' ? 'In progress' : r.status === 'DONE_UNVERIFIED' ? 'Done, not yet checked' : 'Abandoned', dayOf(r.plannedForUtc)], statusLabel: x.label, statusKind: x.kind };
  });
  const more = !!d.page.nextCursor || raw.length > rows.length;
  const lim = ['Remediation is carried out by people in Jira; the app only records plans and checks later evidence. A result counts as resolved only when later evidence with sufficient coverage shows the finding gone.', ...(more ? ['Counts cover the remediation records on this page only.'] : [])];
  const ev = uniq(cites); const un = 'No remediation record with an evidence reference is on this page.';
  return tile('REMEDIATION', more ? 'PARTIAL' : 'READY', {
    statusKind: counts.not_verifiable > 0 || counts.present > 0 ? 'attention' : undefined,
    summary: `${counts.open} planned or in progress; ${counts.resolved} checked and found resolved; ${counts.not_verifiable} cannot be verified; ${counts.present} still present.`,
    metrics: [
      metric('open_work', 'Planned or in progress', String(counts.open), { evidence: ev, unavailable: un, limitations: lim }),
      metric('checked_resolved', 'Checked against evidence and found resolved', String(counts.resolved), { evidence: ev, unavailable: un, limitations: lim }),
      metric('not_verifiable', 'Cannot be verified', String(counts.not_verifiable), { detail: 'Evidence coverage is not sufficient, or the evidence is too old', evidence: ev, unavailable: un, limitations: lim }),
      metric('still_present', 'Risk still present', String(counts.present), { evidence: ev, unavailable: un, limitations: lim }),
    ],
    table: { caption: 'Remediation records on this page', columns: ['Finding', 'Project ID', 'Remediation', 'Planned'], rows: trows },
    pager: { kind: 'REMEDIATION', nextCursor: d.page.nextCursor ?? null, total: isCount(d.page.total) ? d.page.total : null, shown: rows.length },
    evidence: ev, limitations: lim, notice: more ? 'Counts cover the remediation records on this page only.' : null,
  });
}
function validateCite(e: EvidenceRef): EvidenceCitation | null { return e && isStr(e.snapshotId) && e.coverage && typeof e.coverage.overall === 'string' ? cite(e) : null; }

const UNREADABLE_CODES = new Set(['UNKNOWN_FIELD', 'UNKNOWN_VALUE', 'HIGHER_VERSION', 'INVALID_VERSION', 'DAMAGED']);
function collectionTile(d: CollectionHealthDto, asOf: number): TileViewModel {
  const t = collectionTileBase(d, asOf);
  const u = d.unreadable;
  if (!u || (u.jobs === 0 && u.records.length === 0)) return t;
  const codes = u.codes.filter((c) => UNREADABLE_CODES.has(c)).slice(0, 4).join(', ') || 'DAMAGED';
  const what = [u.jobs > 0 ? plural(u.jobs, 'collection record') : null, u.records.length > 0 ? `the ${u.records.map((r) => (r === 'FLAGS' ? 'settings' : 'control')).join(' and ')} record` : null].filter(Boolean).join(' and ');
  const blocked = u.records.length > 0;
  const newer = u.records.some((r, i) => u.codes[i] === 'HIGHER_VERSION' || u.codes[i] === 'INVALID_VERSION' || (r === 'CONTROL' && u.codes[i] === 'UNKNOWN_FIELD'));   // the codes of these records stand first, in the same order; the same rule as the handlers' answer (isStoredSchemaIncompatible)
  const sentence = `This version cannot read ${what} (${codes}). Nothing was changed or deleted. ${blocked ? `No new collection starts until this is repaired: ${newer ? 'update the app to its latest version, or contact support' : 'contact support'}.` : 'They are not counted here. A different version of the app may have written them; the next due collection still starts when nothing else is running.'}`;
  const state: TileState = t.state === 'READY' || t.state === 'EMPTY' ? 'PARTIAL' : t.state;
  return tile('COLLECTION_HEALTH', state, { ...t, statusKind: 'attention', statusLabel: blocked ? 'New collections are stopped' : 'Some collections cannot be read by this version', summary: (u.records.includes('FLAGS') ? sentence : `${sentence} ${t.summary ?? ''}`).trim() });   // with unreadable settings nothing is known about the schedule, so no sentence about it
}
function collectionTileBase(d: CollectionHealthDto, asOf: number): TileViewModel {
  const lim = ['A scheduled collection runs without a signed-in administrator and can read only what the app itself can see.', 'Runs are recorded when they start and finish; a missing run is not the same as a failed run.'];
  if (d.scheduleEnabled !== true) return tile('COLLECTION_HEALTH', 'EMPTY', { summary: 'Scheduled collection is not enabled. Evidence is collected only when an administrator starts a collection.', limitations: lim });
  const last = parseUtcIso(d.lastSuccessAtUtc);
  const fails = isCount(d.consecutiveFailures) ? d.consecutiveFailures : 0;
  const cites = d.evidence ? [cite(d.evidence)] : [];
  const runs = Array.isArray(d.recentRuns) ? d.recentRuns : [];
  const group = (s: string) => runs.filter(r => r && r.state === s).length;
  const failedRuns = runs.filter(r => r && (r.state === 'FAILED' || r.state === 'ABANDONED')).length;
  const ms = [
    metric('lastSuccess', 'Last successful collection', last === null ? 'None yet' : `${formatUtcLabel(d.lastSuccessAtUtc)} (${last <= asOf ? ageLabel(asOf - last) : 'time not established'})`, { evidence: cites, unavailable: 'No evidence reference is recorded for the last success.', limitations: lim }),
    metric('lastFailure', 'Last failure', d.lastFailureAtUtc ? `${formatUtcLabel(d.lastFailureAtUtc)}${d.lastFailureCode ? ` (${safeCode(d.lastFailureCode)})` : ''}` : 'None recorded', { unavailable: 'Run outcomes are recorded in the run ledger, not derived from a snapshot.', limitations: lim }),
    metric('failures', 'Failures since the last success', String(fails), { unavailable: 'Run outcomes are recorded in the run ledger, not derived from a snapshot.', limitations: lim }),
    metric('recent', 'Recent runs', `${group('COMMITTED')} committed, ${group('PARTIAL')} partial, ${failedRuns} failed or abandoned`, { unavailable: 'Run outcomes are recorded in the run ledger, not derived from a snapshot.', limitations: lim }),
  ];
  if (last === null) return tile('COLLECTION_HEALTH', 'EMPTY', { statusKind: 'attention', summary: 'No successful scheduled collection yet.', metrics: ms, evidence: cites, limitations: lim });
  const interval = isCount(d.expectedIntervalMs) && d.expectedIntervalMs > 0 ? d.expectedIntervalMs : null;
  const stale = interval !== null && asOf - last > 2 * interval;
  const failing = fails > 0;
  const state: TileState = stale ? 'STALE' : failing ? 'PARTIAL' : 'READY';
  return tile('COLLECTION_HEALTH', state, {
    statusLabel: stale ? 'Overdue: no recent successful collection' : failing ? `${plural(fails, 'consecutive failure')}` : undefined,
    summary: failing ? `${plural(fails, 'consecutive failure')} since the last success${d.lastFailureCode ? `; last failure code ${safeCode(d.lastFailureCode)}` : ''}.` : stale ? `The last successful collection was ${ageLabel(asOf - last)}, longer than twice the expected interval.` : `Last successful collection ${ageLabel(asOf - last)}.`,
    metrics: ms, evidence: cites, limitations: lim, notice: null,
  });
}

function auditTile(d: AuditAvailabilityDto): TileViewModel {
  const lim = ['This tile counts governance decision records (decisions, approvals, exceptions, remediation and verification entries); it is not the operational audit trail and not the snapshot evidence chain, and each has its own retention period.', 'Chain verification checks the links between recorded entries; it does not show who performed an action or that nothing is missing.', 'Audit events are shown as recorded; actors appear only as pack-local labels in exports.'];
  if (d.available !== true) return tile('AUDIT_EVIDENCE', 'EMPTY', { summary: 'No audit history is available.', limitations: lim });
  const valid = parseUtcIso(d.oldestEventAtUtc) !== null && parseUtcIso(d.newestEventAtUtc) !== null && isCount(d.totalEvents) && isCount(d.retentionDays);
  const un = 'Audit events are a record of their own, not derived from a snapshot.';
  const chain = d.chainLinksVerified === true ? 'Chain links verified (links only; authorship is not attested)' : d.chainLinksVerified === false ? 'Chain link verification FAILED' : 'Not verified';
  return tile('AUDIT_EVIDENCE', valid ? 'READY' : 'PARTIAL', {
    statusKind: d.chainLinksVerified === false || !valid ? 'attention' : 'info', statusLabel: d.chainLinksVerified === false ? 'Chain link verification failed' : valid ? 'Audit history available' : undefined,
    summary: valid ? `Audit history from ${dayOf(d.oldestEventAtUtc)} to ${dayOf(d.newestEventAtUtc)}, ${thousands(d.totalEvents as number)} events.` : 'Some audit availability data is missing or malformed.',
    metrics: [
      metric('period', 'Audit history period', valid ? `${dayOf(d.oldestEventAtUtc)} to ${dayOf(d.newestEventAtUtc)}` : 'unknown', { unavailable: un, limitations: lim }),
      metric('events', 'Events recorded', isCount(d.totalEvents) ? thousands(d.totalEvents) : 'unknown', { unavailable: un, limitations: lim }),
      metric('chain', 'Chain links', chain, { unavailable: un, limitations: lim }),
      metric('export', 'Export', d.exportable === true ? 'Available to authorised administrators' : 'Not available', { unavailable: un, limitations: lim }),
      metric('retention', 'Retention', isCount(d.retentionDays) ? `Kept for ${plural(d.retentionDays, 'day')}` : 'unknown', { unavailable: un, limitations: lim }),
    ],
    limitations: lim, notice: valid ? null : 'Some audit availability data is missing or malformed.',
  });
}

// ---- entry ------------------------------------------------------------------------------------------------------------------------------------------

type Builder<T> = (data: T, asOf: number) => TileViewModel;
function run<T>(id: TileId, section: Section<T> | undefined, build: Builder<T>, asOf: number): TileViewModel {
  const early = nonSection(id, section as Section<unknown>);
  if (early) return early;
  try { return build((section as { data: T }).data, asOf); } catch (e) { return tile(id, 'ERROR', { summary: 'Could not be shown (DTO_MALFORMED).' }); }
}

export function buildDashboardViewModel(input: DashboardInput): DashboardViewModel {
  const asOfMs = parseUtcIso(input?.asOfUtc);
  const asOfUtc = asOfMs === null ? 'unknown' : input.asOfUtc;
  if (!input || typeof input !== 'object' || input.access?.allow !== true) {
    // Fail closed: a missing or negative access decision hides every value.
    return { asOfUtc, banner: BANNER, tiles: TILE_IDS.map(id => deniedTile(id)) };
  }
  if (asOfMs === null) return { asOfUtc, banner: BANNER, tiles: TILE_IDS.map(id => tile(id, 'ERROR', { summary: 'Could not be loaded (AS_OF_INVALID).' })) };
  const t = (id: TileId, s: Section<any> | undefined, b: Builder<any>) => run(id, s, b, asOfMs);
  const sectionOf = <T,>(s: Section<T> | undefined): Section<T> | undefined => s;
  const campaignsSec = sectionOf(input.campaigns);
  return {
    asOfUtc, banner: BANNER,
    tiles: [
      t('DATASET_COVERAGE', input.datasets, datasetTile),
      t('RISKS', input.risks, riskTile),
      t('CAMPAIGNS', campaignsSec, campaignTile),
      t('REVIEW_PROGRESS', campaignsSec, (d) => progressTile(d)),
      t('EXCEPTIONS', input.exceptions, exceptionTile),
      t('REMEDIATION', input.remediation, remediationTile),
      t('COLLECTION_HEALTH', input.collection, collectionTile),
      t('AUDIT_EVIDENCE', input.audit, (d) => auditTile(d)),
    ],
  };
}
