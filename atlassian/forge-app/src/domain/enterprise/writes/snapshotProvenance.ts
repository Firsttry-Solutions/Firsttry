/**
 * Verified configuration SNAPSHOT provenance (R77, owner directive A): the domain contract that lets a restore (C9) FAIL CLOSED. PURE: no I/O, no clock (the caller supplies `nowMs`), no @forge import.
 *
 * WHAT IS VERIFIED (and what is not). A snapshot record names the installation it belongs to (`tenantScope`), when it was collected, which collection run collected it, and, per dataset, a coverage
 * state and the opaque digest of every object it recorded. The record carries one digest over its canonical content (`digest`). A restore is refused unless ALL of these hold:
 *   missing snapshot | malformed record | person data anywhere in it | another installation's record | stored content that does not hash to its digest | a digest other than the one the plan names |
 *   snapshot id mismatch | no signature, an invalid signature, or a signature from a key outside the trusted set or out of standing | another application or environment | older than the configured maximum age | dated in the future |
 *   a dataset the restore depends on that is not COMPLETE (PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED or not listed) | an object to restore that the snapshot did not record | a descriptor that differs from what was recorded | a dependency that is not recorded in a COMPLETE dataset | a stored payload that is missing, malformed or does not hash to its sealed digest.
 * A digest proves INTEGRITY of the stored record against the digest the (hash-bound, approved) plan names; it does not by itself prove WHO produced the record. Origin is proven only by a signature checked against a
 * trusted fingerprint obtained independently (signingPurpose.ts: 'config-snapshot-v1', the existing Ed25519 purpose-separated model; no new scheme). On the restore path a snapshot with no signature, or with a signature from a key outside the trusted set, is REFUSED (the evidence of an accepted restore snapshot always says SIGNED_TRUSTED); nothing more than integrity and signer standing is claimed.
 * The sealed header records per-object digests: `descriptorDigestOf(tenantScope, ref, change)`; the descriptors themselves (configuration ids only) are stored as separate payloads. A restore plan carries its own descriptors; they must hash to the recorded digests.
 * Reuse: canonical JSON + sha256 (canonical.ts), tenant scope digest (auditEvent.ts), coverage vocabulary (inventory/extendedDatasets.ts), person-identifier heuristic (actorRef.ts), purpose signing (signingPurpose.ts),
 * retention ceiling (retention.ts RAW_EVIDENCE_CHUNKS: a snapshot is raw evidence and cannot be kept longer than raw evidence).
 * OWNER DECISIONS (settled): operational RESTORATION requires a VALID SIGNATURE from an independently trusted key: there is no setting that makes a signature optional on the restore path. The payload that is signed (the digest)
 * covers tenant scope, APPLICATION and ENVIRONMENT; the key must be in the trusted fingerprint set AND in the key history (the signing-keys model: keyStanding VERIFIED / KEY_LATER_REVOKED / KEY_REVOKED / KEY_UNKNOWN_IN_HISTORY,
 * activation, retirement = rotation, revocation), carry the same environment label, and have been active when the snapshot was collected. An UNSIGNED snapshot supports only read-only COMPARISON, labelled
 * `UNSIGNED_COMPARISON_ONLY` (`compareSnapshotToLive`), never restoration. Key rotation: during an overlap both fingerprints stay in the trusted set; a snapshot signed by a retired key before its retirement stays valid while its
 * fingerprint is trusted; a key retired or revoked before the snapshot time, or outside the trusted set, is refused. No production signing key is used anywhere in this repository's tests (synthetic seeds only).
 * AGE: the default maximum age of a restoration snapshot is 24 hours (configurable, 1 minute to the 90-day raw-evidence ceiling) and it is NOT backup retention. Independently, a snapshot older than the hard cap (7 days) is refused by this
 * path whatever the policy says (`SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY`): older legitimate backups go only through the separate historical-recovery workflow (historicalRecovery.ts), never by raising the maximum age.
 * PAYLOADS: a digest-only record is NOT a backup. The store keeps one authorised configuration DESCRIPTOR per object; `loadAndVerifySnapshot` fetches every required payload, re-hashes it against the sealed per-object digest and refuses a missing,
 * altered or person-data payload. Collection: snapshotCollector.ts; durable store adapter: src/infra/enterprise/configSnapshotStore.ts (flag default OFF).
 */
