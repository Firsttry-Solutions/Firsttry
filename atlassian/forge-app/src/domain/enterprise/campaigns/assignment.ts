/**
 * Assignment planning (pure). An assignment is a new REVIEW_ITEM revision, never an in-place edit.
 *
 * Rules: only DRAFT or ACTIVE campaigns accept assignment; only reviewable items can be assigned; an item that already has a Lane 3B decision is not
 * re-assignable here; replay of the same requestId is idempotent; a stale item sequence is a CONFLICT (concurrent assignment: exactly one writer wins);
 * the assignee may not be an approver of the campaign and an administrator may not assign an item to themself, EXCEPT under the shared policy default's explicit
 * single-administrator opt-in (policyDefaults SodConfig: SEPARATION_REQUIRED by default; SINGLE_ADMIN_ALLOWED needs explicitOptIn), in which case the item carries a
 * PERMANENT disclosure flag (SINGLE_ADMIN_SELF_ASSIGNED / SINGLE_ADMIN_APPROVER_ASSIGNED; independent approval is NOT established, never silently "separated");
 * a person-attributed (ACTOR) assignee is refused with IDENTITY_PERSISTENCE_NOT_APPROVED unless the identity feature flag is on (role-slot assignees always work);
 * assigning or reassigning after the due date
 * needs an explicit reason code and does NOT move the due date (the item stays overdue) unless an explicit, reasoned extension is requested.
 * No identity is persisted: an assignee is an actor pseudonym or a role-slot label.
 */
import { parseUtcIso } from '../canonical';
import type { GovernanceRecord } from '../governanceRecord';
import type { ActorRef } from '../actorRef';
import type { AssigneeRef, ItemDecisionSummary, SeparationFlag } from './types';
import { campaignPayloadOf, itemPayloadOf, type ItemAssignment } from './payloads';
import { checkRoleSlotSeparation, DEFAULT_SOD_CONFIG, type SodConfig } from '../policyDefaults';
import { parseActorRef } from '../actorRef';

export const ASSIGNMENT_REASONS = ['INITIAL_ASSIGNMENT', 'REASSIGNED', 'REASSIGN_AFTER_DUE', 'ASSIGNED_AFTER_DUE', 'REVIEWER_UNAVAILABLE', 'WORKLOAD_REBALANCE', 'DUE_DATE_EXTENDED'] as const;
export type AssignmentReason = typeof ASSIGNMENT_REASONS[number];
export const DUE_CHANGE_REASONS = ['DUE_DATE_EXTENDED', 'REVIEWER_UNAVAILABLE', 'SCOPE_CLARIFICATION'] as const;

export interface AssignmentRequest {
  readonly requestId: string; readonly assignee: AssigneeRef; readonly expectedSeq: number;
  readonly reasonCode?: AssignmentReason; readonly dueAtUtc?: string; readonly dueChangeReason?: typeof DUE_CHANGE_REASONS[number];
}
export type AssignmentPlan =
  | { status: 'PLANNED'; assignment: ItemAssignment }
  | { status: 'REPLAY' }
  | { status: 'REFUSED'; code: string };

const ACTOR_REF = /^ap1_[0-9a-f]{16}$/, SLOT_REF = /^[A-Z][A-Z0-9_]{1,39}$/, REQ = /^[A-Za-z0-9._:-]{8,128}$/;
const refuse = (code: string): AssignmentPlan => ({ status: 'REFUSED', code });
export const assigneeKey = (a: AssigneeRef): string => `${a.kind}:${a.ref}`;
export const sameAssignee = (a: AssigneeRef, b: AssigneeRef): boolean => a.kind === b.kind && a.ref === b.ref;

export function validateAssignee(a: unknown): a is AssigneeRef {
  const x = a as AssigneeRef;
  return !!x && typeof x === 'object' && Object.keys(x).sort().join(',') === 'kind,ref' && ((x.kind === 'ACTOR' && typeof x.ref === 'string' && ACTOR_REF.test(x.ref)) || (x.kind === 'ROLE_SLOT' && typeof x.ref === 'string' && SLOT_REF.test(x.ref)));
}

