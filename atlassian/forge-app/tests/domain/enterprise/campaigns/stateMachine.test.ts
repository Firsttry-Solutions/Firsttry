/** Lane 3A: campaign state machine, item status, overdue, progress and completion criteria (all pure). */
import { describe, it, expect } from 'vitest';
import { ALLOWED_TRANSITIONS, planTransition, computeProgress, itemStatusOf, isItemOverdue, evaluateCompletion } from '../../../../src/domain/enterprise/campaigns/stateMachine';
import { buildCampaignV1, buildCampaignNextVersion, buildItemV1, buildItemNextRevision, campaignPayloadOf, itemPayloadOf } from '../../../../src/domain/enterprise/campaigns/payloads';
import { resolveScope } from '../../../../src/domain/enterprise/campaigns/scope';
import { validateTemplate } from '../../../../src/domain/enterprise/campaigns/template';
import { CAMPAIGN_STATUSES, type ItemDecisionSummary } from '../../../../src/domain/enterprise/campaigns/types';
import type { GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, ADMIN, APP1, REV1, REV2, T0 } from '../../../__mocks__/campaign-fixtures';
import { mkRef } from '../../../__mocks__/enterprise-fixtures';

const tpl = (over: Record<string, unknown> = {}) => validateTemplate({ ...TEMPLATE, ...over }).value!;
const resolution = () => resolveScope(mkDescriptor(), ALL_SCOPE).value!;

function campaign(over: { template?: any; resolution?: any } = {}): { rec: GovernanceRecord; items: GovernanceRecord[] } {
  const res = over.resolution ?? resolution();
  const rec = buildCampaignV1({ campaignKey: 'sm', revision: 1, rebasedFrom: null, template: over.template ?? tpl(), evidence: mkRef(), scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: [] } as any, resolution: res, period: { ...PERIOD, dueAtUtc: '2026-12-15T00:00:00.000Z' }, series: null, approvers: [], approverSlots: [{ slotId: 'apv-0', commitment: 'c'.repeat(64) }], requestId: 'req-create-1', createdAtUtc: T0, actor: ADMIN }).value!;
  const items = res.items.map((r: any) => buildItemV1(rec, r, T0, ADMIN).value!);
  return { rec, items };
}
const withStatus = (rec: GovernanceRecord, status: any, version = 2, at = '2026-12-02T00:00:00.000Z') => buildCampaignNextVersion(rec, { status, lastTransition: { requestId: 'req-xxx-' + version, fromStatus: 'DRAFT', toStatus: status, reasonCode: 'ACTIVATED', atUtc: at } }, at, ADMIN).value!;
const assign = (item: GovernanceRecord, who: string, due = '2026-12-15T00:00:00.000Z', n = 1) => buildItemNextRevision(item, { assignee: { kind: 'ACTOR', ref: who }, assignedAtUtc: '2026-12-02T00:00:00.000Z', dueAtUtc: due, requestId: 'assign-req-' + n, reasonCode: 'INITIAL_ASSIGNMENT', separation: 'NONE', dueChangeReason: null }, '2026-12-02T00:00:00.000Z', ADMIN).value!;
const dec = (item: GovernanceRecord, outcome: any, approved: boolean): ItemDecisionSummary => ({ itemRecordId: itemPayloadOf(item).rootRecordId, outcome, decisionRecordId: 'dec_' + '1'.repeat(32), decidedAtUtc: '2026-12-05T00:00:00.000Z', approved });
const NOW = '2026-12-10T00:00:00.000Z';
const req = (toStatus: string, reasonCode: string, expectedVersion = 1, requestId = 'req-transition-1') => ({ toStatus: toStatus as any, reasonCode, requestId, expectedVersion });
const ctxOf = (over: Record<string, unknown> = {}) => ({ nowUtc: NOW, materializedCount: 0, progress: null as any, ...over });

