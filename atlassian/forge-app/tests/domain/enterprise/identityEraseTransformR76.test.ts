/** R76F IDENT2: erasure through the real step/scan code with the transformation wired in: per-class states, escalation cells, v2 links, MIGRATION_PENDING, resurrection. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createCampaignService } from '../../../src/domain/enterprise/campaigns/service';
import { CampaignKvDouble } from '../../__mocks__/campaign-kv';
import { VERIFIER, TestClock, StubDecisions, adminCtx, reviewerCtx, fixtureClock, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, REV1, REV2, APP1 } from '../../__mocks__/campaign-fixtures';
import { toLegacyCampaign, toLegacyItem } from '../../support/legacyV1.mts';
import { attributionRig } from '../../support/attributionRig.mts';
import { eraseActorEverywhere, scanActorPopulation, scrubExlValue } from '../../../src/infra/enterprise/remediationActorErasure';
import { classStatesOf } from '../../../src/infra/enterprise/identityErasureService';
import { createActorLinkStore } from '../../../src/infra/enterprise/actorLinkStore';
import { InMemoryGovernanceStore } from '../../../src/domain/enterprise/decisions';
import { signRedaction } from '../../../src/domain/enterprise/signingPurpose';
import { ERASED_ACTOR_REF } from '../../../src/domain/enterprise/roleAssignments';
import { IDENTITY_RECORD_CLASSES, isCompleteState, ERASURE_STATES } from '../../../src/domain/enterprise/identityRecordClasses';
import { buildIdentityErasureReceipt } from '../../../src/domain/enterprise/deletionReceipt';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';

const SEED = '0c'.repeat(32);
const kvAdapter = (d: CampaignKvDouble): KvStore => ({
  async get(k) { return d.kv.get(k) ?? undefined; }, async set(k, v) { d.kv.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }, async delete(k) { d.kv.delete(k); },
  async list(prefix, cursor, limit) { const all = d.kv.listByPrefix(prefix).filter((k) => cursor === null || k > cursor); const keys = all.slice(0, limit); return { keys, nextCursor: all.length > limit ? keys[keys.length - 1] : null }; },
});
async function world() {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions(); fixtureClock.nowMs = () => clock.nowMs();
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true });
  const seed = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true, attribution: attributionRig('inst-legacy-seed').writer });   // R77: legacy v1 is no longer written; seed keyed, convert to the stored legacy shape
  await svc.createTemplate(adminCtx(), TEMPLATE); const descriptor = mkDescriptor();
  const c = await seed.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor, period: PERIOD, approvers: [APP1.ref as string], requestId: 'create-request-1' });
  const id = (c.data as any).campaignId as string; toLegacyCampaign(kv, id, [APP1.ref as string]);
  for (let i = 0; i < 50; i++) { const m = await svc.materializeItems(adminCtx(), id, descriptor, 25); if ((m.data as any).complete) break; }
  const page: any = await svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []); const itemId = page.data.items[0].itemId as string;
  await seed.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 }); toLegacyItem(kv, itemId, [REV1.ref as string]);
  const rig = attributionRig('inst-e'); const store = kvAdapter(kv);
  const deps = { store: new InMemoryGovernanceStore() as any, kv: store as any, links: createActorLinkStore(store), nowMs: 1_800_000_000_000,
    transform: { kv: store, ckv: kv, nowMs: () => 1_800_000_000_000, writer: rig.writer, signer: async () => (d: string) => signRedaction(d, rig.scopeDigest, SEED, 1) } };
  return { kv, svc, id, itemId, rig, store, deps, clock };
}

describe('erasure with the transformation wired in', () => {
  it('removes the hashed assignee reference, reports every class ERASED, and the chain still verifies', async () => {
    const w = await world();
    const before = await scanActorPopulation(w.deps); expect(before.byRef.get(REV1.ref as string)!.classes.REVIEW_ITEM_ASSIGNEE_V1).toBe(1);
    const rep = await eraseActorEverywhere(w.deps, { actorRef: REV1.ref as string }); expect(rep.lineagesTransformed).toBe(1); expect(rep.migrationPending).toBe(0);
    const after = await scanActorPopulation(w.deps); expect(after.byRef.get(REV1.ref as string)?.payloadReferences ?? 0).toBe(0); expect(after.pendingMigrations).toBe(0);
    const rows = classStatesOf(after.byRef.get(REV1.ref as string) ? (after.byRef.get(REV1.ref as string) as any) : { classes: {} }, 0);
    expect(rows.find((r) => r.classId === 'REVIEW_ITEM_ASSIGNEE_V1')).toMatchObject({ state: 'ERASED', complete: true });
    expect(rows.find((r) => r.classId === 'REMEDIATION_OWNER_SLOT')).toMatchObject({ state: 'NOT_ASSESSED', complete: null });
    expect((await w.svc.verifyCampaign(adminCtx(), w.id)).ok).toBe(true);
  });
  it('WITHOUT the transformation ports the hashed reference stays and the class is EXPORT_REDACTION: incomplete, and the receipt is never VERIFIED', async () => {
    const w = await world(); const { transform: _t, ...noXf } = w.deps;
    await eraseActorEverywhere(noXf, { actorRef: REV1.ref as string });
    const pop = await scanActorPopulation(noXf); const c = pop.byRef.get(REV1.ref as string)!;
    expect(c.payloadReferences).toBe(1);
    const rows = classStatesOf(c as any, 0); const row = rows.find((r) => r.classId === 'REVIEW_ITEM_ASSIGNEE_V1')!;
    expect(row).toMatchObject({ state: 'EXPORT_REDACTION', complete: false, remaining: 1 }); expect(isCompleteState(row.state as any)).toBe(false);
    const rc = buildIdentityErasureReceipt({ results: [], tally: {}, linksBefore: null, linksAfter: 0, recordsStillAttributedAfter: 0, nowMs: 1, classStates: rows });
    expect(rc.result).toBe('ERASURE_INCOMPLETE'); expect(rc.limitations).toContainEqual({ code: 'CLASS_NOT_ERASED', family: 'REVIEW_ITEM_ASSIGNEE_V1', count: 1 });
  });
  it('MIGRATION_PENDING: a crash mid-lineage is counted by the scan, a re-run converges, and the pending state is never success', async () => {
    const w = await world(); let armed = true;
    const crashing = { ...w.deps, transform: { ...w.deps.transform, afterStep: (s: string) => { if (armed && s === 'RECORD_WRITTEN') { armed = false; throw new Error('CRASH'); } } } };
    await expect(eraseActorEverywhere(crashing as any, { actorRef: REV1.ref as string })).rejects.toThrow('CRASH');
    const mid = await scanActorPopulation(w.deps); expect(mid.pendingMigrations).toBe(1);
    expect(classStatesOf(mid.byRef.get(REV1.ref as string) as any ?? { classes: {} }, mid.pendingMigrations).find((r) => r.classId === 'CAMPAIGN_APPROVERS_V1')!.complete).toBe(false);
    await eraseActorEverywhere(w.deps, { actorRef: REV1.ref as string });
    expect((await scanActorPopulation(w.deps)).pendingMigrations).toBe(0);
  });
  it('v2 link: erasure tombstones the link (no identity left), the person has no authority, and a replayed assignment request cannot re-attribute', async () => {
    const w = await world(); const svc = createCampaignService({ kv: w.kv, clock: w.clock, decisions: new StubDecisions(), verifier: VERIFIER, identityPersistence: true, attribution: w.rig.writer });
    const items: any = await svc.listItems(adminCtx(), w.id, { cursor: null, limit: 50 }, []); const other = items.data.items.find((i: any) => i.itemId !== w.itemId).itemId as string;
    expect((await svc.assignItem(adminCtx(), w.id, other, { requestId: 'assign-req-7', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 })).ok).toBe(true);
    const deps = { ...w.deps, kv: w.rig.kv as any, links: createActorLinkStore(w.rig.kv) };   // the v2 links live in the rig kv; records in the campaign kv through the transform ports
    const rep = await eraseActorEverywhere(deps as any, { actorRef: REV2.ref as string });
    expect(rep.linksRemoved).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify([...w.rig.kv.m.values()])).not.toContain(REV2.ref as string);
    const l: any = await svc.listItems(reviewerCtx(REV2), w.id, { cursor: null, limit: 50 }, []); expect(l.data.items.map((i: any) => i.itemId)).not.toContain(other);
    const replay = await svc.assignItem(adminCtx(), w.id, other, { requestId: 'assign-req-7', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 });
    expect(replay.ok).toBe(false);
    const again = await svc.assignItem(adminCtx(), w.id, other, { requestId: 'assign-req-8', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 2 });
    expect(again.ok).toBe(true);   // a NEW, consented assignment is a new slot and is not resurrection ...
    expect(Object.values(Object.fromEntries(w.rig.kv.m)).filter((v: any) => v && v.erased === true).length).toBeGreaterThanOrEqual(1);   // ... while the erased slot stays a tombstone
  });
  it('escalation cells are counted and scrubbed (previously missed); an erased escalator is no longer in the policy', async () => {
    const w = await world();
    w.kv.kv.set('ft:gov:v1:exl:pol:0000000001', JSON.stringify({ version: 1, authorisedBy: { kind: 'PSEUDONYM', ref: REV1.ref }, escalators: [REV1.ref, REV2.ref] }));
    w.kv.kv.set('ft:gov:v1:exl:esc:rec1', JSON.stringify({ escalatedBy: { kind: 'PSEUDONYM', ref: REV1.ref }, identityKey: 'k' }));
    const pre = await scanActorPopulation(w.deps); expect(pre.byRef.get(REV1.ref as string)!.escalations).toBe(2);
    await eraseActorEverywhere(w.deps, { actorRef: REV1.ref as string });
    const pol = JSON.parse(w.kv.kv.get('ft:gov:v1:exl:pol:0000000001') as string); expect(pol.authorisedBy.ref).toBe(ERASED_ACTOR_REF); expect(pol.escalators).toEqual([ERASED_ACTOR_REF, REV2.ref]);
    expect((await scanActorPopulation(w.deps)).byRef.get(REV1.ref as string)?.escalations ?? 0).toBe(0);
    expect(scrubExlValue({ escalatedBy: { kind: 'PSEUDONYM', ref: REV2.ref } }, REV1.ref as string).changed).toBe(0);   // negative control
  });
});

describe('vocabulary and inventory', () => {
  it('the five erasure states are closed and only ERASED / RETENTION_EXCEPTION are complete', () => {
    expect([...ERASURE_STATES]).toEqual(['DISPLAY_REDACTION', 'EXPORT_REDACTION', 'STORAGE_RESTRICTION', 'ERASED', 'RETENTION_EXCEPTION']);
    expect(ERASURE_STATES.filter((s) => isCompleteState(s))).toEqual(['ERASED', 'RETENTION_EXCEPTION']);
  });
  it('the human table lists every class id and every new family is registered', () => {
    const doc = readFileSync('docs/enterprise/IDENTITY_RECORD_CLASSES_R76.md', 'utf8');
    for (const c of IDENTITY_RECORD_CLASSES) expect(doc, c.id).toContain(c.id);
  });
});
