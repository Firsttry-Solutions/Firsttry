/**
 * Enterprise resolver registration pattern (R66 integration owner). The six integration builders each add ONE module file and ONE line in `modules.ts`; nobody
 * edits `src/gadget-resolver.ts` or this registry concurrently, and nothing can be registered without a classification.
 *
 *   EnterpriseResolverModule { name, resolvers: Record<key, handler>, classification: Record<key, { class, capability }> }
 *   registerEnterpriseModules(resolver, modules, deps)   validates ALL modules first (nothing is defined if any module is invalid), then defines every key.
 *
 * Rules enforced at registration (a violation throws `EnterpriseRegistrationError` before the first `resolver.define`):
 *  - every handler key has exactly one classification and every classification names a handler (no unclassified key, no orphan row);
 *  - keys match `ft_<name>_v<N>`, are unique across modules and never collide with a shipped key (Lane 5 RESOLVER_CLASSIFICATION) or a reserved key;
 *  - class is ADMIN (free-floor capability, administrator only) or ADMIN_LICENSED (PAID capability, administrator then licence). PUBLIC_NON_SENSITIVE is refused for
 *    enterprise modules: they carry evidence-derived data (r63 5.1);
 *  - the capability's base tier (capabilityTiers.CAPABILITY_TIER) must agree with the class, so a paid capability can never be registered without the licence gate.
 * The wrapper around every handler is the shared guard (licensedAdminOnly.ts): the central decision runs on every call, the handler only after an ALLOW.
 *
 * Dependencies are PORTS injected by the caller (an object, or a provider function evaluated only when a module exists, so an empty list never constructs an adapter) (gadget-resolver.ts builds them with the Forge adapters in src/infra/enterprise): kv, clock, sealer provider,
 * licence reader, permission probe, actor deriver. A handler receives them as `call.deps`; none is imported from Forge here.
 */
