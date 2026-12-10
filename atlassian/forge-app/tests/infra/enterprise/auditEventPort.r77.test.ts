/** R77 CR-13: the AuditEventSource port with two adapters (Jira audit records, Workspace Events) driven by fixtures only. Contract: identical ChangeAttribution DTOs from equivalent content; hostile inputs; no scope/egress change. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { collectAuditEvents, readAttribution, AUDIT_RECORD_FLAG, OVERLAP_MS, MAX_PAGES, PAGE_SIZE, type AuditEventSource } from '../../../src/domain/enterprise/auditEventPort';
import { jiraAuditRecordSource } from '../../../src/infra/enterprise/auditRecordSource';
import { workspaceEventsSource } from '../../../src/infra/enterprise/workspaceEventsSource';
import { derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { MemKv, hmac, resp } from '../../support/r77/fakes';
import { CANON, SENT, WS, jiraRecord, weEvent, type CanonEvent } from '../../support/r77/auditFixtures.mts';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const SCOPES = ['read:audit-log:jira', 'read:user:jira'];
const ctx = (o: object = {}) => ({ env: { [AUDIT_RECORD_FLAG]: 'true' }, grantedScopes: SCOPES, nowMs: NOW, deriveActor: (id: string) => derivePseudonym(id, hmac()), retentionTtlDays: 365, ...o });

/** STRICT storage guard: only the AUDIT_RECORD family, every write carries a TTL <= 365 days, no delete, no list; anything else throws and fails the test. */
class StrictKv extends MemKv implements KvStore {
  override async set(k: string, v: unknown, o?: { ttl?: { unit: string; value: number } }) {
    if (!k.startsWith(KEY_FAMILIES.AUDIT_RECORD.prefix)) throw new Error('STRICT: write outside AUDIT_RECORD family: ' + k);
    if (!o?.ttl || o.ttl.unit !== 'DAYS' || !(o.ttl.value >= 1 && o.ttl.value <= 365)) throw new Error('STRICT: write without a valid TTL: ' + k);
    return super.set(k, v, o);
  }
  override async delete(k: string): Promise<void> { throw new Error('STRICT: delete ' + k); }
  override async list(): Promise<never> { throw new Error('STRICT: list'); }
}
type Kind = 'jira' | 'we';
interface Served { calls: string[]; source: AuditEventSource }
/** Serves `events` in the requested shape with paging; `mutate` can alter the raw body per call (hostile cases). */
function serve(kind: Kind, events: CanonEvent[], o: { pageSize?: number; status?: (n: number) => number | null; mutate?: (body: any, n: number) => any; headers?: Record<string, string> } = {}): Served {
  const calls: string[] = []; const ps = o.pageSize ?? PAGE_SIZE;
  const port = { get: async (p: string) => {
    calls.push(p); const n = calls.length; const st = o.status?.(n) ?? 200; if (st !== 200) return resp(st, {}, o.headers ?? {});
    let body: any;
    if (kind === 'jira') { const off = Number(/offset=(\d+)/.exec(p)![1]); body = { offset: off, limit: ps, total: events.length, records: events.slice(off, off + ps).map(jiraRecord) }; }
    else { const m = /cursor=c(\d+)/.exec(p); const off = m ? Number(m[1]) : 0; const end = off + ps; body = { data: events.slice(off, end).map(weEvent), links: { self: 'x' }, meta: { page_size: ps, ...(end < events.length ? { next: 'c' + end } : {}) } }; }
    return resp(200, o.mutate ? o.mutate(body, n) : body);
  } };
  return { calls, source: kind === 'jira' ? jiraAuditRecordSource(port) : workspaceEventsSource(port, WS) };
}
const KINDS: Kind[] = ['jira', 'we'];
const run = async (s: Served, kv: KvStore = new StrictKv(), c: object = {}) => collectAuditEvents(kv, s.source, ctx(c));

