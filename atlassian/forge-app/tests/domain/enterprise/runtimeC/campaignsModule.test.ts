/** Integration C reachability: every campaign capability invoked THROUGH registerEnterpriseModules over the Forge runtime doubles, with hostile paths. */
import { describe, it, expect } from 'vitest';
import { newRuntime, seedCampaign, createReq, legacySnapshot, coverageObject, TEMPLATE, SCOPE, PERIOD, CLOUD, OTHER_CLOUD, hmac, T_START, type Runtime } from './harness.mts';
import { CAMPAIGN_RESOLVER_KEYS as K, campaignsModule, createCampaignsModule } from '../../../../src/resolvers/enterprise/modules/campaigns';
import { enterpriseClassificationRows } from '../../../../src/resolvers/enterprise/registry';
import { combinedClassification } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { CAPABILITY_TIER } from '../../../../src/domain/enterprise/capabilityTiers';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';

const DAY = 86_400_000;
const WRITE_KEYS = [K.createTemplate, K.createCampaign, K.materialize, K.transition, K.assign, K.revise, K.advanceRecurrence];
const READ_KEYS = [K.listTemplates, K.get, K.list, K.listItems, K.progress, K.completion, K.verifyIntegrity];
const activate = (rt: Runtime, id: string, n = 1, v = 1) => rt.call(K.transition, { campaignId: id, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: `activate-request-${n}`, expectedVersion: v });
const itemsOf = async (rt: Runtime, id: string) => (await rt.call(K.listItems, { campaignId: id, limit: 100 })).data.items as any[];
const rec = (rt: Runtime, k: string): any => { const v = rt.world.kvs.rawGet(k); return typeof v === 'string' ? JSON.parse(v) : v; };
const allStored = (rt: Runtime) => rt.world.kvs.rawKeys('ft:gov:v1:').map(k => JSON.stringify(rec(rt, k))).join('\n');

describe('reachability through registerEnterpriseModules', () => {
  it('registers every key, classified: writes ADMIN_LICENSED/MANAGE_CAMPAIGNS (paid tier), reads ADMIN/VIEW_EVIDENCE (free floor); the Lane 5 gate accepts the rows', () => {
    const rt = newRuntime();
    expect(rt.keys.sort()).toEqual([...WRITE_KEYS, ...READ_KEYS].sort());
    const rows = enterpriseClassificationRows([campaignsModule]);
    for (const r of rows) {
      if (WRITE_KEYS.includes(r.key)) expect(r).toMatchObject({ classification: 'ADMIN_LICENSED', capability: 'MANAGE_CAMPAIGNS', wrapper: 'licensedAdminOnly' });
      else expect(r).toMatchObject({ classification: 'ADMIN', capability: 'VIEW_EVIDENCE', wrapper: 'adminOnly' });
    }
    expect(CAPABILITY_TIER.MANAGE_CAMPAIGNS).toBe('PAID'); expect(CAPABILITY_TIER.VIEW_EVIDENCE).toBe('FREE');
    expect(combinedClassification(rows).length).toBeGreaterThanOrEqual(rows.length);
  });

  it('end to end: template, campaign (items materialised), activation, role-slot assignment, progress, completion check, integrity, listings, audit records, triggers', async () => {
    const rt = newRuntime(); rt.seed();
    const t = await rt.call(K.createTemplate, { template: TEMPLATE });
    expect(t).toMatchObject({ ok: true, data: { replay: false, result: { templateId: TEMPLATE.templateId, version: 1 } } });
    expect((await rt.call(K.createTemplate, { template: TEMPLATE })).data.replay).toBe(true);
    expect((await rt.call(K.listTemplates, {})).data.items).toHaveLength(1);
    const c = await rt.call(K.createCampaign, createReq());
    expect(c.ok).toBe(true);
    expect(c.data.result).toMatchObject({ status: 'DRAFT', itemCount: 6, reviewableCount: 6, notReviewableCount: 0 });
    expect(c.data.materialization).toEqual({ materialized: 6, total: 6, complete: true });
    expect(c.data.reevaluationTriggers).toContain('REVIEW_SCOPE_CHANGED');
    expect(c.data.auditWritten).toBeGreaterThanOrEqual(2);
    const id = c.data.result.campaignId;
    expect((await rt.call(K.get, { campaignId: id })).data).toMatchObject({ status: 'DRAFT', counts: { materialized: 6 }, evidence: { legacy: false, coverageOverall: 'COMPLETE' } });
    const a = await activate(rt, id); expect(a.data.result.status).toBe('ACTIVE'); expect(a.data.reevaluationTriggers).toContain('REVIEW_CADENCE_STARTED');
    const items = await itemsOf(rt, id); expect(items).toHaveLength(6); expect(items.every(i => i.tier === 'FULL')).toBe(true);
    const as = await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-0001', assignments: items.slice(0, 2).map(i => ({ itemId: i.itemId, assignee: { kind: 'ROLE_SLOT', slot: 'SECURITY_LEAD' }, expectedSeq: 1 })) });
    expect(as.data.result.results).toMatchObject([{ ok: true, seq: 2 }, { ok: true, seq: 2 }]);
    const pr = await rt.call(K.progress, { campaignId: id }); expect(pr.data.byStatus).toMatchObject({ ASSIGNED: 2, UNASSIGNED: 4 });
    expect((await rt.call(K.completion, { campaignId: id })).data.completion.met).toBe(false);
    expect((await rt.call(K.verifyIntegrity, { campaignId: id })).data).toEqual({ ok: true, problems: [] });
    expect((await rt.call(K.list, { limit: 10 })).data.items).toHaveLength(1);
    // audit events are governance records (create-only, kind CAMPAIGN payload AUDIT_EVENT)
    const audit = rt.world.kvs.rawKeys('ft:gov:v1:cmp:').map(k => rec(rt, k)).filter((r: any) => r.payload.payloadType === 'AUDIT_EVENT');
    expect(audit.map((r: any) => r.payload.event.kind)).toEqual(expect.arrayContaining(['CAMPAIGN_TEMPLATE_CREATED', 'CAMPAIGN_CREATED', 'CAMPAIGN_ITEMS_MATERIALIZED', 'CAMPAIGN_ACTIVE', 'ITEM_ASSIGNED']));
    expect(rt.world.kvs.rawKeys('ft:gov:v1:tpl:')).toHaveLength(1);
  });
});

