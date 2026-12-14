/**
 * VARIANT OVERLAY (ops-access-removal). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsAccess` (the governed access-removal journey) and `deps.opsRecert`
 * (the recertification journey, which revokes THROUGH the same ACCESS_REMOVAL engine and port). Both use the removal adapter (as-user transport, DELETE of one permission grant or one role actor, kill switch read before
 * every write) and an ACCESS_REMOVAL change store over the enterprise KV.
 * The recertification DATA source is NOT available in this build: no store of recertification decisions or presence observations exists in the shipped source, so `recert.load()` answers null and `observe()` answers null.
 * The journey then answers RECERT_DATA_UNAVAILABLE / OBSERVATION_NOT_COMPLETE and verifies nothing (fail closed, nothing assumed). Supplying a real source is an owner/engineering decision, not made here.
 * Writes additionally need ENTERPRISE_WRITE_ACCESS_REMOVAL=true, the installation kill switch ON and the manifest scopes of the write-access-removal variant.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteSwitch } from './writeChangeStore';
import { WRITE_CAPABILITY_ACCESS_REMOVAL } from '../../domain/enterprise/writes/accessRemoval';
import type { ChangeRecord } from '../../domain/enterprise/writes/governedWriteEngine';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { createJiraAccessRemovalAdapter } from '../../../variants/write-access-removal/jiraAccessRemovalPort';
import { forgeRemovalTransport } from '../../../variants/write-access-removal/forgeRemovalTransport';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const store = createKvSchemaChangeStore<ChangeRecord>(base.kv, `ft.writeChange.${WRITE_CAPABILITY_ACCESS_REMOVAL}@1`); const sw = createKvWriteSwitch(base.kv);
  const port = () => { const a = createJiraAccessRemovalAdapter({ transport: forgeRemovalTransport(), nowMs: Date.now, allowWrites: () => sw.enabled() }); return { permissions: a.permissions, roles: a.roles, scheme: a.scheme, access: a.access }; };
  const wiring = { store, port, killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null };
  return { ...base, opsAccess: wiring, opsRecert: { ...wiring, recert: { load: async () => null, observe: async () => null } } };
}
