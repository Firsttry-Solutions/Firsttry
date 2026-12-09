/**
 * R77 LEGACY STORAGE FAMILIES. Pure, platform-free. The plain-KVS key spaces written by the pre-governance modules (status/ledger/snapshot/phase4/phase6/ECL) that had no storage-registry row, so
 * "delete all stored evidence" did not enumerate them. One row per family is the SINGLE SOURCE for: the delete-all registry rows (deletionCoverage.ts), the delete-all coverage table
 * (storageKeys.ts DELETION_COVERAGE, which the verification stage counts), the delete tool's listing prefixes and exact keys, and the identity-erasure, retention, export, recovery and cost inventories
 * below (a Record total over LegacyFamilyId: a family without a row in an inventory does not compile).
 *
 * Facts were read from the writers (file in `writer`), never inferred from names. `writerLive` = a function that writes the family is called from a manifest handler in the shipped build; a family whose
 * writer has no shipped caller can still hold data written by an EARLIER app version, so it is deleted all the same.
 * DEFAULT DECISION (R77): customer data is removed by an authorised complete deletion. No row is kept: none of these families is a security control, and none has a retention requirement that
 * outlives the evidence it describes.
 */
export const LEGACY_FAMILY_IDS = [
  'STATUS_LEDGER', 'BLOCK_LEDGER', 'AUDIT_SNAPSHOT', 'INSTALLATION_ID', 'VERIFY_AUDIT', 'ECL_ACTION_LOG', 'DRIFT_ACK', 'BASELINE', 'ATTESTATION_LEDGER',
  'V565_JOBS', 'PHASE4_TIMELINE', 'PHASE6_SNAPSHOTS', 'STATUS_SNAPSHOTS', 'COLLECT_SNAPSHOTS'
] as const;
export type LegacyFamilyId = typeof LEGACY_FAMILY_IDS[number];

export type LegacyPattern = { readonly kind: 'PREFIX' | 'EXACT'; readonly value: string } | { readonly kind: 'TENANT_PREFIX'; readonly value: string };
export type LegacyClassification = 'CUSTOMER_EVIDENCE' | 'CUSTOMER_DERIVED_AGGREGATE' | 'GOVERNANCE_AUDIT_RECORD' | 'OPERATIONAL_TELEMETRY' | 'INSTALLATION_IDENTIFIER' | 'COORDINATION_LOCK';
export type LegacyPersonalData = 'NONE_BY_CONSTRUCTION' | 'POSSIBLE_FREE_TEXT' | 'IDENTITY_FIELD_AND_FREE_TEXT';
export interface LegacyFamily {
  readonly id: LegacyFamilyId;
  readonly patterns: readonly LegacyPattern[];
  /** What is actually stored (from the writer). */
  readonly content: string;
  readonly writer: string;
  readonly writerLive: boolean;
  readonly readers: string;
  readonly classification: LegacyClassification;
  readonly personalData: LegacyPersonalData;
  readonly personalDataNote: string;
  /** Delete-all disposition. Always DELETED here (see header); the field exists so an exception must be a visible, reviewed edit. */
  readonly deletion: 'DELETED_BY_COMPLETE_DELETION';
}
const P = (value: string): LegacyPattern => ({ kind: 'PREFIX', value }), X = (value: string): LegacyPattern => ({ kind: 'EXACT', value }), T = (value: string): LegacyPattern => ({ kind: 'TENANT_PREFIX', value });
const D = 'DELETED_BY_COMPLETE_DELETION' as const;

