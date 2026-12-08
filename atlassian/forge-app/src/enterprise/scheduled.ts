/**
 * Scheduled-trigger entry (hourly pump). Invoked by the platform as `handler(event, context)`. It does nothing unless an administrator opted in (default OFF) and the
 * installation is licensed; it makes no Jira call and has no administrator authority. See infra/enterprise/scheduleRuntime.ts for the order of steps.
 */
import { buildCollectionRuntime } from '../infra/enterprise/collectionRuntime';
import { runScheduledPump } from '../infra/enterprise/scheduleRuntime';
import type { CollectionPorts } from '../infra/enterprise/collectionRuntime';
import type { EntitlementState } from '../domain/enterprise/sharedContracts';
import { createSystemAuthority, runPumpMaintenance } from '../infra/enterprise/pumpMaintenance';
import type { GovernanceStore } from '../domain/enterprise/decisions/ports';
import { createCampaignKv } from '../infra/enterprise/campaignKv';
import { createEphemeralSealingKeyProvider, createInvocationSealer } from '../infra/enterprise/sealer';
import { normalizeInstallation } from '../domain/enterprise/assurance/authorize';
import { randomBytes } from 'crypto';
import { currentVerificationPolicy } from '../infra/enterprise/verificationPolicy';
import { createCorrectiveLinkPort } from '../infra/enterprise/correctiveLinkPort';
import { remediationSubjectOf } from '../infra/enterprise/remediationSubject';

export function createScheduledHandler(portsFor: (context: unknown) => CollectionPorts, maintenanceFor?: (ports: CollectionPorts, context: unknown) => ((entitlement: EntitlementState) => Promise<ReadonlyArray<{ step: string; status: string; detail: string }>>)) {
  return async (_event: unknown, context: unknown) => {
    const ports = portsFor(context);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const deps = rt.scheduleDeps();
    return runScheduledPump(maintenanceFor ? { ...deps, maintenance: maintenanceFor(ports, context) } : deps);
  };
}

/**
 * Production maintenance composition (R67/R76): governance cells over the entity transactions, campaign records over the entity-routed KvStore. `composeMaintenance` is the ONE place the pump's ports are
 * composed (sealed per-invocation system authority, policy seam, corrective-link port); the shipped entry only supplies the Forge-bound governance store, tests supply the harness store.
 */
export const composeMaintenance = (ports: CollectionPorts, context: unknown, governance: GovernanceStore) => (entitlement: EntitlementState) => {
  const c = (context ?? {}) as { cloudId?: unknown; installContext?: unknown };
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));   // per-invocation CSPRNG key; nothing persisted
  const system = createSystemAuthority({ sealer, tenantId: normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext), invocationId: sealer.seal('invocation-id:v1').slice(0, 32), clock: ports.clock });
  const campaigns = createCampaignKv(ports.kv);
  // R76: the machine-observed verification step runs on PRODUCTION-composed ports: the current verification policy seam, and the corrective-link port over the stored remediation link ledger (read-only, no Jira).
  return runPumpMaintenance({ system, kv: ports.kv, clock: ports.clock, entitlement, governance, campaigns, verificationPolicy: currentVerificationPolicy, hasCorrectiveLink: createCorrectiveLinkPort({ governance, subjectKeyOf: remediationSubjectOf(campaigns) }) });
};
const productionMaintenance = (ports: CollectionPorts, context: unknown) => {
  const { kvs, Filter, FilterConditions } = require('@forge/kvs') as typeof import('@forge/kvs');
  const { createForgeGovernanceStore } = require('../infra/enterprise/governanceStore') as typeof import('../infra/enterprise/governanceStore');
  return composeMaintenance(ports, context, createForgeGovernanceStore({ kvs: kvs as any, Filter: Filter as any, FilterConditions: FilterConditions as any }));
};

export const handler = createScheduledHandler((context) => (require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge')).forgeCollectionPorts(context), productionMaintenance);