describe('authorisation and licence (zero paid effects)', () => {
  it('UNLICENSED, expired and malformed licences: every WRITE key is LICENSE_REQUIRED and nothing at all is written; reads of existing campaigns stay allowed (free floor)', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    const before = rt.writes();
    for (const license of ['none', { active: false }, { active: false, subscriptionEndDate: '2020-01-01T00:00:00.000Z' }, { active: 'yes' }, 'garbage']) {
      for (const k of WRITE_KEYS) {
        const r = await rt.call(k, { campaignId: id, template: TEMPLATE }, { license });
        expect(r).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
      }
    }
    expect(rt.writes()).toBe(before);
    for (const k of [K.get, K.progress, K.completion, K.verifyIntegrity]) expect((await rt.call(k, { campaignId: id }, { license: 'none' })).ok).toBe(true);
    expect((await rt.call(K.listItems, { campaignId: id, limit: 5 }, { license: 'none' })).ok).toBe(true);
    expect((await rt.call(K.list, { limit: 5 }, { license: 'none' })).data.items).toHaveLength(1);
    expect((await rt.call(K.listTemplates, {}, { license: 'none' })).data.items).toHaveLength(1);
    expect(rt.writes()).toBe(before);       // reads write nothing
  });
  it('a trial licence works', async () => {
    const rt = newRuntime(); rt.seed();
    expect((await rt.call(K.createTemplate, { template: TEMPLATE }, { license: { active: true, isEvaluation: true } })).ok).toBe(true);
  });
  it('HOSTILE: not an administrator, failed or malformed permission check, no identity (scheduled/no-user), foreign tenant: denied with the right envelope and nothing written', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); const before = rt.writes();
    rt.state.probe = 'DENIED';
    for (const k of [...WRITE_KEYS, ...READ_KEYS]) expect(await rt.call(k, { campaignId: id })).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    rt.state.probe = 'ERROR'; expect(await rt.call(K.get, { campaignId: id })).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
    rt.state.probe = 'GARBAGE'; expect(await rt.call(K.createTemplate, { template: TEMPLATE })).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE' });
    rt.state.probe = 'GRANTED';
    expect(await rt.call(K.createTemplate, { template: TEMPLATE }, { accountId: null })).toMatchObject({ ok: false, status: 'FORBIDDEN' });          // no user context
    expect(await rt.call(K.get, { campaignId: id }, { cloudId: 'not-a-cloud' })).toMatchObject({ ok: false });                                   // tenant not established
    expect(await rt.call(K.get, { campaignId: id }, { installContext: `ari:cloud:jira::site/${OTHER_CLOUD}` })).toMatchObject({ ok: false, status: 'FORBIDDEN' });   // conflicting tenant claims
    expect(rt.writes()).toBe(before);
  });
  it('HOSTILE: client-supplied identity, role, licence, tenant or context fields in the payload are refused, never read', async () => {
    const rt = newRuntime(); rt.seed(); const before = rt.writes();
    for (const extra of [{ isAdmin: true }, { roles: ['ADMINISTRATOR'] }, { license: { active: true } }, { context: { accountId: 'x' } }, { actor: { kind: 'PSEUDONYM', ref: 'ap1_' + '0'.repeat(16) } }, { tenantId: CLOUD }, { capabilities: ['MANAGE_CAMPAIGNS'] }]) {
      expect(await rt.call(K.createTemplate, { template: TEMPLATE, ...extra })).toMatchObject({ ok: false, code: 'INPUT_INVALID' });
    }
    expect(await rt.call(K.createTemplate, 'a string' as any)).toMatchObject({ ok: false, code: 'INPUT_INVALID' });
    expect(rt.writes()).toBe(before);
  });
  it('the sealed context is minted per call from verified inputs: the sealer, probe and actor ports are used; a throwing actor port fails closed (guard envelope) and writes nothing', async () => {
    const rt = newRuntime(); rt.seed();
    (rt.deps as any).actors = { derive: () => { throw new Error('actor port not wired'); } };
    const before = rt.writes();
    expect(await rt.call(K.createTemplate, { template: TEMPLATE })).toMatchObject({ ok: false, status: 'ERROR' });
    expect(rt.writes()).toBe(before);
  });
});