export const LEGACY_FAMILIES: readonly LegacyFamily[] = Object.freeze<LegacyFamily[]>([
  { id: 'STATUS_LEDGER', patterns: [X('ft:ledger:v1')], content: 'install_id (random uuid), install/scheduler timestamps, last-seen build SHAs, snapshot count / last id / last hash, last error {code, step, short message}', writer: 'backbone/ledger.ts loadOrInitLedger, updateLedger', writerLive: true, readers: 'gadget-resolver dashboard state; backbone scheduler/sentinel (no shipped caller)', classification: 'OPERATIONAL_TELEMETRY', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'no identity field; error text is application error text', deletion: D },
  { id: 'BLOCK_LEDGER', patterns: [P('ft:ledger:v1:'), P('ft:lock:ledger:v1:')], content: 'hash-chained blocks {payloadHash, chainHash, snapshot hash, counts: totalChanges, riskScore, shadowAdmins, unresolvedDrifts}, head, meta, and a 90 s writer lock', writer: 'backbone/ledger.ts appendLedgerBlock_v1', writerLive: false, readers: 'verifyLedgerWindow_v1 / verifyLedgerFull_v1 (no shipped caller)', classification: 'CUSTOMER_DERIVED_AGGREGATE', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'hashes and integer counts only; keyed by the sanitised site id', deletion: D },
  { id: 'AUDIT_SNAPSHOT', patterns: [P('audit_snapshot:')], content: 'canonical Trust Snapshot JSON (operational state, monitoring continuity, risk band, change counts), its sha256, app version; index of the last 20 ids', writer: 'core/audit_snapshot/storage.ts storeSnapshotRecord (exportTrustSnapshot resolver, administrator only)', writerLive: true, readers: 'audit_snapshot_export (re-export by id)', classification: 'CUSTOMER_DERIVED_AGGREGATE', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'aggregate counts and enums; no identities or free text (types.ts TrustSnapshot)', deletion: D },
  { id: 'INSTALLATION_ID', patterns: [P('ft:lifecycle:v1:')], content: 'random 128-bit hex installation id per tenant key', writer: 'enterprise/installation.ts getOrCreateInstallationId (sellability panels)', writerLive: true, readers: 'lifecyclePanel / sellabilityPanels', classification: 'INSTALLATION_IDENTIFIER', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'random, not derived from any person or site attribute; regenerated on next view', deletion: D },
  { id: 'VERIFY_AUDIT', patterns: [P('ft:verify:v1:')], content: 'last full / window ledger-verify timestamps and a status enum', writer: 'enterprise/verifyAudit.ts recordWindowVerify, recordFullVerify', writerLive: false, readers: 'sellabilityPanels, executiveSummary export, diagnosticBundle export (read only)', classification: 'OPERATIONAL_TELEMETRY', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'timestamps and an enum', deletion: D },
  { id: 'ECL_ACTION_LOG', patterns: [P('ecl.audit.actions.')], content: 'governance action records {timestamp, build SHA, action type, actor ROLE, canonicalised free-form metadata, sha256}', writer: 'governance/actionLog.ts logGovernanceAction', writerLive: false, readers: 'gadget-resolver listGovernanceActions(20) (administrator repair view)', classification: 'GOVERNANCE_AUDIT_RECORD', personalData: 'POSSIBLE_FREE_TEXT', personalDataNote: 'role only, no account id; the metadata object is caller-supplied and unbounded in shape', deletion: D },
  { id: 'DRIFT_ACK', patterns: [P('ecl.drift.ack.')], content: 'drift acknowledgement {drift id, external ticket id or null, reason code, actor ROLE, timestamps, hash}', writer: 'governance/driftAck.ts acknowledgeDrift', writerLive: false, readers: 'gadget-resolver getDriftAck (administrator)', classification: 'GOVERNANCE_AUDIT_RECORD', personalData: 'POSSIBLE_FREE_TEXT', personalDataNote: 'ticket id is a caller-supplied string', deletion: D },
  { id: 'BASELINE', patterns: [X('FT_BASELINE_V1')], content: 'baseline version, snapshot hash, review seal hash, timestamps, schema and rule-set versions', writer: 'governance/baselineVersion.ts setBaseline', writerLive: false, readers: 'governanceAggregator, riskEngine', classification: 'CUSTOMER_DERIVED_AGGREGATE', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'hashes, versions and timestamps', deletion: D },
  { id: 'ATTESTATION_LEDGER', patterns: [X('FT_ATTESTATION_LEDGER_V1')], content: 'hash-chained attestations {attestationId, attestedBy, attestedUtc, scope, snapshotHash, notes}', writer: 'review/attestationLedger.ts appendAttestation, sealLedger', writerLive: false, readers: 'governanceAggregator, exportPipeline', classification: 'GOVERNANCE_AUDIT_RECORD', personalData: 'IDENTITY_FIELD_AND_FREE_TEXT', personalDataNote: 'attestedBy is a person identifier string and notes is free text, in ONE blob; identity erasure does not rewrite it (a hash chain); delete-all removes it', deletion: D },
  { id: 'V565_JOBS', patterns: [P('ft:v565:')], content: 'snapshot job status {status, timestamp}, job meta {job id, execution context label, trigger label, timestamps}, failure export, schedule locks', writer: 'jobs/v565/jobStatus.ts, snapshotMasterEnqueueAdapter.ts (no shipped caller of enqueueSnapshotMaster)', writerLive: false, readers: 'jobs/v565 status readers (no shipped caller)', classification: 'OPERATIONAL_TELEMETRY', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'job metadata; no identity fields', deletion: D },
  { id: 'PHASE4_TIMELINE', patterns: [P('phase4:'), P('phase2:metrics:')], content: 'Jira setting change events {setting key, description, previous value, current value (string, number, boolean or null)}, scheduler state, metrics snapshot used for change detection', writer: 'phase4/timeline.ts appendChanges, updateSchedulerState, updateMetricsSnapshot (scheduled/phase4_scheduler.ts, no shipped caller)', writerLive: false, readers: 'core/audit_snapshot/generateTrustSnapshot (exportTrustSnapshot), resolvers/governance_status', classification: 'CUSTOMER_EVIDENCE', personalData: 'POSSIBLE_FREE_TEXT', personalDataNote: 'values are Jira configuration values; a free-text setting could name a person', deletion: D },
  { id: 'PHASE6_SNAPSHOTS', patterns: [T('phase6_'), P('snapshot_lock:')], content: 'full Jira configuration snapshots (projects, fields, workflows, automation rules as JSON), run records, snapshot index, retention policy, retention origin; 90 s snapshot lock. Keys are TENANT-FIRST: <tenant>:phase6_snapshot:<id>', writer: 'phase6/snapshot_storage.ts (snapshot, run and retention-policy storage classes); phase6/distributed_lock.ts', writerLive: false, readers: 'phase6 admin page, snapshot exports (no shipped caller of the schedulers or the page)', classification: 'CUSTOMER_EVIDENCE', personalData: 'POSSIBLE_FREE_TEXT', personalDataNote: 'project, field, workflow and automation-rule names and descriptions are customer-authored free text; project leads are not requested', deletion: D },
  { id: 'STATUS_SNAPSHOTS', patterns: [P('statusSnapshot:'), P('evidenceSnapshot:'), P('runLedger:')], content: 'status snapshot {tenant key, scheduler timestamps, check results, health, permission reason}; run-ledger entries per collection attempt', writer: 'status/statusStorage.ts putStatusSnapshot (getStatusSnapshot resolver, any viewer); status/runLedger.ts (no shipped caller)', writerLive: true, readers: 'getStatusSnapshot, getSnapshotDebug, dashboard', classification: 'OPERATIONAL_TELEMETRY', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'tenant key (installation context), timestamps, enums; permissions.reasonIfFalse is application text', deletion: D },
  { id: 'COLLECT_SNAPSHOTS', patterns: [P('ft:collect:v1:')], content: 'collection stub {snapshot id, time, HASHED tenant key, build SHA, three constant checks} plus latestId, latestAtUtc, lastSuccessUtc, count, lastError counters', writer: 'status/collectSnapshotCore.ts collectSnapshotCore (refreshNow resolver, administrator only); before R77 the keys were t/<hash>/snapshots/... and the write always threw INVALID_KEY', writerLive: true, readers: 'refreshNow response, dashboard counters', classification: 'OPERATIONAL_TELEMETRY', personalData: 'NONE_BY_CONSTRUCTION', personalDataNote: 'tenant key is hashed; the checks are constants (createDeterministicChecks)', deletion: D },
]);
/**
 * The pre-R77 collection key space `t/<hash>/snapshots/...`: "/" is outside the documented Forge key pattern, so its write threw INVALID_KEY (reproduced on a store enforcing the pattern; hosted behaviour UNVERIFIED).
 * Nothing should exist there. Delete-all lists it OPTIONALLY: a listing the platform refuses is disclosed as an unenumerable legacy prefix and never fails the whole enumeration.
 */
