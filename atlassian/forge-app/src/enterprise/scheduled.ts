/**
 * Scheduled-trigger entry (hourly pump). Invoked by the platform as `handler(event, context)`. It does nothing unless an administrator opted in (default OFF) and the
 * installation is licensed; it makes no Jira call and has no administrator authority. See infra/enterprise/scheduleRuntime.ts for the order of steps.
 */
import '../infra/storageWriteGuard.install';   // R77: persistent-write guard
import { buildCollectionRuntime } from '../infra/enterprise/collectionRuntime';
import { runScheduledPump, type MaintenanceMode } from '../infra/enterprise/scheduleRuntime';
import type { CollectionPorts } from '../infra/enterprise/collectionRuntime';
import type { EntitlementState } from '../domain/enterprise/sharedContracts';
import { createSystemAuthority, runPumpMaintenance } from '../infra/enterprise/pumpMaintenance';
import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { randomBytes } from 'crypto';
import { forgeCollectionPorts } from '../infra/enterprise/collectionForge';
import { createForgeGovernanceStore } from '../infra/enterprise/governanceStore';
import { fencedKvs } from '../infra/enterprise/deletionFence';
import { createCampaignKv } from '../infra/enterprise/campaignKv';
import { createEphemeralSealingKeyProvider, createInvocationSealer } from '../infra/enterprise/sealer';
import { normalizeInstallation } from '../domain/enterprise/assurance/authorize';
import { identityErasureExtras } from '../infra/enterprise/identityWiring';
import { forgeSecretPort } from '../infra/enterprise/installSecret';
import type { GovernanceStore } from '../domain/enterprise/decisions/ports';
import { currentVerificationPolicy } from '../infra/enterprise/verificationPolicy';
import { createCorrectiveLinkPort } from '../infra/enterprise/correctiveLinkPort';
import { remediationSubjectOf } from '../infra/enterprise/remediationSubject';
import { EntityStore } from '../infra/enterprise/entityStore';
import { createAuditStore } from '../infra/enterprise/auditStore';
import { createEntityAuditRetentionStore, type AuditRetentionConfigStore } from '../infra/enterprise/auditRetentionStore';
import { privacyMaintenanceStep } from '../infra/enterprise/privacyMaintenanceStep';
import { privacyReportingEnabled } from '../infra/enterprise/privacyReporting';
import { forgePumpEnv } from '../infra/enterprise/forgePumpEnv';
import { composeReporting } from '../infra/enterprise/privacyReportingWiring';
import { forgePrivacyHelper } from '../infra/enterprise/forgePrivacyBinding';
import { createActorLinkStore } from '../infra/enterprise/actorLinkStore';
import { withLicenceFallback } from '../infra/enterprise/licenceComposition';
import { LICENCE_FALLBACK_BUILD } from '../infra/enterprise/licenceBuildConfig';
import { forgeRequestAtlassian } from '../infra/enterprise/licenceForge';

export function createScheduledHandler(portsFor: (context: unknown) => CollectionPorts | Promise<CollectionPorts>, maintenanceFor?: (ports: CollectionPorts, context: unknown) => ((entitlement: EntitlementState, mode?: MaintenanceMode) => Promise<ReadonlyArray<{ step: string; status: string; detail: string }>>)) {
  return async (_event: unknown, context: unknown) => {
    const ports = await portsFor(context);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const deps = rt.scheduleDeps();
    return runScheduledPump(maintenanceFor ? { ...deps, maintenance: maintenanceFor(ports, context) } : deps);
  };
}

/**
 * Production maintenance: governance cells over the entity transactions, campaign records over the entity-routed KvStore (R67). R76: the modules are bound with static imports (was lazy `require`) so the
 * shipped `handler` export can be entered by tests with `@forge/kvs` / `@forge/api` replaced (the lazy require bypassed the module graph and could not be exercised outside the Forge bundler).
 */
/**
 * R76: `composeMaintenance` is the ONE place the pump's ports are composed (sealed per-invocation system authority, verification policy seam, read-only corrective-link port over the stored remediation
 * ledger); the shipped entry supplies the Forge-bound governance store, tests may supply the harness store.
 */
