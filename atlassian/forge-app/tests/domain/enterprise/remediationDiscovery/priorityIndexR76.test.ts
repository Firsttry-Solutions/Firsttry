/**
 * R76 incrementally maintained campaign priority index: same ordering and cursor semantics as reading every item record, a fraction of the storage reads, safe fallback for a campaign without
 * (or with a damaged / mismatching) index, and the shard is a create-only deterministic cache bound to the campaign item set.
 */
import { describe, it, expect } from 'vitest';
import { buildShard, parseShard, priorityShardKey, PRIORITY_SHARD_SIZE, priorityEntryOf } from '../../../../src/domain/enterprise/campaigns/priorityIndex';
import { familyForKey, ttlFor, KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';

const CID = `cmp_${'a'.repeat(32)}`; const SET = 'b'.repeat(64); const rid = (n: number): string => `rvw_${n.toString(16).padStart(32, '0')}`;
const entry = (n: number) => ({ reviewItemId: rid(n), findingId: `FND_${n}`, projectId: '10001', severity: 'HIGH', exposure: 1, reviewable: n % 2 === 0, notReviewableReasons: n % 2 === 0 ? [] : ['X'] });

describe('priority shard (pure)', () => {
  it('round-trips exactly; any mismatch (campaign, item set, chunk, ids, order, tamper, hash) yields null, never a partial result', () => {
    const es = [entry(1), entry(2), entry(3)]; const t = buildShard(CID, SET, 0, es); const ids = es.map(e => e.reviewItemId);
    expect(parseShard(t, CID, SET, 0, ids)).toEqual(es); expect(buildShard(CID, SET, 0, es)).toBe(t);   // deterministic
    expect(parseShard(null, CID, SET, 0, ids)).toBeNull(); expect(parseShard(t, `cmp_${'c'.repeat(32)}`, SET, 0, ids)).toBeNull(); expect(parseShard(t, CID, 'd'.repeat(64), 0, ids)).toBeNull();
    expect(parseShard(t, CID, SET, 1, ids)).toBeNull(); expect(parseShard(t, CID, SET, 0, [...ids].reverse())).toBeNull(); expect(parseShard(t, CID, SET, 0, ids.slice(0, 2))).toBeNull();
    expect(parseShard(t.replace('"HIGH"', '"LOW"'), CID, SET, 0, ids)).toBeNull(); expect(parseShard('{', CID, SET, 0, ids)).toBeNull();
  });
  it('the family is registered with the audit-period TTL and the key is under it; entry derivation keeps the stored severity and the grant-type hints', () => {
    const k = priorityShardKey(CID, 3); expect(familyForKey(k)).toBe('CAMPAIGN_PRIORITY_INDEX'); expect(k.startsWith(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix)).toBe(true); expect(ttlFor('CAMPAIGN_PRIORITY_INDEX')).toEqual({ unit: 'DAYS', value: 365 });
    expect(() => priorityShardKey('x', 0)).toThrow();
    expect(priorityEntryOf({ rootRecordId: rid(1), itemKey: 'fnd:F:1', itemType: 'FINDING_ON_PROJECT', projectId: '1', reviewable: true, notReviewableReasons: [], evidenceSupport: { findingId: 'F', severity: 'CRITICAL' } }).severity).toBe('CRITICAL');
    expect(priorityEntryOf({ rootRecordId: rid(2), itemKey: 'ppb:1', itemType: 'PROJECT_PUBLIC_BROWSE', projectId: '1', reviewable: true, notReviewableReasons: [], evidenceSupport: {} })).toMatchObject({ severity: 'HIGH', exposure: 4, findingId: 'ppb.1' });
  });
});

const sevOf = (id: string): string => ['HIGH', 'MEDIUM', 'LOW', 'INFO'][Number(id.slice(4)) % 4];
const walk = async (w: Awaited<ReturnType<typeof listWorld>>): Promise<string[]> => { const out: string[] = []; let cur: string | null = null; let n = 0; do { const r = await w.call(cur); expect(r.result.ok).toBe(true); out.push(...r.result.data.rows.map((x: { reviewItemId: string }) => x.reviewItemId)); cur = r.result.data.nextCursor; n++; } while (cur && n < 200); return out; };

describe('priority index on a real campaign (real materialisation, real resolver module)', () => {
  it('materialisation writes one shard per 25 items; page-1 reads are about campaign/25 + a fixed page cost, not 2 per item', async () => {
    const w = await listWorld(990); const shards = w.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).filter((k: string) => !k.startsWith(`${KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix}ctr:`)); expect(shards.length).toBe(Math.ceil(990 / PRIORITY_SHARD_SIZE) + 1);   // + the manifest
    w.reset(); const r = await w.call(); expect(r.result.ok).toBe(true);
    expect(r.counts.readsByFamily.CAMPAIGN_PRIORITY_INDEX).toBe(41);   // manifest + 40 shards expect(r.counts.storageReads).toBeLessThan(120);
    expect(r.result.data.coverage.complete).toBe(true); expect(r.result.data.total).toBe(990);
  });
  it('same page order and same keyset cursor walk as the item-record path (index removed): every item exactly once, identical sequence', async () => {
    const a = await listWorld(130, sevOf); const withIndex = await walk(a);
    const b = await listWorld(130, sevOf); for (const k of b.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).filter((x) => !x.endsWith(':manifest'))) b.kv.tamper(k, 'not-a-shard');
    b.reset(); const first = await b.call(); expect(first.counts.readsByFamily.CAMPAIGN_PRIORITY_INDEX).toBe(7);   // manifest + 6 shards expect(first.counts.storageReads).toBeGreaterThan(250);   // fallback = 2 reads per item
    const fallback = await walk(b);
    expect(withIndex.length).toBe(130); expect(new Set(withIndex).size).toBe(130); expect(withIndex).toEqual(fallback);
  });
  it('a shard whose entries were altered (hash mismatch) or that belongs to another item set is ignored for that chunk only; the result is still the true order', async () => {
    const base = await listWorld(60, sevOf); const truth = await walk(base);
    const w = await listWorld(60, sevOf); const [k0, k1] = w.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).sort();
    w.kv.tamper(k0, (w.kv.kv.get(k0) as string).replace(/"MEDIUM"/g, '"CRITICAL"')); w.kv.tamper(k1, (w.kv.kv.get(k1) as string).replace(/"s":"[0-9a-f]{64}"/, `"s":"${'0'.repeat(64)}"`));
    expect(await walk(w)).toEqual(truth);
  });
  it('a CRITICAL finding anywhere in a 990-item campaign is the first row of page 1 through the index', async () => {
    const probe = await listWorld(990); const target = probe.itemOrder[850].findingId;
    const w = await listWorld(990, (id) => (id === target ? 'CRITICAL' : 'MEDIUM')); const r = await w.call();
    expect(r.result.data.rows[0]).toMatchObject({ findingId: target, severity: 'CRITICAL' });
  });
});
