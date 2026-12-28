/**
 * readRunRetentionState (R66 Integration A item 4): the retention state of a stored run, computed from REAL storage with retention.ts `classifyRetention` and worded ONLY by
 * RETENTION_STATE_TEXT. Rules: a value past its stored expiry (EXPIRE_TIME metadata) is treated as absent even when the platform has not swept it yet; raw chunks of a run older
 * than the raw retention are not served (policy age) even if still present; expiry is never offered as an explanation for a hash failure. Run state = the most severe dataset state
 * (INTEGRITY_VERIFICATION_FAILED > UNEXPECTED_MISSING_EVIDENCE > HISTORICAL_METADATA_RETAINED > RAW_EXPIRED_UNDER_POLICY > COMPLETE_EVIDENCE_AVAILABLE). No state implies the evidence can be rebuilt.
 */
import { classifyRetention, resolveRetentionPolicy, retentionInputsFromVerify, RETENTION_STATE_TEXT, type RetentionAssessment, type RetentionState } from '../../domain/enterprise/retention';
import { validateChunkManifest, verifyManifestAsync, deriveDatasetId, type DatasetKind } from '../../domain/enterprise/shardedEvidence';
import { canonicalJson, parseUtcIso } from '../../domain/enterprise/canonical';
import { readJobRecord } from '../../domain/enterprise/jobRecord';
import { RECORD_KINDS } from '../../domain/enterprise/governanceRecord';
import { getChunkValue } from '../../domain/enterprise/chunkAddress';
import { KEY_FAMILIES, MAX_KVS_TTL_DAYS, manifestKey } from '../../domain/enterprise/storageKeys';
import { LIST_PAGE_SIZE, type KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';

type MetaKv = KvStore & { getWithMeta?: (key: string) => Promise<{ value: unknown; expireAtMs: number | null } | undefined> };
const DAY = 86_400_000;
const SEVERITY: readonly RetentionState[] = ['INTEGRITY_VERIFICATION_FAILED', 'UNEXPECTED_MISSING_EVIDENCE', 'HISTORICAL_METADATA_RETAINED', 'RAW_EXPIRED_UNDER_POLICY', 'COMPLETE_EVIDENCE_AVAILABLE'];
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;

export interface DatasetRetention { datasetKind: DatasetKind; state: RetentionState; reasons: readonly string[]; ageDays: number | null; text: string; missingChunkIndexes: readonly number[] }
export type RunRetentionState =
  | { found: false; runId: string }
  | { found: true; runId: string; state: RetentionState; text: string; datasets: DatasetRetention[]; evidenceAsOfUtc: string | null; claims: RetentionAssessment['claims']; retainedMetadataScanComplete: boolean };

/** Live read: a value past its expiry reads as absent. */
async function liveGet(kv: MetaKv, key: string, nowMs: number): Promise<unknown> {
  if (typeof kv.getWithMeta === 'function') { const r = await kv.getWithMeta(key); return r === undefined || (r.expireAtMs !== null && r.expireAtMs <= nowMs) ? undefined : r.value; }
  return kv.get(key);
}

async function retainedMetadataCites(kv: KvStore, runId: string, budget = 2000): Promise<{ cited: boolean; complete: boolean }> {
  let seen = 0;
  for (const kind of RECORD_KINDS) {
    let cursor: string | null = null;
    do {
      const page = await kv.list(KEY_FAMILIES[kind].prefix, cursor, LIST_PAGE_SIZE);
      for (const k of page.keys) {
        if (++seen > budget) return { cited: false, complete: false };
        const v = (await kv.get(k)) as { payload?: { runId?: unknown; evidenceRunId?: unknown } } | undefined;
        if (v?.payload?.runId === runId || v?.payload?.evidenceRunId === runId) return { cited: true, complete: true };
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  return { cited: false, complete: true };
}

export async function readRunRetentionState(runId: string, deps: { kv: KvStore; clock: Clock; auditDays?: number }): Promise<RunRetentionState> {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('RUN_ID_INVALID');
  const kv = deps.kv as MetaKv; const nowMs = deps.clock.nowMs();
  const win = resolveRetentionPolicy(deps.auditDays ?? MAX_KVS_TTL_DAYS);
  if (!win.ok) throw new Error(`RETENTION_POLICY_INVALID:${win.errors.join(',')}`);
  const rec = await readJobRecord(kv, runId);
  if (!rec) return { found: false, runId };
  const cites = await retainedMetadataCites(kv, runId);
  const datasets: DatasetRetention[] = []; const assessments: RetentionAssessment[] = [];
  for (const kind of rec.job.expectedDatasets) {
    const id = deriveDatasetId(rec.snapshotId, kind);
    const raw = await liveGet(kv, manifestKey(id), nowMs);
    let a;
    if (raw === undefined) {
      a = classifyRetention({ manifest: null, chunkPresence: [], hashVerification: 'MATCH', nowMs, policy: win.value, retainedMetadataPresent: cites.cited, evidenceCreatedAtUtc: rec.job.createdAtUtc });
    } else {
      const v = validateChunkManifest(raw);
      if (!v.ok) a = classifyRetention({ manifest: raw, chunkPresence: [], hashVerification: 'MISMATCH', nowMs, policy: win.value, retainedMetadataPresent: cites.cited, evidenceCreatedAtUtc: rec.job.createdAtUtc });
      else {
        const created = parseUtcIso(v.value.createdAtUtc) ?? nowMs;
        const rawExpired = Math.floor((nowMs - created) / DAY) >= win.value.rawDays;
        const reader = { readChunk: async (datasetId: string, index: number, sha256?: string): Promise<string | null> => { if (rawExpired) return null; const c = await getChunkValue((k) => liveGet(kv, k, nowMs), datasetId, index, sha256); return c === undefined ? null : canonicalJson(c as never); } };
        const ver = await verifyManifestAsync(v.value, reader);
        const inp = retentionInputsFromVerify(ver, v.value.chunks.length);
        a = classifyRetention({ manifest: raw, chunkPresence: inp.chunkPresence, hashVerification: inp.hashVerification, nowMs, policy: win.value, retainedMetadataPresent: cites.cited, evidenceCreatedAtUtc: v.value.createdAtUtc });
      }
    }
    if (!a.ok) throw new Error(`RETENTION_CLASSIFICATION_REFUSED:${a.errors.join(',')}`);
    assessments.push(a.value);
    datasets.push({ datasetKind: kind, state: a.value.state, reasons: a.value.reasons, ageDays: a.value.ageDays, text: RETENTION_STATE_TEXT[a.value.state], missingChunkIndexes: a.value.missingChunkIndexes });
  }
  const state = SEVERITY.find((s) => datasets.some((d) => d.state === s)) ?? 'UNEXPECTED_MISSING_EVIDENCE';
  const worst = assessments.find((x) => x.state === state);
  return { found: true, runId, state, text: RETENTION_STATE_TEXT[state], datasets, evidenceAsOfUtc: worst?.evidenceAsOfUtc ?? null, claims: (worst ?? assessments[0]).claims, retainedMetadataScanComplete: cites.complete };
}
