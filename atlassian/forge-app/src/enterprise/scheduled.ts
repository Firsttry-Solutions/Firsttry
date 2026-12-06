/**
 * Scheduled-trigger entry (hourly pump). Invoked by the platform as `handler(event, context)`. It does nothing unless an administrator opted in (default OFF) and the
 * installation is licensed; it makes no Jira call and has no administrator authority. See infra/enterprise/scheduleRuntime.ts for the order of steps.
 */
import { buildCollectionRuntime } from '../infra/enterprise/collectionRuntime';
import { runScheduledPump } from '../infra/enterprise/scheduleRuntime';
import type { CollectionPorts } from '../infra/enterprise/collectionRuntime';
import type { EntitlementState } from '../domain/enterprise/sharedContracts';
import { createSystemAuthority, runPumpMaintenance } from '../infra/enterprise/pumpMaintenance';

export function createScheduledHandler(portsFor: (context: unknown) => CollectionPorts, maintenanceFor?: (ports: CollectionPorts, context: unknown) => ((entitlement: EntitlementState) => Promise<ReadonlyArray<{ step: string; status: string; detail: string }>>)) {
  return async (_event: unknown, context: unknown) => {
    const ports = portsFor(context);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const deps = rt.scheduleDeps();
    return runScheduledPump(maintenanceFor ? { ...deps, maintenance: maintenanceFor(ports, context) } : deps);
  };
}

/** Production maintenance: governance cells over the entity transactions, campaign records over the entity-routed KvStore (R67). */
const productionMaintenance = (ports: CollectionPorts, context: unknown) => (entitlement: EntitlementState) => {
  const { kvs, Filter, FilterConditions } = require('@forge/kvs') as typeof import('@forge/kvs');
  const { createForgeGovernanceStore } = require('../infra/enterprise/governanceStore') as typeof import('../infra/enterprise/governanceStore');
  const { createCampaignKv } = require('../infra/enterprise/campaignKv') as typeof import('../infra/enterprise/campaignKv');
  const { createEphemeralSealingKeyProvider, createInvocationSealer } = require('../infra/enterprise/sealer') as typeof import('../infra/enterprise/sealer');
  const { normalizeInstallation } = require('../domain/enterprise/assurance/authorize') as typeof import('../domain/enterprise/assurance/authorize');
  const { randomBytes } = require('crypto') as typeof import('crypto');
  const c = (context ?? {}) as { cloudId?: unknown; installContext?: unknown };
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));   // per-invocation CSPRNG key; nothing persisted
  const system = createSystemAuthority({ sealer, tenantId: normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext), invocationId: sealer.seal('invocation-id:v1').slice(0, 32), clock: ports.clock });
  return runPumpMaintenance({ system, kv: ports.kv, clock: ports.clock, entitlement, governance: createForgeGovernanceStore({ kvs: kvs as any, Filter: Filter as any, FilterConditions: FilterConditions as any }), campaigns: createCampaignKv(ports.kv) });
};

export const handler = createScheduledHandler((context) => (require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge')).forgeCollectionPorts(context), productionMaintenance);
