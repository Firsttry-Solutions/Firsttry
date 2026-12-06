/**
 * Campaign state machine, item status derivation and progress: pure functions. No clock (time is a parameter), no storage, no side effect.
 *
 *   DRAFT -> ACTIVE | CANCELLED          ACTIVE -> CLOSING | CANCELLED
 *   CLOSING -> COMPLETED | ACTIVE (reopen) | CANCELLED          COMPLETED, CANCELLED: terminal
 *
 * Transitions are idempotent by requestId (replaying the transition that produced the current state is a REPLAY, not an error and not a new version) and
 * protected by version compare-and-set. Overdue is computed (`isOverdue`), never stored. Item status is derived from the item revision plus the read-only
 * Lane 3B decision summary. Completion never relies on a partial read: it needs every item of the campaign.
 */
import { parseUtcIso } from '../canonical';
import type { GovernanceRecord } from '../governanceRecord';
import { REVIEW_ITEM_STATUSES, TERMINAL_CAMPAIGN_STATUSES, type AssigneeRef, type CampaignStatus, type ItemDecisionSummary, type ReviewItemStatus } from './types';
import { campaignPayloadOf, itemPayloadOf, type LastTransition } from './payloads';
import type { CampaignTemplate } from './template';

const CANCEL_REASONS = ['CANCELLED_BY_ADMIN', 'SUPERSEDED_BY_NEWER_EVIDENCE', 'CREATED_IN_ERROR'] as const;
export const ALLOWED_TRANSITIONS: Readonly<Record<CampaignStatus, Readonly<Partial<Record<CampaignStatus, readonly string[]>>>>> = Object.freeze({
  DRAFT: { ACTIVE: ['ACTIVATED'], CANCELLED: CANCEL_REASONS },
  ACTIVE: { CLOSING: ['PERIOD_ENDED', 'CLOSE_REQUESTED'], CANCELLED: CANCEL_REASONS },
  CLOSING: { COMPLETED: ['COMPLETION_CRITERIA_MET'], ACTIVE: ['REOPENED_TO_FINISH_ITEMS'], CANCELLED: CANCEL_REASONS },
  COMPLETED: {}, CANCELLED: {},
});

// ---- item status and progress --------------------------------------------------------------------------------------------------------------------

/** Effective due date of an item: its assignment's, else the campaign's. */
export const effectiveDueUtc = (item: GovernanceRecord, campaign: GovernanceRecord): string => itemPayloadOf(item).assignment?.dueAtUtc ?? campaignPayloadOf(campaign).period.dueAtUtc;

export function itemStatusOf(item: GovernanceRecord, decision: ItemDecisionSummary | null, template: CampaignTemplate): ReviewItemStatus {
  const p = itemPayloadOf(item);
  if (!p.reviewable) return 'NOT_REVIEWABLE';
  if (decision) {
    if (!(template.completion.acceptableOutcomes as readonly string[]).includes(decision.outcome)) return 'DEFERRED';
    return template.completion.requireApproval && !decision.approved ? 'DECIDED_AWAITING_APPROVAL' : 'COMPLETE';
  }
  return p.assignment ? 'ASSIGNED' : 'UNASSIGNED';
}

/** Overdue is a pure function of (campaign status, item status, due, now). It never persists. */
export function isItemOverdue(campaignStatus: CampaignStatus, status: ReviewItemStatus, dueAtUtc: string, nowUtc: string): boolean {
  if (campaignStatus !== 'ACTIVE' && campaignStatus !== 'CLOSING') return false;
  if (status !== 'UNASSIGNED' && status !== 'ASSIGNED' && status !== 'DEFERRED') return false;
  const due = parseUtcIso(dueAtUtc), now = parseUtcIso(nowUtc);
  return due !== null && now !== null && now > due;
}

/** Latest decision per item (by decidedAt then record id), ignoring decisions that name an item outside the campaign. */
function latestDecisions(itemIds: ReadonlySet<string>, decisions: readonly ItemDecisionSummary[]): { map: Map<string, ItemDecisionSummary>; ignored: number } {
  const map = new Map<string, ItemDecisionSummary>(); let ignored = 0;
  for (const d of decisions) {
    if (!itemIds.has(d.itemRecordId)) { ignored++; continue; }
    const cur = map.get(d.itemRecordId);
    const a = parseUtcIso(d.decidedAtUtc) ?? 0, b = cur ? parseUtcIso(cur.decidedAtUtc) ?? 0 : -1;
    if (!cur || a > b || (a === b && d.decisionRecordId > cur.decisionRecordId)) map.set(d.itemRecordId, d);
  }
  return { map, ignored };
}

