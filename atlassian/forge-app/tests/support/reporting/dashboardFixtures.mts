/** Synthetic dashboard DTOs for the Lane 4 view-model and UI tests. SYNTHETIC: no real tenant data. `.mts`: never collected as a test file. */
import type { EvidenceRef } from '../../../src/domain/enterprise/evidenceRef';
import type { DashboardInput, DatasetStatusDto, RisksDto, CampaignsDto, ExceptionsDto, RemediationDto, CollectionHealthDto, AuditAvailabilityDto } from '../../../src/domain/enterprise/reporting/viewModels';
import type { CampaignRowDto, ExceptionRowDto, RemediationRowDto, RiskRowDto } from '../../../src/domain/enterprise/reporting/pagination';
import { COVERAGE_DATASETS, type CoverageState } from '../../../src/resolvers/coverage';

export const ASOF = '2026-12-06T12:00:00.000Z';
export const day = (d: number, h = 0) => new Date(Date.parse('2026-12-06T12:00:00.000Z') + d * 86_400_000 + h * 3_600_000).toISOString();
const hex = (n: number) => n.toString(16).padStart(64, '0');

export function evRef(o: { id?: string; at?: string; states?: Partial<Record<(typeof COVERAGE_DATASETS)[number], CoverageState>>; context?: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; legacy?: boolean; historyTruncated?: boolean; n?: number; hashKind?: 'CONTENT_HASH' | 'CANONICAL_HASH' } = {}): EvidenceRef {
  const states = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, o.legacy ? 'UNKNOWN' : (o.states?.[d] ?? 'COMPLETE')])) as Record<(typeof COVERAGE_DATASETS)[number], CoverageState>;
  const rank = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 } as const;
  const overall = Object.values(states).reduce((w, s) => (rank[s] > rank[w] ? s : w), 'COMPLETE' as CoverageState);
  return { snapshotId: o.id ?? `snap${o.n ?? 1}`, contentHash: hex(o.n ?? 1), hashKind: o.hashKind ?? 'CANONICAL_HASH', evidenceSchemaVersion: o.hashKind === 'CONTENT_HASH' ? 'ft.evidence@1' : 'ecl.snapshot@2', collectionContext: o.context ?? 'ADMIN_INITIATED', collectedAtUtc: o.at ?? day(-1),
    coverage: { legacy: !!o.legacy, overall, datasets: states, projectsBasis: 'USER_LISTING_COMPARED', historyTruncated: !!o.historyTruncated, projectIdentityPresent: true } } as EvidenceRef;
}
export const key = (e: EvidenceRef) => ({ snapshotId: e.snapshotId, contentHash: e.contentHash });

export const datasets = (o: { states?: Partial<Record<(typeof COVERAGE_DATASETS)[number], CoverageState>>; ageDays?: number; maxAgeDays?: number; skip?: string[] } = {}): DatasetStatusDto[] =>
  COVERAGE_DATASETS.filter(k => !o.skip?.includes(k)).map((k, i) => ({ kind: k, coverage: o.states?.[k] ?? 'COMPLETE', reason: (o.states?.[k] ?? 'COMPLETE') === 'COMPLETE' ? null : `${k}_NOT_READ`, collectedAtUtc: day(-(o.ageDays ?? 1)), maxAgeMs: (o.maxAgeDays ?? 7) * 86_400_000, evidence: evRef({ n: i + 1, at: day(-(o.ageDays ?? 1)), states: o.states }) }));

export const riskRows = (n: number, e = evRef()): RiskRowDto[] => Array.from({ length: n }, (_, i) => ({ riskId: `risk${i}`, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: String(10000 + i), severity: (['HIGH', 'MEDIUM', 'LOW', 'INFO'] as const)[i % 4], status: (['RISK_OPEN', 'RISK_ACCEPTED_ACTIVE', 'RISK_ACCEPTED_EXPIRED_OPEN', 'RESOLVED_VERIFIED', 'NOT_VERIFIABLE'] as const)[i % 5], firstSeenUtc: day(-30), lastSeenUtc: day(-(i % 7)), snapshotsPresent: 3, evidence: key(e) }));

export function risks(o: { snapshots?: EvidenceRef[]; open?: number[]; rows?: number; staleAfterDays?: number } = {}): RisksDto {
  const snaps = o.snapshots ?? [evRef({ n: 1, at: day(-14) }), evRef({ n: 2, at: day(-7) }), evRef({ n: 3, at: day(-1) })];
  const open = o.open ?? [5, 4, 6];
  const rows = riskRows(o.rows ?? 8, snaps[snaps.length - 1] ?? evRef());
  return { staleAfterMs: (o.staleAfterDays ?? 8) * 86_400_000, snapshots: snaps.map((e, i) => ({ evidence: e, open: open[i] ?? 0, persistent: Math.max(0, (open[i] ?? 0) - 1), notVerifiable: 1, bySeverity: { HIGH: 1, MEDIUM: 2, LOW: 1, INFO: 1 } })), topRisks: { items: rows, nextCursor: rows.length > 8 ? 'cursor-x' : null, total: rows.length, truncated: rows.length > 8 } };
}

