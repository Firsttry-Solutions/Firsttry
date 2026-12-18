/**
 * Imported SOURCE snapshot (R77 OPS-DEPLOY): how the signed snapshot of ANOTHER site reaches this installation, as data, never as authority.
 *   - A sealed import document is `{ schema: 'ft.importedSource@1', header: <the signed snapshot header>, objects: [{ ref, descriptor }] }`, one JSON text, SIZE-BOUNDED (IMPORT_MAX_TEXT_CHARS) before it is parsed and
 *     structurally validated (strict keys, bounded counts, JSON-safe, no prototype keys) before anything else looks at it.
 *   - DEFAULT-DENY: with no owner-configured source tenant and trust policy (at least one trusted fingerprint) every import is REFUSED (IMPORT_NOT_CONFIGURED). Nothing here ships or activates a signing key or a trust source.
 *   - Verification is the SAME verifier as the restore path (`verifySnapshotProvenance`: tenant binding to the CONFIGURED source tenant, environment, application, content digest, signature of a trusted key in standing, age,
 *     future skew, person data), then stricter: the signature must be the generation-authenticated format (v2; the legacy format is refused), every recorded object must come with its descriptor and the descriptor must
 *     hash to the digest SEALED in the signed header (a digest-only header is not an import), no extra descriptor, no duplicate, no person data.
 *   - An import is PROVENANCE ONLY. It is stored apart from the installation's own snapshots, it is bound to the SOURCE tenant (so the target's own restore engine, which checks the target tenant, refuses it with
 *     SNAPSHOT_CROSS_TENANT), it expires with the source snapshot's own maximum age (never later than IMPORT_MAX_LIFETIME_MS after the import) and it can be revoked.
 */
import { byteLength, isJsonSafe, parseUtcIso } from '../canonical';
import { scopeDigestOf } from '../auditEvent';
import { descriptorDigestOf, parseRecord, snapshotPersonDataIn, validateSnapshotPolicy, verifySnapshotProvenance, type ProvenanceEvidence, type SnapshotPolicy, type SnapshotRecord } from './snapshotProvenance';

export const IMPORT_SCHEMA = 'ft.importedSource@1' as const;
export const IMPORT_RECORD_SCHEMA = 'ft.importedSourceRecord@1' as const;
/** Upper bound of the document text, checked BEFORE it is parsed (a hostile megabyte never reaches the JSON parser). */
export const IMPORT_MAX_TEXT_CHARS = 150_000;
export const IMPORT_MAX_OBJECTS = 100;
/** Imports kept per installation at one time (each is bounded by IMPORT_MAX_TEXT_CHARS). */
export const IMPORT_MAX_STORED = 10;
export const IMPORT_MAX_LIFETIME_MS = 7 * 86_400_000;
const REF = /^[\x21-\x7e]{1,200}$/;   // printable ASCII, no space, no control character
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

export interface ImportedObject { readonly ref: string; readonly descriptor: unknown }
export interface ImportProvenance {
  /** first 16 hex characters of the SOURCE tenant scope digest (never the tenant id itself) */ readonly sourceTenantRef: string;
  readonly signatureFormat: ProvenanceEvidence['signatureFormat']; readonly generationAuthenticated: boolean; readonly signerKeyId: string; readonly keyStanding: ProvenanceEvidence['keyStanding'];
  readonly environment: string; readonly collectedAtUtc: string; readonly digest: string; readonly snapshotId: string;
}
export interface ImportedRecord {
  readonly schema: typeof IMPORT_RECORD_SCHEMA; readonly snapshotId: string; readonly sourceScope16: string; readonly header: SnapshotRecord; readonly objects: readonly ImportedObject[];
  readonly provenance: ImportProvenance; readonly importedAtUtc: string; readonly expiresAtUtc: string;
}
export type ImportRefusal = { readonly ok: false; readonly code: string; readonly detail?: string };
export type ImportVerdict = { readonly ok: true; readonly record: ImportedRecord } | ImportRefusal;
const refuse = (code: string, detail?: string): ImportRefusal => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The owner's configuration of the one source site this installation may import from. Absent or without a trusted fingerprint: default-deny. */
export interface ImportConfig { readonly sourceTenantId: string; readonly policy: SnapshotPolicy }
export function importConfigured(c: ImportConfig | undefined): boolean {
  if (!c || typeof c.sourceTenantId !== 'string' || c.sourceTenantId.length < 3) return false;
  const p = validateSnapshotPolicy(c.policy); return p !== null && p.trustedFingerprints.length > 0;
}