import { createHash } from 'node:crypto';
import { AUDIT_ONLY_WHEN, BEST_EFFORT_AUDIT_KEYS, HOURLY_BUCKET_AUDIT_KEYS, MANDATORY_AUDIT_KEYS, UNATTRIBUTED_AUDIT_KEYS } from '../../domain/enterprise/auditedKeys';
import { bestEffortAudit, withMandatoryAudit } from '../../infra/enterprise/auditCallSite';
import type { RoleAssignmentStore } from '../../domain/enterprise/roleAssignments';
import type { IdentityConsentStore } from '../../infra/enterprise/identityConsentStore';
import type { AuditorDecision, AuditorGrantEntry, AuditorGrantStore, AuditorNeed } from '../../domain/enterprise/auditorGrants';
import type { AuthContext, AuthRoleSlot, AuthSealer, AuthVerifier, Capability, Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { unitClaimingReads } from '../../infra/enterprise/readBudgetLedger';
import { newestRunFacts } from '../../infra/enterprise/reportingReaders';
import { withRunFacts } from '../../domain/enterprise/inventory/display';
import { COLLECTION_POLICY } from '../../domain/enterprise/collection/policy';
import type { PermissionProbe, SeparationOutcome } from '../../domain/enterprise/assurance/authorize';
import type { LicensingConfig } from '../../domain/enterprise/assurance/licensing';
import type { ActorRef } from '../../domain/enterprise/actorRef';
import { CAPABILITY_TIER, FEATURE_POLICY, FEATURE_IDS, type FeatureId } from '../../domain/enterprise/capabilityTiers';
import { CAPABILITIES } from '../../domain/enterprise/sharedContracts';
import { RESOLVER_CLASSIFICATION, type ResolverClass } from '../../domain/enterprise/assurance/resolverClassification';
import { AUDITOR_EVIDENCE_CLASSES } from '../../domain/enterprise/auditorGrants';
import { createAuditorGuard } from './auditorGuard';
import { createCapabilityGuard, createLicensedAdminOnly, effectiveTier, type GuardDeps, type ResolverHandler } from './licensedAdminOnly';
import type { ActorState, Attribution, AttributionClass, GuardedDecision } from './authority';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { CampaignRecordReader } from '../../infra/enterprise/decisionPorts';
import type { AdminCheck, EntitlementState } from '../../domain/enterprise/sharedContracts';
import { resolveLicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { classifyEntitlement, paidFeaturesAllowed, readLicenseSnapshot, type EntitlementAssessment } from '../../domain/enterprise/entitlement';
import { type LicenceEvidence, type LicenceWorkClass } from '../../domain/enterprise/licenceFreshness';
import { lapseClassOfKey, licenceDenialCode, type LicenceDenialCode } from '../../domain/enterprise/licenceLapsePolicy';
import type { AlertSecretPort } from '../../domain/enterprise/alerting/engine';
import type { DeliveryPort } from '../../domain/enterprise/alerting/engine';
import type { AttributionWriter } from '../../domain/enterprise/campaigns/attributionView';
import type { JourneyPort } from '../../domain/enterprise/opintel/journey';
import type { PresencePort } from '../../domain/enterprise/opintel/journeyItems';
import type { ScopeDeclaration } from '../../domain/enterprise/reporting/packCoverage';
import type { AccessRemovalWritePort } from '../../domain/enterprise/writes/accessRemoval';
import type { ConfigRestoreWritePort } from '../../domain/enterprise/writes/configRestore';
import type { TaskRecord } from '../../domain/enterprise/writes/createTask';
import type { TaskWritePort } from '../../domain/enterprise/writes/createTask';
import type { ChangeRecord as ChangeRecord_restoreField } from '../../domain/enterprise/writes/restoreField';
import type { ChangeRecord as ChangeRecord_trashField } from '../../domain/enterprise/writes/trashField';
import type { FieldRestoreWritePort } from '../../domain/enterprise/writes/writePort';
import type { WriteChangeStore } from '../../domain/enterprise/writes/writePort';
import type { AuditRetentionConfigStore } from '../../infra/enterprise/auditRetentionStore';
import type { AuditStore } from '../../infra/enterprise/auditStore';
import type { EvidenceRetentionConfigStore } from '../../infra/enterprise/evidenceRetentionStore';
import type { PackCoverageDeps } from '../../infra/enterprise/exportSource';
import type { IdentityExtras } from '../../infra/enterprise/identityWiring';
import type { SigningKeyAdmin } from '../../infra/enterprise/packCoverageWiring';
import type { SigningKeyView } from '../../infra/enterprise/packCoverageWiring';
import type { JourneyWiring } from './modules/journeyKit';
import type { OpsBackupWiring } from './modules/opsBackup';
import type { DeployImportWiring } from './modules/opsDeployImport';
import type { OpsLicenceWiring } from './modules/opsLicence';
import type { RecertWiring } from './modules/opsRecert';
/** R77-L3: the handler-visible entitlement: the state plus, when it is not entitled, the SAME bounded reason code the central refusal uses (never a raw licence field). */
const authzOf = (adminCheck: AdminCheck, a: EntitlementAssessment): { adminCheck: AdminCheck; entitlement: EntitlementState; licenceCode?: LicenceDenialCode } => ({ adminCheck, entitlement: a.state, ...(paidFeaturesAllowed(a) ? {} : { licenceCode: licenceDenialCode(a) }) });
export type { Authority, Attribution, AttributionClass, GuardedDecision } from './authority';

export type EnterpriseClass = Extract<ResolverClass, 'ADMIN' | 'ADMIN_LICENSED'>;
export interface EnterpriseKeyClassification {
  readonly class: EnterpriseClass;
  readonly capability: Capability;
  /** Optional named feature: it may only RAISE the tier of its capability (EXPORT_PACK_V5, COLLECT_SCHEDULED, COMPARISON_DRIFT, ...); its capability must equal `capability`. */
  readonly feature?: FeatureId;
  /** NONE: no actor is stored (reads, free-floor collection/export/deletion: these must never be blocked by identity gating). PERSON_ATTRIBUTED_WRITE: refused with IDENTITY_PERSISTENCE_NOT_APPROVED unless an actor may be persisted. UNDECLARED is treated as PERSON_ATTRIBUTED_WRITE (fail closed) and reported by `enterpriseGaps`. */
  readonly attribution?: AttributionClass;
  /**
   * G20: GRANTED_AUDITOR = the key is served to a non-administrator holding a LIVE, in-scope auditor grant (auditorAccess guard; the administrator path is NOT used, an administrator uses the administrator keys).
   * `auditorNeed` is the fixed server-side need of the key (evidence class, export): never taken from the request. The class/capability still declare the free-floor tier the data belongs to.
   */
  readonly audience?: 'GRANTED_AUDITOR';
  readonly auditorNeed?: Pick<AuditorNeed, 'evidenceClass' | 'export' | 'campaignDeferred'>;
}

/** Ports every enterprise handler may use. Implementations live in src/infra/enterprise (Forge) or tests (fakes). */
export interface RoleSlotInput { readonly tenantId: string; readonly actor: ActorRef; readonly request: unknown }
export interface EnterpriseDeps {
  readonly kv: KvStore;
  /** R77: the app's environment variables (feature flags), supplied only by the Forge shell (forgeRuntime.ts). Absent = every flag OFF. Runtime modules never read the process environment themselves. */
  /** R77 WRITE C2: the Jira write port and the change store of the restore-field capability. NEVER set by the Forge shell in this branch: absent = every write key answers ENTERPRISE_ADAPTER_NOT_WIRED. */
  readonly writeRestore?: { readonly store: WriteChangeStore<ChangeRecord_restoreField>; readonly port: () => FieldRestoreWritePort; readonly killSwitchAllows: () => Promise<boolean>; /** Installation kill switch write (default OFF per installation): returns the resulting state. */ readonly setSwitch: (enabled: boolean) => Promise<boolean>; /** The recorded proposer of a change (null when unknown): feeds the central separation-of-duties hook of the approve key. */ readonly proposerOf: (changeId: string) => Promise<ActorRef | null> };
  readonly flagEnv?: () => Readonly<Record<string, string | undefined>>;
  /** LMR-03: alert destination secret port, flag environment and the optional egress adapter (absent adapter = external delivery cannot run). Absent entirely: the alerting keys answer ALERTING_NOT_WIRED. */
  readonly alerting?: { readonly secrets: AlertSecretPort; readonly env: () => Readonly<Record<string, string | undefined>>; readonly delivery?: DeliveryPort };
  /** R77 WC-C1 create-task: the governed create-task workflow's change store, Jira port (variant adapter) and installation switch. NEVER set by the Forge shell: absent = every ft_writeCreateTask key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. */
  readonly writeCreateTask?: { readonly store: WriteChangeStore<TaskRecord>; readonly port: () => TaskWritePort; readonly killSwitchAllows: () => Promise<boolean>; readonly setSwitch: (enabled: boolean) => Promise<boolean>; readonly proposerOf: (changeId: string) => Promise<ActorRef | null> };
  /** R77 OPS-JOURNEY: the journey port (reads + the single field-trash write, from a NON-SHIPPED variant adapter) and the change store of the governed trash workflow. NEVER set by the Forge shell in this branch: absent = every ft_opsJourney key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. */
  readonly opsJourney?: { /** READ-ONLY, schema-bound reader of the restore workflow's records (compensation link); the clean-up store itself never accepts another schema. Absent = a compensating proposal is refused. */ readonly restoreRecords?: { get(scope: string, changeId: string): Promise<{ readonly record: ChangeRecord_restoreField; readonly version: number } | null> }; readonly store: WriteChangeStore<ChangeRecord_trashField>; readonly port: () => JourneyPort; readonly killSwitchAllows: () => Promise<boolean>; readonly setSwitch: (on: boolean) => Promise<boolean>; readonly proposerOf: (changeId: string) => Promise<ActorRef | null> };
  /** R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT journeys (ten keys each, over the C9 restore engine and the ACCESS_REMOVAL engine). NEVER set by the Forge shell in this branch: absent = every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. The recert member also carries the recertification data source (decision ledger events, presence observations). */
  readonly opsRestore?: JourneyWiring<ConfigRestoreWritePort>;
  readonly opsDeploy?: JourneyWiring<PresencePort>;
  /** R77 OPS-DEPLOY snapshot IMPORT (three keys): the imported-source store and the owner's source tenant and trust policy (default-deny when absent). NEVER set by the Forge shell in this branch. */
  readonly opsDeployImport?: DeployImportWiring;
  readonly opsAccess?: JourneyWiring<AccessRemovalWritePort>;
  readonly opsRecert?: RecertWiring;
  readonly opsBackup?: OpsBackupWiring;
  readonly opsLicence?: OpsLicenceWiring;
  /** R76F IDENT2: builds the attribution writer for one installation scope (secret storage + the ACTOR_LINK family). Absent: campaign writes naming a person are refused (ATTRIBUTION_STORE_UNAVAILABLE); legacy v1 is never written (R77). */
  /** R76F IDENT2: transformation + binding-key ports for the identity erasure of ONE installation (absent: hashed v1 references are reported INCOMPLETE). */
  readonly identityExtras?: (installationId: string | null) => IdentityExtras;
  readonly attribution?: (installationId: string) => AttributionWriter | null;
  /** R76G: composition of the format 6 coverage deps (installation digest, scope, signing key, pinned heads) of ONE installation. Absent or returning undefined: the export stays the disclosed format 5 (the ENTERPRISE_SIGNED_EXPORT flag is OFF by default). */
  readonly packCoverage?: (installationId: string | null, scope: ScopeDeclaration) => PackCoverageDeps | undefined;
  /** R76H: public signing-key view for an administrator (key id, fingerprint, environment, public key history); creates nothing, returns no secret. */
  readonly signingKeys?: () => Promise<SigningKeyView>;
  /** R77 B17: staging-only key lifecycle (revoke a recorded key, rotate an app-generated key); no secret is returned. Absent: the key is not manageable in this deployment. */
  readonly signingKeyAdmin?: SigningKeyAdmin;
  readonly clock: Clock;
  /** Provides the keyed-hash sealer for AuthContext sealing; called ONCE per invocation (a fresh per-invocation key); the secret stays behind this provider. */
  readonly sealer: () => AuthSealer;
  /** Reads the raw `context.license` value of the server-side request (the entitlement mapper classifies it; this port never decides). */
  readonly license: {
    read(request: unknown): unknown;
    /** R76f REQUIRED: the licence evidence of this invocation (value + freshness FRESH/STALE/MISSING/UNAVAILABLE + provenance). There is no default: an absent port, a throw or a malformed answer is UNAVAILABLE (premium refused). Server-side only; a client value is never consulted. */
    evidence(request: unknown): Promise<LicenceEvidence> | LicenceEvidence;
  };
  /** Asks Jira whether the INVOKING user holds ADMINISTER (api.asUser); tri-state, a failure is not a denial. `forRequest` returns a probe bound to one request (refuses without an invoking user). */
  readonly permissions: PermissionProbe & { forRequest?(request: unknown): PermissionProbe };
  /** Derives the opaque ActorRef from the server-side accountId (installation secret behind it). `resolve` adds the identity state and the ephemeral authorisation actor. */
  readonly actors: { derive(accountId: string, consented?: boolean): ActorRef; /** R76 IDENT: deployment-level pilot flag only (customer consent is separate). */ legacyEnabled?(): boolean; /** R76 privacy: the stored pseudonym for ERASURE, independent of the identity flag (existing secret only). */ deriveForErasure?(accountId: unknown): Promise<{ status: 'OK'; actor: ActorRef } | { status: 'NO_SECRET' | 'UNAVAILABLE' | 'INVALID_ACCOUNT' }>; prepare?(consented?: boolean): Promise<unknown>; resolve?(accountId: unknown, ephemeral: { hmacSha256Hex(message: string): string }, consented?: boolean): { readonly state: ActorState; readonly authActor: ActorRef; readonly storedActor: ActorRef; readonly persistable: boolean } };
  /** The central decision (Lane 5 `authorize` bound to inputs built from the request). The third argument carries the per-key requirement. */
  readonly authorize: (capability: Capability, request: unknown, requirement?: AuthRequirement) => Promise<GuardedDecision>;
  /** R67: the authorisation of a NAMED feature (format 5 export, scheduled collection, drift): the same central decision with the feature's capability and tier. */
  readonly authorizeFeature?: (feature: FeatureId, request: unknown, requirement?: Partial<AuthRequirement>) => Promise<GuardedDecision>;
  /** R67: decision governance store (conditional entity transactions) and the campaign record reader (campaign and item heads/records); handlers of the decisions and reporting modules read them from here. */
  readonly governance?: GovernanceStore;
  readonly campaigns?: CampaignRecordReader;
  /** DELEGATED authority: the role slots the actor holds RIGHT NOW by stored, administrator-granted assignments (read fresh at issue time, NEVER from the payload). Called only for a persistable actor. */
  readonly roleSlots?: (input: RoleSlotInput) => Promise<readonly AuthRoleSlot[]> | readonly AuthRoleSlot[];
  /** R67: the role-assignment ledger store (grant, revoke); `roleSlots` is derived from the same store in production (createRoleSlotsProvider). */
  readonly roles?: RoleAssignmentStore;
  /** R76 IDENT: the customer's identity-persistence consent record (control record `identity`, compare-and-set). Absent = consent can never be given (persistence stays OFF unless the pilot flag is set). */
  readonly identityConsent?: IdentityConsentStore;
  /** R76 AUDIT3: the stored audit-trail retention settings (absent: the defaults are enforced and the setting cannot be changed). */
  /** R77: wraps one whole enterprise handler invocation in the raw-evidence retention scope of THIS invocation (domain/evidenceTtl). Must never throw because of the setting. */
  readonly aroundInvocation?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** R77: the raw-evidence retention setting store (absent: the default 90 is enforced and the setting cannot be changed). */
  readonly evidenceRetention?: EvidenceRetentionConfigStore;
  readonly auditRetention?: AuditRetentionConfigStore;
  /** R76 AUDITLOG: the persisted audit trail. Present: every key of MANDATORY_AUDIT_KEYS runs under the intent-first audit helper (fail closed before the mutation; COMPLETED_AUDIT_PENDING is never success). Absent: no persisted audit (doubles). */
  readonly audit?: AuditStore;
  /** G20: the delegated-auditor grant ledger store (fresh read per call) and the feature switch (default OFF: ENTERPRISE_AUDITOR_ACCESS exactly 'ON'). Absent store or switch = every auditor key refuses. */
  readonly auditors?: AuditorGrantStore;
  readonly auditorAccessEnabled?: () => boolean;
  /** R77 B12/B13/B16: the migration-readiness switch (default OFF: ENTERPRISE_MIGRATION_READINESS exactly 'ON'). Absent = every migration key answers DISABLED. */
  readonly migrationReadinessEnabled?: () => boolean;
  /** R77 CFG-CMP: the configuration-comparison switch (default OFF: ENTERPRISE_CONFIG_COMPARISON exactly 'ON'). Absent = ft_compareExtendedDatasets_v1 answers DISABLED and no previous capture is kept. */
  readonly configComparisonEnabled?: () => boolean;
  /** R77-L5: whether THIS BUILD has licensing enabled (the manifest-derived build switch, injected by deps.ts, the reviewed resolver-deps consumer of the switch; never a request value). Absent = FREE build. */
  readonly licensingEnabled?: boolean;
  /** Licensing configuration (grace, transition) and the remembered lapse observation loader (read lazily, only for paid capabilities after an administrator is verified). */
  readonly licensing?: { readonly config: LicensingConfig; readonly loadObservation?: () => Promise<unknown> | unknown };
  /** Platform invocation id when the platform exposes one (UNVERIFIED); otherwise the authoriser derives a per-invocation id from the invocation sealer. */
  readonly platformInvocationId?: (request: unknown) => string | null;
}
export type SeparationHook = (input: { readonly request: unknown; readonly actor: ActorRef; readonly deps: EnterpriseDeps }) => Promise<SeparationOutcome> | SeparationOutcome;
export interface AuthRequirement { readonly feature?: FeatureId; /** R76d: what this operation is for the licence lapse policy (licenceLapsePolicy.ts); absent = NEW_PAID_WORK. */ readonly workClass?: LicenceWorkClass; readonly attribution: AttributionClass; readonly separation: ((actor: ActorRef) => Promise<SeparationOutcome> | SeparationOutcome) | null }
export interface EnterpriseCall {
  readonly deps: EnterpriseDeps; readonly key: string; readonly capability: Capability;
  /** Sealed request-scoped context after an ALLOW (null only with doubles that return no authority). Never persist it. */
  readonly auth: AuthContext | null; readonly verifier: AuthVerifier | null; readonly attribution: Attribution | null;
  /** R67: what the central guard ALREADY established for this call (administrator verified by the single probe, entitlement classified from the server-side licence): handlers must not probe again. */
  readonly authz?: { readonly adminCheck: AdminCheck; readonly entitlement: EntitlementState; /** R77-L3: the bounded reason of a non-entitled assessment (same mapping as the central refusal); set only when the state is not entitled. */ readonly licenceCode?: LicenceDenialCode };
  /** G20: set ONLY by the auditor guard after a live, in-scope grant was re-read for THIS call. Never persisted. */
  readonly auditor?: { readonly grant: AuditorGrantEntry; readonly tenantId: string; readonly actorRef: ActorRef; /** Fresh re-read and re-decision for a narrower need (e.g. the campaign of the request). */ readonly recheck: (need: AuditorNeed) => Promise<AuditorDecision> };
}
export type EnterpriseHandler = (request: unknown, call: EnterpriseCall) => Promise<unknown>;

export interface EnterpriseResolverModule {
  readonly name: string;
  readonly resolvers: Readonly<Record<string, EnterpriseHandler>>;
  readonly classification: Readonly<Record<string, EnterpriseKeyClassification>>;
  /** Separation-of-duties hook per key (compares the acting pseudonym with the originator of the subject). Runs LAST in the central decision. */
  readonly separation?: Readonly<Record<string, SeparationHook>>;
}
export interface ResolverLike { define(key: string, handler: (request: any) => Promise<any>): unknown }

export class EnterpriseRegistrationError extends Error {
  constructor(readonly code: string, readonly details: readonly string[]) { super(`${code}: ${details.join('; ')}`); this.name = 'EnterpriseRegistrationError'; }
}

const KEY_RE = /^ft_[A-Za-z0-9]{2,48}_v[0-9]{1,2}$/;
const MODULE_NAME_RE = /^[a-z][a-z0-9-]{1,40}$/;
const SHIPPED_KEYS: ReadonlySet<string> = new Set(RESOLVER_CLASSIFICATION.map((r) => r.key));

/** Pure validation of a module list. Returns the problems (empty = valid). */
export function validateEnterpriseModules(modules: readonly EnterpriseResolverModule[], reservedKeys: ReadonlySet<string> = SHIPPED_KEYS): string[] {
  const problems: string[] = [];
  if (!Array.isArray(modules)) return ['MODULES_NOT_AN_ARRAY'];
  const seenKeys = new Map<string, string>(); const seenNames = new Set<string>();
  for (const m of modules) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !MODULE_NAME_RE.test(m.name)) { problems.push('MODULE_NAME_INVALID'); continue; }
    if (seenNames.has(m.name)) problems.push(`MODULE_DUPLICATE:${m.name}`);
    seenNames.add(m.name);
    if (!m.resolvers || typeof m.resolvers !== 'object' || !m.classification || typeof m.classification !== 'object') { problems.push(`MODULE_SHAPE_INVALID:${m.name}`); continue; }
    const handlerKeys = Object.keys(m.resolvers); const classKeys = Object.keys(m.classification);
    for (const k of handlerKeys) {
      if (!KEY_RE.test(k)) problems.push(`KEY_INVALID:${m.name}:${k}`);
      if (typeof m.resolvers[k] !== 'function') problems.push(`HANDLER_NOT_A_FUNCTION:${m.name}:${k}`);
      if (reservedKeys.has(k)) problems.push(`KEY_RESERVED:${m.name}:${k}`);
      const other = seenKeys.get(k);
      if (other !== undefined) problems.push(`KEY_DUPLICATE:${k}:${other}:${m.name}`); else seenKeys.set(k, m.name);
      const c = m.classification[k];
      if (!c) { problems.push(`KEY_UNCLASSIFIED:${m.name}:${k}`); continue; }
      if (c.class !== 'ADMIN' && c.class !== 'ADMIN_LICENSED') { problems.push(`CLASS_NOT_ALLOWED:${m.name}:${k}:${String((c as { class?: unknown }).class)}`); continue; }
      if (!(CAPABILITIES as readonly string[]).includes(c.capability)) { problems.push(`CAPABILITY_UNKNOWN:${m.name}:${k}`); continue; }
      if (c.capability === 'VIEW_PUBLIC_STATUS') { problems.push(`CAPABILITY_PUBLIC_NOT_ALLOWED:${m.name}:${k}`); continue; }
      if (c.attribution !== undefined && c.attribution !== 'NONE' && c.attribution !== 'PERSON_ATTRIBUTED_WRITE') problems.push(`ATTRIBUTION_INVALID:${m.name}:${k}`);
      if (c.feature !== undefined && (!(FEATURE_IDS as readonly string[]).includes(c.feature) || FEATURE_POLICY[c.feature].capability !== c.capability)) { problems.push(`FEATURE_INVALID:${m.name}:${k}`); continue; }
      if (c.audience !== undefined && (c.audience !== 'GRANTED_AUDITOR' || c.class !== 'ADMIN' || c.feature !== undefined || !c.auditorNeed || !(c.auditorNeed.evidenceClass === 'ANY' || (AUDITOR_EVIDENCE_CLASSES as readonly string[]).includes(c.auditorNeed.evidenceClass)))) { problems.push(`AUDIENCE_INVALID:${m.name}:${k}`); continue; }
      if (c.audience === undefined && c.auditorNeed !== undefined) { problems.push(`AUDITOR_NEED_WITHOUT_AUDIENCE:${m.name}:${k}`); continue; }
      const tier = effectiveTier(c.capability, c.feature);
      if (c.class === 'ADMIN_LICENSED' && tier !== 'PAID') problems.push(`LICENSED_CLASS_ON_FREE_CAPABILITY:${m.name}:${k}`);
      if (c.class === 'ADMIN' && tier !== 'FREE') problems.push(`PAID_CAPABILITY_WITHOUT_LICENCE_GATE:${m.name}:${k}`);
    }
    for (const k of classKeys) if (!handlerKeys.includes(k)) problems.push(`CLASSIFICATION_WITHOUT_HANDLER:${m.name}:${k}`);
    if (m.separation !== undefined) for (const k of Object.keys(m.separation)) if (!handlerKeys.includes(k) || typeof m.separation[k] !== 'function') problems.push(`SEPARATION_HOOK_INVALID:${m.name}:${k}`);
  }
  return problems;
}

