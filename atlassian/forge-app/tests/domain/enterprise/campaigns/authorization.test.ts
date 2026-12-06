/** Lane 3A authorisation boundary: pure, deny by default, injected context. */
import { describe, it, expect } from 'vitest';
import { authorizeCampaignAction, CAMPAIGN_ACTIONS, ACTION_CAPABILITY, viewTierForItem, projectItemForViewer, type ItemViewFacts, type AuthContext } from '../../../../src/domain/enterprise/campaigns/authorization';
import { CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';
import { ctx, adminCtx, reviewerCtx, approverCtx, readOnlyCtx, REV1, REV2, ADMIN, NO_ACTOR } from '../../../__mocks__/campaign-fixtures';

const MANAGE = CAMPAIGN_ACTIONS.filter(a => ACTION_CAPABILITY[a] === 'MANAGE_CAMPAIGNS');
const VIEW = CAMPAIGN_ACTIONS.filter(a => ACTION_CAPABILITY[a] === 'VIEW_CAMPAIGNS');

describe('capability mapping', () => {
  it('uses only the shared MANAGE_CAMPAIGNS and VIEW_CAMPAIGNS capabilities and maps every action', () => {
    for (const a of CAMPAIGN_ACTIONS) expect(CAPABILITIES).toContain(ACTION_CAPABILITY[a]);
    expect(new Set(CAMPAIGN_ACTIONS.map(a => ACTION_CAPABILITY[a]))).toEqual(new Set(['MANAGE_CAMPAIGNS', 'VIEW_CAMPAIGNS']));
    expect(MANAGE.length + VIEW.length).toBe(CAMPAIGN_ACTIONS.length);
  });
});

describe('MANAGE_CAMPAIGNS requires a VERIFIED administrator', () => {
  it.each(MANAGE)('%s: allowed for a verified administrator', a => { expect(authorizeCampaignAction(a, adminCtx())).toEqual({ allow: true, capability: 'MANAGE_CAMPAIGNS' }); });
  it.each(MANAGE)('%s: denied for reviewer, approver and read-only', a => {
    for (const c of [reviewerCtx(REV1), approverCtx(), readOnlyCtx()]) expect(authorizeCampaignAction(a, c)).toEqual({ allow: false, capability: 'MANAGE_CAMPAIGNS', reason: 'NOT_ADMINISTRATOR' });
  });
  it('HOSTILE: an ADMINISTRATOR role slot without a verified administrator check grants nothing', () => {
    expect(authorizeCampaignAction('CREATE_CAMPAIGN', ctx(ADMIN, { roles: ['ADMINISTRATOR'] }))).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });
    expect(authorizeCampaignAction('CREATE_CAMPAIGN', ctx(ADMIN, { roles: ['ADMINISTRATOR'], adminCheck: 'NOT_PERFORMED' }))).toMatchObject({ allow: false, reason: 'PERMISSION_CHECK_FAILED' });
  });
  it('maps failed and malformed permission checks to their own denial reasons', () => {
    expect(authorizeCampaignAction('ASSIGN_ITEM', adminCtx(ADMIN, { adminCheck: 'CHECK_FAILED' }))).toMatchObject({ allow: false, reason: 'PERMISSION_CHECK_FAILED' });
    expect(authorizeCampaignAction('ASSIGN_ITEM', adminCtx(ADMIN, { adminCheck: 'MALFORMED' }))).toMatchObject({ allow: false, reason: 'MALFORMED_PERMISSION_RESPONSE' });
  });
});

