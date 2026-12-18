/**
 * RESTORE PREVIEW of a stored configuration snapshot (R77, owner decisions: restore needs a valid signature from an independently trusted key, explicit tenant/application/environment binding, default age 24 h inside the 90-day
 * retention ceiling, unsigned snapshots are read-only comparison only, fail closed, historical recovery is a separate workflow). PURE: no I/O, no clock (`nowMs` is supplied), no write of any kind, no import of a write port.
 *
 * WHAT IT IS. A dry-run: it compares the payload set of a stored snapshot with what the live configuration reads as, and says which recorded objects a restore WOULD re-create, which differ, and which could not be compared. It changes
 * nothing, it executes nothing, and its `executionStatus` is always BLOCKED_BY_PERMISSION_DECISION (no write scope is held; the write path is a port that no adapter implements). A preview is not an approval and not a plan.
 * ENGINES REUSED, none duplicated: the comparison engine (`compareSnapshotToLive`, snapshotComparison.ts: tenant, digest, retention ceiling, signature labels, per-ref status), the restore provenance verifier
 * (`verifySnapshotProvenance`, the production check list: signature, trusted key, key standing, age, environment, coverage, descriptors), the payload read-back (snapshotPayloadChunks.ts, done by the caller before this runs), the source-object
 * rule of the collector (`sourceObjectDisposition`) and the descriptor digest.
 * NOT_COMPARABLE IS NEVER "NO CHANGE". A dataset is comparable only when the snapshot's dataset is COMPLETE, the LIVE read of it is COMPLETE, and the live read is strictly newer than the snapshot. Otherwise every line of that dataset is
 * NOT_COMPARABLE and the overall answer cannot be NO_CHANGE: it is NOT_COMPARABLE (nothing comparable), CHANGES (a difference was found in what could be compared) or PARTIAL (what could be compared matches, the rest could not be compared).
 * RECOVERY STATES (`restoreState`): ELIGIBLE only when the restore verifier accepts the snapshot (payload verified, valid signature of a trusted, in-standing key, same tenant/application/environment, within the maximum age, restore datasets
 * COMPLETE). Every other state is a typed refusal that names the next step; the comparison is still shown where the snapshot is readable at all, labelled by its provenance, and is never restorable on its own.
 */
import { scopeDigestOf } from '../auditEvent';
import { RESTORE_DATASET_OF } from './configRestore';
import { sourceObjectDisposition, type SourceDataset } from './snapshotCollector';
import { compareSnapshotToLive, type ComparisonProvenance, type ComparisonStatus, type LiveDigest } from './snapshotComparison';
import type { VerifiedPayloads } from './snapshotPayloadChunks';
import { descriptorDigestOf, parseRecord, SNAPSHOT_APPLICATION, verifySnapshotProvenance, type SnapshotPolicy, type SnapshotRecord, type SnapshotRequirement } from './snapshotProvenance';
import type { SigningEnvironment } from '../signingEnvironment';
import type { PortOutcome } from './writePort';
import { parseUtcIso } from '../canonical';

export const PREVIEW_EXECUTION_STATUS = 'BLOCKED_BY_PERMISSION_DECISION' as const;
export const PREVIEW_MAX_LINES = 200;
const RESTORE_DATASETS: readonly string[] = Object.freeze([...new Set(Object.values(RESTORE_DATASET_OF))]);

export type RestoreState =
  | 'ELIGIBLE' | 'SIGNATURE_MISSING' | 'SIGNATURE_INVALID' | 'SIGNER_UNTRUSTED' | 'KEY_REVOKED' | 'KEY_LATER_REVOKED' | 'KEY_UNKNOWN' | 'KEY_NOT_IN_STANDING' | 'EXPIRED' | 'EXPIRED_BEYOND_RETENTION' | 'HISTORICAL_RECOVERY_REQUIRED'
  | 'ENVIRONMENT_MISMATCH' | 'TENANT_MISMATCH' | 'COVERAGE_INCOMPLETE' | 'PAYLOAD_NOT_VERIFIED' | 'RECORD_TAMPERED' | 'TRUST_SOURCE_NOT_CONFIGURED' | 'NOT_ELIGIBLE';