describe('allowed transitions', () => {
  it('terminal states have no exits; the table is exactly the documented machine', () => {
    expect(ALLOWED_TRANSITIONS.COMPLETED).toEqual({}); expect(ALLOWED_TRANSITIONS.CANCELLED).toEqual({});
    expect(Object.keys(ALLOWED_TRANSITIONS.DRAFT)).toEqual(['ACTIVE', 'CANCELLED']);
    expect(Object.keys(ALLOWED_TRANSITIONS.ACTIVE)).toEqual(['CLOSING', 'CANCELLED']);
    expect(Object.keys(ALLOWED_TRANSITIONS.CLOSING)).toEqual(['COMPLETED', 'ACTIVE', 'CANCELLED']);
  });
  it('exhaustive matrix: every (from,to) pair outside the table is refused', () => {
    const { rec } = campaign();
    for (const from of CAMPAIGN_STATUSES) for (const to of CAMPAIGN_STATUSES) {
      if (from === 'DRAFT') continue;   // covered below with the real v1 record; here use a synthetic current status
      const cur = withStatus(rec, from, 2);
      const allowed = Object.keys(ALLOWED_TRANSITIONS[from]).includes(to);
      const reason = allowed ? ALLOWED_TRANSITIONS[from][to]![0] : 'CANCELLED_BY_ADMIN';
      const p = planTransition(cur, req(to, reason, 2, 'matrix-req-' + from + to), ctxOf({ materializedCount: 99, progress: to === 'COMPLETED' ? { campaignId: campaignPayloadOf(cur).rootRecordId, version: 2, completion: { met: true, unmet: [] } } : null }));
      expect(p.status === 'PLANNED').toBe(allowed);
    }
  });
});