export const composeMaintenance = (ports: CollectionPorts, context: unknown, governance: GovernanceStore, retention?: AuditRetentionConfigStore) => (entitlement: EntitlementState, mode?: MaintenanceMode) => {
  const c = (context ?? {}) as { cloudId?: unknown; installContext?: unknown };
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));   // per-invocation CSPRNG key; nothing persisted
  const system = createSystemAuthority({ sealer, tenantId: normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext), invocationId: sealer.seal('invocation-id:v1').slice(0, 32), clock: ports.clock });
  const campaigns = createCampaignKv(ports.kv);
  const auditTenant = normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext);
  const auditStore = createAuditStore({ store: governance, kv: ports.kv, binder: null, nowMs: () => ports.clock.nowMs(), ...(retention ? { retention: async () => { const r = await retention.read(); return { ttlDays: r.ttlDays, cap: r.cap }; } } : {}) });
  const idExtras = identityErasureExtras({ secrets: forgeSecretPort(fencedKvs(kvs) as any), random: { bytes: (n: number) => Uint8Array.from(randomBytes(n)) }, kv: ports.kv, installationId: normalizeInstallation(c.cloudId) ?? normalizeInstallation(c.installContext), nowMs: () => ports.clock.nowMs() });
  // R76 PRIV4: FREE_FLOOR resume of an interrupted free-text redaction, with the same system signer as the lineage transformation (no signer => it stays MIGRATION_PENDING).
  // R76 PRIV4 (CANDIDATE, DEFAULT OFF): the Atlassian personal-data reporting. `composeReporting` returns undefined unless ENTERPRISE_PRIVACY_REPORTING is exactly ON, so with the flag OFF this line changes nothing.
  const reportingC = !privacyReportingEnabled(forgePumpEnv()) ? undefined : composeReporting({ env: forgePumpEnv(), entities: new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }), clock: ports.clock, secrets: forgeSecretPort(fencedKvs(kvs) as any), random: { bytes: (n: number) => Uint8Array.from(randomBytes(n)) }, helper: forgePrivacyHelper });
  const privacy = () => privacyMaintenanceStep({ ...(reportingC ? { reporting: reportingC.reporting } : {}), ...(idExtras.transform ? { redaction: { store: governance, kv: idExtras.transform.kv, nowMs: idExtras.transform.nowMs, signer: idExtras.transform.signer } } : {}), erasure: { ...(reportingC ? { accountRegister: reportingC.erase } : {}), store: governance, ...(auditTenant ? { audit: { store: auditStore, tenantId: auditTenant } } : {}), kv: ports.kv, links: createActorLinkStore(ports.kv), clock: ports.clock, random: (n: number) => Uint8Array.from(randomBytes(n)), ...idExtras } });   // R76 B: FREE_FLOOR resume of an interrupted identity erasure
  const systemAudit = auditTenant === null ? undefined : async (e: { kind: string; operationId: string; count: number }): Promise<'RECORDED' | 'PENDING'> => {   // R76 AUDIT3: MANDATORY system mutation event (unattributed); an append that fails is parked in the outbox with its KNOWN outcome
    const input = { tenantId: auditTenant, class: 'MANDATORY' as const, kind: e.kind, outcome: 'ALLOWED' as const, subjectRef: null, operationId: e.operationId.length > 128 ? e.operationId.slice(0, 128) : e.operationId, reasonCode: `COUNT:${Math.min(e.count, 99999)}`, occurredAtUtc: new Date(ports.clock.nowMs()).toISOString() };
    const r = await auditStore.append(input).catch(() => ({ status: 'UNAVAILABLE' as const }));
    if (r.status === 'APPENDED' || r.status === 'REPLAY') return 'RECORDED';
    await auditStore.outbox(input).catch(() => null); return 'PENDING';
  };
  const auditReconcile = auditTenant === null ? undefined : () => auditStore.reconcile(auditTenant);   // R76 AUDITLOG: pending-audit reconciliation and retention trim (no attribution is bound by the system)
  return runPumpMaintenance({ privacy, ...(auditReconcile ? { auditReconcile } : {}), ...(systemAudit ? { systemAudit } : {}), system, kv: ports.kv, clock: ports.clock, entitlement, governance, campaigns, ...(mode ? { mode } : {}), verificationPolicy: () => currentVerificationPolicy(ports.kv), hasCorrectiveLink: createCorrectiveLinkPort({ governance, subjectKeyOf: remediationSubjectOf(campaigns) }) });
};
const productionMaintenance = (ports: CollectionPorts, context: unknown) => composeMaintenance(ports, context, createForgeGovernanceStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any }), createEntityAuditRetentionStore(new EntityStore({ kvs: fencedKvs(kvs) as any, Filter: Filter as any, FilterConditions: FilterConditions as any })));

/** R76: the licence fallback is attached here and only here, and only when the build switch is on (off in production: `withLicenceFallback` then returns the ports unchanged). It must run before the pump gate, so it wraps the ports, ahead of `composeMaintenance`. */
export const composePorts = async (context: unknown): Promise<CollectionPorts> =>
  withLicenceFallback(forgeCollectionPorts(context), context, LICENCE_FALLBACK_BUILD, () => ({ requestAtlassian: forgeRequestAtlassian }));
export const handler = createScheduledHandler(composePorts, productionMaintenance);
