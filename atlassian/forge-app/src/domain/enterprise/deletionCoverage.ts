/**
 * Deletion STATE MODEL and STORAGE COVERAGE REGISTRY (R76 continuation A). Pure, platform-free.
 *
 * STATES (what a deletion response and receipt may claim; each maps from the response `status` that the tool and the UI already use, which stays unchanged):
 *   COMPLETE_VERIFIED_DELETION   status DELETED. Every authorised record was deleted, every registered family was enumerated to exhaustion twice (a settle interval apart) and found empty,
 *                                every key the operation deleted reads back as absent by DIRECT point read, the per-install secrets read back as absent, and the deletion job is closed.
 *   IDENTIFIED_RECORD_DELETION   status DELETED_IDENTIFIED. The records that were identified were deleted; completeness is NOT proven (legacy unregistered records, a family that could not be
 *                                enumerated, an enumeration page limit, a manifest bound, or verification that stayed unavailable).
 *   PARTIAL_DELETION             status PARTIAL (and TRANCHE_DELETED: a selective deletion leaves the rest by design). Some authorised records remain, failed, were kept outside the authorisation, or were
 *                                (re)written during the operation.
 *   PENDING_VERIFICATION         status IN_PROGRESS. The operation is not terminal: more records to delete, or deleted and waiting for the settle interval / second verification pass. `phase` says which.
 *   VERIFICATION_FAILED          the deletion step ran but the independent verification could not complete or disagrees with itself (listing and direct reads disagree). Not a claim of any deletion state.
 *   OPERATION_FAILED             the call did not run the operation (confirmation invalid, lock unavailable, dataset not enumerable, storage error). Nothing is claimed.
 *
 * WHY an empty listing alone proves nothing: Forge key-value and custom-entity QUERIES are eventually consistent (a listing may omit keys that exist, or still list keys that were deleted),
 * while a point read by key (`get`) is strongly consistent. Completeness therefore rests on (1) DIRECT reads of every key the operation knew and deleted, (2) listings followed to exhaustion,
 * (3) two listing passes separated by a settle interval, and (4) a deletion-in-progress fence that stops writers. What no client can do is prove that a never-listed, never-known key does not exist:
 * that residual is stated in every receipt (`CONSISTENCY_STATEMENTS`).
 */
import { LEGACY_MONITORING_EXACT_KEYS } from './legacyMonitoringInventory';
import { KEY_FAMILIES, GOVERNANCE_ENTITY_PREFIXES, familyForKey, type KeyFamilyId } from './storageKeys';
import { LEGACY_FAMILIES } from './legacyStorageFamilies';

export const DELETION_STATES = ['COMPLETE_VERIFIED_DELETION', 'IDENTIFIED_RECORD_DELETION', 'PARTIAL_DELETION', 'PENDING_VERIFICATION', 'VERIFICATION_FAILED', 'OPERATION_FAILED'] as const;
export type DeletionState = typeof DELETION_STATES[number];
export type DeletionPhase = 'DELETING' | 'AWAITING_SETTLE' | 'VERIFYING';

/** Per-family outcome of the enumeration in ONE verification pass (never inferred from a count alone). */
export const ENUMERATION_COVERAGE = ['ENUMERATED_COMPLETE', 'ENUMERATED_PAGE_LIMIT', 'NOT_ENUMERABLE', 'DIRECT_KEY_VERIFIED'] as const;
export type EnumerationCoverage = typeof ENUMERATION_COVERAGE[number];

/** Settle interval between the two enumeration passes. Atlassian documents query eventual consistency but publishes NO bound: this is a conservative engineering choice (UNVERIFIED hosted), not a platform guarantee. */
export const DEFAULT_SETTLE_MS = 120_000;
/** Maximum verification attempts that keep the job open before the operation closes as IDENTIFIED_RECORD_DELETION (a permanently unavailable verification must not hold collection forever). */
export const MAX_VERIFY_ATTEMPTS = 5;

export const CONSISTENCY_STATEMENTS: readonly string[] = Object.freeze([
  'Storage listings are eventually consistent: an empty listing does not by itself prove that nothing remains. Completeness was therefore checked by direct reads of every key the operation knew and deleted, by listings followed to exhaustion, and by two listing passes a settle interval apart.',
  'A key that was never known to the operation and never listed cannot be proven absent by any client of the storage service. The settle interval is a conservative choice and is not a platform guarantee.',
]);

