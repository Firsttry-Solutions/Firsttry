/** R77 FPRINT: no keyed attribution provider => no unkeyed fingerprint / hashed identity is ever produced or stored. Typed refusal, legacy v1 stays readable and is labelled. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { createCampaignService } from '../../../../src/domain/enterprise/campaigns/service';
import { buildCampaignV1 } from '../../../../src/domain/enterprise/campaigns/payloads';
import { resolveApprovers } from '../../../../src/domain/enterprise/campaigns/attributionView';
import { CampaignKvDouble } from '../../../__mocks__/campaign-kv';
import { VERIFIER, TestClock, StubDecisions, adminCtx, fixtureClock, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, REV1, REV2, APP1 } from '../../../__mocks__/campaign-fixtures';
import { attributionRig } from '../../../support/attributionRig.mts';
import { toLegacyCampaign, toLegacyItem } from '../../../support/legacyV1.mts';

const PSEUDO = /ap1_[0-9a-f]{16}/;
type Over = { identity?: boolean; writer?: 'ok' | 'none' | 'throws' };
function mk(o: Over = {}) {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions(); fixtureClock.nowMs = () => clock.nowMs();
  const rig = attributionRig();
  const throwing = { ...rig.writer, prepare: async () => { throw new Error('KEY_PROVIDER_DOWN'); } } as typeof rig.writer;
  const writer = (o.writer ?? 'ok') === 'ok' ? rig.writer : o.writer === 'throws' ? throwing : undefined;
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: o.identity ?? true, ...(writer ? { attribution: writer } : {}) });
  return { kv, svc, rig, clock };
}
const create = (w: ReturnType<typeof mk>, approvers: string[], n = 1) => w.svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor: mkDescriptor(), period: PERIOD, approvers, requestId: `create-request-${n}` });
const allText = (w: ReturnType<typeof mk>) => [...w.kv.kv.listByPrefix('')].map((k) => w.kv.kv.get(k) as string).join('\n');
const campaignKeys = (w: ReturnType<typeof mk>) => w.kv.kv.listByPrefix('ft:gov:v1:cmp:');

describe('R77 campaign creation: keyed provider unavailable', () => {
  for (const mode of ['none', 'throws'] as const) {
    it(`HOSTILE: provider ${mode} + named approvers => typed ATTRIBUTION_STORE_UNAVAILABLE, nothing stored, no unkeyed fingerprint`, async () => {
      const w = mk({ writer: mode }); await w.svc.createTemplate(adminCtx(), TEMPLATE);
      const r: any = await create(w, [APP1.ref as string]);
      expect(r.ok).toBe(false); expect(r.code).toBe('ATTRIBUTION_STORE_UNAVAILABLE'); expect(r.data).toBeUndefined();
      expect(campaignKeys(w)).toHaveLength(0);
      const text = allText(w); expect(text).not.toContain(APP1.ref as string); expect(text).not.toContain('creationFingerprint');
      expect(r.audit[0]).toMatchObject({ outcome: 'FAILED' });
    });
  }
  it('the pure builder refuses a pseudonym list without keyed slots (no unkeyed fingerprint can be built)', () => {
    const r: any = buildCampaignV1({ approvers: [APP1.ref as string], campaignKey: 'k', revision: 1 } as any);
    expect(r.ok).toBe(false); expect(r.errors).toEqual(['LEGACY_UNKEYED_APPROVERS_NOT_GENERATED']);
  });
  it('identity-independent creation still works without a provider: no approvers, no person reference, labelled NO_PERSON_REFERENCES', async () => {
    const w = mk({ writer: 'none' }); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const r: any = await create(w, []); expect(r.ok).toBe(true);
    const c: any = await w.svc.getCampaign(adminCtx(), r.data.campaignId); expect(c.data.attributionGuarantee).toBe('NO_PERSON_REFERENCES');
    expect(allText(w)).not.toContain(APP1.ref as string);
  });
  it('identity persistence OFF: approvers refused (IDENTITY_PERSISTENCE_NOT_APPROVED), person assignment refused, role-slot assignment (identity-independent) works', async () => {
    const w = mk({ identity: false }); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const bad: any = await create(w, [APP1.ref as string]); expect(bad.ok).toBe(false); expect(bad.code).toBe('IDENTITY_PERSISTENCE_NOT_APPROVED'); expect(campaignKeys(w)).toHaveLength(0);
    const ok: any = await create(w, [], 2); expect(ok.ok).toBe(true); const id = ok.data.campaignId as string; const d = mkDescriptor();
    for (let i = 0; i < 50; i++) { const m: any = await w.svc.materializeItems(adminCtx(), id, d, 25); if (m.data.complete) break; }
    const page: any = await w.svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []); const itemId = page.data.items[0].itemId as string;
    const person: any = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    expect(person.ok).toBe(false);
    const slot: any = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-2', assignee: { kind: 'ROLE_SLOT', ref: 'SECURITY_LEAD' }, expectedSeq: 1 });
    expect(slot.ok).toBe(true); expect(allText(w)).not.toMatch(PSEUDO);
  });
});

describe('R77 item assignment: keyed provider unavailable', () => {
  it('HOSTILE: person assignment without a provider is refused (no hashed identity), role slot still works', async () => {
    const w = mk({ writer: 'none' }); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const c: any = await create(w, []); const id = c.data.campaignId as string; const d = mkDescriptor();
    for (let i = 0; i < 50; i++) { const m: any = await w.svc.materializeItems(adminCtx(), id, d, 25); if (m.data.complete) break; }
    const page: any = await w.svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []); const itemId = page.data.items[0].itemId as string;
    const before = w.kv.kv.listByPrefix('ft:gov:v1:rvw:').length;
    const a: any = await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV1.ref as string }, expectedSeq: 1 });
    expect(a.ok).toBe(false); expect(a.code).toBe('ATTRIBUTION_STORE_UNAVAILABLE'); expect(w.kv.kv.listByPrefix('ft:gov:v1:rvw:').length).toBe(before);
    expect(allText(w)).not.toContain(REV1.ref as string);
    expect(((await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-2', assignee: { kind: 'ROLE_SLOT', ref: 'SECURITY_LEAD' }, expectedSeq: 1 })) as any).ok).toBe(true);
  });
});

describe('R77 legacy v1 records: still readable, labelled weaker, never newly generated', () => {
  it('a stored v1 campaign reads with its approvers, is labelled LEGACY_UNKEYED_V1, and a keyed one is KEYED_COMMITMENT_V2', async () => {
    const w = mk(); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const c: any = await create(w, [APP1.ref as string]); const id = c.data.campaignId as string;
    expect(((await w.svc.getCampaign(adminCtx(), id)) as any).data.attributionGuarantee).toBe('KEYED_COMMITMENT_V2');
    const legacy = toLegacyCampaign(w.kv, id, [APP1.ref as string]);
    const dto: any = await w.svc.getCampaign(adminCtx(), id); expect(dto.ok).toBe(true); expect(dto.data.attributionGuarantee).toBe('LEGACY_UNKEYED_V1');
    expect((await resolveApprovers(legacy, null))).toMatchObject({ refs: [APP1.ref], version: 1 });
    // the legacy shape is only reachable through the test converter; a keyed provider outage afterwards still never writes a v1 successor
    const w2 = mk({ writer: 'none' }); await w2.svc.createTemplate(adminCtx(), TEMPLATE);
    expect(((await create(w2, [APP1.ref as string])) as any).ok).toBe(false);
  });
  it('a stored v1 item assignment stays readable (ACTOR) while the provider is unavailable', async () => {
    const w = mk(); await w.svc.createTemplate(adminCtx(), TEMPLATE);
    const c: any = await create(w, []); const id = c.data.campaignId as string; const d = mkDescriptor();
    for (let i = 0; i < 50; i++) { const m: any = await w.svc.materializeItems(adminCtx(), id, d, 25); if (m.data.complete) break; }
    const page: any = await w.svc.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []); const itemId = page.data.items[0].itemId as string;
    expect(((await w.svc.assignItem(adminCtx(), id, itemId, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: REV2.ref as string }, expectedSeq: 1 })) as any).ok).toBe(true);
    toLegacyItem(w.kv, itemId, [REV2.ref as string]);
    const noProvider = createCampaignService({ kv: w.kv, clock: w.clock, decisions: new StubDecisions(), verifier: VERIFIER, identityPersistence: true });
    const who: any = await noProvider.listItems(adminCtx(), id, { cursor: null, limit: 5 }, []);
    expect(who.ok).toBe(true); expect(JSON.stringify(who.data.items)).toContain(REV2.ref as string);
  });
});
