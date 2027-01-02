/**
 * The old single-record chain (stored under the pre-v2 key) can be left behind when a migration is killed after the chain head is written (a finding of REL-24, pre-existing).
 * This test does not change it. It answers: with that record left behind, does the shipped delete-all reach it, does the retention sweep, and does any page or export show it?
 * Uninstall is a platform behaviour (Forge removes the app's storage) and is not reproducible here: see the note at the end of the file.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { mkRtWorld } from '../support/runtimeA/rig.mts';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { planRetentionSweep, ttlAssignment, planDeletion } from '../../src/domain/enterprise/runKeys';
import { HASH_CHAIN_STORAGE_KEY, CHAIN_HEAD_KEY, chainEntryKey } from '../../src/governance/hashChain';
import { STORAGE_REGISTRY } from '../../src/domain/enterprise/deletionCoverage';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CTX = { accountId: 'admin-store-account-id', cloudId: 'cloud-leftover-1' };
const call = (payload: any) => handler({ payload, context: CTX });
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION' && r.store === 'KVS_KEY').map((r) => r.pattern);
const entry = { chainIndex: 0, chainHash: 'c'.repeat(64), previousHash: '0'.repeat(64), snapshotHash: 's'.repeat(64), snapshotKey: 'ft:snapshot:governance:1', appendedUtc: '2027-01-01T00:00:00.000Z' };
/** the state an interrupted import leaves: entry and head written, the old record not deleted */
const leftover = (w: any) => { w.kvs.rawSet(HASH_CHAIN_STORAGE_KEY, { chain: [entry] }); w.kvs.rawSet(chainEntryKey(0), entry); w.kvs.rawSet(CHAIN_HEAD_KEY, { lastIndex: 0, lastHash: entry.chainHash }); };
const kvAdapter = (w: any) => ({ get: async (k: string) => w.kvs.rawGet(k), set: async (k: string, v: unknown) => w.kvs.rawSet(k, v), delete: async (k: string) => { w.kvs.rawDelete?.(k); },
  list: async (prefix: string, cursor: string | null, limit: number) => { const all: string[] = w.kvs.rawKeys(prefix); const from = cursor ? all.findIndex((k) => k > cursor) : 0; const page = from < 0 ? [] : all.slice(from, from + limit); return { keys: page, nextCursor: from >= 0 && from + limit < all.length ? page[page.length - 1] : null }; } });

describe('the old chain record left behind by an interrupted import', () => {
  it('delete-all (the shipped ft_deleteSnapshots_v1, preview, confirm, continue) removes it and does not call the result complete (DELETED_IDENTIFIED, LEGACY_RECORDS_NOT_PROVEN)', async () => {
    const w = mkRtWorld(vi, 'leftover-del'); H.world = w; leftover(w);
    expect(w.kvs.rawHas(HASH_CHAIN_STORAGE_KEY)).toBe(true);
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW');
    let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    for (let i = 0; i < 120 && r.status === 'IN_PROGRESS'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    // removed, and the tool says so honestly: a record of an earlier version is never registered, so the receipt is IDENTIFIED_ONLY and never "complete" (by design of ft_deleteSnapshots_v1)
    expect(r).toMatchObject({ ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', completeness: 'IDENTIFIED_ONLY' });
    expect(w.kvs.rawHas(HASH_CHAIN_STORAGE_KEY), 'the old record is gone after delete-all').toBe(false);
    expect(w.kvs.rawKeys('').filter((k: string) => !OUT_OF_SCOPE.includes(k) && k !== 'ft:delete:token:v1'), 'nothing else stands').toEqual([]);
  }, 120_000);

  it('the retention sweep cannot reach it: it has no time-to-live class (it never expires) and the sweep plan lists no such key, at any age', async () => {
    expect(ttlAssignment(HASH_CHAIN_STORAGE_KEY), 'no TTL class for the old record').toBeNull();
    const w = mkRtWorld(vi, 'leftover-ret'); H.world = w; leftover(w);
    const plan: any = await planRetentionSweep(kvAdapter(w) as any, Date.parse('2030-01-01T00:00:00Z'));
    expect(plan.status).toBe('OK');
    expect(JSON.stringify(plan), 'the record is in no sweep list').not.toContain(HASH_CHAIN_STORAGE_KEY);
  }, 60_000);

  it('the run-scoped delete (ft_storageDeleteRuns_v1 planning) does not list it either: it is not a run key', async () => {
    const w = mkRtWorld(vi, 'leftover-run'); H.world = w; leftover(w);
    const plan: any = await planDeletion(['0'.repeat(32)] as any, kvAdapter(w) as any, {}).catch(() => null);
    expect(JSON.stringify(plan ?? {})).not.toContain(HASH_CHAIN_STORAGE_KEY);
  }, 60_000);

  it('no page, export or resolver reads the key once the new head exists: the only source files that name it are the chain module itself and delete-all', () => {
    const readers: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx|mts|js|mjs)$/.test(n) && /FT_SNAPSHOT_CHAIN_V1|HASH_CHAIN_STORAGE_KEY/.test(readFileSync(p, 'utf8'))) readers.push(p.replace(/^.*\/src\//, 'src/')); } };
    walk(join(__dirname, '../../src'));
    expect(readers.sort()).toEqual(['src/governance/hashChain.ts', 'src/resolvers/ft_deleteSnapshots_v1.ts']);
  });
});
// UNINSTALL is not tested here: the platform deletes the app's storage when the app is uninstalled (hosted behaviour, HOSTED-UNVERIFIED for this key). The app has no uninstall handler of its own that lists keys.