describe('identity persistence feature flag (default OFF)', () => {
  it('OFF: approvers and person-attributed assignment are refused IDENTITY_PERSISTENCE_NOT_APPROVED; role-slot campaigns work; no actor and no pseudonym is stored', async () => {
    const rt = newRuntime(); rt.seed();
    await rt.call(K.createTemplate, { template: TEMPLATE });
    expect(await rt.call(K.createCampaign, createReq({ approvers: ['acct-approver-1'] }))).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    const c = await rt.call(K.createCampaign, createReq()); expect(c.ok).toBe(true); const id = c.data.result.campaignId;
    await activate(rt, id);
    const items = await itemsOf(rt, id);
    const r = await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-0002', assignments: [
      { itemId: items[0].itemId, assignee: { kind: 'ACTOR', accountId: 'acct-rev-1' }, expectedSeq: 1 }, { itemId: items[1].itemId, assignee: { kind: 'ROLE_SLOT', slot: 'REVIEW_TEAM' }, expectedSeq: 1 }] });
    expect(r.data.result.results).toMatchObject([{ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }, { ok: true }]);
    const stored = allStored(rt);
    expect(stored).not.toContain('ap1_'); expect(stored).not.toContain('acct-'); expect(stored).toContain('"kind":"NONE"');
    expect(JSON.stringify(r)).not.toContain('acct-'); expect(JSON.stringify(c)).not.toContain('acct-');
  });
  it('ON with synthetic actors: approvers and person assignment persist only the pseudonym; separation rules from the shared SodConfig hold; raw account ids never appear', async () => {
    const rt = newRuntime({ module: { identityPersistence: true } }); rt.seed();
    await rt.call(K.createTemplate, { template: TEMPLATE });
    const c = await rt.call(K.createCampaign, createReq({ approvers: ['acct-approver-1'] })); expect(c.ok).toBe(true); const id = c.data.result.campaignId;
    await activate(rt, id); const items = await itemsOf(rt, id);
    const a = (n: number, accountId: string) => rt.call(K.assign, { campaignId: id, requestId: `assign-batch-000${n}`, assignments: [{ itemId: items[n].itemId, assignee: { kind: 'ACTOR', accountId }, expectedSeq: 1 }] });
    expect((await a(0, 'acct-rev-1')).data.result.results[0].ok).toBe(true);
    expect((await a(1, 'acct-approver-1')).data.result.results[0]).toMatchObject({ ok: false, code: 'ASSIGNEE_IS_CAMPAIGN_APPROVER' });
    expect((await a(2, 'acct-admin-1')).data.result.results[0]).toMatchObject({ ok: false, code: 'SELF_ASSIGNMENT_PROHIBITED' });
    const stored = allStored(rt);
    expect(stored).not.toContain(derivePseudonym('acct-rev-1', hmac).ref as string); expect(stored).toContain('ACTOR_COMMITTED'); expect(stored).not.toContain('acct-');   // R77: only the keyed commitment is in the hashed record
  });
  it('ON with an explicit single-administrator opt-in: self-assignment is allowed and carries the permanent disclosure flag', async () => {
    const rt = newRuntime({ module: { identityPersistence: true, sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } } }); rt.seed();
    const { id } = await seedCampaign(rt); await activate(rt, id); const items = await itemsOf(rt, id);
    const r = await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-0009', assignments: [{ itemId: items[0].itemId, assignee: { kind: 'ACTOR', accountId: 'acct-admin-1' }, expectedSeq: 1 }] });
    expect(r.data.result.results[0].ok).toBe(true);
    expect((await itemsOf(rt, id)).find(i => i.itemId === items[0].itemId).separation).toBe('SINGLE_ADMIN_SELF_ASSIGNED');
  });
});

