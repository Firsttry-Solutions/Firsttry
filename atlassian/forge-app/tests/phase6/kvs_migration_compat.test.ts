/**
 * KVS migration of main (R72): compatibility with records written by the legacy storage code (3.0.0 and earlier), no silent expiry, lease expiry,
 * interrupted writes. Legacy records are seeded DIRECTLY into the shared store in the exact shapes the old code wrote (plain JSON strings, no
 * expiry, no lease fields) and read back through the new code. The fake KVS is tests/__mocks__/kvs-fake.ts (the integration lineage's faithful fake;
 * expired records stay readable until swept, like the platform). Premise that legacy storage and kvs address the same records: UNVERIFIED on a hosted site.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';

const h = vi.hoisted(() => ({ store: new Map<string, unknown>() }));
vi.mock('@forge/kvs', async () => (await import('../support/kvs_module.mts')).makeKvsModule(h.store));

import * as kvsMod from '@forge/kvs';
import { SnapshotStorage, SnapshotRunStorage, RetentionEnforcer, SnapshotLedger } from '../../src/phase6/snapshot_storage';
import { DistributedLock } from '../../src/phase6/distributed_lock';
import { appendLedgerBlock_v1 } from '../../src/backbone/ledger';
import * as ledgerModule from '../../src/backbone/ledger';
import { getSnapshotKey, getSnapshotRunKey, getSnapshotIndexKey } from '../../src/phase6/constants';

const fake = (kvsMod as any).fake;
const T = 'tenant-1', C = 'cloud-1';
const snap = (id: string, capturedAt: string, type: 'daily' | 'weekly' = 'daily') => ({
  tenant_id: T, cloud_id: C, snapshot_id: id, captured_at: capturedAt, snapshot_type: type, schema_version: '1.0.0', canonical_hash: `h-${id}`,
  hash_algorithm: 'sha256', status: 'COMPLETE', clock_source: 'system', scope: { projects_included: ['ALL'], projects_excluded: [] },
  input_provenance: { endpoints_queried: [], available_scopes: [], filters_applied: [] }, missing_data: [], payload: { id },
}) as any;
const run = (id: string, scheduled: string) => ({ tenant_id: T, cloud_id: C, run_id: id, snapshot_type: 'daily', status: 'success', error_code: 'NONE', scheduled_for: scheduled, api_calls_made: 0, rate_limit_hits_count: 0, duration_ms: 1, schema_version: '1.0.0', hash_algorithm: 'sha256', clock_source: 'system' }) as any;
/** What the legacy code wrote: storage.set(key, JSON.stringify(x)) with an ignored { ttl }: plain string, no expiry. */
const legacySet = (key: string, v: unknown) => { h.store.set(key, typeof v === 'string' ? v : JSON.stringify(v)); };