/** Text -> parsed document, size-bounded and JSON-only. A failure is a typed refusal, never an exception. */
export function parseImportText(text: unknown): { ok: true; doc: unknown } | ImportRefusal {
  if (typeof text !== 'string') return refuse('IMPORT_DOCUMENT_REQUIRED');
  if (text.length === 0) return refuse('IMPORT_DOCUMENT_REQUIRED');
  if (text.length > IMPORT_MAX_TEXT_CHARS || byteLength(text) > IMPORT_MAX_TEXT_CHARS * 2) return refuse('IMPORT_TOO_LARGE', `MAX_${IMPORT_MAX_TEXT_CHARS}_CHARS`);
  try { return { ok: true, doc: JSON.parse(text) as unknown }; } catch (e) { void e; return refuse('IMPORT_MALFORMED', 'NOT_JSON'); }
}
const hasForbiddenKey = (v: unknown, depth = 0): boolean => {
  if (depth > 30 || typeof v !== 'object' || v === null) return false;
  if (Array.isArray(v)) return v.some((x) => hasForbiddenKey(x, depth + 1));
  const own = Object.getOwnPropertyNames(v); return own.some((k) => FORBIDDEN_KEYS.includes(k)) || Object.values(v as Record<string, unknown>).some((x) => hasForbiddenKey(x, depth + 1));
};
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Pure verification of one import document (no I/O): default-deny, structure, provenance, payload integrity. */
export function verifyImport(i: { readonly doc: unknown; readonly config: ImportConfig | undefined; readonly nowMs: number }): ImportVerdict {
  if (!importConfigured(i.config)) return refuse('IMPORT_NOT_CONFIGURED', 'NO_SOURCE_TENANT_OR_TRUST_POLICY');
  const cfg = i.config as ImportConfig; const policy = validateSnapshotPolicy(cfg.policy);
  if (policy === null) return refuse('IMPORT_NOT_CONFIGURED', 'POLICY_INVALID');
  if (!plain(i.doc) || !isJsonSafe(i.doc) || hasForbiddenKey(i.doc)) return refuse('IMPORT_MALFORMED', 'NOT_A_DOCUMENT');
  const d = i.doc; const keys = Object.keys(d);
  if (keys.length !== 3 || !['schema', 'header', 'objects'].every((k) => keys.includes(k))) return refuse('IMPORT_MALFORMED', 'FIELDS');
  if (d.schema !== IMPORT_SCHEMA) return refuse('IMPORT_MALFORMED', 'SCHEMA');
  if (!Array.isArray(d.objects) || d.objects.length > IMPORT_MAX_OBJECTS) return refuse(Array.isArray(d.objects) ? 'IMPORT_TOO_LARGE' : 'IMPORT_MALFORMED', 'OBJECTS');
  const objects: ImportedObject[] = [];
  for (const o of d.objects as unknown[]) {
    if (!plain(o) || Object.keys(o).length !== 2 || !('ref' in o) || !('descriptor' in o) || typeof o.ref !== 'string' || !REF.test(o.ref) || o.descriptor === undefined) return refuse('IMPORT_MALFORMED', 'OBJECT');
    objects.push({ ref: o.ref, descriptor: o.descriptor });
  }
  if (new Set(objects.map((o) => o.ref)).size !== objects.length) return refuse('IMPORT_MALFORMED', 'DUPLICATE_REF');
  const parsed = parseRecord(d.header); if ('code' in parsed) return refuse(parsed.code, parsed.detail);
  const header = parsed.rec;
  // the SAME verifier as the restore path, against the CONFIGURED source tenant (a header of any other site is SNAPSHOT_CROSS_TENANT)
  const v = verifySnapshotProvenance({ record: d.header, tenantId: cfg.sourceTenantId, snapshotId: header.snapshotId, snapshotDigest: header.digest, nowMs: i.nowMs, policy: cfg.policy, requirements: [] });
  if ('code' in v) return refuse(v.code, v.detail);
  const ev = v.evidence;
  if (!ev.generationAuthenticated) return refuse('IMPORT_SIGNATURE_FORMAT_NOT_ACCEPTED', 'LEGACY_FORMAT_GENERATION_UNAUTHENTICATED');
  const sealed = new Map(header.datasets.flatMap((s) => s.objects).map((o) => [o.ref, o.descriptorDigest] as const));
  if (sealed.size > objects.length) return refuse('IMPORT_OBJECTS_MISSING', `SEALED_${sealed.size}_GIVEN_${objects.length}`);
  if (sealed.size < objects.length) return refuse('IMPORT_OBJECTS_EXTRA', `SEALED_${sealed.size}_GIVEN_${objects.length}`);
  for (const o of objects) {
    const want = sealed.get(o.ref); if (want === undefined) return refuse('IMPORT_OBJECT_NOT_SEALED', o.ref.slice(0, 80));
    if (snapshotPersonDataIn(o)) return refuse('SNAPSHOT_CONTAINS_PERSON_DATA', 'PAYLOAD');
    if (descriptorDigestOf(header.tenantScope, o.ref, o.descriptor) !== want) return refuse('SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', o.ref.slice(0, 80));
  }
  const collected = parseUtcIso(header.collectedAtUtc) as number;
  const expires = Math.min(collected + Math.min(policy.maxAgeMs, IMPORT_MAX_LIFETIME_MS), i.nowMs + IMPORT_MAX_LIFETIME_MS);
  if (expires <= i.nowMs) return refuse('SNAPSHOT_TOO_OLD', 'EXPIRED_AT_IMPORT');
  const sourceScope16 = scopeDigestOf(cfg.sourceTenantId).slice(0, 16);
  return { ok: true, record: { schema: IMPORT_RECORD_SCHEMA, snapshotId: header.snapshotId, sourceScope16, header, objects,
    provenance: { sourceTenantRef: header.tenantScope.slice(0, 16), signatureFormat: ev.signatureFormat, generationAuthenticated: ev.generationAuthenticated, signerKeyId: ev.signerKeyId, keyStanding: ev.keyStanding, environment: ev.environment, collectedAtUtc: ev.collectedAtUtc, digest: ev.digest, snapshotId: ev.snapshotId },
    importedAtUtc: iso(i.nowMs), expiresAtUtc: iso(expires) } };
}

