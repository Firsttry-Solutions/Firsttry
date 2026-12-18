/** R76F IDENT2: payload v2 for campaign approvers and item assignees: no pseudonym inside the hashed record, bound erasable links, dual-read, fail-closed resolution. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { createCampaignService } from '../../../../src/domain/enterprise/campaigns/service';
import { CampaignKvDouble } from '../../../__mocks__/campaign-kv';
import { VERIFIER, TestClock, StubDecisions, adminCtx, reviewerCtx, fixtureClock, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, ADMIN, REV1, REV2, APP1, T0_MS } from '../../../__mocks__/campaign-fixtures';
import { toLegacyCampaign } from '../../../support/legacyV1.mts';
import { attributionRig } from '../../../support/attributionRig.mts';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { resolveApprovers, resolveAssignee } from '../../../../src/domain/enterprise/campaigns/attributionView';
import { validateGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../../../src/domain/enterprise/campaigns/payloads';
import { ERASED_ACTOR_REF } from '../../../../src/domain/enterprise/roleAssignments';
import { tombstoneOf } from '../../../../src/domain/enterprise/attributionBinding';

const PSEUDO = /ap1_[0-9a-f]{16}/;
function mk(withWriter = true) {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions(); fixtureClock.nowMs = () => clock.nowMs();
  const rig = attributionRig();
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true, ...(withWriter ? { attribution: rig.writer } : {}) });
  return { kv, svc, rig, clock };
}
async function seed(w: ReturnType<typeof mk>) {
  await w.svc.createTemplate(adminCtx(), TEMPLATE);
  const descriptor = mkDescriptor();
  const c = await w.svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor, period: PERIOD, approvers: [APP1.ref as string], requestId: 'create-request-1' });
  if (!c.ok) throw new Error(c.code);
  const id = (c.data as any).campaignId as string;
  for (let i = 0; i < 50; i++) { const m = await w.svc.materializeItems(adminCtx(), id, descriptor, 25); if ((m.data as any).complete) break; }
  const page: any = await w.svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []);
  return { id, descriptor, itemId: page.data.items[0].itemId as string };
}
const stored = (w: ReturnType<typeof mk>, key: string) => w.kv.kv.get(key) as string;
const itemKeys = (w: ReturnType<typeof mk>) => w.kv.kv.listByPrefix('ft:gov:v1:rvw:');
const headRecord = (w: ReturnType<typeof mk>, text: string) => validateGovernanceRecord(JSON.parse(text), { payloadValidators: campaignPayloadValidators });

describe('v2 writes: the identity is outside the hashed bytes', () => {
  it('a campaign with an approver stores only a commitment; the link is sealed and resolves', async () => {
    const w = mk(); const { id } = await seed(w);
    const key = recordKey('CAMPAIGN', id); const text = stored(w, key);
    const payloadText = JSON.stringify(JSON.parse(text).payload); expect(payloadText).not.toMatch(PSEUDO); expect(text).not.toContain(APP1.ref as string);
    const rec = headRecord(w, text); expect(rec.ok).toBe(true);
    const p: any = (rec as any).value.payload; expect(p.attrVersion).toBe(2); expect(p.approvers).toBeUndefined(); expect(p.approverSlots[0].commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify([...w.rig.kv.m.values()])).toContain('"mac":"');
    const r = await resolveApprovers((rec as any).value, w.rig.writer); expect(r).toEqual({ refs: [APP1.ref], unresolved: 0, version: 2 });
    expect((await w.svc.verifyCampaign(adminCtx(), id) as any).data.ok).toBe(true);
  });
  it('an ACTOR assignment stores ACTOR_COMMITTED; consumers still see the assignee (authorisation, listing, progress)', async () => {
    const w = mk(); const { id, itemId } = await seed(w);
    const a = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    for (const k of itemKeys(w)) expect(stored(w, k)).not.toContain(REV1.ref as string);
    const mine: any = await w.svc.listItems(reviewerCtx(REV1), id, { cursor: null, limit: 50 }, []);
    expect(mine.ok).toBe(true); expect(mine.data.items.map((i: any) => i.itemId)).toContain(itemId);
    const other: any = await w.svc.listItems(reviewerCtx(REV2), id, { cursor: null, limit: 50 }, []);
    expect(other.data.items.map((i: any) => i.itemId)).not.toContain(itemId);
    const replay = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    expect(replay.ok && replay.replay).toBe(true);
  });
  it('separation of duties still sees a v2 approver: assigning the approver as reviewer is refused', async () => {
    const w = mk(); const { id, itemId } = await seed(w);
    const a = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-2', assignee: { kind: 'ACTOR', ref: APP1.ref as string }, expectedSeq: 1 });
    expect(a.ok).toBe(false); expect(a.code).toBe('ASSIGNEE_IS_CAMPAIGN_APPROVER');
  });
  it('fails CLOSED when the attribution store is unavailable: nothing written, the identity is never hashed instead', async () => {
    const w = mk(); const { id, itemId } = await seed(w);
    const before = itemKeys(w).length;
    w.rig.secrets.m.set('ft:gov:v1:bindsec:1', 'not-hex');   // corrupt root => BINDING_KEY_UNAVAILABLE
    const a = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-3', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 });
    expect(a.ok).toBe(false); expect(a.code).toBe('ATTRIBUTION_STORE_UNAVAILABLE'); expect(itemKeys(w).length).toBe(before);
  });
});

describe('erasure of the link: the assignee has no authority, the hashed record is untouched', () => {
  async function assigned() {
    const w = mk(); const s = await seed(w);
    await w.svc.assignItem(adminCtx(), s.id, s.itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    const key = itemKeys(w).find((k) => (JSON.parse(stored(w, k)) as any).payload.assignment !== null)!; return { w, ...s, key, hashBefore: (JSON.parse(stored(w, key)) as any).contentHash as string };
  }
  it('tombstone + key destruction: ATTRIBUTION_ERASED, record bytes unchanged, reviewer loses the item, nobody inherits it', async () => {
    const { w, id, itemId, key, hashBefore } = await assigned();
    const rec: any = headRecord(w, stored(w, key)); const rid = rec.value.recordId as string;
    const bytesBefore = stored(w, key);
    await w.rig.links.tombstone(rid, 'assignee'); expect(await w.rig.keys.destroy(REV1.ref as string)).toBe(true);
    expect(stored(w, key)).toBe(bytesBefore); expect((JSON.parse(stored(w, key)) as any).contentHash).toBe(hashBefore);
    expect((await resolveAssignee(rec.value, w.rig.writer))?.ref).toBe(ERASED_ACTOR_REF);
    const mine: any = await w.svc.listItems(reviewerCtx(REV1), id, { cursor: null, limit: 50 }, []);
    expect(mine.data.items.map((i: any) => i.itemId)).not.toContain(itemId);
    expect(JSON.stringify([...w.rig.kv.m.values()])).not.toContain(REV1.ref as string);   // no mapping left
    expect(w.rig.secrets.m.size).toBe(2);                                                  // the root and the (other) approver's salt: REV1's salt is gone
    // RESURRECTION: re-preparing the same slot after erasure is refused
    await expect(w.rig.writer.prepare({ recordId: rid, slotId: 'assignee', purpose: 'item-assignee' }, REV1.ref as string)).rejects.toThrow('LINK_ERASED');
  });
  it('SUBSTITUTION: a link rewritten to another person (or unsealed) never attributes', async () => {
    const { w, key } = await assigned();
    const rid = (headRecord(w, stored(w, key)) as any).value.recordId as string;
    const lk = `ft:gov:v1:actlink:${rid}.assignee`; const cur: any = w.rig.kv.m.get(lk);
    w.rig.kv.m.set(lk, { ...cur, actorRef: REV2.ref });
    const rec: any = headRecord(w, stored(w, key)).ok ? (headRecord(w, stored(w, key)) as any).value : null;
    expect((await resolveAssignee(rec, w.rig.writer))?.ref).toBe(ERASED_ACTOR_REF);
    w.rig.kv.m.set(lk, { ...cur, mac: null }); expect((await resolveAssignee(rec, w.rig.writer))?.ref).toBe(ERASED_ACTOR_REF);
    w.rig.kv.m.set(lk, cur); expect((await resolveAssignee(rec, w.rig.writer))?.ref).toBe(REV1.ref);   // negative control: the genuine link attributes
  });
  it('CROSS-RECORD: the same person\'s link copied to another item revision does not attribute', async () => {
    const { w, key, id, itemId } = await assigned();
    const rid = (headRecord(w, stored(w, key)) as any).value.recordId as string;
    const items: any = await w.svc.listItems(adminCtx(), id, { cursor: null, limit: 50 }, []);
    const other = items.data.items.find((i: any) => i.itemId !== itemId).itemId as string;
    await w.svc.assignItem(adminCtx(), id, other, { requestId: 'assign-req-9', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 });
    const key2 = itemKeys(w).find((k) => k !== key && (JSON.parse(stored(w, k)) as any).payload.assignment)!; const rid2 = (JSON.parse(stored(w, key2)) as any).recordId as string;
    w.rig.kv.m.set(`ft:gov:v1:actlink:${rid2}.assignee`, { ...(w.rig.kv.m.get(`ft:gov:v1:actlink:${rid}.assignee`) as object), recordId: rid2 });
    expect((await resolveAssignee((headRecord(w, stored(w, key2)) as any).value, w.rig.writer))?.ref).toBe(ERASED_ACTOR_REF);
  });
  it('a tombstone for another slot does not erase this one (UNVERIFIED, still fail closed)', async () => {
    const { w, key } = await assigned(); const rec: any = (headRecord(w, stored(w, key)) as any).value;
    w.rig.kv.m.set(`ft:gov:v1:actlink:${rec.recordId}.assignee`, tombstoneOf(rec.recordId, 'other'));
    expect((await resolveAssignee(rec, w.rig.writer))?.ref).toBe(ERASED_ACTOR_REF);
  });
});

describe('dual-read of v1 and revision of a v1 campaign', () => {
  it('a service WITH the writer reads a v1 campaign written without it, and a revision re-writes the approver as v2', async () => {
    const w1 = mk(true); const s = await seed(w1); toLegacyCampaign(w1.kv, s.id, [APP1.ref as string]);   // R77: v1 is no longer written; stored legacy shape via the test converter
    const kv = w1.kv; const rig = attributionRig();
    const svc = createCampaignService({ kv, clock: w1.clock, decisions: new StubDecisions(), verifier: VERIFIER, identityPersistence: true, attribution: rig.writer });
    const oldText = (kv.kv.get(recordKey('CAMPAIGN', s.id)) as string); expect(oldText).toContain(APP1.ref as string);   // v1: the hash covers the pseudonym
    expect((await svc.verifyCampaign(adminCtx(), s.id)).ok).toBe(true);
    const newer = mkDescriptor({ evidenceRef: { ...mkDescriptor().evidenceRef, contentHash: 'b'.repeat(64), snapshotId: 'sb', collectedAtUtc: new Date(T0_MS + 1000).toISOString() } } as any);
    const rev: any = await svc.reviseCampaignForNewEvidence(adminCtx(), s.id, { descriptor: newer, requestId: 'revise-request-1' });
    expect(rev.ok, JSON.stringify(rev)).toBe(true);
    const text2 = kv.kv.get(recordKey('CAMPAIGN', rev.data.campaignId)) as string;
    expect(JSON.stringify(JSON.parse(text2).payload)).not.toMatch(PSEUDO); expect(JSON.parse(text2).payload.attrVersion).toBe(2);
  });
});
