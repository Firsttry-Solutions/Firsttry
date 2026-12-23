/** Lane 3A orchestration service: create / materialise / assign / transition / revise / read, over the shared in-memory KV double, with hostile paths. */
import { describe, it, expect } from 'vitest';
import { createCampaignService } from '../../../../src/domain/enterprise/campaigns/service';
import { VERIFIER, lapsedAdminCtx } from '../../../__mocks__/campaign-fixtures';
import { newWorld, seedCampaign, adminCtx, reviewerCtx, readOnlyCtx, approverCtx, ctx, mkDescriptor, mkProject, ALL_SCOPE, TEMPLATE, PERIOD, ADMIN, ADMIN2, REV1, REV2, APP1, RO, DAY, T0, legacyRef, refWithHash, NO_ACTOR, type World } from '../../../__mocks__/campaign-fixtures';
import { containsDirectIdentifier } from '../../../../src/domain/enterprise/actorRef';
import { familyForKey } from '../../../../src/domain/enterprise/storageKeys';
import { CAMPAIGN_HEAD_PREFIX } from '../../../../src/domain/enterprise/campaigns/service';
import { lineageHeadKey, recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { mkRef } from '../../../__mocks__/enterprise-fixtures';

const items = async (w: World, id: string, who = adminCtx(), held: string[] = []) => {
  const out: any[] = []; let cursor: string | null = null;
  for (let i = 0; i < 100; i++) { const p: any = await w.svc.listItems(who, id, { cursor, limit: 100 }, held); if (!p.ok) throw new Error(p.code); out.push(...p.data.items); if (!p.data.nextCursor) break; cursor = p.data.nextCursor; }
  return out;
};
const itemOf = async (w: World, id: string, type: string) => (await items(w, id)).find(i => i.itemType === type)!.itemId as string;
const assignReq = (who: string, n: number, over: Record<string, unknown> = {}) => ({ requestId: `assign-req-${n}`, assignee: { kind: 'ACTOR' as const, ref: who }, expectedSeq: 1, ...over });
const activate = async (w: World, id: string, n = 1) => w.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: `activate-req-${n}`, expectedVersion: 1 });
const parseAt = (w: World, key: string) => JSON.parse(w.kv.kv.get(key) as string);

describe('templates', () => {
  it('creates a template once; replay is idempotent', async () => {
    const w = newWorld();
    const a = await w.svc.createTemplate(adminCtx(), TEMPLATE); expect(a.ok).toBe(true); expect(a.audit).toHaveLength(1); expect(a.audit[0].kind).toBe('CAMPAIGN_TEMPLATE_CREATED');
    const b = await w.svc.createTemplate(adminCtx(), TEMPLATE); expect(b.ok).toBe(true); expect(b.replay).toBe(true);
    expect(w.kv.kv.listByPrefix('ft:gov:v1:tpl:')).toHaveLength(1); expect(w.kv.kv.listByPrefix('ft:gov:v1:cmp:')).toHaveLength(0);
  });
  it('HOSTILE: template mutation after use is refused; a new version is the only way', async () => {
    const w = newWorld(); await seedCampaign(w);
    const mutated = await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, dueOffsetDays: 90 });
    expect(mutated.ok).toBe(false); expect(mutated.code).toBe('TEMPLATE_VERSION_IMMUTABLE'); expect(mutated.audit[0].outcome).toBe('FAILED');
    expect((await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, version: 2, dueOffsetDays: 90 })).ok).toBe(true);
  });
  it('refuses invalid templates and non-administrators', async () => {
    const w = newWorld();
    expect((await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, templateId: 'X' })).code).toBe('INPUT_INVALID');
    const d = await w.svc.createTemplate(reviewerCtx(REV1), TEMPLATE);
    expect(d.code).toBe('DENIED:NOT_ADMINISTRATOR'); expect(d.audit[0]).toMatchObject({ outcome: 'DENIED', capability: 'MANAGE_CAMPAIGNS' });
    expect(w.kv.log).toEqual([]);
  });
});