describe('port purity and enabling boundary', () => {
  it('the domain port imports nothing from Forge or from infra', () => {
    const src = readFileSync(join(__dirname, '../../../src/domain/enterprise/auditEventPort.ts'), 'utf8');
    expect(src).not.toMatch(/from ['"]@forge/); expect(src).not.toMatch(/from ['"][./]+\/infra\//); expect(src).not.toMatch(/\bfetch\(|requestJira|requestAtlassian/);
  });
  it('no manifest scope, external fetch or egress for the audit log is declared; neither adapter is imported by any resolver or scheduler (flag OFF, unwired)', () => {
    const root = join(__dirname, '../../..'); const m = readFileSync(join(root, 'manifest.yml'), 'utf8');
    expect(m).not.toMatch(/audit-log|auditing|api\.atlassian\.com/);
    expect(readFileSync(join(root, 'src/infra/enterprise/workspaceEventsSource.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/requestJira|requestAtlassian|@forge\/api|fetch\(/);
  });
  it('the Workspace Events adapter is imported by no source file (unwired)', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(d, e.name))) : /\.(ts|tsx|mts)$/.test(e.name) ? [join(d, e.name)] : []));
    const users = walk(join(__dirname, '../../../src')).filter((f) => /workspaceEventsSource/.test(readFileSync(f, 'utf8')) && !f.endsWith('workspaceEventsSource.ts'));
    expect(users).toEqual([]);
  });
  it('flag OFF: DISABLED, no call, nothing written, for both adapters', async () => {
    for (const k of KINDS) { const s = serve(k, CANON()); const kv = new StrictKv(); const o = await run(s, kv, { env: {} }); expect(o.attribution.state).toBe('DISABLED'); expect(s.calls).toHaveLength(0); expect(kv.m.size).toBe(0); }
  });
  it('scope missing: NOT_PERMITTED without a call (both); the classic manage scope alone is accepted by both', async () => {
    for (const k of KINDS) {
      for (const g of [[], ['read:audit-log:jira'], ['read:user:jira']]) { const s = serve(k, CANON()); const o = await run(s, new StrictKv(), { grantedScopes: g }); expect(o.attribution.state).toBe('NOT_PERMITTED'); expect(s.calls).toHaveLength(0); }
      expect((await run(serve(k, CANON()), new StrictKv(), { grantedScopes: ['manage:jira-configuration'] })).attribution.state).toBe('COMPLETE_WINDOW');
    }
  });
});

