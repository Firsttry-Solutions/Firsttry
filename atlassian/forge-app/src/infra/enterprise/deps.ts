/**
 * Forge adapters for the enterprise ports (R66 runtime builder F: completes the integration owner's shells). `createForgeEnterpriseDeps` assembles
 * `EnterpriseDeps` from injected Forge objects (this file imports nothing from Forge, so the same code runs against the scale-harness doubles).
 *
 *   kv           REAL   forgeKvsAdapter over the injected `kvs`.
 *   clock        REAL   injected clock, default wall clock.
 *   license      REAL   `request.context.license` only (requestContextLicenseSource); classified later by the shared entitlement mapper.
 *   permissions  REAL   tri-state probe over the injected as-user transport, request-scoped (no call without an invoking user), optional injected timeout.
 *   sealer       REAL   per-invocation ephemeral key via the injected RandomPort (sealer.ts). The Forge-secret provider is wired ONLY when identity persistence is
 *                       enabled by the flag AND a secret source is supplied (default: not).
 *   actors       REAL   actors.ts: flag ENTERPRISE_IDENTITY_PERSISTENCE (default OFF); the per-install HMAC provider is NOT built (BLOCKED(identity approval)).
 *   authorize    REAL   authContext.ts (central decision + sealed request-scoped context).
 * Still NOT provided here: the Custom Entity / governance storage adapters (other builders) and the real per-install actor secret.
 */
import { errorFields } from '../../shared/safeLog';
import { identityErasureExtras } from './identityWiring';
import { createAttributionWriter, createBindingKeyStore, createSlotLinkStore } from './attributionStore';
import { installationScopeDigest } from '../../domain/enterprise/attributionBinding';
import type { SecretPort } from './installSecret';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { forgeKvsAdapter } from './forgeKvs';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import { createCampaignKv } from './campaignKv';
import { FEATURE_POLICY } from '../../domain/enterprise/capabilityTiers';
import { FEATURE_LAPSE_CLASS } from '../../domain/enterprise/licenceLapsePolicy';
import { createRequestScopedProbe, type TimeoutPort } from './permissionProbe';
import { createEphemeralSealingKeyProvider, createForgeSecretSealingKeyProvider, createInvocationSealer, selectSealingKeyProvider, type ForgeSecretSource, type RandomPort } from './sealer';
import { createActorService, identityFlagsFromEnv, type InstallActorSecretProvider } from './actors';
import { createLicenceEvidenceSource } from './licenceEvidence';
import { LICENCE_FALLBACK_BUILD } from './licenceBuildConfig';
import type { RefreshCoordinator, RequestAtlassianFn } from './licenseApiAdapter';
import { createRoleSlotsProvider } from './roleAssignmentStore';
import type { AuditorGrantStore } from '../../domain/enterprise/auditorGrants';
import type { RoleAssignmentStore } from '../../domain/enterprise/roleAssignments';
import { createAuditStore } from './auditStore';
import { createPackCoverageDeps, createSigningKeyView, createSigningKeyAdmin, signedExportEnabled, type PackCoverageWiring } from './packCoverageWiring';
import { withProvisionedSigningSeed, provisionedSeedPresent, provisionedFingerprint } from './provisionedSigningSeed';
import { resolveSigningEnvironment } from '../../domain/enterprise/signingEnvironment';
import type { KeyHistoryStore } from './keyHistoryStore';
import type { IdentityConsentStore } from './identityConsentStore';
import { runtimeAuthorize } from './authContext';
import type { MyPermissionsResponseLike } from '../../domain/enterprise/assurance/authorize';
import type { LicensingConfig } from '../../domain/enterprise/assurance/licensing';
import type { Clock } from '../../domain/enterprise/sharedContracts';

/** A value built on first use: deps are assembled at module load, but Forge-bound stores must not be constructed until a request needs them (and never in tests that import the resolver file). */
export function lazy<T extends object>(build: () => T): T {
  let inst: T | null = null; const get = (): T => (inst ??= build());
  return new Proxy({} as T, { get: (_t, prop) => { const v = (get() as any)[prop]; return typeof v === 'function' ? v.bind(get()) : v; }, has: (_t, prop) => prop in get() });
}

export class EnterpriseAdapterNotWiredError extends Error {
  readonly code = 'ENTERPRISE_ADAPTER_NOT_WIRED';
  constructor(readonly port: string) { super(`ENTERPRISE_ADAPTER_NOT_WIRED:${port}`); this.name = 'EnterpriseAdapterNotWiredError'; }
}