describe('campaign creation', () => {
  it('creates a DRAFT campaign bound to the evidence with item counts', async () => {
    const w = newWorld(); const { id, summary } = await seedCampaign(w, { materialize: false });
    expect(summary).toMatchObject({ version: 1, status: 'DRAFT', itemCount: 9, reviewableCount: 9, notReviewableCount: 0 });
    const c: any = await w.svc.getCampaign(adminCtx(), id);
    expect(c.data).toMatchObject({ status: 'DRAFT', revision: 1, evidence: { contentHash: 'a'.repeat(64), legacy: false }, counts: { materialized: 0 }, period: { dueAtUtc: '2026-12-15T00:00:00.000Z' } });
  });
  it('HOSTILE: duplicate creation (same or different request id) is a replay and writes nothing', async () => {
    const w = newWorld(); const first = await seedCampaign(w, { materialize: false });
    const writes = w.kv.log.length;
    const again = await w.svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: first.descriptor, period: PERIOD, approvers: [APP1.ref as string], requestId: 'a-different-request' });
    expect(again.ok).toBe(true); expect(again.replay).toBe(true); expect((again.data as any).campaignId).toBe(first.id);
    expect(w.kv.log.length).toBe(writes);
    expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toHaveLength(1);
  });
  it('HOSTILE: same campaign key and revision with different content is an idempotency conflict, never a silent second campaign', async () => {
    const w = newWorld(); const first = await seedCampaign(w, { materialize: false });
    const r = await w.svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: { ...ALL_SCOPE, grantKinds: ['PUBLIC'] }, descriptor: first.descriptor, period: PERIOD, requestId: 'conflict-request-1' });
    expect(r.ok).toBe(false); expect(r.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });
  it('HOSTILE: a scope that resolves to zero items is refused with an explicit code', async () => {
    const w = newWorld(); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const r = await w.svc.createCampaign(adminCtx(), { campaignKey: 'empty', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: { projectIds: ['99999'], grantKinds: ['PUBLIC'], findingTypes: [] }, descriptor: mkDescriptor(), period: PERIOD, requestId: 'empty-request-1' });
    expect(r.ok).toBe(false); expect(r.code).toBe('SCOPE_RESOLVES_TO_ZERO_ITEMS'); expect(r.detail).toContain('unknownProjectIds:1');
    expect(w.kv.kv.listByPrefix('ft:gov:v1:').filter(k => !k.includes(':cmp:ctpl'))).toHaveLength(1);   // only the template exists
  });
  it('HOSTILE: legacy evidence creates a DRAFT whose items are all NOT_REVIEWABLE and cannot be activated', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { descriptor: mkDescriptor({ evidenceRef: legacyRef() }) });
    expect(s.summary).toMatchObject({ reviewableCount: 0, notReviewableCount: 9 });
    const list = await items(w, s.id);
    for (const i of list) { expect(i.status).toBe('NOT_REVIEWABLE'); expect(i.notReviewableReasons).toContain('LEGACY_EVIDENCE'); }
    const act = await activate(w, s.id);
    expect(act.ok).toBe(false); expect(act.code).toBe('INSUFFICIENT_REVIEWABLE_ITEMS');
    const asg = await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1));
    expect(asg.code).toBe('ITEM_NOT_REVIEWABLE');
  });
  it('refuses unknown template, bad period, bad approvers, bad request id and a mismatching expected evidence hash', async () => {
    const w = newWorld(); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const base = { campaignKey: 'k1', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), period: PERIOD, requestId: 'valid-request-1' };
    expect((await w.svc.createCampaign(adminCtx(), { ...base, template: { templateId: 'nope-nope', version: 1 } })).code).toBe('TEMPLATE_NOT_FOUND');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, period: { startUtc: PERIOD.endUtc, endUtc: PERIOD.startUtc } })).detail).toContain('PERIOD_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, period: { startUtc: '2026-01-01T00:00:00Z', endUtc: '2028-01-01T00:00:00Z' } })).detail).toContain('PERIOD_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, approvers: ['raw-account-id'] })).detail).toContain('APPROVERS_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, requestId: 'x' })).detail).toContain('REQUEST_ID_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, campaignKey: 'jane.doe@example.com' })).detail).toContain('CAMPAIGN_KEY_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, expectedEvidenceHash: 'b'.repeat(64) })).code).toBe('EVIDENCE_HASH_MISMATCH');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, descriptor: { nope: 1 } })).code).toBe('INPUT_INVALID');
    expect((await w.svc.createCampaign(adminCtx(), { ...base, scope: { projectIds: null, grantKinds: [], findingTypes: [] } })).code).toBe('INPUT_INVALID');
    expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toEqual([]);
  });
  it('preview resolves without writing and needs MANAGE_CAMPAIGNS', async () => {
    const w = newWorld(); const before = w.kv.log.length;
    const p: any = await w.svc.previewScope(adminCtx(), mkDescriptor(), ALL_SCOPE);
    expect(p.ok).toBe(true); expect(p.data.items).toHaveLength(9); expect(w.kv.log.length).toBe(before);
    expect((await w.svc.previewScope(readOnlyCtx(), mkDescriptor(), ALL_SCOPE)).code).toBe('DENIED:NOT_ADMINISTRATOR');
  });
  it('series instance: window and key come from the template rule; a future instance is refused', async () => {
    const w = newWorld();
    const tpl = { ...TEMPLATE, templateId: 'monthly-review', recurrence: { frequency: 'MONTHLY', intervalDays: null, anchorUtc: '2026-11-01T00:00:00.000Z' } };
    await w.svc.createTemplate(adminCtx(), tpl);
    const mk = (index: number, rid: string) => w.svc.createCampaign(adminCtx(), { template: { templateId: 'monthly-review', version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), series: { seriesId: 'acc', index }, requestId: rid });
    const a: any = await mk(1, 'series-req-001');
    expect(a.ok).toBe(true);
    const c: any = await w.svc.getCampaign(adminCtx(), a.data.campaignId);
    expect(c.data).toMatchObject({ campaignKey: 'acc-i000001', period: { startUtc: '2026-12-01T00:00:00.000Z', endUtc: '2027-01-01T00:00:00.000Z', dueAtUtc: '2026-12-15T00:00:00.000Z' }, series: { seriesId: 'acc', index: 1 } });
    expect((await mk(2, 'series-req-002')).code).toBe('SERIES_INSTANCE_NOT_YET_DUE');
    expect(((await mk(1, 'series-req-003')) as any).replay).toBe(true);
    const noRule = await w.svc.createCampaign(adminCtx(), { template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), series: { seriesId: 'acc', index: 0 }, requestId: 'series-req-004' });
    expect(noRule.code).toMatch(/TEMPLATE_NOT_FOUND|TEMPLATE_HAS_NO_RECURRENCE/);
  });
});

describe('materialisation', () => {
  it('writes items in resumable batches, advancing the head only after the items are durable', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { materialize: false });
    const a: any = await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 4); expect(a.data).toEqual({ materialized: 4, total: 9, complete: false });
    const b: any = await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 25); expect(b.data).toEqual({ materialized: 9, total: 9, complete: true });
    const c: any = await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 25); expect(c.replay).toBe(true);
    expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:')).toHaveLength(9);
  });
  it('HOSTILE: a crash before the head advances is repaired by re-running; no duplicate or conflicting item', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { materialize: false });
    w.kv.beforeCas = () => { throw new Error('CRASH'); };
    await expect(w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 5)).rejects.toThrow('CRASH');
    w.kv.beforeCas = null;
    expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:')).toHaveLength(5);
    const r: any = await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 25); expect(r.ok).toBe(true); expect(r.data.materialized).toBe(9);
    expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:')).toHaveLength(9);
  });
  it('HOSTILE: materialising against different evidence or a changed resolution is refused', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { materialize: false });
    expect((await w.svc.materializeItems(adminCtx(), s.id, mkDescriptor({ evidenceRef: refWithHash('c') }))).code).toBe('BOUND_EVIDENCE_MISMATCH');
    expect((await w.svc.materializeItems(adminCtx(), s.id, mkDescriptor({ projects: [mkProject('10001', { browse: { anyone: true } })] }))).code).toBe('RESOLUTION_DIFFERS_FROM_CAMPAIGN');
    expect((await w.svc.materializeItems(adminCtx(), s.id, mkDescriptor({ evidenceRef: { ...mkRef(), coverage: { ...mkRef().coverage, projectsBasis: 'OTHER_BASIS' } } as any }))).code).toBe('BOUND_EVIDENCE_MISMATCH');
    expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:')).toHaveLength(0);
  });
  it('validates the batch size and the campaign state', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { materialize: false });
    expect((await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 0)).detail).toContain('BATCH_SIZE_INVALID');
    expect((await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 26)).detail).toContain('BATCH_SIZE_INVALID');
    expect((await w.svc.materializeItems(adminCtx(), 'cmp_' + '0'.repeat(32), s.descriptor)).code).toBe('CAMPAIGN_NOT_FOUND');
    await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'cancel-req-001', expectedVersion: 1 });
    expect((await w.svc.materializeItems(adminCtx(), s.id, s.descriptor)).code).toBe('CAMPAIGN_NOT_IN_DRAFT');
  });
  it('the largest campaign (1000 items) materialises in batches of 25 within the write bound', async () => {
    const w = newWorld(); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const d = mkDescriptor({ projects: Array.from({ length: 1000 }, (_, i) => mkProject(String(i + 1), { browse: { anyone: true } })), findings: [], siteAdministrators: null });
    const c: any = await w.svc.createCampaign(adminCtx(), { campaignKey: 'big', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: [] }, descriptor: d, period: PERIOD, requestId: 'big-request-1' });
    expect(c.data.itemCount).toBe(1000);
    let calls = 0; for (;;) { calls++; const m: any = await w.svc.materializeItems(adminCtx(), c.data.campaignId, d, 25); if (m.data.complete) break; }
    expect(calls).toBe(40);
    expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:')).toHaveLength(1000);
  });
});

