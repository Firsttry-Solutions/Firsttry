/**
 * Authorisation boundary for campaign operations (R66: unified with the ONE shared sealed AuthContext of sharedContracts / decisions/authz).
 *
 * The caller (a resolver) obtains a SEALED context from the central layer after the single Jira administrator check returned VERIFIED_ADMIN (any other tri-state
 * outcome mints nothing: a failed check is not a verdict, see ADMIN_CHECK_IS_VERDICT). This module only DECIDES from that context and the verifier the caller
 * built from ITS OWN request (sealer, tenant, invocation id) and clock: provenance (seal), tenant binding, actor binding, capability binding and lifetime are
 * recomputed on every call (`verifyAuthContext`), nothing is cached and there is no module state. DENY BY DEFAULT: an unknown action, a missing, unsealed, foreign,
 * stale or escalated context, a context without an identity (a scheduled/async invocation has actor NONE and can never hold one) are denial VALUES.
 *
 * Capabilities (shared names only):
 *   MANAGE_CAMPAIGNS    paid: every write. Needs the sealed capability AND the administrator marker; an administrator whose context lacks it (no entitlement) is
 *                       LICENSE_REQUIRED, never a silent allow.
 *   VIEW_EVIDENCE       free floor (administrator marker): reading campaigns that already exist stays available after a licence lapse (FEATURE_POLICY
 *                       READ_STORED_EVIDENCE). It carries the FULL view tier.
 *   VIEW_CAMPAIGNS      the delegated read capability (paid), for a non-administrator context; groundwork that stays inert until role delegation is enabled
 *                       (G09 is deferred: no non-administrator caller can obtain a context today).
 * `ADMINISTRATOR` is deliberately not a role slot (shared contract): administrator authority is the VERIFIED_ADMIN check, expressed in the context as the
 * VIEW_EVIDENCE capability, which only an administrator context carries (CAPABILITY_REQUIREMENTS.VIEW_EVIDENCE.access = ADMIN).
 *
 * View tiers: administrator and APPROVER see every item in full; a REVIEWER sees only items assigned to them (directly, or through a role slot they hold: slot
 * holding is server-side data passed separately because it is not part of the sealed claims); a READ_ONLY viewer (VIEW_CAMPAIGNS, no role slot) sees a LIMITED projection with approved
 * fields only (no evidence support, no group or role labels, no assignee, no reason details).
 */
import { verifyAuthContext } from '../decisions/authz';
import { type AuthContext, type AuthDecision, type AuthDenialReason, type AuthVerifier, type Capability } from '../sharedContracts';
import type { AssigneeRef, ReviewItemStatus, ReviewItemType, SeparationFlag } from './types';
import type { JsonValue } from '../canonical';

export type { AuthContext, AdminCheck } from '../sharedContracts';

export const CAMPAIGN_ACTIONS = ['CREATE_TEMPLATE', 'CREATE_CAMPAIGN', 'MATERIALIZE_ITEMS', 'TRANSITION_CAMPAIGN', 'ASSIGN_ITEM', 'REVISE_CAMPAIGN', 'ADVANCE_RECURRENCE', 'LIST_TEMPLATES', 'LIST_CAMPAIGNS', 'VIEW_CAMPAIGN', 'VIEW_PROGRESS', 'LIST_ITEMS', 'VIEW_ITEM'] as const;
export type CampaignAction = typeof CAMPAIGN_ACTIONS[number];
export const ACTION_CAPABILITY: Readonly<Record<CampaignAction, Capability>> = Object.freeze({
  CREATE_TEMPLATE: 'MANAGE_CAMPAIGNS', CREATE_CAMPAIGN: 'MANAGE_CAMPAIGNS', MATERIALIZE_ITEMS: 'MANAGE_CAMPAIGNS', TRANSITION_CAMPAIGN: 'MANAGE_CAMPAIGNS', ASSIGN_ITEM: 'MANAGE_CAMPAIGNS', REVISE_CAMPAIGN: 'MANAGE_CAMPAIGNS', ADVANCE_RECURRENCE: 'MANAGE_CAMPAIGNS',
  LIST_TEMPLATES: 'VIEW_CAMPAIGNS', LIST_CAMPAIGNS: 'VIEW_CAMPAIGNS', VIEW_CAMPAIGN: 'VIEW_CAMPAIGNS', VIEW_PROGRESS: 'VIEW_CAMPAIGNS', LIST_ITEMS: 'VIEW_CAMPAIGNS', VIEW_ITEM: 'VIEW_CAMPAIGNS',
});
/** The capability only a VERIFIED_ADMIN context carries (free floor). Reads of existing campaigns authorise on it; it is the administrator marker. */
export const ADMINISTRATOR_CAPABILITY: Capability = 'VIEW_EVIDENCE';

const deny = (capability: Capability | null, reason: AuthDenialReason): AuthDecision => ({ allow: false, capability, reason });
const allow = (capability: Capability): AuthDecision => ({ allow: true, capability });

/** True for a context that carries the administrator marker. Assumes the context was verified (shape, arrays). */
export const isAdministratorContext = (ctx: AuthContext): boolean => ctx.capabilities.includes(ADMINISTRATOR_CAPABILITY);

/**
 * Capability decision for an action. The context is VERIFIED here (seal, tenant, invocation, lifetime, actor) against `verifier` and `nowMs`; item-level
 * visibility is `viewTierForItem` and assumes this returned allow. A thrown error is only a programming error (verifier missing): every runtime condition is a value.
 */
