/**
 * VARIANT OVERLAY (ops-restore). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsRestore`: the config-restore adapter (as-user transport, kill switch read
 * before every write), a CONFIG_RESTORE change store over the enterprise KV, the signed-snapshot store (read side) and the DEFAULT-DENY restore-access and snapshot-trust policies (variants/ops-restore/restoreAccessPolicy.ts).
 * Writes additionally need ENTERPRISE_WRITE_CONFIG_RESTORE=true, the installation kill switch ON, the manifest scopes of the write-config-restore variant and a trusted signed snapshot.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteSwitch } from './writeChangeStore';
import { createKvConfigSnapshotStore, configSnapshotStoreEnabled } from './configSnapshotStore';
import { WRITE_CAPABILITY_CONFIG_RESTORE } from '../../domain/enterprise/writes/configRestore';
import type { ChangeRecord } from '../../domain/enterprise/writes/governedWriteEngine';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { forgeAsUserTransport } from '../../../variants/write-config-restore/forgeTransport';
import { resolveSnapshotPolicy, restoreAccessPolicyProvider } from '../../../variants/ops-restore/restoreAccessPolicy';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const env = () => (base.flagEnv ? base.flagEnv() : {});
  const store = createKvSchemaChangeStore<ChangeRecord>(base.kv, `ft.writeChange.${WRITE_CAPABILITY_CONFIG_RESTORE}@1`); const sw = createKvWriteSwitch(base.kv);
  const port = () => {
    const a = createJiraConfigRestoreAdapter({ transport: forgeAsUserTransport(), nowMs: Date.now, allowWrites: () => sw.enabled(), readPolicy: restoreAccessPolicyProvider(env) });
    return { fields: a.fields, permissions: a.permissions, roles: a.roles, access: a.access, snapshots: createKvConfigSnapshotStore(base.kv, configSnapshotStoreEnabled(env()), Date.now), snapshotPolicy: resolveSnapshotPolicy(env()) };
  };
  return { ...base, opsRestore: { store, port, killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null } };
}
