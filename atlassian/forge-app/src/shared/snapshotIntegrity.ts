import { createHash } from 'crypto';

/**
 * Deterministic sha256 over the immutable fields of a snapshot (sorted keys). Returns null when the hash cannot be computed (for example a circular or
 * non-serialisable data tree): callers must treat null as "no integrity hash", never substitute a placeholder value that looks like a real hash.
 */
export function computeSnapshotIntegrityHash(snapshot: any): string | null {
  try {
    const canonicalInput = {
      snapshotId: snapshot.snapshotId,
      createdAtUtc: snapshot.createdAtUtc,
      schemaVersion: snapshot.schemaVersion,
      data: snapshot.data,
    };
    const canonicalJson = JSON.stringify(canonicalInput, Object.keys(canonicalInput).sort());
    return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
  } catch (e) {
    console.error('[FT_INTEGRITY_HASH_FAILED]', e);
    return null;
  }
}
