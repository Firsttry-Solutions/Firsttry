/** Lane 3A: Lane 3B / Lane 4 contract helpers, payload validators (hostile shapes) and audit event determinism. */
import { viewItemRecord } from '../../../../src/domain/enterprise/campaigns/attributionView';
import { describe, it, expect } from 'vitest';
import { newWorld, seedCampaign, adminCtx, reviewerCtx, approverCtx, ADMIN, REV1, REV2, APP1, mkDescriptor, legacyRef, TEMPLATE, DAY, type World } from '../../../__mocks__/campaign-fixtures';
import { checkDecisionTarget, reviewerMayActOnItem, reviewItemRefOf, CAMPAIGN_CONTRACT_VERSION } from '../../../../src/domain/enterprise/campaigns/contracts';
import { campaignPayloadValidators, buildTemplateRecord, campaignPayloadOf, itemPayloadOf } from '../../../../src/domain/enterprise/campaigns/payloads';
import { createGovernanceRecord, validateGovernanceRecord, type GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { makeAuditEvent } from '../../../../src/domain/enterprise/campaigns/audit';
import { lineageHeadKey, recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';

const rec = (w: World, kind: 'CAMPAIGN' | 'REVIEW_ITEM', root: string): GovernanceRecord => {
  const head = JSON.parse(w.kv.kv.get(lineageHeadKey(kind, root)) as string);
  return validateGovernanceRecord(JSON.parse(w.kv.kv.get(recordKey(kind, head.recordId)) as string), { payloadValidators: campaignPayloadValidators }).value!;
};
async function ready() {
  const w = newWorld(); const s = await seedCampaign(w);
  const list: any = await w.svc.listItems(adminCtx(), s.id, { cursor: null, limit: 100 });
  const itemId: string = list.data.items[0].itemId;
  return { w, s, itemId };
}
const act = (w: World, id: string) => w.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-req-1', expectedVersion: 1 });
const assign = (w: World, id: string, item: string, who = REV1.ref as string) => w.svc.assignItem(adminCtx(), id, item, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: who }, expectedSeq: 1 });

