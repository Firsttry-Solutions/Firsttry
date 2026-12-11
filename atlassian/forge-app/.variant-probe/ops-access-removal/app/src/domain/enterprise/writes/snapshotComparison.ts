/**
 * READ-ONLY comparison of a stored configuration snapshot with the live configuration (R77, owner decision: unsigned snapshots may support only appropriately labelled read-only comparison, never restoration).
 * PURE: no I/O, no clock (`nowMs` is supplied), no write. The result is ALWAYS `restorable: false`: this module has no path to a restore. Restoration goes only through `verifySnapshotProvenance` /
 * `loadAndVerifySnapshot` (signed, trusted, in-standing, environment-bound, within the maximum age) in C9, or through the separate historical-recovery workflow (historicalRecovery.ts).
 * Provenance labels (what is and is not claimed):
 *   UNSIGNED_COMPARISON_ONLY            no signature: integrity of the stored content is checked against its own digest, nothing is claimed about who produced it.
 *   SIGNED_UNTRUSTED_COMPARISON_ONLY    a cryptographically valid signature from a key that is not in the trusted set, or no trusted set was supplied: origin is NOT established.
 *   SIGNED_TRUSTED_COMPARISON           a valid signature from a trusted fingerprint: origin established for the comparison; the result is still not restorable (use the restore verifier).
 * A signature that is present but INVALID is refused (a corrupted or forged signature is never downgraded to "unsigned"). The comparison age limit is the raw-evidence retention ceiling (90 days), not the restore maximum age.
 * The caller supplies `live`: per recorded ref, the descriptor digest computed from a READ of the live configuration (`descriptorDigestOf`), `null` for "not present", or 'UNREADABLE' when the read failed or was not permitted.
 */
import { scopeDigestOf } from '../auditEvent';
import { parseUtcIso } from '../canonical';
import { verifyWithPurpose } from '../signingPurpose';
import { SNAPSHOT_FUTURE_SKEW_MS, SNAPSHOT_MAX_AGE_CEILING_MS, SNAPSHOT_SIGNING_PURPOSE, parseRecord, snapshotDigestOf, snapshotPersonDataIn, type SnapshotBody, type SnapshotRecord } from './snapshotProvenance';

export type ComparisonProvenance = 'UNSIGNED_COMPARISON_ONLY' | 'SIGNED_UNTRUSTED_COMPARISON_ONLY' | 'SIGNED_TRUSTED_COMPARISON';
export type ComparisonStatus = 'MATCH' | 'CONFLICT' | 'ABSENT_LIVE' | 'NOT_RECORDED' | 'UNREADABLE';
export type LiveDigest = string | null | 'UNREADABLE';
export interface ComparisonInput { readonly record: unknown; readonly tenantId: string; readonly nowMs: number; readonly live: Readonly<Record<string, LiveDigest>>; readonly trustedFingerprints?: readonly string[] }
export interface ComparisonLine { readonly ref: string; readonly datasetId: string | null; readonly status: ComparisonStatus }
export type ComparisonResult =
  | { readonly ok: true; readonly restorable: false; readonly provenance: ComparisonProvenance; readonly snapshotId: string; readonly digest: string; readonly collectedAtUtc: string; readonly lines: readonly ComparisonLine[]; readonly summary: Readonly<Record<ComparisonStatus, number>>; readonly note: string }
  | { readonly ok: false; readonly restorable: false; readonly code: string; readonly detail?: string };
const NOTE = 'READ-ONLY comparison: this result can never be used to restore. A restore needs a valid signature from a trusted, in-standing key (C9) or the historical-recovery workflow.';
const refuse = (code: string, detail?: string): ComparisonResult => (detail === undefined ? { ok: false, restorable: false, code } : { ok: false, restorable: false, code, detail });

export function compareSnapshotToLive(i: ComparisonInput): ComparisonResult {
  if (i.record === null || i.record === undefined) return refuse('SNAPSHOT_NOT_FOUND');
  if (snapshotPersonDataIn(i.record) || (typeof i.record === 'object' && (i.record as { containsPersonData?: unknown }).containsPersonData === true)) return refuse('SNAPSHOT_CONTAINS_PERSON_DATA');
  const p = parseRecord(i.record); if ('code' in p) return refuse(p.code, p.detail);
  const rec: SnapshotRecord = p.rec;
  if (rec.tenantScope !== scopeDigestOf(i.tenantId)) return refuse('SNAPSHOT_CROSS_TENANT');
  const { digest, signature, ...body } = rec; void signature; if (snapshotDigestOf(body as SnapshotBody) !== digest) return refuse('SNAPSHOT_DIGEST_MISMATCH', 'STORED_CONTENT');
  const at = parseUtcIso(rec.collectedAtUtc) as number; if (at - i.nowMs > SNAPSHOT_FUTURE_SKEW_MS) return refuse('SNAPSHOT_FROM_FUTURE');
  if (i.nowMs - at > SNAPSHOT_MAX_AGE_CEILING_MS) return refuse('SNAPSHOT_BEYOND_RETENTION_CEILING');
  let provenance: ComparisonProvenance = 'UNSIGNED_COMPARISON_ONLY';
  if (rec.signature !== undefined) {
    const v = verifyWithPurpose(SNAPSHOT_SIGNING_PURPOSE, { formatVersion: 1, scopeDigest: rec.tenantScope, contentDigest: rec.digest }, rec.signature, { trustedFingerprints: i.trustedFingerprints ?? [] });
    if ('code' in v && v.code !== 'KEY_FINGERPRINT_NOT_TRUSTED') return refuse('SNAPSHOT_SIGNATURE_INVALID', v.code);   // present but invalid: never downgraded to "unsigned"
    provenance = !('code' in v) && v.provenance === 'VERIFIED' ? 'SIGNED_TRUSTED_COMPARISON' : 'SIGNED_UNTRUSTED_COMPARISON_ONLY';
  }
  const lines: ComparisonLine[] = []; const summary: Record<ComparisonStatus, number> = { MATCH: 0, CONFLICT: 0, ABSENT_LIVE: 0, NOT_RECORDED: 0, UNREADABLE: 0 };
  const recorded = new Map<string, { ds: string; d: string }>(); for (const ds of rec.datasets) for (const o of ds.objects) recorded.set(o.ref, { ds: ds.datasetId, d: o.descriptorDigest });
  for (const ref of Object.keys(i.live).sort()) {
    const r = recorded.get(ref); const lv = i.live[ref];
    const status: ComparisonStatus = r === undefined ? 'NOT_RECORDED' : lv === 'UNREADABLE' ? 'UNREADABLE' : lv === null ? 'ABSENT_LIVE' : lv === r.d ? 'MATCH' : 'CONFLICT';
    summary[status] += 1; lines.push({ ref, datasetId: r?.ds ?? null, status });
  }
  return { ok: true, restorable: false, provenance, snapshotId: rec.snapshotId, digest: rec.digest, collectedAtUtc: rec.collectedAtUtc, lines, summary, note: NOTE };
}
