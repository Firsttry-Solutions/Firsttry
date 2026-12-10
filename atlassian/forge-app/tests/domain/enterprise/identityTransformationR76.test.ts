/** R76F IDENT2 C6.1/C6.2/C6.7: authorised, verifiable TRANSFORMATION + DISPOSITION of v1 campaign / review-item lineages; interrupted migration; tamper detection. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { createCampaignService } from '../../../src/domain/enterprise/campaigns/service';
import { CampaignKvDouble } from '../../__mocks__/campaign-kv';
import { VERIFIER, TestClock, StubDecisions, adminCtx, reviewerCtx, fixtureClock, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, REV1, REV2, APP1, ADMIN2 } from '../../__mocks__/campaign-fixtures';
import { toLegacyCampaign, toLegacyItem } from '../../support/legacyV1.mts';
import { attributionRig } from '../../support/attributionRig.mts';
import { transformLineage, lineageRootOf, readCertificate, type TransformPorts } from '../../../src/infra/enterprise/identityTransformationService';
import { verifyTransformedLineage, ORIGINAL_SIGNATURE_STATUS } from '../../../src/domain/enterprise/identityTransformation';
import { signRedaction, signWithPurpose } from '../../../src/domain/enterprise/signingPurpose';
import { validateGovernanceRecord, verifyLineage } from '../../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../../src/domain/enterprise/campaigns/payloads';
import { recordKey, lineageHeadKey } from '../../../src/domain/enterprise/storageKeys';
import { resolveApprovers } from '../../../src/domain/enterprise/campaigns/attributionView';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';

const SEED = '0b'.repeat(32); const REF = /ap1_[0-9a-f]{16}/;
const kvAdapter = (d: CampaignKvDouble): KvStore => ({
  async get(k) { return d.kv.get(k) ?? undefined; }, async set(k, v) { d.kv.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }, async delete(k) { d.kv.delete(k); },
  async list(prefix, cursor, limit) { const all = d.kv.listByPrefix(prefix).filter((k) => cursor === null || k > cursor); const keys = all.slice(0, limit); return { keys, nextCursor: all.length > limit ? keys[keys.length - 1] : null }; },
});
async function v1World() {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions(); fixtureClock.nowMs = () => clock.nowMs();
  const seed = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true, attribution: attributionRig('inst-legacy-seed').writer });   // R77: the product no longer writes v1; seed with the keyed writer, then convert to the stored legacy shape
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true });   // NO writer: reads legacy v1 records
  await seed.createTemplate(adminCtx(), TEMPLATE); const descriptor = mkDescriptor();
  const c = await seed.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor, period: PERIOD, approvers: [APP1.ref as string, ADMIN2.ref as string], requestId: 'create-request-1' });
  const id = (c.data as any).campaignId as string; toLegacyCampaign(kv, id, [APP1.ref as string, ADMIN2.ref as string]);
  for (let i = 0; i < 50; i++) { const m = await svc.materializeItems(adminCtx(), id, descriptor, 25); if ((m.data as any).complete) break; }
  const act = await svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-req-1', expectedVersion: 1 }); if (!act.ok) throw new Error(act.code);
  const page: any = await svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []); const itemId = page.data.items[0].itemId as string;
  const a1 = await seed.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 }); if (!a1.ok) throw new Error(a1.code);
  const a2 = await seed.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-2', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 2 }); if (!a2.ok) throw new Error(a2.code);
  toLegacyItem(kv, itemId, [REV1.ref as string, REV2.ref as string]);
  return { kv, svc, id, itemId, clock };
}
const readStored = (kv: CampaignKvDouble, key: string) => JSON.parse(kv.kv.get(key) as string);
const headRec = async (kv: CampaignKvDouble, kind: 'CAMPAIGN' | 'REVIEW_ITEM', root: string) => { const h = JSON.parse(kv.kv.get(lineageHeadKey(kind, root)) as string); return validateGovernanceRecord(readStored(kv, recordKey(kind, h.recordId)), { payloadValidators: campaignPayloadValidators }); };
function ports(w: { kv: CampaignKvDouble }, over: Partial<TransformPorts> = {}, rig = attributionRig('inst-x')): { p: TransformPorts; rig: ReturnType<typeof attributionRig> } {
  return { rig, p: { kv: kvAdapter(w.kv), ckv: w.kv, nowMs: () => Date.parse('2026-12-08T00:00:00.000Z'), writer: rig.writer, signer: async () => (d: string) => signRedaction(d, rig.scopeDigest, SEED, 1), ...over } };
}
const lineageTexts = (kv: CampaignKvDouble, prefix: string) => kv.kv.listByPrefix(prefix).map((k) => [k, kv.kv.get(k) as string] as const);

describe('item lineage: erase the first assignee, keep the second', () => {
  it('rewrites only what must change, rebuilds the chain, certifies, disposes the original and keeps the second person attributed', async () => {
    const w = await v1World(); const { p, rig } = ports(w);
    const head: any = await headRec(w.kv, 'REVIEW_ITEM', w.itemId); expect(head.ok).toBe(true);
    const before = lineageTexts(w.kv, 'ft:gov:v1:rvw:').filter(([k]) => k.includes(w.itemId.slice(4, 10)) || true);
    expect(JSON.stringify(before)).toContain(REV1.ref as string);
    const r = await transformLineage(p, head.value, REV1.ref as string);
    expect(r).toMatchObject({ status: 'TRANSFORMED', recordsRewritten: 2 });
    // DISPOSITION: the erased person's pseudonym is in no record payload and no certificate
    const afterAll = [...w.kv.kv.listByPrefix('ft:gov:v1:rvw:'), ...w.kv.kv.listByPrefix('ft:gov:v1:rdx:')].map((k) => JSON.parse(w.kv.kv.get(k) as string));
    expect(JSON.stringify(afterAll.map((x) => x.payload ?? x))).not.toContain(REV1.ref as string);
    // chain: lineage valid, head moved, second person still attributed through a sealed v2 link
    const newHead: any = await headRec(w.kv, 'REVIEW_ITEM', w.itemId); expect(newHead.ok).toBe(true);
    const chain = ['rvw'].flatMap(() => w.kv.kv.listByPrefix('ft:gov:v1:rvw:').map((k) => readStored(w.kv, k))).filter((x) => x.payload.rootRecordId === head.value.payload.rootRecordId);
    expect(verifyLineage(chain, { payloadValidators: campaignPayloadValidators })).toEqual({ ok: true, problems: [] });
    const lst: any = await w.svc.listItems(reviewerCtx(REV2), w.id, { cursor: null, limit: 50 }, []);   // service WITHOUT writer cannot resolve v2: fails closed for REV2
    expect(lst.data.items.map((i: any) => i.itemId)).not.toContain(w.itemId);
    const svc2 = createCampaignService({ kv: w.kv, clock: w.clock, decisions: new StubDecisions(), verifier: VERIFIER, identityPersistence: true, attribution: rig.writer });
    const l2: any = await svc2.listItems(reviewerCtx(REV2), w.id, { cursor: null, limit: 50 }, []); expect(l2.data.items.map((i: any) => i.itemId)).toContain(w.itemId);
    const l1: any = await svc2.listItems(reviewerCtx(REV1), w.id, { cursor: null, limit: 50 }, []); expect(l1.data.items.map((i: any) => i.itemId)).not.toContain(w.itemId);
    // provenance + certificate
    const cert = await readCertificate(p.kv, head.value.payload.rootRecordId) as any;
    expect(cert).toMatchObject({ state: 'COMPLETE', disposition: 'ORIGINAL_OVERWRITTEN_IN_PLACE', provenance: 'TRANSFORMED_AFTER_ERASURE' });
    expect(cert.entries).toHaveLength(2); for (const e of cert.entries) expect(e.transformedFrom.originalSignatureStatus).toBe(ORIGINAL_SIGNATURE_STATUS);
    const v = verifyTransformedLineage(chain, cert, rig.scopeDigest);
    expect(v).toMatchObject({ provenance: 'TRANSFORMED_AFTER_ERASURE', ok: true, signature: 'SYSTEM_SIGNATURE_VALID', keyProvenance: 'UNVERIFIED_KEY_PROVENANCE', originalSignatureStatus: ORIGINAL_SIGNATURE_STATUS });
    // idempotent
    expect(await transformLineage(p, newHead.value, REV1.ref as string)).toEqual({ status: 'NOOP' });
  });
  it('TAMPER: an edited transformed record, a swapped certificate entry, a foreign-purpose or foreign-scope signature are all detected', async () => {
    const w = await v1World(); const { p, rig } = ports(w); const head: any = await headRec(w.kv, 'REVIEW_ITEM', w.itemId);
    await transformLineage(p, head.value, REV1.ref as string);
    const root = head.value.payload.rootRecordId as string;
    const chain = () => w.kv.kv.listByPrefix('ft:gov:v1:rvw:').map((k) => readStored(w.kv, k)).filter((x) => x.payload.rootRecordId === root);
    const cert: any = await readCertificate(p.kv, root);
    expect(verifyTransformedLineage(chain(), cert, rig.scopeDigest).ok).toBe(true);
    const edited = chain().map((r) => r.payload.transformedFrom ? { ...r, payload: { ...r.payload, seq: r.payload.seq + 0, reviewable: !r.payload.reviewable } } : r);
    expect(verifyTransformedLineage(edited, cert, rig.scopeDigest).ok).toBe(false);
    const swapped = { ...cert, entries: cert.entries.map((e: any) => ({ ...e, transformedFrom: { ...e.transformedFrom, originalContentSha256: 'e'.repeat(64) } })) };
    expect(verifyTransformedLineage(chain(), swapped, rig.scopeDigest).problems).toContain('CERTIFICATE_DIGEST_MISMATCH');
    const wrongPurpose = { ...cert, signature: signWithPurpose('receipt-v1', { formatVersion: 1, scopeDigest: rig.scopeDigest, contentDigest: cert.certificateDigest }, SEED, 1) };
    expect(verifyTransformedLineage(chain(), wrongPurpose, rig.scopeDigest).problems).toContain('SIGNATURE:SIGNATURE_PURPOSE_MISMATCH');
    expect(verifyTransformedLineage(chain(), cert, attributionRig('inst-other').scopeDigest).signature).toBe('SYSTEM_SIGNATURE_INVALID');
    expect(verifyTransformedLineage(chain(), null, rig.scopeDigest).problems).toContain('CERTIFICATE_MISSING');
    // a transformed record is never presented as an authenticated original
    expect(verifyTransformedLineage(chain(), cert, rig.scopeDigest).originalSignatureStatus).toBe('NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT');
  });
  it('INTERRUPTION after each step: MIGRATION_PENDING (certificate PENDING, never success), reads fail closed, a resume converges to the SAME bytes as an uninterrupted run', async () => {
    const control = await v1World(); { const { p } = ports(control); await transformLineage(p, (await headRec(control.kv, 'REVIEW_ITEM', control.itemId) as any).value, REV1.ref as string); }
    const ctlBytes = Object.fromEntries(lineageTexts(control.kv, 'ft:gov:v1:rvw:'));
    for (const step of ['CERT_PENDING', 'RECORD_WRITTEN', 'HEAD_MOVED', 'LINKS_SEALED'] as const) {
      const w = await v1World(); const rig = attributionRig('inst-x'); const any = (await headRec(w.kv, 'REVIEW_ITEM', w.itemId) as any).value;
      let armed = true; const { p } = ports(w, { afterStep: (s) => { if (armed && s === step) { armed = false; throw new Error('CRASH'); } } }, rig);
      await expect(transformLineage(p, any, REV1.ref as string)).rejects.toThrow('CRASH');
      const cert = await readCertificate(p.kv, any.payload.rootRecordId) as any; expect(cert.state).toBe('PENDING');
      const again = await transformLineage({ ...p, afterStep: undefined }, any, REV1.ref as string);
      expect(again.status, step).toBe('TRANSFORMED');
      expect(((await readCertificate(p.kv, any.payload.rootRecordId)) as any).state).toBe('COMPLETE');
      expect(Object.fromEntries(lineageTexts(w.kv, 'ft:gov:v1:rvw:'))).toEqual(ctlBytes);
    }
  });
  it('NO SIGNING KEY or NO ATTRIBUTION STORE (with a kept person): MIGRATION_PENDING, nothing changed byte for byte', async () => {
    const w = await v1World(); const any = (await headRec(w.kv, 'REVIEW_ITEM', w.itemId) as any).value; const snap = JSON.stringify(lineageTexts(w.kv, 'ft:gov:v1:'));
    expect(await transformLineage(ports(w, { signer: async () => null }).p, any, REV1.ref as string)).toMatchObject({ status: 'MIGRATION_PENDING', code: 'SIGNING_KEY_UNAVAILABLE', nextAction: 'CONFIGURE_SIGNING_KEY' });
    expect(await transformLineage(ports(w, { writer: null }).p, any, REV1.ref as string)).toMatchObject({ status: 'MIGRATION_PENDING', code: 'ATTRIBUTION_STORE_UNAVAILABLE' });
    expect(JSON.stringify(lineageTexts(w.kv, 'ft:gov:v1:'))).toBe(snap);
  });
  it('erasing EVERYONE (target null) needs no attribution store: every slot is erased and nothing remains', async () => {
    const w = await v1World(); const any = (await headRec(w.kv, 'REVIEW_ITEM', w.itemId) as any).value;
    expect(await transformLineage(ports(w, { writer: null }).p, any, null)).toMatchObject({ status: 'TRANSFORMED' });
    expect(JSON.stringify(w.kv.kv.listByPrefix('ft:gov:v1:rvw:').map((k) => readStored(w.kv, k).payload))).not.toMatch(REF);
  });
});

describe('campaign lineage: the approver list and the creation fingerprint', () => {
  it('erasing one approver of two re-commits the other in EVERY version; immutable core and lineage stay consistent; the fingerprint carries no pseudonym', async () => {
    const w = await v1World(); const { p, rig } = ports(w);
    const any: any = (await headRec(w.kv, 'CAMPAIGN', w.id) as any).value;
    const r = await transformLineage(p, any, APP1.ref as string); expect(r).toMatchObject({ status: 'TRANSFORMED', recordsRewritten: 2 });
    const versions = w.kv.kv.listByPrefix('ft:gov:v1:cmp:').map((k) => readStored(w.kv, k)).filter((x) => x.payload.payloadType === 'INSTANCE');
    expect(versions).toHaveLength(2); for (const v of versions) { expect(JSON.stringify(v.payload)).not.toMatch(REF); expect(v.payload.attrVersion).toBe(2); expect(v.payload.approverSlots.filter((s: any) => s.commitment === null)).toHaveLength(1); }
    const svc2 = createCampaignService({ kv: w.kv, clock: w.clock, decisions: new StubDecisions(), verifier: VERIFIER, identityPersistence: true, attribution: rig.writer });
    expect((await svc2.verifyCampaign(adminCtx(), w.id)).ok).toBe(true);
    const head: any = (await headRec(w.kv, 'CAMPAIGN', w.id) as any).value;
    expect((await resolveApprovers(head, rig.writer)).refs).toEqual([ADMIN2.ref]);
    expect((await svc2.getCampaign(adminCtx(), w.id)).ok).toBe(true);
    // RESURRECTION: replaying the ORIGINAL create request (same request id, same approvers) is a conflict, not a re-creation
    const replay = await svc2.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), period: PERIOD, approvers: [APP1.ref as string, ADMIN2.ref as string], requestId: 'create-request-1' });
    expect(replay.ok).toBe(false); expect(replay.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const cert = await readCertificate(p.kv, w.id) as any; expect(JSON.stringify(cert)).not.toMatch(REF);
    expect(verifyTransformedLineage(versions, cert, rig.scopeDigest).ok).toBe(true);
  });
  it('lineageRootOf ignores templates and audit records', async () => {
    const w = await v1World();
    for (const k of w.kv.kv.listByPrefix('ft:gov:v1:tpl:')) expect(lineageRootOf(validateGovernanceRecord(readStored(w.kv, k), { payloadValidators: campaignPayloadValidators }).value as any)).toBeNull();
  });
});