export interface ForgePorts {
  readonly kvs: unknown;
  /** `WhereConditions.beginsWith` from @forge/kvs. */
  readonly beginsWith: (prefix: string) => unknown;
  /** `api.asUser().requestJira(route\`/rest/api/3/mypermissions?permissions=ADMINISTER\`)`; injected so no Forge import is needed here. */
  readonly requestMyPermissionsAsUser: () => Promise<MyPermissionsResponseLike>;
  /** Source of random bytes (`crypto.randomBytes` in the Forge shell). Required: the per-invocation seal key comes from it. */
  readonly random: RandomPort;
  /** R67: the COMPLETE KvStore (A's createForgeKvStore: entity routing for job/control families, 429 normalisation, TTL and size policy). When absent the thin adapter over `kvs` is used (tests of the shells only). */
  readonly kvStore?: KvStore;
  /** R67: the decision governance store (D's createForgeGovernanceStore over the entity transactions). Absent: handlers needing it fail closed with ENTERPRISE_ADAPTER_NOT_WIRED:governance. */
  readonly governance?: GovernanceStore;
  readonly clock?: Clock;
  readonly timers?: TimeoutPort;
  readonly probeTimeoutMs?: number;
  /** Environment values (the flag ENTERPRISE_IDENTITY_PERSISTENCE; anything but the exact value ON is OFF). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Per-install actor HMAC provider: NOT built (BLOCKED(identity approval)); tests inject a synthetic one. */
  readonly installActorSecret?: InstallActorSecretProvider | null;
  /** R76F IDENT2: secret storage for the attribution binding keys (the same SecretPort pattern as the actor secret). Absent: v1 writes. */
  readonly attributionSecrets?: SecretPort;
  /** LMR-03: secret storage of the alert destination URL, and the OPTIONAL egress adapter (wired only by the separate manifest variant; absent in the shipped build). */
  readonly alertSecrets?: import('../../domain/enterprise/alerting/engine').AlertSecretPort;
  readonly alertDelivery?: import('../../domain/enterprise/alerting/engine').DeliveryPort;
  /** Forge-secret sealing source: used only when the identity flag is ON. */
  readonly sealingSecret?: ForgeSecretSource | null;
  readonly licensing?: LicensingConfig;
  /** R76f: the License API request port (forgeRequestAtlassian in the Forge shell) and the optional refresh coordinator. Used ONLY when the manifest-generated build switch is on and the context carries no licence. */
  readonly licenceRequest?: RequestAtlassianFn;
  readonly licenceCoordinator?: RefreshCoordinator;
  /** R77: the getAppContext() licence binding (production: licenceAppContext.ts). */
  readonly licenceAppContext?: () => import('./licenceEvidence').AppContextLicenceView;
  /** R77 TESTS ONLY: injected licence value, honoured only when environmentType is DEVELOPMENT/STAGING (licenceEvidence.ts). Production wiring (forgeRuntime.ts) never sets it. */
  readonly licenceTestSource?: () => unknown;
  /** Defaults to the manifest-generated LICENCE_FALLBACK_BUILD (tests inject the two candidate configurations). */
  readonly licenceBuild?: { readonly enabled: boolean };
  readonly loadLicenseObservation?: () => Promise<unknown> | unknown;
  readonly roleSlots?: EnterpriseDeps['roleSlots'];
  /** R67: the role-assignment ledger store (lazy in production); `roleSlots` defaults to the provider over it. */
  readonly roleStore?: RoleAssignmentStore;
  /** R76 IDENT: the identity-persistence consent store (lazy in production). Absent: persistence can only be enabled by the deployment pilot flag. */
  readonly identityConsent?: IdentityConsentStore;
  readonly auditRetention?: import('./auditRetentionStore').AuditRetentionConfigStore;
  readonly evidenceRetention?: import('./evidenceRetentionStore').EvidenceRetentionConfigStore;
  readonly aroundInvocation?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** G20: the delegated-auditor grant ledger (lazy in production). The feature switch is the env value ENTERPRISE_AUDITOR_ACCESS exactly 'ON' (default OFF). */
  readonly auditorStore?: AuditorGrantStore;
  /** R76G: the signing-key history record (lazy in production). Optional: absent, a signing key is used but its history is not recorded. */
  readonly keyHistory?: KeyHistoryStore;
  /** R76G: secret storage for the receipt / pack signing key generations. Defaults to attributionSecrets (the same Forge secret storage in production). */
  readonly signingSecrets?: SecretPort;
  /** R76H: live chain entries (hashChain listLiveChainEntries) for the chain segment of the owner pack; absent: the segment is declared ABSENT. */
  readonly chainEntries?: (nowMs: number) => Promise<ReadonlyArray<{ chainIndex: number; previousHash: string; snapshotHash: string; chainHash: string }>>;
  readonly platformInvocationId?: (request: unknown) => string | null;
}

