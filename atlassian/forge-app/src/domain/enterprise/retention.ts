/**
 * Retention contracts (R66 item 4; pure, deterministic, no I/O, injected time). Two things live here:
 *
 *  1. RETENTION_POLICY: the retention of each data class SEPARATELY (raw evidence chunks, manifests, governance records, audit events, actor references), tied to
 *     the storage key families and their TTL classes, so a family cannot be added without deciding its class (the family map is a total `Record`).
 *  2. `classifyRetention`: the state of one dataset's evidence from (manifest, chunk presence, hash verification, age, policy):
 *       COMPLETE_EVIDENCE_AVAILABLE      manifest valid, every chunk present, every hash matches.
 *       RAW_EXPIRED_UNDER_POLICY         the raw chunks are gone BECAUSE they passed the raw retention (90 days); the manifest or other retained records remain.
 *       HISTORICAL_METADATA_RETAINED     only retained metadata (decisions, exceptions, remediation, verification, ledger) remains; the manifest itself has passed its class.
 *       UNEXPECTED_MISSING_EVIDENCE      something is missing that the policy says must still exist (an incident, never an expiry).
 *       INTEGRITY_VERIFICATION_FAILED    a stored manifest or chunk does not verify (never explained by expiry, whatever the age).
 *
 * RULES the assessment encodes (tests pin each):
 *  - Retained metadata and decisions are NEVER fresh evidence of CURRENT permissions: `representsCurrentPermissions` is false in every state (even complete
 *    evidence is evidence as of its collection time).
 *  - A run whose chunks expired is not "reconstructable" and not "independently re-verifiable": those claims are true only for COMPLETE_EVIDENCE_AVAILABLE.
 *  - Evidence packs that were already downloaded and are complete stay verifiable: the offline verifier does not read the app's storage and is unchanged
 *    (`downloadedPacksRemainVerifiable` is true in every state and a test pins the verifier file).
 *  - No personal-data retention extension: ACTOR_REFERENCES have no retention of their own; they live and die with the record that carries them and are deleted
 *    with the installation data on request.
 *  - A decision, exception or remediation record may be retained for the audit period while the evidence it cites has expired; the classification of that
 *    evidence is then RAW_EXPIRED_UNDER_POLICY or HISTORICAL_METADATA_RETAINED, and the product wording must say so (RETENTION_STATE_TEXT).
 */
import { fail, parseUtcIso, type Validation } from './canonical';
import { validateChunkManifest, type ChunkManifest, type VerifyResult } from './shardedEvidence';
import { KEY_FAMILIES, MAX_KVS_TTL_DAYS, TTL_CLASSES, type KeyFamilyId } from './storageKeys';

const DAY_MS = 86_400_000;

// ---- policy data -------------------------------------------------------------------------------------------------------------------------------------

import { evidenceRawDays } from './evidenceTtl';
export const RETENTION_CLASSES = ['LICENCE_CACHE', 'RAW_EVIDENCE_CHUNKS', 'MANIFESTS', 'GOVERNANCE_RECORDS', 'AUDIT_EVENTS', 'ACTOR_REFERENCES', 'WORKING_STATE', 'CONTROL_DATA', 'ERASURE_CONTROL'] as const;
export type RetentionClassId = typeof RETENTION_CLASSES[number];

export interface RetentionClassPolicy {
  readonly id: RetentionClassId;
  readonly description: string;
  /** Default retention in days; null = does not expire (control data) or has no retention of its own (actor references). */
  readonly defaultDays: number | null;
  /** Hard ceiling in days (the Forge KVS TTL ceiling is one year). null when `defaultDays` is null. */
  readonly maxDays: number | null;
  /** True when the audit-period setting (<= 365 days) applies to this class; false when the value is fixed. */
  readonly configurableWithinAuditPeriod: boolean;
  /** Storage key families of this class. */
  readonly keyFamilies: readonly KeyFamilyId[];
  readonly personalData: 'NONE' | 'PSEUDONYM_INSIDE_RECORDS';
  /** True only if the class may keep personal data longer than the audit class. Always false. */
  readonly extendsPersonalDataRetention: false;
  readonly deletion: string;
}