export interface StatusLike { status?: string; reasonCode?: string; ok?: boolean; phase?: DeletionPhase }
/** Maps a response of the deletion tool onto the state model. Unknown or failed responses are OPERATION_FAILED, never a deletion claim. */
export function deletionStateOf(r: StatusLike): DeletionState {
  switch (r.status) {
    case 'DELETED': return 'COMPLETE_VERIFIED_DELETION';
    case 'DELETED_IDENTIFIED': return 'IDENTIFIED_RECORD_DELETION';
    case 'PARTIAL': case 'TRANCHE_DELETED': return 'PARTIAL_DELETION';
    case 'IN_PROGRESS': return r.reasonCode === 'VERIFICATION_FAILED' ? 'VERIFICATION_FAILED' : 'PENDING_VERIFICATION';
    case 'VERIFICATION_FAILED': return 'VERIFICATION_FAILED';
    default: return 'OPERATION_FAILED';
  }
}

// ---- storage registry ----------------------------------------------------------------------------------------------------------------------------

export type RegistryStore = 'KVS_PREFIX' | 'KVS_KEY' | 'ENTITY_FAMILY' | 'ENTITY_RECORD' | 'SECRET_KEY' | 'SECRET_PREFIX' | 'IN_MEMORY';
export type RegistryDisposition =
  | 'DELETED_BY_COMPLETE_DELETION'      // removed by the tool; verified by enumeration and/or direct read
  | 'OPERATIONAL_RELEASED_AT_CLOSE'     // operational record the operation itself creates and removes when the job closes
  | 'MINIMAL_TOMBSTONE'                 // may remain after completion: holds no customer data, expires by TTL
  | 'NOT_STORED'                        // an in-memory structure; nothing persists
  | 'VENDOR_SCOPE_NOT_INSTALLATION_DATA' // XP23 vendor-side business metrics: never written by a customer installation (a test pins that no shipped module imports the store); purged by the store's own purge()
  | 'OUT_OF_SCOPE_BY_DECISION';         // legacy keys the deletion tool deliberately does not touch (earlier owner decision); listed so a new key cannot hide
export interface RegistryItem { id: string; store: RegistryStore; pattern: string; disposition: RegistryDisposition; verification: 'ENUMERATION_AND_DIRECT' | 'DIRECT_ONLY' | 'NONE'; note: string; /** R77: the key is `<tenant>:<pattern>...` (tenant-first); `pattern` is the part after the tenant. */ tenantFirst?: boolean }

const familyRows = (): RegistryItem[] => (Object.keys(KEY_FAMILIES) as KeyFamilyId[]).map((id) => ({
  id: `FAMILY:${id}`, store: id === 'JOB_ENTITY' || id === 'CONTROL_RECORD' ? 'ENTITY_FAMILY' as const : 'KVS_PREFIX' as const, pattern: KEY_FAMILIES[id].prefix, disposition: 'DELETED_BY_COMPLETE_DELETION' as const, verification: 'ENUMERATION_AND_DIRECT' as const,
  note: KEY_FAMILIES[id].description.slice(0, 120),
}));

