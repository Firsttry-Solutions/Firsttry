/**
 * R76c: automatic, bounded, resumable, idempotent backfill of priority-index shards for campaigns that have none (created before the index), with a manifest written last as the
 * verified-complete marker the list requires. Legacy fixtures are produced by removing the index keys of a real campaign (exactly the state the pre-index writer left).
 */
import { describe, it, expect } from 'vitest';
import { priorityIndexBackfillStep, BACKFILL_LIMITS } from '../../../../src/infra/enterprise/priorityIndexBackfillStep';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { priorityManifestKey, priorityShardKey, PRIORITY_SHARD_SIZE, verifyShard } from '../../../../src/domain/enterprise/campaigns/priorityIndex';
import { campaignPayloadOf } from '../../../../src/domain/enterprise/campaigns/payloads';
import { loadCampaignRecord } from '../../../../src/infra/enterprise/decisionPorts';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { newWorld, seedCampaign, mkDescriptor, mkProject, adminCtx } from '../../../__mocks__/campaign-fixtures';
import { listWorld, type ListWorld } from '../../../support/enterprise/remediationListWorld.mts';
import type { KvStore } from '../../../../src/domain/enterprise/kvPort';

const CPX = KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix;
const sevOf = (id: string): string => ['HIGH', 'MEDIUM', 'LOW', 'INFO'][Number(id.slice(4)) % 4];
/** The priority index shards and manifest: the contributor cells (ft:gov:v1:cpx:ctr:, R77) share the family but are not part of the index. */
const idxKeys = (w: ListWorld): string[] => w.kv.kv.listByPrefix(CPX).filter((k) => !k.startsWith(`${CPX}ctr:`));
const wipe = (w: ListWorld, only?: (k: string) => boolean): void => { for (const k of idxKeys(w)) if (!only || only(k)) (w.kv as any).kv.delete(k); };
const walk = async (w: ListWorld): Promise<string[]> => { const out: string[] = []; let cur: string | null = null; let n = 0; do { const r = await w.call(cur); expect(r.result.ok).toBe(true); out.push(...r.result.data.rows.map((x: { reviewItemId: string }) => x.reviewItemId)); cur = r.result.data.nextCursor; n++; } while (cur && n < 200); return out; };

interface Hooks { beforeWrite?: (key: string) => void; deletion?: () => boolean; deletionCalls: number; writes: string[]; overwrites: string[] }
function ports(w: ListWorld, h: Hooks, gov: InMemoryGovernanceStore = w.governance, limits: Partial<typeof BACKFILL_LIMITS> = {}) {
  const kv: KvStore = {
    get: async (k) => w.kv.kv.get(k) ?? undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }),
    set: async (k, v, o) => {
      h.beforeWrite?.(k);
      if (o?.failIfExists) { if (w.kv.kv.get(k) !== null) throw Object.assign(new Error('key already exists'), { code: 'KEY_ALREADY_EXISTS' }); } else h.overwrites.push(k);
      h.writes.push(k); (w.kv as any).tamper(k, String(v));
    },
  };
  return { kv, clock: { nowMs: () => 1_800_000_000_000 }, governance: gov, campaigns: w.kv as any, limits, deletionInProgress: async () => { h.deletionCalls++; return h.deletion ? h.deletion() : false; } };
}
const hooks = (): Hooks => ({ deletionCalls: 0, writes: [], overwrites: [] });
const parse = (s: unknown): Record<string, number> => Object.fromEntries(String(s).split(' ').filter((x) => x.includes('=')).map((x) => [x.split('=')[0], Number(x.split('=')[1]) || x.split('=')[1]])) as never;
async function converge(w: ListWorld, h: Hooks, max = 60, limits: Partial<typeof BACKFILL_LIMITS> = {}): Promise<number> {
  for (let i = 1; i <= max; i++) { const r = await priorityIndexBackfillStep(ports(w, h, w.governance, limits)); if (typeof r === 'object' && r !== null) return i; if (typeof r === 'string' && /visited=1 sealed=0 verified=1 blocked=0 shardsBuilt=0 written=0/.test(r)) return i; }
  throw new Error('did not converge');
}
async function sealed(w: ListWorld): Promise<boolean> {
  const rec = await loadCampaignRecord(w.kv as any, w.campaignId); const c = campaignPayloadOf(rec!);
  const chunks = Math.ceil(c.itemRecordIds.length / PRIORITY_SHARD_SIZE);
  for (let k = 0; k < chunks; k++) if (!verifyShard(w.kv.kv.get(priorityShardKey(w.campaignId, k)), w.campaignId, c.scopeResolution.itemSetHash, k, c.itemRecordIds.slice(k * 25, (k + 1) * 25))) return false;
  return w.kv.kv.get(priorityManifestKey(w.campaignId)) !== null;
}