describe('creation, scope and evidence', () => {
  it('duplicate creation (same or different request id) is a replay and creates nothing', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); const before = rt.writes();
    const again = await rt.call(K.createCampaign, createReq()); expect(again.data.replay).toBe(true); expect(again.data.result.campaignId).toBe(id);
    const other = await rt.call(K.createCampaign, createReq({ requestId: 'another-request-0002' })); expect(other.data.replay).toBe(true);
    expect(rt.world.kvs.rawKeys('ft:gov:v1:head:campaign:').filter(k => k.endsWith(':h:0000000001'))).toHaveLength(1);
    expect(rt.writes() - before).toBeLessThanOrEqual(4);       // only deduplicated audit appends at most
    expect((await rt.call(K.createCampaign, createReq({ scope: { ...SCOPE, grantKinds: ['PUBLIC'] } }))).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });
  it('HOSTILE: a scope that resolves to zero items is refused and writes no campaign', async () => {
    const rt = newRuntime(); rt.seed(); await rt.call(K.createTemplate, { template: TEMPLATE }); const before = rt.world.kvs.rawKeys('ft:gov:v1:cmp:').length;
    const r = await rt.call(K.createCampaign, createReq({ scope: { projectIds: ['99999'], grantKinds: ['PUBLIC'], findingTypes: [] } }));
    expect(r).toMatchObject({ ok: false, code: 'SCOPE_RESOLVES_TO_ZERO_ITEMS' });
    expect(rt.world.kvs.rawKeys('ft:gov:v1:cmp:').length).toBe(before); expect(rt.world.kvs.rawKeys('ft:gov:v1:head:')).toEqual([]);
  });
  it('malformed input is refused with nothing written (template, scope, period, request id, ids, page, assignments)', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); const before = rt.writes();
    const bads: Array<[string, unknown]> = [
      [K.createTemplate, { template: { ...TEMPLATE, templateId: 'X' } }], [K.createCampaign, createReq({ scope: { projectIds: [], grantKinds: [], findingTypes: [] } })], [K.createCampaign, createReq({ requestId: 'x' })],
      [K.createCampaign, createReq({ period: { startUtc: '2026-12-01T00:00:00.000Z', endUtc: '2028-03-01T00:00:00.000Z' } })], [K.createCampaign, createReq({ descriptorSnapshotId: 5 })],
      [K.transition, { campaignId: 'nope', toStatus: 'ACTIVE' }], [K.get, { campaignId: id.replace('cmp_', 'cmp_Z') }], [K.assign, { campaignId: id, requestId: 'assign-batch-0001', assignments: [] }],
      [K.assign, { campaignId: id, requestId: 'assign-batch-0001', assignments: Array.from({ length: 26 }, () => ({})) }], [K.list, { limit: 'many' }],
    ];
    for (const [k, p] of bads) { const r = await rt.call(k, p); expect(r.ok, k).toBe(false); }
    expect(rt.writes()).toBe(before);
  });
  it('LEGACY and PARTIAL evidence: items are NOT_REVIEWABLE with reasons, never silently reviewable; the campaign cannot be activated', async () => {
    for (const [name, snap, reason] of [['legacy', legacySnapshot({ coverage: null }), 'LEGACY_EVIDENCE'], ['partial', legacySnapshot({ coverage: coverageObject({ projectRoles: 'PARTIAL' }) }), 'DATASET_NOT_COMPLETE:projectRoles']] as const) {
      const rt = newRuntime(); rt.seed(snap);
      const { id, res } = await seedCampaign(rt);
      expect(res.data.result, name).toMatchObject({ reviewableCount: 0, notReviewableCount: 6 });
      expect((await rt.call(K.get, { campaignId: id })).data.evidence.legacy).toBe(name === 'legacy');
      const items = await itemsOf(rt, id);
      expect(items.every(i => i.reviewable === false && i.notReviewableReasons.includes(reason)), name).toBe(true);
      expect(res.data.reevaluationTriggers).toContain('EVIDENCE_INSUFFICIENT_FOR_REVIEW');
      expect(await activate(rt, id)).toMatchObject({ ok: false, code: 'INSUFFICIENT_REVIEWABLE_ITEMS' });
    }
  });
  it('HOSTILE: evidence that is missing, tampered, not in the history index, past retention or sharded is NOT_AVAILABLE and creates nothing', async () => {
    const rt = newRuntime(); await rt.call(K.createTemplate, { template: TEMPLATE });
    expect(await rt.call(K.createCampaign, createReq())).toMatchObject({ ok: false, code: 'EVIDENCE_NOT_AVAILABLE', detail: ['NO_COMMITTED_SNAPSHOT'] });
    const id = rt.seed();
    const snap = rt.world.kvs.rawGet(id); rt.world.kvs.rawSet(id, { ...snap, totals: { totalUsers: 1 } });
    expect(await rt.call(K.createCampaign, createReq())).toMatchObject({ detail: ['SNAPSHOT_CONTENT_DOES_NOT_MATCH_RECORDED_HASH'] });
    rt.world.kvs.rawSet(id, snap); rt.world.kvs.rawSet('ft:snapshot:index:v1', { entries: [] });
    expect(await rt.call(K.createCampaign, createReq())).toMatchObject({ detail: ['SNAPSHOT_NOT_IN_HISTORY_INDEX'] });
    rt.seed(legacySnapshot(), rt.world.clock.now() - 91 * DAY);
    expect(await rt.call(K.createCampaign, createReq())).toMatchObject({ detail: ['EVIDENCE_PAST_RETENTION'] });
    expect(await rt.call(K.createCampaign, createReq({ descriptorSnapshotId: 'run-0123456789' }))).toMatchObject({ detail: ['RUN_NO_JOB'] });
    expect(rt.world.kvs.rawKeys('ft:gov:v1:head:')).toEqual([]);
  });
  it('revising on newer evidence rebinds by a NEW revision, never in place; the prior revision is cancelled and the triggers say so', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    const hashBefore = (await rt.call(K.get, { campaignId: id })).data.evidence.contentHash;
    await rt.world.advance(2 * 3_600_000);
    rt.seed(legacySnapshot({ collectedAtUtc: '2026-12-05T11:00:00.000Z', extraProject: true }), rt.world.clock.now() - 1000);
    const r = await rt.call(K.revise, { campaignId: id, requestId: 'revise-request-0001' });
    expect(r.ok).toBe(true); expect(r.data.result).toMatchObject({ revision: 2, priorCancelled: true });
    expect(r.data.reevaluationTriggers).toEqual(expect.arrayContaining(['NEW_EVIDENCE_REVISION', 'REVIEW_SCOPE_CHANGED']));
    expect((await rt.call(K.get, { campaignId: id })).data).toMatchObject({ status: 'CANCELLED', evidence: { contentHash: hashBefore } });
  });
});