describe('decision link contract for Lane 3B', () => {
  it('exposes a versioned contract and a stable item reference (record ids and hashes only)', async () => {
    const { w, s, itemId } = await ready();
    expect(CAMPAIGN_CONTRACT_VERSION).toBe('1.0.0');
    const ref = reviewItemRefOf(rec(w, 'REVIEW_ITEM', itemId));
    expect(ref).toMatchObject({ recordId: itemId, campaignId: s.id, evidenceContentHash: 'a'.repeat(64) });
    expect(Object.keys(ref).sort()).toEqual(['campaignId', 'evidenceContentHash', 'itemKey', 'itemType', 'projectId', 'recordId']);
  });
  it('accepts a decision only for an assigned reviewable item of an ACTIVE or CLOSING campaign bound to the same evidence', async () => {
    const { w, s, itemId } = await ready();
    const link = { itemRecordId: itemId, campaignId: s.id, evidenceContentHash: 'a'.repeat(64) };
    expect(checkDecisionTarget(link, rec(w, 'CAMPAIGN', s.id), rec(w, 'REVIEW_ITEM', itemId))).toEqual({ ok: false, code: 'CAMPAIGN_NOT_ACCEPTING_DECISIONS' });
    await act(w, s.id);
    expect(checkDecisionTarget(link, rec(w, 'CAMPAIGN', s.id), rec(w, 'REVIEW_ITEM', itemId))).toEqual({ ok: false, code: 'ITEM_NOT_ASSIGNED' });
    await assign(w, s.id, itemId);
    expect(checkDecisionTarget(link, rec(w, 'CAMPAIGN', s.id), rec(w, 'REVIEW_ITEM', itemId))).toEqual({ ok: true });
  });
  it('HOSTILE: a decision cannot be linked to different evidence, another item, another campaign or malformed links', async () => {
    const { w, s, itemId } = await ready(); await act(w, s.id); await assign(w, s.id, itemId);
    const c = rec(w, 'CAMPAIGN', s.id), i = rec(w, 'REVIEW_ITEM', itemId);
    const good = { itemRecordId: itemId, campaignId: s.id, evidenceContentHash: 'a'.repeat(64) };
    expect(checkDecisionTarget({ ...good, evidenceContentHash: 'b'.repeat(64) }, c, i)).toEqual({ ok: false, code: 'DECISION_EVIDENCE_NOT_THE_BOUND_EVIDENCE' });
    expect(checkDecisionTarget({ ...good, itemRecordId: 'rvw_' + '9'.repeat(32) }, c, i)).toEqual({ ok: false, code: 'DECISION_LINK_ITEM_MISMATCH' });
    expect(checkDecisionTarget({ ...good, campaignId: 'cmp_' + '9'.repeat(32) }, c, i)).toEqual({ ok: false, code: 'ITEM_NOT_IN_CAMPAIGN' });
    for (const bad of [null, {}, { ...good, evidenceContentHash: 'xyz' }, { ...good, itemRecordId: 5 }]) expect(checkDecisionTarget(bad as any, c, i)).toEqual({ ok: false, code: 'DECISION_LINK_INVALID' });
  });
  it('refuses decisions on NOT_REVIEWABLE items and after the campaign closed', async () => {
    const w = newWorld(); const s = await seedCampaign(w, { descriptor: mkDescriptor({ evidenceRef: legacyRef() }) });
    const items: any = await w.svc.listItems(adminCtx(), s.id, { cursor: null, limit: 1 }); const id = items.data.items[0].itemId;
    await w.svc.transitionCampaign(adminCtx(), s.id, { toStatus: 'CANCELLED', reasonCode: 'CANCELLED_BY_ADMIN', requestId: 'cancel-req-001', expectedVersion: 1 });
    const link = { itemRecordId: id, campaignId: s.id, evidenceContentHash: 'a'.repeat(64) };
    expect(checkDecisionTarget(link, rec(w, 'CAMPAIGN', s.id), rec(w, 'REVIEW_ITEM', id))).toEqual({ ok: false, code: 'CAMPAIGN_NOT_ACCEPTING_DECISIONS' });
  });
  it('only the assignee (or role-slot holder) with the REVIEWER role may act as reviewer; administrators and approvers do not by role alone', async () => {
    const { w, s, itemId } = await ready(); await act(w, s.id); await assign(w, s.id, itemId);
    const i = await viewItemRecord(rec(w, 'REVIEW_ITEM', itemId), w.rig.writer);   // R77: the stored assignee is a keyed commitment; the resolved view carries the pseudonym
    expect(reviewerMayActOnItem(reviewerCtx(REV1), i)).toBe(true);
    expect(reviewerMayActOnItem(reviewerCtx(REV2), i)).toBe(false);
    expect(reviewerMayActOnItem(adminCtx(ADMIN), i)).toBe(false);
    expect(reviewerMayActOnItem(approverCtx(), i)).toBe(false);
    expect(reviewerMayActOnItem({ ...reviewerCtx(REV1), roles: ['READ_ONLY'] }, i)).toBe(false);
    expect(reviewerMayActOnItem(null as any, i)).toBe(false);
    const unassigned = rec(w, 'REVIEW_ITEM', (await w.svc.listItems(adminCtx(), s.id, { cursor: null, limit: 100 }) as any).data.items[1].itemId);
    expect(reviewerMayActOnItem(reviewerCtx(REV1), unassigned)).toBe(false);
  });
  it('the approvers of a campaign are recorded as keyed commitments only (R77: never the pseudonym list)', async () => {
    const { w, s } = await ready();
    const p: any = campaignPayloadOf(rec(w, 'CAMPAIGN', s.id)); expect(p.approvers).toBeUndefined(); expect(p.approverSlots).toHaveLength(1); expect(JSON.stringify(p)).not.toContain(APP1.ref as string);
  });
});

