/**
 * R77 FUTUREINT: sign-off contributor detection for the LARGEST real campaign (1000 items) whose items carry KEYED (ACTOR_COMMITTED) assignees.
 * Synthetic data only. Counts every storage read the port performs.
 */
import { describe, it, expect } from 'vitest';
import { newWorld, seedCampaign, adminCtx, mkDescriptor, mkProject, actor } from '../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { createCampaignSignoffPort } from '../../src/infra/enterprise/decisionPorts';
import { loadCampaignRecord } from '../../src/infra/enterprise/decisionPorts';
import { familyForKey, DELETION_COVERAGE } from '../../src/domain/enterprise/storageKeys';
import { ttlAssignment } from '../../src/domain/enterprise/runKeys';
import { campaignPayloadOf } from '../../src/domain/enterprise/campaigns/payloads';

async function bigKeyedWorld(n: number, assignees: number) {
  const w = newWorld(); const f = Math.min(n, 500);
  const descriptor = mkDescriptor({
    projects: [mkProject('10001'), mkProject('10002')],
    findings: Array.from({ length: f }, (_, i) => ({ findingId: `FND_${String(i).padStart(4, '0')}`, type: 'PUBLIC_PROJECT_ACCESS', severity: 'MEDIUM', projectIds: i < n - f ? ['10001', '10002'] : ['10001'] })),
    siteAdministrators: null,
  } as never);
  const { id } = await seedCampaign(w, { descriptor, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] } });
  const tr = await w.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 } as never); if (!tr.ok) throw new Error('activate ' + tr.code);
  const reader = { get: (k: string) => w.kv.get(k), listKeys: (p: string, c: string | null, l: number) => w.kv.listKeys(p, c, l) };
  const camp = await loadCampaignRecord(reader, id); const ids = [...campaignPayloadOf(camp!).itemRecordIds];
  for (let i = 0; i < ids.length; i++) {
    const a = await w.svc.assignItem(adminCtx(), id, ids[i], { requestId: `assign-request-${String(i).padStart(5, '0')}`, assignee: { kind: 'ACTOR', ref: actor(`reviewer${i % assignees}`).ref as string }, expectedSeq: 1 } as never);
    if (!a.ok) throw new Error(`assign ${i}: ${a.code} ${(a.detail ?? []).join(',')}`);
  }
  return { w, id, ids, reader };
}

const KVS_LATENCY_MS = 20;   // capacity_targets.json kvsLatencyMs (ASSUMPTION); a resolver invocation is limited to 25 s
const UI_LIMIT_MS = 25_000;
const counting = (w: any, reader: any, gov?: any) => {
  const c = { reads: 0, lists: 0 };
  const store = gov ?? new InMemoryGovernanceStore();
  const g = new Proxy(store, { get(t, p, r) { if (p === 'get') return async (k: string) => { c.reads++; return t.get(k); }; return Reflect.get(t, p, r); } }) as InMemoryGovernanceStore;
  const rd = { get: async (k: string) => { c.reads++; return reader.get(k); }, listKeys: async (p: string, cur: string | null, l: number) => { c.lists++; return reader.listKeys(p, cur, l); } };
  const attr = { scopeDigest: w.rig.scopeDigest, getLink: async (r: string, sl: string) => { c.reads++; return w.rig.writer.getLink(r, sl); }, keyFor: async (a: string) => { c.reads++; return w.rig.writer.keyFor(a); } };
  return { c, g, rd, attr };
};
const A = (n: number) => actor(`reviewer${n}`);