describe('deny by default', () => {
  it('HOSTILE: scheduled/async invocation (no user context) is denied everything, even with an administrator-looking context', () => {
    for (const a of CAMPAIGN_ACTIONS) expect(authorizeCampaignAction(a, adminCtx(NO_ACTOR as any))).toMatchObject({ allow: false, reason: 'NO_IDENTITY' });
  });
  it('fails closed on tenant mismatch, missing licence and malformed context', () => {
    expect(authorizeCampaignAction('VIEW_CAMPAIGN', adminCtx(ADMIN, { tenantVerified: false }))).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
    for (const e of ['UNLICENSED', 'UNKNOWN'] as const) expect(authorizeCampaignAction('VIEW_CAMPAIGN', adminCtx(ADMIN, { entitlement: e }))).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
    expect(authorizeCampaignAction('VIEW_CAMPAIGN', adminCtx(ADMIN, { entitlement: 'TRIAL' })).allow).toBe(true);
    for (const bad of [null, undefined, {}, { actor: ADMIN }, adminCtx(ADMIN, { roles: ['SUPERUSER' as any] })]) expect(authorizeCampaignAction('VIEW_CAMPAIGN', bad as any).allow).toBe(false);
  });
  it('unknown actions are denied', () => { expect(authorizeCampaignAction('DELETE_EVERYTHING' as any, adminCtx()).allow).toBe(false); });
  it('a user with no role slot has no view capability', () => { expect(authorizeCampaignAction('LIST_CAMPAIGNS', ctx(REV1))).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' }); });
  it.each(VIEW)('%s is allowed for administrator, reviewer, approver, read-only', a => {
    for (const c of [adminCtx(), reviewerCtx(REV1), approverCtx(), readOnlyCtx()]) expect(authorizeCampaignAction(a, c).allow).toBe(true);
  });
  it('is pure: no input is mutated and the result is stable', () => {
    const c = adminCtx(); const snap = JSON.stringify(c);
    expect(authorizeCampaignAction('CREATE_CAMPAIGN', c)).toEqual(authorizeCampaignAction('CREATE_CAMPAIGN', c));
    expect(JSON.stringify(c)).toBe(snap);
  });
});

const facts = (assignee: ItemViewFacts['assignee']): ItemViewFacts => ({
  itemId: 'rvw_' + 'a'.repeat(32), campaignId: 'cmp_' + 'b'.repeat(32), itemType: 'PROJECT_GROUP_GRANT', projectId: '10001', status: 'ASSIGNED', isOverdue: false, reviewable: true,
  notReviewableReasons: [], indicative: false, evidenceSupport: { groupLabel: 'secret-group-name', permission: 'ADMINISTER_PROJECTS' }, dueAtUtc: '2026-12-15T00:00:00.000Z', assignee, separation: 'NONE',
});
describe('view tiers and projection', () => {
  const mine = { kind: 'ACTOR' as const, ref: REV1.ref as string }, other = { kind: 'ACTOR' as const, ref: REV2.ref as string };
  it('a reviewer sees only items assigned to them', () => {
    expect(viewTierForItem(reviewerCtx(REV1), mine)).toBe('FULL');
    expect(viewTierForItem(reviewerCtx(REV1), other)).toBeNull();
    expect(viewTierForItem(reviewerCtx(REV1), null)).toBeNull();
    expect(projectItemForViewer(reviewerCtx(REV1), facts(other))).toBeNull();
  });
  it('a reviewer sees items assigned to a role slot they hold, and no others', () => {
    const slot = { kind: 'ROLE_SLOT' as const, ref: 'SECURITY_LEAD' };
    expect(viewTierForItem(reviewerCtx(REV1, { heldSlotIds: ['SECURITY_LEAD'] }), slot)).toBe('FULL');
    expect(viewTierForItem(reviewerCtx(REV1, { heldSlotIds: ['OTHER'] }), slot)).toBeNull();
  });
  it('administrator and approver see everything in full', () => {
    for (const c of [adminCtx(), approverCtx()]) { expect(viewTierForItem(c, other)).toBe('FULL'); expect(projectItemForViewer(c, facts(other))).toMatchObject({ tier: 'FULL', evidenceSupport: { groupLabel: 'secret-group-name' } }); }
  });
  it('HOSTILE: read-only gets an explicit allow-list only: no evidence support, labels, assignee or reasons', () => {
    const dto = projectItemForViewer(readOnlyCtx(), facts(other)) as any;
    expect(dto.tier).toBe('LIMITED');
    expect(Object.keys(dto).sort()).toEqual(['campaignId', 'dueAtUtc', 'isOverdue', 'itemId', 'itemType', 'projectId', 'reviewable', 'status', 'tier']);
    expect(JSON.stringify(dto)).not.toContain('secret-group-name');
  });
  it('a viewer with no applicable role sees nothing', () => { expect(projectItemForViewer(ctx(REV1), facts(null))).toBeNull(); });
  it('being a read-only viewer does not widen a reviewer: reviewer+read-only sees own item in full, others limited', () => {
    const both: AuthContext = ctx(REV1, { roles: ['REVIEWER', 'READ_ONLY'] });
    expect((projectItemForViewer(both, facts(mine)) as any).tier).toBe('FULL');
    expect((projectItemForViewer(both, facts(other)) as any).tier).toBe('LIMITED');
  });
});