/**
 * SOFT findings that do not stop registration but must be closed before release (the CI fixture over all modules asserts none): a key without a declared
 * attribution class (treated as person-attributed, so it is refused while identity persistence is off), and a capability that needs separation of duties
 * (APPROVE) without a separation hook (the central decision then always refuses with SELF_APPROVAL_PROHIBITED: unreachable code).
 */
export function enterpriseGaps(modules: readonly EnterpriseResolverModule[]): string[] {
  const gaps: string[] = [];
  for (const m of modules) for (const k of Object.keys(m.resolvers).sort()) {
    const c = m.classification[k];
    if (!c) continue;
    if (c.attribution === undefined) gaps.push(`ATTRIBUTION_UNDECLARED:${m.name}:${k}`);
    if (c.capability === 'APPROVE' && !(m.separation && typeof m.separation[k] === 'function')) gaps.push(`SEPARATION_HOOK_MISSING:${m.name}:${k}`);
  }
  return gaps;
}

/** Rows for the Lane 5 resolver-classification gate, derived from the modules (so an enterprise key is covered automatically, never by a hand-edited row). */
export function enterpriseClassificationRows(modules: readonly EnterpriseResolverModule[]): Array<{ key: string; classification: EnterpriseClass; wrapper: 'adminOnly' | 'licensedAdminOnly'; capability: Capability; module: string }> {
  const rows: Array<{ key: string; classification: EnterpriseClass; wrapper: 'adminOnly' | 'licensedAdminOnly'; capability: Capability; module: string }> = [];
  for (const m of modules) for (const k of Object.keys(m.resolvers).sort()) {
    const c = m.classification[k];
    if (c) rows.push({ key: k, classification: c.class, wrapper: c.class === 'ADMIN_LICENSED' ? 'licensedAdminOnly' : 'adminOnly', capability: c.capability, module: m.name });
  }
  return rows;
}

