/** Ports of the briefing. Evidence, campaigns and decisions reuse the reporting reader ports; only what has no reader today is new. */
import type { Availability, EvidenceReader, CampaignReader, DecisionReader } from '../reporting/readerPorts';
import type { Briefing, RecordRef } from './types';

export interface AutoActionRow { readonly recordId: string; readonly contentHash: string; readonly occurredAtUtc: string; readonly kind: string; readonly outcome: 'ALLOWED' | 'DENIED' | 'FAILED' }
/** Pump / system actions (actor NONE) as stored audit records. */
export interface AutomaticActionReader { actions(sinceUtc: string | null): Promise<Availability<AutoActionRow[]>> }
/** Confirms that a (record id, content hash) pair matches the committed record. A briefing statement is made only from a verified pair. */
export interface RecordVerifier { verify(ref: RecordRef): Promise<boolean> }
/** Which projects the audience may see. Absent: project-bearing rows are shown to an ADMIN audience only. */
export interface ProjectVisibility { visible(projectId: string): Promise<boolean> }

export interface BriefingReaders {
  readonly evidence: EvidenceReader; readonly campaigns: CampaignReader; readonly decisions: DecisionReader;
  readonly automatic: AutomaticActionReader; readonly verifier: RecordVerifier; readonly projects?: ProjectVisibility;
}
/** Create-only storage. `create` of an existing id with the same hash is EXISTS (idempotent); a different hash is CONFLICT and nothing is overwritten. */
export interface BriefingStore {
  create(b: Briefing): Promise<'CREATED' | 'EXISTS' | 'CONFLICT'>;
  get(briefingId: string): Promise<Briefing | null>;
  latest(audienceKey: string): Promise<Briefing | null>;
}