export function authorizeCampaignAction(action: CampaignAction, ctx: unknown, verifier: AuthVerifier | null | undefined, nowMs: number): AuthDecision {
  if (!(CAMPAIGN_ACTIONS as readonly string[]).includes(action)) return deny(null, 'UNKNOWN_CAPABILITY');
  const needed = ACTION_CAPABILITY[action];
  if (!verifier || typeof verifier.tenantId !== 'string' || typeof verifier.invocationId !== 'string' || !verifier.sealer) return deny(needed, 'PERMISSION_CHECK_FAILED');   // no verifier: fail closed
  const v = verifyAuthContext(ctx, verifier, nowMs);
  if (v.valid === false) return deny(needed, v.reason);
  const c = v.context as AuthContext;
  const admin = isAdministratorContext(c);
  if (needed === 'MANAGE_CAMPAIGNS') {
    if (!admin) return deny(needed, 'NOT_ADMINISTRATOR');
    return c.capabilities.includes('MANAGE_CAMPAIGNS') ? allow(needed) : deny(needed, 'LICENSE_REQUIRED');
  }
  if (admin) return allow(ADMINISTRATOR_CAPABILITY);
  if (c.capabilities.includes('VIEW_CAMPAIGNS')) return allow('VIEW_CAMPAIGNS');
  return deny('VIEW_CAMPAIGNS', 'ROLE_NOT_ASSIGNED');
}

export type ViewTier = 'FULL' | 'LIMITED';
const holdsAssignment = (ctx: AuthContext, held: readonly string[], a: AssigneeRef | null): boolean =>
  !!a && ((a.kind === 'ACTOR' && ctx.actor.kind === 'PSEUDONYM' && a.ref === ctx.actor.ref) || (a.kind === 'ROLE_SLOT' && held.includes(a.ref)));

/**
 * What this viewer may see of one item: FULL, LIMITED, or null (the item is invisible to them). Assumes `authorizeCampaignAction` allowed this context.
 * `heldSlotIds` are the named assignment slots the caller holds, resolved server-side (never part of the sealed claims, never a client hint).
 */
export function viewTierForItem(ctx: AuthContext, assignee: AssigneeRef | null, heldSlotIds: readonly string[] = []): ViewTier | null {
  if (!ctx || !Array.isArray(ctx.capabilities) || !Array.isArray(ctx.roles) || !ctx.actor || ctx.actor.kind !== 'PSEUDONYM') return null;
  if (isAdministratorContext(ctx) || ctx.roles.includes('APPROVER')) return 'FULL';
  if (ctx.roles.includes('REVIEWER') && holdsAssignment(ctx, heldSlotIds, assignee)) return 'FULL';
  // READ_ONLY = the delegated read capability with NO role slot (the sealing implementation accepts only REVIEWER, APPROVER, EXCEPTION_MANAGER and REMEDIATION_MANAGER today,
  // so the shared READ_ONLY / AUDITOR slots cannot be minted: requested change in the report). A reviewer who is not the assignee never learns the item exists.
  if (ctx.capabilities.includes('VIEW_CAMPAIGNS') && ctx.roles.length === 0) return 'LIMITED';
  return null;
}

export interface ItemViewFacts {
  readonly itemId: string; readonly campaignId: string; readonly itemType: ReviewItemType; readonly projectId: string | null; readonly status: ReviewItemStatus; readonly isOverdue: boolean;
  readonly reviewable: boolean; readonly notReviewableReasons: readonly string[]; readonly indicative: boolean; readonly evidenceSupport: { readonly [k: string]: JsonValue };
  readonly dueAtUtc: string | null; readonly assignee: AssigneeRef | null; readonly separation: SeparationFlag;
  /** R76f: the assignment revision a reassignment must expect (FULL tier only). Optional so existing fact builders stay valid. */
  readonly seq?: number;
}
export interface ItemFullDto extends ItemViewFacts { readonly tier: 'FULL' }
export interface ItemLimitedDto { readonly tier: 'LIMITED'; readonly itemId: string; readonly campaignId: string; readonly itemType: ReviewItemType; readonly projectId: string | null; readonly status: ReviewItemStatus; readonly isOverdue: boolean; readonly reviewable: boolean; readonly dueAtUtc: string | null }
export type ItemViewDto = ItemFullDto | ItemLimitedDto;

/** The ONLY place item facts become a client DTO. LIMITED copies an explicit allow-list of fields; nothing else can leak through it. */
export function projectItemForViewer(ctx: AuthContext, facts: ItemViewFacts, heldSlotIds: readonly string[] = []): ItemViewDto | null {
  const tier = viewTierForItem(ctx, facts.assignee, heldSlotIds);
  if (tier === 'FULL') return { tier: 'FULL', ...facts };
  if (tier === 'LIMITED') return { tier: 'LIMITED', itemId: facts.itemId, campaignId: facts.campaignId, itemType: facts.itemType, projectId: facts.projectId, status: facts.status, isOverdue: facts.isOverdue, reviewable: facts.reviewable, dueAtUtc: facts.dueAtUtc };
  return null;
}

/** Used by Lane 3B: only a holder of the REVIEWER slot to whom the item is assigned may act as its reviewer. Being an administrator does not make someone the reviewer. */
export function isAssignedReviewer(ctx: AuthContext, assignee: AssigneeRef | null, heldSlotIds: readonly string[] = []): boolean {
  return !!ctx && Array.isArray(ctx.roles) && ctx.roles.includes('REVIEWER') && !!ctx.actor && holdsAssignment(ctx, heldSlotIds, assignee);
}
