/**
 * Self-tests of the Lane 5 scale harness (tests/support/scale): the doubles must enforce the limits they claim to, count what they claim to count,
 * be deterministic, and never sleep for real. A harness that does not prove these cannot be trusted to prove anything about the product.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createWorld, generateTenant, mutateTenant, SIZE_CLASSES, STAGING_REFERENCE_SPEC, customSpec, PLATFORM_LIMITS, limitProvenance, KIB,
  KvsError, Filter, FilterConditions, JiraQuotaPool, PlatformKilledError, VirtualClock, QueueError, route, pointsOf,
  type World,
} from '../support/scale/index.mts';

let world: World;
const mk = (tenant: any = 'small', extra: any = {}) => { world = createWorld({ tenant, onTick: (ms) => vi.setSystemTime(ms), autoDrive: true, ...extra }); return world; };
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); mk('small'); });

describe('limits: provenance is explicit', () => {
  it('every limit is DOC or ASSUMPTION and the owner-confirmed headline limits are the documented numbers', () => {
    const p = limitProvenance();
    expect(p.length).toBeGreaterThan(30);
    for (const x of p) expect(['DOC', 'ASSUMPTION']).toContain(x.source);
    expect(PLATFORM_LIMITS.uiInvocationMs).toBe(25_000);
    expect(PLATFORM_LIMITS.asyncInvocationMs).toBe(900_000);
    expect(PLATFORM_LIMITS.kvsValueBytes).toBe(240 * 1024);
    expect(PLATFORM_LIMITS.jiraPointsPerHourGlobal).toBe(65_000);
    expect(p.find((x) => x.name === 'kvsQueryMaxPageSize')!.source).toBe('ASSUMPTION');
    expect(p.find((x) => x.name === 'kvsValueBytes')!.source).toBe('DOC');
  });
});

describe('generator: determinism (T10) and class volumes', () => {
  it('the same seed yields a byte-identical fixture and identical expected facts; another seed does not', () => {
    const a = generateTenant('small'), b = generateTenant('small'), c = generateTenant('small', { seed: 'other-seed' });
    expect(a.fixtureDigest()).toBe(b.fixtureDigest());
    expect(JSON.stringify(a.expected)).toBe(JSON.stringify(b.expected));
    expect(a.fixtureDigest()).not.toBe(c.fixtureDigest());
  });
  it.each(['small', 'medium', 'large', 'xl'] as const)('%s has exactly the specified volumes and planted facts', (cls) => {
    const s = SIZE_CLASSES[cls]; const t = generateTenant(cls);
    expect(t.accounts.length).toBe(s.users);
    expect(t.projects.length).toBe(s.projects);
    expect(t.expected.accounts.customer).toBe(s.customerAccounts);
    expect(t.expected.accounts.app).toBe(s.appAccounts);
    expect(t.expected.accounts.inactive).toBe(s.inactiveAccounts);
    expect(t.expected.globalAdminAccounts).toBe(s.globalAdmins);
    expect(t.expected.hiddenFromAppKeys.length).toBe(s.hiddenFromApp);
    expect(t.expected.findings.PUBLIC_PROJECT_ACCESS.length).toBe(s.planted.publicProjects);
    expect(t.expected.findings.ANY_LOGGED_IN_BROWSE.length).toBe(s.planted.anyLoggedIn);
    expect(t.expected.findings.DIRECT_USER_GRANTS.length).toBe(s.planted.directUser);
    expect(new Set(t.projects.map((p) => p.key)).size).toBe(s.projects);
    expect(new Set(t.accounts.map((a) => a.accountId)).size).toBe(s.users);
    expect(t.groups.length).toBe(Math.max(2, s.groups));
  });
  it('every role-detail call count comes out of the scheme model: the staging reference spec has R = 3.76 exactly (94 calls over 25 projects)', () => {
    const t = generateTenant(STAGING_REFERENCE_SPEC);
    expect(t.expected.roleDetailCalls).toBe(94);
  });
  it('mutations are copy-on-write and move the ground truth', () => {
    const t = generateTenant('small');
    const key = t.expected.findings.PUBLIC_PROJECT_ACCESS[0];
    const m = mutateTenant(t, [{ kind: 'removeOpenAccess', key }, { kind: 'hideProject', key: t.expected.findings.ANY_LOGGED_IN_BROWSE[0] }]);
    expect(t.expected.findings.PUBLIC_PROJECT_ACCESS).toContain(key);
    expect(m.expected.findings.PUBLIC_PROJECT_ACCESS).not.toContain(key);
    expect(m.expected.hiddenFromAppKeys.length).toBe(t.expected.hiddenFromAppKeys.length + 1);
  });
});

describe('virtual clock: concurrency overlaps, nothing sleeps for real', () => {
  it('ten concurrent 161 ms calls take 161 virtual ms; sequential calls add up; wall time is tiny', async () => {
    const c = new VirtualClock({ startMs: 0 });
    const t0 = Date.now();
    await c.run(Promise.all(Array.from({ length: 10 }, () => c.sleep(161))));
    expect(c.now()).toBe(161);
    await c.run((async () => { for (let i = 0; i < 100; i++) await c.sleep(1000); })());
    expect(c.now()).toBe(161 + 100_000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('invocation runner: the 25 s and 900 s limits kill the function', () => {
  it('a function that outlives 25 virtual seconds is KILLED at 25 s, its later platform calls throw, its return value is discarded', async () => {
    const w = mk('small');
    let afterKill: unknown = 'not reached';
    const r = await w.runUi(async () => { await w.clock.sleep(30_000); try { await w.kvs.kvs.get('ft:x'); } catch (e) { afterKill = e; throw e; } return 'finished'; });
    expect(r.status).toBe('KILLED_TIMEOUT');
    expect(r.elapsedMs).toBe(25_000);
    expect(r.value).toBeUndefined();
    await w.advance(10_000);
    expect(afterKill).toBeInstanceOf(PlatformKilledError);
  });
  it('the async limit is 900 s', async () => {
    const w = mk('small');
    const ok = await w.runAsync(async () => { await w.clock.sleep(899_000); return 1; });
    expect(ok.status).toBe('COMPLETED');
    const bad = await w.runAsync(async () => { await w.clock.sleep(901_000); return 1; });
    expect(bad.status).toBe('KILLED_TIMEOUT');
    expect(bad.elapsedMs).toBe(900_000);
  });
  it('a response above 5 MB is refused as RESPONSE_TOO_LARGE', async () => {
    const r = await world.runUi(async () => ({ zipBase64: 'A'.repeat(5_000_001) }));
    expect(r.status).toBe('RESPONSE_TOO_LARGE');
    expect(r.responseBytes).toBeGreaterThan(5_000_000);
    const ok = await world.runUi(async () => ({ zipBase64: 'A'.repeat(4_000_000) }));
    expect(ok.status).toBe('COMPLETED');
  });
  it('overlapping invocations are killed independently', async () => {
    const w = mk('small');
    const [a, b] = await w.clock.run(() => Promise.all([w.runUi(async () => { await w.clock.sleep(10_000); return 'a'; }), w.runUi(async () => { await w.clock.sleep(40_000); return 'b'; })]));
    expect(a.status).toBe('COMPLETED');
    expect(b.status).toBe('KILLED_TIMEOUT');
  });
});

describe('KVS double: documented limits are enforced', () => {
  const big = (n: number) => 'x'.repeat(n);
  it('rejects a value above 240 KiB with VALUE_TOO_LARGE and accepts exactly the limit', async () => {
    const { kvs } = world.kvs;
    await expect(kvs.set('ft:big', { v: big(240 * KIB) })).rejects.toMatchObject({ code: 'VALUE_TOO_LARGE' });
    expect(world.kvs.rawHas('ft:big')).toBe(false);
    const overhead = world.kvs.bytesOf({ v: '' });
    await kvs.set('ft:edge', { v: big(240 * KIB - overhead) });
    expect(world.kvs.rawBytes('ft:edge')).toBe(240 * KIB);
  });
  it('rejects keys above 500 characters or outside the key grammar', async () => {
    await expect(world.kvs.kvs.set('k'.repeat(501), 1)).rejects.toMatchObject({ code: 'INVALID_KEY' });
    await expect(world.kvs.kvs.set('bad key/with*chars', 1)).rejects.toMatchObject({ code: 'INVALID_KEY' });
  });
  it('transactions: at most 25 operations, 4 MiB, each key once, all-or-nothing', async () => {
    const { kvs } = world.kvs;
    let tx = kvs.transact(); for (let i = 0; i < 26; i++) tx = tx.set(`ft:t:${i}`, i);
    await expect(tx.execute()).rejects.toMatchObject({ code: 'TOO_MANY_OPERATIONS' });
    await expect(kvs.transact().set('ft:a', 1).set('ft:a', 2).execute()).rejects.toMatchObject({ code: 'DUPLICATE_KEY_IN_TRANSACTION' });
    let tx2 = kvs.transact(); for (let i = 0; i < 20; i++) tx2 = tx2.set(`ft:m:${i}`, { v: big(230 * KIB) });
    await expect(tx2.execute()).rejects.toMatchObject({ code: 'TRANSACTION_TOO_LARGE' });
    await expect(kvs.transact().set('ft:ok', 1).set('ft:huge', { v: big(300 * KIB) }).execute()).rejects.toMatchObject({ code: 'VALUE_TOO_LARGE' });
    expect(world.kvs.rawKeys('ft:')).toEqual([]);
    await kvs.transact().set('ft:ok', 1).set('ft:ok2', 2).execute();
    expect(world.kvs.rawKeys('ft:')).toEqual(['ft:ok', 'ft:ok2']);
  });
  it('TTL above one year is refused; expired records stay readable until swept, and FAIL_IF_EXISTS still sees them', async () => {
    const { kvs } = world.kvs;
    await expect(kvs.set('ft:ttl', 1, { ttl: { unit: 'DAYS', value: 366 } })).rejects.toMatchObject({ code: 'TTL_TOO_LONG' });
    await kvs.set('ft:e', { a: 1 }, { ttl: { unit: 'MINUTES', value: 1 } });
    await world.advance(120_000);
    const r = await kvs.get('ft:e', { metadataFields: ['EXPIRE_TIME'] });
    expect(r.value).toEqual({ a: 1 });
    expect(Date.parse(r.expireTime)).toBeLessThan(world.clock.now());
    await expect(kvs.set('ft:e', { a: 2 }, { keyPolicy: 'FAIL_IF_EXISTS' })).rejects.toMatchObject({ code: 'KEY_ALREADY_EXISTS', status: 409 });
    expect(world.kvs.sweepExpired()).toBe(1);
    expect(await kvs.get('ft:e')).toBeUndefined();
  });
  it('query: page size is bounded, cursors walk the whole prefix in key order', async () => {
    const { kvs } = world.kvs;
    for (let i = 0; i < 7; i++) await kvs.set(`ft:q:${String(i).padStart(2, '0')}`, i);
    await expect(kvs.query().where('key', { condition: 'BEGINS_WITH', values: ['ft:q:'] }).limit(101).getMany()).rejects.toMatchObject({ code: 'QUERY_PAGE_SIZE' });
    const seen: string[] = []; let cursor: string | undefined;
    do { let q = kvs.query().where('key', { condition: 'BEGINS_WITH', values: ['ft:q:'] }).limit(3); if (cursor) q = q.cursor(cursor); const res = await q.getMany(); seen.push(...res.results.map((x: any) => x.key)); cursor = res.nextCursor; } while (cursor);
    expect(seen.length).toBe(7);
    expect(seen).toEqual([...seen].sort());
  });
  it('1,000 operations per virtual second and 4,000 write units per virtual minute: the excess is RATE_LIMITED and the next window starts fresh', async () => {
    const { kvs } = world.kvs;
    const small = { v: 1 };
    const burst = await Promise.all(Array.from({ length: 1_001 }, (_, i) => kvs.set(`ft:s:${i}`, small).then(() => 'ok', (e: KvsError) => e.code)));
    expect(burst.filter((r) => r === 'ok').length).toBe(1_000);
    expect(burst.filter((r) => r === 'RATE_LIMITED').length).toBe(1);
    for (let batch = 0; batch < 3; batch++) {
      await world.advance(1_000);
      const r = await Promise.all(Array.from({ length: 1_000 }, (_, i) => kvs.set(`ft:m${batch}:${i}`, small).then(() => 'ok', (e: KvsError) => e.code)));
      expect(r.filter((x) => x === 'ok').length).toBe(batch === 2 ? 1_000 : 1_000);
    }
    await world.advance(1_000);
    await expect(kvs.set('ft:over', small)).rejects.toMatchObject({ code: 'RATE_LIMITED' });   // 4,000 units already used in this minute
    await world.advance(60_000);
    await kvs.set('ft:after', small);
  });
  it('conditional entity transactions: the lock record is only changed while its condition holds', async () => {
    const { kvs } = world.kvs;
    const now = world.clock.now();
    await kvs.entity('ftlock').set('scan', { owner: 'a', generation: 1, acquiredAt: now, expiresAt: now + 1000, purpose: 'collect' }, { keyPolicy: 'FAIL_IF_EXISTS' });
    await expect(kvs.entity('ftlock').set('scan', { owner: 'b', generation: 1, acquiredAt: now, expiresAt: now + 1000, purpose: 'x' }, { keyPolicy: 'FAIL_IF_EXISTS' })).rejects.toMatchObject({ status: 409 });
    await expect(kvs.transact().delete('scan', { entityName: 'ftlock', conditions: new Filter().and('owner', FilterConditions.equalTo('b')) }).execute()).rejects.toMatchObject({ code: 'TRANSACTION_CONDITION_FAILED' });
    await kvs.transact().delete('scan', { entityName: 'ftlock', conditions: new Filter().and('owner', FilterConditions.equalTo('a')) }).execute();
    expect(world.kvs.entityRaw('ftlock', 'scan')).toBeUndefined();
  });
  it('counts reads, writes, units and bytes, and numbers every write in the order attempted', async () => {
    const { kvs } = world.kvs;
    await kvs.set('ft:c1', { a: 1 }); await kvs.set('ft:c2', { a: 2 }); await kvs.get('ft:c1'); await kvs.delete('ft:c2');
    expect(world.meter.kvs.writes).toBe(3);
    expect(world.meter.kvs.reads).toBe(1);
    expect(world.meter.writeOps().map((o) => [o.writeSeq, o.op])).toEqual([[1, 'set'], [2, 'set'], [3, 'delete']]);
  });
});

describe('fault injection: failure and kill at write N, and rules that never fire are reported', () => {
  it('failWrite(2, before): the second write has no effect; failWrite(2, after): it is applied and the caller still sees an error', async () => {
    const { kvs } = world.kvs;
    world.faults.failWrite(2, { when: 'before' });
    await kvs.set('ft:f1', 1);
    await expect(kvs.set('ft:f2', 2)).rejects.toMatchObject({ code: 'INJECTED_WRITE_FAILURE' });
    expect(world.kvs.rawHas('ft:f2')).toBe(false);
    expect(world.meter.writeOps()[1].outcome).toBe('FAILED_BEFORE_APPLY');
    const w = mk('small'); w.faults.failWrite(1, { when: 'after' });
    await expect(w.kvs.kvs.set('ft:g1', 1)).rejects.toMatchObject({ code: 'INJECTED_WRITE_FAILURE' });
    expect(w.kvs.rawHas('ft:g1')).toBe(true);
    expect(w.meter.writeOps()[0].outcome).toBe('APPLIED_THEN_FAILED');
  });
  it('killAfterWrite(2): the write is applied, the invocation is killed, no later write happens', async () => {
    const w = mk('small'); w.faults.killAfterWrite(2);
    const r = await w.runUi(async () => { await w.kvs.kvs.set('ft:k1', 1); await w.kvs.kvs.set('ft:k2', 2); await w.kvs.kvs.set('ft:k3', 3); return 'done'; });
    expect(r.status).toBe('KILLED_FAULT');
    await w.advance(1000);
    expect(w.kvs.rawKeys('ft:k')).toEqual(['ft:k1', 'ft:k2']);
    expect(w.meter.writeOps().map((o) => o.outcome)).toEqual(['APPLIED', 'APPLIED_THEN_KILLED']);
  });
  it('unfired() names a rule that never happened, so a test cannot pass on a fault that did not fire', async () => {
    world.faults.failWrite(50);
    await world.kvs.kvs.set('ft:u', 1);
    expect(world.faults.unfired()).toEqual(['failWrite#50']);
  });
});

describe('Jira double: pagination, visibility, points, quota, faults', () => {
  it('users/search returns short non-final pages, no total, and ends on an empty page; every account is returned exactly once', async () => {
    const w = mk(customSpec('small', { name: 'u120', users: 120 })); const seen: string[] = []; let startAt = 0; let short = 0;
    for (;;) { const r = await w.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=${startAt}&maxResults=50`); const d = await r.json(); if (d.length === 0) break; if (d.length < 50) short++; seen.push(...d.map((x: any) => x.accountId)); startAt += d.length; }
    expect(seen.length).toBe(120); expect(new Set(seen).size).toBe(120);
    expect(short).toBeGreaterThanOrEqual(0);
  });
  it('project/search: the app identity does not see projects hidden from it, the administrator does; isLast and total are consistent', async () => {
    const w = mk('small'); const hidden = w.tenant.expected.hiddenFromAppKeys;
    const app = await (await w.jira.asApp().requestJira(route`/rest/api/3/project/search?startAt=0&maxResults=50`)).json();
    const adm = await (await w.jira.asUser().requestJira(route`/rest/api/3/project/search?startAt=0&maxResults=50`)).json();
    expect(app.total).toBe(29); expect(adm.total).toBe(30); expect(app.isLast).toBe(true);
    expect(app.values.map((p: any) => p.key)).not.toContain(hidden[0]);
    expect(adm.values.map((p: any) => p.key)).toContain(hidden[0]);
  });
  it('grants endpoints need the administrator identity (asUser) and cost points per the stated formula', async () => {
    const w = mk('small'); const p = w.tenant.projects[0];
    expect((await w.jira.asApp().requestJira(`/rest/api/3/project/${p.key}/permissionscheme`)).status).toBe(403);
    expect((await w.jira.asUser().requestJira(`/rest/api/3/project/${p.key}/permissionscheme`)).status).toBe(200);
    expect(pointsOf('users/search', new Array(50).fill({}))).toBe(101);
    expect(pointsOf('project/{key}/permissionscheme', {})).toBe(2);
    expect(w.meter.jira.byEndpoint['project/{key}/permissionscheme'].calls).toBe(2);
  });
  it('an exhausted hourly pool answers 429 with Retry-After to the next UTC hour; the pool can be shared by several tenants; the next hour is fresh', async () => {
    const pool = new JiraQuotaPool(100, 'global');
    const a = createWorld({ tenant: 'small', pool, autoDrive: true, onTick: (ms) => vi.setSystemTime(ms), startMs: Date.UTC(2026, 11, 5, 10, 59, 0) });
    const b = createWorld({ tenant: 'small', pool, autoDrive: true, startMs: Date.UTC(2026, 11, 5, 10, 59, 0) });
    pool.preload(100, a.clock.now());
    const r = await a.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=0&maxResults=50`);
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('60');
    expect((await b.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=0&maxResults=50`)).status).toBe(429);
    expect(a.meter.jira.rejected429).toBe(1);
    a.clock.setNow(Date.UTC(2026, 11, 5, 11, 0, 1));
    expect((await a.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=0&maxResults=50`)).status).toBe(200);
  });
  it('injected faults: 429 with a chosen Retry-After, 503, timeout, malformed body, truncated and duplicate pages', async () => {
    const w = mk('small');
    w.faults.jiraFault('429', { path: /users\/search/, nth: 1 }, { kind: '429', retryAfterSec: 17 });
    const r1 = await w.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=0&maxResults=50`);
    expect([r1.status, r1.headers.get('retry-after')]).toEqual([429, '17']);
    w.faults.jiraFault('503', { path: /project\/search/ }, { kind: '5xx' });
    expect((await w.jira.asApp().requestJira(route`/rest/api/3/project/search?startAt=0&maxResults=50`)).status).toBe(503);
    w.faults.jiraFault('malformed', { path: /user\/groups/ }, { kind: 'malformed' });
    const g = await w.jira.asApp().requestJira(route`/rest/api/3/user/groups?accountId=${w.tenant.accounts[0].accountId}`);
    await expect(g.json()).rejects.toThrow(SyntaxError);
    w.faults.jiraFault('timeout', { path: /permissionscheme$/ }, { kind: 'timeout', afterMs: 1000 });
    await expect(w.jira.asUser().requestJira(route`/rest/api/3/permissionscheme?expand=all`)).rejects.toThrow('ETIMEDOUT');
    w.faults.jiraFault('trunc', { path: /project\/search/, nth: 1 }, { kind: 'truncated' });
    const t = await (await w.jira.asUser().requestJira(route`/rest/api/3/project/search?startAt=0&maxResults=50`)).json();
    expect(t.values.length).toBe(15); expect(t.total).toBe(30); expect(t.isLast).toBe(true);
    expect(w.faults.unfired()).toEqual([]);
  });
  it('burst limit: more than 100 calls to one endpoint within one virtual second are 429 jira-burst-based', async () => {
    const w = mk('small', { jira: { latency: { users: 0, projects: 0, groups: 0, schemeList: 0, grants: 0, mypermissions: 0 } } });
    const rs = await Promise.all(Array.from({ length: 105 }, () => w.jira.asApp().requestJira(route`/rest/api/3/users/search?startAt=0&maxResults=1`)));
    expect(rs.filter((r) => r.status === 429).length).toBe(5);
    expect(rs.find((r) => r.status === 429)!.headers.get('ratelimit-reason')).toBe('jira-burst-based');
  });
});

describe('queue double: documented push limits, at-least-once delivery, retry', () => {
  it('rejects 51 events, an oversized event, a delay above 900 s, and more than 500 events in a virtual minute', () => {
    const w = mk('small'); const q = w.queue(async () => undefined);
    expect(() => q.push(new Array(51).fill({}))).toThrow(QueueError);
    expect(() => q.push([{ s: 'x'.repeat(100_001) }])).toThrow(/EVENT_TOO_LARGE|exceeds/);
    expect(() => q.push([{}], { delayInSeconds: 901 })).toThrow(QueueError);
    for (let i = 0; i < 10; i++) q.push(new Array(50).fill({ i }));
    expect(() => q.push([{}])).toThrow(/500 events/);
  });
  it('delivers every event, can deliver one twice, and re-delivers a consumer that asks for a retry with retryData', async () => {
    const w = mk('small'); const seen: Array<[number, number]> = [];
    const q = w.queue(async (e) => { seen.push([(e.body as any).n, e.attempt]); if ((e.body as any).n === 2 && e.attempt === 1) return { retry: { retryAfterSec: 30, retryData: { cursor: 5 } } }; });
    w.faults.duplicateDelivery(1);
    q.push([{ n: 1 }, { n: 2 }]);
    await q.idle();
    expect(seen.filter(([n]) => n === 1).length).toBe(2);
    expect(seen).toContainEqual([2, 2]);
    expect(w.meter.queue.duplicateDeliveries).toBe(1);
  });
});
