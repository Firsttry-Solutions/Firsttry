/**
 * R77 DECPORT: the decision ports resolve a KEYED (v2, ACTOR_COMMITTED) assignee through the attribution port, and still accept legacy plain-ACTOR assignments.
 * Everything runs through the registered resolvers with the real deps and an installation that HAS attribution secrets (the production shape); actors are SYNTHETIC.
 * Root cause under test: decisionPorts accepted only assignee.kind === 'ACTOR', so a reviewer assigned through the real v2 path was refused (REVIEWER_NOT_ASSIGNED) and sign-off
 * contributor detection missed them.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
import { CLOUD_A } from '../support/runtime/acceptanceWorld.mts';
import { createCampaignSignoffPort, createReviewItemPort } from '../../src/infra/enterprise/decisionPorts';
import { legacyizeAssignedItems } from '../support/legacyAssigneeR77.mts';
import { resolveAssignee } from '../../src/domain/enterprise/campaigns/attributionView';
import { loadItemRecord } from '../../src/infra/enterprise/decisionPorts';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
type W = Awaited<ReturnType<typeof world>>;

async function v2world(opts: { consent?: 'ENABLED' } = {}) {
  const w = await world({ identity: 'ON', attributionSecrets: true, ...opts });
  actors = (w.a.deps as any).actors;
  return w;
}
const assign = (w: W, name: string, reqId: string, seq = 1) => w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: reqId, assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: `SYN_${name}` }, expectedSeq: seq }] }, w.who('admin'));
const decide = (w: W, name: string) => w.gcall('ft_recordDecision_v1', name, { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 60 * DAY) });
const storedKinds = (w: W): string[] => [...new Set([...w.a.rt.world.kvs.rawKeys()].flatMap((k: string) => { const m = JSON.stringify(w.a.rt.world.kvs.rawGet(k)).match(/ACTOR_COMMITTED|"kind\\?":\\?"ACTOR\\?"/g); return m ?? []; }))];
let actors: { derive(accountId: string): any } = { derive: () => { throw new Error('no world'); } };
const ref = (name: string) => actors.derive(`SYN_${name}`);
const reasons = (r: any) => JSON.stringify(r);

describe('keyed assignee: assignment and review', () => {
  it('REPRODUCTION: a reviewer assigned through the real v2 path records a decision (stored form is the keyed commitment, not a plain ACTOR)', async () => {
    const w = await v2world();
    const as = await assign(w, 'reviewer', 'assign-request-0001'); expect(as, reasons(as)).toMatchObject({ ok: true });
    expect(storedKinds(w)).toContain('ACTOR_COMMITTED');
    const d = await decide(w, 'reviewer');
    expect(d, reasons(d).slice(0, 500)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
  }, 120000);

  it('a reviewer who is NOT the assignee is refused (REVIEWER_NOT_ASSIGNED), for an unrelated actor and for the administrator who made the assignment', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0002');
    for (const who of ['mallory', 'admin']) {
      const d = await decide(w, who);
      expect(d.ok, who).toBe(false); expect(reasons(d), who).toMatch(/REVIEWER_NOT_ASSIGNED/);
    }
  }, 120000);

  it('legacy plain-ACTOR assignments (pre-R76F stored form) are still honoured', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0003');
    const n = await legacyizeAssignedItems(w.a.rt.kv as any, (rid) => (w.a.deps.attribution!(CLOUD_A) as any).getLink(rid, 'assignee'));
    expect(n).toBeGreaterThan(0); expect(storedKinds(w)).not.toContain('ACTOR_COMMITTED');
    expect(await decide(w, 'mallory')).toMatchObject({ ok: false });
    expect(await decide(w, 'reviewer')).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
  }, 120000);

  it('revocation: after the item is reassigned, the previous reviewer is refused and the new one is accepted', async () => {
    const w = await v2world();
    expect(await assign(w, 'reviewer', 'assign-request-0004')).toMatchObject({ ok: true });
    const re = await assign(w, 'reviewer2', 'assign-request-0005', 2); expect(re, reasons(re)).toMatchObject({ ok: true });
    const old = await decide(w, 'reviewer'); expect(old.ok).toBe(false); expect(reasons(old)).toMatch(/REVIEWER_NOT_ASSIGNED/);
    expect(await decide(w, 'reviewer2')).toMatchObject({ ok: true });
  }, 120000);
});

describe('keyed assignee: independence', () => {
  it('the reviewer who decided cannot approve their own decision; an independent approver can', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0006');
    const d = await decide(w, 'reviewer'); expect(d.ok).toBe(true);
    const body = { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' };
    expect(await w.gcall('ft_recordApproval_v1', 'reviewer', body)).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED' });
    expect(await w.gcall('ft_recordApproval_v1', 'approver', body)).toMatchObject({ ok: true });
  }, 120000);

  it('sign-off contributor detection: the keyed assignee is a reviewer actor of the campaign (so cannot be its approver); through the real port and the real resolver hook', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0007');
    const port = createCampaignSignoffPort(w.a.deps.campaigns as any, w.a.governance as any, w.a.deps.attribution!(CLOUD_A));
    const v = await port.getCampaignSignoff(w.campaignId);
    expect(v && v.attributionUnavailable).toBeFalsy();
    expect(v!.reviewerActors.map((x) => x.ref)).toEqual([ref('reviewer').ref]);
    // separation hook (UNKNOWN => refused) sees the same contributor set
    const sep = await (await import('../../src/resolvers/enterprise/modules/decisions')).approvalSeparationCheck(w.a.deps as any, { subjectKind: 'CAMPAIGN', subjectId: w.campaignId }, ref('reviewer'), undefined, { context: { cloudId: CLOUD_A } });
    expect(sep).toBe('SAME_ACTOR');
    const other = await (await import('../../src/resolvers/enterprise/modules/decisions')).approvalSeparationCheck(w.a.deps as any, { subjectKind: 'CAMPAIGN', subjectId: w.campaignId }, ref('approver'), undefined, { context: { cloudId: CLOUD_A } });
    expect(other).toBe('DIFFERENT_ACTOR');
  }, 120000);
});

describe('keyed assignee: unavailable, erased, isolated, forged', () => {
  it('attribution port unavailable (absent, null or throwing): typed ASSIGNEE_ATTRIBUTION_UNAVAILABLE, NOT a legacy fallback; sign-off is UNKNOWN (refused)', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0008');
    const real = w.a.deps.attribution; const mod = await import('../../src/resolvers/enterprise/modules/decisions');
    for (const broken of [undefined, () => null, () => { throw new Error('PROVIDER_DOWN'); }]) {
      (w.a.deps as any).attribution = broken;
      const d = await decide(w, 'reviewer');
      expect(d.ok).toBe(false); expect(reasons(d)).toMatch(/ASSIGNEE_ATTRIBUTION_UNAVAILABLE/); expect(reasons(d)).not.toMatch(/REVIEWER_NOT_ASSIGNED/);
      expect(await mod.approvalSeparationCheck(w.a.deps as any, { subjectKind: 'CAMPAIGN', subjectId: w.campaignId }, ref('approver'), undefined, { context: { cloudId: CLOUD_A } })).toBe('UNKNOWN');
    }
    const view = await createCampaignSignoffPort(w.a.deps.campaigns as any, w.a.governance as any, null).getCampaignSignoff(w.campaignId);
    expect(view).toMatchObject({ attributionUnavailable: true, reviewerActors: [] });
    (w.a.deps as any).attribution = real;
    expect(await decide(w, 'reviewer')).toMatchObject({ ok: true });   // nothing was written by the refusals
  }, 120000);

  it('identity erasure: an erased reviewer cannot decide, and the sign-off no longer lists them; no resurrection', async () => {
    const w = await v2world({ consent: 'ENABLED' });
    await assign(w, 'reviewer', 'assign-request-0009');
    const as = (key: string, payload: Record<string, unknown>, name = 'admin') => { w.a.transport.script = 'ADMIN'; return w.a.call(key, payload, w.who(name)); };
    const pv = await as('ft_privacyErasePreview_v1', { target: 'ALL' });
    let r = await as('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' });
    for (let i = 0; i < 60 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await as('ft_privacyEraseContinue_v1', {});
    const d = await decide(w, 'reviewer');
    expect(d.ok).toBe(false); expect(reasons(d)).not.toMatch(/"ok":true/);
    const view = await createCampaignSignoffPort(w.a.deps.campaigns as any, w.a.governance as any, w.a.deps.attribution!(CLOUD_A)).getCampaignSignoff(w.campaignId);
    expect(view!.reviewerActors).toEqual([]);
    expect(JSON.stringify([...w.a.rt.world.kvs.rawKeys()].map((k: string) => w.a.rt.world.kvs.rawGet(k)))).not.toContain(ref('reviewer').ref as string);
    expect((await decide(w, 'reviewer')).ok).toBe(false);   // still refused on retry
  }, 180000);

  it("installation isolation: another installation's attribution port never resolves this installation's links", async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0010');
    const other = w.a.deps.attribution!('b0b0b0b0-0000-4000-8000-000000000002');
    const item = (await loadItemRecord(w.a.deps.campaigns as any, w.itemId))!;
    expect(await resolveAssignee(item, other)).toEqual({ kind: 'ACTOR', ref: 'ap1_0000000000000000' });
    const rv = await createReviewItemPort(w.a.deps.campaigns as any, { enforceAssignee: ref('reviewer'), attribution: other }).getReviewItem(w.itemId);
    expect(rv!.state).toBe('NOT_REVIEWABLE'); expect(rv!.notReviewableReasons).toContain('REVIEWER_NOT_ASSIGNED');
    const mine = await createReviewItemPort(w.a.deps.campaigns as any, { enforceAssignee: ref('reviewer'), attribution: w.a.deps.attribution!(CLOUD_A) }).getReviewItem(w.itemId);
    expect(mine!.state).toBe('REVIEWABLE');
  }, 120000);

  it('unauthorised access: a non-administrator cannot decide even as the assigned reviewer', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0011');
    w.a.transport.script = 'NOT_ADMIN' as never;
    const d = await decide(w, 'reviewer');
    expect(d.ok).toBe(false);
  }, 120000);

  it('forged / replayed link: a link copied from another record, or with a tampered actor, does not make anyone the assignee', async () => {
    const w = await v2world();
    await assign(w, 'reviewer', 'assign-request-0012');
    const kv = w.a.rt.world.kvs; const linkKeys = [...kv.rawKeys()].filter((k: string) => k.startsWith('ft:gov:v1:actlink:') && k.endsWith('.assignee'));
    expect(linkKeys.length).toBeGreaterThan(0);
    const k = linkKeys[0]; const orig = kv.rawGet(k);
    // (a) the link is replaced by one whose actor is the attacker's pseudonym
    kv.rawSet(k, JSON.parse(JSON.stringify(orig).replace(ref('reviewer').ref as string, ref('mallory').ref as string)));
    expect((await decide(w, 'mallory')).ok).toBe(false);
    expect((await decide(w, 'reviewer')).ok).toBe(false);
    // (b) the link cell is removed (replay of a record whose link is gone)
    kv.rawDelete?.(k); 
    expect((await decide(w, 'reviewer')).ok).toBe(false);
    void createActorLinkStore;
  }, 120000);
});