export const campaignRows = (): CampaignRowDto[] => [
  { campaignId: 'cmp_a', title: 'Q4 access review', state: 'ACTIVE', startsAtUtc: day(-20), dueAtUtc: day(-2), itemsTotal: 10, itemsDecided: 6, itemsApproved: 3, scopeProjectCount: 40, evidence: key(evRef()) },
  { campaignId: 'cmp_b', title: 'Contractor review', state: 'ACTIVE', startsAtUtc: day(-5), dueAtUtc: day(20), itemsTotal: 8, itemsDecided: 1, itemsApproved: 0, scopeProjectCount: 12, evidence: key(evRef()) },
  { campaignId: 'cmp_c', title: 'Q3 access review', state: 'COMPLETED', startsAtUtc: day(-100), dueAtUtc: day(-60), itemsTotal: 9, itemsDecided: 9, itemsApproved: 9, scopeProjectCount: 40, evidence: key(evRef()) },
];
export const campaigns = (o: { rows?: CampaignRowDto[]; total?: number | null; active?: number | null; overdue?: number | null; more?: boolean } = {}): CampaignsDto => {
  const rows = o.rows ?? campaignRows();
  return { page: { items: rows, nextCursor: o.more ? 'cursor-c' : null, total: o.total === undefined ? rows.length : o.total, truncated: !!o.more }, activeTotal: o.active === undefined ? 2 : o.active, overdueTotal: o.overdue === undefined ? 1 : o.overdue };
};

export const exceptionRows = (): ExceptionRowDto[] => [
  { exceptionId: 'exc_1', findingId: 'ANY_LOGGED_IN_BROWSE', projectId: '10001', acceptedAtUtc: day(-40), expiresAtUtc: day(-1), evidence: key(evRef()) },
  { exceptionId: 'exc_2', findingId: 'ANY_LOGGED_IN_BROWSE', projectId: '10002', acceptedAtUtc: day(-10), expiresAtUtc: day(5), evidence: key(evRef()) },
  { exceptionId: 'exc_3', findingId: 'DIRECT_USER_GRANTS', projectId: '10003', acceptedAtUtc: day(-10), expiresAtUtc: day(120), evidence: key(evRef()) },
];
export const exceptions = (rows = exceptionRows(), more = false): ExceptionsDto => ({ expiryWarningDays: 14, page: { items: rows, nextCursor: more ? 'cursor-e' : null, total: rows.length, truncated: more } });

export const remediationRows = (): RemediationRowDto[] => [
  { remediationId: 'rem_1', findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', plannedForUtc: day(3), status: 'PLANNED', verification: null, evidence: key(evRef()) },
  { remediationId: 'rem_2', findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10002', plannedForUtc: day(-3), status: 'DONE_UNVERIFIED', verification: { state: 'RESOLVED_VERIFIED', evidence: evRef({ n: 7, at: day(-1), context: 'SCHEDULED_APP', hashKind: 'CONTENT_HASH' }) }, evidence: key(evRef()) },
  { remediationId: 'rem_3', findingId: 'ANY_LOGGED_IN_BROWSE', projectId: '10003', plannedForUtc: day(-5), status: 'DONE_UNVERIFIED', verification: { state: 'RESOLVED_VERIFIED', evidence: evRef({ n: 8, at: day(-1), states: { projects: 'PARTIAL' } }) }, evidence: key(evRef()) },
  { remediationId: 'rem_4', findingId: 'DIRECT_USER_GRANTS', projectId: '10004', plannedForUtc: day(-9), status: 'DONE_UNVERIFIED', verification: { state: 'NOT_VISIBLE', evidence: evRef({ n: 9, at: day(-1) }) }, evidence: key(evRef()) },
  { remediationId: 'rem_5', findingId: 'DIRECT_USER_GRANTS', projectId: '10005', plannedForUtc: day(-9), status: 'IN_PROGRESS', verification: { state: 'RISK_REMAINS', evidence: evRef({ n: 10, at: day(-1) }) }, evidence: key(evRef()) },
];
export const remediation = (rows = remediationRows(), more = false): RemediationDto => ({ verifiedMaxAgeMs: 30 * 86_400_000, page: { items: rows, nextCursor: more ? 'cursor-r' : null, total: rows.length, truncated: more } });

export const collection = (o: Partial<CollectionHealthDto> = {}): CollectionHealthDto => ({ scheduleEnabled: true, expectedIntervalMs: 86_400_000, lastSuccessAtUtc: day(-1), lastFailureAtUtc: null, lastFailureCode: null, consecutiveFailures: 0, recentRuns: [{ state: 'COMMITTED', startedAtUtc: day(-1) }, { state: 'COMMITTED', startedAtUtc: day(-2) }], evidence: evRef({ context: 'SCHEDULED_APP' }), ...o });
export const audit = (o: Partial<AuditAvailabilityDto> = {}): AuditAvailabilityDto => ({ available: true, oldestEventAtUtc: day(-90), newestEventAtUtc: day(0, -1), totalEvents: 1234, retentionDays: 365, exportable: true, chainLinksVerified: true, ...o });

export function dashboard(o: Partial<DashboardInput> = {}): DashboardInput {
  return {
    asOfUtc: ASOF, access: { allow: true },
    datasets: { status: 'OK', data: datasets() }, risks: { status: 'OK', data: risks() }, campaigns: { status: 'OK', data: campaigns() }, exceptions: { status: 'OK', data: exceptions() },
    remediation: { status: 'OK', data: remediation() }, collection: { status: 'OK', data: collection() }, audit: { status: 'OK', data: audit() },
    ...o,
  };
}