import { canonicalJson, isJsonSafe, parseUtcIso, sha256Hex, visitStrings } from '../canonical';
import { platformWrites } from '../../../shared/writeAdapter';
import { containsDirectIdentifier } from '../actorRef';
import { scopeDigestOf } from '../auditEvent';
import type { CoverageState } from '../inventory/extendedDatasets';
import { RETENTION_POLICY } from '../retention';
import { signWithPurpose, verifyWithPurpose, type PurposeSignature, type PurposeVerdict } from '../signingPurpose';
import { keyStanding, type KeyHistoryEntry, type KeyStanding } from '../reporting/packCoverage';
import { validateKeyHistory, KEY_HISTORY_SCHEMA } from '../keyHistory';
import { SIGNING_ENVIRONMENTS, type SigningEnvironment } from '../signingEnvironment';
import type { PortOutcome } from './writePort';

export const SNAPSHOT_SCHEMA = 'ft.configSnapshot@1' as const;
export const SNAPSHOT_COLLECTOR_KIND = 'FIRSTTRY_COLLECTION_RUN' as const;
export const SNAPSHOT_SIGNING_PURPOSE = 'config-snapshot-v1' as const;
export const SNAPSHOT_DIGEST_DOMAIN = 'ft-config-snapshot:v1\n' as const;
export const SNAPSHOT_COVERAGE_STATES: readonly CoverageState[] = Object.freeze(['COMPLETE', 'PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const);
/** The ceiling of the configured maximum age: the raw-evidence retention class (a snapshot is raw evidence). */
export const SNAPSHOT_MAX_AGE_CEILING_MS = (RETENTION_POLICY.RAW_EVIDENCE_CHUNKS.maxDays as number) * 86_400_000;
export const SNAPSHOT_MIN_AGE_MS = 60_000;
/** Default maximum age of a snapshot a restore may use: 24 hours. Snapshot age is not backup retention. */
export const DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS = 86_400_000;
/** Hard cap of the normal restore path: older snapshots need the separate historical-recovery workflow, whatever the policy. */
export const RESTORE_HARD_AGE_CAP_MS = 7 * 86_400_000;
export const SNAPSHOT_APPLICATION = platformWrites.snapshotApplication;
/** A collected-at later than now by more than this is a forged or mis-clocked record. */
export const SNAPSHOT_FUTURE_SKEW_MS = 300_000;
export const SNAPSHOT_MAX_DATASETS = 20;
export const SNAPSHOT_MAX_OBJECTS_PER_DATASET = 2000;

const HEX64 = /^[0-9a-f]{64}$/; const SNAP_ID = /^snap_[0-9a-f]{8,64}$/; const DATASET_ID = /^[A-Za-z][A-Za-z0-9_]{0,39}$/; const REF = /^[A-Za-z0-9:_.\-/]{1,120}$/; const RUN_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
/** Key names that denote a person; refused wherever they appear (the shape is closed, so this is defence in depth and gives the precise refusal code). */
const PERSON_KEY = /account.?id|e-?mail|display.?name|user.?name|user.?key|member|owner|assignee|reporter/i;

export interface SnapshotObject { readonly ref: string; readonly descriptorDigest: string; /** refs of recorded objects this one needs (a role actor needs its role, a grant its scheme); every one must be recorded in a COMPLETE dataset */ readonly dependsOn: readonly string[] }
export interface SnapshotRef { readonly ref: string; readonly descriptorDigest: string }
export interface SnapshotDataset { readonly datasetId: string; readonly coverage: CoverageState; readonly objectCount: number; readonly objects: readonly SnapshotObject[] }
/** Sealed reference to the snapshot's chunked payload set (snapshotPayloadChunks.ts): the manifest digest is part of the signed header digest, so the payload set is bound to the signature. */
export interface SnapshotPayloadManifestRef { readonly digest: string; readonly objectCount: number; readonly chunkCount: number; readonly totalBytes: number }
export interface SnapshotCollector { readonly kind: typeof SNAPSHOT_COLLECTOR_KIND; readonly runId: string }
export interface SnapshotBody {
  readonly schema: typeof SNAPSHOT_SCHEMA; readonly snapshotId: string; readonly tenantScope: string; readonly application: typeof SNAPSHOT_APPLICATION; readonly environment: SigningEnvironment; readonly collectedAtUtc: string; readonly collector: SnapshotCollector;
  readonly containsPersonData: boolean; readonly datasets: readonly SnapshotDataset[];
  /** Optional only for records produced before the chunked payload store; every record the collector writes carries it. A record without it has no stored payload set and is never restorable from the store adapter. */
  readonly payloadManifest?: SnapshotPayloadManifestRef;
}
export interface SnapshotRecord extends SnapshotBody { readonly digest: string; readonly signature?: PurposeSignature }

/** Read-only domain port of the snapshot store. The adapter (not implemented) must look up by `scope` (the tenant scope digest); the verifier re-checks the scope in the record, so a store that ignores it still cannot leak. NOT_FOUND = no such snapshot. */
export interface SnapshotStorePort {
  get(scope: string, snapshotId: string): Promise<PortOutcome<unknown>>;
  /** The stored descriptor of one recorded object: `{ ref, descriptor }`. Verified against the sealed per-object digest by the caller. */
  getPayload(scope: string, snapshotId: string, ref: string): Promise<PortOutcome<unknown>>;
}
/** Restore policy. There is no signature-optional setting: a restore always requires a valid signature from a trusted, in-standing key of this environment. */
export interface SnapshotPolicy { readonly maxAgeMs?: number; readonly trustedFingerprints: readonly string[]; readonly keyHistory: readonly KeyHistoryEntry[]; readonly environment: SigningEnvironment }
export interface ResolvedSnapshotPolicy { readonly maxAgeMs: number; readonly trustedFingerprints: readonly string[]; readonly keyHistory: readonly KeyHistoryEntry[]; readonly environment: SigningEnvironment }
/** What a restore needs from a snapshot: per dataset, the objects it will re-create with the digest of the descriptor the plan carries. */
export interface SnapshotRequirement { readonly datasetId: string; readonly objects: readonly SnapshotRef[] }

export const snapshotDigestOf = (body: SnapshotBody): string => sha256Hex(SNAPSHOT_DIGEST_DOMAIN + canonicalJson(body));
export const descriptorDigestOf = (tenantScope: string, ref: string, change: unknown): string => sha256Hex(`ft-snapshot-descriptor:v1\n${tenantScope}\n${ref}\n${canonicalJson(change)}`);
/** Short, stable key part of a ref (the store never puts a ref itself into a storage key). */
export const refKeyDigestOf = (ref: string): string => sha256Hex(`ft-snapshot-ref:v1\n${ref}`).slice(0, 32);

export interface SealInput { readonly tenantId: string; readonly environment: SigningEnvironment; readonly snapshotId: string; readonly collectedAtUtc: string; readonly runId: string; readonly datasets: readonly SnapshotDataset[]; readonly payloadManifest?: SnapshotPayloadManifestRef }
/** What the collector calls once it has a dataset list. Refuses anything the verifier would refuse for shape or person data; never stores descriptors (they travel as separate payloads). `sign` is an injected signer (the seed never enters this module's callers' data). */
export function sealSnapshot(i: SealInput, sign?: { readonly seedHex: string; readonly generation: number }): { ok: true; record: SnapshotRecord } | { ok: false; code: string } {
  const body: SnapshotBody = { schema: SNAPSHOT_SCHEMA, snapshotId: i.snapshotId, tenantScope: scopeDigestOf(i.tenantId), application: SNAPSHOT_APPLICATION, environment: i.environment, collectedAtUtc: i.collectedAtUtc, collector: { kind: SNAPSHOT_COLLECTOR_KIND, runId: i.runId }, containsPersonData: false, datasets: i.datasets, ...(i.payloadManifest === undefined ? {} : { payloadManifest: i.payloadManifest }) };
  if (!isJsonSafe(body)) return { ok: false, code: 'SNAPSHOT_MALFORMED' };
  if (personDataIn(body)) return { ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' };
  const digest = snapshotDigestOf(body); const record: SnapshotRecord = { ...body, digest };
  const parsed = parseRecord(record); if ('code' in parsed) return { ok: false, code: parsed.code };
  if (!sign) return { ok: true, record };
  return { ok: true, record: { ...record, signature: signWithPurpose(SNAPSHOT_SIGNING_PURPOSE, { formatVersion: SNAPSHOT_SIGNATURE_FORMAT_V2, scopeDigest: body.tenantScope, contentDigest: digest, generation: sign.generation }, sign.seedHex, sign.generation) } };
}

/** Signature formats of 'config-snapshot-v1'. v1 (legacy): signed bytes do NOT cover the key generation, so the `generation` label is UNAUTHENTICATED. v2: the generation is inside the signed bytes. Old v1 signatures are never reinterpreted as v2. */
export const SNAPSHOT_SIGNATURE_FORMAT_V1 = 1; export const SNAPSHOT_SIGNATURE_FORMAT_V2 = 2;
export type SnapshotSignatureFormat = 'V2_GENERATION_AUTHENTICATED' | 'V1_LEGACY_GENERATION_UNAUTHENTICATED';
/** The single verification path for a snapshot signature (restore and comparison). Tries v2 (generation inside the signed bytes) first; only a v2 failure of kind SIGNATURE_INVALID falls back to the legacy v1 bytes, and a v1 success is reported as generation UNAUTHENTICATED. */
export function verifySnapshotSignature(r: SnapshotRecord, trustedFingerprints: readonly string[]): { v: PurposeVerdict; fmt: SnapshotSignatureFormat } {
  const sig = r.signature as PurposeSignature; const opts = { trustedFingerprints };
  const v2 = verifyWithPurpose(SNAPSHOT_SIGNING_PURPOSE, { formatVersion: SNAPSHOT_SIGNATURE_FORMAT_V2, scopeDigest: r.tenantScope, contentDigest: r.digest, generation: sig.generation }, sig, opts);
  if (!('code' in v2) || v2.code !== 'SIGNATURE_INVALID') return { v: v2, fmt: 'V2_GENERATION_AUTHENTICATED' };
  const v1 = verifyWithPurpose(SNAPSHOT_SIGNING_PURPOSE, { formatVersion: SNAPSHOT_SIGNATURE_FORMAT_V1, scopeDigest: r.tenantScope, contentDigest: r.digest }, sig, opts);
  return 'code' in v1 ? { v: v2, fmt: 'V2_GENERATION_AUTHENTICATED' } : { v: v1, fmt: 'V1_LEGACY_GENERATION_UNAUTHENTICATED' };
}
export type ProvenanceRefusal = { readonly ok: false; readonly code: string; readonly detail?: string };
export interface ProvenanceEvidence {
  readonly snapshotId: string; readonly digest: string; readonly collectedAtUtc: string; readonly runId: string; readonly coverage: Readonly<Record<string, CoverageState>>;
  readonly provenance: 'SIGNED_TRUSTED'; readonly signature: 'VALID_TRUSTED_KEY'; readonly signerKeyId: string; readonly signatureFormat: SnapshotSignatureFormat; readonly generationAuthenticated: boolean; readonly keyStanding: KeyStanding; readonly environment: SigningEnvironment; readonly application: typeof SNAPSHOT_APPLICATION; readonly objectsMatched: number;
}
export type ProvenanceVerdict = { readonly ok: true; readonly evidence: ProvenanceEvidence } | ProvenanceRefusal;

const personDataIn = (v: unknown): boolean => { let hit = false; visitStrings(v, (s) => { if (containsDirectIdentifier(s) || PERSON_KEY.test(s)) hit = true; }); return hit; };
export const snapshotPersonDataIn = personDataIn;
const refuse = (code: string, detail?: string): ProvenanceRefusal => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

type Parsed = { ok: true; rec: SnapshotRecord } | ProvenanceRefusal;
const ONLY = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k)) && keys.every((k) => k === 'signature' || k === 'payloadManifest' || k in o);
export function parseRecord(raw: unknown): Parsed {
  const bad = (d: string): Parsed => refuse('SNAPSHOT_MALFORMED', d);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !isJsonSafe(raw)) return bad('NOT_A_RECORD');
  const o = raw as Record<string, unknown>;
  if (!ONLY(o, ['schema', 'snapshotId', 'tenantScope', 'application', 'environment', 'collectedAtUtc', 'collector', 'containsPersonData', 'datasets', 'digest', 'signature', 'payloadManifest'])) return bad('FIELDS');
  if (o.schema !== SNAPSHOT_SCHEMA) return bad('SCHEMA');
  if (o.application !== SNAPSHOT_APPLICATION) return bad('APPLICATION');
  if (typeof o.environment !== 'string' || !(SIGNING_ENVIRONMENTS as readonly string[]).includes(o.environment)) return bad('ENVIRONMENT');
  if (typeof o.snapshotId !== 'string' || !SNAP_ID.test(o.snapshotId)) return bad('SNAPSHOT_ID');
  if (typeof o.tenantScope !== 'string' || !HEX64.test(o.tenantScope)) return bad('TENANT_SCOPE');
  if (typeof o.digest !== 'string' || !HEX64.test(o.digest)) return bad('DIGEST');
  if (parseUtcIso(o.collectedAtUtc) === null) return bad('COLLECTED_AT');
  const c = o.collector as Record<string, unknown> | null;
  if (typeof c !== 'object' || c === null || Array.isArray(c) || Object.keys(c).some((k) => k !== 'kind' && k !== 'runId') || c.kind !== SNAPSHOT_COLLECTOR_KIND || typeof c.runId !== 'string' || !RUN_ID.test(c.runId)) return bad('COLLECTOR');
  if (typeof o.containsPersonData !== 'boolean') return bad('PERSON_DATA_FLAG');
  if (!Array.isArray(o.datasets) || o.datasets.length === 0 || o.datasets.length > SNAPSHOT_MAX_DATASETS) return bad('DATASETS');
  const seen = new Set<string>();
  for (const d of o.datasets as unknown[]) {
    const x = d as Record<string, unknown> | null;
    if (typeof x !== 'object' || x === null || Array.isArray(x) || Object.keys(x).some((k) => !['datasetId', 'coverage', 'objectCount', 'objects'].includes(k))) return bad('DATASET_SHAPE');
    if (typeof x.datasetId !== 'string' || !DATASET_ID.test(x.datasetId) || seen.has(x.datasetId)) return bad('DATASET_ID');
    seen.add(x.datasetId);
    if (typeof x.coverage !== 'string' || !(SNAPSHOT_COVERAGE_STATES as readonly string[]).includes(x.coverage)) return bad('COVERAGE_STATE');
    if (!Number.isSafeInteger(x.objectCount) || (x.objectCount as number) < 0 || !Array.isArray(x.objects) || x.objects.length > SNAPSHOT_MAX_OBJECTS_PER_DATASET) return bad('OBJECTS');
    const refs = new Set<string>();
    for (const ob of x.objects as unknown[]) {
      const y = ob as Record<string, unknown> | null;
      if (typeof y !== 'object' || y === null || Array.isArray(y) || Object.keys(y).some((k) => k !== 'ref' && k !== 'descriptorDigest' && k !== 'dependsOn') || typeof y.ref !== 'string' || !REF.test(y.ref) || refs.has(y.ref) || typeof y.descriptorDigest !== 'string' || !HEX64.test(y.descriptorDigest)) return bad('OBJECT_SHAPE');
      if (!Array.isArray(y.dependsOn) || y.dependsOn.length > 10 || y.dependsOn.some((r) => typeof r !== 'string' || !REF.test(r))) return bad('DEPENDS_ON');
      refs.add(y.ref);
    }
    // A dataset claiming COMPLETE must list exactly the objects it counts: a complete-looking dataset with missing objects is inconsistent, never accepted.
    if (x.coverage === 'COMPLETE' && x.objectCount !== x.objects.length) return bad('COMPLETE_COUNT_MISMATCH');
  }
  if (o.payloadManifest !== undefined) {
    const pm = o.payloadManifest as Record<string, unknown> | null;
    if (typeof pm !== 'object' || pm === null || Array.isArray(pm) || Object.keys(pm).length !== 4 || typeof pm.digest !== 'string' || !HEX64.test(pm.digest) || !Number.isSafeInteger(pm.objectCount) || (pm.objectCount as number) < 0 || !Number.isSafeInteger(pm.chunkCount) || (pm.chunkCount as number) < 0 || !Number.isSafeInteger(pm.totalBytes) || (pm.totalBytes as number) < 0) return bad('PAYLOAD_MANIFEST');
  }
  if (o.signature !== undefined && (typeof o.signature !== 'object' || o.signature === null || Array.isArray(o.signature))) return bad('SIGNATURE_SHAPE');
  return { ok: true, rec: o as unknown as SnapshotRecord };
}