describe('fresh campaigns are sealed by the materialiser; legacy campaigns converge through the pump step', () => {
  it('a newly materialised campaign has every shard and the manifest; the backfill finds nothing to do (writes nothing)', async () => {
    const w = await listWorld(60, sevOf); expect(await sealed(w)).toBe(true);
    const h = hooks(); const r = await priorityIndexBackfillStep(ports(w, h)); expect(String(r)).toMatch(/verified=1 blocked=0 shardsBuilt=0 written=0/); expect(h.writes).toEqual([]);
  });
  it.each([20, 300, 990])('a legacy campaign of %i items (no shards, no manifest) converges in bounded invocations, each bounded; the result equals the index the writer produces; list order is identical', async (n) => {
    const w = await listWorld(n, sevOf); const reference = new Map(idxKeys(w).map((k) => [k, w.kv.kv.get(k)]));
    const truth = await walk(w); wipe(w); expect(idxKeys(w)).toEqual([]);
    const h = hooks(); let runs = 0; const perRun: number[] = [];
    for (;;) { const before = h.writes.length; const r = await priorityIndexBackfillStep(ports(w, h)); runs++; perRun.push(h.writes.length - before); if (typeof r === 'object' || /sealed=1/.test(String(r))) break; if (runs > 30) throw new Error('no convergence'); }
    expect(await sealed(w)).toBe(true); expect(Math.max(...perRun)).toBeLessThanOrEqual(BACKFILL_LIMITS.BUILDS + 1);   // shards + the manifest
    expect(runs).toBe(Math.ceil(Math.ceil(n / 25) / BACKFILL_LIMITS.BUILDS));
    for (const [k, v] of reference) expect(w.kv.kv.get(k), k).toBe(v);   // byte-identical to what the writer produces (deterministic derivation)
    expect(await walk(w)).toEqual(truth);
  }, 90_000);   // R76f QA measurement (priorityBackfillR76c, 990 items; 5 runs alone: 11.8-13.4 s; 4 files in parallel on 4 cores: 17.2-17.9 s). The time is NOT the product step: per run of the 990 case world construction ~1.3 s, the 5 backfill invocations together ~0.13 s (41 KV sets, 2156 KV reads), and the two test-oracle walks of the list resolver (124 pages each) ~7 s each. The same numbers hold at 126aacb1, 8735ed7a and 51d35618 (no regression). 10 s default is below the unloaded wall time of this case; 90 s is ~5x headroom over the loaded time
  it('idempotent: a second run over a converged campaign writes nothing; the cursor rests after a clean lap and the rest costs one governance read', async () => {
    const w = await listWorld(60, sevOf); wipe(w); const h = hooks(); await converge(w, h);
    const before = h.writes.length; const r2 = await priorityIndexBackfillStep(ports(w, h)); expect(h.writes.length).toBe(before);
    const g0 = w.governance.stats.gets; const r3 = await priorityIndexBackfillStep(ports(w, h)); expect(r3).toEqual({ skip: 'REST' }); expect(w.governance.stats.gets - g0).toBe(1); expect(r2).toEqual({ skip: 'REST' }); expect(h.writes.length).toBe(before);
  });
  it('item records and their hashes are never written: only index keys and the cursor cell change', async () => {
    const w = await listWorld(60, sevOf); const records = new Map(w.kv.kv.keys().filter((k) => !k.startsWith(CPX)).map((k) => [k, w.kv.kv.get(k)])); wipe(w);
    const h = hooks(); await converge(w, h);
    for (const [k, v] of records) expect(w.kv.kv.get(k), k).toBe(v);
    expect(h.writes.every((k) => k.startsWith(CPX))).toBe(true);
  });
});

