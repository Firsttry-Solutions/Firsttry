/**
 * Interface contract of the campaign lane for Lane 3B (decisions, approvals, exceptions, remediation) and Lane 4 (DTOs, UI, packs). Version 1.0.0.
 *
 * How a decision links to an item (Lane 3B writes DECISION records; this lane never does):
 *   decision.payload must carry a DecisionLink { itemRecordId, campaignId, evidenceContentHash }.
 *   - itemRecordId is the item's ROOT record id (stable across assignment revisions), never a revision id.
 *   - evidenceContentHash must equal the hash the campaign was bound to at creation: a decision can never be recorded against different evidence.
 *   Before writing, Lane 3B calls `checkDecisionTarget` (pure) with the CURRENT campaign and item heads and `reviewerMayActOnItem` with the AuthContext; both fail closed.
 *   Item status is derived from the 3B decision summary Lane 3B returns through `DecisionSummaryProvider`; this lane stores no decision state.
 * Lane 4 consumes `CampaignSummaryDto`, `CampaignProgressDto`, `ItemViewDto` (FULL or LIMITED) and `Page<T>` from service.ts and authorization.ts.
 */
import { HEX64 } from '../canonical';
import type { GovernanceRecord } from '../governanceRecord';
import { campaignPayloadOf, itemPayloadOf } from './payloads';
import { viewTierForItem, type AuthContext } from './authorization';

export const CAMPAIGN_CONTRACT_VERSION = '1.0.0';

/** What a decision record must carry to be attached to an item. */
export interface DecisionLink { readonly itemRecordId: string; readonly campaignId: string; readonly evidenceContentHash: string }

/** A stable reference to an item (all values are record ids and hashes: no identity, no labels). */
export interface ReviewItemRef { readonly recordId: string; readonly campaignId: string; readonly itemKey: string; readonly itemType: string; readonly projectId: string | null; readonly evidenceContentHash: string }

export const reviewItemRefOf = (item: GovernanceRecord): ReviewItemRef => {
  const p = itemPayloadOf(item);
  return { recordId: p.rootRecordId, campaignId: p.campaign.recordId, itemKey: p.itemKey, itemType: p.itemType, projectId: p.projectId, evidenceContentHash: p.evidenceContentHash };
};

export type DecisionTargetCheck = { ok: true } | { ok: false; code: string };

/** Pure check that a decision may be recorded against this item right now. `campaign` and `item` must be the CURRENT heads. */
export function checkDecisionTarget(link: DecisionLink, campaign: GovernanceRecord, item: GovernanceRecord): DecisionTargetCheck {
  if (!link || typeof link.itemRecordId !== 'string' || typeof link.campaignId !== 'string' || typeof link.evidenceContentHash !== 'string' || !HEX64.test(link.evidenceContentHash)) return { ok: false, code: 'DECISION_LINK_INVALID' };
  const c = campaignPayloadOf(campaign), it = itemPayloadOf(item);
  if (link.campaignId !== c.rootRecordId || it.campaign.recordId !== c.rootRecordId) return { ok: false, code: 'ITEM_NOT_IN_CAMPAIGN' };
  if (link.itemRecordId !== it.rootRecordId) return { ok: false, code: 'DECISION_LINK_ITEM_MISMATCH' };
  if (link.evidenceContentHash !== c.evidence.contentHash || it.evidenceContentHash !== c.evidence.contentHash) return { ok: false, code: 'DECISION_EVIDENCE_NOT_THE_BOUND_EVIDENCE' };
  if (c.status !== 'ACTIVE' && c.status !== 'CLOSING') return { ok: false, code: 'CAMPAIGN_NOT_ACCEPTING_DECISIONS' };
  if (!it.reviewable) return { ok: false, code: 'ITEM_NOT_REVIEWABLE' };
  if (!it.assignment) return { ok: false, code: 'ITEM_NOT_ASSIGNED' };
  return { ok: true };
}

/** May this caller act as the REVIEWER of this item? Only the assignee (or a holder of the assigned role slot) with the REVIEWER role; being an administrator does not make someone the reviewer. */
export function reviewerMayActOnItem(ctx: AuthContext, item: GovernanceRecord): boolean {
  if (!ctx || !Array.isArray(ctx.roles) || !ctx.roles.includes('REVIEWER')) return false;
  const a = itemPayloadOf(item).assignment?.assignee ?? null;
  return a !== null && viewTierForItem({ ...ctx, adminCheck: 'NOT_ADMIN', roles: ['REVIEWER'] }, a) === 'FULL';
}