describe('state transitions through the service', () => {
  it('activates, closes and cancels with audit events and consecutive versions', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const a: any = await activate(w, s.id); expect(a.data).toEqual({ status: 'ACTIVE', version: 2 }); expect(a.audit).toHaveLength(1); expect(a.audit[0]).toMatchObject({ kind: 'CAMPAIGN_ACTIVE', outcome: 'ALLOWED', reasonCode: 'ACTIVATED', evidenceContentHash: 'a'.repeat(64) });
    const c: any = await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-001', expectedVersion: 2 }); expect(c.data).toEqual({ status: 'CLOSING', version: 3 });
    const v: any = await w.svc.verifyCampaign(adminCtx(), s.id); expect(v.data).toEqual({ ok: true, problems: [] });
  });
  it('HOSTILE: activation before materialisation completes is refused', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { materialize: false });
    await w.svc.materializeItems(adminCtx(), s.id, s.descriptor, 3);
    const r = await activate(w, s.id); expect(r.code).toBe('ITEMS_NOT_FULLY_MATERIALISED'); expect(r.detail).toEqual(['materialised:3/9']);
  });
  it('idempotent: replaying a transition changes nothing and returns the same event id', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const a: any = await activate(w, s.id, 1); const writes = w.kv.log.length;
    const b: any = await activate(w, s.id, 1);
    expect(b.ok).toBe(true); expect(b.replay).toBe(true); expect(w.kv.log.length).toBe(writes); expect(b.audit[0].eventId).toBe(a.audit[0].eventId);
  });
  it('HOSTILE: concurrent transitions at the same version: exactly one wins, the other gets VERSION_CONFLICT', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    const [x, y]: any[] = await Promise.all([
      w.svc.transitionCampaign(adminCtx(ADMIN), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'race-req-0001', expectedVersion: 2 }),
      w.svc.transitionCampaign(adminCtx(ADMIN2), s.id, { toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'race-req-0002', expectedVersion: 2 }),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    const loser = x.ok ? y : x; expect(loser.code).toBe('VERSION_CONFLICT');
    const c: any = await w.svc.getCampaign(adminCtx(), s.id); expect(c.data.version).toBe(3);
    expect((await w.svc.verifyCampaign(adminCtx(), s.id) as any).data.ok).toBe(true);
  });
  it('HOSTILE: a crash between the create-only write and the head CAS is rolled forward by the retry', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    w.kv.beforeCas = (k) => { if (k.startsWith(CAMPAIGN_HEAD_PREFIX)) throw new Error('CRASH'); };
    await expect(activate(w, s.id, 1)).rejects.toThrow('CRASH');
    w.kv.beforeCas = null;
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data.status).toBe('DRAFT');   // head not moved: the orphan revision is invisible
    const r: any = await activate(w, s.id, 1);
    expect(r.ok).toBe(true); expect(r.replay).toBe(true); expect(r.audit).toHaveLength(1);
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data).toMatchObject({ status: 'ACTIVE', version: 2 });
  });
  it('HOSTILE: a different writer arriving after an orphan revision adopts it and reports CONFLICT (no blocked slot, no fork)', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    w.kv.beforeCas = (k) => { if (k.startsWith(CAMPAIGN_HEAD_PREFIX)) throw new Error('CRASH'); };
    await expect(activate(w, s.id, 1)).rejects.toThrow('CRASH');
    w.kv.beforeCas = null;
    const other: any = await w.svc.transitionCampaign(adminCtx(ADMIN2), s.id, { toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'other-req-001', expectedVersion: 1 });
    expect(other.ok).toBe(false); expect(other.code).toBe('VERSION_CONFLICT');
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data.status).toBe('ACTIVE');
    expect(((await w.svc.verifyCampaign(adminCtx(), s.id)) as any).data.ok).toBe(true);
  });
  it('HOSTILE: clock regression after a transition is refused', async () => {
    const w = newWorld(); const s = await seedCampaign(w); w.clock.advance(2 * DAY); await activate(w, s.id);
    w.clock.advance(-DAY);
    const r = await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-009', expectedVersion: 2 });
    expect(r.code).toBe('CLOCK_REGRESSION'); expect(r.audit[0].outcome).toBe('FAILED');
  });
  it('completion: refused while items are open, allowed once every reviewable item is decided and approved', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-001', expectedVersion: 2 });
    const done = (id: string, k: number) => ({ itemRecordId: id, outcome: 'ACCEPT_RISK' as const, decisionRecordId: 'dec_' + String(k).padStart(32, '0'), decidedAtUtc: '2026-12-05T00:00:00.000Z', approved: true });
    const ids = (await items(w, s.id)).map(i => i.itemId as string);
    const fin = (n: number) => w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'COMPLETED', reasonCode: 'COMPLETION_CRITERIA_MET', requestId: `complete-req-${n}`, expectedVersion: 3 });
    const early: any = await fin(1); expect(early.code).toBe('COMPLETION_CRITERIA_NOT_MET'); expect(early.detail).toEqual(['ITEMS_NOT_COMPLETE:9']);
    w.decisions.list = ids.slice(0, 8).map(done); expect(((await fin(2)) as any).detail).toEqual(['ITEMS_NOT_COMPLETE:1']);
    w.decisions.list = ids.map(done);
    // items still unassigned are decided here by the stub; completion depends on decisions, not on assignment
    const ok: any = await fin(3); expect(ok.ok).toBe(true); expect(ok.data).toEqual({ status: 'COMPLETED', version: 4 });
    expect(((await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'ACTIVE', reasonCode: 'REOPENED_TO_FINISH_ITEMS', requestId: 'reopen-req-001', expectedVersion: 4 })) as any).code).toBe('CAMPAIGN_IS_TERMINAL');
  });
  it('a campaign with NOT_REVIEWABLE items cannot complete under ALL_ITEMS_REVIEWABLE', async () => {
    const w = newWorld();
    const d = mkDescriptor({ projects: [mkProject('10001', { browse: { anyone: true } }), mkProject('10009', { grantsRead: false })], findings: [{ findingId: 'PUBLIC_PROJECT_ACCESS', type: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', projectIds: ['10009'] }], siteAdministrators: null });
    const s = await seedCampaign(w, { descriptor: d, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] } });
    expect(s.summary).toMatchObject({ reviewableCount: 1, notReviewableCount: 1 });
    await activate(w, s.id);
    await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-001', expectedVersion: 2 });
    const list = await items(w, s.id); const good = list.find(i => i.reviewable)!;
    w.decisions.list = [{ itemRecordId: good.itemId, outcome: 'FALSE_POSITIVE', decisionRecordId: 'dec_' + '4'.repeat(32), decidedAtUtc: '2026-12-05T00:00:00.000Z', approved: true }];
    const r: any = await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'COMPLETED', reasonCode: 'COMPLETION_CRITERIA_MET', requestId: 'complete-req-1', expectedVersion: 3 });
    expect(r.code).toBe('COMPLETION_CRITERIA_NOT_MET'); expect(r.detail).toEqual(['NOT_REVIEWABLE_ITEMS_PRESENT']);
  });
});