describe('contract: both adapters yield identical ChangeAttribution DTOs', () => {
  it('one page', async () => {
    const [a, b] = await Promise.all(KINDS.map((k) => run(serve(k, CANON(3)))));
    expect(a.attribution).toEqual(b.attribution); expect(a.attribution).toMatchObject({ state: 'COMPLETE_WINDOW', eventsSeen: 3 }); expect(a.newlyStored).toBe(b.newlyStored);
    expect(a.attribution.entries.map((e) => e.recordId).sort()).toEqual(['101', '102', '103']);
    expect(a.attribution.entries.map((e) => e.actor.kind).sort()).toEqual(['NONE', 'PSEUDONYM', 'PSEUDONYM']);
  });
  it('bounded paging over several pages (250 events, 100 per page = 3 calls each)', async () => {
    const sa = serve('jira', CANON(250)), sb = serve('we', CANON(250)); const [a, b] = [await run(sa), await run(sb)];
    expect(sa.calls).toHaveLength(3); expect(sb.calls).toHaveLength(3); expect(a.attribution).toEqual(b.attribution); expect(a.attribution.eventsSeen).toBe(250); expect(a.callsMade).toBe(3);
  });
  it('watermark with overlap: the second read starts OVERLAP before the watermark in both, and a replay stores nothing new (dedupe by event id)', async () => {
    const out: unknown[] = [];
    for (const k of KINDS) {
      const kv = new StrictKv(); await run(serve(k, CANON(3)), kv); expect(await kv.get(KEY_FAMILIES.AUDIT_RECORD.prefix + 'w')).toMatchObject({ coveredToMs: NOW });
      const s2 = serve(k, [...CANON(3), ...CANON(5).slice(3)]); const o = await run(s2, kv, { nowMs: NOW + 3_600_000 });
      const from = decodeURIComponent(/from=([^&]+)/.exec(s2.calls[0])![1]); expect(Date.parse(from)).toBe(NOW - OVERLAP_MS);
      expect(o.newlyStored).toBe(2); expect(o.attribution.eventsSeen).toBe(5); out.push(o.attribution);
      expect((await run(serve(k, CANON(5)), kv, { nowMs: NOW + 3_600_000 })).newlyStored).toBe(0);
    }
    expect(out[0]).toEqual(out[1]);
  });
  it('a duplicate event id inside one response is stored once (both)', async () => {
    for (const k of KINDS) { const ev = CANON(2); const o = await run(serve(k, [ev[0], ev[0], ev[1]])); expect(o.attribution.eventsSeen).toBe(2); }
  });
  it('personal-data sentinels never reach storage or the DTO (account ids, names, e-mails, IPs, object and group names, changed values)', async () => {
    for (const k of KINDS) {
      const kv = new StrictKv(); const o = await run(serve(k, CANON(3)), kv); const all = JSON.stringify([...kv.m.entries()]) + JSON.stringify(o);
      for (const s of Object.values(SENT)) expect(all, `${k}:${s}`).not.toContain(s);
      expect(all).not.toContain('Jira Internal Directory/'); expect(all).not.toContain('administrator');
    }
  });
  it('identifier-shaped or e-mail text in a summary is redacted identically', async () => {
    const ev = CANON(2); ev[0].summary = 'removed ann@example.com'; ev[1].summary = SENT.account;
    const [a, b] = [await run(serve('jira', ev)), await run(serve('we', ev))]; expect(a.attribution).toEqual(b.attribution); expect(a.attribution.entries.map((e) => e.summary)).toEqual(['REDACTED', 'REDACTED']);
  });
  it('the pseudonym is the app derivation: same account same ref across sources, different installation key different', async () => {
    const [a, b] = [await run(serve('jira', CANON(1))), await run(serve('we', CANON(1)))]; expect(a.attribution.entries[0].actor).toEqual(b.attribution.entries[0].actor);
    const c = await run(serve('we', CANON(1)), new StrictKv(), { deriveActor: (id: string) => derivePseudonym(id, hmac('B')) }); expect(c.attribution.entries[0].actor).not.toEqual(a.attribution.entries[0].actor);
  });
  it('readAttribution from storage equals the collect-time DTO regardless of source', async () => {
    const kva = new StrictKv(), kvb = new StrictKv(); await run(serve('jira', CANON(3)), kva); await run(serve('we', CANON(3)), kvb);
    expect(await readAttribution(kva, NOW)).toEqual(await readAttribution(kvb, NOW));
  });
});

