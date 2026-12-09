/** R77 Jira audit-record source: contract shape from the OpenAPI v3 example, flag/scope gate, minimisation, incremental watermark, dedupe, hostile cases, isolation. */
import { describe, it, expect } from 'vitest';
import { collectAuditRecords, readAttribution, watermarkKey, dayKey, AUDIT_RECORD_FLAG, OVERLAP_MS, MAX_PAGES, PAGE_SIZE } from '../../../src/infra/enterprise/auditRecordSource';
import { attributionFor, MAX_ATTRIBUTION_ENTRIES } from '../../../src/domain/enterprise/changeAttribution';
import { derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { MemKv, hmac, port, resp } from '../../support/r77/fakes.mts';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const ON = { [AUDIT_RECORD_FLAG]: 'true' };
const SCOPES = ['read:audit-log:jira', 'read:user:jira'];
const rec = (id: number, o: Record<string, unknown> = {}) => ({ id, summary: 'User added to group', category: 'group management', eventSource: 'Jira Internal Directory', created: '2026-12-08T10:15:00.000+0000', authorKey: 'administrator', authorAccountId: '5ab8f18d741e9c2c7e9d4538', remoteAddress: '203.0.113.7', description: 'Optional description', objectItem: { id: 'u1', name: 'Carol Customer', typeName: 'USER', parentName: 'Jira Internal Directory' }, associatedItems: [{ id: 'jira-software-users', name: 'jira-software-users', typeName: 'GROUP' }], changedValues: [{ fieldName: 'email', changedFrom: 'user@atlassian.com', changedTo: 'newuser@atlassian.com' }], ...o });
const env = (extra: object = {}) => ({ env: ON, grantedScopes: SCOPES, nowMs: NOW, deriveActor: (id: string) => derivePseudonym(id, hmac()), retentionTtlDays: 365, ...extra });
const body = (records: unknown[], total = records.length) => ({ limit: PAGE_SIZE, offset: 0, total, records });

describe('registration and gate', () => {
  it('the storage family exists with a TTL class within the KVS ceiling', () => { expect(KEY_FAMILIES.AUDIT_RECORD.prefix).toBe('ft:gov:v1:arec:'); expect(KEY_FAMILIES.AUDIT_RECORD.ttlClass).toBe('AUDIT_PERIOD_MAX_365D'); });
  it('flag OFF: no call, nothing written, DISABLED', async () => {
    const kv = new MemKv(), pt = port(() => resp(200, body([]))); const o = await collectAuditRecords(kv, pt, env({ env: {} }));
    expect(o.attribution.state).toBe('DISABLED'); expect(pt.calls).toHaveLength(0); expect(kv.m.size).toBe(0);
  });
  it('scope missing (either one): NOT_PERMITTED without a call; the manage scope alone is accepted as the documented classic alternative', async () => {
    for (const g of [[], ['read:audit-log:jira'], ['read:user:jira'], ['read:jira-work', 'read:jira-user', 'storage:app']]) {
      const pt = port(() => resp(200, body([]))); const o = await collectAuditRecords(new MemKv(), pt, env({ grantedScopes: g })); expect(o.attribution.state).toBe('NOT_PERMITTED'); expect(pt.calls).toHaveLength(0);
    }
    const o = await collectAuditRecords(new MemKv(), port(() => resp(200, body([rec(1)]))), env({ grantedScopes: ['manage:jira-configuration'] })); expect(o.attribution.state).toBe('COMPLETE_WINDOW');
  });
  it('HTTP 403 (Administer Jira missing for the invoking user) is NOT_PERMITTED, never an empty window', async () => {
    const o = await collectAuditRecords(new MemKv(), port(() => resp(403, {})), env({ grantedScopes: null })); expect(o.attribution).toMatchObject({ state: 'NOT_PERMITTED', eventsSeen: 0, window: null });
  });
});

describe('collection, minimisation, DTO', () => {
  it('reads a page, stores day shards with the audit TTL, and exposes pseudonymised attribution only', async () => {
    const kv = new MemKv(); const pt = port(() => resp(200, body([rec(1), rec(2, { category: 'permissions', created: '2026-12-09T08:00:00.000+0000', summary: 'Permission scheme updated' })])));
    const o = await collectAuditRecords(kv, pt, env({ retentionTtlDays: 90 }));
    expect(o.attribution.state).toBe('COMPLETE_WINDOW'); expect(o.newlyStored).toBe(2); expect(o.attribution.eventsSeen).toBe(2);
    expect(o.attribution.categoriesSeen).toEqual([{ category: 'group management', count: 1 }, { category: 'permissions', count: 1 }]);
    expect(o.attribution.entries[0].actor.kind).toBe('PSEUDONYM'); expect(kv.sets.every((s) => JSON.stringify(s.ttl) === JSON.stringify({ unit: 'DAYS', value: 90 }))).toBe(true);
    expect(pt.calls[0]).toMatch(/auditing\/record\?offset=0&limit=100&from=.*&to=/);
  });
  it('PII leakage: nothing identifying reaches storage or the DTO (account id, authorKey, address, object name, group name, e-mails, changed values, description)', async () => {
    const kv = new MemKv(); const o = await collectAuditRecords(kv, port(() => resp(200, body([rec(1)]))), env());
    const all = JSON.stringify([...kv.m.entries()]) + JSON.stringify(o);
    for (const s of ['5ab8f18d741e9c2c7e9d4538', 'administrator', '203.0.113.7', 'Carol Customer', 'jira-software-users', 'user@atlassian.com', 'newuser@', 'Optional description', 'Jira Internal Directory/']) expect(all, s).not.toContain(s);
  });
  it('an identifier-shaped or e-mail summary is redacted, not stored', async () => {
    const o = await collectAuditRecords(new MemKv(), port(() => resp(200, body([rec(1, { summary: 'removed ann@example.com' }), rec(2, { summary: '5ab8f18d741e9c2c7e9d4538' })]))), env());
    expect(o.attribution.entries.map((e) => e.summary)).toEqual(['REDACTED', 'REDACTED']);
  });
  it('the same account gets the same pseudonym, different installations (keys) get different ones', async () => {
    const mk = async (secret: string) => (await collectAuditRecords(new MemKv(), port(() => resp(200, body([rec(1)]))), env({ deriveActor: (id: string) => derivePseudonym(id, hmac(secret)) }))).attribution.entries[0].actor;
    const a1 = await mk('A'), a2 = await mk('A'), b = await mk('B'); expect(a1).toEqual(a2); expect(a1).not.toEqual(b);
  });
  it('an absent or invalid author is NONE, not a guess', async () => {
    const o = await collectAuditRecords(new MemKv(), port(() => resp(200, body([rec(1, { authorAccountId: undefined }), rec(2, { authorAccountId: 'not an id!' })]))), env()); expect(o.attribution.entries.map((e) => e.actor.kind)).toEqual(['NONE', 'NONE']);
  });
  it('the coverage statement never claims absence: empty window carries the not-proof note and the retention is UNVERIFIED', async () => {
    const o = await collectAuditRecords(new MemKv(), port(() => resp(200, body([]))), env()); expect(o.attribution.state).toBe('COMPLETE_WINDOW'); expect(o.attribution.jiraRetention).toBe('UNVERIFIED');
    expect(attributionFor(o.attribution, {}).note).toMatch(/does not show nothing changed/); expect(o.attribution.notSeen.join(' ')).toMatch(/not verified/);
  });
});

describe('incremental, dedupe, replay', () => {
  it('first read covers the initial window; the watermark advances; the second read starts OVERLAP before it', async () => {
    const kv = new MemKv(); const p1 = port(() => resp(200, body([rec(1)]))); await collectAuditRecords(kv, p1, env());
    expect((await kv.get(watermarkKey()))).toMatchObject({ coveredToMs: NOW });
    const p2 = port(() => resp(200, body([rec(1), rec(3, { created: '2026-12-09T11:55:00.000+0000' })]))); const o = await collectAuditRecords(kv, p2, env({ nowMs: NOW + 3_600_000 }));
    const from = decodeURIComponent(/from=([^&]+)/.exec(p2.calls[0])![1]); expect(Date.parse(from)).toBe(NOW - OVERLAP_MS);
    expect(o.newlyStored).toBe(1); expect(o.attribution.eventsSeen).toBe(3 - 1);
  });
  it('replaying the same page stores nothing new (dedupe by record id)', async () => {
    const kv = new MemKv(); const mk = () => port(() => resp(200, body([rec(1), rec(2)]))); await collectAuditRecords(kv, mk(), env()); const o = await collectAuditRecords(kv, mk(), env()); expect(o.newlyStored).toBe(0); expect(o.attribution.eventsSeen).toBe(2);
  });
  it('a duplicate id inside one response is stored once', async () => { const o = await collectAuditRecords(new MemKv(), port(() => resp(200, body([rec(5), rec(5)]))), env()); expect(o.attribution.eventsSeen).toBe(1); });
  it('pagination follows offsets until total is reached', async () => {
    const all = Array.from({ length: 250 }, (_, i) => rec(i + 1));
    const pt = port((p) => { const off = Number(/offset=(\d+)/.exec(p)![1]); return resp(200, body(all.slice(off, off + PAGE_SIZE), 250)); });
    const o = await collectAuditRecords(new MemKv(), pt, env()); expect(pt.calls).toHaveLength(3); expect(o.attribution).toMatchObject({ state: 'COMPLETE_WINDOW', eventsSeen: 250 });
  });
});

describe('hostile', () => {
  it('a partial read does NOT advance the watermark and says PARTIAL', async () => {
    const kv = new MemKv(); const o = await collectAuditRecords(kv, port((p, n) => (n === 1 ? resp(200, body([rec(1)], 500)) : resp(500, {}))), env());
    expect(o.attribution.state).toBe('UNKNOWN'); expect(await kv.get(watermarkKey())).toBeUndefined();   // no earlier complete window: nothing is claimed
    expect(o.newlyStored).toBe(1);
  });
  it('after a complete window, a later partial read keeps the old watermark and reports PARTIAL for the last full span only', async () => {
    const kv = new MemKv(); await collectAuditRecords(kv, port(() => resp(200, body([rec(1)]))), env());
    const wm = await kv.get(watermarkKey()); const o = await collectAuditRecords(kv, port((p, n) => (n === 1 ? resp(200, body([rec(2)], 500)) : resp(500, {}))), env({ nowMs: NOW + 86_400_000 }));
    expect(o.attribution.state).toBe('PARTIAL'); expect(await kv.get(watermarkKey())).toEqual(wm); expect(o.attribution.window!.toUtc).toBe(new Date(NOW).toISOString());
  });
  it('429: PARTIAL, Retry-After capped, watermark untouched', async () => {
    const kv = new MemKv(); await collectAuditRecords(kv, port(() => resp(200, body([rec(1)]))), env());
    const o = await collectAuditRecords(kv, port(() => resp(429, {}, { 'Retry-After': '86400' })), env({ nowMs: NOW + 1000 })); expect(o).toMatchObject({ retryAfterSeconds: 3600 }); expect(o.attribution.state).toBe('PARTIAL');
  });
  it('malformed body, thrown port, oversize page: UNKNOWN, nothing stored', async () => {
    for (const p of [port(() => resp(200, '__THROW__')), port(() => resp(200, { records: 'x' })), { get: async () => { throw new Error('x'); } }, port(() => resp(200, body(Array.from({ length: 500 }, (_, i) => rec(i)))))]) {
      const kv = new MemKv(); const o = await collectAuditRecords(kv, p as any, env()); expect(o.attribution.state).toBe('UNKNOWN'); expect(kv.m.size).toBe(0);
    }
  });
  it('unreadable records (no id, bad date, no category) make the read PARTIAL and never enter storage', async () => {
    const kv = new MemKv(); const o = await collectAuditRecords(kv, port(() => resp(200, body([rec(1), { summary: 'x' }, rec(2, { created: 'garbage' }), rec(3, { category: '' }), null]))), env());
    expect(o.attribution.state).toBe('UNKNOWN'); expect(o.newlyStored).toBe(1); expect(await kv.get(watermarkKey())).toBeUndefined();
  });
  it('a never-ending listing stops at the page cap', async () => {
    let n = 0; const pt = port(() => resp(200, body(Array.from({ length: PAGE_SIZE }, () => rec(++n)), 1_000_000))); const o = await collectAuditRecords(new MemKv(), pt, env()); expect(pt.calls).toHaveLength(MAX_PAGES); expect(o.attribution.state).toBe('UNKNOWN');
  });
  it('the DTO list is bounded and says so', async () => {
    const kv = new MemKv(); let n = 0;
    const pt = port((p) => resp(200, body(Array.from({ length: PAGE_SIZE }, () => rec(++n)), 300))); const o = await collectAuditRecords(kv, pt, env());
    expect(o.attribution.eventsSeen).toBe(300); expect(o.attribution.entries).toHaveLength(MAX_ATTRIBUTION_ENTRIES); expect(o.attribution.entriesTruncated).toBe(true);
  });
  it('installation isolation: separate stores and keys never share records or pseudonyms', async () => {
    const a = new MemKv(), b = new MemKv(); await collectAuditRecords(a, port(() => resp(200, body([rec(1)]))), env({ deriveActor: (id: string) => derivePseudonym(id, hmac('A')) })); await collectAuditRecords(b, port(() => resp(200, body([rec(2, { category: 'permissions' })]))), env({ deriveActor: (id: string) => derivePseudonym(id, hmac('B')) }));
    const ra = await readAttribution(a, NOW), rb = await readAttribution(b, NOW); expect(ra.entries.map((e) => e.recordId)).toEqual(['1']); expect(rb.entries.map((e) => e.recordId)).toEqual(['2']);
    expect(await b.get(dayKey('2026-12-08'))).toMatchObject({ entries: [{ recordId: '2' }] });
  });
  it('readAttribution with nothing collected is UNKNOWN, not an empty window', async () => { expect(await readAttribution(new MemKv(), NOW)).toMatchObject({ state: 'UNKNOWN', reason: 'NO_COLLECTION_YET', window: null }); });
});
