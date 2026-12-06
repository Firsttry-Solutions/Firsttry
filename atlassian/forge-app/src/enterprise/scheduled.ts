/**
 * Scheduled-trigger entry (hourly pump). Invoked by the platform as `handler(event, context)`. It does nothing unless an administrator opted in (default OFF) and the
 * installation is licensed; it makes no Jira call and has no administrator authority. See infra/enterprise/scheduleRuntime.ts for the order of steps.
 */
import { buildCollectionRuntime } from '../infra/enterprise/collectionRuntime';
import { runScheduledPump } from '../infra/enterprise/scheduleRuntime';
import type { CollectionPorts } from '../infra/enterprise/collectionRuntime';
import type { EntitlementState } from '../domain/enterprise/sharedContracts';
import { runPumpMaintenance } from '../infra/enterprise/pumpMaintenance';

export function createScheduledHandler(portsFor: (context: unknown) => CollectionPorts, maintenanceFor?: (ports: CollectionPorts) => ((entitlement: EntitlementState) => Promise<ReadonlyArray<{ step: string; status: string; detail: string }>>)) {
  return async (_event: unknown, context: unknown) => {
    const ports = portsFor(context);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const deps = rt.scheduleDeps();
    return runScheduledPump(maintenanceFor ? { ...deps, maintenance: maintenanceFor(ports) } : deps);
  };
}

/** Production maintenance: governance cells over the entity transactions, campaign records over the entity-routed KvStore (R67). */
const productionMaintenance = (ports: CollectionPorts) => (entitlement: EntitlementState) => {
  const { kvs, Filter, FilterConditions } = require('@forge/kvs') as typeof import('@forge/kvs');
  const { createForgeGovernanceStore } = require('../infra/enterprise/governanceStore') as typeof import('../infra/enterprise/governanceStore');
  const { createCampaignKv } = require('../infra/enterprise/campaignKv') as typeof import('../infra/enterprise/campaignKv');
  return runPumpMaintenance({ kv: ports.kv, clock: ports.clock, entitlement, governance: createForgeGovernanceStore({ kvs: kvs as any, Filter: Filter as any, FilterConditions: FilterConditions as any }), campaigns: createCampaignKv(ports.kv) });
};

export const handler = createScheduledHandler((context) => (require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge')).forgeCollectionPorts(context), productionMaintenance);