/**
 * UI transport envelope. The gadget's invoke wrapper adds `ui_req_id` and `correlation_id` to EVERY payload (log correlation only; they carry no request content, no authority and no identity). Most enterprise
 * handlers read their payload STRICTLY (an unknown field is refused so that a smuggled `actor`, `roles` or `license` is never ignored), so without this step every strict key refuses every real gadget call.
 * The four envelope names are removed once, here, for every key, and ONLY when the value is a short string; anything else (another field, an envelope name carrying an object or a long string) reaches the
 * strict reader unchanged and is refused there. The stripped request is what the guard, the central authorisation and the handler all see.
 */
export const UI_ENVELOPE_FIELDS: readonly string[] = Object.freeze(['ui_req_id', 'correlation_id', 'uiReqId', 'correlationId']);
export function stripUiEnvelope<T>(request: T): T {
  const r = request as { payload?: unknown } | null | undefined;
  const p = r && typeof r === 'object' ? r.payload : undefined;
  if (!p || typeof p !== 'object' || Array.isArray(p) || ![Object.prototype, null].includes(Object.getPrototypeOf(p))) return request;
  const src = p as Record<string, unknown>;
  if (!UI_ENVELOPE_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(src, k) && typeof src[k] === 'string' && (src[k] as string).length <= 128)) return request;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) if (!(UI_ENVELOPE_FIELDS.includes(k) && typeof src[k] === 'string' && (src[k] as string).length <= 128)) out[k] = src[k];
  return { ...(r as object), payload: out } as T;
}

