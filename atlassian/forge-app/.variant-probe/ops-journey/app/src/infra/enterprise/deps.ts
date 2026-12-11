/**
 * VARIANT OVERLAY (ops-journey). Staged as src/infra/enterprise/deps.ts (shipped module kept as deps.base.ts and re-exported). Supplies `deps.opsJourney`: the journey port (reads and the single
 * field-trash write, as-user transport), a trash-schema change store over the enterprise KV and the installation kill switch (default OFF per installation, also consulted by the adapter before any write).
 * Writes additionally need ENTERPRISE_WRITE_TRASH_FIELD=true and the manifest scopes of the write-trash-field variant.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { createKvWriteSwitch } from './writeChangeStore';
import type { ChangeRecord } from '../../domain/enterprise/writes/trashField';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { createJourneyPort } from '../../../variants/ops-journey/jiraJourneyPort';
import { forgeAsUserTransport } from '../../../variants/write-config-restore/forgeTransport';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  const store = createKvSchemaChangeStore<ChangeRecord>(base.kv, 'ft.writeChange.trashField@1'); const sw = createKvWriteSwitch(base.kv);
  return { ...base, opsJourney: { store, port: () => createJourneyPort({ transport: forgeAsUserTransport(), nowMs: Date.now, allowWrites: () => sw.enabled() }), killSwitchAllows: () => sw.enabled(), setSwitch: (on: boolean) => sw.set(on, Date.now()), proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null } };
}
