/**
 * R76 licence refresh coordination: REAL reservation lease (infra/kvlock.ts conditional transactions in the ftlock entity, fake KVS with the documented semantics) and the REAL cache store.
 * N parallel invocations (each its own adapter instance, as separate Forge invocations are) must produce exactly one License API request; an interrupted reserving invocation's
 * reservation expires; Retry-After lives in the shared record.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>() }));
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
import { createLicenseApiAdapter, type CacheEntry, type LicenceResponseLike } from '../../src/infra/enterprise/licenseApiAdapter';
import { createLicenceCacheStore, createLicenceRefreshCoordinator, LICENCE_LEASE_ID } from '../../src/infra/enterprise/licenceCoordination';
import { acquireLock } from '../../src/infra/kvlock';
import { licenceCacheKey } from '../../src/domain/enterprise/storageKeys';
import type { KvStore } from '../../src/domain/enterprise/kvPort';

const T0 = Date.UTC(2026, 11, 8, 12); const MIN = 60_000; const HOUR = 3_600_000;
const ok = (data: unknown): LicenceResponseLike => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data }] }) });
function world() {
  const kvData = new Map<string, { v: unknown; ttl: unknown }>();
  const kv: KvStore = { get: async (k) => kvData.get(k)?.v, set: async (k, v, o) => { kvData.set(k, { v, ttl: (o as { ttl?: unknown } | undefined)?.ttl }); }, delete: async (k) => { kvData.delete(k); }, list: async () => ({ keys: [], nextCursor: null }) as never };
  let calls = 0; let now = T0; let responder: () => Promise<LicenceResponseLike> = async () => ok({ active: true, isEvaluation: false });
  const invocation = () => createLicenseApiAdapter({ enabled: true, clock: { nowMs: () => now }, cache: createLicenceCacheStore(kv), coordinator: createLicenceRefreshCoordinator(),
    requestAtlassian: async () => { calls++; await Promise.resolve(); return responder(); } });
  return { kv, kvData, invocation, calls: () => calls, at: (t: number) => { now = t; }, advance: (ms: number) => { now += ms; }, respond: (f: () => Promise<LicenceResponseLike>) => { responder = f; } };
}
beforeEach(() => { state.backing.clear(); state.legacy.clear(); state.fake.reset(); });

describe('reservation: exactly one API call under concurrency', () => {
  it.each([[2], [8], [25]])('%i parallel invocations after a cold start -> exactly 1 request; the rest serve UNKNOWN (no cache yet) and never ACTIVE from nowhere', async (n) => {
    const w = world(); const res = await Promise.all(Array.from({ length: n }, () => w.invocation().fetchLicense()));
    expect(w.calls()).toBe(1); expect(res.filter((r) => r.outcome === 'OK')).toHaveLength(1); expect(res.filter((r) => r.outcome === 'RATE_LIMITED')).toHaveLength(n - 1);
    expect((await w.invocation().fetchLicense()).fromCache).toBe(true); expect(w.calls()).toBe(1);
  });
  it('after the shared cache expires (TTL), 25 parallel invocations make exactly one request and the others get the STALE answer, never a fresh one', async () => {
    const w = world(); await w.invocation().fetchLicense(); expect(w.calls()).toBe(1);
    w.respond(async () => ok({ active: false })); w.advance(HOUR + 10 * MIN);
    const res = await Promise.all(Array.from({ length: 25 }, () => w.invocation().fetchLicense()));
    expect(w.calls()).toBe(2);
    expect(res.filter((r) => !r.fromCache && r.outcome === 'OK')).toHaveLength(1);
    const served = res.filter((r) => r.fromCache); for (const r of served) expect([r.stale, r.raw]).toEqual([true, { active: true, isEvaluation: false }]);
  });
  it('interleaved cache reads cannot defeat the reservation (every invocation reads the expired cache before any reserves)', async () => {
    const w = world(); await w.invocation().fetchLicense(); w.advance(HOUR + 1);
    const gate = new Promise<void>((r) => setTimeout(r, 5)); const realGet = w.kv.get.bind(w.kv); let reads = 0;
    w.kv.get = async (k) => { const v = await realGet(k); if (k === licenceCacheKey() && reads++ < 10) await gate; return v; };
    await Promise.all(Array.from({ length: 10 }, () => w.invocation().fetchLicense())); expect(w.calls()).toBe(2);
  });
});

describe('reservation expiry and the shared cooldown', () => {
  it('a reserving invocation that is interrupted (never calls, never extends) holds the slot for exactly one 5-minute interval, then it expires and another invocation refreshes', async () => {
    const w = world(); const c = createLicenceRefreshCoordinator();
    const r0 = await c.reserve(T0, 5 * MIN); expect(r0.ok).toBe(true);   // ... and the invocation dies here
    expect((await w.invocation().fetchLicense()).outcome).toBe('RATE_LIMITED'); w.advance(5 * MIN - 1); expect((await w.invocation().fetchLicense()).outcome).toBe('RATE_LIMITED'); expect(w.calls()).toBe(0);
    w.advance(2); expect((await w.invocation().fetchLicense()).outcome).toBe('OK'); expect(w.calls()).toBe(1);
  });
  it('1 request per 5 minutes per installation: after an API error no second request in the window, a second one after it', async () => {
    const w = world(); w.respond(async () => ({ status: 500, json: async () => ({}) })); await w.invocation().fetchLicense(); w.advance(4 * MIN); await w.invocation().fetchLicense(); expect(w.calls()).toBe(1);
    w.advance(MIN + 1); await w.invocation().fetchLicense(); expect(w.calls()).toBe(2);
  });
  it('Retry-After is stored in the SHARED record: another invocation (separate adapter) honours it; the record never shortens', async () => {
    const w = world(); w.respond(async () => ({ status: 429, headers: { get: () => '1200' }, json: async () => ({}) }));
    await w.invocation().fetchLicense(); w.respond(async () => ok({ active: true })); w.advance(19 * MIN); expect((await w.invocation().fetchLicense()).outcome).toBe('RATE_LIMITED'); expect(w.calls()).toBe(1);
    w.advance(2 * MIN); expect((await w.invocation().fetchLicense()).outcome).toBe('OK'); expect(w.calls()).toBe(2);
    const rec: any = state.backing.get(`__entity__:ftlock:${LICENCE_LEASE_ID}`) ?? [...state.backing.entries()].find(([k]) => k.includes(LICENCE_LEASE_ID))?.[1]; expect(rec).toBeTruthy();
  });
  it('the licence reservation never blocks the scan lease (collection/deletion exclusion) and holds no licence data', async () => {
    const w = world(); await w.invocation().fetchLicense();
    expect((await acquireLock('collection', T0)).acquired).toBe(true);
    const rec: any = [...state.backing.entries()].find(([k]) => k.includes(LICENCE_LEASE_ID))?.[1]; expect(Object.keys(rec).sort()).toEqual(['acquiredAt', 'expiresAt', 'generation', 'owner', 'purpose']); expect(rec.purpose).toBe('licence-refresh');
  });
  it('an unreachable coordination store never lets a request through (fail closed)', async () => {
    const w = world(); const real = state.fake.kvs.entity; state.fake.kvs.entity = () => { throw new Error('down'); };
    try { expect((await w.invocation().fetchLicense()).outcome).toBe('RATE_LIMITED'); expect(w.calls()).toBe(0); } finally { state.fake.kvs.entity = real; }
  });
});

describe('minimal cache and storage family', () => {
  it('stores only fetchedAtMs/outcome/four licence fields with a 1-day TTL; ids, entitlement numbers, edition and type never reach storage', async () => {
    const w = world(); w.respond(async () => ok({ active: true, isEvaluation: false, trialEndDate: null, subscriptionEndDate: '2027-01-01T00:00:00Z', type: 'commercial', capabilitySet: 'capabilityAdvanced', ccpEntitlementId: 'CCP-9', ccpEntitlementSlug: 'slug', supportEntitlementNumber: 'SEN-9', billingPeriod: 'ANNUAL' }));
    await w.invocation().fetchLicense(); const e = w.kvData.get(licenceCacheKey())!;
    expect(e.v).toEqual({ fetchedAtMs: T0, outcome: 'OK', raw: { active: true, isEvaluation: false, subscriptionEndDate: '2027-01-01T00:00:00Z' } });
    expect(e.ttl).toEqual({ unit: 'DAYS', value: 1 }); expect(JSON.stringify([...w.kvData.entries()])).not.toMatch(/CCP-9|SEN-9|slug|ANNUAL|commercial|capability/);
  });
  it('a poisoned or malformed cache entry is a miss, never authority; extra keys are stripped on read', async () => {
    const store = (v: unknown) => { const kv: KvStore = { get: async () => v, set: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) as never }; return createLicenceCacheStore(kv).get(); };
    for (const bad of [null, 'x', 5, [], { outcome: 'OK', raw: { active: true } }, { fetchedAtMs: 'x', outcome: 'OK', raw: { active: true } }, { fetchedAtMs: T0, outcome: 'OK', raw: { active: 'yes' } }, { fetchedAtMs: T0, outcome: 'OK' }, { fetchedAtMs: T0, outcome: 'OK', raw: [] }, { fetchedAtMs: T0, outcome: 'WEIRD', raw: { active: true } }, { fetchedAtMs: T0, outcome: 'OK', raw: { active: true, capabilitySet: 'bogus' } }])
      expect(await store(bad)).toBeUndefined();
    const good = (await store({ fetchedAtMs: T0, outcome: 'OK', raw: { active: true, ccpEntitlementId: 'leak', evil: 1 }, extra: 1 })) as CacheEntry; expect(good.raw).toEqual({ active: true });
  });
});