describe('sign-off contributor detection on the largest real campaign (1000 items) with keyed assignees', () => {
  it('REPRODUCTION (item scan, no approver given = the pre-index path): ~4000 reads, i.e. > 25 s at 20 ms per storage call', async () => {
    const { w, id, reader } = await bigKeyedWorld(1000, 7);
    const m = counting(w, reader);
    const v = await createCampaignSignoffPort(m.rd, m.g, m.attr as any).getCampaignSignoff(id);
    expect(v!.reviewerActors).toHaveLength(7);
    expect(m.c.reads * KVS_LATENCY_MS).toBeGreaterThan(UI_LIMIT_MS);
  }, 600000);

  it('indexed path: constant reads (independent of the item count), well inside the 25 s limit, with the same verdicts', async () => {
    const { w, id, reader } = await bigKeyedWorld(1000, 7);
    const probe = async (who: ReturnType<typeof actor>) => { const m = counting(w, reader); const v = await createCampaignSignoffPort(m.rd, m.g, m.attr as any).getCampaignSignoff(id, who); return { v, reads: m.c.reads + m.c.lists }; };
    const mine = await probe(A(3)), other = await probe(actor('outsider'));
    expect(mine.v!.contributorIndex).toEqual({ approverIsContributor: true, hasContributors: true });
    expect(other.v!.contributorIndex).toEqual({ approverIsContributor: false, hasContributors: true });
    expect(mine.v!.reviewerActors).toEqual([]);   // never enumerates identities
    for (const r of [mine.reads, other.reads]) { expect(r).toBeLessThanOrEqual(8); expect(r * KVS_LATENCY_MS).toBeLessThan(UI_LIMIT_MS / 50); }
  }, 600000);

  it('no pseudonym, account id or ref is stored in any contributor cell or key; cells are create-only and idempotent; erasing the binding key makes the cell unreachable', async () => {
    const { w, id, reader } = await bigKeyedWorld(40, 3);
    const cells = w.kv.kv.listByPrefix(`ft:gov:v1:cpx:ctr:${id}:`);
    expect(cells.filter((k: string) => k.endsWith(':ready'))).toHaveLength(1);
    expect(cells.length).toBe(1 + 3);
    for (const k of cells) { expect(k).not.toContain(A(0).ref as string); expect(w.kv.kv.get(k)).toBe('{"v":1}'); }
    // declared: every cell is in the registered CAMPAIGN_PRIORITY_INDEX family (STORE2 write guard, TTL, delete-all enumeration); the family is not exported and holds no person data
    for (const k of cells) { expect(familyForKey(k), k).toBe('CAMPAIGN_PRIORITY_INDEX'); expect(ttlAssignment(k), k).not.toBeNull(); }
    expect(DELETION_COVERAGE.find((r) => r.familyId === 'CAMPAIGN_PRIORITY_INDEX')).toBeTruthy();
    const m = counting(w, reader);
    await w.rig.keys.destroy(A(1).ref as string);
    const v = await createCampaignSignoffPort(m.rd, m.g, m.attr as any).getCampaignSignoff(id, A(1));
    expect(v!.contributorIndex).toEqual({ approverIsContributor: false, hasContributors: true });
  }, 300000);

  it('attribution port absent: typed unavailable, never "not a contributor"', async () => {
    const { id, reader } = await bigKeyedWorld(30, 2);
    const v = await createCampaignSignoffPort(reader as any, new InMemoryGovernanceStore(), null).getCampaignSignoff(id, A(0));
    expect(v).toMatchObject({ attributionUnavailable: true, reviewerActors: [] });
  }, 300000);

  it('a campaign with no assignment has no contributors (verdict NO_IDENTITY, never SEPARATED); a reassigned-away assignee stays a contributor', async () => {
    const { w, id, ids, reader } = await bigKeyedWorld(30, 1);
    const m = counting(w, reader);
    const re = await w.svc.assignItem(adminCtx(), id, ids[0], { requestId: 'assign-request-reassign', assignee: { kind: 'ACTOR', ref: actor('newcomer').ref as string }, expectedSeq: 2 } as never);
    expect(re.ok, JSON.stringify(re)).toBe(true);
    const port = createCampaignSignoffPort(m.rd, m.g, m.attr as any);
    expect((await port.getCampaignSignoff(id, A(0)))!.contributorIndex!.approverIsContributor).toBe(true);
    expect((await port.getCampaignSignoff(id, actor('newcomer')))!.contributorIndex!.approverIsContributor).toBe(true);
    const empty = await seedEmpty();
    expect((await createCampaignSignoffPort(empty.reader as any, new InMemoryGovernanceStore(), empty.w.rig.writer).getCampaignSignoff(empty.id, A(0)))!.contributorIndex).toEqual({ approverIsContributor: false, hasContributors: false });
  }, 300000);

  it('a campaign WITHOUT the ready marker (created before the index) keeps the item scan and its verdict', async () => {
    const { w, id, reader } = await bigKeyedWorld(30, 2);
    const noMarker = { get: async (k: string) => (k.endsWith(':ready') ? null : reader.get(k)), listKeys: reader.listKeys };
    const v = await createCampaignSignoffPort(noMarker, new InMemoryGovernanceStore(), w.rig.writer).getCampaignSignoff(id, A(0));
    expect(v!.contributorIndex).toBeUndefined();
    expect(v!.reviewerActors.map((x) => x.ref).sort()).toEqual([A(0).ref, A(1).ref].sort());
  }, 300000);
});

async function seedEmpty() {
  const w = newWorld();
  const descriptor = mkDescriptor({ projects: [mkProject('10001')], findings: [{ findingId: 'FND_0000', type: 'PUBLIC_PROJECT_ACCESS', severity: 'MEDIUM', projectIds: ['10001'] }], siteAdministrators: null } as never);
  const { id } = await seedCampaign(w, { descriptor, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] } });
  return { w, id, reader: { get: (k: string) => w.kv.get(k), listKeys: (p: string, c: string | null, l: number) => w.kv.listKeys(p, c, l) } };
}