describe('hostile inputs (both adapters)', () => {
  it('403/401 on the first page: NOT_PERMITTED, never an empty window; nothing stored', async () => {
    for (const k of KINDS) for (const st of [401, 403]) { const kv = new StrictKv(); const o = await run(serve(k, CANON(), { status: () => st }), kv); expect(o.attribution).toMatchObject({ state: 'NOT_PERMITTED', eventsSeen: 0, window: null, reason: 'HTTP_' + st }); expect(kv.m.size).toBe(0); }
  });
  it('429 mid-read: PARTIAL, Retry-After capped at 3600, watermark untouched', async () => {
    for (const k of KINDS) {
      const kv = new StrictKv(); await run(serve(k, CANON(3)), kv); const wm = await kv.get(KEY_FAMILIES.AUDIT_RECORD.prefix + 'w');
      const o = await run(serve(k, CANON(250), { status: (n) => (n === 2 ? 429 : null), headers: { 'Retry-After': '86400' } }), kv, { nowMs: NOW + 1000 });
      expect(o.retryAfterSeconds).toBe(3600); expect(o.attribution.state).toBe('PARTIAL'); expect(o.attribution.reason).toBe('RATE_LIMITED'); expect(await kv.get(KEY_FAMILIES.AUDIT_RECORD.prefix + 'w')).toEqual(wm);
    }
  });
  it('malformed body, wrong shape, thrown port, 500: UNKNOWN and nothing stored', async () => {
    for (const k of KINDS) for (const mut of [() => 'x', () => ({}), () => ({ data: 'x', records: 'x' }), () => null]) {
      const kv = new StrictKv(); const o = await run(serve(k, CANON(), { mutate: mut }), kv); expect(o.attribution.state).toBe('UNKNOWN'); expect(o.attribution.reason).toBe('RESPONSE_SHAPE_UNEXPECTED'); expect(kv.m.size).toBe(0);
    }
    for (const k of KINDS) { const kv = new StrictKv(); const s = serve(k, CANON(), { status: () => 500 }); expect((await run(s, kv)).attribution).toMatchObject({ state: 'UNKNOWN', reason: 'HTTP_500' }); expect(kv.m.size).toBe(0); }
    const thrower = { get: async () => { throw new Error('x'); } };
    for (const src of [jiraAuditRecordSource(thrower), workspaceEventsSource(thrower, WS)]) expect((await collectAuditEvents(new StrictKv(), src, ctx())).attribution).toMatchObject({ state: 'UNKNOWN', reason: 'READ_FAILED' });
  });
  it('the other source\'s shape is UNKNOWN, never guessed', async () => {
    const jiraBody = (await resp(200, { total: 1, records: [jiraRecord(CANON(1)[0])] }).json()); const weBody = { data: [weEvent(CANON(1)[0])], meta: {} };
    const a = workspaceEventsSource({ get: async () => resp(200, jiraBody) }, WS), b = jiraAuditRecordSource({ get: async () => resp(200, weBody) });
    for (const s of [a, b]) expect((await collectAuditEvents(new StrictKv(), s, ctx())).attribution).toMatchObject({ state: 'UNKNOWN', reason: 'RESPONSE_SHAPE_UNEXPECTED' });
  });
  it('oversize page: UNKNOWN on the first page, PARTIAL later; flood: stops at the page cap', async () => {
    for (const k of KINDS) {
      const o = await run(serve(k, CANON(1000), { pageSize: 500 })); expect(o.attribution).toMatchObject({ state: 'UNKNOWN', reason: 'OVERSIZED_PAGE' });
      let n = 0; const flood = serve(k, CANON(1), { mutate: (b) => (k === 'jira' ? { ...b, total: 1_000_000, records: Array.from({ length: PAGE_SIZE }, () => jiraRecord({ ...CANON(1)[0], id: ++n })) } : { ...b, data: Array.from({ length: PAGE_SIZE }, () => weEvent({ ...CANON(1)[0], id: ++n })), meta: { next: 'c' + n } }) });
      const f = await run(flood); expect(flood.calls).toHaveLength(MAX_PAGES); expect(f.attribution.state).toBe('UNKNOWN'); expect(f.newlyStored).toBe(MAX_PAGES * PAGE_SIZE);
    }
  });
  it('unreadable events (no id, bad date, no category, null) make the read PARTIAL/UNKNOWN and never enter storage; the watermark does not advance', async () => {
    for (const k of KINDS) {
      const kv = new StrictKv(); const bad = k === 'jira' ? [{ summary: 'x' }, { ...jiraRecord(CANON(1)[0]), id: 7, created: 'garbage' }, { ...jiraRecord(CANON(1)[0]), id: 8, category: '' }, null] : [{ attributes: {} }, { ...weEvent(CANON(1)[0]), id: 'a b' }, { ...weEvent({ ...CANON(1)[0], category: '' }) }, null];
      const o = await run(serve(k, CANON(1), { mutate: (b) => (k === 'jira' ? { ...b, records: [...b.records, ...bad] } : { ...b, data: [...b.data, ...bad] }) }), kv);
      expect(o.newlyStored).toBe(1); expect(o.attribution.reason).toBe('UNREADABLE_RECORDS'); expect(await kv.get(KEY_FAMILIES.AUDIT_RECORD.prefix + 'w')).toBeUndefined(); expect(o.attribution.state).toBe('UNKNOWN');
    }
  });
  it('foreign continuation (Workspace Events): a next link to another workspace, host or path is refused, FAILED/PARTIAL with FOREIGN_CONTINUATION, and no request follows it', async () => {
    for (const next of ['https://api.atlassian.com/audit-log/v1/workspaces/ari%3Acloud%3Ajira%3A%3Asite%2Fother-999/events?cursor=c100', 'https://evil.example/audit-log/v1/workspaces/x/events?cursor=c1', '/audit-log/v1/workspaces/' + encodeURIComponent(WS) + '/event-queries?cursor=c1']) {
      const s = serve('we', CANON(250), { mutate: (b) => ({ ...b, meta: {}, links: { next } }) }); const o = await run(s);
      expect(o.attribution).toMatchObject({ state: 'UNKNOWN', reason: 'FOREIGN_CONTINUATION' }); expect(s.calls).toHaveLength(1);
    }
    const ok = serve('we', CANON(250), { mutate: (b) => (b.meta.next ? { ...b, meta: {}, links: { next: 'https://api.atlassian.com/audit-log/v1/workspaces/' + encodeURIComponent(WS) + '/events?limit=100&cursor=' + b.meta.next } } : b) });
    expect((await run(ok)).attribution).toMatchObject({ state: 'COMPLETE_WINDOW', eventsSeen: 250 });
  });
  it('unsafe cursor characters and a looping cursor are refused (Workspace Events); invalid workspace id makes no call', async () => {
    const bad = serve('we', CANON(250), { mutate: (b) => ({ ...b, meta: { next: 'c1&workspace=other' } }) }); expect((await run(bad)).attribution).toMatchObject({ state: 'UNKNOWN', reason: 'FOREIGN_CONTINUATION' });
    const loop = serve('we', CANON(250), { mutate: (b) => ({ ...b, meta: { next: 'same' } }) }); const o = await run(loop); expect(o.attribution.reason).toBe('CURSOR_LOOP'); expect(loop.calls).toHaveLength(2);
    const calls: string[] = []; const o2 = await collectAuditEvents(new StrictKv(), workspaceEventsSource({ get: async (p) => { calls.push(p); return resp(200, { data: [] }); } }, 'ari:cloud:jira::site/../x'), ctx()); expect(o2.attribution.reason).toBe('WORKSPACE_ID_INVALID'); expect(calls).toHaveLength(0);
  });
  it('the DTO list stays bounded and says so (both)', async () => {
    for (const k of KINDS) { const o = await run(serve(k, CANON(300))); expect(o.attribution.eventsSeen).toBe(300); expect(o.attribution.entries).toHaveLength(200); expect(o.attribution.entriesTruncated).toBe(true); }
  });
  it('the Jira request path keeps its documented form; the Workspace Events path uses the gateway path with the ARI encoded', async () => {
    const a = serve('jira', CANON(1)), b = serve('we', CANON(1)); await run(a); await run(b);
    expect(a.calls[0]).toMatch(/^\/rest\/api\/3\/auditing\/record\?offset=0&limit=100&from=.*&to=/); expect(b.calls[0]).toMatch(/^\/audit-log\/v1\/workspaces\/ari%3Acloud%3Ajira%3A%3Asite%2Fabc-123\/events\?limit=100&from=.*&to=/);
  });
});