/** Normalises and validates the restore policy. Returns null (every restore refused) unless a trusted fingerprint set, a valid key history and the environment label are configured. */
export function validateSnapshotPolicy(p: unknown): ResolvedSnapshotPolicy | null {
  const x = p as Partial<SnapshotPolicy> | null;
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const maxAgeMs = x.maxAgeMs === undefined ? DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS : x.maxAgeMs;
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < SNAPSHOT_MIN_AGE_MS || maxAgeMs > SNAPSHOT_MAX_AGE_CEILING_MS) return null;
  if (!Array.isArray(x.trustedFingerprints) || x.trustedFingerprints.length === 0 || x.trustedFingerprints.some((f) => typeof f !== 'string')) return null;   // a signature is meaningless without an independently obtained fingerprint
  if (typeof x.environment !== 'string' || !(SIGNING_ENVIRONMENTS as readonly string[]).includes(x.environment)) return null;
  if (!Array.isArray(x.keyHistory) || x.keyHistory.length === 0) return null;
  if (!validateKeyHistory({ schema: KEY_HISTORY_SCHEMA, version: 0, keys: x.keyHistory }).ok) return null;
  return { maxAgeMs, trustedFingerprints: [...x.trustedFingerprints], keyHistory: x.keyHistory, environment: x.environment as SigningEnvironment };
}