describe('assignment', () => {
  it('assigns an item to an actor pseudonym; revisions chain and the audit event carries no identifier', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    const r: any = await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1));
    expect(r.ok).toBe(true); expect(r.data).toEqual({ itemId: it, seq: 2 }); expect(r.audit[0]).toMatchObject({ kind: 'ITEM_ASSIGNED', reasonCode: 'INITIAL_ASSIGNMENT' });
    const view: any = (await items(w, s.id)).find(i => i.itemId === it);
    expect(view).toMatchObject({ status: 'ASSIGNED', assignee: { kind: 'ACTOR', ref: REV1.ref }, dueAtUtc: '2026-12-15T00:00:00.000Z' });
  });
  it('assigns to a role slot', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    expect(((await w.svc.assignItem(adminCtx(), s.id, it, { requestId: 'slot-assign-1', assignee: { kind: 'ROLE_SLOT', ref: 'SECURITY_LEAD' }, expectedSeq: 1 })) as any).ok).toBe(true);
    const mine = await items(w, s.id, reviewerCtx(REV1), ['SECURITY_LEAD']); expect(mine.map(i => i.itemId)).toEqual([it]);
    expect(await items(w, s.id, reviewerCtx(REV1))).toEqual([]);
  });
  it('HOSTILE: replaying the same assignment request is idempotent (no new revision)', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1)); const writes = w.kv.log.length;
    const again: any = await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1));
    expect(again.ok).toBe(true); expect(again.replay).toBe(true); expect(w.kv.log.length).toBe(writes);
    const reuse = await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV2.ref as string, 1, { expectedSeq: 2 }));
    expect(reuse.code).toBe('REQUEST_ID_REUSED_FOR_DIFFERENT_ASSIGNMENT');
  });
  it('HOSTILE: concurrent assignment of the same item: exactly one wins, the loser gets ITEM_SEQUENCE_CONFLICT', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    const [x, y]: any[] = await Promise.all([
      w.svc.assignItem(adminCtx(ADMIN), s.id, it, assignReq(REV1.ref as string, 1)),
      w.svc.assignItem(adminCtx(ADMIN2), s.id, it, assignReq(REV2.ref as string, 2)),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect((x.ok ? y : x).code).toBe('ITEM_SEQUENCE_CONFLICT');
    const view = (await items(w, s.id)).find(i => i.itemId === it);
    expect(view.assignee.ref).toBe(x.ok ? REV1.ref : REV2.ref);
  });
  it('HOSTILE: a stale expectedSeq is a conflict, not an overwrite', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1));
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV2.ref as string, 2, { expectedSeq: 1 }))).code).toBe('ITEM_SEQUENCE_CONFLICT');
  });
  it('HOSTILE: a crash between the revision write and the head move is repaired by the retry', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    w.kv.beforeCas = (k) => { if (k.includes(':head:review_item:')) throw new Error('CRASH'); };
    await expect(w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1))).rejects.toThrow('CRASH');
    w.kv.beforeCas = null;
    const r: any = await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1));
    expect(r.ok).toBe(true); expect(r.replay).toBe(true);
    expect((await items(w, s.id)).find(i => i.itemId === it).status).toBe('ASSIGNED');
  });
  it('HOSTILE: self-assignment by the administrator is refused by default', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    const r = await w.svc.assignItem(adminCtx(ADMIN), s.id, it, assignReq(ADMIN.ref as string, 1));
    expect(r.code).toBe('SELF_ASSIGNMENT_PROHIBITED'); expect(r.audit[0]).toMatchObject({ outcome: 'FAILED', reasonCode: 'SELF_ASSIGNMENT_PROHIBITED' });
  });
  it('self-assignment under the explicit single-administrator opt-in (shared SodConfig) carries a permanent SINGLE_ADMIN flag (never silently separated)', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    const single = createCampaignService({ kv: w.kv, clock: w.clock, verifier: VERIFIER, identityPersistence: true, attribution: w.rig.writer, sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } });
    expect(((await single.assignItem(adminCtx(ADMIN), s.id, it, assignReq(ADMIN.ref as string, 1))) as any).ok).toBe(true);
    expect((await items(w, s.id)).find(i => i.itemId === it).separation).toBe('SINGLE_ADMIN_SELF_ASSIGNED');
    expect(((await w.svc.assignItem(adminCtx(ADMIN), s.id, it, assignReq(REV1.ref as string, 2, { expectedSeq: 2 }))) as any).ok).toBe(true);
  });
  it('HOSTILE: an approver of the campaign cannot be assigned as reviewer (separation of duties)', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(APP1.ref as string, 1))).code).toBe('ASSIGNEE_IS_CAMPAIGN_APPROVER');
  });
  it('HOSTILE: reassign after the due date needs the explicit reason and does not move the due date; the item stays overdue', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1));
    w.clock.advance(20 * DAY);   // past 2026-12-15
    expect((await items(w, s.id)).find(i => i.itemId === it)).toMatchObject({ isOverdue: true, status: 'ASSIGNED' });
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV2.ref as string, 2, { expectedSeq: 2 }))).code).toBe('AFTER_DUE_REASON_REQUIRED');
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV2.ref as string, 3, { expectedSeq: 2, reasonCode: 'REASSIGNED' }))).code).toBe('AFTER_DUE_REASON_REQUIRED');
    const ok: any = await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV2.ref as string, 4, { expectedSeq: 2, reasonCode: 'REASSIGN_AFTER_DUE' }));
    expect(ok.ok).toBe(true); expect(ok.audit[0]).toMatchObject({ kind: 'ITEM_REASSIGNED', reasonCode: 'REASSIGN_AFTER_DUE' });
    const view = (await items(w, s.id)).find(i => i.itemId === it);
    expect(view).toMatchObject({ dueAtUtc: '2026-12-15T00:00:00.000Z', isOverdue: true, assignee: { ref: REV2.ref } });
  });
  it('an explicit, reasoned due extension within the period is the only way to move a due date', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1)); w.clock.advance(20 * DAY);
    const due = '2027-01-31T00:00:00.000Z';
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 2, { expectedSeq: 2, dueAtUtc: due }))).code).toBe('DUE_CHANGE_REASON_REQUIRED');
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 3, { expectedSeq: 2, dueAtUtc: '2028-01-31T00:00:00.000Z', dueChangeReason: 'DUE_DATE_EXTENDED' }))).code).toBe('DUE_DATE_AFTER_PERIOD_END');
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 4, { expectedSeq: 2, dueAtUtc: '2026-12-01T00:00:00.000Z', dueChangeReason: 'DUE_DATE_EXTENDED' }))).code).toBe('DUE_DATE_NOT_IN_FUTURE');
    expect(((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 5, { expectedSeq: 2, dueAtUtc: due, dueChangeReason: 'DUE_DATE_EXTENDED' }))) as any).ok).toBe(true);
    expect((await items(w, s.id)).find(i => i.itemId === it)).toMatchObject({ dueAtUtc: due, isOverdue: false });
  });
  it('assigning an unassigned item after the campaign due date needs ASSIGNED_AFTER_DUE', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE'); w.clock.advance(20 * DAY);
    expect((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 1))).code).toBe('AFTER_DUE_REASON_REQUIRED');
    expect(((await w.svc.assignItem(adminCtx(), s.id, it, assignReq(REV1.ref as string, 2, { reasonCode: 'ASSIGNED_AFTER_DUE' }))) as any).ok).toBe(true);
  });
  it('refuses assignment of a decided item, in a closing/terminal campaign, an unchanged assignment, a regressed clock and invalid input', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const list = await items(w, s.id); const a = list[0].itemId, b = list[1].itemId;
    w.decisions.list = [{ itemRecordId: a, outcome: 'ACCEPT_RISK', decisionRecordId: 'dec_' + '5'.repeat(32), decidedAtUtc: '2026-12-05T00:00:00.000Z', approved: false }];
    expect((await w.svc.assignItem(adminCtx(), s.id, a, assignReq(REV1.ref as string, 1))).code).toBe('ITEM_ALREADY_DECIDED');
    await w.svc.assignItem(adminCtx(), s.id, b, assignReq(REV1.ref as string, 2));
    expect((await w.svc.assignItem(adminCtx(), s.id, b, assignReq(REV1.ref as string, 3, { expectedSeq: 2 }))).code).toBe('ASSIGNMENT_UNCHANGED');
    expect((await w.svc.assignItem(adminCtx(), s.id, b, { requestId: 'x', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 2 })).code).toBe('REQUEST_ID_INVALID');
    expect((await w.svc.assignItem(adminCtx(), s.id, b, { requestId: 'raw-assignee-1', assignee: { kind: 'ACTOR', ref: 'raw-account-id' }, expectedSeq: 2 })).code).toBe('ASSIGNEE_INVALID');
    expect((await w.svc.assignItem(adminCtx(), s.id, 'rvw_' + '0'.repeat(32), assignReq(REV2.ref as string, 4))).code).toBe('ITEM_NOT_FOUND');
    w.clock.advance(-5 * DAY);
    expect((await w.svc.assignItem(adminCtx(), s.id, b, assignReq(REV2.ref as string, 5, { expectedSeq: 2 }))).code).toBe('CLOCK_REGRESSION');
    w.clock.advance(5 * DAY);
    await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-001', expectedVersion: 2 });
    expect((await w.svc.assignItem(adminCtx(), s.id, b, assignReq(REV2.ref as string, 6, { expectedSeq: 2 }))).code).toBe('CAMPAIGN_NOT_ASSIGNABLE');
  });
  it('an item of another campaign cannot be assigned through this campaign id', async () => {
    const w = newWorld(); const s1 = await seedCampaign(w); const s2 = await seedCampaign(w, { campaignKey: 'other-campaign', requestId: 'create-request-2' });
    const foreign = await itemOf(w, s2.id, 'PROJECT_PUBLIC_BROWSE');
    expect((await w.svc.assignItem(adminCtx(), s1.id, foreign, assignReq(REV1.ref as string, 1))).code).toBe('ITEM_NOT_IN_CAMPAIGN');
  });
});

