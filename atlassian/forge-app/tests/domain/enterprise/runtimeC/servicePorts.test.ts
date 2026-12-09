import { attributionRig } from '../../../support/attributionRig.mts';
/** Campaign service over the REAL CampaignKv adapter and harness FakeKvs: reviewer/read-only visibility, 3B ports, template listing. */
import { describe, it, expect } from 'vitest';
import { createWorld, WhereConditions } from '../../../support/scale/index.mts';
import { forgeKvsAdapter } from '../../../../src/infra/enterprise/forgeKvs';
import { createCampaignKv } from '../../../../src/infra/enterprise/campaignKv';
import { createCampaignService } from '../../../../src/domain/enterprise/campaigns/service';
import { fixtureClock, VERIFIER, adminCtx, reviewerCtx, readOnlyCtx, approverCtx, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, REV1, REV2, APP1 } from '../../../__mocks__/campaign-fixtures';

function setup() {
  const world = createWorld({ tenant: 'small', autoDrive: true, startMs: Date.parse('2026-12-01T10:00:00.000Z') });
  fixtureClock.nowMs = () => world.clock.now();
  const kv = createCampaignKv(forgeKvsAdapter(world.kvs.kvs, WhereConditions.beginsWith));
  const svc = createCampaignService({ kv, clock: { nowMs: () => world.clock.now() }, verifier: VERIFIER, identityPersistence: true, attribution: attributionRig().writer });
  return { world, svc };
}
async function seeded() {
  const s = setup();
  await s.svc.createTemplate(adminCtx(), TEMPLATE);
  const d = mkDescriptor();
  const c: any = await s.svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: d, period: PERIOD, approvers: [APP1.ref as string], requestId: 'create-request-1' });
  const id = c.data.campaignId as string;
  for (let i = 0; i < 4; i++) { const m: any = await s.svc.materializeItems(adminCtx(), id, d, 25); if (m.data.complete) break; }
  await s.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-req-1', expectedVersion: 1 });
  const all: any = await s.svc.listItems(adminCtx(), id, { cursor: null, limit: 100 });
  return { ...s, id, items: all.data.items as any[] };
}

describe('visibility over the real adapter', () => {
  it('a reviewer sees only items assigned to them (directly or through a held slot); read-only sees the limited projection of all; approver sees all in full', async () => {
    const w = await seeded();
    const [a, b, c] = w.items;
    await w.svc.assignItem(adminCtx(), w.id, a.itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    await w.svc.assignItem(adminCtx(), w.id, b.itemId, { requestId: 'assign-req-2', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 });
    await w.svc.assignItem(adminCtx(), w.id, c.itemId, { requestId: 'assign-req-3', assignee: { kind: 'ROLE_SLOT', ref: 'SECURITY_LEAD' }, expectedSeq: 1 });
    const list = async (who: any, held: string[] = []) => ((await w.svc.listItems(who, w.id, { cursor: null, limit: 100 }, held)) as any).data.items as any[];
    expect((await list(reviewerCtx(REV1))).map(i => i.itemId)).toEqual([a.itemId]);
    expect((await list(reviewerCtx(REV1), ['SECURITY_LEAD'])).map(i => i.itemId).sort()).toEqual([a.itemId, c.itemId].sort());
    expect(await list(reviewerCtx(REV2, ))).toHaveLength(1);
    const ro = await list(readOnlyCtx()); expect(ro).toHaveLength(w.items.length); expect(ro.every(i => i.tier === 'LIMITED' && !('assignee' in i) && !('evidenceSupport' in i))).toBe(true);
    expect((await list(approverCtx())).every(i => i.tier === 'FULL')).toBe(true);
    const p: any = await w.svc.getProgress(reviewerCtx(REV1), w.id); expect(p.data.detail).toBeNull();
  });
  it('a stale or foreign context is refused by the service itself (no reads happen)', async () => {
    const w = await seeded(); const c = adminCtx(); const before = w.world.meter.kvs.reads;
    await w.world.advance(61_000);
    expect(await w.svc.getCampaign(c, w.id)).toMatchObject({ ok: false, code: 'DENIED:STALE_AUTHORITY' });
    expect(await w.svc.listCampaigns({ ...adminCtx(), tenantId: 'tenant-other-0002' } as any, { cursor: null, limit: 5 })).toMatchObject({ ok: false, code: 'DENIED:ROLE_NOT_ASSIGNED' });
    expect(w.world.meter.kvs.reads).toBe(before);
  });
});

describe('Lane 3B ports and template listing', () => {
  it('reviewItemView and campaignSignoffView map items and the campaign for the decisions service', async () => {
    const w = await seeded();
    const it = w.items.find(i => i.itemType === 'PROJECT_PUBLIC_BROWSE');
    const v: any = await w.svc.reviewItemView(it.itemId);
    expect(v).toMatchObject({ reviewItemId: it.itemId, campaignId: w.id, state: 'REVIEWABLE', findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', policyVersion: { policyId: 'campaign-quarterly-access-review', version: 1 } });
    expect(v.observedIn.contentHash).toBe('a'.repeat(64));
    expect((await w.svc.reviewItemView(w.items.find(i => i.itemType === 'PROJECT_GROUP_GRANT').itemId))!.findingId).toBe('GRANT_REVIEW_PROJECT_GROUP_GRANT');
    expect((await w.svc.reviewItemView(w.items.find(i => i.itemType === 'SITE_ADMIN_GROUPS')?.itemId ?? it.itemId))!.projectId).toMatch(/^(SITE|\d+)$/);
    expect(await w.svc.reviewItemView('rvw_' + '0'.repeat(32))).toBeNull(); expect(await w.svc.reviewItemView('bogus')).toBeNull();
    await w.svc.assignItem(adminCtx(), w.id, it.itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    expect(await w.svc.campaignSignoffView(w.id)).toMatchObject({ campaignId: w.id, recordId: w.id, state: 'NOT_OPEN', reviewerActors: [{ kind: 'PSEUDONYM', ref: REV1.ref }] });
    await w.svc.transitionCampaign(adminCtx(), w.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'closing-req-1', expectedVersion: 2 });
    expect(((await w.svc.campaignSignoffView(w.id)) as any).state).toBe('OPEN_FOR_SIGNOFF');
    expect(await w.svc.campaignSignoffView('cmp_' + '0'.repeat(32))).toBeNull();
  });
  it('lists template versions with pages', async () => {
    const w = await seeded();
    await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, version: 2 });
    const p1: any = await w.svc.listTemplates(readOnlyCtx(), { cursor: null, limit: 1 }); expect(p1.data.items).toHaveLength(1); expect(p1.data.truncated).toBe(true);
    const p2: any = await w.svc.listTemplates(readOnlyCtx(), { cursor: p1.data.nextCursor, limit: 1 }); expect(p2.data.items).toHaveLength(1);
    expect(new Set([p1.data.items[0].version, p2.data.items[0].version])).toEqual(new Set([1, 2]));
    expect((await w.svc.listTemplates(adminCtx(), { cursor: null, limit: 0 })).detail).toContain('PAGE_LIMIT_INVALID');
  });
});
