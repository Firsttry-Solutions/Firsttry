/**
 * RECERTIFICATION variant wiring (NON-PRODUCTION, never imported from src/): supplies `deps.opsRecert` from the EXISTING factories only: the schema-bound ACCESS_REMOVAL change store, the existing access-removal
 * adapter and the recert data source over stored records (variants/ops-recert/recertSource.ts). The revocation itself runs THROUGH the ACCESS_REMOVAL governed engine (no second write path, no new engine).
 *   - OWN KILL SWITCH: the recertification journey has its own switch chain (scope RECERT_REVOKE, default OFF, same WRITE_CHANGE family). Its adapter reads THAT switch before every write, so turning on (or off) the
 *     access-removal journey of a composed package neither opens nor closes recertification, and the reverse.
 *   - The deployment flag is the engine's (ENTERPRISE_WRITE_ACCESS_REMOVAL, default OFF): recertification and access removal share one engine and so one flag; each still needs its own switch, approval,
 *     dry run, typed confirmation and read-back.
 *   - Records of both journeys use the ACCESS_REMOVAL record schema (same engine) but recommendation kinds differ (RECERT_REVOKE vs access kinds), so one journey cannot execute the other's recommendation.
 * Exact grant removal only (no role-actor removal is ever proposed by the source), so only the grant-removal scope is needed.
 */
import type { EnterpriseDeps } from '../../src/resolvers/enterprise/registry';
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import type { RunSource } from '../../src/infra/enterprise/opintelRecert';
import { createKvWriteSwitch } from '../../src/infra/enterprise/writeChangeStore';
import { WRITE_CAPABILITY_ACCESS_REMOVAL } from '../../src/domain/enterprise/writes/accessRemoval';
import type { ChangeRecord } from '../../src/domain/enterprise/writes/governedWriteEngine';
import { createKvSchemaChangeStore } from '../common/kvChangeStore';
import { createJiraAccessRemovalAdapter, type RemovalTransport } from '../write-access-removal/jiraAccessRemovalPort';
import { createKvRecertSource } from './recertSource';

export const RECERT_SWITCH_SCOPE = 'RECERT_REVOKE' as const;
export interface RecertComposeInput { readonly kv: KvStore; readonly removalTransport: RemovalTransport; readonly nowMs: () => number; readonly runSource?: RunSource }
export type RecertSlots = Pick<EnterpriseDeps, 'opsRecert'>;

export function composeRecertWiring(i: RecertComposeInput): RecertSlots {
  const { kv, nowMs } = i; const sw = createKvWriteSwitch(kv, RECERT_SWITCH_SCOPE);
  const store = createKvSchemaChangeStore<ChangeRecord>(kv, `ft.writeChange.${WRITE_CAPABILITY_ACCESS_REMOVAL}@1`);
  const port = () => { const a = createJiraAccessRemovalAdapter({ transport: i.removalTransport, nowMs, allowWrites: () => sw.enabled() }); return { permissions: a.permissions, roles: a.roles, scheme: a.scheme, access: a.access }; };
  return { opsRecert: { store, port, killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, nowMs()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null, recert: createKvRecertSource(kv, i.runSource ? { runSource: i.runSource } : {}) } } as unknown as RecertSlots;
}