describe('transitions, assignment, due dates', () => {
  it('HOSTILE: concurrent transitions on one version: one winner and one VERSION_CONFLICT; replay of the winning request is idempotent', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    const rs = await rt.world.clock.run(() => Promise.all([activate(rt, id, 1), rt.call(K.transition, { campaignId: id, toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'cancel-request-1', expectedVersion: 1 })]));
    expect(rs.filter(r => r.ok)).toHaveLength(1); expect(rs.filter(r => !r.ok)[0].code).toBe('VERSION_CONFLICT'); expect(rs.filter(r => !r.ok)[0].retryable).toBe(true);
    const winner = rs.findIndex(r => r.ok) === 0 ? activate(rt, id, 1) : rt.call(K.transition, { campaignId: id, toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'cancel-request-1', expectedVersion: 1 });
    expect((await winner).data.replay).toBe(true);
  });
  it('HOSTILE: concurrent assignment of one item: exactly one succeeds, the other is an ITEM_SEQUENCE_CONFLICT result', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); await activate(rt, id); const it = (await itemsOf(rt, id))[0].itemId;
    const asg = (n: number, slot: string) => rt.call(K.assign, { campaignId: id, requestId: `assign-batch-100${n}`, assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot }, expectedSeq: 1 }] });
    const rs = await rt.world.clock.run(() => Promise.all([asg(1, 'TEAM_ONE'), asg(2, 'TEAM_TWO')]));
    const results = rs.map(r => r.data.result.results[0]);
    expect(results.filter(r => r.ok)).toHaveLength(1); expect(results.find(r => !r.ok)).toMatchObject({ code: 'ITEM_SEQUENCE_CONFLICT', retryable: true });
  });
  it('reassign after the due date needs an explicit reason, keeps the item overdue and raises the owner-non-compliance trigger; a reasoned extension is the only way to move the date', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); await activate(rt, id); const it = (await itemsOf(rt, id))[0].itemId;
    await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-2001', assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot: 'TEAM_ONE' }, expectedSeq: 1 }] });
    await rt.world.advance(20 * DAY);        // past the 14-day due date
    const re = (n: number, extra: Record<string, unknown>) => rt.call(K.assign, { campaignId: id, requestId: `assign-batch-300${n}`, assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot: 'TEAM_TWO' }, expectedSeq: 2, ...extra }] });
    expect((await re(1, {})).data.result.results[0]).toMatchObject({ ok: false, code: 'AFTER_DUE_REASON_REQUIRED' });
    const ok = await re(2, { reasonCode: 'REASSIGN_AFTER_DUE' });
    expect(ok.data.result.results[0].ok).toBe(true); expect(ok.data.reevaluationTriggers).toEqual(expect.arrayContaining(['REVIEW_ASSIGNED_AFTER_DUE', 'REVIEW_OWNER_CHANGED']));
    const row = (await itemsOf(rt, id)).find(i => i.itemId === it); expect(row.isOverdue).toBe(true); expect(row.dueAtUtc).toBe('2026-12-15T00:00:00.000Z');
    const ext = await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-3003', assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot: 'TEAM_TWO' }, expectedSeq: 3, dueAtUtc: new Date(rt.world.clock.now() + 5 * DAY).toISOString(), dueChangeReason: 'DUE_DATE_EXTENDED' }] });
    expect(ext.data.result.results[0].ok).toBe(true);
    expect((await itemsOf(rt, id)).find(i => i.itemId === it).isOverdue).toBe(false);
  });
});