export interface VerifyInput {
  readonly record: unknown; readonly tenantId: string; readonly snapshotId: string; readonly snapshotDigest: string; readonly nowMs: number; readonly policy: SnapshotPolicy; readonly requirements: readonly SnapshotRequirement[];
}
export interface Ctx { readonly i: VerifyInput; readonly policy: ResolvedSnapshotPolicy; rec: SnapshotRecord | null; sig: 'ABSENT' | 'VALID_TRUSTED_KEY'; signerKeyId: string | null; sigFormat: SnapshotSignatureFormat | null; standing: KeyStanding | null; matched: number }
export interface Check { readonly id: string; readonly run: (c: Ctx) => ProvenanceRefusal | null }
const R = (c: Ctx): SnapshotRecord => c.rec as SnapshotRecord;
const dsOf = (c: Ctx, id: string) => R(c).datasets.find((x) => x.datasetId === id);
const ageOf = (c: Ctx): number => c.i.nowMs - (parseUtcIso(R(c).collectedAtUtc) as number);

export const CHECK_PERSON_DATA: Check = { id: 'PERSON_DATA', run: (c) => (personDataIn(c.i.record) || (typeof c.i.record === 'object' && c.i.record !== null && (c.i.record as { containsPersonData?: unknown }).containsPersonData === true) ? refuse('SNAPSHOT_CONTAINS_PERSON_DATA') : null) };
export const CHECK_TENANT: Check = { id: 'TENANT_BINDING', run: (c) => (R(c).tenantScope !== scopeDigestOf(c.i.tenantId) ? refuse('SNAPSHOT_CROSS_TENANT') : null) };
export const CHECK_BINDING: Check = { id: 'ENVIRONMENT_BINDING', run: (c) => (R(c).application !== SNAPSHOT_APPLICATION ? refuse('SNAPSHOT_APPLICATION_MISMATCH') : R(c).environment !== c.policy.environment ? refuse('SNAPSHOT_ENVIRONMENT_MISMATCH', `${R(c).environment}_NOT_${c.policy.environment}`) : null) };
export const CHECK_DIGEST_CONTENT: Check = { id: 'DIGEST_CONTENT', run: (c) => { const { digest, signature, ...body } = R(c); void signature; return snapshotDigestOf(body as SnapshotBody) !== digest ? refuse('SNAPSHOT_DIGEST_MISMATCH', 'STORED_CONTENT') : null; } };
export const CHECK_DIGEST_PLANNED: Check = { id: 'DIGEST_AS_PLANNED', run: (c) => (R(c).digest !== c.i.snapshotDigest ? refuse('SNAPSHOT_DIGEST_MISMATCH', 'NOT_THE_PLANNED_DIGEST') : null) };
export const CHECK_SNAPSHOT_ID: Check = { id: 'SNAPSHOT_ID', run: (c) => (R(c).snapshotId !== c.i.snapshotId ? refuse('SNAPSHOT_ID_MISMATCH') : null) };
export const CHECK_SIGNATURE: Check = { id: 'SIGNATURE', run: (c) => {
  const r = R(c);
  if (r.signature === undefined) return refuse('SNAPSHOT_SIGNATURE_REQUIRED');   // unsigned snapshots are comparison-only (compareSnapshotToLive), never restorable
  const { v, fmt } = verifySnapshotSignature(r, c.policy.trustedFingerprints);
  if ('code' in v) return refuse(v.code === 'KEY_FINGERPRINT_NOT_TRUSTED' ? 'SNAPSHOT_SIGNER_UNTRUSTED' : 'SNAPSHOT_SIGNATURE_INVALID', v.code);
  if (v.provenance !== 'VERIFIED') return refuse('SNAPSHOT_SIGNER_UNTRUSTED', 'NO_TRUSTED_FINGERPRINT');
  c.sig = 'VALID_TRUSTED_KEY'; c.signerKeyId = v.keyId; c.sigFormat = fmt; return null;
} };
/** `allowLaterRevoked` is false on the restore path (fail closed: a key that was revoked AFTER the snapshot time is no longer trusted for restoration, SNAPSHOT_KEY_LATER_REVOKED) and true only on the historical-recovery path, which has its own fresh approval. */
export const makeKeyStandingCheck = (allowLaterRevoked: boolean): Check => ({ id: 'KEY_STANDING', run: (c) => {
  const r = R(c); const keyId = c.signerKeyId; if (r.signature === undefined || keyId === null) return refuse('SNAPSHOT_KEY_UNKNOWN', 'NO_VERIFIED_SIGNER');   // defence in depth: reached only if the signature check was bypassed
  const e = c.policy.keyHistory.find((h) => h.keyId === keyId);
  if (!e || e.fingerprint !== r.signature.fingerprint) return refuse('SNAPSHOT_KEY_UNKNOWN');
  const st = keyStanding(keyId, r.collectedAtUtc, c.policy.keyHistory);
  if (st.standing === 'KEY_REVOKED') return refuse('SNAPSHOT_KEY_REVOKED', st.revokedAtUtc ?? undefined);
  if (st.standing === 'KEY_UNKNOWN_IN_HISTORY') return refuse('SNAPSHOT_KEY_UNKNOWN');
  if (st.standing === 'VERIFIED_BUT_KEY_LATER_REVOKED' && !allowLaterRevoked) return refuse('SNAPSHOT_KEY_LATER_REVOKED', st.revokedAtUtc ?? undefined);
  if (e.environment !== r.environment) return refuse('SNAPSHOT_KEY_ENVIRONMENT_MISMATCH');
  const at = parseUtcIso(r.collectedAtUtc) as number;
  if (at < Date.parse(e.activatedAtUtc)) return refuse('SNAPSHOT_KEY_NOT_YET_ACTIVE');
  if (e.retiredAtUtc !== null && at > Date.parse(e.retiredAtUtc)) return refuse('SNAPSHOT_KEY_RETIRED_BEFORE_SNAPSHOT');
  c.standing = st.standing; return null;
} });
export const CHECK_KEY_STANDING: Check = makeKeyStandingCheck(false);