/** Validates every module, then defines every key through the shared guard. With an empty list it defines nothing and touches nothing (the shipped behaviour). */
/**
 * R76 AUDITLOG: the ONE persistence hook at the mutation points. `run` is the existing handler call; this wraps it for the MANDATORY keys only. operationId = the request's own idempotency key when it has one
 * (a replay maps to the same event), else the invocation id. The outcome is the handler's: ok -> ALLOWED, a refusal changed nothing (no event, intent cleared); a THROWING handler records FAILED (state unknown). A pending audit is returned as an explicit NON-success
 * envelope (COMPLETED_AUDIT_PENDING, completed: true) so the gadget cannot render it as plain success.
 */
/** The read screens whose subject is "the most recent usable committed collection" (answers built inside a hash-bound export disclose it in their own module). */
export const RUN_VIEW_KEYS: ReadonlySet<string> = new Set([
  'ft_getGovernanceDashboard_v1', 'ft_getFirstRunGuide_v1', 'ft_getFirstResultChecklist_v1', 'ft_getSupportDetails_v1', 'ft_getChangesSinceReview_v1', 'ft_getDriftMonitor_v1',
  'ft_getUtilisationReview_v1', 'ft_getLicenceReview_v1', 'ft_compareAccessConfig_v1', 'ft_getAccessAsOf_v1', 'ft_getSharingInventory_v1', 'ft_getLicenceCandidates_v1',
]);
export async function runWithMandatoryAudit(deps: EnterpriseDeps, key: string, tenantId: string | null, invocationId: string | null, actor: ActorRef | null, request: unknown, run: () => Promise<unknown>): Promise<unknown> {
  const mandatoryKind = MANDATORY_AUDIT_KEYS[key]; const bestKind = BEST_EFFORT_AUDIT_KEYS[key]; const kind = mandatoryKind ?? bestKind;
  if (!kind || !deps.audit || !tenantId) return run();
  const payload = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined;
  const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const when = AUDIT_ONLY_WHEN[key]; if (when && !when(p)) return run();   // a PLAN/PREVIEW/GET mode changes nothing and records nothing
  const idem = [p.idempotencyKey, p.requestId].find((v) => typeof v === 'string' && v.length > 0) as string | undefined;
  const now = new Date(deps.clock.nowMs()).toISOString();
  const bucket = HOURLY_BUCKET_AUDIT_KEYS.has(key) ? now.slice(0, 13) : null;   // delegated reads: at most one event per key per hour
  const operationId = `op:${createHash('sha256').update(`${key}\n${bucket ?? idem ?? invocationId ?? ''}`).digest('hex').slice(0, 40)}`;
  if (!idem && !invocationId && bucket === null) return run();
  const attribution = UNATTRIBUTED_AUDIT_KEYS.has(key) ? null : actor;
  if (mandatoryKind === undefined) {   // BEST_EFFORT: the operation's outcome is the handler's; a failed append is counted (returns false) and never changes it
    const value = await run() as { ok?: unknown } | null;
    if (value && value.ok === true) await bestEffortAudit(deps.audit, { tenantId, kind, subjectRef: null, operationId, occurredAtUtc: now, attribution, outcome: 'ALLOWED' });
    return value;
  }
  const r = await withMandatoryAudit(deps.audit, { tenantId, kind, subjectRef: null, operationId, occurredAtUtc: now, attribution }, async () => {
    const value = await run() as { ok?: unknown; code?: unknown } | null;
    return value && value.ok === true ? { outcome: 'ALLOWED' as const, value, reasonCode: null } : { outcome: 'NOT_APPLIED' as const, value, reasonCode: null };   // a clean refusal changed nothing: no event
  });
  if (r.status === 'COMPLETED') return r.value;
  if (r.status === 'REFUSED_AUDIT_UNAVAILABLE') return { ok: false, code: 'AUDIT_UNAVAILABLE', message: 'The audit trail is unavailable, so nothing was changed. Try again shortly.', retryable: true, generatedAtUtc: now };
  return pendingAuditEnvelope(r.value, r.nextAction, now);
}