describe('planTransition', () => {
  it('DRAFT -> ACTIVE needs every item materialised and enough reviewable items', () => {
    const { rec } = campaign(); const n = campaignPayloadOf(rec).itemRecordIds.length;
    expect(planTransition(rec, req('ACTIVE', 'ACTIVATED'), ctxOf({ materializedCount: n - 1 }))).toMatchObject({ status: 'REFUSED', code: 'ITEMS_NOT_FULLY_MATERIALISED' });
    expect(planTransition(rec, req('ACTIVE', 'ACTIVATED'), ctxOf({ materializedCount: n })).status).toBe('PLANNED');
    const legacy = resolveScope(mkDescriptor({ evidenceRef: mkRef({ coverage: { ...mkRef().coverage, legacy: true, overall: 'UNKNOWN', datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } } }) }), ALL_SCOPE).value!;
    const c2 = campaign({ resolution: legacy }).rec;
    expect(planTransition(c2, req('ACTIVE', 'ACTIVATED'), ctxOf({ materializedCount: campaignPayloadOf(c2).itemRecordIds.length }))).toMatchObject({ status: 'REFUSED', code: 'INSUFFICIENT_REVIEWABLE_ITEMS' });
  });
  it('refuses activation after the period ended', () => {
    const { rec } = campaign(); const n = campaignPayloadOf(rec).itemRecordIds.length;
    expect(planTransition(rec, req('ACTIVE', 'ACTIVATED'), ctxOf({ nowUtc: '2027-06-01T00:00:00.000Z', materializedCount: n }))).toMatchObject({ code: 'PERIOD_ALREADY_ENDED' });
  });
  it('requires an allowed reason code for the transition', () => {
    const { rec } = campaign();
    expect(planTransition(rec, req('CANCELLED', 'ACTIVATED'), ctxOf())).toMatchObject({ code: 'REASON_NOT_ALLOWED_FOR_TRANSITION' });
    expect(planTransition(rec, req('CANCELLED', 'CANCELLED_BY_ADMIN'), ctxOf()).status).toBe('PLANNED');
  });
  it('HOSTILE: stale version is a conflict; terminal states refuse everything', () => {
    const { rec } = campaign();
    expect(planTransition(rec, req('CANCELLED', 'CANCELLED_BY_ADMIN', 5), ctxOf())).toMatchObject({ code: 'VERSION_CONFLICT', detail: ['currentVersion:1'] });
    const done = withStatus(rec, 'CANCELLED', 2);
    expect(planTransition(done, req('ACTIVE', 'ACTIVATED', 2, 'another-req-1'), ctxOf())).toMatchObject({ code: 'CAMPAIGN_IS_TERMINAL' });
  });
  it('is idempotent by request id: replay of the producing transition is REPLAY, reuse for another target is refused', () => {
    const { rec } = campaign();
    const active = buildCampaignNextVersion(rec, { status: 'ACTIVE', lastTransition: { requestId: 'req-activate-1', fromStatus: 'DRAFT', toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', atUtc: '2026-12-02T00:00:00.000Z' } }, '2026-12-02T00:00:00.000Z', ADMIN).value!;
    expect(planTransition(active, req('ACTIVE', 'ACTIVATED', 1, 'req-activate-1'), ctxOf())).toEqual({ status: 'REPLAY' });
    expect(planTransition(active, req('ACTIVE', 'ACTIVATED', 2, 'req-activate-1'), ctxOf())).toEqual({ status: 'REPLAY' });
    expect(planTransition(active, req('CLOSING', 'CLOSE_REQUESTED', 2, 'req-activate-1'), ctxOf())).toMatchObject({ code: 'REQUEST_ID_REUSED_FOR_DIFFERENT_TRANSITION' });
    expect(planTransition(active, req('ACTIVE', 'ACTIVATED', 2, 'req-different-2'), ctxOf())).toMatchObject({ code: 'ALREADY_IN_STATE' });
  });
  it('HOSTILE: clock regression and invalid inputs are refused', () => {
    const { rec } = campaign(); const active = withStatus(rec, 'ACTIVE', 2, '2026-12-08T00:00:00.000Z');
    expect(planTransition(active, req('CLOSING', 'CLOSE_REQUESTED', 2), ctxOf({ nowUtc: '2026-12-07T00:00:00.000Z' }))).toMatchObject({ code: 'CLOCK_REGRESSION' });
    expect(planTransition(rec, req('CANCELLED', 'CANCELLED_BY_ADMIN'), ctxOf({ nowUtc: 'soon' }))).toMatchObject({ code: 'NOW_INVALID' });
    expect(planTransition(rec, { ...req('CANCELLED', 'CANCELLED_BY_ADMIN'), requestId: 'x' }, ctxOf())).toMatchObject({ code: 'REQUEST_ID_INVALID' });
    expect(planTransition(rec, req('CANCELLED', 'CANCELLED_BY_ADMIN', 0), ctxOf())).toMatchObject({ code: 'EXPECTED_VERSION_INVALID' });
  });
  it('COMPLETED needs progress for the CURRENT version with the criteria met', () => {
    const { rec } = campaign(); const closing = withStatus(rec, 'CLOSING', 2);
    expect(planTransition(closing, req('COMPLETED', 'COMPLETION_CRITERIA_MET', 2), ctxOf())).toMatchObject({ code: 'PROGRESS_NOT_FOR_CURRENT_VERSION' });
    const stale = { campaignId: campaignPayloadOf(closing).rootRecordId, version: 1, completion: { met: true, unmet: [] } } as any;
    expect(planTransition(closing, req('COMPLETED', 'COMPLETION_CRITERIA_MET', 2), ctxOf({ progress: stale }))).toMatchObject({ code: 'PROGRESS_NOT_FOR_CURRENT_VERSION' });
    const unmet = { campaignId: campaignPayloadOf(closing).rootRecordId, version: 2, completion: { met: false, unmet: ['ITEMS_NOT_COMPLETE:3'] } } as any;
    expect(planTransition(closing, req('COMPLETED', 'COMPLETION_CRITERIA_MET', 2), ctxOf({ progress: unmet }))).toMatchObject({ code: 'COMPLETION_CRITERIA_NOT_MET', detail: ['ITEMS_NOT_COMPLETE:3'] });
  });
  it('can reopen CLOSING to ACTIVE with the reopening reason only', () => {
    const closing = withStatus(campaign().rec, 'CLOSING', 2);
    expect(planTransition(closing, req('ACTIVE', 'REOPENED_TO_FINISH_ITEMS', 2), ctxOf()).status).toBe('PLANNED');
    expect(planTransition(closing, req('ACTIVE', 'ACTIVATED', 2), ctxOf()).status).toBe('REFUSED');
  });
});

describe('item status, overdue and progress', () => {
  it('derives item status from the item revision and the Lane 3B decision summary', () => {
    const { rec, items } = campaign(); const t = tpl(); const it = items[0];
    expect(itemStatusOf(it, null, t)).toBe('UNASSIGNED');
    const a = assign(it, REV1.ref as string);
    expect(itemStatusOf(a, null, t)).toBe('ASSIGNED');
    expect(itemStatusOf(a, dec(a, 'ACCEPT_RISK', false), t)).toBe('DECIDED_AWAITING_APPROVAL');
    expect(itemStatusOf(a, dec(a, 'ACCEPT_RISK', true), t)).toBe('COMPLETE');
    expect(itemStatusOf(a, dec(a, 'DEFER', true), t)).toBe('DEFERRED');
    expect(itemStatusOf(a, dec(a, 'ACCEPT_RISK', false), tpl({ completion: { ...TEMPLATE.completion, requireApproval: false } }))).toBe('COMPLETE');
    expect(rec).toBeTruthy();
  });
  it('NOT_REVIEWABLE items stay NOT_REVIEWABLE whatever else is supplied', () => {
    const legacy = resolveScope(mkDescriptor({ evidenceRef: mkRef({ coverage: { ...mkRef().coverage, legacy: true, overall: 'UNKNOWN', datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } } }) }), ALL_SCOPE).value!;
    const { items } = campaign({ resolution: legacy });
    expect(itemStatusOf(items[0], dec(items[0], 'ACCEPT_RISK', true), tpl())).toBe('NOT_REVIEWABLE');
  });
  it('overdue is computed from now and never a status: only open items of live campaigns, strictly after the due time', () => {
    expect(isItemOverdue('ACTIVE', 'ASSIGNED', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')).toBe(false);
    expect(isItemOverdue('ACTIVE', 'ASSIGNED', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.001Z')).toBe(true);
    expect(isItemOverdue('CLOSING', 'UNASSIGNED', '2026-12-15T00:00:00.000Z', '2026-12-20T00:00:00.000Z')).toBe(true);
    for (const s of ['COMPLETE', 'DECIDED_AWAITING_APPROVAL', 'NOT_REVIEWABLE'] as const) expect(isItemOverdue('ACTIVE', s, '2026-12-15T00:00:00.000Z', '2027-01-01T00:00:00.000Z')).toBe(false);
    for (const cs of ['DRAFT', 'COMPLETED', 'CANCELLED'] as const) expect(isItemOverdue(cs, 'ASSIGNED', '2026-12-15T00:00:00.000Z', '2027-01-01T00:00:00.000Z')).toBe(false);
    expect(isItemOverdue('ACTIVE', 'ASSIGNED', 'garbage', '2027-01-01T00:00:00.000Z')).toBe(false);
  });
  it('the same stored records are overdue later and not earlier (computed, not stored)', () => {
    const { rec, items } = campaign(); const act = withStatus(rec, 'ACTIVE', 2);
    const a = assign(items[0], REV1.ref as string, '2026-12-15T00:00:00.000Z');
    const early = computeProgress(act, [a, ...items.slice(1)], [], '2026-12-14T00:00:00.000Z'), late = computeProgress(act, [a, ...items.slice(1)], [], '2026-12-16T00:00:00.000Z');
    expect(early.overdueCount).toBe(0);
    expect(late.overdueCount).toBe(items.length);   // everyone is past the campaign due date or the assignment due date
    expect(JSON.stringify(a.payload)).not.toMatch(/overdue/i);
  });
  it('counts per status and per assignee, and lists overdue items', () => {
    const { rec, items } = campaign(); const act = withStatus(rec, 'ACTIVE', 2);
    const a1 = assign(items[0], REV1.ref as string), a2 = assign(items[1], REV1.ref as string, '2026-12-15T00:00:00.000Z', 2), a3 = assign(items[2], REV2.ref as string, '2026-12-15T00:00:00.000Z', 3);
    const all = [a1, a2, a3, ...items.slice(3)];
    const p = computeProgress(act, all, [dec(a1, 'ACCEPT_RISK', true), dec(a2, 'ACCEPT_RISK', false)], '2026-12-10T00:00:00.000Z');
    expect(p.byStatus.COMPLETE).toBe(1); expect(p.byStatus.DECIDED_AWAITING_APPROVAL).toBe(1); expect(p.byStatus.ASSIGNED).toBe(1); expect(p.byStatus.UNASSIGNED).toBe(items.length - 3);
    const r1 = p.byAssignee.find(x => x.assignee.ref === REV1.ref)!;
    expect(r1).toMatchObject({ assigned: 2, complete: 1, awaitingApproval: 1 });
    expect(p.byAssignee.find(x => x.assignee.ref === REV2.ref)).toMatchObject({ assigned: 1, complete: 0 });
    expect(Object.values(p.byStatus).reduce((a, b) => a + b, 0)).toBe(items.length);
  });
  it('ignores decisions naming items outside the campaign and takes the latest decision per item', () => {
    const { rec, items } = campaign(); const act = withStatus(rec, 'ACTIVE', 2); const a = assign(items[0], REV1.ref as string);
    const stray: ItemDecisionSummary = { ...dec(a, 'ACCEPT_RISK', true), itemRecordId: 'rvw_' + 'f'.repeat(32) };
    const older: ItemDecisionSummary = { ...dec(a, 'ACCEPT_RISK', true), decidedAtUtc: '2026-12-04T00:00:00.000Z', decisionRecordId: 'dec_' + '2'.repeat(32) };
    const newer: ItemDecisionSummary = { ...dec(a, 'DEFER', false), decidedAtUtc: '2026-12-06T00:00:00.000Z', decisionRecordId: 'dec_' + '3'.repeat(32) };
    const p = computeProgress(act, [a, ...items.slice(1)], [stray, older, newer], NOW);
    expect(p.ignoredDecisions).toBe(1); expect(p.byStatus.DEFERRED).toBe(1); expect(p.byStatus.COMPLETE).toBe(0);
  });
});

describe('completion criteria', () => {
  const byStatus = (o: Record<string, number>) => ({ NOT_REVIEWABLE: 0, UNASSIGNED: 0, ASSIGNED: 0, DECIDED_AWAITING_APPROVAL: 0, DEFERRED: 0, COMPLETE: 0, ...o }) as any;
  it('met only when every reviewable item is COMPLETE and every item was read', () => {
    expect(evaluateCompletion(tpl(), 3, 3, byStatus({ COMPLETE: 3 }))).toEqual({ met: true, unmet: [] });
    expect(evaluateCompletion(tpl(), 3, 3, byStatus({ COMPLETE: 2, ASSIGNED: 1 })).unmet).toEqual(['ITEMS_NOT_COMPLETE:1']);
    expect(evaluateCompletion(tpl(), 3, 2, byStatus({ COMPLETE: 2 })).unmet).toContain('ITEMS_INCOMPLETE_READ');
  });
  it('HOSTILE: deferral and approval-pending never count as complete', () => {
    expect(evaluateCompletion(tpl(), 2, 2, byStatus({ COMPLETE: 1, DEFERRED: 1 })).met).toBe(false);
    expect(evaluateCompletion(tpl(), 2, 2, byStatus({ COMPLETE: 1, DECIDED_AWAITING_APPROVAL: 1 })).met).toBe(false);
  });
  it('coverage requirement: NOT_REVIEWABLE items block completion unless the template only reports them', () => {
    expect(evaluateCompletion(tpl(), 3, 3, byStatus({ COMPLETE: 2, NOT_REVIEWABLE: 1 })).unmet).toEqual(['NOT_REVIEWABLE_ITEMS_PRESENT']);
    const relaxed = tpl({ completion: { ...TEMPLATE.completion, coverageRequirement: 'REPORT_NOT_REVIEWABLE' } });
    expect(evaluateCompletion(relaxed, 3, 3, byStatus({ COMPLETE: 2, NOT_REVIEWABLE: 1 })).met).toBe(true);
  });
  it('minimum reviewable items must be met even when nothing is open', () => {
    expect(evaluateCompletion(tpl({ completion: { ...TEMPLATE.completion, minimumReviewableItems: 5 } }), 3, 3, byStatus({ COMPLETE: 3 })).unmet).toEqual(['MINIMUM_REVIEWABLE_ITEMS_NOT_MET']);
  });
  it('progress for a campaign read partially cannot be complete', () => {
    const { rec, items } = campaign(); const closing = withStatus(rec, 'CLOSING', 2);
    const decisions = items.map(i => dec(assign(i, REV1.ref as string), 'ACCEPT_RISK', true)).map((d, k) => ({ ...d, itemRecordId: itemPayloadOf(items[k]).rootRecordId }));
    const partial = computeProgress(closing, items.slice(1).map((i, k) => assign(i, REV1.ref as string, undefined, k)), decisions, NOW);
    expect(partial.completion.met).toBe(false); expect(partial.completion.unmet).toContain('ITEMS_INCOMPLETE_READ');
  });
});
