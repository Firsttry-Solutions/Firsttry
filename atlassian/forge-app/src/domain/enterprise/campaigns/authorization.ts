/**
 * Authorisation boundary for campaign operations: a PURE function of an injected AuthContext. No Jira call, no storage read, no clock.
 *
 * The caller (a resolver) builds the AuthContext server-side from verified resolver context and the single Jira administrator check; this module only
 * decides. Deny by default: every unrecognised action, role, state or malformed context is a denial value. A role slot named ADMINISTRATOR grants nothing
 * by itself: administrator capability requires `adminCheck === 'VERIFIED_ADMIN'`. A scheduled or async invocation has no user context (actor NONE) and is
 * therefore denied everything here; it must never be given an administrator context.
 *
 * View tiers: ADMINISTRATOR and APPROVER see every item in full; a REVIEWER sees only items assigned to them (directly or through a role slot they hold);
 * READ_ONLY sees a LIMITED projection with approved fields only (no evidence support, no group or role labels, no assignee, no reason details).
 */
import type { ActorRef } from '../actorRef';
import type { AuthDecision, Capability, EntitlementState } from '../sharedContracts';
import type { AssigneeRef, ReviewItemStatus, ReviewItemType, RoleSlot, SeparationFlag } from './types';
import { ROLE_SLOTS } from './types';
import type { JsonValue } from '../canonical';

export type AdminCheck = 'VERIFIED_ADMIN' | 'NOT_ADMIN' | 'CHECK_FAILED' | 'MALFORMED' | 'NOT_PERFORMED';
export interface AuthContext {
  readonly actor: ActorRef;
  readonly adminCheck: AdminCheck;
  /** Non-administrator role slots resolved server-side. Data, never a client hint. */
  readonly roles: readonly RoleSlot[];
  /** Named assignment slots (ROLE_SLOT assignee refs) this actor holds. */
  readonly heldSlotIds: readonly string[];
  readonly entitlement: EntitlementState;
  /** True only when the installation context was established; false fails closed. */
  readonly tenantVerified: boolean;
}

export const CAMPAIGN_ACTIONS = ['CREATE_TEMPLATE', 'CREATE_CAMPAIGN', 'MATERIALIZE_ITEMS', 'TRANSITION_CAMPAIGN', 'ASSIGN_ITEM', 'REVISE_CAMPAIGN', 'LIST_CAMPAIGNS', 'VIEW_CAMPAIGN', 'VIEW_PROGRESS', 'LIST_ITEMS', 'VIEW_ITEM'] as const;
export type CampaignAction = typeof CAMPAIGN_ACTIONS[number];
export const ACTION_CAPABILITY: Readonly<Record<CampaignAction, Capability>> = Object.freeze({
  CREATE_TEMPLATE: 'MANAGE_CAMPAIGNS', CREATE_CAMPAIGN: 'MANAGE_CAMPAIGNS', MATERIALIZE_ITEMS: 'MANAGE_CAMPAIGNS', TRANSITION_CAMPAIGN: 'MANAGE_CAMPAIGNS', ASSIGN_ITEM: 'MANAGE_CAMPAIGNS', REVISE_CAMPAIGN: 'MANAGE_CAMPAIGNS',
  LIST_CAMPAIGNS: 'VIEW_CAMPAIGNS', VIEW_CAMPAIGN: 'VIEW_CAMPAIGNS', VIEW_PROGRESS: 'VIEW_CAMPAIGNS', LIST_ITEMS: 'VIEW_CAMPAIGNS', VIEW_ITEM: 'VIEW_CAMPAIGNS',
});

const deny = (capability: Capability, reason: Extract<AuthDecision, { allow: false }>['reason']): AuthDecision => ({ allow: false, capability, reason });
const allow = (capability: Capability): AuthDecision => ({ allow: true, capability });

function wellFormed(ctx: unknown): ctx is AuthContext {
  const c = ctx as AuthContext;
  return !!c && typeof c === 'object' && !!c.actor && (c.actor.kind === 'PSEUDONYM' || c.actor.kind === 'NONE') && Array.isArray(c.roles) && c.roles.every(r => (ROLE_SLOTS as readonly string[]).includes(r))
    && Array.isArray(c.heldSlotIds) && typeof c.adminCheck === 'string' && typeof c.entitlement === 'string' && typeof c.tenantVerified === 'boolean';
}

