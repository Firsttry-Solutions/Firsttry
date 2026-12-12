/**
 * VARIANT OVERLAY (ops-deploy). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsDeploy` (the cross-environment deployment journey): the config-restore adapter on
 * the TARGET site (as-user transport; ADD of one permission grant or one group role actor only; kill switch read before every write), a TARGET_CHANGE change store over the enterprise KV, the installation's own restore-access policy
 * (DEFAULT-DENY) and a READ-ONLY view of the SOURCE site's IMPORTED signed snapshots (administrator import into its own IMPORTED_SOURCE family, default-deny without an owner-configured source tenant and trust policy; default: none, so every plan is refused). Writes additionally need ENTERPRISE_WRITE_TARGET_CHANGE=true, the installation kill switch ON, the manifest
 * scopes of the write-config-restore variant, a configured source tenant and trust policy, and a trusted signed snapshot. Nothing here is a migration or a sandbox deployment.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteSwitch } from './writeChangeStore';
import { WRITE_CAPABILITY_TARGET_CHANGE } from '../../domain/enterprise/writes/targetChange';
import type { ChangeRecord } from '../../domain/enterprise/writes/governedWriteEngine';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { forgeAsUserTransport } from '../../../variants/write-config-restore/forgeTransport';
import { restoreAccessPolicyProvider } from '../../../variants/ops-restore/restoreAccessPolicy';
import { createKvImportedSourceStore } from './importedSourceStore';
import { resolveDeploySource, resolveDeployImportConfig } from '../../../variants/ops-deploy/deploySource';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const env = () => (base.flagEnv ? base.flagEnv() : {});
  const store = createKvSchemaChangeStore<ChangeRecord>(base.kv, `ft.writeChange.${WRITE_CAPABILITY_TARGET_CHANGE}@1`); const sw = createKvWriteSwitch(base.kv);
  const imports = createKvImportedSourceStore(base.kv, Date.now);
  const port = () => {
    const a = createJiraConfigRestoreAdapter({ transport: forgeAsUserTransport(), nowMs: Date.now, allowWrites: () => sw.enabled(), readPolicy: restoreAccessPolicyProvider(env) });
    const source = resolveDeploySource(env(), imports);
    return { permissions: a.permissions, roles: a.roles, access: a.access, ...(source ? { source } : {}) };
  };
  return { ...base, opsDeploy: { store, port, killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null }, opsDeployImport: { store: imports, config: () => resolveDeployImportConfig(env()) } };
}