describe('authorisation through the service (server-side, deny by default)', () => {
  it('HOSTILE: a reviewer, approver, read-only user and a scheduled (no-user) context cannot mutate anything', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const it = await itemOf(w, s.id, 'PROJECT_PUBLIC_BROWSE');
    const before = w.kv.log.length;
    for (const who of [reviewerCtx(REV1), approverCtx(), readOnlyCtx(), null, undefined, { ...adminCtx(), actor: NO_ACTOR }, ctx(ADMIN), lapsedAdminCtx(), { ...adminCtx(), tenantId: 'tenant-other-0002' }]) {
      for (const r of [await w.svc.createTemplate(who, { ...TEMPLATE, templateId: 'zzz-tpl' }), await w.svc.transitionCampaign(who, s.id, { toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'deny-req-0001', expectedVersion: 2 }), await w.svc.assignItem(who, s.id, it, assignReq(REV1.ref as string, 9)), await w.svc.materializeItems(who, s.id, s.descriptor), await w.svc.reviseCampaignForNewEvidence(who, s.id, { descriptor: mkDescriptor({ evidenceRef: refWithHash('d', { collectedAtUtc: '2026-12-02T00:00:00.000Z' }) }), requestId: 'deny-rev-0001' })]) {
        expect(r.ok).toBe(false); expect(r.code).toMatch(/^DENIED:/); expect(r.audit).toHaveLength(1); expect(r.audit[0].actor.kind).toBe('NONE'); expect(r.audit[0].outcome).toBe('DENIED');
      }
    }
    expect(w.kv.log.length).toBe(before);
  });
  it('a reviewer lists only items assigned to them and does not see others\' evidence', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const list = await items(w, s.id);
    await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1));
    await w.svc.assignItem(adminCtx(), s.id, list[1].itemId, assignReq(REV2.ref as string, 2));
    const mine = await items(w, s.id, reviewerCtx(REV1));
    expect(mine.map(i => i.itemId)).toEqual([list[0].itemId]); expect(mine[0].tier).toBe('FULL');
    expect(JSON.stringify(mine)).not.toContain(REV2.ref as string);
  });
  it('HOSTILE: read-only users get the limited projection of every item: no evidence detail, labels or assignee', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const list = await items(w, s.id);
    await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1));
    const ro = await items(w, s.id, readOnlyCtx());
    expect(ro).toHaveLength(9);
    for (const i of ro) expect(Object.keys(i).sort()).toEqual(['campaignId', 'dueAtUtc', 'isOverdue', 'itemId', 'itemType', 'projectId', 'reviewable', 'status', 'tier']);
    expect(JSON.stringify(ro)).not.toMatch(/devs|proj-admins|jira-administrators|ap1_/);
  });
  it('progress detail (per-assignee table, overdue ids, unmet reasons) is for administrators and approvers only', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const list = await items(w, s.id);
    await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1));
    const full: any = await w.svc.getProgress(adminCtx(), s.id); expect(full.data.detail.byAssignee).toHaveLength(1); expect(full.data.completion.unmet.length).toBeGreaterThan(0);
    for (const who of [reviewerCtx(REV1), readOnlyCtx()]) { const p: any = await w.svc.getProgress(who, s.id); expect(p.data.detail).toBeNull(); expect(p.data.completion.unmet).toEqual([]); expect(p.data.byStatus.ASSIGNED).toBe(1); }
    expect(((await w.svc.getProgress(approverCtx(), s.id)) as any).data.detail).not.toBeNull();
  });
  it('verification is administrator/approver only', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    expect(((await w.svc.verifyCampaign(readOnlyCtx(), s.id)) as any).code).toBe('DENIED:ROLE_NOT_ASSIGNED');
    expect(((await w.svc.verifyCampaign(approverCtx(), s.id)) as any).data.ok).toBe(true);
  });
});