/** Secret storage is not listable: each generation key is read directly (strongly consistent) and must be absent. */
export const SECRET_KEY_PREFIXES = Object.freeze({
  ACTOR_SECRET: 'ft:gov:v1:actsec:',       // R68 ID-1 per-install actor secret (generation 1)
  KEYED_REF: 'ft:gov:v1:refsec:',          // R76 keyed-reference master secret, one key per generation (rotation deletes the older generation)
  RECEIPT_SIGNING: 'ft:gov:v1:rcpsec:',    // R76 receipt signing key, one key per generation
  ALERT_WEBHOOK: 'ft:gov:v1:alsec:',     // LMR-03 alert destination webhook URL (secret storage only; never a KVS value, never returned, never logged); generation 1
  BINDING_ROOT: 'ft:gov:v1:bindsec:',    // R76F attribution binding ROOT secret (per-subject keys are HKDF(root, per-subject salt); deleting the root makes every subject key unrecoverable)
});
/** Generations scanned per secret prefix (the keyed-reference provider allows 64 rotations; the actor secret has generation 1 only; the receipt key allows 16 rotations). */
export const SECRET_GENERATIONS = Object.freeze({ ACTOR_SECRET: 1, KEYED_REF: 64, RECEIPT_SIGNING: 16, BINDING_ROOT: 1, ALERT_WEBHOOK: 1 } as const);
export const secretKeysOf = (prefix: string, generations: number): string[] => Array.from({ length: generations }, (_v, i) => `${prefix}${i + 1}`);
/** Every secret key the deletion must remove and then read back as absent. */
export const ALL_SECRET_KEYS: readonly string[] = Object.freeze((Object.keys(SECRET_KEY_PREFIXES) as Array<keyof typeof SECRET_KEY_PREFIXES>).flatMap((k) => secretKeysOf(SECRET_KEY_PREFIXES[k], SECRET_GENERATIONS[k])));

