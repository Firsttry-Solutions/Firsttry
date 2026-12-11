/** Ports of the briefing. Evidence, campaigns and decisions reuse the reporting reader ports; only what has no reader today is new. */
import type { Availability, EvidenceReader, CampaignReader, DecisionReader } from '../reporting/readerPorts';
import type { Briefing, RecordRef } from './types';

export interface AutoActionRow { readonly recordId: string; readonly contentHash: string; readonly occurredAtUtc: string; readonly kind: string; readonly outcome: 'ALLOWED' | 'DENIED' | 'FAILED' }
/** Pump / system actions (actor NONE) as stored audit records. */
export interface AutomaticActionReader { actions(sinceUtc: string | null): Promise<Availability<AutoActionRow[]>> }
/** Confirms that a (record id, content hash) pair matches the committed record. A briefing statement is made only from a verified pair. */
export interface RecordVerifier { verify(ref: RecordRef): Promise<boolean> }
/**
 * Port to the governance-by-exception finding ledger (its view outputs; that module is not imported here). Rows carry ids, state and severity only: never summaries,
 * issue titles or issue identities. `group` is the exceptions view order group (0 escalation .. 6); `quietTotal` counts findings that were not raised.
 */
export interface LedgerItem { readonly findingId: string; readonly projectId: string; readonly state: string; readonly severity: string; readonly group: number; readonly escalation: boolean; readonly changed: boolean; readonly evidence: RecordRef }
export interface LedgerOutput { readonly items: readonly LedgerItem[]; readonly quietTotal: number; readonly coverageState: string; readonly unknownScopeCount: number; readonly ledgerRef: RecordRef }
export interface ExceptionsLedgerReader { exceptions(): Promise<Availability<LedgerOutput>> }
/** Which projects the audience may see. Absent: project-bearing rows are shown to an ADMIN audience only. */
export interface ProjectVisibility { visible(projectId: string): Promise<boolean> }

/**
 * R76: corrections whose absence FirstTry already observed in stored evidence and that policy says a person must attest independently. Rows are REVALIDATED when read (recurrence, freshness, policy, attestation);
 * `evidence` is the committed snapshot reference the machine observation rests on. `total` is the number of valid items, `incomplete` discloses a capped or partial enumeration.
 */
export interface HumanVerificationRow { readonly reviewItemId: string; readonly projectId: string; readonly state: 'AWAITING_ATTESTATION' | 'STALE_EVIDENCE'; readonly evidence: RecordRef; readonly collectedAtUtc: string;
  /** R76b (optional): why independent review is required (the shared sentence) and whether it is required at all. The briefing names the rule, never a person. */ readonly independenceRequired?: boolean; readonly whyIndependent?: string }
export interface HumanVerificationOutput { /** R76b (optional): the policy in force, one sentence (source DEFAULT / CUSTOMER version / FALLBACK_STRICTEST). */ readonly policySummary?: string; readonly rows: readonly HumanVerificationRow[]; readonly total: number; readonly incomplete: boolean; readonly incompleteReasons: readonly string[] }
export interface HumanVerificationReader { needed(): Promise<Availability<HumanVerificationOutput>> }

export interface BriefingReaders {
  readonly evidence: EvidenceReader; readonly campaigns: CampaignReader; readonly decisions: DecisionReader;
  readonly automatic: AutomaticActionReader; readonly verifier: RecordVerifier; readonly projects?: ProjectVisibility; readonly ledger?: ExceptionsLedgerReader; readonly humanVerification?: HumanVerificationReader;
}
/** Create-only storage. `create` of an existing id with the same hash is EXISTS (idempotent); a different hash is CONFLICT and nothing is overwritten. */
export interface BriefingStore {
  create(b: Briefing): Promise<'CREATED' | 'EXISTS' | 'CONFLICT'>;
  get(briefingId: string): Promise<Briefing | null>;
  latest(audienceKey: string): Promise<Briefing | null>;
}