export const LEGACY_OPTIONAL_PREFIXES: readonly string[] = Object.freeze(['t/']);
export const UNWRITABLE_KEY_SPACES = Object.freeze([
  { prefix: 't/', writer: 'status/collectSnapshotCore.ts (before R77)', content: 'collection stub and counters; no customer data', reason: "'/' is outside the Forge key pattern; replaced by ft:collect:v1:" },
] as const);
export const legacyFamilyById = (id: LegacyFamilyId): LegacyFamily => LEGACY_FAMILIES.find((f) => f.id === id) as LegacyFamily;

/** Fixed-prefix listing patterns and exact keys for the delete tool and the coverage table. TENANT_PREFIX patterns need the installation's tenant token and are resolved by `tenantPrefixes`. */
export const LEGACY_PREFIXES: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'PREFIX').map((p) => p.value)));
export const LEGACY_EXACT_KEYS: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'EXACT').map((p) => p.value)));
export const LEGACY_TENANT_SUFFIXES: readonly string[] = Object.freeze(LEGACY_FAMILIES.flatMap((f) => f.patterns.filter((p) => p.kind === 'TENANT_PREFIX').map((p) => p.value)));
const TENANT_SEGMENT = /^[A-Za-z0-9._-]{1,80}$/;
/** The listing prefixes of the tenant-first keys (`<tenant>:phase6_…`) for the tenant tokens this installation can have written them under (a token that is not a valid key segment can never have been written: makeStorageKey refuses it). */
export function tenantPrefixes(tokens: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of tokens) if (typeof t === 'string' && TENANT_SEGMENT.test(t.trim())) for (const s of LEGACY_TENANT_SUFFIXES) out.add(`${t.trim()}:${s}`);
  return [...out].sort();
}
/** A stored key belongs to a legacy family (used by the strict classifier and the write guard). */
export function legacyFamilyOfKey(key: string): LegacyFamilyId | null {
  for (const f of LEGACY_FAMILIES) for (const p of f.patterns) {
    if (p.kind === 'EXACT' ? key === p.value : p.kind === 'PREFIX' ? key.startsWith(p.value) : new RegExp(`^[A-Za-z0-9._-]{1,80}:${p.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(key)) return f.id;
  }
  return null;
}

// ---- inventories (total over LegacyFamilyId) ---------------------------------------------------------------------------------------------------------

/** Identity erasure: what the per-person erasure path does. All legacy families are reached by delete-all only; none is rewritten per person. */
export type LegacyErasure = 'NO_PERSON_DATA_BY_DESIGN' | 'NOT_REACHED_DELETE_ALL_ONLY';
const NP: LegacyErasure = 'NO_PERSON_DATA_BY_DESIGN', NR: LegacyErasure = 'NOT_REACHED_DELETE_ALL_ONLY';
export const LEGACY_ERASURE_INVENTORY: Readonly<Record<LegacyFamilyId, LegacyErasure>> = Object.freeze({
  STATUS_LEDGER: NP, BLOCK_LEDGER: NP, AUDIT_SNAPSHOT: NP, INSTALLATION_ID: NP, VERIFY_AUDIT: NP, ECL_ACTION_LOG: NR, DRIFT_ACK: NR, BASELINE: NP, ATTESTATION_LEDGER: NR,
  V565_JOBS: NP, PHASE4_TIMELINE: NR, PHASE6_SNAPSHOTS: NR, STATUS_SNAPSHOTS: NP, COLLECT_SNAPSHOTS: NP,
});
/** Retention as it actually is in the writer (none of these families sets a TTL except the locks). */
export type LegacyRetention = 'OVERWRITTEN_IN_PLACE' | 'PRUNED_TO_LAST_20' | 'UNBOUNDED_UNTIL_DELETE_ALL' | 'UNBOUNDED_BY_RETENTION_POLICY_ENFORCER';
export const LEGACY_RETENTION_INVENTORY: Readonly<Record<LegacyFamilyId, LegacyRetention>> = Object.freeze({
  STATUS_LEDGER: 'OVERWRITTEN_IN_PLACE', BLOCK_LEDGER: 'UNBOUNDED_UNTIL_DELETE_ALL', AUDIT_SNAPSHOT: 'PRUNED_TO_LAST_20', INSTALLATION_ID: 'OVERWRITTEN_IN_PLACE', VERIFY_AUDIT: 'OVERWRITTEN_IN_PLACE', ECL_ACTION_LOG: 'UNBOUNDED_UNTIL_DELETE_ALL',
  DRIFT_ACK: 'UNBOUNDED_UNTIL_DELETE_ALL', BASELINE: 'OVERWRITTEN_IN_PLACE', ATTESTATION_LEDGER: 'UNBOUNDED_UNTIL_DELETE_ALL', V565_JOBS: 'UNBOUNDED_UNTIL_DELETE_ALL', PHASE4_TIMELINE: 'UNBOUNDED_UNTIL_DELETE_ALL',
  PHASE6_SNAPSHOTS: 'UNBOUNDED_BY_RETENTION_POLICY_ENFORCER', STATUS_SNAPSHOTS: 'OVERWRITTEN_IN_PLACE', COLLECT_SNAPSHOTS: 'UNBOUNDED_UNTIL_DELETE_ALL',
});
/** Export: does the family reach an export, evidence pack or bundle. */
export type LegacyExport = 'EXPORTED_BY_RESOLVER' | 'READ_INTO_EXPORT' | 'NEVER_EXPORTED';
export const LEGACY_EXPORT_INVENTORY: Readonly<Record<LegacyFamilyId, LegacyExport>> = Object.freeze({
  STATUS_LEDGER: 'NEVER_EXPORTED', BLOCK_LEDGER: 'NEVER_EXPORTED', AUDIT_SNAPSHOT: 'EXPORTED_BY_RESOLVER', INSTALLATION_ID: 'NEVER_EXPORTED', VERIFY_AUDIT: 'READ_INTO_EXPORT', ECL_ACTION_LOG: 'NEVER_EXPORTED', DRIFT_ACK: 'NEVER_EXPORTED',
  BASELINE: 'READ_INTO_EXPORT', ATTESTATION_LEDGER: 'READ_INTO_EXPORT', V565_JOBS: 'NEVER_EXPORTED', PHASE4_TIMELINE: 'READ_INTO_EXPORT', PHASE6_SNAPSHOTS: 'EXPORTED_BY_RESOLVER', STATUS_SNAPSHOTS: 'NEVER_EXPORTED', COLLECT_SNAPSHOTS: 'NEVER_EXPORTED',
});
/** Recovery: what the app can do after a deletion. The app keeps no backup of its own; Atlassian's soft-delete and backup retention is the platform note in every deletion receipt. */
export type LegacyRecovery = 'REGENERATED_ON_NEXT_USE' | 'NOT_REBUILDABLE_PAST_POINT_IN_TIME' | 'NOT_REBUILDABLE_NO_PRODUCER';
export const LEGACY_RECOVERY_INVENTORY: Readonly<Record<LegacyFamilyId, LegacyRecovery>> = Object.freeze({
  STATUS_LEDGER: 'REGENERATED_ON_NEXT_USE', BLOCK_LEDGER: 'NOT_REBUILDABLE_NO_PRODUCER', AUDIT_SNAPSHOT: 'NOT_REBUILDABLE_PAST_POINT_IN_TIME', INSTALLATION_ID: 'REGENERATED_ON_NEXT_USE', VERIFY_AUDIT: 'NOT_REBUILDABLE_NO_PRODUCER',
  ECL_ACTION_LOG: 'NOT_REBUILDABLE_NO_PRODUCER', DRIFT_ACK: 'NOT_REBUILDABLE_NO_PRODUCER', BASELINE: 'NOT_REBUILDABLE_NO_PRODUCER', ATTESTATION_LEDGER: 'NOT_REBUILDABLE_NO_PRODUCER', V565_JOBS: 'NOT_REBUILDABLE_NO_PRODUCER',
  PHASE4_TIMELINE: 'NOT_REBUILDABLE_NO_PRODUCER', PHASE6_SNAPSHOTS: 'NOT_REBUILDABLE_PAST_POINT_IN_TIME', STATUS_SNAPSHOTS: 'REGENERATED_ON_NEXT_USE', COLLECT_SNAPSHOTS: 'REGENERATED_ON_NEXT_USE',
});
/** Cost: storage cell writes per logical mutation, COUNTED FROM THE WRITER SOURCE (not measured on the platform), and listing queries the delete tool adds per pass (one per listed prefix). */
export interface LegacyCost { readonly cellWritesPerMutation: number; readonly basis: 'COUNTED_FROM_WRITER_SOURCE'; readonly deleteListingQueriesPerPass: number }
const C = (w: number, q: number): LegacyCost => Object.freeze({ cellWritesPerMutation: w, basis: 'COUNTED_FROM_WRITER_SOURCE' as const, deleteListingQueriesPerPass: q });
export const LEGACY_COST_INVENTORY: Readonly<Record<LegacyFamilyId, LegacyCost>> = Object.freeze({
  STATUS_LEDGER: C(1, 0), BLOCK_LEDGER: C(4, 2), AUDIT_SNAPSHOT: C(2, 1), INSTALLATION_ID: C(1, 1), VERIFY_AUDIT: C(1, 1), ECL_ACTION_LOG: C(1, 1), DRIFT_ACK: C(1, 1), BASELINE: C(1, 0), ATTESTATION_LEDGER: C(1, 0),
  V565_JOBS: C(3, 1), PHASE4_TIMELINE: C(3, 2), PHASE6_SNAPSHOTS: C(3, 2), STATUS_SNAPSHOTS: C(1, 3), COLLECT_SNAPSHOTS: C(5, 1),
});
