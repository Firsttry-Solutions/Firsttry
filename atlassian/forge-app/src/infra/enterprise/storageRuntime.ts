/** Production assembly of the storage runtime used by the storage resolver module: the complete KvStore (entity routing), the real-chain ChainPort and the shared ftlock lease fence. The only file besides the deletion tool that binds @forge/kvs for Integration A. */
import { kvs, WhereConditions, MetadataField, Filter, FilterConditions } from '@forge/kvs';
import { buildEnterpriseRuntime } from './deletionWiring';
import { fencedKvs } from './deletionFence';
import { createChainPort } from './chainAdapter';
import { acquireLeaseFence, type LeaseResult } from './leaseFence';
import type { KvStoreWithMeta } from './forgeKvs';
import type { ChainPort } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';

export interface StorageRuntime { kv: KvStoreWithMeta; chain: ChainPort; clock: Clock; entityListing: boolean; acquire(purpose: string): Promise<LeaseResult> }
export function createStorageRuntime(clock: Clock): StorageRuntime {
  const rt = buildEnterpriseRuntime({ kvs: fencedKvs(kvs), WhereConditions, MetadataField, Filter, FilterConditions });
  return { kv: rt.kv, chain: createChainPort({ clock }), clock, entityListing: rt.entityListing, acquire: (purpose) => acquireLeaseFence(purpose, clock) };
}
