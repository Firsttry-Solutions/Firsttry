/** World for the OPS-JOURNEY tests (R77): synthetic Jira + the variant journey adapter + the REAL resolver module handlers + in-memory stores. No network, no customer data. */
import { opsJourneyModule } from '../../../src/resolvers/enterprise/modules/opsJourney';
import { opsBulkModule } from '../../../src/resolvers/enterprise/modules/opsBulk';
import { opsInboxModule } from '../../../src/resolvers/enterprise/modules/opsInbox';
import { opsRecertSourceModule } from '../../../src/resolvers/enterprise/modules/opsRecertSource';
import { createJourneyPort } from '../../../variants/ops-journey/jiraJourneyPort';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { WRITE_FLAG_TRASH_FIELD } from '../../../src/domain/enterprise/writes/writePort';
import type { KvStore, SetOptions } from '../../../src/domain/enterprise/kvPort';
import { createKvWriteChangeStore } from '../../../src/infra/enterprise/writeChangeStore';
import { JourneyJira } from './journeyJira.mts';
import { createInventoryModule } from '../../../src/resolvers/enterprise/modules/inventory';
import { listIndex } from '../../../src/infra/enterprise/inventoryStore';
import type { AdminInventoryPort } from '../../../src/infra/enterprise/inventoryService';
import { AuditSink, MemoryWriteStore, actorOf } from './writeFakes.mts';

const ALL: Record<string, (r: unknown, c: never) => Promise<unknown>> = { ...opsJourneyModule.resolvers, ...opsBulkModule.resolvers, ...opsInboxModule.resolvers, ...opsRecertSourceModule.resolvers } as never;
export function memoryKv(): KvStore & { data: Map<string, unknown>; ttls: Map<string, unknown> } {
  const data = new Map<string, unknown>(); const ttls = new Map<string, unknown>(); const o = { data, ttls } as { data: Map<string, unknown>; ttls: Map<string, unknown> };
  return Object.assign(o, {
    async get(k: string) { return data.get(k); },
    async set(k: string, v: unknown, opt?: SetOptions) { if (opt?.failIfExists && data.has(k)) { const e = new Error('KEY_ALREADY_EXISTS'); (e as any).code = 'KEY_ALREADY_EXISTS'; throw e; } data.set(k, JSON.parse(JSON.stringify(v))); ttls.set(k, opt?.ttl); },
    async delete(k: string) { data.delete(k); },
    async list(prefix: string, cursor: string | null, limit: number) { const all = [...data.keys()].filter((k) => k.startsWith(prefix)).sort(); const start = cursor ? Number(cursor) : 0; const keys = all.slice(start, start + limit); return { keys, nextCursor: start + limit < all.length ? String(start + limit) : null }; },
  }) as never;
}