describe('reads and paging (Lane 4 DTOs)', () => {
  it('lists campaigns in bounded pages with an opaque cursor and validates the page request', async () => {
    const w = newWorld(); await seedCampaign(w); await seedCampaign(w, { campaignKey: 'second-campaign', requestId: 'create-request-2' }); await seedCampaign(w, { campaignKey: 'third-campaign', requestId: 'create-request-3' });
    const p1: any = await w.svc.listCampaigns(readOnlyCtx(), { cursor: null, limit: 2 }); expect(p1.data.items).toHaveLength(2); expect(p1.data.nextCursor).not.toBeNull(); expect(p1.data.truncated).toBe(true);
    const p2: any = await w.svc.listCampaigns(readOnlyCtx(), { cursor: p1.data.nextCursor, limit: 2 }); expect(p2.data.items).toHaveLength(1); expect(p2.data.nextCursor).toBeNull();
    expect(new Set([...p1.data.items, ...p2.data.items].map((c: any) => c.campaignKey))).toEqual(new Set(['q4-2026', 'second-campaign', 'third-campaign']));
    expect((await w.svc.listCampaigns(readOnlyCtx(), { cursor: null, limit: 0 })).detail).toContain('PAGE_LIMIT_INVALID');
    expect((await w.svc.listCampaigns(readOnlyCtx(), { cursor: null, limit: 101 })).detail).toContain('PAGE_LIMIT_INVALID');
    expect((await w.svc.listCampaigns(ctx(REV1), { cursor: null, limit: 10 })).code).toBe('DENIED:ROLE_NOT_ASSIGNED');
  });
  it('lists items in pages; a reviewer scan is bounded and resumable', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const list = await items(w, s.id);
    const p1: any = await w.svc.listItems(adminCtx(), s.id, { cursor: null, limit: 4 }); expect(p1.data.items).toHaveLength(4); expect(p1.data.nextCursor).toBe('4');
    const p3: any = await w.svc.listItems(adminCtx(), s.id, { cursor: '8', limit: 4 }); expect(p3.data.items).toHaveLength(1); expect(p3.data.nextCursor).toBeNull();
    expect((await w.svc.listItems(adminCtx(), s.id, { cursor: 'abc', limit: 4 })).detail).toContain('CURSOR_INVALID');
    expect((await w.svc.listItems(adminCtx(), s.id, { cursor: '99', limit: 4 })).detail).toContain('CURSOR_INVALID');
    await w.svc.assignItem(adminCtx(), s.id, list[8].itemId, assignReq(REV1.ref as string, 1));
    const r: any = await w.svc.listItems(reviewerCtx(REV1), s.id, { cursor: null, limit: 2 }); expect(r.data.items.map((i: any) => i.itemId)).toEqual([list[8].itemId]); expect(r.data.nextCursor).toBeNull();
  });
  it('campaign summaries compute isPastDue from the clock and expose evidence facts without payload detail', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    expect(((await w.svc.getCampaign(readOnlyCtx(), s.id)) as any).data.isPastDue).toBe(false);
    w.clock.advance(30 * DAY);
    expect(((await w.svc.getCampaign(readOnlyCtx(), s.id)) as any).data.isPastDue).toBe(true);
  });
  it('S1b: the summary labels the bound evidence authority from the stored reference (derived, never a grant): a legacy-hash reference is LEGACY_UNKNOWN with the approved notice', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const ev = ((await w.svc.getCampaign(readOnlyCtx(), s.id)) as any).data.evidence;
    expect(ev.authority).toBe('LEGACY_UNKNOWN'); expect(ev.authorityNotice).toMatch(/^Collection authority could not be independently established for this historical snapshot\./);
    expect(ev.authority).not.toBe('ADMIN_INITIATED_USER');
  });
  it('unknown campaign ids report not found', async () => { expect(((await newWorld().svc.getCampaign(adminCtx(), 'cmp_' + '0'.repeat(32))) as any).code).toBe('CAMPAIGN_NOT_FOUND'); });
});