export const CHECK_MAX_AGE: Check = { id: 'MAX_AGE', run: (c) => {
  const age = ageOf(c); if (age <= Math.min(c.policy.maxAgeMs, RESTORE_HARD_AGE_CAP_MS)) return null;
  return age > RESTORE_HARD_AGE_CAP_MS ? refuse('SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY', `AGE_MS_${age}`) : refuse('SNAPSHOT_TOO_OLD', `AGE_MS_${age}`);
} };
export const CHECK_NOT_FUTURE: Check = { id: 'NOT_FUTURE', run: (c) => ((parseUtcIso(R(c).collectedAtUtc) as number) - c.i.nowMs > SNAPSHOT_FUTURE_SKEW_MS ? refuse('SNAPSHOT_FROM_FUTURE') : null) };
export const CHECK_COVERAGE: Check = { id: 'COVERAGE_COMPLETE', run: (c) => {
  for (const q of c.i.requirements) { const d = dsOf(c, q.datasetId); const st = d ? d.coverage : 'NOT_LISTED'; if (st !== 'COMPLETE') return refuse('SNAPSHOT_COVERAGE_INCOMPLETE', `${q.datasetId}:${st}`); }
  return null;
} };
export const CHECK_OBJECT_RECORDED: Check = { id: 'OBJECT_RECORDED', run: (c) => {
  for (const q of c.i.requirements) { const d = dsOf(c, q.datasetId)!; for (const ob of q.objects) if (!d.objects.some((x) => x.ref === ob.ref)) return refuse('SNAPSHOT_OBJECT_NOT_RECORDED', ob.ref); }
  return null;
} };
export const CHECK_DESCRIPTOR: Check = { id: 'DESCRIPTOR_MATCH', run: (c) => {
  for (const q of c.i.requirements) { const d = dsOf(c, q.datasetId)!; for (const ob of q.objects) { const rec = d.objects.find((x) => x.ref === ob.ref); if (!rec || rec.descriptorDigest !== ob.descriptorDigest) return refuse('SNAPSHOT_DESCRIPTOR_MISMATCH', ob.ref); c.matched += 1; } }
  return null;
} };
export const CHECK_DEPENDENCIES: Check = { id: 'DEPENDENCIES_RECORDED', run: (c) => {
  for (const q of c.i.requirements) { const d = dsOf(c, q.datasetId)!; for (const ob of q.objects) for (const dep of d.objects.find((x) => x.ref === ob.ref)!.dependsOn) {
    const home = R(c).datasets.find((x) => x.objects.some((o) => o.ref === dep));
    if (!home || home.coverage !== 'COMPLETE') return refuse('SNAPSHOT_DEPENDENCY_MISSING', `${ob.ref}->${dep}`);
  } }
  return null;
} };

