/** R77: the Forge-bound loader of the raw-evidence retention (the only file here that imports @forge/kvs). Called once per invocation by the legacy resolver wrapper, the scheduled and the consumer entries and, through deps.beforeInvocation, by the enterprise registry. */
import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { fencedKvs } from './deletionFence';
import { EntityStore } from './entityStore';
import { createEntityEvidenceRetentionStore, loadEvidenceRetention, type EvidenceRetentionConfigStore } from './evidenceRetentionStore';

let store: EvidenceRetentionConfigStore | null = null;
export const forgeEvidenceRetentionStore = (): EvidenceRetentionConfigStore => (store ??= createEntityEvidenceRetentionStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any })));
export const primeEvidenceRetention = (): Promise<{ days: number; readable: boolean }> => loadEvidenceRetention({ read: async () => forgeEvidenceRetentionStore().read() });   // store creation happens inside the loader's guarded read: this never throws
