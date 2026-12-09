/** Campaign authorisation boundary on the ONE shared sealed AuthContext: pure, deny by default, verified on every call. */
import { describe, it, expect } from 'vitest';
import { authorizeCampaignAction, CAMPAIGN_ACTIONS, ACTION_CAPABILITY, viewTierForItem, projectItemForViewer, type ItemViewFacts } from '../../../../src/domain/enterprise/campaigns/authorization';
import { CAPABILITIES, type AuthContext } from '../../../../src/domain/enterprise/sharedContracts';
import { ctx, adminCtx, lapsedAdminCtx, roleCtx, reviewerCtx, approverCtx, readOnlyCtx, VERIFIER, SEALER, TENANT, INVOCATION, T0_MS, REV1, REV2, ADMIN } from '../../../__mocks__/campaign-fixtures';
import { issueAuthContext } from '../../../../src/domain/enterprise/decisions/authz';

const NOW = T0_MS;
const auth = (a: any, c: unknown, now = NOW, v: any = VERIFIER) => authorizeCampaignAction(a, c, v, now);
const MANAGE = CAMPAIGN_ACTIONS.filter(a => ACTION_CAPABILITY[a] === 'MANAGE_CAMPAIGNS');
const VIEW = CAMPAIGN_ACTIONS.filter(a => ACTION_CAPABILITY[a] === 'VIEW_CAMPAIGNS');

describe('capability mapping', () => {
  it('uses only shared capabilities and maps every action', () => {
    for (const a of CAMPAIGN_ACTIONS) expect(CAPABILITIES).toContain(ACTION_CAPABILITY[a]);
    expect(MANAGE.length + VIEW.length).toBe(CAMPAIGN_ACTIONS.length);
  });
});

describe('MANAGE_CAMPAIGNS needs the sealed capability on a verified administrator context', () => {
  it.each(MANAGE)('%s: allowed for the licensed administrator', a => { expect(auth(a, adminCtx())).toEqual({ allow: true, capability: 'MANAGE_CAMPAIGNS' }); });
  it.each(MANAGE)('%s: an administrator without the paid capability is LICENSE_REQUIRED', a => { expect(auth(a, lapsedAdminCtx())).toEqual({ allow: false, capability: 'MANAGE_CAMPAIGNS', reason: 'LICENSE_REQUIRED' }); });
  it.each(MANAGE)('%s: denied for reviewer, approver and read-only (no administrator marker)', a => {
    for (const c of [reviewerCtx(REV1), approverCtx(), readOnlyCtx()]) expect(auth(a, c)).toEqual({ allow: false, capability: 'MANAGE_CAMPAIGNS', reason: 'NOT_ADMINISTRATOR' });
  });
  it('HOSTILE: a failed, denied or malformed administrator check mints no context at all (shared tri-state)', () => {
    for (const adminCheck of ['NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED']) expect(issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: ADMIN, adminCheck, roles: [], capabilities: ['MANAGE_CAMPAIGNS'], issuedAtMs: NOW } as any, SEALER).ok).toBe(false);
  });
});

describe('deny by default', () => {
  it('HOSTILE: no context, unsealed lookalikes, NONE actor and non-objects are denied everything', () => {
    const real = adminCtx();
    const lookalikes: unknown[] = [null, undefined, {}, 5, 'x', { ...real, seal: 'f'.repeat(64) }, { ...real, capabilities: [...real.capabilities, 'APPROVE'] }, { ...real, actor: { kind: 'NONE', ref: null } }, { ...real, actor: { kind: 'PSEUDONYM', ref: 'ap1_' + '0'.repeat(16) } }];
    for (const a of CAMPAIGN_ACTIONS) for (const c of lookalikes) expect(auth(a, c).allow).toBe(false);
  });
  it('HOSTILE: cross-tenant, other invocation, stale, future and wrong-secret contexts are refused with their own reason', () => {
    const c = adminCtx();
    expect(auth('VIEW_CAMPAIGN', c, NOW + 60_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(auth('VIEW_CAMPAIGN', c, NOW - 1)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(auth('VIEW_CAMPAIGN', c, NOW, { ...VERIFIER, tenantId: 'tenant-other-0002' })).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
    expect(auth('VIEW_CAMPAIGN', c, NOW, { ...VERIFIER, invocationId: 'invocation-other-02' })).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(auth('VIEW_CAMPAIGN', c, NOW, { ...VERIFIER, sealer: { seal: () => 'a'.repeat(64) } })).toMatchObject({ allow: false });
  });
  it('a missing verifier fails closed', () => { expect(auth('VIEW_CAMPAIGN', adminCtx(), NOW, null)).toMatchObject({ allow: false, reason: 'PERMISSION_CHECK_FAILED' }); });
  it('unknown actions are denied as UNKNOWN_CAPABILITY with a null capability', () => { expect(auth('DELETE_EVERYTHING', adminCtx())).toEqual({ allow: false, capability: null, reason: 'UNKNOWN_CAPABILITY' }); });
  it('a context with neither the administrator marker nor the delegated read capability has no view capability', () => { expect(auth('LIST_CAMPAIGNS', ctx(REV1))).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' }); });
  it('free floor: a lapsed administrator still reads existing campaigns (VIEW_EVIDENCE), the paid delegated read needs a role', () => {
    for (const a of VIEW) expect(auth(a, lapsedAdminCtx())).toEqual({ allow: true, capability: 'VIEW_EVIDENCE' });
  });
  it.each(VIEW)('%s is allowed for administrator, reviewer, approver, read-only', a => {
    for (const c of [adminCtx(), reviewerCtx(REV1), approverCtx(), readOnlyCtx()]) expect(auth(a, c).allow).toBe(true);
  });
  it('is pure: no input is mutated and the result is stable', () => {
    const c = adminCtx(); const snap = JSON.stringify(c);
    expect(auth('CREATE_CAMPAIGN', c)).toEqual(auth('CREATE_CAMPAIGN', c));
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
    expect(viewTierForItem(reviewerCtx(REV1), slot, ['SECURITY_LEAD'])).toBe('FULL');
    expect(viewTierForItem(reviewerCtx(REV1), slot, ['OTHER'])).toBeNull();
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
  it('a viewer with no applicable role sees nothing', () => { expect(projectItemForViewer(ctx(REV1), facts(null))).toBeNull();
    expect(viewTierForItem({ ...adminCtx(), actor: { kind: 'NONE', ref: null } } as any, null)).toBeNull(); });
});