export type NextStep = 'NONE_PREVIEW_ONLY' | 'COLLECT_A_NEW_SIGNED_SNAPSHOT' | 'CONFIGURE_TRUSTED_KEY' | 'OWNER_KEY_DECISION' | 'SEPARATE_HISTORICAL_RECOVERY_WITH_FRESH_APPROVAL' | 'RECOLLECT_WHEN_COVERAGE_COMPLETE' | 'DO_NOT_USE_THIS_SNAPSHOT' | 'USE_THE_MATCHING_ENVIRONMENT';
export interface StateRow { readonly state: RestoreState; readonly nextStep: NextStep; readonly sentence: string }
const ROWS: readonly StateRow[] = Object.freeze([
  { state: 'ELIGIBLE', nextStep: 'NONE_PREVIEW_ONLY', sentence: 'A verified, signed, in-date payload is present for this environment. A restore is still not available: the write capability is blocked by a permission decision, and a restore needs its own approved plan.' },
  { state: 'SIGNATURE_MISSING', nextStep: 'COLLECT_A_NEW_SIGNED_SNAPSHOT', sentence: 'This snapshot is unsigned (UNSIGNED_COMPARISON_ONLY). It supports a read-only comparison only and can never be restored.' },
  { state: 'SIGNATURE_INVALID', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'The signature on this snapshot does not verify. It is not treated as unsigned and is not used.' },
  { state: 'SIGNER_UNTRUSTED', nextStep: 'OWNER_KEY_DECISION', sentence: 'The signing key is not in the trusted set for this installation, so the origin of this snapshot is not established.' },
  { state: 'KEY_REVOKED', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'The signing key was revoked before this snapshot was collected.' },
  { state: 'KEY_LATER_REVOKED', nextStep: 'SEPARATE_HISTORICAL_RECOVERY_WITH_FRESH_APPROVAL', sentence: 'The signing key was revoked after this snapshot was collected. The normal restore path refuses it; only the separate historical-recovery workflow with a fresh independent approval can consider it.' },
  { state: 'KEY_UNKNOWN', nextStep: 'OWNER_KEY_DECISION', sentence: 'The signing key is not in the key history of this installation.' },
  { state: 'KEY_NOT_IN_STANDING', nextStep: 'OWNER_KEY_DECISION', sentence: 'The signing key was not active when this snapshot was collected.' },
  { state: 'EXPIRED', nextStep: 'COLLECT_A_NEW_SIGNED_SNAPSHOT', sentence: 'This snapshot is older than the maximum age for a restore (default 24 hours).' },
  { state: 'HISTORICAL_RECOVERY_REQUIRED', nextStep: 'SEPARATE_HISTORICAL_RECOVERY_WITH_FRESH_APPROVAL', sentence: 'This snapshot is older than the hard age cap of the normal restore path. Only the separate historical-recovery workflow, with a fresh independent approval, can consider it.' },
  { state: 'EXPIRED_BEYOND_RETENTION', nextStep: 'COLLECT_A_NEW_SIGNED_SNAPSHOT', sentence: 'This snapshot is older than the 90-day retention ceiling and is no longer kept as evidence.' },
  { state: 'ENVIRONMENT_MISMATCH', nextStep: 'USE_THE_MATCHING_ENVIRONMENT', sentence: 'This snapshot belongs to another environment (or application). It is never compared with or restored into this one.' },
  { state: 'TENANT_MISMATCH', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'This snapshot belongs to another installation.' },
  { state: 'COVERAGE_INCOMPLETE', nextStep: 'RECOLLECT_WHEN_COVERAGE_COMPLETE', sentence: 'No restore dataset of this snapshot is COMPLETE. Absence from an incomplete dataset proves nothing, so nothing can be restored from it.' },
  { state: 'PAYLOAD_NOT_VERIFIED', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'The stored payload could not be read back and verified in full (a chunk is missing, truncated or altered). A digest-only record is not a backup.' },
  { state: 'RECORD_TAMPERED', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'The stored record does not hash to its own digest.' },
  { state: 'TRUST_SOURCE_NOT_CONFIGURED', nextStep: 'CONFIGURE_TRUSTED_KEY', sentence: 'No independently obtained trusted key is configured for this installation, so no snapshot can be verified for a restore. The comparison is shown labelled as not established.' },
  { state: 'NOT_ELIGIBLE', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', sentence: 'The restore verifier refused this snapshot.' },
] as const);
export const RESTORE_STATE_ROWS: ReadonlyMap<RestoreState, StateRow> = new Map(ROWS.map((r) => [r.state, r]));
export const RESTORE_STATES: readonly RestoreState[] = Object.freeze(ROWS.map((r) => r.state));

const CODE_TO_STATE: Readonly<Record<string, RestoreState>> = Object.freeze({
  SNAPSHOT_SIGNATURE_REQUIRED: 'SIGNATURE_MISSING', SNAPSHOT_SIGNATURE_INVALID: 'SIGNATURE_INVALID', SNAPSHOT_SIGNER_UNTRUSTED: 'SIGNER_UNTRUSTED', SNAPSHOT_KEY_REVOKED: 'KEY_REVOKED', SNAPSHOT_KEY_LATER_REVOKED: 'KEY_LATER_REVOKED',
  SNAPSHOT_KEY_UNKNOWN: 'KEY_UNKNOWN', SNAPSHOT_KEY_NOT_YET_ACTIVE: 'KEY_NOT_IN_STANDING', SNAPSHOT_KEY_RETIRED_BEFORE_SNAPSHOT: 'KEY_NOT_IN_STANDING', SNAPSHOT_KEY_ENVIRONMENT_MISMATCH: 'ENVIRONMENT_MISMATCH',
  SNAPSHOT_TOO_OLD: 'EXPIRED', SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY: 'HISTORICAL_RECOVERY_REQUIRED', SNAPSHOT_BEYOND_RETENTION_CEILING: 'EXPIRED_BEYOND_RETENTION', SNAPSHOT_ENVIRONMENT_MISMATCH: 'ENVIRONMENT_MISMATCH', SNAPSHOT_APPLICATION_MISMATCH: 'ENVIRONMENT_MISMATCH',
  SNAPSHOT_CROSS_TENANT: 'TENANT_MISMATCH', SNAPSHOT_COVERAGE_INCOMPLETE: 'COVERAGE_INCOMPLETE', SNAPSHOT_DIGEST_MISMATCH: 'RECORD_TAMPERED', SNAPSHOT_CONTAINS_PERSON_DATA: 'PAYLOAD_NOT_VERIFIED',
});
/** Maps any refusal code of the provenance verifier, the comparison engine, the payload read-back or the store to a recovery state. Payload codes (SNAPSHOT_PAYLOAD_*) and a missing store are PAYLOAD_NOT_VERIFIED; anything unknown is NOT_ELIGIBLE (fail closed). */
export function restoreStateOfCode(code: string): RestoreState {
  if (CODE_TO_STATE[code]) return CODE_TO_STATE[code];
  if (code.startsWith('SNAPSHOT_PAYLOAD_') || code === 'SNAPSHOT_STORE_UNAVAILABLE' || code === 'SNAPSHOT_MALFORMED') return 'PAYLOAD_NOT_VERIFIED';
  return 'NOT_ELIGIBLE';
}

/** One dataset as READ LIVE (or from the newest saved capture) by a read-only source, reduced to per-ref descriptor digests. */
export interface LiveDatasetRead { readonly datasetId: string; readonly state: 'COMPLETE' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN'; readonly collectedAtUtc: string | null; readonly digests: Readonly<Record<string, string>> }
/** Reduces a source read to digests with the SAME object rule as collection (`sourceObjectDisposition`): a person-data or invalid object is dropped and makes the read PARTIAL. */
export function liveDatasetReadOf(tenantId: string, datasetId: string, out: PortOutcome<SourceDataset>): LiveDatasetRead {
  if (out.status === 'FORBIDDEN') return { datasetId, state: 'NOT_PERMITTED', collectedAtUtc: null, digests: {} };
  if (out.status !== 'OK') return { datasetId, state: 'UNKNOWN', collectedAtUtc: null, digests: {} };
  const scope = scopeDigestOf(tenantId); const digests: Record<string, string> = {}; let partial = out.value.complete !== true;
  for (const o of out.value.objects) { if (sourceObjectDisposition(o) !== 'STORE' || o.ref in digests) { partial = true; continue; } digests[o.ref] = descriptorDigestOf(scope, o.ref, o.descriptor); }
  return { datasetId, state: partial ? 'PARTIAL' : 'COMPLETE', collectedAtUtc: out.value.collectedAtUtc, digests };
}

export type PreviewLineStatus = 'NO_CHANGE' | 'MISSING_LIVE' | 'DIFFERS_LIVE' | 'LIVE_ONLY' | 'NOT_COMPARABLE';
export interface PreviewLine { readonly ref: string; readonly datasetId: string; readonly status: PreviewLineStatus }
export type NotComparableReason = 'SNAPSHOT_DATASET_NOT_COMPLETE' | 'LIVE_NOT_READ' | 'LIVE_READ_NOT_COMPLETE' | 'LIVE_NOT_NEWER_THAN_SNAPSHOT';
export interface PreviewDataset { readonly datasetId: string; readonly snapshotCoverage: string; readonly liveCoverage: string; readonly comparable: boolean; readonly reason: NotComparableReason | null; readonly restorable: boolean; readonly counts: Readonly<Record<PreviewLineStatus, number>> }
export type PreviewOverall = 'NOT_COMPARABLE' | 'NO_CHANGE' | 'CHANGES' | 'PARTIAL';
export interface PreviewInput {
  readonly record: unknown; readonly payloads: VerifiedPayloads | null; readonly tenantId: string; readonly environment: SigningEnvironment; readonly nowMs: number;
  /** null when no trusted key configuration exists (production today): the comparison is then labelled not established and the restore state is TRUST_SOURCE_NOT_CONFIGURED. */
  readonly policy: SnapshotPolicy | null; readonly live: readonly LiveDatasetRead[];
}
export type PreviewResult =
  | { readonly ok: true; readonly executable: false; readonly executionStatus: typeof PREVIEW_EXECUTION_STATUS; readonly snapshotId: string; readonly digest: string; readonly collectedAtUtc: string; readonly environment: SigningEnvironment;
      readonly comparisonProvenance: ComparisonProvenance; readonly restoreState: RestoreState; readonly restoreRefusal: { readonly code: string; readonly detail: string | null } | null; readonly nextStep: NextStep; readonly sentence: string;
      readonly overall: PreviewOverall; readonly datasets: readonly PreviewDataset[]; readonly lines: readonly PreviewLine[]; readonly linesTruncated: boolean; readonly summary: Readonly<Record<PreviewLineStatus, number>>; readonly wouldRecreate: readonly string[]; readonly payloadObjectsVerified: number }
  | { readonly ok: false; readonly executable: false; readonly code: string; readonly detail?: string; readonly restoreState: RestoreState; readonly nextStep: NextStep; readonly sentence: string };

const refuse = (code: string, detail?: string): PreviewResult => { const st = restoreStateOfCode(code); const row = RESTORE_STATE_ROWS.get(st) as StateRow; return detail === undefined ? { ok: false, executable: false, code, restoreState: st, nextStep: row.nextStep, sentence: row.sentence } : { ok: false, executable: false, code, detail, restoreState: st, nextStep: row.nextStep, sentence: row.sentence }; };
const zero = (): Record<PreviewLineStatus, number> => ({ NO_CHANGE: 0, MISSING_LIVE: 0, DIFFERS_LIVE: 0, LIVE_ONLY: 0, NOT_COMPARABLE: 0 });
const LINE_OF: Readonly<Record<ComparisonStatus, PreviewLineStatus>> = { MATCH: 'NO_CHANGE', ABSENT_LIVE: 'MISSING_LIVE', CONFLICT: 'DIFFERS_LIVE', NOT_RECORDED: 'LIVE_ONLY', UNREADABLE: 'NOT_COMPARABLE' };

export function previewRestore(i: PreviewInput): PreviewResult {
  if (i.record === null || i.record === undefined) return refuse('SNAPSHOT_NOT_FOUND');
  if (i.payloads === null) return refuse('SNAPSHOT_PAYLOAD_MISSING', 'NOT_READ_BACK');   // a digest-only record is not a backup: no preview without a verified payload set
  const p = parseRecord(i.record); if ('code' in p) return refuse(p.code, p.detail);
  const rec: SnapshotRecord = p.rec;
  if (rec.application !== SNAPSHOT_APPLICATION) return refuse('SNAPSHOT_APPLICATION_MISMATCH');
  if (rec.environment !== i.environment) return refuse('SNAPSHOT_ENVIRONMENT_MISMATCH', `${rec.environment}_NOT_${i.environment}`);   // explicit binding: a snapshot of another environment is never compared with this one
  const snapAt = parseUtcIso(rec.collectedAtUtc) as number;
  const liveBy = new Map(i.live.map((l) => [l.datasetId, l]));

  // per dataset: comparable or not, and why not
  const datasets: PreviewDataset[] = []; const live: Record<string, LiveDigest> = {}; const dsOfRef = new Map<string, string>();
  const dsMeta = new Map<string, { comparable: boolean }>();
  for (const d of rec.datasets) {
    const l = liveBy.get(d.datasetId); let reason: NotComparableReason | null = null;
    if (d.coverage !== 'COMPLETE') reason = 'SNAPSHOT_DATASET_NOT_COMPLETE';
    else if (l === undefined) reason = 'LIVE_NOT_READ';
    else if (l.state !== 'COMPLETE') reason = 'LIVE_READ_NOT_COMPLETE';
    else { const la = l.collectedAtUtc === null ? null : parseUtcIso(l.collectedAtUtc); if (la === null || la <= snapAt) reason = 'LIVE_NOT_NEWER_THAN_SNAPSHOT'; }
    const comparable = reason === null; dsMeta.set(d.datasetId, { comparable });
    for (const o of d.objects) { dsOfRef.set(o.ref, d.datasetId); live[o.ref] = comparable ? (l as LiveDatasetRead).digests[o.ref] ?? null : 'UNREADABLE'; }
    if (comparable) for (const [ref, dg] of Object.entries((l as LiveDatasetRead).digests)) if (!(ref in live)) { live[ref] = dg; dsOfRef.set(ref, d.datasetId); }
    datasets.push({ datasetId: d.datasetId, snapshotCoverage: d.coverage, liveCoverage: l === undefined ? 'NOT_READ' : l.state, comparable, reason, restorable: false, counts: zero() });
  }

  const cmp = compareSnapshotToLive({ record: i.record, tenantId: i.tenantId, nowMs: i.nowMs, live, ...(i.policy ? { trustedFingerprints: i.policy.trustedFingerprints } : {}) });
  if ('code' in cmp) return refuse(cmp.code, cmp.detail);

  // restore eligibility: the production verifier over every COMPLETE restore dataset of this snapshot
  const requirements: SnapshotRequirement[] = rec.datasets.filter((d) => d.coverage === 'COMPLETE' && RESTORE_DATASETS.includes(d.datasetId) && d.objects.length > 0).map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
  let restoreState: RestoreState; let restoreRefusal: { code: string; detail: string | null } | null = null;
  if (i.policy === null) { restoreState = 'TRUST_SOURCE_NOT_CONFIGURED'; restoreRefusal = { code: 'TRUST_SOURCE_NOT_CONFIGURED', detail: null }; }
  else {
    const v = verifySnapshotProvenance({ record: i.record, tenantId: i.tenantId, snapshotId: rec.snapshotId, snapshotDigest: rec.digest, nowMs: i.nowMs, policy: { ...i.policy, environment: i.environment }, requirements });
    if ('code' in v) { restoreState = restoreStateOfCode(v.code); restoreRefusal = { code: v.code, detail: v.detail ?? null }; }
    else if (requirements.length === 0) { restoreState = 'COVERAGE_INCOMPLETE'; restoreRefusal = { code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'NO_RESTORE_DATASET_COMPLETE' }; }
    else { restoreState = 'ELIGIBLE'; }
  }
  const row = RESTORE_STATE_ROWS.get(restoreState) as StateRow;

  const lines: PreviewLine[] = []; const summary = zero(); const wouldRecreate: string[] = [];
  const byDs = new Map(datasets.map((d) => [d.datasetId, d]));
  for (const l of cmp.lines) {
    const dsId = dsOfRef.get(l.ref) ?? l.datasetId ?? ''; const status = LINE_OF[l.status]; summary[status] += 1;
    const d = byDs.get(dsId); if (d) (d.counts as Record<PreviewLineStatus, number>)[status] += 1;
    lines.push({ ref: l.ref, datasetId: dsId, status });
    if (status === 'MISSING_LIVE' && restoreState === 'ELIGIBLE' && RESTORE_DATASETS.includes(dsId) && requirements.some((q) => q.datasetId === dsId)) wouldRecreate.push(l.ref);
  }
  const finalDatasets = datasets.map((d) => ({ ...d, restorable: restoreState === 'ELIGIBLE' && RESTORE_DATASETS.includes(d.datasetId) && d.snapshotCoverage === 'COMPLETE' }));
  const comparableN = finalDatasets.filter((d) => d.comparable).length;
  const diff = summary.MISSING_LIVE + summary.DIFFERS_LIVE + summary.LIVE_ONLY;
  const overall: PreviewOverall = comparableN === 0 ? 'NOT_COMPARABLE' : diff > 0 ? 'CHANGES' : comparableN < finalDatasets.length ? 'PARTIAL' : 'NO_CHANGE';
  return { ok: true, executable: false, executionStatus: PREVIEW_EXECUTION_STATUS, snapshotId: rec.snapshotId, digest: rec.digest, collectedAtUtc: rec.collectedAtUtc, environment: rec.environment, comparisonProvenance: cmp.provenance,
    restoreState, restoreRefusal, nextStep: row.nextStep, sentence: row.sentence, overall, datasets: finalDatasets, lines: lines.slice(0, PREVIEW_MAX_LINES), linesTruncated: lines.length > PREVIEW_MAX_LINES, summary, wouldRecreate: wouldRecreate.slice(0, PREVIEW_MAX_LINES), payloadObjectsVerified: i.payloads.objectCount };
}