export const STORAGE_REGISTRY: readonly RegistryItem[] = Object.freeze([
  ...familyRows(),
  ...GOVERNANCE_ENTITY_PREFIXES.map((p, i): RegistryItem => ({ id: `ENTITY_CELLS:${i}:${familyForKey(`${p}x`) ?? 'LINEAGE'}`, store: 'ENTITY_FAMILY', pattern: p, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'ENUMERATION_AND_DIRECT', note: 'ftgov governance cells' })),
  { id: 'ENTITY:ftlock', store: 'ENTITY_RECORD', pattern: 'ftlock:scan', disposition: 'OPERATIONAL_RELEASED_AT_CLOSE', verification: 'DIRECT_ONLY', note: 'coordination lease; holds no evidence; held by the operation itself and released when it ends' },
  { id: 'ENTITY:ftlock:licrefresh', store: 'ENTITY_RECORD', pattern: 'ftlock:licrefresh', disposition: 'MINIMAL_TOMBSTONE', verification: 'NONE', note: 'licence-refresh cooldown lease (R76 licence guard): random owner token, generation and two timestamps; no licence data and no identifier; deliberately never released (it is the shared cooldown against the platform rate limit); a crashed holder leaves a record that expires logically' },
  { id: 'LEGACY:snapshots', store: 'KVS_PREFIX', pattern: 'ft:snapshot:governance:', disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'ENUMERATION_AND_DIRECT', note: 'legacy evidence snapshots' },
  { id: 'LEGACY:snapshot-meta', store: 'KVS_PREFIX', pattern: 'snapshot:meta:', disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'ENUMERATION_AND_DIRECT', note: 'per-tenant first-snapshot metadata (ensureFirstSnapshot)' },
  { id: 'LEGACY:chain', store: 'KVS_PREFIX', pattern: 'ft:chain:v2:e:', disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'ENUMERATION_AND_DIRECT', note: 'legacy hash-chain entries' },
  ...['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1', 'ft:chain:v2:head', ...LEGACY_MONITORING_EXACT_KEYS].map((k): RegistryItem => ({ id: `LEGACY:${k}`, store: 'KVS_KEY', pattern: k, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'legacy pointer' })),
  { id: 'OPS:delete-job', store: 'KVS_KEY', pattern: 'ft:delete:job:v1', disposition: 'OPERATIONAL_RELEASED_AT_CLOSE', verification: 'DIRECT_ONLY', note: 'the deletion-in-progress fence; removed when the job closes' },
  { id: 'OPS:delete-verify', store: 'KVS_KEY', pattern: 'ft:delete:verify:v1', disposition: 'OPERATIONAL_RELEASED_AT_CLOSE', verification: 'DIRECT_ONLY', note: 'verification phase, pass timestamps and counters of the job (no keys); removed when the job closes' },
  { id: 'OPS:delete-progress', store: 'KVS_KEY', pattern: 'ft:delete:progress:v1', disposition: 'OPERATIONAL_RELEASED_AT_CLOSE', verification: 'DIRECT_ONLY', note: 'cursor and verification phase of the job' },
  { id: 'OPS:delete-manifest', store: 'KVS_PREFIX', pattern: 'ft:delete:manifest:v1:', disposition: 'OPERATIONAL_RELEASED_AT_CLOSE', verification: 'ENUMERATION_AND_DIRECT', note: 'write-ahead list of keys the operation deleted (storage keys only, no values); removed when the job closes' },
  { id: 'OPS:delete-token', store: 'KVS_KEY', pattern: 'ft:delete:token:v1', disposition: 'MINIMAL_TOMBSTONE', verification: 'NONE', note: 'spent-confirmation tombstone {spent, at}; no customer data; 10-minute TTL' },
  { id: 'OPS:legacy-scan-lock', store: 'KVS_KEY', pattern: 'ft:scan:lock:v2', disposition: 'MINIMAL_TOMBSTONE', verification: 'NONE', note: 'previous-generation lock; read-only here; short lease; no data' },
  { id: 'SECRET:actor', store: 'SECRET_PREFIX', pattern: SECRET_KEY_PREFIXES.ACTOR_SECRET, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'per-install actor secret (derived secret: it could re-identify the records that are deleted)' },
  { id: 'SECRET:keyed-ref', store: 'SECRET_PREFIX', pattern: SECRET_KEY_PREFIXES.KEYED_REF, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'keyed-reference master secret generations (derived secret: pseudonymous export references)' },
  { id: 'SECRET:receipt-signing', store: 'SECRET_PREFIX', pattern: SECRET_KEY_PREFIXES.RECEIPT_SIGNING, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'receipt signing private key generations; loaded into memory, deleted and verified absent, THEN the receipt is signed from memory' },
  { id: 'SECRET:alert-webhook', store: 'SECRET_PREFIX', pattern: SECRET_KEY_PREFIXES.ALERT_WEBHOOK, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'LMR-03 alert destination webhook URL (the URL path carries the credential); written only when the egress flag is on; deleted by delete-all and by clearing the destination' },
  { id: 'SECRET:binding-root', store: 'SECRET_PREFIX', pattern: SECRET_KEY_PREFIXES.BINDING_ROOT, disposition: 'DELETED_BY_COMPLETE_DELETION', verification: 'DIRECT_ONLY', note: 'attribution binding root secret; per-subject salts (bindsec:s:<selector>) are not listable but are useless without the root, and a subject erasure deletes that subject salt' },
  /** R77: every legacy plain-KVS family (legacyStorageFamilies.ts, the single source) is deleted by complete deletion. */
  ...LEGACY_FAMILIES.flatMap((f) => f.patterns.map((p, i): RegistryItem => ({ id: `LEGACYFAMILY:${f.id}:${i}`, store: p.kind === 'EXACT' ? 'KVS_KEY' as const : 'KVS_PREFIX' as const, pattern: p.value, disposition: 'DELETED_BY_COMPLETE_DELETION' as const, verification: p.kind === 'EXACT' ? 'DIRECT_ONLY' as const : 'ENUMERATION_AND_DIRECT' as const, note: `${f.classification}; ${f.content}`.slice(0, 160), ...(p.kind === 'TENANT_PREFIX' ? { tenantFirst: true } : {}) }))),
  { id: 'OPS:undeclared-write-marker', store: 'KVS_KEY', pattern: 'ft:guard:undeclared:v1', disposition: 'MINIMAL_TOMBSTONE', verification: 'NONE', note: 'R77 write-guard marker: up to 20 log-safe shapes (kind + first key token, no value, no identifier) of undeclared writes observed in DETECT mode; deliberately SURVIVES delete-all: it is the evidence that undeclared records may exist, and it caps the deletion claim at IDENTIFIED' },
  { id: 'MEMO:pump-read-memo', store: 'IN_MEMORY', pattern: 'memoizeReads', disposition: 'NOT_STORED', verification: 'NONE', note: 'per-invocation read memo; never persisted' },
  { id: 'CACHE:licence', store: 'IN_MEMORY', pattern: 'licence state', disposition: 'NOT_STORED', verification: 'NONE', note: 'the licence state is read from the invocation context; the only reserved stored form is family ENTITLEMENT_OBSERVATION (covered above)' },
  { id: 'LEGACY:install-marker', store: 'KVS_KEY', pattern: 'ft:install:marker:v1', disposition: 'OUT_OF_SCOPE_BY_DECISION', verification: 'NONE', note: 'installation settings / first-run records are not touched by the deletion tool (documented earlier owner decision)' },
  { id: 'LEGACY:first-run', store: 'KVS_KEY', pattern: 'ft:firstrun:seen:v1', disposition: 'OUT_OF_SCOPE_BY_DECISION', verification: 'NONE', note: 'first-run marker (see above)' },
  { id: 'LEGACY:backbone-sentinel', store: 'KVS_KEY', pattern: 'ft:sentinel:v1', disposition: 'OUT_OF_SCOPE_BY_DECISION', verification: 'NONE', note: 'backbone sentinel' },
  { id: 'LEGACY:backbone-lock', store: 'KVS_KEY', pattern: 'ft:lock:scheduler:v1', disposition: 'OUT_OF_SCOPE_BY_DECISION', verification: 'NONE', note: 'backbone scheduler lock' },
  { id: 'VENDOR:xp23-marketplace-metrics', store: 'KVS_PREFIX', pattern: 'ft:xp23:', disposition: 'VENDOR_SCOPE_NOT_INSTALLATION_DATA', verification: 'NONE', note: 'XP23 vendor-side marketplace metrics (counts/ratings, no customer data), scoped ft:xp23:<scope>:; not installation data and never instantiated in a customer installation; deletion/retention/recovery are the store methods purge/retain/rebuildIndex' },
]);