export const MIGRATION_READINESS_FLAG_NAME = 'ENTERPRISE_MIGRATION_READINESS';
export const MIGRATION_READINESS_ENABLED = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[MIGRATION_READINESS_FLAG_NAME] === 'ON';
export const CONFIG_COMPARISON_FLAG_NAME = 'ENTERPRISE_CONFIG_COMPARISON';
export const CONFIG_COMPARISON_ENABLED = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[CONFIG_COMPARISON_FLAG_NAME] === 'ON';
export const AUDITOR_ACCESS_FLAG_NAME = 'ENTERPRISE_AUDITOR_ACCESS';
/** Default OFF: anything but the exact value ON is OFF. */
export const AUDITOR_ACCESS_ENABLED = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[AUDITOR_ACCESS_FLAG_NAME] === 'ON';

export type AttributionWriterOutcome = { status: 'READY'; writer: ReturnType<typeof createAttributionWriter> } | { status: 'FAILED'; code: string };
/** Structured form of the attribution writer wiring: a store or digest failure is FAILED with a code (the dependency then reads as absent, so attributed writes fail closed). */
export function attributionWriterOutcome(forge: ForgePorts, installationId: string): AttributionWriterOutcome {
  try { const kv = forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith); return { status: 'READY', writer: createAttributionWriter(installationScopeDigest(installationId), createSlotLinkStore(kv), createBindingKeyStore(forge.attributionSecrets as SecretPort, forge.random)) }; } catch (wiringError) { return { status: 'FAILED', code: errorFields(wiringError).errorCode || 'ATTRIBUTION_WIRING_FAILED' }; }
}
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  if (!forge || typeof forge.beginsWith !== 'function' || typeof forge.requestMyPermissionsAsUser !== 'function' || !forge.random || typeof forge.random.bytes !== 'function') throw new Error('FORGE_PORTS_INVALID');
  const flags = identityFlagsFromEnv(forge.env ?? {});
  const ephemeral = createEphemeralSealingKeyProvider(forge.random);
  const secret = forge.sealingSecret ? createForgeSecretSealingKeyProvider(forge.sealingSecret) : null;
  const provider = selectSealingKeyProvider({ identityPersistenceApproved: flags.identityPersistenceEnabled(), ephemeral, secret });
  const actors = createActorService({ flags, installSecret: forge.installActorSecret ?? null });
  const transport = forge.requestMyPermissionsAsUser;
  const probeOpts = { timeoutMs: forge.probeTimeoutMs, timers: forge.timers };
  const auditStore = forge.governance ? createAuditStore({ store: forge.governance, kv: (typeof (forge.governance as { list?: unknown }).list === 'function' && typeof (forge.governance as { delete?: unknown }).delete === 'function' ? forge.governance : (forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith))) as never, nowMs: () => (forge.clock ?? { nowMs: () => Date.now() }).nowMs(),
      binder: forge.installActorSecret ? { mac: (m: string) => (forge.installActorSecret as NonNullable<typeof forge.installActorSecret>).actorHmac().hmacSha256Hex(`ft-audbind:v1:${m}`) } : null,
      ...(forge.auditRetention ? { retention: async () => { const r = await (forge.auditRetention as NonNullable<typeof forge.auditRetention>).read(); return { ttlDays: r.ttlDays, cap: r.cap }; } } : {}),
      random: (n: number) => forge.random.bytes(n) }) : undefined;
  const signingWiring: PackCoverageWiring = { enabled: () => signedExportEnabled(forge.env), secrets: forge.signingSecrets ?? forge.attributionSecrets ? withProvisionedSigningSeed((forge.signingSecrets ?? forge.attributionSecrets) as SecretPort, forge.env) : undefined, random: forge.random, kv: forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith), ...(auditStore ? { audit: auditStore } : {}), ...(forge.keyHistory ? { keyHistory: forge.keyHistory } : {}), nowMs: () => (forge.clock ?? { nowMs: () => Date.now() }).nowMs(), provisioned: () => provisionedSeedPresent(forge.env), signingEnvironment: () => resolveSigningEnvironment(forge.env, provisionedFingerprint(forge.env)).environment, environmentRefusal: () => resolveSigningEnvironment(forge.env, provisionedFingerprint(forge.env)).refusal, ...(forge.chainEntries ? { chainEntries: forge.chainEntries } : {}) };
  const deps: EnterpriseDeps = {
    kv: forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith),   // forgeRuntime passes a lazy store
    ...(forge.attributionSecrets ? { identityExtras: (installationId: string | null) => identityErasureExtras({ secrets: forge.attributionSecrets, random: forge.random, kv: forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith), installationId, nowMs: () => (forge.clock ?? { nowMs: () => Date.now() }).nowMs() }) } : {}),
    ...(forge.attributionSecrets ? { attribution: (installationId: string) => { const o = attributionWriterOutcome(forge, installationId); return o.status === 'READY' ? o.writer : null; } } : {}),
    clock: forge.clock ?? { nowMs: () => Date.now() },
    sealer: () => createInvocationSealer(provider),
    licensingEnabled: (forge.licenceBuild ?? LICENCE_FALLBACK_BUILD).enabled === true,
    license: createLicenceEvidenceSource({ build: forge.licenceBuild ?? LICENCE_FALLBACK_BUILD, clock: forge.clock ?? { nowMs: () => Date.now() }, kv: () => forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith), ...(forge.licenceRequest ? { requestAtlassian: forge.licenceRequest } : {}), ...(forge.licenceCoordinator ? { coordinator: forge.licenceCoordinator } : {}), ...(forge.licenceAppContext ? { appContext: forge.licenceAppContext } : {}), ...(forge.licenceTestSource ? { testSource: forge.licenceTestSource } : {}) }),
    permissions: {
      administrator: () => createRequestScopedProbe({ context: {} }, transport, probeOpts).administrator(),   // no request: no verified user, never calls the transport
      forRequest: (request) => createRequestScopedProbe(request, transport, probeOpts),
    },
    actors,
    authorize: (capability, request, requirement) => runtimeAuthorize(deps)(capability, request, requirement),
    authorizeFeature: (feature, request, requirement) => runtimeAuthorize(deps)(FEATURE_POLICY[feature].capability, request, { feature, attribution: 'NONE', separation: null, workClass: FEATURE_LAPSE_CLASS[feature] ?? 'NEW_PAID_WORK', ...requirement }),
    ...(forge.governance ? { governance: forge.governance } : {}),
    campaigns: createCampaignKv(forge.kvStore ?? forgeKvsAdapter(forge.kvs, forge.beginsWith)),
    signingKeyAdmin: createSigningKeyAdmin(signingWiring),   // R77 B17: staging-only revoke / rotate (administrator, typed confirmation, mandatory audit)
    signingKeys: createSigningKeyView(signingWiring),   // R76H: public key id, fingerprint and key history for an administrator (read only)
    ...(auditStore ? { audit: auditStore } : {}),   // R76 AUDITLOG: persisted audit trail; attribution is bound with the per-install secret only when persistence is on
    packCoverage: (installationId, scope) => createPackCoverageDeps(signingWiring, installationId, scope),   // R76G: default OFF (ENTERPRISE_SIGNED_EXPORT)
    ...(forge.roleStore ? { roles: forge.roleStore } : {}),
    ...(forge.identityConsent ? { identityConsent: forge.identityConsent } : {}),
    ...(forge.auditRetention ? { auditRetention: forge.auditRetention } : {}),
    ...(forge.evidenceRetention ? { evidenceRetention: forge.evidenceRetention } : {}),
    ...(forge.aroundInvocation ? { aroundInvocation: forge.aroundInvocation } : {}),
    ...(forge.auditorStore ? { auditors: forge.auditorStore } : {}),
    auditorAccessEnabled: () => AUDITOR_ACCESS_ENABLED(forge.env),
    migrationReadinessEnabled: () => MIGRATION_READINESS_ENABLED(forge.env),
    configComparisonEnabled: () => CONFIG_COMPARISON_ENABLED(forge.env),
    flagEnv: () => forge.env ?? {},
    ...(forge.alertSecrets ? { alerting: { secrets: forge.alertSecrets, env: () => forge.env ?? {}, ...(forge.alertDelivery ? { delivery: forge.alertDelivery } : {}) } } : {}),   // LMR-03
    ...(forge.roleSlots ? { roleSlots: forge.roleSlots } : forge.roleStore ? { roleSlots: createRoleSlotsProvider(forge.roleStore, forge.clock ?? { nowMs: () => Date.now() }) } : {}),
    ...(forge.licensing ? { licensing: { config: forge.licensing, ...(forge.loadLicenseObservation ? { loadObservation: forge.loadLicenseObservation } : {}) } } : {}),
    ...(forge.platformInvocationId ? { platformInvocationId: forge.platformInvocationId } : {}),
  };
  return deps;
}
