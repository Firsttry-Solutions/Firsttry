/**
 * Reader ports of the governance dashboard and the paged retrieval resolvers (R66 integration E). The reporting resolvers never read storage directly: every
 * number they return comes from one of these ports.
 *
 *   EvidenceReader          REAL adapter over the shipped snapshot / history storage and the committed sharded runs (src/infra/enterprise/reportingReaders.ts)
 *   CollectionStatusReader  REAL adapter over the job records (same file); only what is stored is reported
 *   CampaignReader          port only: the real adapter is Integration C's (campaign storage). Until it lands the default is UNAVAILABLE_CAMPAIGNS
 *   DecisionReader          port only: the real adapter is Integration D's (decision, exception, remediation, audit stores). Default UNAVAILABLE_DECISIONS
 *   GovernanceExportReader  port only (C/D): the governance records that go into a format 5 pack
 *
 * An unavailable reader yields the explicit state NOT_AVAILABLE_TEXT. It is never zero, never an empty list that looks like "nothing found" and never a number.
 * Tests use the in-memory implementations in tests/support/reporting (harness-backed), never a fabricated production value.
 */
import type { EvidenceRef } from '../evidenceRef';
import type { EnterpriseInputs } from './packFormat5';
import type { AuditAvailabilityDto, CollectionHealthDto, DatasetStatusDto } from './viewModels';
import type { AuditRowDto, CampaignRowDto, DecisionRowDto, ExceptionRowDto, RemediationRowDto, Severity } from './pagination';
import type { RetentionState } from '../retention';

export const NOT_AVAILABLE_TEXT = 'NOT AVAILABLE: no governance data collected';

export type Availability<T> = { available: true; value: T } | { available: false; reason: 'NOT_COLLECTED' | 'READER_NOT_WIRED' | 'TOO_LARGE' };
export const unavailable = (reason: 'NOT_COLLECTED' | 'READER_NOT_WIRED' | 'TOO_LARGE' = 'READER_NOT_WIRED'): { available: false; reason: 'NOT_COLLECTED' | 'READER_NOT_WIRED' | 'TOO_LARGE' } => ({ available: false, reason });

/** One collected evidence snapshot as the dashboard needs it. `findings` are the non-informational finding identities (the history index excludes INFO findings). */
export interface EvidenceSnapshotView {
  readonly runId: string;
  readonly layout: 'LEGACY_SINGLE_VALUE' | 'SHARDED_COMMITTED';
  readonly ref: EvidenceRef;
  readonly datasets: readonly DatasetStatusDto[];
  readonly findings: ReadonlyArray<{ findingId: string; projectId: string; severity: Severity }>;
  /** The finding list was cut at the stored cap: counts are lower bounds. */
  readonly findingsTruncated: boolean;
  /** Findings could not be derived for this snapshot (sharded runs carry datasets, not findings). */
  readonly findingsAvailable: boolean;
}
export interface EvidenceSnapshotList { readonly snapshots: readonly EvidenceSnapshotView[]; readonly historyTruncated: boolean }

export interface RetentionDisplayInput { readonly runId: string; readonly state: RetentionState; readonly evidenceAsOfUtc: string | null; readonly ageDays: number | null; readonly reasons: readonly string[] }

export interface EvidenceReader {
  /** Newest `limit` committed snapshots in chronological order (oldest first). Bounded: the caller passes the limit. */
  recentSnapshots(limit: number): Promise<EvidenceSnapshotList>;
  /** Retention state of the newest sharded run, or null when no sharded run exists (legacy snapshots carry the same 90-day class and are shown through `recentSnapshots`). */
  retentionOfLatestRun(): Promise<RetentionDisplayInput | null>;
  /** The run id of the newest COMMITTED sharded run (the only kind format 5 can export), or null. */
  latestExportableRun(): Promise<string | null>;
}
export interface CollectionStatusReader { /** null: no collection record exists. */ health(): Promise<CollectionHealthDto | null> }

export interface CampaignList { rows: CampaignRowDto[]; activeTotal: number | null; overdueTotal: number | null }
export interface CampaignReader { campaigns(): Promise<Availability<CampaignList>> }

export interface ExceptionList { rows: ExceptionRowDto[]; expiryWarningDays: number }
export interface RemediationList { rows: RemediationRowDto[]; verifiedMaxAgeMs: number }
export interface AuditList { rows: AuditRowDto[]; availability: AuditAvailabilityDto }
export interface DecisionReader {
  decisions(): Promise<Availability<DecisionRowDto[]>>;
  exceptions(): Promise<Availability<ExceptionList>>;
  remediation(): Promise<Availability<RemediationList>>;
  audit(): Promise<Availability<AuditList>>;
}
export interface GovernanceExportReader { /** The governance records of a run's period, or null when none were collected (the pack then states that). */ enterpriseInputs(runId: string): Promise<EnterpriseInputs | null> }

export const UNAVAILABLE_CAMPAIGNS: CampaignReader = Object.freeze({ campaigns: async () => unavailable('READER_NOT_WIRED') });
export const UNAVAILABLE_DECISIONS: DecisionReader = Object.freeze({
  decisions: async () => unavailable('READER_NOT_WIRED'), exceptions: async () => unavailable('READER_NOT_WIRED'),
  remediation: async () => unavailable('READER_NOT_WIRED'), audit: async () => unavailable('READER_NOT_WIRED'),
});
export const NO_GOVERNANCE_EXPORT: GovernanceExportReader = Object.freeze({ enterpriseInputs: async () => null });

export interface ReportingPorts {
  readonly evidence: EvidenceReader;
  readonly collection: CollectionStatusReader;
  readonly campaigns: CampaignReader;
  readonly decisions: DecisionReader;
  readonly governanceExport: GovernanceExportReader;
}