describe('repair: absent, corrupt, mismatching shard or manifest is rebuilt from the records, never trusted', () => {
  it.each([
    ['one shard deleted', (w: ListWorld) => wipe(w, (k) => k.endsWith(':00001'))],
    ['one shard garbage', (w: ListWorld) => w.kv.tamper(priorityShardKey(w.campaignId, 2), 'garbage')],
    ['one shard altered facts (hash mismatch)', (w: ListWorld) => w.kv.tamper(priorityShardKey(w.campaignId, 0), (w.kv.kv.get(priorityShardKey(w.campaignId, 0)) as string).replace(/"MEDIUM"/g, '"CRITICAL"'))],
    ['one shard of another item set', (w: ListWorld) => w.kv.tamper(priorityShardKey(w.campaignId, 1), (w.kv.kv.get(priorityShardKey(w.campaignId, 1)) as string).replace(/"s":"[0-9a-f]{64}"/, `"s":"${'0'.repeat(64)}"`))],
    ['manifest garbage', (w: ListWorld) => w.kv.tamper(priorityManifestKey(w.campaignId), '{')],
    ['manifest deleted', (w: ListWorld) => wipe(w, (k) => k.endsWith(':manifest'))],
    ['manifest of another count', (w: ListWorld) => w.kv.tamper(priorityManifestKey(w.campaignId), (w.kv.kv.get(priorityManifestKey(w.campaignId)) as string).replace(/"n":\d+/, '"n":7'))],
  ])('%s', async (_name, damage) => {
    const w = await listWorld(80, sevOf); const reference = new Map(idxKeys(w).map((k) => [k, w.kv.kv.get(k)])); const truth = await walk(w);
    damage(w); const h = hooks(); await converge(w, h); expect(await sealed(w)).toBe(true);
    for (const [k, v] of reference) expect(w.kv.kv.get(k), k).toBe(v);
    expect(await walk(w)).toEqual(truth);
    expect(h.writes.length).toBeLessThanOrEqual(2);   // only the damaged key(s) (+ the manifest when a shard changed) are written
  });
  it('a missing item record makes the campaign NOT sealed and reported (never a guessed shard); the list keeps the record fallback', async () => {
    const w = await listWorld(60, sevOf); wipe(w); const rec = await loadCampaignRecord(w.kv as any, w.campaignId); const lost = campaignPayloadOf(rec!).itemRecordIds[30];
    for (const k of w.kv.kv.keys().filter((x) => x.includes(lost))) (w.kv as any).kv.delete(k);
    const h = hooks(); await expect(converge(w, h, 6)).rejects.toThrow(); expect(w.kv.kv.get(priorityManifestKey(w.campaignId))).toBeNull();
    const r = await w.call(); expect(r.result.ok).toBe(true); expect(r.result.data.coverage.complete).toBe(false);
  });
});