export interface CompletionCheck { readonly met: boolean; readonly unmet: readonly string[] }
export interface AssigneeProgress { readonly assignee: AssigneeRef; readonly assigned: number; readonly complete: number; readonly awaitingApproval: number; readonly deferred: number; readonly overdue: number }
export interface CampaignProgress {
  readonly campaignId: string; readonly status: CampaignStatus; readonly version: number; readonly asOfUtc: string;
  readonly itemCount: number; readonly itemsRead: number;
  readonly byStatus: Readonly<Record<ReviewItemStatus, number>>;
  readonly overdueCount: number; readonly overdueItemIds: readonly string[];
  readonly byAssignee: readonly AssigneeProgress[];
  readonly ignoredDecisions: number;
  readonly completion: CompletionCheck;
}

const MAX_OVERDUE_LISTED = 100;
export function evaluateCompletion(template: CampaignTemplate, itemCount: number, itemsRead: number, byStatus: Readonly<Record<ReviewItemStatus, number>>): CompletionCheck {
  const unmet: string[] = [];
  if (itemsRead !== itemCount) unmet.push('ITEMS_INCOMPLETE_READ');
  const reviewable = itemCount - byStatus.NOT_REVIEWABLE;
  if (reviewable < template.completion.minimumReviewableItems) unmet.push('MINIMUM_REVIEWABLE_ITEMS_NOT_MET');
  if (template.completion.coverageRequirement === 'ALL_ITEMS_REVIEWABLE' && byStatus.NOT_REVIEWABLE > 0) unmet.push('NOT_REVIEWABLE_ITEMS_PRESENT');
  const open = reviewable - byStatus.COMPLETE;
  if (open > 0) unmet.push(`ITEMS_NOT_COMPLETE:${open}`);
  return { met: unmet.length === 0, unmet: unmet.sort() };
}

/** Progress of one campaign from its current version, ALL its item heads and the Lane 3B decision summaries. */
export function computeProgress(campaign: GovernanceRecord, items: readonly GovernanceRecord[], decisions: readonly ItemDecisionSummary[], nowUtc: string): CampaignProgress {
  const c = campaignPayloadOf(campaign);
  if (parseUtcIso(nowUtc) === null) throw new Error('PROGRESS_NOW_INVALID');
  const ids = new Set(c.itemRecordIds);
  const seen = new Set<string>();
  const byStatus = Object.fromEntries(REVIEW_ITEM_STATUSES.map(s => [s, 0])) as Record<ReviewItemStatus, number>;
  const { map: dmap, ignored } = latestDecisions(ids, decisions);
  const per = new Map<string, { assignee: AssigneeRef; assigned: number; complete: number; awaitingApproval: number; deferred: number; overdue: number }>();
  const overdueIds: string[] = []; let overdue = 0; let read = 0;
  for (const it of items) {
    const p = itemPayloadOf(it);
    if (!ids.has(p.rootRecordId) || seen.has(p.rootRecordId)) continue;
    seen.add(p.rootRecordId); read++;
    const status = itemStatusOf(it, dmap.get(p.rootRecordId) ?? null, c.template);
    byStatus[status]++;
    const od = isItemOverdue(c.status, status, effectiveDueUtc(it, campaign), nowUtc);
    if (od) { overdue++; if (overdueIds.length < MAX_OVERDUE_LISTED) overdueIds.push(p.rootRecordId); }
    if (p.assignment) {
      const a = p.assignment.assignee, k = `${a.kind}:${a.ref}`;
      const row = per.get(k) ?? { assignee: a, assigned: 0, complete: 0, awaitingApproval: 0, deferred: 0, overdue: 0 };
      row.assigned++;
      if (status === 'COMPLETE') row.complete++; else if (status === 'DECIDED_AWAITING_APPROVAL') row.awaitingApproval++; else if (status === 'DEFERRED') row.deferred++;
      if (od) row.overdue++;
      per.set(k, row);
    }
  }
  return {
    campaignId: c.rootRecordId, status: c.status, version: c.version, asOfUtc: nowUtc, itemCount: c.itemRecordIds.length, itemsRead: read, byStatus, overdueCount: overdue, overdueItemIds: overdueIds.sort(),
    byAssignee: [...per.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v), ignoredDecisions: ignored,
    completion: evaluateCompletion(c.template, c.itemRecordIds.length, read, byStatus),
  };
}