/** A storage key (or prefix literal found in source) is covered when a registry pattern is a prefix of it or it is a prefix of a registry pattern. */
export const registryCovers = (literal: string): boolean => STORAGE_REGISTRY.some((r) => literal.startsWith(r.pattern) || r.pattern.startsWith(literal));

/** R77 strict classification of STORED keys: a key is classified only when it equals a registry KVS_KEY pattern or starts with a KVS_PREFIX / ENTITY_FAMILY pattern (tenant-first rows: `<tenant>:<pattern>`). */
const rowMatches = (r: RegistryItem, k: string): boolean => r.tenantFirst === true ? new RegExp(`^[A-Za-z0-9._-]{1,80}:${r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(k) : r.store === 'KVS_KEY' ? k === r.pattern : k.startsWith(r.pattern);
const CLASSIFYING_STORES: ReadonlySet<RegistryStore> = new Set<RegistryStore>(['KVS_PREFIX', 'KVS_KEY', 'ENTITY_FAMILY']);
export function unregisteredKeys(keys: readonly string[]): string[] {
  const rows = STORAGE_REGISTRY.filter((r) => CLASSIFYING_STORES.has(r.store) && r.pattern.length > 0);
  return keys.filter((k) => !rows.some((r) => rowMatches(r, k))).slice().sort();
}
/** The registry row ids that classify a stored KVS key (empty = undeclared). Used by the storage write guard, independent of any inventory scan. */
export const registryRowsOfKey = (key: string): string[] => STORAGE_REGISTRY.filter((r) => CLASSIFYING_STORES.has(r.store) && r.pattern.length > 0 && rowMatches(r, key)).map((r) => r.id);
/** The same for a secret-storage key. */
export const registryRowsOfSecretKey = (key: string): string[] => STORAGE_REGISTRY.filter((r) => (r.store === 'SECRET_PREFIX' || r.store === 'SECRET_KEY') && key.startsWith(r.pattern)).map((r) => r.id);
/** Registered key families that have no registry row, and registry rows that name no family: both must stay empty (asserted by a test). */
export function registryGaps(): string[] {
  const gaps: string[] = [];
  for (const id of Object.keys(KEY_FAMILIES)) if (!STORAGE_REGISTRY.some((r) => r.id === `FAMILY:${id}`)) gaps.push(`FAMILY_MISSING:${id}`);
  for (const p of GOVERNANCE_ENTITY_PREFIXES) if (!STORAGE_REGISTRY.some((r) => r.pattern === p)) gaps.push(`ENTITY_PREFIX_MISSING:${p}`);
  for (const [k, p] of Object.entries(SECRET_KEY_PREFIXES)) if (!STORAGE_REGISTRY.some((r) => r.pattern === p)) gaps.push(`SECRET_MISSING:${k}`);
  return gaps;
}