export function planAssignment(input: { campaign: GovernanceRecord; item: GovernanceRecord; request: AssignmentRequest; nowUtc: string; assigner: ActorRef; decision: ItemDecisionSummary | null; sod?: SodConfig; identityPersistence?: boolean; /** resolved approver pseudonyms (v2: from the bound links; absent = the hashed v1 list) */ approvers?: readonly string[] }): AssignmentPlan {
  const { campaign, item, request: r, nowUtc, assigner, decision } = input;
  const sod = input.sod ?? DEFAULT_SOD_CONFIG;
  const c = campaignPayloadOf(campaign), it = itemPayloadOf(item);
  const now = parseUtcIso(nowUtc);
  if (now === null) return refuse('NOW_INVALID');
  if (!r || typeof r.requestId !== 'string' || !REQ.test(r.requestId)) return refuse('REQUEST_ID_INVALID');
  if (!validateAssignee(r.assignee)) return refuse('ASSIGNEE_INVALID');
  if (!Number.isInteger(r.expectedSeq) || r.expectedSeq < 1) return refuse('EXPECTED_SEQ_INVALID');
  if (r.reasonCode !== undefined && !(ASSIGNMENT_REASONS as readonly string[]).includes(r.reasonCode)) return refuse('REASON_INVALID');
  if (r.dueChangeReason !== undefined && !(DUE_CHANGE_REASONS as readonly string[]).includes(r.dueChangeReason)) return refuse('DUE_CHANGE_REASON_INVALID');
  if (it.campaign.recordId !== c.rootRecordId) return refuse('ITEM_NOT_IN_CAMPAIGN');
  const cur = it.assignment;
  if (cur && cur.requestId === r.requestId) return sameAssignee(cur.assignee, r.assignee) ? { status: 'REPLAY' } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_ASSIGNMENT');
  if (c.status !== 'DRAFT' && c.status !== 'ACTIVE') return refuse('CAMPAIGN_NOT_ASSIGNABLE');
  if (!it.reviewable) return refuse('ITEM_NOT_REVIEWABLE');
  if (r.expectedSeq !== it.seq) return refuse('ITEM_SEQUENCE_CONFLICT');
  if (decision) return refuse('ITEM_ALREADY_DECIDED');
  const last = cur ? parseUtcIso(cur.assignedAtUtc) : null, created = parseUtcIso(item.createdAtUtc);
  if ((last !== null && now < last) || (created !== null && now < created)) return refuse('CLOCK_REGRESSION');
  if (r.assignee.kind === 'ACTOR' && input.identityPersistence !== true) return refuse('IDENTITY_PERSISTENCE_NOT_APPROVED');
  let separation: SeparationFlag = 'NONE';
  if (r.assignee.kind === 'ACTOR' && (input.approvers ?? c.approvers ?? []).includes(r.assignee.ref)) {
    // The same actor in the reviewer slot and an approver slot is one actor (shared role-slot rule): refused by default, flagged only under the explicit opt-in.
    const a = parseActorRef({ kind: 'PSEUDONYM', ref: r.assignee.ref });
    if (!a.ok) return refuse('ASSIGNEE_INVALID');
    const sep = checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: a.value }, { roleSlot: 'APPROVER', actor: a.value }], sod);
    if (!sep.ok) return refuse('ASSIGNEE_IS_CAMPAIGN_APPROVER');
    separation = 'SINGLE_ADMIN_APPROVER_ASSIGNED';
  }
  if (r.assignee.kind === 'ACTOR' && assigner.kind === 'PSEUDONYM' && assigner.ref === r.assignee.ref) {
    if (!(sod.mode === 'SINGLE_ADMIN_ALLOWED' && sod.explicitOptIn === true)) return refuse('SELF_ASSIGNMENT_PROHIBITED');
    separation = 'SINGLE_ADMIN_SELF_ASSIGNED';
  }
  if (cur && sameAssignee(cur.assignee, r.assignee) && r.dueAtUtc === undefined) return refuse('ASSIGNMENT_UNCHANGED');
  let due = cur ? cur.dueAtUtc : c.period.dueAtUtc;
  let dueChangeReason: string | null = null;
  if (r.dueAtUtc !== undefined) {
    const nd = parseUtcIso(r.dueAtUtc);
    if (nd === null) return refuse('DUE_DATE_INVALID');
    if (nd <= now) return refuse('DUE_DATE_NOT_IN_FUTURE');
    if (nd > (parseUtcIso(c.period.endUtc) as number)) return refuse('DUE_DATE_AFTER_PERIOD_END');
    if (r.dueChangeReason === undefined) return refuse('DUE_CHANGE_REASON_REQUIRED');
    due = new Date(nd).toISOString(); dueChangeReason = r.dueChangeReason;
  }
  const pastDue = (parseUtcIso(due) as number) < now;
  let reason: AssignmentReason = r.reasonCode ?? (cur ? 'REASSIGNED' : 'INITIAL_ASSIGNMENT');
  if (pastDue) {
    const need: AssignmentReason = cur ? 'REASSIGN_AFTER_DUE' : 'ASSIGNED_AFTER_DUE';
    if (r.reasonCode !== need) return refuse('AFTER_DUE_REASON_REQUIRED');
    reason = need;
  }
  return { status: 'PLANNED', assignment: {
    assignee: { kind: r.assignee.kind, ref: r.assignee.ref }, assignedAtUtc: nowUtc, dueAtUtc: due, requestId: r.requestId, reasonCode: reason, separation, dueChangeReason,
  } };
}