describe('new evidence creates a new revision; the bound reference never changes', () => {
  const newer = (hex = 'e', at = '2026-12-10T00:00:00.000Z') => mkDescriptor({ evidenceRef: refWithHash(hex, { collectedAtUtc: at }) });
  it('creates revision 2 bound to the new evidence, links it to the prior and cancels the prior', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    const r: any = await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' });
    expect(r.ok).toBe(true); expect(r.data).toMatchObject({ revision: 2, priorCancelled: true }); expect(r.audit.map((a: any) => a.kind)).toEqual(['CAMPAIGN_CREATED', 'CAMPAIGN_CANCELLED']);
    const prior: any = await w.svc.getCampaign(adminCtx(), s.id), next: any = await w.svc.getCampaign(adminCtx(), r.data.campaignId);
    expect(prior.data).toMatchObject({ status: 'CANCELLED', evidence: { contentHash: 'a'.repeat(64) } });
    expect(next.data).toMatchObject({ status: 'DRAFT', revision: 2, rebasedFromCampaignId: s.id, evidence: { contentHash: 'e'.repeat(64) } });
    expect(((await w.svc.verifyCampaign(adminCtx(), s.id)) as any).data.ok).toBe(true);
  });
  it('is idempotent: repeating a completed revision is a replay and creates nothing more', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const first: any = await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' });
    const writes = w.kv.log.length;
    const again: any = await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' });
    expect(first.ok).toBe(true); expect(again.ok).toBe(true); expect(again.replay).toBe(true); expect(again.data.campaignId).toBe(first.data.campaignId);
    expect(w.kv.log.length).toBe(writes); expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toHaveLength(2);
    expect(((await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer('1', '2026-12-20T00:00:00.000Z'), requestId: 'revise-req-009' })) as any).code).toBe('PRIOR_CAMPAIGN_CANCELLED_NOTHING_TO_REVISE');
  });
  it('HOSTILE: a crash between creating the new revision and cancelling the prior is repaired by repeating the call', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    w.kv.beforeCas = (k) => { if (k === lineageHeadKey('CAMPAIGN', s.id)) throw new Error('CRASH'); };
    await expect(w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' })).rejects.toThrow('CRASH');
    w.kv.beforeCas = null;
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data.status).toBe('DRAFT');
    expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toHaveLength(2);
    const r: any = await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' });
    expect(r.ok).toBe(true); expect(r.data.priorCancelled).toBe(true); expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toHaveLength(2);
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data.status).toBe('CANCELLED');
  });
  it('HOSTILE: the same evidence, older evidence or a completed prior is refused; nothing is rebound', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    expect(((await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: mkDescriptor(), requestId: 'revise-req-001' })) as any).code).toBe('EVIDENCE_NOT_NEWER');
    expect(((await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer('f', '2026-11-01T00:00:00.000Z'), requestId: 'revise-req-002' })) as any).code).toBe('EVIDENCE_NOT_CHRONOLOGICALLY_NEWER');
    expect(((await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: { bad: 1 }, requestId: 'revise-req-003' })) as any).code).toBe('INPUT_INVALID');
    expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).data).toMatchObject({ status: 'DRAFT', evidence: { contentHash: 'a'.repeat(64) } });
    expect(w.kv.kv.listByPrefix(CAMPAIGN_HEAD_PREFIX)).toHaveLength(1);
  });
  it('the new revision resolves its OWN items from the new evidence (legacy-to-sufficient upgrade)', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { descriptor: mkDescriptor({ evidenceRef: legacyRef() }) });
    expect(s.summary.reviewableCount).toBe(0);
    const r: any = await w.svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer(), requestId: 'revise-req-001' });
    expect(r.ok).toBe(true);
    const c: any = await w.svc.getCampaign(adminCtx(), r.data.campaignId); expect(c.data.counts).toMatchObject({ reviewableCount: 9, notReviewableCount: 0 });
  });
});

