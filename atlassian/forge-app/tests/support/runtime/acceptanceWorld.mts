import { memSecrets } from '../attributionRig.mts';
import { alertingModule } from '../../../src/resolvers/enterprise/modules/alerting';
import type { AlertSecretPort, DeliveryPort } from '../../../src/domain/enterprise/alerting/engine';
/**
 * Acceptance world (R67): ONE simulated installation (harness world, FakeJira with the shared points pool, FakeKvs, FakeQueue) with the REAL runtime on top, driven only through
 * `registerEnterpriseModules` with deps built by the REAL `createForgeEnterpriseDeps` (central authorisation, sealed context, tri-state probe, actor service) and the REAL modules
 * (collection, campaigns, decisions, reporting, storage) wrapped by `declareWiring`. Doubles: Jira (FakeJira), KVS (FakeKvs), queue, the permission transport (scripted), the governance store
 * (in-memory implementation of the same GovernanceStore contract). Actors are SYNTHETIC (`SYN_` accounts); the identity flag is ON only when a test says so.
 */
import { makeRuntime, TINY, type RigOptions } from '../../domain/enterprise/runtime/support/runtimeRig.mts';
import { createForgeEnterpriseDeps } from '../../../src/infra/enterprise/deps';
import { registerEnterpriseModules, type EnterpriseDeps, type EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { createCollectionModule } from '../../../src/resolvers/enterprise/modules/collection';
import { createCampaignsModule } from '../../../src/resolvers/enterprise/modules/campaigns';
import { decisionsModule } from '../../../src/resolvers/enterprise/modules/decisions';
import { policyModule } from '../../../src/resolvers/enterprise/modules/policy';
import { policyUpgradeModule } from '../../../src/resolvers/enterprise/modules/policyUpgrade';
import { reportingModule } from '../../../src/resolvers/enterprise/modules/reporting';
import { createChainPort } from '../../../src/infra/enterprise/chainAdapter';
import { createStorageModule } from '../../../src/resolvers/enterprise/modules/storage';
import { createInMemoryRoleStore } from '../../../src/infra/enterprise/roleAssignmentStore';
import { createInMemoryConsentStore, type IdentityConsentStore } from '../../../src/infra/enterprise/identityConsentStore';
import { privacyModule } from '../../../src/resolvers/enterprise/modules/privacy';
import type { SecretPort } from '../../../src/infra/enterprise/installSecret';
import { createInMemoryKeyHistoryStore, type KeyHistoryStore } from '../../../src/infra/enterprise/keyHistoryStore';
import { createInMemoryEvidenceRetentionStore } from '../../../src/infra/enterprise/evidenceRetentionStore';
import { evidenceRetentionModule } from '../../../src/resolvers/enterprise/modules/evidenceRetention';
import { createInMemoryAuditRetentionStore } from '../../../src/infra/enterprise/auditRetentionStore';
import { auditRetentionModule } from '../../../src/resolvers/enterprise/modules/auditRetention';
import { signingKeysModule } from '../../../src/resolvers/enterprise/modules/signingKeys';
import { reportSettingsModule } from '../../../src/resolvers/enterprise/modules/reportSettings';
import { createInMemoryAuditorStore } from '../../../src/infra/enterprise/auditorGrantStore';
import { createAuditorAccessModule } from '../../../src/resolvers/enterprise/modules/auditorAccess';
import { InMemoryGovernanceStore } from '../../../src/domain/enterprise/decisions';
import { AuditCapableGovernanceStore } from './auditCapableStore.mts';
import { counterRandom, scriptedTransport, syntheticInstallSecret, request, LICENSE, CLOUD_A, type ProbeScript } from '../enterprise/runtime.mts';
import { syntheticInstallSecret as synSecret } from '../enterprise/syntheticActors.mts';
import { WhereConditions } from '@forge/kvs';
import { createMigrationModule } from '../../../src/resolvers/enterprise/modules/migration';
import { createInventoryModule } from '../../../src/resolvers/enterprise/modules/inventory';
import { changesSinceReviewModule } from '../../../src/resolvers/enterprise/modules/changesSinceReview';
import { attestationModule } from '../../../src/resolvers/enterprise/modules/attestation';
import { createAccessIntelligenceModule } from '../../../src/resolvers/enterprise/modules/accessIntelligence';
import { createAccessDeepeningModule } from '../../../src/resolvers/enterprise/modules/accessDeepening';
import { createLicenceReviewModule } from '../../../src/resolvers/enterprise/modules/licenceReview';
import { createExtendedDatasetsModule } from '../../../src/resolvers/enterprise/modules/extendedDatasets';

export { TINY, LICENSE, CLOUD_A };
/** `auditors` (G20): ON registers the delegated-auditor module and switches ENTERPRISE_AUDITOR_ACCESS on; OFF registers the module with the switch OFF; absent: the module is not registered (all other acceptance worlds unchanged). */
export interface AcceptanceOptions extends RigOptions { /** LMR-03: the alert destination secret store and the OPTIONAL egress adapter (absent: secrets in memory, no adapter = the shipped shape). Flag ENTERPRISE_ALERT_EGRESS via extraEnv. */ alerting?: { secrets?: AlertSecretPort; delivery?: DeliveryPort }; identity?: 'ON' | 'OFF'; attributionSecrets?: 'ON' | 'OFF'; probe?: ProbeScript; auditors?: 'ON' | 'OFF'; /** R76G: ON switches ENTERPRISE_SIGNED_EXPORT on and gives the installation an in-memory signing-secret store and key history (or the ones supplied). */ signedExport?: 'ON' | 'OFF'; signing?: { secrets?: SecretPort; keyHistory?: KeyHistoryStore }; /** R76H: ENTERPRISE_SIGNING_ENVIRONMENT of the deployment (default 'staging'; null = unset) and whether the live chain is readable for the pack chain segment (default true). */ signingEnvironment?: 'staging' | 'production' | null; chainSegment?: boolean; /** R76H: extra deployment variables (for example the encrypted ENTERPRISE_SIGNING_SEED_HEX of an offline-provisioned key). */ extraEnv?: Record<string, string>; /** R76 AUDIT3: ON gives the installation the audit-retention setting store and registers ft_auditRetention_v1 (absent: the module is not registered). */ auditRetention?: boolean; /** R77: ON registers ft_evidenceRetention_v1 with its in-memory setting store. */ evidenceRetention?: boolean; /** R76 IDENT: give the installation the customer consent store (pilot flag stays OFF) and the privacy module that serves it. */ consent?: boolean | IdentityConsentStore }

export function makeAcceptance(o: AcceptanceOptions = {}) {
  const rt = makeRuntime(o);
  const transport = scriptedTransport(o.probe ?? 'ADMIN');
  const governance: InMemoryGovernanceStore = new AuditCapableGovernanceStore();
  const roles = createInMemoryRoleStore();
  const consentStore = o.consent === undefined || o.consent === false ? undefined : o.consent === true ? createInMemoryConsentStore() : o.consent;
  const auditors = createInMemoryAuditorStore();
  const signing = { secrets: o.signing?.secrets ?? ((): SecretPort => { const m = new Map<string, unknown>(); return { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } }; })(), keyHistory: o.signing?.keyHistory ?? createInMemoryKeyHistoryStore() };
  const auditRetention = createInMemoryAuditRetentionStore();
  const providerSwitch = (() => { const inner = memSecrets(); const st = { lost: false }; const guard = () => { if (st.lost) throw new Error('KEYED_PROVIDER_LOST'); };
    return { st, port: { async get(k: string) { guard(); return inner.get(k); }, async createOnly(k: string, v: unknown) { guard(); return inner.createOnly(k, v as string); }, async delete(k: string) { guard(); return inner.delete(k); } } as SecretPort }; })();
  const evidenceRetention = createInMemoryEvidenceRetentionStore();
  const ports = {
    kvs: (rt.world.kvs as any).kvs, kvStore: rt.kv, governance: governance as any, roleStore: roles, ...(o.auditors ? { auditorStore: auditors } : {}), ...(o.auditRetention ? { auditRetention } : {}), ...(o.evidenceRetention ? { evidenceRetention } : {}), beginsWith: (p: string) => WhereConditions.beginsWith(p),
    requestMyPermissionsAsUser: () => transport.run(), random: counterRandom('acceptance'), clock: rt.ports.clock, ...((o as { licenceWiring?: object }).licenceWiring ?? {}),
    env: { ENTERPRISE_IDENTITY_PERSISTENCE: (o.identity ?? 'OFF') === 'ON' ? 'ON' : undefined, ENTERPRISE_AUDITOR_ACCESS: o.auditors === 'ON' ? 'ON' : undefined, ENTERPRISE_MIGRATION_READINESS: (o as { migration?: string }).migration === 'OFF' ? undefined : 'ON', ENTERPRISE_SIGNED_EXPORT: o.signedExport === 'ON' ? 'ON' : undefined, ENTERPRISE_SIGNING_ENVIRONMENT: o.signedExport === 'ON' ? (o.signingEnvironment === undefined ? 'staging' : o.signingEnvironment ?? undefined) : undefined, ...(o.extraEnv ?? {}) }, ...(o.signedExport ? { signingSecrets: signing.secrets, keyHistory: signing.keyHistory } : {}),
    alertSecrets: o.alerting?.secrets ?? ((): AlertSecretPort => { const m = new Map<string, string>(); return { async get(k) { return m.get(k); }, async set(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } }; })(), ...(o.alerting?.delivery ? { alertDelivery: o.alerting.delivery } : {}),
    ...(o.signedExport && o.chainSegment !== false ? { chainEntries: async () => { const out: any[] = []; let cursor: string | null = null; do { const p: any = await rt.kv.list('ft:chain:v2:e:', cursor, 50); for (const k of p.keys) out.push(await rt.kv.get(k)); cursor = p.nextCursor; } while (cursor); return out.sort((a, b) => a.chainIndex - b.chainIndex); } } : {}),
    ...(consentStore ? { identityConsent: consentStore } : {}),
    attributionSecrets: o.attributionSecrets === 'OFF' ? undefined : providerSwitch.port,   // R77 FPRINT: the keyed attribution provider; 'OFF' simulates its absence (person writes are then refused, never written unkeyed)
    installActorSecret: (o.identity ?? 'OFF') === 'ON' || consentStore ? (synSecret ?? syntheticInstallSecret)('synthetic-install-secret-acceptance') : undefined,
  };
  const deps: EnterpriseDeps = createForgeEnterpriseDeps(ports as never);
  // the storage handlers (run deletion, retention, publish status) are served by the rig too: the real module over the rig's store, the real chain adapter, and a lease double that always grants (the lease itself is proven elsewhere)
  const storageClock = { nowMs: () => rt.ports.clock.nowMs() };
  const storage = createStorageModule({ runtime: () => ({ kv: rt.kv as never, chain: createChainPort({ clock: storageClock }), clock: storageClock, entityListing: true, acquire: async () => ({ acquired: true as const, fence: { token: Math.max(1, Math.floor(storageClock.nowMs())), check: async () => true }, release: async () => true }) }) });
  const modules: EnterpriseResolverModule[] = [storage, createCollectionModule(() => rt.ports), createCampaignsModule({ identityPersistence: true }), decisionsModule, reportingModule, policyModule, policyUpgradeModule, createInventoryModule(() => ({ fields: (a, m) => rt.world.jira.asUser().requestJira(`/rest/api/3/field/search?startAt=${a}&maxResults=${m}&expand=lastUsed,screensCount,contextsCount`) as any, trashedFields: (a, m) => rt.world.jira.asUser().requestJira(`/rest/api/3/field/search/trashed?startAt=${a}&maxResults=${m}`) as any, groups: (a, m) => rt.world.jira.asUser().requestJira(`/rest/api/3/group/bulk?startAt=${a}&maxResults=${m}`) as any, issueTypes: () => rt.world.jira.asUser().requestJira('/rest/api/3/issuetype') as any, filters: (a, m) => rt.world.jira.asUser().requestJira(`/rest/api/3/filter/search?startAt=${a}&maxResults=${m}&expand=sharePermissions`) as any, dashboards: (a, m) => rt.world.jira.asUser().requestJira(`/rest/api/3/dashboard/search?startAt=${a}&maxResults=${m}`) as any }))].map(declareWiring);
  modules.push(declareWiring(changesSinceReviewModule));   // R77 CR-14/A9/A10 (stored-evidence reads and two governance writes)
  modules.push(declareWiring(attestationModule));   // R77 WS1 G11: attestation ledger (stored-evidence reads, two person-attributed governance writes, free-floor export)
  modules.push(createLicenceReviewModule());   // R77 FEAT-FIN licence review (stored-evidence reads)
  modules.push(createAccessIntelligenceModule());   // R77 access intelligence (stored-evidence reads)
  modules.push(declareWiring(createAccessDeepeningModule({ readPort: () => ({ get: (path: string) => rt.world.jira.asUser().requestJira(path) as any }) })));   // R77 EFFCOV-DEEPER (live reads of one person's groups and security levels)
  modules.push(declareWiring(createMigrationModule()));   // R77 migration readiness (document based; flag ON in acceptance unless migration: 'OFF')
  modules.push(declareWiring(createExtendedDatasetsModule({ readPort: () => ({ get: (path: string) => rt.world.jira.asUser().requestJira(path) as any }), env: () => process.env, grantedScopes: () => null })));   // R77: flag-gated, default OFF
  if (consentStore) modules.push(declareWiring(privacyModule));
  if (o.auditors) modules.push(declareWiring(createAuditorAccessModule()));
  if (o.auditRetention) modules.push(declareWiring(auditRetentionModule));
  if (o.evidenceRetention) modules.push(declareWiring(evidenceRetentionModule));
  modules.push(declareWiring(alertingModule));   // LMR-03
  modules.push(declareWiring(signingKeysModule));   // R76H: read-only signing key view
  modules.push(declareWiring(reportSettingsModule));   // R77 P08/P12 report options
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const errors: Array<{ key: string; stage: string; error: unknown }> = [];
  const keys = registerEnterpriseModules({ define: (k, f) => { defs[k] = f as never; } }, modules, deps, { onError: (key: string, stage: string, error: unknown) => { errors.push({ key, stage, error }); } } as never);
  /** One resolver invocation inside a virtual UI invocation (25 s limit). */
  const call = async (key: string, payload: Record<string, unknown> = {}, who: { accountId?: string | null; license?: unknown; cloudId?: string | null } = {}): Promise<any> => {
    const req = request({ payload, accountId: who.accountId === undefined ? 'SYN_admin_0001' : who.accountId, license: 'license' in who ? who.license : LICENSE.active, ...(who.cloudId !== undefined ? { cloudId: who.cloudId } : {}) });
    const r = await rt.world.runUi(() => defs[key](req), { limitMs: 25_000 });
    if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`);
    return r.value;
  };
  return { rt, deps, ports, defs, keys, call, /** simulates the keyed provider becoming unavailable (legacy-store scenarios) */ loseKeyedProvider: () => { providerSwitch.st.lost = true; }, transport, governance, roles, auditors, signing, modules, errors, consentStore, auditRetention, evidenceRetention };
}
export type Acceptance = ReturnType<typeof makeAcceptance>;