/**
 * C6.7: the ONE shape of "applied, audit pending". NEVER success: ok false and `assuranceComplete: false` at the envelope and inside `data`, so no surface renders it as done and no consumer may count it as complete or verified
 * (`isAssuranceSuccess` in auditCoveragePolicy.ts is the one predicate). The handler's data is kept (a one-time artefact such as a receipt is not lost) but is marked not-assurance-complete. The reconciliation step completes the record.
 */
export function pendingAuditEnvelope(value: unknown, nextAction: string, now: string): Record<string, unknown> {
  const data = (value as { data?: unknown } | null)?.data ?? null;
  const marked = data && typeof data === 'object' && !Array.isArray(data) ? { ...(data as Record<string, unknown>), assuranceComplete: false, auditPending: true } : null;
  return { ok: false, code: 'COMPLETED_AUDIT_PENDING', completed: true, assuranceComplete: false, message: 'The change was applied, but its audit record is pending and will be completed automatically. Do not repeat the change. It is not yet complete for assurance.', nextAction, data: marked, generatedAtUtc: now };
}


/**
 * A LIVE view of the deps whose store claims its storage units. Every member is read through from `given` at the moment it is used (a later change of a port is seen), every own key and descriptor is
 * reported (a spread or an enumeration carries every member), and only `kv` is replaced by the metered store (re-wrapped when `given.kv` changes). The closure holds the wrapper; nothing is module state.
 */