/** The listing view of a stored import: provenance and expiry only, never a descriptor. */
export interface ImportView { readonly snapshotId: string; readonly provenance: ImportProvenance; readonly importedAtUtc: string; readonly expiresAtUtc: string; readonly state: 'ACTIVE' | 'EXPIRED'; readonly objectCount: number }
export const viewOfImport = (r: ImportedRecord, nowMs: number): ImportView => ({ snapshotId: r.snapshotId, provenance: r.provenance, importedAtUtc: r.importedAtUtc, expiresAtUtc: r.expiresAtUtc,
  state: (parseUtcIso(r.expiresAtUtc) as number) > nowMs ? 'ACTIVE' : 'EXPIRED', objectCount: r.objects.length });
/** Structural re-check of a stored value (a hostile or foreign value under the key never becomes an import). */
export function parseStoredImport(raw: unknown): ImportedRecord | null {
  if (!plain(raw) || !isJsonSafe(raw) || raw.schema !== IMPORT_RECORD_SCHEMA) return null;
  if (typeof raw.snapshotId !== 'string' || typeof raw.sourceScope16 !== 'string' || !/^[0-9a-f]{16}$/.test(raw.sourceScope16) || !Array.isArray(raw.objects) || !plain(raw.provenance)) return null;
  if (typeof raw.importedAtUtc !== 'string' || typeof raw.expiresAtUtc !== 'string' || parseUtcIso(raw.expiresAtUtc) === null || parseUtcIso(raw.importedAtUtc) === null) return null;
  const h = parseRecord(raw.header); if ('code' in h || h.rec.snapshotId !== raw.snapshotId) return null;
  return raw as unknown as ImportedRecord;
}