beforeEach(() => { h.store.clear(); fake.reset(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('legacy snapshot and run records are read, never rewritten', () => {
  it('reads, lists and enumerates legacy snapshots and runs (also ones older than the 90-day TTL the old code asked for)', async () => {
    const old = snap('old', '2025-01-01T00:00:00Z'); const recent = snap('recent', '2026-12-01T00:00:00Z');
    legacySet(getSnapshotKey(T, 'old'), old); legacySet(getSnapshotKey(T, 'recent'), recent);
    legacySet(getSnapshotIndexKey(T, 'daily', 0), ['old', 'recent']);
    legacySet(getSnapshotRunKey(T, 'r1'), run('r1', '2025-01-01T00:00:00Z')); legacySet(getSnapshotRunKey(T, 'r2'), run('r2', '2026-12-01T00:00:00Z'));
    const before = new Map(h.store);

    const s = new SnapshotStorage(T, C);
    expect(await s.getSnapshotById('old')).toEqual(old);
    const page = await s.listSnapshots({}, 0, 10);
    expect(page.items.map((x) => x.snapshot_id)).toEqual(['recent', 'old']);
    expect((await new SnapshotLedger(T).getAllSnapshots()).length).toBe(2);
    const runs = await new SnapshotRunStorage(T, C).listRuns({}, 0, 10);
    expect(runs.items.map((r) => r.run_id)).toEqual(['r2', 'r1']);
    expect(await new SnapshotRunStorage(T, C).getRunById('r1')).toMatchObject({ run_id: 'r1' });

    expect(h.store).toEqual(before);                    // byte-identical: nothing rewritten
    expect(fake.calls.set).toEqual([]);                 // and no write was even attempted
    expect(fake.calls.delete).toEqual([]);
  });

  it('tenant isolation: another tenant prefix never lists these records', async () => {
    legacySet(getSnapshotKey(T, 'a'), snap('a', '2026-12-01T00:00:00Z'));
    expect((await new SnapshotStorage('tenant-2', C).listSnapshots()).total_count).toBe(0);
  });

  it('immutability still holds against a legacy record', async () => {
    legacySet(getSnapshotKey(T, 'dup'), snap('dup', '2026-12-01T00:00:00Z'));
    vi.spyOn(ledgerModule, 'appendLedgerBlock_v1').mockResolvedValue({ head: {}, meta: {} });
    await expect(new SnapshotStorage(T, C).createSnapshot(snap('dup', '2026-12-02T00:00:00Z'))).rejects.toThrow(/IMMUTABILITY/);
    expect(JSON.parse(h.store.get(getSnapshotKey(T, 'dup')) as string).captured_at).toBe('2026-12-01T00:00:00Z');
  });

  it('new writes use the legacy value shape (JSON string) and carry NO expiry (the old ttl was ignored: nothing may start expiring)', async () => {
    vi.spyOn(ledgerModule, 'appendLedgerBlock_v1').mockResolvedValue({ head: {}, meta: {} });
    const sn = snap('n1', '2026-12-01T00:00:00Z'); const r = run('rn', '2026-12-01T00:00:00Z');
    await new SnapshotStorage(T, C).createSnapshot(sn); await new SnapshotRunStorage(T, C).createRun(r);
    expect(h.store.get(getSnapshotKey(T, 'n1'))).toBe(JSON.stringify(sn));
    expect(h.store.get(getSnapshotRunKey(T, 'rn'))).toBe(JSON.stringify(r));
    expect(fake.expireOf(getSnapshotKey(T, 'n1'))).toBeUndefined();
    expect(fake.expireOf(getSnapshotRunKey(T, 'rn'))).toBeUndefined();
    for (const c of fake.calls.set) expect(c.options?.ttl).toBeUndefined();
  });
});

describe('retention: making listing work must not start deleting historical evidence', () => {
  const seed = () => { for (let i = 0; i < 5; i++) legacySet(getSnapshotKey(T, `o${i}`), snap(`o${i}`, `2025-0${i + 1}-01T00:00:00Z`)); };
  it('default enforcer reports and deletes nothing', async () => {
    seed(); const before = new Map(h.store);
    const out = await new RetentionEnforcer(T, C).enforceRetention('daily', '2026-12-08T00:00:00Z');
    expect(out.deleted_count).toBe(0);
    expect(out.reason).toMatch(/not enabled.*would delete 5/);
    expect(h.store).toEqual(before); expect(fake.calls.delete).toEqual([]);
  });
  it('works without the second argument (callers on main pass only the type)', async () => {
    seed(); expect((await new RetentionEnforcer(T, C).enforceRetention('daily')).deleted_count).toBe(0);
  });
  it('deletion only with explicit approval in code', async () => {
    seed(); const out = await new RetentionEnforcer(T, C, true).enforceRetention('daily', '2026-12-08T00:00:00Z');
    expect(out.deleted_count).toBe(5);
  });
});

describe('snapshot lock lease', () => {
  const key = `snapshot_lock:${T}:daily:2026-12-08`;
  it('a free key is acquired with an explicit expiry in the record and a platform TTL as clean-up', async () => {
    const l = new DistributedLock(T, 'daily', '2026-12-08');
    expect(await l.acquire()).toBe(true);
    const rec = JSON.parse(h.store.get(key) as string);
    expect(rec.v).toBe(2); expect(Date.parse(rec.expiresAtUtc) - Date.parse(rec.acquiredAtUtc)).toBe(90_000);
    expect(fake.calls.set[0].options).toMatchObject({ keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'SECONDS', value: 180 } });
  });
  it('concurrent acquisition: exactly one wins (atomic create)', async () => {
    const r = await Promise.all([1, 2, 3, 4].map(() => new DistributedLock(T, 'daily', '2026-12-08').acquire()));
    expect(r.filter(Boolean).length).toBe(1);
  });
  it('a lease held by a crashed invocation blocks until it expires, then is taken over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    expect(await new DistributedLock(T, 'daily', '2026-12-08').acquire()).toBe(true); // crash: never released
    vi.setSystemTime(new Date('2026-12-08T10:01:00Z')); // +60 s
    expect(await new DistributedLock(T, 'daily', '2026-12-08').acquire()).toBe(false);
    vi.setSystemTime(new Date('2026-12-08T10:01:31Z')); // +91 s
    const l2 = new DistributedLock(T, 'daily', '2026-12-08');
    expect(await l2.acquire()).toBe(true);
    await l2.release(); expect(h.store.has(key)).toBe(false);
  });
  it('LEGACY record that never expired (ttl ignored): held while within 90 s of its embedded time, taken over after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    legacySet(key, `lock:${T}:${Date.now() - 30_000}:0.123456`);
    expect(await new DistributedLock(T, 'daily', '2026-12-08').acquire()).toBe(false);
    h.store.set(key, `lock:${T}:${Date.now() - 400 * 24 * 3600_000}:0.5`); // a year-old orphan the old code left forever
    expect(await new DistributedLock(T, 'daily', '2026-12-08').acquire()).toBe(true);
  });
  it('unrecognised record is treated as held (fail closed), release by another token never deletes it', async () => {
    h.store.set(key, 'garbage');
    expect(await new DistributedLock(T, 'daily', '2026-12-08').acquire()).toBe(false);
    await new DistributedLock(T, 'daily', '2026-12-08').release(); expect(h.store.get(key)).toBe('garbage');
  });
  it('execute: lock released when the work throws; a second execute on a held key returns null', async () => {
    const l = new DistributedLock(T, 'weekly', '2026-12-07');
    await expect(l.execute(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(h.store.has(`snapshot_lock:${T}:weekly:2026-12-07`)).toBe(false);
    const holder = new DistributedLock(T, 'weekly', '2026-12-07'); await holder.acquire();
    expect(await new DistributedLock(T, 'weekly', '2026-12-07').execute(async () => 'x')).toBeNull();
  });
});

describe('ledger: legacy chain continues, lock is a lease, interrupted append recovers', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const seedLegacyGenesis = () => {
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'hash-1', totalChanges: 0, riskScore: 0, shadowAdmins: 0, unresolvedDrifts: 0 };
    const payloadHash = sha(JSON.stringify(payload, Object.keys(payload).sort()));
    const chainHash = sha(payloadHash + '\n' + '');
    const block = { blockType: 'SNAPSHOT', sequenceId: 1, segmentId: '2026Q3', observedAtUtc: '2026-08-01T00:00:00.000Z', payloadHash, chainHash, payload, previousBlockKey: null };
    const base = 'ft:ledger:v1:' + T;
    legacySet(`${base}:s:2026Q3:b:1`, block); legacySet(`${base}:head`, { ...block, payload: undefined });
    legacySet(`${base}:meta`, { tenantKey: T, createdAtUtc: block.observedAtUtc, lastSnapshotHash: 'hash-1', lastSegmentId: '2026Q3', lastSequenceId: 1, segments: ['2026Q3'] });
    return { chainHash, base };
  };
  const input = (hash: string) => ({ snapshot: { meta: { siteId: T } }, snapshotHash: hash, blockType: 'SNAPSHOT' as const });

  it('a legacy genesis block is extended (sequence 2, chained to the legacy chainHash); the same hash is idempotent', async () => {
    const { chainHash, base } = seedLegacyGenesis();
    const legacyBlock = h.store.get(`${base}:s:2026Q3:b:1`);
    const out = await appendLedgerBlock_v1(input('hash-2'));
    expect(out.head.sequenceId).toBe(2);
    expect(out.head.chainHash).toBe(sha(out.head.payloadHash + '\n' + chainHash));
    expect(h.store.get(`${base}:s:2026Q3:b:1`)).toBe(legacyBlock); // legacy block untouched
    expect((await appendLedgerBlock_v1(input('hash-2'))).head.sequenceId).toBe(2); // idempotent
    expect(h.store.has(`ft:lock:ledger:v1:${T}`)).toBe(false); // lock released
  });
  it('ledger lock record is a lease with an expiry and the legacy ttl is now a real TTL', async () => {
    vi.spyOn(globalThis, 'setTimeout');
    await appendLedgerBlock_v1(input('h-a'));
    const lockSets = fake.calls.set.filter((c: any) => String(c.key).startsWith('ft:lock:ledger'));
    expect(lockSets.length).toBe(1);
    expect(lockSets[0].options).toMatchObject({ ttl: { unit: 'SECONDS', value: 660 }, keyPolicy: 'FAIL_IF_EXISTS' });
  });
  it('LEGACY lock record left by a crashed append (never expired): blocks within 330 s, is taken over after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    const lockKey = `ft:lock:ledger:v1:${T}`;
    legacySet(lockKey, { token: 'old-token', acquiredAtUtc: '2026-12-08T09:59:00.000Z' }); // 60 s old: held
    await expect(appendLedgerBlock_v1(input('h-b'))).rejects.toThrow(/FT_PROOF_LEDGER_LOCK_FAILED_v1/);
    expect(h.store.has(`ft:ledger:v1:${T}:head`)).toBe(false); // nothing appended while held
    legacySet(lockKey, { token: 'old-token', acquiredAtUtc: '2026-12-08T09:50:00.000Z' }); // 10 min old: expired
    const out = await appendLedgerBlock_v1(input('h-b'));
    expect(out.head.sequenceId).toBe(1);
  }, 20_000);
  it('interrupted append (block written, head/meta not): next append recovers and does not duplicate sequence numbers wrongly', async () => {
    // kill after the block write: simulate by failing the head write once
    const real = (kvsMod as any).kvs.set; let failed = false;
    vi.spyOn((kvsMod as any).kvs, 'set').mockImplementation((async (k: string, v: unknown, o?: unknown) => {
      if (!failed && k.endsWith(':head')) { failed = true; throw new Error('killed'); }
      return real(k, v, o);
    }) as any);
    await expect(appendLedgerBlock_v1(input('h-c'))).rejects.toThrow('killed');
    expect(h.store.has(`ft:lock:ledger:v1:${T}`)).toBe(false); // finally released
    expect(h.store.has(`ft:ledger:v1:${T}:head`)).toBe(false);
    const out = await appendLedgerBlock_v1(input('h-c'));       // retry: block 1 is overwritten with the same content, head/meta written
    expect(out.head.sequenceId).toBe(1);
  });
});