function meteredDeps(given: EnterpriseDeps): EnterpriseDeps {
  let lastKv: unknown; let wrapped: unknown;
  const kvNow = (): unknown => { if (given.kv !== lastKv) { lastKv = given.kv; wrapped = unitClaimingReads(given.kv, { nowMs: () => given.clock.nowMs(), budget: COLLECTION_POLICY.kvReadBudgetPerMinute, tag: 'resolver' }); } return wrapped; };
  return new Proxy({} as EnterpriseDeps, {
    get: (_t, p) => (p === 'kv' ? kvNow() : Reflect.get(given as object, p, given)),
    set: (_t, p, v) => Reflect.set(given as object, p, v, given),
    has: (_t, p) => p in (given as object),
    deleteProperty: (_t, p) => Reflect.deleteProperty(given as object, p),
    ownKeys: () => Reflect.ownKeys(given as object),
    getOwnPropertyDescriptor: (_t, p) => {
      const d = Reflect.getOwnPropertyDescriptor(given as object, p); if (!d) return undefined;
      return p === 'kv' ? { value: kvNow(), writable: true, enumerable: true, configurable: true } : { ...d, configurable: true };
    },
  });
}

export function registerEnterpriseModules(resolver: ResolverLike, modules: readonly EnterpriseResolverModule[], depsOrProvider: EnterpriseDeps | (() => EnterpriseDeps), guardHooks: Pick<GuardDeps, 'audit' | 'onError'> = {}): string[] {
  const problems = validateEnterpriseModules(modules);
  if (problems.length > 0) throw new EnterpriseRegistrationError('ENTERPRISE_MODULES_INVALID', problems);
  if (modules.length === 0) return [];
  const given = typeof depsOrProvider === 'function' ? depsOrProvider() : depsOrProvider;   // the provider is evaluated ONLY when there is something to register
  // Every page, export and presentation read of a dataset piece claims its storage units from the installation ledger first (24 units when the size is not known); out of units = a named retryable refusal
  const deps: EnterpriseDeps = given && given.kv && given.clock ? meteredDeps(given) : given;
  if (!deps || !deps.kv || !deps.clock || typeof deps.sealer !== 'function' || !deps.license || !deps.permissions || !deps.actors || typeof deps.authorize !== 'function') {
    throw new EnterpriseRegistrationError('ENTERPRISE_DEPS_INVALID', ['kv', 'clock', 'sealer', 'license', 'permissions', 'actors', 'authorize']);
  }
  const defined: string[] = [];
  for (const m of modules) for (const key of Object.keys(m.resolvers).sort()) {
    const c = m.classification[key]; const rawHandler = m.resolvers[key];
    // A screen that shows "the most recent usable collection" must say when a more recent one was passed over because its own records are missing or invalid (answers that already disclose it themselves are left as they are).
    const handler: typeof rawHandler = RUN_VIEW_KEYS.has(key) ? (async (request, call) => {
      const r: any = await rawHandler(request, call);
      if (!r || r.ok !== true || !r.data || typeof r.data !== 'object') return r;
      return { ...r, data: withRunFacts(r.data, await newestRunFacts(call.deps.kv), call.deps.clock.nowMs()) };
    }) : rawHandler;
    const hook = m.separation?.[key];
    const requirementFor = (request: unknown): AuthRequirement => ({
      feature: c.feature, workClass: lapseClassOfKey(key), attribution: c.attribution ?? 'PERSON_ATTRIBUTED_WRITE',
      separation: hook ? (actor) => hook({ request, actor, deps }) : null,
    });
    const guardDeps: GuardDeps = { authorize: (capability, request) => deps.authorize(capability, request, requirementFor(request)), ...guardHooks };
    if (c.audience === 'GRANTED_AUDITOR') {
      const auditorGuard = createAuditorGuard({ deps, key, need: c.auditorNeed as NonNullable<EnterpriseKeyClassification['auditorNeed']>, onError: guardHooks.onError });
      resolver.define(key, (request) => auditorGuard(request, (auditor) => runWithMandatoryAudit(deps, key, auditor.tenantId, null, auditor.actorRef, request, () => handler(request, { deps, key, capability: c.capability, auth: null, verifier: null, attribution: null, auditor }))));
      defined.push(key);
      continue;
    }
    const guard = c.class === 'ADMIN_LICENSED' ? createLicensedAdminOnly(guardDeps) : createCapabilityGuard(guardDeps);
    const boundInner: ResolverHandler = async (request, authority) => {
      const ev = authority ? await resolveLicenceEvidence(deps.license, request) : null;   // R76f: the display entitlement comes from the same evidence the decision used (a memo-less second read is bounded by the adapter cache and lease)
      return runWithMandatoryAudit(deps, key, authority?.context.tenantId ?? null, authority?.context.invocationId ?? null, authority?.attribution?.storedActor ?? null, request, () => handler(request, {
        deps, key, capability: c.capability, auth: authority?.context ?? null, verifier: authority?.verifier ?? null, attribution: authority?.attribution ?? null,
        ...(authority && ev ? { authz: authzOf(authority.adminCheck, classifyEntitlement(readLicenseSnapshot(ev.raw), deps.clock.nowMs(), ev.status)) } : {}),
      }));
    };
    const bound: ResolverHandler = (request, authority) => (deps.aroundInvocation ? deps.aroundInvocation(() => boundInner(request, authority)) : boundInner(request, authority));   // R77: the invocation's raw-evidence retention scope (never throws because of the setting; default 90)
    const guarded = guard(key, c.capability, bound, c.feature ? { feature: c.feature } : {});
    resolver.define(key, ((request: unknown, ...rest: unknown[]) => (guarded as (...a: unknown[]) => unknown)(stripUiEnvelope(request), ...rest)) as never);
    defined.push(key);
  }
  return defined;
}
