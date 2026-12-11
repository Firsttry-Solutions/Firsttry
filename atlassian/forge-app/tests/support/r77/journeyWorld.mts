/** World for the OPS-JOURNEY tests (R77): synthetic Jira + the variant journey adapter + the REAL resolver module handlers + in-memory stores. No network, no customer data. */
import { opsJourneyModule } from '../../../src/resolvers/enterprise/modules/opsJourney';
import { createJourneyPort } from '../../../variants/ops-journey/jiraJourneyPort';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { WRITE_FLAG_TRASH_FIELD } from '../../../src/domain/enterprise/writes/writePort';
import type { KvStore, SetOptions } from '../../../src/domain/enterprise/kvPort';
import { JourneyJira } from './journeyJira.mts';
import { AuditSink, MemoryWriteStore, actorOf } from './writeFakes.mts';

export function memoryKv(): KvStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(); const o = { data } as { data: Map<string, unknown> };
  return Object.assign(o, {
    async get(k: string) { return data.get(k); },
    async set(k: string, v: unknown, opt?: SetOptions) { if (opt?.failIfExists && data.has(k)) { const e = new Error('KEY_ALREADY_EXISTS'); (e as any).code = 'KEY_ALREADY_EXISTS'; throw e; } data.set(k, JSON.parse(JSON.stringify(v))); },
    async delete(k: string) { data.delete(k); },
    async list(prefix: string, cursor: string | null, limit: number) { const all = [...data.keys()].filter((k) => k.startsWith(prefix)).sort(); const start = cursor ? Number(cursor) : 0; const keys = all.slice(start, start + limit); return { keys, nextCursor: start + limit < all.length ? String(start + limit) : null }; },
  }) as never;
}

/** The fixture: two real candidates (one plain, one duplicate-with-used-sibling), one used field, one all-unused duplicate pair (review only). */
export function fixtureJira(): JourneyJira {
  return new JourneyJira().add(10001, 'Legacy budget', 'text').add(10002, 'Team', 'select', { contexts: ['1'], projects: ['10000'], screens: ['5'] })
    .add(10003, 'Region', 'select').add(10004, 'Region', 'select', { contexts: ['2'], projects: ['10000'], screens: ['5'] }).add(10005, 'Spare', 'text').add(10006, 'Spare', 'text');
}
export function journeyWorld(over: { wired?: boolean; maxPages?: number; jira?: JourneyJira } = {}) {
  const jira = over.jira ?? fixtureJira(); const store = new MemoryWriteStore(); const audit = new AuditSink(); const kv = memoryKv(); const clock = { t: Date.parse('2026-12-10T10:00:00Z') };
  const env: Record<string, string | undefined> = { [WRITE_FLAG_TRASH_FIELD]: 'true' }; const kill = { allow: true }; const adapter = { open: true };   // `adapter.open=false` closes the switch ONLY where the adapter reads it (after the engine passed its own check)
  const port = createJourneyPort({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow && adapter.open, maxPages: over.maxPages });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) },
      ...(over.wired === false ? {} : { opsJourney: { store, port: () => port, killSwitchAllows: async () => kill.allow, setSwitch: async (on: boolean) => { kill.allow = on; return on; }, proposerOf: async (id: string) => (store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null } }) } } as any);
  /** one resolver invocation as administrator `who`; the clock moves 1s before every call so that "after" is always measurable */
  const invoke = async (key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return opsJourneyModule.resolvers[key]({ payload }, call(who)); };
  return { jira, store, audit, kv, clock, env, kill, adapter, port, call, invoke };
}
export type World = ReturnType<typeof journeyWorld>;