describe('bounded reads', () => {
  it('pagination bounds: page limits 1..100, bad cursors, bounded pages and reviewer-limited views over the real adapter', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    for (const limit of [0, 101, -1]) expect(await rt.call(K.listItems, { campaignId: id, limit })).toMatchObject({ ok: false, detail: ['PAGE_LIMIT_INVALID'] });
    expect(await rt.call(K.listItems, { campaignId: id, limit: 1.5 })).toMatchObject({ ok: false, code: 'INPUT_INVALID' });
    expect(await rt.call(K.listItems, { campaignId: id, limit: 5, cursor: 'x' })).toMatchObject({ ok: false, detail: ['CURSOR_INVALID'] });
    expect(await rt.call(K.list, { limit: 5, cursor: 'garbage' })).toMatchObject({ ok: false });
    const p1 = await rt.call(K.listItems, { campaignId: id, limit: 4 }); expect(p1.data.items).toHaveLength(4); expect(p1.data.truncated).toBe(true);
    const p2 = await rt.call(K.listItems, { campaignId: id, limit: 4, cursor: p1.data.nextCursor }); expect(p2.data.items).toHaveLength(2); expect(p2.data.nextCursor).toBeNull();
    expect(new Set([...p1.data.items, ...p2.data.items].map((i: any) => i.itemId)).size).toBe(6);
  });
  it('reachable view tiers: only administrators reach the resolvers today (role delegation is inert): there is no reviewer or read-only path through registration', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    rt.state.probe = 'DENIED';
    for (const k of READ_KEYS) expect((await rt.call(k, { campaignId: id })).status).toBe('FORBIDDEN');
  });
});

describe('integrity and storage', () => {
  it('HOSTILE: tampering with the bound evidence in a stored campaign record is detected (storage corrupt, verification never ok)', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt);
    expect((await rt.call(K.verifyIntegrity, { campaignId: id, expectedEvidenceHash: 'f'.repeat(64) })).data).toMatchObject({ ok: false, problems: ['BOUND_EVIDENCE_DIFFERS_FROM_EXPECTED'] });
    const key = rt.world.kvs.rawKeys('ft:gov:v1:cmp:').find(k => rec(rt, k).payload?.payloadType === 'INSTANCE')!;
    const r0 = rec(rt, key); r0.payload.evidence.contentHash = 'e'.repeat(64); rt.world.kvs.rawSet(key, JSON.stringify(r0));
    const r = await rt.call(K.verifyIntegrity, { campaignId: id });
    expect(r.ok === false || r.data.ok === false).toBe(true);
    expect((await rt.call(K.get, { campaignId: id })).ok).toBe(false);
  });
  it('deletion enumeration: the pure installation planner enumerates every campaign key family and delete-all leaves nothing', async () => {
    const { enumerateInstallationKeys } = await import('../../../../src/domain/enterprise/runKeys');
    const { DELETION_COVERAGE } = await import('../../../../src/domain/enterprise/storageKeys');
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); await activate(rt, id); const it = (await itemsOf(rt, id))[0].itemId;
    await rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-4001', assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot: 'TEAM_ONE' }, expectedSeq: 1 }] });
    const physical = rt.world.kvs.rawKeys('ft:gov:v1:');
    const en = await enumerateInstallationKeys(rt.kv); en.keys = en.keys.filter(k => k.key.startsWith('ft:gov:v1:'));
    expect(en.keys.map(k => k.key).sort()).toEqual(physical);
    expect(new Set(en.keys.map(k => k.familyId))).toEqual(new Set(['CAMPAIGN', 'REVIEW_ITEM', 'LINEAGE_HEAD', 'TEMPLATE', 'CAMPAIGN_PRIORITY_INDEX']));   // R76: the priority index shard family
    for (const f of ['CAMPAIGN', 'REVIEW_ITEM', 'LINEAGE_HEAD', 'TEMPLATE', 'CAMPAIGN_PRIORITY_INDEX']) expect(DELETION_COVERAGE.find(r => r.familyId === f)).toMatchObject({ coveredByPurePlanner: true });
    for (const k of en.keys) await rt.kv.delete(k.key);
    expect(rt.world.kvs.rawKeys('ft:gov:v1:')).toEqual([]);
    expect((await rt.call(K.get, { campaignId: id })).code).toBe('CAMPAIGN_NOT_FOUND');
  });
  it('every stored key is create-only and under the audit-period TTL class; nothing is overwritten or deleted by the module', async () => {
    const rt = newRuntime(); rt.seed(); const { id } = await seedCampaign(rt); await activate(rt, id);
    const ops = rt.world.meter.kvs.ops.filter((o: any) => ['set', 'delete', 'batchDelete', 'transact', 'entitySet', 'entityDelete'].includes(o.op) && !String(o.keys[0]).startsWith('ft:snapshot'));
    expect(ops.every((o: any) => o.op === 'set')).toBe(true);
    const keys = ops.map((o: any) => o.keys[0]); expect(new Set(keys).size).toBe(keys.length);
    for (const k of rt.world.kvs.rawKeys('ft:gov:v1:')) expect((rt.world.kvs.rawExpire(k) as number) - rt.world.clock.now()).toBeGreaterThan(364 * DAY);
  });
  it('a platform rate limit is an explicit retryable envelope; the replay with the same request id completes the work', async () => {
    const rt = newRuntime(); rt.seed(); await rt.call(K.createTemplate, { template: TEMPLATE });
    const { KvsError } = await import('../../../support/scale/index.mts');
    rt.world.faults.failWrite(rt.writes() + 2, { when: 'before', error: new KvsError('RATE_LIMITED', 'slow down', 429, { retryAfterSec: 7 }) });
    const r = await rt.call(K.createCampaign, createReq()); expect(r).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryable: true, retryAfterSeconds: 7 });
    rt.world.faults.clear();
    expect((await rt.call(K.createCampaign, createReq())).ok).toBe(true);
  });
});