describe('payload validators (hostile shapes)', () => {
  const base = async () => { const { w, s, itemId } = await ready(); return { c: rec(w, 'CAMPAIGN', s.id), i: rec(w, 'REVIEW_ITEM', itemId) }; };
  const remake = (r: GovernanceRecord, mut: (p: any) => void) => { const p = JSON.parse(JSON.stringify(r.payload)); mut(p); return createGovernanceRecord({ kind: r.kind, idempotencyKey: r.idempotencyKey, createdAtUtc: r.createdAtUtc, actor: r.actor, payload: p, supersedes: r.supersedes }, { payloadValidators: campaignPayloadValidators }); };
  it('accepts the records the builders produce', async () => { const { c, i } = await base(); expect(remake(c, () => undefined).ok).toBe(true); expect(remake(i, () => undefined).ok).toBe(true); });
  it.each([
    ['unknown field on the campaign', (p: any) => { p.extra = 1; }], ['item count mismatch', (p: any) => { p.scopeResolution.itemCount = 3; }], ['counts inconsistent', (p: any) => { p.scopeResolution.reviewableCount = 1; }],
    ['status without matching transition', (p: any) => { p.status = 'ACTIVE'; }], ['evidence binding hash wrong', (p: any) => { p.bindingHash = 'c'.repeat(64); }], ['template changed without hash', (p: any) => { p.template.dueOffsetDays = 99; }],
    ['period inverted', (p: any) => { p.period.endUtc = p.period.startUtc; }], ['due after period end', (p: any) => { p.period.dueAtUtc = '2030-01-01T00:00:00.000Z'; }], ['duplicate item ids', (p: any) => { p.itemRecordIds[1] = p.itemRecordIds[0]; }],
    ['raw account id as approver', (p: any) => { p.approvers = ['5b10ac8d82e05b22cc7d4ef5']; }], ['invalid scope', (p: any) => { p.scope.grantKinds = ['EVERYTHING']; }], ['unknown payload type', (p: any) => { p.payloadType = 'OTHER'; }],
  ])('refuses a campaign with %s', async (_n, mut) => { const { c } = await base(); expect(remake(c, mut).ok).toBe(false); });
  it.each([
    ['unknown field', (p: any) => { p.extra = 1; }], ['reviewable flag contradicts reasons', (p: any) => { p.reviewable = false; }], ['unknown item type', (p: any) => { p.itemType = 'USER_ACCESS'; }],
    ['assignment with raw account id', (p: any) => { p.assignment = { assignee: { kind: 'ACTOR', ref: '5b10ac8d82e05b22cc7d4ef5' }, assignedAtUtc: '2026-12-02T00:00:00.000Z', dueAtUtc: '2026-12-15T00:00:00.000Z', requestId: 'assign-req-1', reasonCode: null, separation: 'NONE', dueChangeReason: null }; }],
    ['assignment of a not reviewable item', (p: any) => { p.reviewable = false; p.notReviewableReasons = ['LEGACY_EVIDENCE']; p.assignment = { assignee: { kind: 'ROLE_SLOT', ref: 'LEAD' }, assignedAtUtc: '2026-12-02T00:00:00.000Z', dueAtUtc: '2026-12-15T00:00:00.000Z', requestId: 'assign-req-1', reasonCode: null, separation: 'NONE', dueChangeReason: null }; }],
    ['seq 0', (p: any) => { p.seq = 0; }],
  ])('refuses an item with %s', async (_n, mut) => { const { i } = await base(); expect(remake(i, mut).ok).toBe(false); });
  it('refuses a CAMPAIGN record with no recognised payload type and a template whose hash is wrong', async () => {
    expect(createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: 'campaign:other:1', createdAtUtc: '2026-12-01T00:00:00.000Z', actor: ADMIN, payload: { hello: 1 } }, { payloadValidators: campaignPayloadValidators }).ok).toBe(false);
    const t = buildTemplateRecord(TEMPLATE, '2026-12-01T00:00:00.000Z', ADMIN).value!;
    expect(remake(t, p => { p.templateHash = 'd'.repeat(64); }).ok).toBe(false);
  });
  it('a record validated without this lane\'s validators is still bounded, but only with them is the campaign shape enforced', async () => {
    const { c } = await base();
    const loose = createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: c.idempotencyKey, createdAtUtc: c.createdAtUtc, actor: c.actor, payload: { junk: true } });
    expect(loose.ok).toBe(true);   // Lane 1 envelope alone accepts any bounded JSON: the service therefore ALWAYS parses with campaignPayloadValidators
    expect(validateGovernanceRecord(loose.value, { payloadValidators: campaignPayloadValidators }).ok).toBe(false);
  });
});

describe('audit events', () => {
  it('event ids are deterministic for the same operation and differ across operations; no raw identifiers', () => {
    const e = (over: Record<string, unknown> = {}) => makeAuditEvent({ kind: 'X', occurredAtUtc: '2026-12-01T00:00:00.000Z', actor: ADMIN, capability: 'MANAGE_CAMPAIGNS', outcome: 'ALLOWED', subjectRef: 'campaign:cmp_1', evidenceContentHash: null, reasonCode: null, ...over } as any);
    expect(e().eventId).toBe(e({ occurredAtUtc: '2027-01-01T00:00:00.000Z' }).eventId);
    expect(e().eventId).not.toBe(e({ discriminator: 'other' }).eventId);
    expect(e().eventId).not.toBe(e({ outcome: 'DENIED' }).eventId);
    expect(e().eventId).toMatch(/^aud_[0-9a-f]{32}$/);
    expect(e().capability).toSatisfy((c: string) => (CAPABILITIES as readonly string[]).includes(c));
  });
  it('every successful mutation yields exactly one event and every refusal one FAILED or DENIED event', async () => {
    const { w, s, itemId } = await ready();
    const a: any = await act(w, s.id); expect(a.audit).toHaveLength(1);
    const b: any = await assign(w, s.id, itemId); expect(b.audit).toHaveLength(1);
    const c: any = await assign(w, s.id, itemId, REV2.ref as string); expect(c.ok).toBe(false); expect(c.audit).toHaveLength(1); expect(c.audit[0].outcome).toBe('FAILED');
    w.clock.advance(DAY);
  });
});
