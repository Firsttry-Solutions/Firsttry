/** Integration A: complete KvStore adapter (value guard, TTL classes, create-only, rate-limit normalisation, listing) and EntityStore, over the REAL @forge/kvs SDK (wire emulator) and the harness FakeKvs. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { installKvsWire } from '../../../__mocks__/kvs-wire-emulator';
vi.mock('@forge/kvs', async () => await vi.importActual('@forge/kvs'));
import { kvs, WhereConditions, MetadataField, Filter, FilterConditions } from '@forge/kvs';
import { createWorld, generateTenant, WhereConditions as FakeWhere, Filter as FakeFilter, FilterConditions as FakeFC, KvsError } from '../../../support/scale/index.mts';
import { withEntityQuery } from '../../../support/runtimeA/entityQuery.mts';
import { createForgeKvStore, KvValueTooLargeError, KvPolicyError, normaliseKvError } from '../../../../src/infra/enterprise/forgeKvs';
import { EntityStore, entityKeyOf, validateFtjobValue } from '../../../../src/infra/enterprise/entityStore';
import { chunkKey, jobKey, manifestKey, jobEntityKey, controlRecordKey } from '../../../../src/domain/enterprise/storageKeys';
import { isRateLimited, listAllKeys } from '../../../../src/domain/enterprise/kvPort';

describe('KvStore over the REAL SDK (wire emulator)', () => {
  let wire: ReturnType<typeof installKvsWire>; let kv: ReturnType<typeof createForgeKvStore>;
  beforeEach(() => { wire = installKvsWire(); kv = createForgeKvStore(kvs, WhereConditions.beginsWith, { metadataExpire: MetadataField.EXPIRE_TIME }); });
  const D = 86_400_000;
  it('applies the TTL class of the key: chunks 90 d, manifests 365 d; chain keys 90 d', async () => {
    await kv.set(chunkKey('ds_aaaaaaaa', 0), { a: 1 }); await kv.set(manifestKey('ds_aaaaaaaa'), { a: 1 }); await kv.set('ft:chain:v2:head', { lastIndex: 0, lastHash: 'x' });
    const days = (k: string) => Math.round((Date.parse((wire.store.get(k) as any).expireTime) - Date.now()) / D);
    expect(days(chunkKey('ds_aaaaaaaa', 0))).toBe(90); expect(days(manifestKey('ds_aaaaaaaa'))).toBe(365); expect(days('ft:chain:v2:head')).toBe(90);
  });
  it('refuses an oversize value before any call, an unregistered key, a ttl above 365 d, and writes to entity families', async () => {
    const before = wire.requests.length;
    await expect(kv.set(chunkKey('ds_aaaaaaaa', 1), { s: 'x'.repeat(250 * 1024) })).rejects.toBeInstanceOf(KvValueTooLargeError);
    await expect(kv.set('foreign:key', 1)).rejects.toMatchObject({ code: 'KV_KEY_NOT_REGISTERED' });
    await expect(kv.set(manifestKey('ds_aaaaaaaa'), 1, { ttl: { unit: 'DAYS', value: 366 } })).rejects.toMatchObject({ code: 'KV_TTL_ABOVE_CEILING' });
    await expect(kv.set(jobEntityKey('job_entity01'), {})).rejects.toBeInstanceOf(KvPolicyError);
    expect(wire.requests.length).toBe(before);
  });
  it('create-only: a second create fails with a conflict the publication layer recognises; plain set overwrites', async () => {
    await kv.set(jobKey('job_create01'), { v: 1 }, { failIfExists: true });
    await expect(kv.set(jobKey('job_create01'), { v: 2 }, { failIfExists: true })).rejects.toMatchObject({ responseDetails: { status: 409 } });
    expect(await kv.get(jobKey('job_create01'))).toEqual({ v: 1 });
    await kv.set(jobKey('job_create01'), { v: 3 }); expect(await kv.get(jobKey('job_create01'))).toEqual({ v: 3 });
  });
  it('lists by prefix with a cursor across pages and reports expiry metadata', async () => {
    for (let i = 0; i < 7; i++) await kv.set(chunkKey('ds_listing01', i), { i });
    const keys = await listAllKeys(kv, 'ft:gov:v1:chunk:ds_listing01:');
    expect(keys).toHaveLength(7);
    const m = await kv.getWithMeta(chunkKey('ds_listing01', 0));
    expect(m!.expireAtMs! - Date.now()).toBeGreaterThan(89 * D);
    expect(await kv.getWithMeta(chunkKey('ds_listing01', 99))).toBeUndefined();
  });
  it('a 429 from the SDK becomes RATE_LIMITED for the publication layer; other errors are untouched', () => {
    const e: any = Object.assign(new Error('slow'), { code: 'X', responseDetails: { status: 429 } });
    expect(isRateLimited(normaliseKvError(e))).toBe(true);
    const o: any = Object.assign(new Error('boom'), { responseDetails: { status: 500 } });
    expect(isRateLimited(normaliseKvError(o))).toBe(false);
  });
});

describe('EntityStore and entity-family routing over the harness FakeKvs', () => {
  let w: any; let api: any; let es: EntityStore; let kv: ReturnType<typeof createForgeKvStore>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    w = createWorld({ tenant: generateTenant('small', { seed: 'rtA-ent' }), onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
    api = withEntityQuery(w.kvs);
    es = new EntityStore({ kvs: api, Filter: FakeFilter as any, FilterConditions: FakeFC as any });
    kv = createForgeKvStore(api, FakeWhere.beginsWith, { entities: es, metadataExpire: 'EXPIRE_TIME' });
  });
  const job = (seq: number, extra: any = {}) => ({ role: 'JOB', phase: 'ACTIVE', state: 'QUEUED', seq, createdAt: 1, updatedAt: seq, ...extra });
  it('create-if-absent returns the existing record; compare-and-set on seq has exactly one winner; stale and absent are explicit', async () => {
    expect(await es.createIfAbsent('job:job_entity01', job(0))).toEqual({ created: true });
    expect(await es.createIfAbsent('job:job_entity01', job(5))).toMatchObject({ created: false, existing: { seq: 0 } });
    const [a, b] = await w.clock.run(() => Promise.all([es.compareAndSet('job:job_entity01', 0, job(1, { state: 'RUNNING' })), es.compareAndSet('job:job_entity01', 0, job(1, { state: 'FAILED' }))]));
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const loser = a.ok ? b : a; expect(loser).toMatchObject({ ok: false, reason: 'CONFLICT' });
    expect(await es.compareAndSet('job:absent0001', 0, job(1))).toMatchObject({ ok: false, reason: 'ABSENT' });
    await expect(es.compareAndSet('job:job_entity01', 1, job(5))).rejects.toThrow('ENTITY_SEQ_NOT_NEXT');
  });
  it('a lost response after an applied conditional write is resolved by reading back (ok), not reported as failure', async () => {
    await es.createIfAbsent('job:job_entity02', job(0));
    w.faults.failWrite(w.meter.writeOps().length + 1, { when: 'after', ops: ['transact'] });
    expect(await es.compareAndSet('job:job_entity02', 0, job(1))).toEqual({ ok: true });
  });
  it('validates against the manifest attribute types; control records carry no TTL; the platform refuses unknown attributes too', async () => {
    expect(validateFtjobValue({ seq: 1.5 })).toContain('SEQ_INVALID');
    expect(validateFtjobValue({ seq: 1, bogus: 1 })).toContain('UNKNOWN_ATTRIBUTE:bogus');
    await es.createIfAbsent('control', { seq: 0, record: { v: 1 } });
    expect(w.kvs.rawExpire?.('control') ?? null).toBeNull();
    await expect(es.createIfAbsent('job:bad000001', { seq: 0, bogus: 1 } as any)).rejects.toThrow('ENTITY_VALUE_INVALID');
  });
  it('the KvStore routes entity families: get, list (namespace listing includes them), delete; plain listing is unaffected', async () => {
    await es.createIfAbsent('job:job_entity01', job(0)); await es.createIfAbsent('control', { seq: 0 });
    await kv.set(jobKey('job_plain0001'), { v: 1 });
    expect(entityKeyOf(jobEntityKey('job_entity01'))).toEqual({ family: 'JOB_ENTITY', entityKey: 'job:job_entity01' });
    expect(await kv.get(jobEntityKey('job_entity01'))).toMatchObject({ seq: 0 });
    expect(await kv.get(controlRecordKey('installation'))).toMatchObject({ seq: 0 });
    const all = await listAllKeys(kv, 'ft:gov:v1:');
    expect(all.sort()).toEqual([controlRecordKey('installation'), jobEntityKey('job_entity01'), jobKey('job_plain0001')].sort());
    await kv.delete(jobEntityKey('job_entity01')); await kv.delete(controlRecordKey('installation'));
    expect(await listAllKeys(kv, 'ft:gov:v1:')).toEqual([jobKey('job_plain0001')]);
  });
  it('listing entity families without an entity store fails loudly, never as "none"', async () => {
    const bare = createForgeKvStore(api, FakeWhere.beginsWith, { metadataExpire: 'EXPIRE_TIME' });
    await expect(bare.list('ft:gov:v1:', null, 50)).rejects.toMatchObject({ code: 'ENTITY_LISTING_NOT_CONFIGURED' });
  });
  it('the 240 KiB / key limits of the harness are never hit by the adapter guard first being bypassed', async () => {
    await expect(kv.set(chunkKey('ds_big00001', 0), { s: 'y'.repeat(241 * 1024) })).rejects.toBeInstanceOf(KvValueTooLargeError);
    expect(w.meter.writeOps()).toHaveLength(0);
    void KvsError;
  });
});