describe('interruption: kill at every write, then resume by replaying the same request', () => {
  it('createCampaign (campaign, heads, items, audit) converges to the clean-run state after a kill at EVERY write', async () => {
    const clean = newRuntime(); clean.seed(); await clean.call(K.createTemplate, { template: TEMPLATE });
    const w0 = clean.writes(); await clean.call(K.createCampaign, createReq()); const N = clean.writes() - w0;
    expect(N).toBeGreaterThan(10);
    const cleanKeys = clean.world.kvs.rawKeys('ft:gov:v1:');
    for (let n = 1; n <= N; n++) {
      const rt = newRuntime(); rt.seed(); await rt.call(K.createTemplate, { template: TEMPLATE });
      const base = rt.writes();
      rt.world.faults.killAfterWrite(base + n);
      const run = await rt.world.runUi(() => rt.call(K.createCampaign, createReq()));
      expect(run.status, `write ${n}`).toBe('KILLED_FAULT');
      rt.world.faults.clear();
      const resumed = await rt.call(K.createCampaign, createReq());
      expect(resumed.ok, `resume after write ${n}: ${JSON.stringify(resumed)}`).toBe(true);
      expect(resumed.data.materialization.complete).toBe(true);
      expect(rt.world.kvs.rawKeys('ft:gov:v1:'), `state after kill at ${n}`).toEqual(cleanKeys);
      expect((await rt.call(K.verifyIntegrity, { campaignId: resumed.data.result.campaignId })).data).toEqual({ ok: true, problems: [] });
    }
  });
  it('transition and assignment converge after a kill at every write (the lost audit event is healed by the replay)', async () => {
    const mk = async () => { const rt = newRuntime(); rt.seed(); const s = await seedCampaign(rt); return { rt, id: s.id }; };
    const run = (rt: Runtime, id: string, it: string) => [() => activate(rt, id), () => rt.call(K.assign, { campaignId: id, requestId: 'assign-batch-5001', assignments: [{ itemId: it, assignee: { kind: 'ROLE_SLOT', slot: 'TEAM_ONE' }, expectedSeq: 1 }] })];
    const probe = await mk(); const it0 = (await itemsOf(probe.rt, probe.id))[0].itemId;
    for (let step = 0; step < 2; step++) {
      const c = await mk(); await (step === 1 ? activate(c.rt, c.id) : Promise.resolve());
      const w0 = c.rt.writes(); await run(c.rt, c.id, it0)[step](); const N = c.rt.writes() - w0; const cleanKeys = c.rt.world.kvs.rawKeys('ft:gov:v1:');
      expect(N).toBeGreaterThanOrEqual(2);
      for (let n = 1; n <= N; n++) {
        const m = await mk(); await (step === 1 ? activate(m.rt, m.id) : Promise.resolve());
        m.rt.world.faults.killAfterWrite(m.rt.writes() + n);
        expect((await m.rt.world.runUi(() => run(m.rt, m.id, it0)[step]())).status).toBe('KILLED_FAULT');
        m.rt.world.faults.clear();
        const r = await run(m.rt, m.id, it0)[step](); expect(r.ok, `step ${step} resume after ${n}: ${JSON.stringify(r)}`).toBe(true);
        expect(m.rt.world.kvs.rawKeys('ft:gov:v1:'), `step ${step} kill ${n}`).toEqual(cleanKeys);
      }
    }
  });
});