// ---- transitions ---------------------------------------------------------------------------------------------------------------------------------

export interface TransitionRequest { readonly toStatus: CampaignStatus; readonly reasonCode: string; readonly requestId: string; readonly expectedVersion: number }
export interface TransitionContext { readonly nowUtc: string; readonly materializedCount: number; readonly progress: CampaignProgress | null }
export type TransitionPlan =
  | { status: 'PLANNED'; next: { status: CampaignStatus; lastTransition: LastTransition } }
  | { status: 'REPLAY' }
  | { status: 'REFUSED'; code: string; detail: readonly string[] };

const refuse = (code: string, detail: readonly string[] = []): TransitionPlan => ({ status: 'REFUSED', code, detail });

/** Decide a transition against the CURRENT version of a campaign. Never mutates; the caller appends the planned version through a CAS write. */
export function planTransition(current: GovernanceRecord, req: TransitionRequest, ctx: TransitionContext): TransitionPlan {
  const c = campaignPayloadOf(current);
  const now = parseUtcIso(ctx.nowUtc);
  if (now === null) return refuse('NOW_INVALID');
  if (!req || typeof req.requestId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  if (!Number.isInteger(req.expectedVersion) || req.expectedVersion < 1) return refuse('EXPECTED_VERSION_INVALID');
  if (c.lastTransition.requestId === req.requestId) return c.status === req.toStatus ? { status: 'REPLAY' } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_TRANSITION');
  if (req.expectedVersion !== c.version) return refuse('VERSION_CONFLICT', [`currentVersion:${c.version}`]);
  if (TERMINAL_CAMPAIGN_STATUSES.includes(c.status)) return refuse('CAMPAIGN_IS_TERMINAL');
  const allowed = ALLOWED_TRANSITIONS[c.status]?.[req.toStatus];
  if (!allowed) return refuse(c.status === req.toStatus ? 'ALREADY_IN_STATE' : 'TRANSITION_NOT_ALLOWED', [`${c.status}->${String(req.toStatus)}`]);
  if (!allowed.includes(req.reasonCode)) return refuse('REASON_NOT_ALLOWED_FOR_TRANSITION', [`allowed:${allowed.join(',')}`]);
  const last = parseUtcIso(c.lastTransition.atUtc);
  if (last !== null && now < last) return refuse('CLOCK_REGRESSION', [`lastTransitionAtUtc:${c.lastTransition.atUtc}`]);
  if (req.toStatus === 'ACTIVE' && c.status === 'DRAFT') {
    if (ctx.materializedCount !== c.itemRecordIds.length) return refuse('ITEMS_NOT_FULLY_MATERIALISED', [`materialised:${ctx.materializedCount}/${c.itemRecordIds.length}`]);
    if (c.scopeResolution.reviewableCount < c.template.completion.minimumReviewableItems) return refuse('INSUFFICIENT_REVIEWABLE_ITEMS', [`reviewable:${c.scopeResolution.reviewableCount}`]);
    if (now >= (parseUtcIso(c.period.endUtc) as number)) return refuse('PERIOD_ALREADY_ENDED');
  }
  if (req.toStatus === 'COMPLETED') {
    if (!ctx.progress || ctx.progress.campaignId !== c.rootRecordId || ctx.progress.version !== c.version) return refuse('PROGRESS_NOT_FOR_CURRENT_VERSION');
    if (!ctx.progress.completion.met) return refuse('COMPLETION_CRITERIA_NOT_MET', ctx.progress.completion.unmet);
  }
  return { status: 'PLANNED', next: { status: req.toStatus, lastTransition: { requestId: req.requestId, fromStatus: c.status, toStatus: req.toStatus, reasonCode: req.reasonCode, atUtc: ctx.nowUtc } } };
}
