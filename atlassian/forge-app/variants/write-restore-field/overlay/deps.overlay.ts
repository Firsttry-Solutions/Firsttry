/**
 * VARIANT OVERLAY (write-restore-field). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.writeRestore`: the real change store over the
 * enterprise KV, the Jira restore-field adapter and the installation kill switch (default OFF per installation). Writes additionally need the flag ENTERPRISE_WRITE_RESTORE_FIELD=true and the variant scope.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteChangeStore, createKvWriteSwitch } from './writeChangeStore';
import { forgeRestoreFieldWritePort } from '../../../variants/write-restore-field/forgeRestoreFieldPort';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const store = createKvWriteChangeStore(base.kv); const sw = createKvWriteSwitch(base.kv);
  return { ...base, writeRestore: { store, port: () => forgeRestoreFieldWritePort(), killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null } };
}