describe('HOSTILE: bound-evidence tamper and storage corruption', () => {
  const rewrite = (w: World, key: string, mut: (r: any) => void, rehash = false) => {
    const rec = JSON.parse(w.kv.kv.get(key) as string); mut(rec); w.kv.tamper(key, JSON.stringify(rec)); return rec;
  };
  it('editing the stored evidence hash without re-hashing the record is detected on read', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const head = parseAt(w, lineageHeadKey('CAMPAIGN', s.id));
    rewrite(w, recordKey('CAMPAIGN', head.recordId), r => { r.payload.evidence.contentHash = 'f'.repeat(64); });
    const r: any = await w.svc.getCampaign(adminCtx(), s.id);
    expect(r.ok).toBe(false); expect(r.code).toBe('STORAGE_CORRUPT:CAMPAIGN_RECORD');
  });
  it('a forged newer version carrying a different evidence binding (valid hashes) is caught by lineage and binding verification', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    const key = lineageHeadKey('CAMPAIGN', s.id);
    const head = parseAt(w, key);
    const v2Key = recordKey('CAMPAIGN', head.recordId);
    const { createGovernanceRecord } = await import('../../../../src/domain/enterprise/governanceRecord');
    const { campaignPayloadValidators, bindingHashOf } = await import('../../../../src/domain/enterprise/campaigns/payloads');
    const v2 = JSON.parse(w.kv.kv.get(v2Key) as string);
    const forgedEvidence = { ...v2.payload.evidence, contentHash: '9'.repeat(64) };
    const forged = createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: v2.idempotencyKey, createdAtUtc: v2.createdAtUtc, actor: v2.actor, supersedes: v2.supersedes, payload: { ...v2.payload, evidence: forgedEvidence, bindingHash: bindingHashOf(forgedEvidence) } }, { payloadValidators: campaignPayloadValidators }).value!;
    w.kv.tamper(v2Key, JSON.stringify(forged)); w.kv.tamper(key, JSON.stringify({ ...head, contentHash: forged.contentHash }));
    const v: any = await w.svc.verifyCampaign(adminCtx(), s.id);
    expect(v.data.ok).toBe(false); expect(v.data.problems).toEqual(expect.arrayContaining(['EVIDENCE_BINDING_CHANGED', 'IMMUTABLE_CORE_CHANGED']));
  });
  it('rewriting version 1 (with a valid new hash) breaks the supersedes link of version 2', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id);
    const { createGovernanceRecord } = await import('../../../../src/domain/enterprise/governanceRecord');
    const { campaignPayloadValidators, bindingHashOf } = await import('../../../../src/domain/enterprise/campaigns/payloads');
    const v1Key = recordKey('CAMPAIGN', s.id); const v1 = JSON.parse(w.kv.kv.get(v1Key) as string);
    const ev = { ...v1.payload.evidence, contentHash: '8'.repeat(64) };
    const forged = createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: v1.idempotencyKey, createdAtUtc: v1.createdAtUtc, actor: v1.actor, supersedes: null, payload: { ...v1.payload, evidence: ev, bindingHash: bindingHashOf(ev) } }, { payloadValidators: campaignPayloadValidators }).value!;
    w.kv.tamper(v1Key, JSON.stringify(forged));
    const v: any = await w.svc.verifyCampaign(adminCtx(), s.id);
    expect(v.data.ok).toBe(false); expect(v.data.problems).toContain('SUPERSEDES_HASH_MISMATCH:' + JSON.parse(w.kv.kv.get(recordKey('CAMPAIGN', parseAt(w, lineageHeadKey('CAMPAIGN', s.id)).recordId)) as string).recordId);
  });
  it('verification against an externally held evidence hash flags a different binding', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    expect(((await w.svc.verifyCampaign(adminCtx(), s.id, { expectedEvidenceHash: 'a'.repeat(64) })) as any).data.ok).toBe(true);
    expect(((await w.svc.verifyCampaign(adminCtx(), s.id, { expectedEvidenceHash: 'b'.repeat(64) })) as any).data.problems).toContain('BOUND_EVIDENCE_DIFFERS_FROM_EXPECTED');
  });
  it('an item whose stored evidence hash was changed (valid hashes) is flagged by campaign verification', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const list = await items(w, s.id);
    const { createGovernanceRecord } = await import('../../../../src/domain/enterprise/governanceRecord');
    const { campaignPayloadValidators } = await import('../../../../src/domain/enterprise/campaigns/payloads');
    const key = recordKey('REVIEW_ITEM', list[0].itemId); const it = JSON.parse(w.kv.kv.get(key) as string);
    const forged = createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: it.idempotencyKey, createdAtUtc: it.createdAtUtc, actor: it.actor, supersedes: null, payload: { ...it.payload, evidenceContentHash: '7'.repeat(64) } }, { payloadValidators: campaignPayloadValidators }).value!;
    w.kv.tamper(key, JSON.stringify(forged)); w.kv.tamper(lineageHeadKey('REVIEW_ITEM', list[0].itemId), JSON.stringify({ recordId: forged.recordId, contentHash: forged.contentHash, seq: 1 }));
    const v: any = await w.svc.verifyCampaign(adminCtx(), s.id); expect(v.data.problems).toContain('ITEM_EVIDENCE_HASH_DIFFERS_FROM_CAMPAIGN');
  });
  it('corrupt or inconsistent storage is an explicit failure, never "not found" or an empty list', async () => {
    const w = newWorld(); const s = await seedCampaign(w);
    const key = lineageHeadKey('CAMPAIGN', s.id); const good = w.kv.kv.get(key) as string;
    w.kv.tamper(key, '{not json'); expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).code).toBe('STORAGE_CORRUPT:CAMPAIGN_HEAD');
    w.kv.tamper(key, JSON.stringify({ ...JSON.parse(good), recordId: 'cmp_' + '1'.repeat(32) })); expect(((await w.svc.getCampaign(adminCtx(), s.id)) as any).code).toBe('STORAGE_INCONSISTENT:CAMPAIGN_HEAD_WITHOUT_RECORD');
    w.kv.tamper(key, good);
    const list = await items(w, s.id); const ik = lineageHeadKey('REVIEW_ITEM', list[0].itemId);
    w.kv.kv.delete(ik); expect(((await w.svc.listItems(adminCtx(), s.id, { cursor: null, limit: 10 })) as any).code).toBe('ITEM_NOT_FOUND');
    expect(((await w.svc.getProgress(adminCtx(), s.id)) as any).code).toBe('STORAGE_INCONSISTENT:ITEMS_MISSING');
  });
});

describe('storage and privacy invariants', () => {
  it('every key written belongs to a registered Lane 1 family; nothing is deleted or overwritten', async () => {
    const w = newWorld(); const s = await seedCampaign(w); await activate(w, s.id); const list = await items(w, s.id);
    await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1));
    const keys = w.kv.kv.keys();
    for (const k of keys) expect(['CAMPAIGN', 'REVIEW_ITEM', 'LINEAGE_HEAD', 'TEMPLATE', 'CAMPAIGN_PRIORITY_INDEX']).toContain(familyForKey(k));
    const creates = w.kv.log.filter(l => l.startsWith('C ')).map(l => l.slice(2));
    expect(new Set(creates).size).toBe(creates.length);   // create-only: no key created twice
    expect(lineageHeadKey('CAMPAIGN', s.id).startsWith(CAMPAIGN_HEAD_PREFIX)).toBe(true);
  });
  it('records and audit events hold no raw account identifier, e-mail or name', async () => {
    const w = newWorld(); const s = await seedCampaign(w); const list = await items(w, s.id);
    const events: any[] = [];
    events.push(...((await w.svc.assignItem(adminCtx(), s.id, list[0].itemId, assignReq(REV1.ref as string, 1))) as any).audit);
    events.push(...((await activate(w, s.id)) as any).audit);
    for (const k of w.kv.kv.keys()) expect(containsDirectIdentifier(w.kv.kv.get(k) as string)).toBe(false);
    expect(containsDirectIdentifier(JSON.stringify(events))).toBe(false);
    for (const e of events) expect(e.actor).toEqual(ADMIN);
  });
  it('rejects an identifier-shaped campaign key or request id before anything is written', async () => {
    const w = newWorld(); await w.svc.createTemplate(adminCtx(), TEMPLATE); const before = w.kv.log.length;
    const r = await w.svc.createCampaign(adminCtx(), { campaignKey: 'x', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), period: PERIOD, requestId: '5b10ac8d82e05b22cc7d4ef5' });
    expect(r.ok).toBe(false); expect(w.kv.log.length).toBe(before);
  });
});

void T0; void RO;