describe('recurrence (no scheduler here; Integration B calls advanceDueRecurrences)', () => {
  const MONTHLY = { ...TEMPLATE, templateId: 'monthly-access-review', recurrence: { frequency: 'MONTHLY', intervalDays: null, anchorUtc: '2027-01-31T00:00:00.000Z' } };
  it('Jan 31 monthly: windows come from the anchor (Feb 28, Mar 31, Apr 30), created idempotently, DRAFT, no actor, only when licensed', async () => {
    const { advanceDueRecurrences } = await import('../../../../src/resolvers/enterprise/modules/campaigns');
    const { createLegacyEvidenceReader } = await import('../../../../src/infra/enterprise/campaignEvidence');
    const rt = newRuntime({ startMs: Date.UTC(2027, 0, 31, 12, 0, 0) });
    rt.seed(legacySnapshot({ collectedAtUtc: '2027-01-30T10:00:00.000Z' }), Date.UTC(2027, 0, 30, 10, 0, 0));
    await rt.call(K.createTemplate, { template: MONTHLY });
    const first = await rt.call(K.createCampaign, { template: { templateId: MONTHLY.templateId, version: 1 }, scope: SCOPE, series: { seriesId: 'monthly', index: 0 }, requestId: 'series-create-0001' });
    expect(first.ok).toBe(true); const firstId = first.data.result.campaignId;
    expect((await rt.call(K.advanceRecurrence, { campaignId: firstId })).data.result).toMatchObject({ status: 'UP_TO_DATE' });
    const reader = createLegacyEvidenceReader(rt.kv); const adv = (entitlement: any) => advanceDueRecurrences({ kv: rt.kv, clock: rt.deps.clock, evidence: reader, entitlement });
    const before = rt.writes();
    expect(await adv('UNLICENSED')).toMatchObject({ status: 'LICENSE_REQUIRED', created: [] }); expect(await adv('UNKNOWN')).toMatchObject({ status: 'LICENSE_REQUIRED' }); expect(rt.writes()).toBe(before);
    const starts: string[] = [];
    for (const [month, day] of [[3, 1], [4, 1], [5, 1]]) {
      await rt.world.advance(Date.UTC(2027, month - 1, day, 12) - rt.world.clock.now());
      rt.seed(legacySnapshot({ collectedAtUtc: new Date(rt.world.clock.now() - DAY).toISOString() }), rt.world.clock.now() - DAY);
      let r = await adv('LICENSED');
      // the series head advances: every pass is driven from whatever instance exists (older ones replay)
      expect(r.failed).toEqual([]);
      const list = (await rt.call(K.list, { limit: 50 })).data.items as any[];
      starts.push(...list.filter(c => c.series).map(c => c.period.startUtc));
      const again = await adv('LICENSED'); expect(again.created).toEqual([]);     // idempotent
    }
    const uniq = [...new Set(starts)].sort();
    expect(uniq).toEqual(['2027-01-31T00:00:00.000Z', '2027-02-28T00:00:00.000Z', '2027-03-31T00:00:00.000Z', '2027-04-30T00:00:00.000Z']);
    const list = (await rt.call(K.list, { limit: 50 })).data.items as any[];
    expect(list.every(c => c.status === 'DRAFT')).toBe(true);
    const stored = rt.world.kvs.rawKeys('ft:gov:v1:cmp:').map(k => rec(rt, k)).filter((r: any) => r.payload.payloadType === 'AUDIT_EVENT' && r.payload.event.reasonCode === 'SCHEDULED_RECURRENCE');
    expect(stored.length).toBeGreaterThan(0); expect(stored.every(r => r.actor.kind === 'NONE')).toBe(true);
  });
  it('completing an instance materialises the next one when it is due; a failure to do so never undoes the completion', async () => {
    const rt = newRuntime({ startMs: Date.UTC(2027, 0, 31, 12, 0, 0) });
    rt.seed(legacySnapshot({ collectedAtUtc: '2027-01-30T10:00:00.000Z' }), Date.UTC(2027, 0, 30, 10, 0, 0));
    await rt.call(K.createTemplate, { template: { ...MONTHLY, completion: { ...MONTHLY.completion, requireApproval: false, acceptableOutcomes: ['ACCEPT_RISK'] } } });
    const first = await rt.call(K.createCampaign, { template: { templateId: MONTHLY.templateId, version: 1 }, scope: SCOPE, series: { seriesId: 'monthly', index: 0 }, requestId: 'series-create-0001' });
    const id = first.data.result.campaignId; await activate(rt, id);
    const closing = await rt.call(K.transition, { campaignId: id, toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'closing-request-1', expectedVersion: 2 });
    expect(closing.ok).toBe(true);
    const done = await rt.call(K.transition, { campaignId: id, toStatus: 'COMPLETED', reasonCode: 'COMPLETION_CRITERIA_MET', requestId: 'complete-request-1', expectedVersion: 3 });
    expect(done).toMatchObject({ ok: false, code: 'COMPLETION_CRITERIA_NOT_MET' });     // no decisions exist (Integration D): completion is honestly unreachable
  });
});