/** Ordered checks of the RESTORE path. The ids are public so the mutation suite can remove each one and prove the hostile corpus notices. PARSE is structural and runs first, always. */
export const SNAPSHOT_CHECKS: readonly Check[] = Object.freeze([CHECK_PERSON_DATA, CHECK_TENANT, CHECK_BINDING, CHECK_DIGEST_CONTENT, CHECK_DIGEST_PLANNED, CHECK_SNAPSHOT_ID, CHECK_SIGNATURE, CHECK_KEY_STANDING, CHECK_MAX_AGE, CHECK_NOT_FUTURE, CHECK_COVERAGE, CHECK_OBJECT_RECORDED, CHECK_DESCRIPTOR, CHECK_DEPENDENCIES]);

/** Builder used by the production verifier and by the mutation suite. Production code must call `verifySnapshotProvenance` (a static test pins that). */
export function buildSnapshotVerifier(checks: readonly Check[]) {
  return function verify(i: VerifyInput): ProvenanceVerdict {
    const policy = validateSnapshotPolicy(i?.policy); if (policy === null) return refuse('SNAPSHOT_POLICY_INVALID');
    if (i.record === null || i.record === undefined) return refuse('SNAPSHOT_NOT_FOUND');
    const ctx: Ctx = { i, policy, rec: null, sig: 'ABSENT', signerKeyId: null, sigFormat: null, standing: null, matched: 0 };
    const early = checks.find((k) => k.id === 'PERSON_DATA'); if (early) { const r = early.run(ctx); if (r) return r; }   // before PARSE so a person-named key gets its precise code
    const parsed = parseRecord(i.record); if ('code' in parsed) return parsed;
    ctx.rec = parsed.rec;
    for (const k of checks) { if (k.id === 'PERSON_DATA') continue; const r = k.run(ctx); if (r) return r; }
    const rec = parsed.rec;
    return { ok: true, evidence: { snapshotId: rec.snapshotId, digest: rec.digest, collectedAtUtc: rec.collectedAtUtc, runId: rec.collector.runId, coverage: Object.freeze(Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.coverage]))),
      provenance: 'SIGNED_TRUSTED', signature: 'VALID_TRUSTED_KEY', signerKeyId: ctx.signerKeyId as string, signatureFormat: ctx.sigFormat as SnapshotSignatureFormat, generationAuthenticated: ctx.sigFormat === 'V2_GENERATION_AUTHENTICATED', keyStanding: ctx.standing as KeyStanding, environment: rec.environment, application: rec.application, objectsMatched: ctx.matched } };
  };
}
export const verifySnapshotProvenance = buildSnapshotVerifier(SNAPSHOT_CHECKS);

