/**
 * Lane 3A campaign orchestration: shared vocabulary (types and constants only).
 *
 * Boundary with Lane 3B: this lane owns campaigns, review ITEMS, assignment, due dates, progress and the authorisation boundary. It does NOT own
 * decisions, approvals, exceptions or remediation: those arrive here only as read-only `ItemDecisionSummary` values supplied by Lane 3B through an
 * injected provider, and a decision links to an item through `DecisionLink` (contracts.ts). Nothing here decides an outcome.
 */
import type { ActorRef } from '../actorRef';

export const CAMPAIGN_STATUSES = ['DRAFT', 'ACTIVE', 'CLOSING', 'COMPLETED', 'CANCELLED'] as const;
export type CampaignStatus = typeof CAMPAIGN_STATUSES[number];
export const TERMINAL_CAMPAIGN_STATUSES: readonly CampaignStatus[] = ['COMPLETED', 'CANCELLED'];

/** What can be put in front of a reviewer, given the supported data model (see reviewability.ts for the evidence each type does and does not support). */
export const REVIEW_ITEM_TYPES = [
  'PROJECT_PUBLIC_BROWSE', 'PROJECT_ANY_LOGGED_IN_BROWSE', 'PROJECT_GROUP_GRANT', 'PROJECT_ROLE_GRANT', 'PROJECT_DIRECT_USER_GRANTS', 'SITE_ADMIN_GROUPS', 'FINDING_ON_PROJECT',
] as const;
export type ReviewItemType = typeof REVIEW_ITEM_TYPES[number];

/** Grant kinds selectable in a scope; each maps to exactly one grant item type. Findings are selected separately by finding type. */
export const GRANT_KINDS = ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER', 'SITE_ADMIN_GROUPS'] as const;
export type GrantKind = typeof GRANT_KINDS[number];
export const GRANT_KIND_ITEM_TYPE: Readonly<Record<GrantKind, ReviewItemType>> = Object.freeze({
  PUBLIC: 'PROJECT_PUBLIC_BROWSE', ANY_LOGGED_IN: 'PROJECT_ANY_LOGGED_IN_BROWSE', GROUP: 'PROJECT_GROUP_GRANT', ROLE: 'PROJECT_ROLE_GRANT',
  DIRECT_USER: 'PROJECT_DIRECT_USER_GRANTS', SITE_ADMIN_GROUPS: 'SITE_ADMIN_GROUPS',
});
/** Finding types the access-intelligence collector emits today (accessGrants.ts AccessFinding.type). */
export const FINDING_TYPES = ['PUBLIC_PROJECT_ACCESS', 'ANY_LOGGED_IN_BROWSE', 'GROUP_PROJECT_ADMINISTRATION', 'OPEN_PROJECT_ADMINISTRATION', 'DIRECT_USER_GRANTS', 'TEAM_MANAGED_INDICATIVE'] as const;
export type FindingType = typeof FINDING_TYPES[number];

/** Role slots are DATA supplied by the caller after server-side verification (never a client claim). */
export const ROLE_SLOTS = ['ADMINISTRATOR', 'REVIEWER', 'APPROVER', 'READ_ONLY'] as const;
export type RoleSlot = typeof ROLE_SLOTS[number];

/** Assignee: an opaque actor pseudonym or a named role slot label. No identity is persisted by this lane. */
export interface AssigneeRef { readonly kind: 'ACTOR' | 'ROLE_SLOT'; readonly ref: string }

/** Decision outcome vocabulary, owned by Lane 3B (G01). Read-only here. */
export const DECISION_OUTCOMES = ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE', 'DEFER'] as const;
export type DecisionOutcome = typeof DECISION_OUTCOMES[number];

/** Derived, never stored. Overdue is NOT a status: it is a separate computed flag (`isOverdue`). */
export const REVIEW_ITEM_STATUSES = ['NOT_REVIEWABLE', 'UNASSIGNED', 'ASSIGNED', 'DECIDED_AWAITING_APPROVAL', 'DEFERRED', 'COMPLETE'] as const;
export type ReviewItemStatus = typeof REVIEW_ITEM_STATUSES[number];

/** Read-only summary of the Lane 3B decision state of one item. Supplied through an injected provider; this lane never writes decisions. */
export interface ItemDecisionSummary {
  readonly itemRecordId: string;
  readonly outcome: DecisionOutcome;
  readonly decisionRecordId: string;
  readonly decidedAtUtc: string;
  readonly approved: boolean;
}

/** Permanent disclosure flags (shared policy: single-administrator mode is an explicit opt-in and never reads as separated). */
export const SEPARATION_FLAGS = ['NONE', 'SINGLE_ADMIN_SELF_ASSIGNED', 'SINGLE_ADMIN_APPROVER_ASSIGNED'] as const;
export type SeparationFlag = typeof SEPARATION_FLAGS[number];
export type { ActorRef };