/** Capability decision for an action. Item-level visibility is `viewTierForItem`. */
export function authorizeCampaignAction(action: CampaignAction, ctx: AuthContext): AuthDecision {
  const capability: Capability = ACTION_CAPABILITY[action] ?? 'MANAGE_CAMPAIGNS';
  if (!(CAMPAIGN_ACTIONS as readonly string[]).includes(action)) return deny(capability, 'ROLE_NOT_ASSIGNED');
  if (!wellFormed(ctx)) return deny(capability, 'NO_IDENTITY');
  if (!ctx.tenantVerified) return deny(capability, 'TENANT_MISMATCH');
  if (ctx.actor.kind !== 'PSEUDONYM') return deny(capability, 'NO_IDENTITY');
  if (ctx.entitlement !== 'LICENSED' && ctx.entitlement !== 'TRIAL') return deny(capability, 'LICENSE_REQUIRED');
  if (capability === 'MANAGE_CAMPAIGNS') {
    switch (ctx.adminCheck) {
      case 'VERIFIED_ADMIN': return allow(capability);
      case 'NOT_ADMIN': return deny(capability, 'NOT_ADMINISTRATOR');
      case 'MALFORMED': return deny(capability, 'MALFORMED_PERMISSION_RESPONSE');
      default: return deny(capability, 'PERMISSION_CHECK_FAILED');
    }
  }
  if (ctx.adminCheck === 'VERIFIED_ADMIN' || ctx.roles.some(r => r === 'REVIEWER' || r === 'APPROVER' || r === 'READ_ONLY')) return allow(capability);
  return deny(capability, 'ROLE_NOT_ASSIGNED');
}

export type ViewTier = 'FULL' | 'LIMITED';
const holdsAssignment = (ctx: AuthContext, a: AssigneeRef | null): boolean => !!a && ((a.kind === 'ACTOR' && ctx.actor.kind === 'PSEUDONYM' && a.ref === ctx.actor.ref) || (a.kind === 'ROLE_SLOT' && ctx.heldSlotIds.includes(a.ref)));

/** What this viewer may see of one item: FULL, LIMITED, or null (the item is invisible to them). Assumes `authorizeCampaignAction('VIEW_ITEM', ctx)` allowed. */
export function viewTierForItem(ctx: AuthContext, assignee: AssigneeRef | null): ViewTier | null {
  if (!wellFormed(ctx) || ctx.actor.kind !== 'PSEUDONYM') return null;
  if (ctx.adminCheck === 'VERIFIED_ADMIN' || ctx.roles.includes('APPROVER')) return 'FULL';
  if (ctx.roles.includes('REVIEWER') && holdsAssignment(ctx, assignee)) return 'FULL';
  if (ctx.roles.includes('READ_ONLY')) return 'LIMITED';
  return null;
}

export interface ItemViewFacts {
  readonly itemId: string; readonly campaignId: string; readonly itemType: ReviewItemType; readonly projectId: string | null; readonly status: ReviewItemStatus; readonly isOverdue: boolean;
  readonly reviewable: boolean; readonly notReviewableReasons: readonly string[]; readonly indicative: boolean; readonly evidenceSupport: { readonly [k: string]: JsonValue };
  readonly dueAtUtc: string | null; readonly assignee: AssigneeRef | null; readonly separation: SeparationFlag;
}
export interface ItemFullDto extends ItemViewFacts { readonly tier: 'FULL' }
export interface ItemLimitedDto { readonly tier: 'LIMITED'; readonly itemId: string; readonly campaignId: string; readonly itemType: ReviewItemType; readonly projectId: string | null; readonly status: ReviewItemStatus; readonly isOverdue: boolean; readonly reviewable: boolean; readonly dueAtUtc: string | null }
export type ItemViewDto = ItemFullDto | ItemLimitedDto;

/** The ONLY place item facts become a client DTO. LIMITED copies an explicit allow-list of fields; nothing else can leak through it. */
export function projectItemForViewer(ctx: AuthContext, facts: ItemViewFacts): ItemViewDto | null {
  const tier = viewTierForItem(ctx, facts.assignee);
  if (tier === 'FULL') return { tier: 'FULL', ...facts };
  if (tier === 'LIMITED') return { tier: 'LIMITED', itemId: facts.itemId, campaignId: facts.campaignId, itemType: facts.itemType, projectId: facts.projectId, status: facts.status, isOverdue: facts.isOverdue, reviewable: facts.reviewable, dueAtUtc: facts.dueAtUtc };
  return null;
}
