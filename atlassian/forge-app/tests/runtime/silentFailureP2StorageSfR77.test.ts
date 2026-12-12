// Silent-failure P2 (R77): phase 4 timeline, phase 6 storage and lock, storage write guard and licence cache report their failures.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const KV = vi.hoisted(() => ({ m: new Map<string, unknown>(), failGet: null as RegExp | null, failSet: null as RegExp | null, failDelete: false, listThrows: false, listItems: [] as Array<{ key: string; value: unknown }> }));
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k: string) => { if (KV.failGet && KV.failGet.test(k)) throw new Error('KVS_GET_DOWN'); return KV.m.has(k) ? KV.m.get(k) : undefined; },
    set: async (k: string, v: unknown) => { if (KV.failSet && KV.failSet.test(k)) throw new Error('KVS_SET_DOWN'); KV.m.set(k, v); },
    delete: async (k: string) => { if (KV.failDelete) throw new Error('KVS_DELETE_DOWN'); KV.m.delete(k); },
  };
  return { kvs, default: kvs };
});
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => { if (KV.listThrows) throw new Error('LIST_DOWN'); return KV.listItems; } }));

import { detectChanges, detectChangesOutcome, updateSchedulerState, updateMetricsSnapshot } from '../../src/phase4/timeline';
import { DistributedLock } from '../../src/phase6/distributed_lock';
import { SnapshotRunStorage, SnapshotStorage } from '../../src/phase6/snapshot_storage';
import { guardStorageClient, guardStats, resetGuardStats } from '../../src/infra/storageWriteGuard';
import { createLicenseApiAdapter } from '../../src/infra/enterprise/licenseApiAdapter';

beforeEach(() => { KV.m.clear(); KV.failGet = null; KV.failSet = null; KV.failDelete = false; KV.listThrows = false; KV.listItems = []; });

describe('phase 4 timeline (SF-P2)', () => {
  it('a metrics read failure is {ok:false, code}, not an empty change list; the legacy form still returns []', async () => {
    KV.failGet = /./;
    const o = await detectChangesOutcome('cloud-1', { workflowCount: 3 });
    expect(o).toMatchObject({ ok: false }); expect((o as { code: string }).code).toBeTruthy();
    expect(await detectChanges('cloud-1', { workflowCount: 3 })).toEqual([]);
    KV.failGet = null; expect(await detectChangesOutcome('cloud-1', { workflowCount: 3 })).toEqual({ ok: true, changes: [] });
  });
  it('scheduler state and metrics snapshot report saved:false with a code when the write fails', async () => {
    KV.failSet = /./;
    expect(await updateMetricsSnapshot('cloud-1', { a: 1 })).toMatchObject({ saved: false });
    expect(await updateSchedulerState('cloud-1', { success: true, changesDetected: 0, events: [], executedAt: new Date().toISOString() } as never)).toMatchObject({ saved: false });
    KV.failSet = null;
    expect(await updateMetricsSnapshot('cloud-1', { a: 1 })).toEqual({ saved: true });
  });
});

describe('phase 6 lock and storage (SF-P2)', () => {
  it('release reports a failed delete and a lock it does not hold', async () => {
    const lock = new DistributedLock('t1', 'daily' as never, '2026-12-01'); expect(await lock.acquire()).toBe(true);
    KV.failDelete = true; expect(await lock.release()).toMatchObject({ released: false, code: expect.any(String) });
    KV.failDelete = false; expect(await lock.release()).toEqual({ released: true });
    expect(await lock.release()).toEqual({ released: false });
  });
  it('a failed listing is list_error (an empty list is not proof of absence); unreadable items are counted', async () => {
    const runs = new SnapshotRunStorage('t1', 'c1');
    KV.listThrows = true;
    expect(await runs.listRuns()).toMatchObject({ items: [], total_count: 0, list_error: expect.any(String) });
    expect(await new SnapshotStorage('t1', 'c1').listSnapshots()).toMatchObject({ items: [], list_error: expect.any(String) });
    KV.listThrows = false; KV.listItems = [{ key: 'k1', value: 1 }]; KV.m.set('k1', '{not json');
    const r: any = await new SnapshotStorage('t1', 'c1').listSnapshots(); expect(r.list_error).toBeUndefined(); expect(r.unreadable_items).toBe(1);
  });
});

describe('storage write guard (SF-P2)', () => {
  it('a method that cannot be wrapped is counted, not silently left unguarded', () => {
    resetGuardStats();
    const client: Record<string, unknown> = { set: async () => undefined };
    Object.defineProperty(client, 'setSecret', { get() { throw new Error('LAZY_CLIENT'); }, configurable: true });
    expect(guardStorageClient(client as never, () => 'DETECT')).toBe(true);
    expect(guardStats().unwrappedMethods).toBeGreaterThanOrEqual(1);
  });
});

describe('licence cache faults (SF-P2)', () => {
  const T0 = Date.UTC(2026, 11, 8, 12);
  const mk = (cache: { get: () => Promise<undefined>; set: () => Promise<void> }) => createLicenseApiAdapter({
    enabled: true, clock: { nowMs: () => T0 }, cache: cache as never,
    coordinator: { reserve: async () => ({ ok: true, token: 't' }), extend: async () => undefined } as never,
    requestAtlassian: async () => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data: { active: true, isEvaluation: false } }] }) }),
    expectedAppId: 'a1',
  } as never);
  it('a cache that cannot be read or written is named in the reason; a healthy cache leaves the reason unchanged', async () => {
    const bad = await mk({ get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } }).fetchLicense();
    expect(bad.outcome).toBe('OK'); expect(bad.reason).toContain('CACHE_READ_FAILED'); expect(bad.reason).toContain('CACHE_WRITE_FAILED');
    const good = await mk({ get: async () => undefined, set: async () => undefined }).fetchLicense();
    expect(good.reason).not.toContain('CACHE_');
  });
});
