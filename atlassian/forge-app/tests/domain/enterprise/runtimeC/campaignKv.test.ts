/** CampaignKv adapter over the scale-harness FakeKvs through the real forgeKvsAdapter: create-only, successor-slot CAS head, logical listing, TTL class, faults. */
import { describe, it, expect } from 'vitest';
import { createWorld, WhereConditions, KvsError } from '../../../support/scale/index.mts';
import { forgeKvsAdapter } from '../../../../src/infra/enterprise/forgeKvs';
import { createCampaignKv } from '../../../../src/infra/enterprise/campaignKv';
import { lineageHeadKey, recordKey, templateKey } from '../../../../src/domain/enterprise/storageKeys';

const id = (c: string, p = 'cmp') => `${p}_${c.repeat(32)}`;
const setup = () => {
  const world = createWorld({ tenant: 'small', autoDrive: true });
  const kv = createCampaignKv(forgeKvsAdapter(world.kvs.kvs, WhereConditions.beginsWith));
  return { world, kv };
};
const HEAD = lineageHeadKey('CAMPAIGN', id('a'));

describe('record keys are create-only with the audit-period TTL class', () => {
  it('first write wins, a duplicate returns false and never overwrites, the TTL is 365 days', async () => {
    const { world, kv } = setup(); const k = recordKey('CAMPAIGN', id('b'));
    expect(await kv.createIfAbsent(k, 'one')).toBe(true);
    expect(await kv.createIfAbsent(k, 'two')).toBe(false);
    expect(await kv.get(k)).toBe('one');
    const ttl = world.kvs.rawExpire(k) as number; expect(Math.abs(ttl - world.clock.now() - 365 * 86_400_000)).toBeLessThan(1000);
    expect(await kv.get(recordKey('CAMPAIGN', id('c')))).toBeNull();
    expect(await kv.createIfAbsent(templateKey(id('d')), 't')).toBe(true);
  });
  it('a key outside the governance families is refused; a non-string stored value is an explicit error; CAS on a record key is refused', async () => {
    const { world, kv } = setup();
    await expect(kv.createIfAbsent('foreign:key', 'x')).rejects.toThrow('CAMPAIGN_KV_KEY_NOT_IN_A_GOVERNANCE_FAMILY');
    world.kvs.rawSet(recordKey('CAMPAIGN', id('e')), { not: 'a string' });
    await expect(kv.get(recordKey('CAMPAIGN', id('e')))).rejects.toThrow('CAMPAIGN_KV_VALUE_NOT_A_STRING');
    await expect(kv.compareAndSet(recordKey('CAMPAIGN', id('f')), null, 'x')).rejects.toThrow('CAMPAIGN_KV_CAS_ONLY_FOR_HEAD_KEYS');
  });
});

describe('head pointer: create-only slots give compare-and-set', () => {
  it('create, advance, stale expected fails, nothing is overwritten', async () => {
    const { world, kv } = setup();
    expect(await kv.get(HEAD)).toBeNull();
    expect(await kv.compareAndSet(HEAD, 'v1', 'v2')).toBe(false);          // absent head
    expect(await kv.createIfAbsent(HEAD, 'v1')).toBe(true);
    expect(await kv.createIfAbsent(HEAD, 'other')).toBe(false);
    expect(await kv.compareAndSet(HEAD, 'v1', 'v2')).toBe(true);
    expect(await kv.compareAndSet(HEAD, 'v1', 'v3')).toBe(false);            // stale
    expect(await kv.compareAndSet(HEAD, null, 'v3')).toBe(false);
    expect(await kv.get(HEAD)).toBe('v2');
    expect(await kv.compareAndSet(HEAD, 'v2', 'v3')).toBe(true);
    expect(world.kvs.rawKeys(HEAD)).toEqual([`${HEAD}:h:0000000001`, `${HEAD}:h:0000000002`, `${HEAD}:h:0000000003`]);
    expect(world.kvs.rawGet(`${HEAD}:h:0000000001`)).toBe('v1');             // history kept
  });
  it('HOSTILE: concurrent CAS from the same expected value: exactly one winner', async () => {
    const { world, kv } = setup();
    await kv.createIfAbsent(HEAD, 'v1');
    const r = await world.clock.run(() => Promise.all(Array.from({ length: 6 }, (_, i) => kv.compareAndSet(HEAD, 'v1', `w${i}`))));
    expect(r.filter(Boolean)).toHaveLength(1);
    expect(world.kvs.rawKeys(`${HEAD}:h:`)).toHaveLength(2);
  });
  it('a lagging listing cannot make a stale CAS succeed: forward probing finds the real head', async () => {
    const { world, kv } = setup();
    await kv.createIfAbsent(HEAD, 'v1'); await kv.compareAndSet(HEAD, 'v1', 'v2');
    world.kvs.rawSet(`${HEAD}:h:0000000003`, 'v3');           // written by another invocation, not yet in any listing we saw
    expect(await kv.get(HEAD)).toBe('v3');
    expect(await kv.compareAndSet(HEAD, 'v2', 'x')).toBe(false);
  });
  it('an expired older slot does not hide the newest slot', async () => {
    const { world, kv } = setup();
    await kv.createIfAbsent(HEAD, 'v1'); await kv.compareAndSet(HEAD, 'v1', 'v2');
    world.kvs.rawDelete(`${HEAD}:h:0000000001`);
    expect(await kv.get(HEAD)).toBe('v2');
  });
});

describe('listing', () => {
  it('lists one logical head per campaign with offset cursors, and other prefixes straight through', async () => {
    const { world, kv } = setup();
    const ids = ['a', 'b', 'c', 'd', 'e'].map(c => id(c));
    for (const i of ids) { const h = lineageHeadKey('CAMPAIGN', i); await kv.createIfAbsent(h, 'v1'); await kv.compareAndSet(h, 'v1', 'v2'); await kv.compareAndSet(h, 'v2', 'v3'); }
    const prefix = lineageHeadKey('CAMPAIGN', ids[0]).slice(0, lineageHeadKey('CAMPAIGN', ids[0]).indexOf('cmp_'));
    const seen: string[] = []; let cursor: string | null = null;
    for (let i = 0; i < 10; i++) { const p: { keys: string[]; next: string | null } = await kv.listKeys(prefix, cursor, 2); seen.push(...p.keys); expect(p.keys.length).toBeLessThanOrEqual(2); cursor = p.next; if (!cursor) break; }
    expect(seen).toEqual(ids.map(i => lineageHeadKey('CAMPAIGN', i)));
    await expect(kv.listKeys(prefix, 'garbage', 2)).rejects.toThrow('CAMPAIGN_KV_CURSOR_INVALID');
    await kv.createIfAbsent(templateKey(id('9')), 't');
    expect((await kv.listKeys('ft:gov:v1:tpl:', null, 10)).keys).toEqual([templateKey(id('9'))]);
    void world;
  });
});

describe('faults propagate', () => {
  it('a rate limit and a killed write surface unchanged; a failed write leaves no slot', async () => {
    const { world, kv } = setup();
    world.faults.failWrite(1, { when: 'before' });
    await expect(kv.createIfAbsent(HEAD, 'v1')).rejects.toBeInstanceOf(KvsError);
    expect(world.kvs.rawKeys('ft:gov:v1:head:')).toEqual([]);
    expect(await kv.createIfAbsent(HEAD, 'v1')).toBe(true);
  });
});