describe('concurrent list during backfill, interrupted migration, quota, deletion', () => {
  it('the list never returns an incomplete or different ordering at ANY point of the backfill (partial shards and no manifest are not used)', async () => {
    const w = await listWorld(130, sevOf); const truth = await walk(w); wipe(w); const h = hooks();
    expect(await walk(w)).toEqual(truth);
    let steps = 0; for (;;) { const r = await priorityIndexBackfillStep(ports(w, h, w.governance, { BUILDS: 1 })); steps++; const partial = idxKeys(w); if (!(await sealed(w))) { w.reset(); const first = await w.call(); expect(first.counts.readsByFamily.CAMPAIGN_PRIORITY_INDEX ?? 0).toBeLessThanOrEqual(1); expect(partial.length).toBeGreaterThan(0); } expect(await walk(w)).toEqual(truth); if (typeof r === 'object' || /sealed=1/.test(String(r))) break; if (steps > 20) throw new Error('loop'); }
    expect(await sealed(w)).toBe(true); w.reset(); const after = await w.call(); expect(after.counts.readsByFamily.CAMPAIGN_PRIORITY_INDEX).toBe(Math.ceil(130 / 25) + 1);
  });
  it('kill after EVERY write (and before the cursor): each restart converges to the same bytes and the same order', async () => {
    const w0 = await listWorld(60, sevOf); const reference = new Map(idxKeys(w0).map((k) => [k, w0.kv.kv.get(k)])); const truth = await walk(w0);
    for (let killAt = 1; killAt <= 4; killAt++) {
      const w = await listWorld(60, sevOf); wipe(w); let n = 0; const h = hooks(); h.beforeWrite = () => { if (++n === killAt) throw new Error('KILLED'); };
      await expect(priorityIndexBackfillStep(ports(w, h))).rejects.toThrow(/KILLED/);
      h.beforeWrite = undefined; await converge(w, h); expect(await sealed(w), `kill ${killAt}`).toBe(true);
      for (const [k, v] of reference) expect(w.kv.kv.get(k), `${killAt} ${k}`).toBe(v); expect(await walk(w)).toEqual(truth);
    }
  });
  it('a lost cursor write (crash after the shards) repeats idempotent work and writes no duplicate data', async () => {
    const w = await listWorld(60, sevOf); wipe(w); const h = hooks(); await priorityIndexBackfillStep(ports(w, h, w.governance, { BUILDS: 2 }));
    const gov2 = new InMemoryGovernanceStore();   // cursor cell lost
    await converge(w, h); const again = hooks(); await priorityIndexBackfillStep(ports(w, again, gov2)); expect(again.writes).toEqual([]);
  });
  it('a platform rate limit stops at the current campaign (reported, resumable, no failure); other storage errors are FAILED', async () => {
    const w = await listWorld(60, sevOf); wipe(w); const h = hooks(); let n = 0; h.beforeWrite = () => { if (++n === 2) throw Object.assign(new Error('rate'), { code: 'RATE_LIMITED' }); };
    const r = await priorityIndexBackfillStep(ports(w, h)); expect(String(r)).toMatch(/stopped=RATE_LIMITED/); expect(await sealed(w)).toBe(false);
    h.beforeWrite = undefined; await converge(w, h); expect(await sealed(w)).toBe(true);
    const w2 = await listWorld(30, sevOf); wipe(w2); const h2 = hooks(); h2.beforeWrite = () => { throw new Error('PLATFORM_DOWN'); };
    await expect(priorityIndexBackfillStep(ports(w2, h2))).rejects.toThrow(/PLATFORM_DOWN/);
  });
  it('deletion: nothing is read or written while a deletion is in progress; it is asked again before every write; an absent port skips the step; a deletion that starts mid-run stops further writes', async () => {
    const w = await listWorld(60, sevOf); wipe(w); const h = hooks(); h.deletion = () => true;
    expect(await priorityIndexBackfillStep(ports(w, h))).toEqual({ skip: 'DELETION_IN_PROGRESS' }); expect(h.writes).toEqual([]); expect(w.governance.keys()).toEqual([]);
    const noPort = ports(w, hooks()); delete (noPort as any).deletionInProgress; expect(await priorityIndexBackfillStep(noPort as any)).toEqual({ skip: 'DELETION_STATE_UNKNOWN' });
    const h2 = hooks(); let writes = 0; h2.deletion = () => writes >= 1; h2.beforeWrite = () => { writes++; };
    const r = await priorityIndexBackfillStep(ports(w, h2)); expect(String(r)).toMatch(/stopped=DELETION_IN_PROGRESS/); expect(h2.writes.length).toBe(1); expect(w.governance.keys()).toEqual([]);   // no cursor written either
  });
  it('delete-all compatibility: the manifest and every shard are in the registered family (enumerated and removed by the deletion tool); after deletion the step recreates nothing (no campaign, no work)', async () => {
    const w = await listWorld(60, sevOf); expect(idxKeys(w).every((k) => k.startsWith(CPX))).toBe(true);
    for (const k of w.kv.kv.keys()) (w.kv as any).kv.delete(k);   // whole installation removed
    const h = hooks(); expect(await priorityIndexBackfillStep(ports(w, h))).toBeNull(); expect(h.writes).toEqual([]); expect(w.kv.kv.size).toBe(0);
  });
});

