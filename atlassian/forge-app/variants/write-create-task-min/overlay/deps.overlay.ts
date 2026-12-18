/**
 * VARIANT OVERLAY (write-create-task-min). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.writeCreateTask`: the change store over the enterprise KV
 * (family WRITE_CHANGE: audit-period TTL, installation enumeration, delete-all and identity erasure reach it), the Jira create-task adapter (as the invoking, approving administrator) and the installation
 * kill switch (default OFF per installation). Writes additionally need the flag ENTERPRISE_WRITE_CREATE_TASK=true and the manifest scopes of this variant.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteSwitch } from './writeChangeStore';
import type { TaskRecord } from '../../domain/enterprise/writes/createTask';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { forgeTaskWritePort } from '../../../variants/write-create-task/forgeTaskPort';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const store = createKvSchemaChangeStore<TaskRecord>(base.kv, 'ft.writeChange.createTask@1'); const sw = createKvWriteSwitch(base.kv);
  return { ...base, writeCreateTask: { store, port: () => forgeTaskWritePort(), killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null } };
}