const cls = (c: RetentionClassPolicy): RetentionClassPolicy => Object.freeze({ ...c, keyFamilies: Object.freeze([...c.keyFamilies]) });
const DELETE_WITH_INSTALLATION = 'Removed when an administrator runs the deletion tool ("delete all stored evidence"): its enterprise stage covers this family (DELETION_COVERAGE). The receipt lists what remains; not verified on a hosted installation.';

export const RETENTION_POLICY: Readonly<Record<RetentionClassId, RetentionClassPolicy>> = Object.freeze({
  LICENCE_CACHE: cls({ id: 'LICENCE_CACHE', description: 'R76: the licence fallback cache (four entitlement fields, a fetch time and an outcome; no identifier). Short-lived: 1-day storage TTL, 90-minute logical expiry in the adapter. Also the per-minute storage-read budget claim keys (READ_BUDGET: no data, 1-day TTL).', defaultDays: 1, maxDays: 1, configurableWithinAuditPeriod: false,
    keyFamilies: ['LICENCE_CACHE', 'READ_BUDGET'], personalData: 'NONE', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  RAW_EVIDENCE_CHUNKS: cls({ id: 'RAW_EVIDENCE_CHUNKS', description: 'Raw evidence: dataset chunks, collection checkpoints and legacy single-value snapshots.', defaultDays: 90, maxDays: 90, configurableWithinAuditPeriod: false,
    keyFamilies: ['DATASET_CHUNK', 'RUN_CHECKPOINT', 'EXTENDED_DATASET', 'CONFIG_SNAPSHOT', 'IMPORTED_SOURCE'], personalData: 'NONE', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  MANIFESTS: cls({ id: 'MANIFESTS', description: 'Chunk manifests, run manifests, evidence references and the publication job record (the derivation anchor of a run, so it lives as long as the run manifest): the inventory and hashes that outlive the raw chunks.', defaultDays: MAX_KVS_TTL_DAYS, maxDays: MAX_KVS_TTL_DAYS, configurableWithinAuditPeriod: true,
    keyFamilies: ['DATASET_MANIFEST', 'RUN_MANIFEST', 'EVIDENCE_REF', 'JOB_STATE'], personalData: 'NONE', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  GOVERNANCE_RECORDS: cls({ id: 'GOVERNANCE_RECORDS', description: 'Campaigns, review items, templates, decisions, approvals, exceptions, remediation, verification records, policy versions and evaluations, lineage heads, the governance-by-exception ledger (R72).', defaultDays: MAX_KVS_TTL_DAYS, maxDays: MAX_KVS_TTL_DAYS, configurableWithinAuditPeriod: true,
    keyFamilies: ['CAMPAIGN', 'REVIEW_ITEM', 'TEMPLATE', 'DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION', 'POLICY_VERSION', 'POLICY_EVAL', 'LINEAGE_HEAD', 'EXCEPTION_LEDGER', 'REMEDIATION_LINK', 'CAMPAIGN_PRIORITY_INDEX', 'TRANSFORM_CERT', 'WRITE_CHANGE'], personalData: 'PSEUDONYM_INSIDE_RECORDS', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  AUDIT_EVENTS: cls({ id: 'AUDIT_EVENTS', description: 'Audit-period history: run ledger entries, history pages and their index, the reserved entitlement observation, and the persisted audit trail (AUDIT_EVENT: ALSO bounded by a customer-configurable age limit 30-365 days and event cap 1,000-20,000, default 365 / 5,000; its effective retention is COMPUTED and surfaced, never assumed to be the age limit).', defaultDays: MAX_KVS_TTL_DAYS, maxDays: MAX_KVS_TTL_DAYS, configurableWithinAuditPeriod: true,
    keyFamilies: ['SCHEDULE_RUN', 'HISTORY_PAGE', 'HISTORY_INDEX', 'ENTITLEMENT_OBSERVATION', 'AUDIT_EVENT', 'AUDIT_RECORD'], personalData: 'PSEUDONYM_INSIDE_RECORDS', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  ACTOR_REFERENCES: cls({ id: 'ACTOR_REFERENCES', description: 'Opaque actor references (pseudonyms) inside records and audit events. No retention of their own: they are never stored in a key family or index of their own, so they expire with the record that carries them (<= the audit class) and are deleted with the installation data on request. R68 (ID-1): the only family of its own is ACTOR_LINK, the erasable link record (audit-period TTL, erased by delete-all, TTL or the identity erasure path). Retention of personal data is NOT extended beyond the audit class.', defaultDays: MAX_KVS_TTL_DAYS, maxDays: MAX_KVS_TTL_DAYS, configurableWithinAuditPeriod: true,
    keyFamilies: ['ACTOR_LINK'], personalData: 'PSEUDONYM_INSIDE_RECORDS', extendsPersonalDataRetention: false, deletion: 'With the carrying record by TTL; with the installation data on request. A single person cannot be erased without an identity to recompute from (privacy assessment DE-01).' }),
  WORKING_STATE: cls({ id: 'WORKING_STATE', description: 'Collection job records of the collection plane (control data, never evidence) and the LMR-03 alerting working state (in-product inbox, delivery outbox, dead letters; counts and opaque ids only; the outbox and dead letters carry shorter explicit TTLs).', defaultDays: 90, maxDays: 90, configurableWithinAuditPeriod: false,
    keyFamilies: ['JOB_ENTITY', 'ALERTING'], personalData: 'NONE', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  ERASURE_CONTROL: cls({ id: 'ERASURE_CONTROL', description: 'R76 identity-erasure control cell: pending confirmation, the open erasure job (holds the pseudonym being erased until the job is verified and closed) and a count-only tombstone of the last job.', defaultDays: 90, maxDays: 90, configurableWithinAuditPeriod: false,
    keyFamilies: ['ERASURE_JOB'], personalData: 'PSEUDONYM_INSIDE_RECORDS', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
  CONTROL_DATA: cls({ id: 'CONTROL_DATA', description: 'Installation control record and kill-switch flags: never expire (an expiry would re-enable what an administrator disabled).', defaultDays: null, maxDays: null, configurableWithinAuditPeriod: false,
    keyFamilies: ['CONTROL_RECORD'], personalData: 'NONE', extendsPersonalDataRetention: false, deletion: DELETE_WITH_INSTALLATION }),
});

/** Total over the key families: a family added to the registry without a retention class does not compile. */
export const RETENTION_CLASS_OF_FAMILY: Readonly<Record<KeyFamilyId, RetentionClassId>> = Object.freeze({
  DATASET_CHUNK: 'RAW_EVIDENCE_CHUNKS', RUN_CHECKPOINT: 'RAW_EVIDENCE_CHUNKS',
  DATASET_MANIFEST: 'MANIFESTS', RUN_MANIFEST: 'MANIFESTS', EVIDENCE_REF: 'MANIFESTS', JOB_STATE: 'MANIFESTS',
  CAMPAIGN: 'GOVERNANCE_RECORDS', REVIEW_ITEM: 'GOVERNANCE_RECORDS', TEMPLATE: 'GOVERNANCE_RECORDS', DECISION: 'GOVERNANCE_RECORDS', APPROVAL: 'GOVERNANCE_RECORDS', EXCEPTION: 'GOVERNANCE_RECORDS',
  REMEDIATION: 'GOVERNANCE_RECORDS', VERIFICATION: 'GOVERNANCE_RECORDS', POLICY_VERSION: 'GOVERNANCE_RECORDS', POLICY_EVAL: 'GOVERNANCE_RECORDS', LINEAGE_HEAD: 'GOVERNANCE_RECORDS',
  SCHEDULE_RUN: 'AUDIT_EVENTS', HISTORY_PAGE: 'AUDIT_EVENTS', HISTORY_INDEX: 'AUDIT_EVENTS', ENTITLEMENT_OBSERVATION: 'AUDIT_EVENTS', AUDIT_RECORD: 'AUDIT_EVENTS', EXTENDED_DATASET: 'RAW_EVIDENCE_CHUNKS', ALERTING: 'WORKING_STATE', CONFIG_SNAPSHOT: 'RAW_EVIDENCE_CHUNKS', IMPORTED_SOURCE: 'RAW_EVIDENCE_CHUNKS', WRITE_CHANGE: 'GOVERNANCE_RECORDS',
  READ_BUDGET: 'LICENCE_CACHE', JOB_ENTITY: 'WORKING_STATE', CONTROL_RECORD: 'CONTROL_DATA', ACTOR_LINK: 'ACTOR_REFERENCES', TRANSFORM_CERT: 'GOVERNANCE_RECORDS', ERASURE_JOB: 'ERASURE_CONTROL', EXCEPTION_LEDGER: 'GOVERNANCE_RECORDS', REMEDIATION_LINK: 'GOVERNANCE_RECORDS', CAMPAIGN_PRIORITY_INDEX: 'GOVERNANCE_RECORDS', LICENCE_CACHE: 'LICENCE_CACHE', AUDIT_EVENT: 'AUDIT_EVENTS',
});

/** The windows the classifier needs (`runKeys.RetentionPolicy` is the unrelated sweep input). `auditDays` is the configured audit period (<= 365, the KVS TTL ceiling). */
export interface RetentionWindows { readonly rawDays: number; readonly manifestDays: number }

export function resolveRetentionPolicy(auditDays: number = MAX_KVS_TTL_DAYS): Validation<RetentionWindows> {
  const raw = evidenceRawDays();   // R77: the enforced raw-evidence window (default 90)
  if (typeof auditDays !== 'number' || !Number.isInteger(auditDays)) return fail('AUDIT_DAYS_INVALID');
  if (auditDays > MAX_KVS_TTL_DAYS) return fail('AUDIT_DAYS_EXCEEDS_KVS_TTL');
  if (auditDays < raw) return fail('AUDIT_DAYS_BELOW_RAW_RETENTION');
  return { ok: true, value: Object.freeze({ rawDays: raw, manifestDays: auditDays }) };
}

// ---- classification ----------------------------------------------------------------------------------------------------------------------------------

export const RETENTION_STATES = ['COMPLETE_EVIDENCE_AVAILABLE', 'RAW_EXPIRED_UNDER_POLICY', 'HISTORICAL_METADATA_RETAINED', 'UNEXPECTED_MISSING_EVIDENCE', 'INTEGRITY_VERIFICATION_FAILED'] as const;
export type RetentionState = typeof RETENTION_STATES[number];
export type ChunkPresence = 'PRESENT' | 'MISSING';
/** Verification of the PRESENT chunks and the manifest hash. NOT_PERFORMED is refused: a classification needs the verification result. */
export type HashVerification = 'MATCH' | 'MISMATCH' | 'NOT_PERFORMED';

export interface RetentionInput {
  /** The stored manifest as read (re-validated here, including its own hash); null when absent. */
  readonly manifest: unknown | null;
  /** One entry per manifest chunk, in index order; ignored (may be empty) when the manifest is absent. */
  readonly chunkPresence: readonly ChunkPresence[];
  readonly hashVerification: HashVerification;
  readonly nowMs: number;
  readonly policy: RetentionWindows;
  /** True when retained metadata (decision, exception, remediation, verification or ledger records) still cites this evidence. */
  readonly retainedMetadataPresent: boolean;
  /** When the manifest is absent: the UTC time the evidence was created, from a record that cites it (null if unknown). */
  readonly evidenceCreatedAtUtc: string | null;
}

export interface RetentionClaims {
  /** False in EVERY state: evidence, even complete, describes permissions as of its collection time. */
  readonly representsCurrentPermissions: false;
  /** True only for COMPLETE_EVIDENCE_AVAILABLE. */
  readonly independentlyReverifiable: boolean;
  readonly reconstructable: boolean;
  readonly completePackExportable: boolean;
  /** True for the two states where retained records describe evidence that no longer exists in full. */
  readonly historicalMetadataOnly: boolean;
  /** True in every state: the offline verifier reads the pack, not the app's storage, and is unchanged. */
  readonly downloadedPacksRemainVerifiable: true;
}
export interface RetentionAssessment {
  readonly state: RetentionState;
  readonly reasons: readonly string[];
  readonly ageDays: number | null;
  readonly rawExpired: boolean;
  readonly manifestExpired: boolean;
  readonly missingChunkIndexes: readonly number[];
  readonly evidenceAsOfUtc: string | null;
  readonly claims: RetentionClaims;
  readonly text: string;
}

/** The only wording a surface may use for each state. Never states reconstruction, independent re-verification or currency for a non-complete state. */
export const RETENTION_STATE_TEXT: Readonly<Record<RetentionState, string>> = Object.freeze({
  COMPLETE_EVIDENCE_AVAILABLE: 'The collection is stored and its checksums were verified. It covers what the app could read, as of the collection time shown, not as of today.',
  RAW_EXPIRED_UNDER_POLICY: 'The raw evidence passed its 90-day retention and was removed as designed. The inventory and the recorded decisions remain; the underlying raw data cannot be shown or checked again.',
  HISTORICAL_METADATA_RETAINED: 'Only retained records remain (decisions and their history). The evidence they cite has passed its retention period. These records are history, not evidence of current access.',
  UNEXPECTED_MISSING_EVIDENCE: 'Evidence that should still be stored is missing. This is a fault, not an expiry. Collect again and contact support if it persists.',
  INTEGRITY_VERIFICATION_FAILED: 'Stored evidence does not match its recorded hashes. It must not be relied on.',
});

const claimsFor = (state: RetentionState): RetentionClaims => Object.freeze({
  representsCurrentPermissions: false as const,
  independentlyReverifiable: state === 'COMPLETE_EVIDENCE_AVAILABLE', reconstructable: state === 'COMPLETE_EVIDENCE_AVAILABLE', completePackExportable: state === 'COMPLETE_EVIDENCE_AVAILABLE',
  historicalMetadataOnly: state === 'RAW_EXPIRED_UNDER_POLICY' || state === 'HISTORICAL_METADATA_RETAINED', downloadedPacksRemainVerifiable: true as const,
});

function finish(state: RetentionState, reasons: string[], ageDays: number | null, p: RetentionWindows, missing: number[], asOf: string | null): Validation<RetentionAssessment> {
  return {
    ok: true,
    value: Object.freeze({
      state, reasons: Object.freeze([...reasons].sort()), ageDays, rawExpired: ageDays !== null && ageDays >= p.rawDays, manifestExpired: ageDays !== null && ageDays >= p.manifestDays,
      missingChunkIndexes: Object.freeze([...missing]), evidenceAsOfUtc: asOf, claims: claimsFor(state), text: RETENTION_STATE_TEXT[state],
    }),
  };
}

/** Pure classification. Invalid input (a bad policy, a missing verification result, a non-finite clock) is refused with errors, never guessed. */
export function classifyRetention(i: RetentionInput): Validation<RetentionAssessment> {
  if (!i || typeof i !== 'object') return fail('INPUT_INVALID');
  if (typeof i.nowMs !== 'number' || !Number.isFinite(i.nowMs)) return fail('NOW_INVALID');
  const p = i.policy;
  if (!p || !Number.isInteger(p.rawDays) || !Number.isInteger(p.manifestDays) || p.rawDays < 1 || p.manifestDays < p.rawDays || p.manifestDays > MAX_KVS_TTL_DAYS) return fail('POLICY_INVALID');
  if (i.hashVerification !== 'MATCH' && i.hashVerification !== 'MISMATCH') return fail('HASH_VERIFICATION_NOT_PERFORMED');
  if (!Array.isArray(i.chunkPresence) || i.chunkPresence.some((c) => c !== 'PRESENT' && c !== 'MISSING')) return fail('CHUNK_PRESENCE_INVALID');
  if (typeof i.retainedMetadataPresent !== 'boolean') return fail('RETAINED_METADATA_FLAG_INVALID');

  const ageOf = (iso: string | null): number | null => { const t = iso === null ? null : parseUtcIso(iso); return t === null ? null : Math.max(0, Math.floor((i.nowMs - t) / DAY_MS)); };

  // ---- no manifest in storage ----
  if (i.manifest === null || i.manifest === undefined) {
    const age = ageOf(i.evidenceCreatedAtUtc);
    if (age === null) return finish('UNEXPECTED_MISSING_EVIDENCE', ['MANIFEST_ABSENT', 'AGE_UNKNOWN_EXPIRY_NOT_PROVABLE'], null, p, [], null);
    if (age < p.manifestDays) return finish('UNEXPECTED_MISSING_EVIDENCE', ['MANIFEST_ABSENT_WITHIN_RETENTION'], age, p, [], i.evidenceCreatedAtUtc);
    return i.retainedMetadataPresent
      ? finish('HISTORICAL_METADATA_RETAINED', ['MANIFEST_PAST_RETENTION', 'RETAINED_RECORDS_PRESENT'], age, p, [], i.evidenceCreatedAtUtc)
      : finish('RAW_EXPIRED_UNDER_POLICY', ['MANIFEST_PAST_RETENTION', 'NO_RETAINED_RECORDS'], age, p, [], i.evidenceCreatedAtUtc);
  }

  // ---- manifest present: integrity first (never explained by expiry) ----
  const v = validateChunkManifest(i.manifest);
  if (!v.ok) return finish('INTEGRITY_VERIFICATION_FAILED', ['MANIFEST_INVALID', ...v.errors.slice(0, 5)], null, p, [], null);
  const m: ChunkManifest = v.value;
  const age = ageOf(m.createdAtUtc) as number;
  if (i.chunkPresence.length !== 0 && i.chunkPresence.length !== m.chunks.length) return fail('CHUNK_PRESENCE_LENGTH_MISMATCH');
  const presence: readonly ChunkPresence[] = i.chunkPresence.length === 0 ? m.chunks.map(() => 'MISSING' as const) : i.chunkPresence;
  const missing = presence.map((c, idx) => (c === 'MISSING' ? idx : -1)).filter((x) => x >= 0);
  if (i.hashVerification === 'MISMATCH') return finish('INTEGRITY_VERIFICATION_FAILED', ['CHUNK_OR_MANIFEST_HASH_MISMATCH'], age, p, missing, m.createdAtUtc);
  if (missing.length === 0) return finish('COMPLETE_EVIDENCE_AVAILABLE', [], age, p, [], m.createdAtUtc);
  if (age >= p.rawDays) return finish('RAW_EXPIRED_UNDER_POLICY', ['CHUNKS_PAST_RAW_RETENTION'], age, p, missing, m.createdAtUtc);
  return finish('UNEXPECTED_MISSING_EVIDENCE', ['CHUNK_MISSING_WITHIN_RAW_RETENTION'], age, p, missing, m.createdAtUtc);
}

/** Maps the result of `verifyManifest` (shardedEvidence) onto the classifier's presence and verification inputs. INVENTORY_INCOMPLETE is a manifest fault, not an expiry. */
export function retentionInputsFromVerify(v: VerifyResult, chunkCount: number): { chunkPresence: ChunkPresence[]; hashVerification: HashVerification } {
  const missing = new Set(v.missing);
  const presence = Array.from({ length: chunkCount }, (_, i): ChunkPresence => (missing.has(i) ? 'MISSING' : 'PRESENT'));
  return { chunkPresence: presence, hashVerification: v.status === 'HASH_MISMATCH' || v.status === 'INVENTORY_INCOMPLETE' || v.mismatched.length > 0 ? 'MISMATCH' : 'MATCH' };
}

// A policy that contradicts the storage registry fails at load: the class days must match the TTL classes the families are written with.
for (const id of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
  const c = RETENTION_POLICY[RETENTION_CLASS_OF_FAMILY[id]];
  const ttl = KEY_FAMILIES[id].ttlClass;
  const expected = ttl === 'RAW_90D' ? TTL_CLASSES.RAW_90D.value : ttl === 'AUDIT_PERIOD_MAX_365D' ? TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value : ttl === 'SHORT_1D' ? TTL_CLASSES.SHORT_1D.value : null;
  if (c.maxDays !== expected && !(c.id === 'ACTOR_REFERENCES')) throw new Error(`RETENTION_POLICY_CONTRADICTS_TTL_CLASS:${id}`);
  if (!c.keyFamilies.includes(id)) throw new Error(`RETENTION_FAMILY_NOT_LISTED:${id}`);
}