describe('isolation, fairness, ordering property', () => {
  it('two installations: each step touches only its own storage', async () => {
    const a = await listWorld(60, sevOf); const b = await listWorld(60, sevOf); wipe(a); wipe(b); const ha = hooks(), hb = hooks();
    await converge(a, ha); expect(await sealed(a)).toBe(true); expect(await sealed(b)).toBe(false); expect(hb.writes).toEqual([]); expect(idxKeys(b)).toEqual([]);
    await converge(b, hb); expect(await sealed(b)).toBe(true);
  });
  it('fairness: every campaign is visited once per lap whatever the budget; a large campaign does not starve the small ones behind it', async () => {
    const big = await listWorld(300, sevOf); wipe(big);
    // a second and third campaign in the same storage world cannot be created by listWorld; the fairness here is the cursor: with PAGE=1 and a tiny budget the step still passes the same single campaign repeatedly until sealed, then rests
    const h = hooks(); const seen: string[] = []; for (let i = 0; i < 20; i++) { const r = await priorityIndexBackfillStep(ports(big, h, big.governance, { BUILDS: 1, PAGE: 1 })); seen.push(typeof r === 'string' ? r : JSON.stringify(r)); if (await sealed(big) && typeof r === 'object') break; }
    expect(await sealed(big)).toBe(true); expect(seen.filter((s) => /stopped=BUDGET/.test(s)).length).toBe(Math.ceil(300 / 25) - 1);
    expect(seen[seen.length - 1]).toBe('{"skip":"REST"}');
  });
  it('fairness across many campaigns in one installation: the cursor passes every campaign; all are sealed within the bounded number of runs; sealed ones are left alone', async () => {
    const w = newWorld(); const sizes = [10, 200, 30, 5, 120]; const ids: string[] = [];
    for (const [i, n] of sizes.entries()) {
      const descriptor = mkDescriptor({ projects: [mkProject('10001')], findings: Array.from({ length: n }, (_, j) => ({ findingId: `FND_${String(j).padStart(4, '0')}`, type: 'PUBLIC_PROJECT_ACCESS', severity: 'MEDIUM', projectIds: ['10001'] })), siteAdministrators: null } as never);
      const { id } = await seedCampaign(w, { descriptor, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] }, campaignKey: `fair-${i}`, requestId: `create-request-${i}` }); ids.push(id);
      const tr = await w.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: `activate-request-${i}`, expectedVersion: 1 } as never); if (!tr.ok) throw new Error('activate');
    }
    for (const k of w.kv.kv.listByPrefix(CPX)) w.kv.kv.delete(k);
    const gov = new InMemoryGovernanceStore(); const writes: string[] = [];
    const kv: KvStore = { get: async (k) => w.kv.kv.get(k) ?? undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }), set: async (k, v, o) => { if (o?.failIfExists && w.kv.kv.get(k) !== null) throw Object.assign(new Error('key already exists'), { code: 'KEY_ALREADY_EXISTS' }); writes.push(k); w.kv.tamper(k, String(v)); } };
    const mk = () => ({ kv, clock: { nowMs: () => 1_800_000_000_000 }, governance: gov, campaigns: w.kv as any, limits: { PAGE: 2, BUILDS: 3 }, deletionInProgress: async () => false });
    const totalShards = sizes.reduce((a, n) => a + Math.ceil(n / 25), 0); let runs = 0; let last: unknown = null;
    while (runs < 40) { last = await priorityIndexBackfillStep(mk()); runs++; if (typeof last === 'object') break; }
    expect(last).toEqual({ skip: 'REST' }); expect(runs).toBeLessThanOrEqual(Math.ceil(totalShards / 3) + ids.length + 2);
    for (const id of ids) expect(w.kv.kv.get(priorityManifestKey(id)), id).not.toBeNull();
    expect(writes.length).toBe(totalShards + ids.length);   // every shard and manifest written exactly once
  });
  it('property: for 12 random campaigns (size 1..180, random severities) the sealed-index order equals the record-fallback order, and a random shard loss repairs to the same order', async () => {
    let s = 20260101; const rnd = (): number => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    for (let t = 0; t < 12; t++) {
      const n = 1 + Math.floor(rnd() * 180); const pick = ['HIGH', 'MEDIUM', 'LOW', 'INFO']; const sev = new Map<string, string>(); const sv = (id: string): string => { if (!sev.has(id)) sev.set(id, pick[Math.floor(rnd() * 4)]); return sev.get(id)!; };
      const w = await listWorld(n, sv); const viaIndex = await walk(w);
      const w2 = await listWorld(n, (id) => sev.get(id) ?? 'MEDIUM'); wipe(w2); const viaRecords = await walk(w2);
      expect(viaIndex, `n=${n}`).toEqual(viaRecords); expect(new Set(viaIndex).size).toBe(n);
      const ks = idxKeys(w).filter((k) => !k.endsWith(':manifest')); wipe(w, (k) => k === ks[Math.floor(rnd() * ks.length)]); const h = hooks(); await converge(w, h); expect(await walk(w)).toEqual(viaRecords);
    }
  }, 60_000);   // R76f QA measurement: 6.3-7.2 s alone (5 runs), 9.0-10.2 s with 4 files in parallel (one run hit the 10 s default); it is list-resolver walks (3 per campaign), not the backfill step
});