/** The fixture: two real candidates (one plain, one duplicate-with-used-sibling), one used field, one all-unused duplicate pair (review only). */
export function fixtureJira(): JourneyJira {
  return new JourneyJira().add(10001, 'Legacy budget', 'text').add(10002, 'Team', 'select', { contexts: ['1'], projects: ['10000'], screens: ['5'] })
    .add(10003, 'Region', 'select').add(10004, 'Region', 'select', { contexts: ['2'], projects: ['10000'], screens: ['5'] }).add(10005, 'Spare', 'text').add(10006, 'Spare', 'text');
}
/** The synthetic READ-ONLY admin inventory port (what the shipped collector reads: field/search with screensCount, contextsCount and lastUsed) over the same synthetic Jira. */
export interface InvOpts { lastUsed: Map<string, { type: string; value?: string }>; locked: Set<string>; calls: string[]; fault: ((kind: 'fields' | 'trashed', startAt: number, n: number) => 'RATE_LIMIT' | 'SERVER_ERROR' | 'MALFORMED' | 'SHORT_PAGE' | null) | null }
export function inventoryPort(jira: JourneyJira, o: InvOpts): AdminInventoryPort {
  const res = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => body });
  const page = (kind: 'fields' | 'trashed') => async (startAt: number, max: number) => {
    o.calls.push(`${kind}:${startAt}:${max}`); const n = o.calls.filter((c) => c.startsWith(`${kind}:`)).length; const f = o.fault?.(kind, startAt, n) ?? null;
    if (f === 'RATE_LIMIT') return res(429, {}, { 'retry-after': '1' }); if (f === 'SERVER_ERROR') return res(500, {}); if (f === 'MALFORMED') return res(200, { values: 'nope' });
    const all = [...jira.fields.entries()].filter(([, x]) => x.state === (kind === 'fields' ? 'ACTIVE' : 'TRASHED')).sort((a, b) => Number(a[0].slice(12)) - Number(b[0].slice(12)));
    const vs = all.slice(startAt, startAt + max); const shown = f === 'SHORT_PAGE' ? vs.slice(0, Math.max(0, vs.length - 1)) : vs;
    return res(200, { startAt, maxResults: max, total: all.length, isLast: startAt + vs.length >= all.length, values: shown.map(([id, x]) => (kind === 'fields' ? { id, name: x.name, schema: { custom: x.type, type: x.type }, isLocked: o.locked.has(id), screensCount: x.screens.length, contextsCount: x.contexts.length, lastUsed: o.lastUsed.get(id) ?? { type: 'NO_INFORMATION' } } : { id, name: x.name, deletionTime: '2026-01-01T00:00:00.000Z' })) });
  };
  const empty = async (startAt: number, max: number) => res(200, { startAt, maxResults: max, total: 0, isLast: true, values: [] });
  return { fields: page('fields'), trashedFields: page('trashed'), groups: empty, issueTypes: async () => res(200, []), filters: empty, dashboards: empty } as unknown as AdminInventoryPort;
}
export function journeyWorld(over: { wired?: boolean; maxPages?: number; jira?: JourneyJira; autoCollect?: boolean; realStore?: boolean } = {}) {
  const jira = over.jira ?? fixtureJira(); const kvForStore = memoryKv(); const store = (over.realStore ? createKvWriteChangeStore(kvForStore) : new MemoryWriteStore()) as MemoryWriteStore; const audit = new AuditSink(); const kv = kvForStore; const clock = { t: Date.parse('2026-12-10T10:00:00Z') };
  const env: Record<string, string | undefined> = { [WRITE_FLAG_TRASH_FIELD]: 'true' }; const kill = { allow: true }; const adapter = { open: true };   // `adapter.open=false` closes the switch ONLY where the adapter reads it (after the engine passed its own check)
  const port = createJourneyPort({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow && adapter.open, maxPages: over.maxPages });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) },
      ...(over.wired === false ? {} : { opsJourney: { restoreRecords: store as never, store, port: () => port, killSwitchAllows: async () => kill.allow, setSwitch: async (on: boolean) => { kill.allow = on; return on; }, proposerOf: async (id: string) => (over.realStore ? ((await (store as any).get('x', id))?.record.proposer as any) : (store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any)) ?? null } }) } } as any);
  /** one resolver invocation as administrator `who`; the clock moves 1s before every call so that "after" is always measurable */
  const invoke = async (key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { if (over.autoCollect !== false && ['ft_opsJourneyCollect_v1', 'ft_opsJourneyPropose_v1', 'ft_opsJourneyMonitor_v1', 'ft_opsBulkPropose_v1'].includes(key) && (await listIndex(kv)).entries.length === 0) { const c = await collect(); if (!c.ok || c.data.seq === undefined) throw new Error(`COLLECT_FAILED ${JSON.stringify(c).slice(0, 200)}`); } clock.t += 1000; return ALL[key]({ payload }, call(who)); };
  const inv: InvOpts = { lastUsed: new Map(), locked: new Set(), calls: [], fault: null }; const invMod = createInventoryModule(() => inventoryPort(jira, inv));
  /** the REAL shipped collector, called with one client request id until it ends (IN_PROGRESS and WAITING_QUOTA continue) */
  const collect = async (id = 'journey-inv-0001', max = 40): Promise<any> => { let last: any; for (let i = 0; i < max; i++) { clock.t += 1000; last = await invMod.resolvers.ft_collectInventory_v1({ payload: { clientRequestId: id } }, call(1) as never); if (!last.ok || !['IN_PROGRESS', 'WAITING_QUOTA'].includes(last.data.status)) break; if (last.data.status === 'WAITING_QUOTA') clock.t += 60_000; } return last; };
  return { jira, store, audit, kv, clock, env, kill, adapter, port, call, invoke, inv, collect };
}
export type World = ReturnType<typeof journeyWorld>;
