/** R77: the Forge-bound loader of the raw-evidence retention (the only file here that imports @forge/kvs). `withEnforcedEvidenceRetention` wraps one whole invocation: the legacy resolver wrapper, the scheduled and the consumer entries and, through deps.aroundInvocation, the enterprise registry. */
import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { fencedKvs } from './deletionFence';
import { EntityStore } from './entityStore';
import { createEntityEvidenceRetentionStore, runWithEvidenceRetention, type EvidenceRetentionConfigStore } from './evidenceRetentionStore';

export const forgeEvidenceRetentionStore = (): EvidenceRetentionConfigStore => createEntityEvidenceRetentionStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }));
/** Runs `fn` inside the invocation's retention scope. The store is created inside the guarded read, so this never throws because of the setting; the default 90 is used when it cannot be read. */
export const withEnforcedEvidenceRetention = <T>(fn: () => Promise<T>): Promise<T> => runWithEvidenceRetention({ read: async () => forgeEvidenceRetentionStore().read() }, fn);