type StoreOut = { ok: true; header: unknown } | ProvenanceRefusal;
async function fetchHeader(store: SnapshotStorePort, tenantId: string, snapshotId: string): Promise<StoreOut> {
  let out: PortOutcome<unknown>;
  try { out = await store.get(scopeDigestOf(tenantId), snapshotId); } catch { return refuse('SNAPSHOT_STORE_UNAVAILABLE'); }
  if (out.status === 'NOT_FOUND') return refuse('SNAPSHOT_NOT_FOUND');
  if (out.status !== 'OK') return refuse('SNAPSHOT_STORE_UNAVAILABLE', out.status);
  return { ok: true, header: out.value };
}
/** Stored payload of one object: `{ ref, descriptor }`; its descriptor must hash to the sealed per-object digest and must not hold person data. A digest-only record is not a backup: a missing payload refuses. */
export async function verifyPayloads(store: SnapshotStorePort, tenantId: string, rec: SnapshotRecord, requirements: readonly SnapshotRequirement[]): Promise<ProvenanceRefusal | null> {
  const scope = scopeDigestOf(tenantId);
  for (const q of requirements) for (const ob of q.objects) {
    let out: PortOutcome<unknown>;
    try { out = await store.getPayload(scope, rec.snapshotId, ob.ref); } catch { return refuse('SNAPSHOT_STORE_UNAVAILABLE'); }
    if (out.status === 'NOT_FOUND') return refuse('SNAPSHOT_PAYLOAD_MISSING', ob.ref);
    if (out.status === 'ERROR' && typeof out.detail === 'string' && /^SNAPSHOT_[A-Z_]{3,60}$/.test(out.detail)) return refuse(out.detail, ob.ref);   // a typed integrity failure of the payload store (chunk altered, truncated, manifest not the sealed one, ...)
    if (out.status !== 'OK') return refuse('SNAPSHOT_STORE_UNAVAILABLE', out.status);
    const v = out.value as { ref?: unknown; descriptor?: unknown } | null;
    if (v === null || v === undefined) return refuse('SNAPSHOT_PAYLOAD_MISSING', ob.ref);
    if (typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'ref' && k !== 'descriptor') || v.ref !== ob.ref || v.descriptor === undefined || !isJsonSafe(v)) return refuse('SNAPSHOT_PAYLOAD_MALFORMED', ob.ref);
    if (personDataIn(v)) return refuse('SNAPSHOT_CONTAINS_PERSON_DATA', 'PAYLOAD');
    const sealed = rec.datasets.flatMap((d) => d.objects).find((o) => o.ref === ob.ref);
    if (!sealed || descriptorDigestOf(rec.tenantScope, ob.ref, v.descriptor) !== sealed.descriptorDigest || sealed.descriptorDigest !== ob.descriptorDigest) return refuse('SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', ob.ref);
  }
  return null;
}

/** Fetch + verify header, then fetch + verify every required payload. A store failure is a refusal (never "assume fine"): the restore cannot proceed on a snapshot it could not read in full. */
export async function loadAndVerifySnapshot(store: SnapshotStorePort, i: Omit<VerifyInput, 'record'>): Promise<ProvenanceVerdict> {
  if (validateSnapshotPolicy(i.policy) === null) return refuse('SNAPSHOT_POLICY_INVALID');
  const h = await fetchHeader(store, i.tenantId, i.snapshotId); if ('code' in h) return h;
  const v = verifySnapshotProvenance({ ...i, record: h.header }); if ('code' in v) return v;
  const bad = await verifyPayloads(store, i.tenantId, h.header as SnapshotRecord, i.requirements); if (bad) return bad;
  return v;
}
export const fetchSnapshotHeader = fetchHeader;
