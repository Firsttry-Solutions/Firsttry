/**
 * Ports (interfaces) this lane needs from other lanes and from storage. Nothing here does I/O.
 *
 *  - ReviewItemPort: Lane 3A owns campaigns and ReviewItem creation. This is the READ view this lane needs. `ReviewItemView` extends exceptionStatus
 *    `FindingForStatus` (findingId, projectId, observedIn) so a ReviewItem can be passed to `effectiveRiskStatus` unchanged.
 *  - CampaignSignoffPort: the minimal campaign view needed to approve a campaign sign-off by an actor other than the campaign's reviewers.
 *  - OutcomeEvidencePort: server-side source of a candidate verification observation (evidence reference + lifecycle classification). The lifecycle state
 *    comes from the server-side classifier (findingLifecycle.classifyFindings), never from the request.
 *  - GovernanceStore: key-value store with per-key versions and an all-or-nothing conditional write (Forge KVS entity compare-and-set maps onto it).
 */
import type { ActorRef } from '../actorRef';
import type { FindingForStatus } from '../exceptionStatus';
import type { PolicyRef } from './payloads';

export const REVIEW_ITEM_STATES = ['REVIEWABLE', 'NOT_REVIEWABLE'] as const;
export interface ReviewItemView extends FindingForStatus {
  readonly reviewItemId: string;
  readonly campaignId: string | null;
  readonly state: typeof REVIEW_ITEM_STATES[number];
  /** Reason codes when state is NOT_REVIEWABLE (for example baseline coverage not COMPLETE). */
  readonly notReviewableReasons: readonly string[];
  /** Policy version the item was evaluated under; a decision is bound to exactly this version. */
  readonly policyVersion: PolicyRef;
}
export interface ReviewItemPort { getReviewItem(reviewItemId: string): Promise<ReviewItemView | null> }

export interface CampaignSignoffView {
  readonly campaignId: string;
  /** Record id and content hash of the campaign record being signed off (cmp_...). */
  readonly recordId: string;
  readonly contentHash: string;
  readonly state: 'OPEN_FOR_SIGNOFF' | 'NOT_OPEN';
  /** Every actor who reviewed items in the campaign. The approver must not be one of them. */
  readonly reviewerActors: readonly ActorRef[];
  /** True when a keyed assignee could not be resolved (attribution port unavailable): the contributor set is NOT known, so no approval may be decided on it. */
  readonly attributionUnavailable?: boolean;
  /** R77 FUTUREINT: present when the answer came from the bounded contributor index (reviewerActors is then empty and NOT the contributor set): whether the supplied approver ever held an item, and whether the campaign has any contributor at all. */
  readonly contributorIndex?: { readonly approverIsContributor: boolean; readonly hasContributors: boolean };
}
export interface CampaignSignoffPort { getCampaignSignoff(campaignId: string, approver?: ActorRef): Promise<CampaignSignoffView | null> }

export type EvidenceObservation =
  | { availability: 'MISSING' }
  | { availability: 'INACCESSIBLE' }
  /** `authorityBasis`: whether the datasets this assertion depends on were collected under an established authority (server-derived by the port; absent or anything but `{established:true,gaps:[]}` = NOT established, so a resolution can never be VERIFIED). */
  | { availability: 'AVAILABLE'; evidenceRef: unknown; lifecycleState: string; findingId: string; projectId: string; authorityBasis?: { readonly established: boolean; readonly gaps: readonly string[] } };
export interface OutcomeEvidencePort {
  /** Observation of the item's finding in the candidate snapshot, classified against the item's baseline snapshot. Failures other than MISSING/INACCESSIBLE propagate. */
  observe(input: { reviewItemId: string; findingId: string; projectId: string; baselineSnapshotId: string; candidateSnapshotId: string }): Promise<EvidenceObservation>;
}

export interface StoredCell { readonly value: string; readonly version: number }
export interface StoreWrite { readonly key: string; /** null = the key must not exist; otherwise the exact current version. */ readonly expectVersion: number | null; readonly value: string }
export type TransactResult = { status: 'COMMITTED' } | { status: 'CONFLICT'; key: string };
export interface GovernanceStore {
  get(key: string): Promise<StoredCell | null>;
  /** All-or-nothing: every precondition holds and every write applies, or nothing changes. At most 25 writes. */
  transact(writes: readonly StoreWrite[]): Promise<TransactResult>;
}
