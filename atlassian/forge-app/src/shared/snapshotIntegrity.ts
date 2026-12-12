import { createHash } from 'crypto';
import { HASH_VERSION_V2, sha256HexV2, checkVersionedHash, legacyCanonicalJsonV1, type VersionedHashCheck } from './canonicalV2';
import { errorFields } from './safeLog';

const coreOf = (snapshot: any) => ({ snapshotId: snapshot.snapshotId, createdAtUtc: snapshot.createdAtUtc, schemaVersion: snapshot.schemaVersion, data: snapshot.data });

/**
 * hv:2 integrity hash: sha256 over the recursive canonical form of the immutable snapshot fields (snapshotId, createdAtUtc, schemaVersion, data) plus the version tag, so EVERY
 * nested data field is covered. Returns null when the hash cannot be computed (non-serialisable or cyclic data): callers treat null as "no integrity hash", never a placeholder.
 * Emit `hashVersion: HASH_VERSION_V2` next to the value.
 */
export type IntegrityHashOutcome = { ok: true; hash: string } | { ok: false; code: string };

/** Structured form: a hashing failure is a typed `{ ok: false, code }` (the error class), never a bare null. */
export function computeSnapshotIntegrityOutcome(snapshot: any): IntegrityHashOutcome {
  try {
    return { ok: true, hash: sha256HexV2({ ...coreOf(snapshot), hashVersion: HASH_VERSION_V2 }) };
  } catch (e) {
    console.error('[FT_INTEGRITY_HASH_FAILED]', errorFields(e));
    const ef = errorFields(e); return { ok: false, code: ef.errorCode || ef.errorClass || 'INTEGRITY_HASH_FAILED' };
  }
}

export function computeSnapshotIntegrityHash(snapshot: any): string | null {
  const o = computeSnapshotIntegrityOutcome(snapshot);
  return o.ok ? o.hash : null;
}

/** Legacy (hv:1) value, kept only to verify integrity values emitted before hv:2 (nested data fields were NOT covered). */
function legacyIntegrityHashV1(snapshot: any): string { return createHash('sha256').update(legacyCanonicalJsonV1(coreOf(snapshot)), 'utf8').digest('hex'); }

/** Verifies an emitted integrity object against a snapshot: hv:2 covers all nested data; an untagged value is legacy and reported with the weaker-guarantee label. */
export function verifySnapshotIntegrity(snapshot: any, integrity: { value?: unknown; hashVersion?: unknown } | null | undefined): VersionedHashCheck {
  const v2 = (): string => computeSnapshotIntegrityHash(snapshot) ?? '';
  return checkVersionedHash(integrity?.hashVersion, integrity?.value, v2, () => legacyIntegrityHashV1(snapshot));
}
