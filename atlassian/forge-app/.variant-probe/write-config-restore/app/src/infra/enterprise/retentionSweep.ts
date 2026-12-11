/**
 * Retention sweep executor (R66 Integration A item 3): plan (planRetentionSweep, injected clock) + execute. Application-managed expiry for what the platform TTL does not
 * reach (an audit period configured below 365 d, records written without a TTL); it never replaces the TTL. SAFETY RULES, each re-checked at execution time against the
 * injected clock (a stale plan cannot delete newer data):
 *   - a key is deleted only if its TTL class has expired: raw families (chunks, checkpoints) at 90 d of the owning run's age; every other key of a run, and standalone governance
 *     records, only at the audit period; control records (no-expiry class) and unregistered keys are never deleted;
 *   - a standalone record that names a COMMITTED run which has not itself passed the audit period is kept (REFERENCED_BY_LIVE_RUN);
 *   - legacy single-value snapshots are NOT touched: the old path (purgeExpiredSnapshots / the deletion tool) owns them; the count is reported;
 *   - deletes are fenced (check before each), bounded per invocation (maxKeys) and resumable: running again plans again from storage.
 * The job record of a whole-run expiry is deleted LAST (enumerateRunKeys ordering), so an interrupted sweep is re-derivable.
 */
import { evidenceRawDays } from '../../domain/enterprise/evidenceTtl';
import { planRetentionSweep, ttlAssignment, type RetentionPolicy } from '../../domain/enterprise/runKeys';
import { readJobRecord } from '../../domain/enterprise/jobRecord';
import { isRateLimited, retryAfterOf, type Fence, type KvStore } from '../../domain/enterprise/kvPort';
import { NO_EXPIRY_CLASS, TTL_CLASSES, familyForKey } from '../../domain/enterprise/storageKeys';
import { parseUtcIso, sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import type { AuditEvent, Clock } from '../../domain/enterprise/sharedContracts';
import { DELETE_JOB_KEY } from '../kvlock';

const DAY = 86_400_000;
export type SweepSkipReason = 'NOT_EXPIRED_AT_EXECUTION' | 'REFERENCED_BY_LIVE_RUN' | 'NO_EXPIRY_CLASS' | 'UNREGISTERED_KEY' | 'RUN_NOT_FOUND';
export type SweepResult =
  | { status: 'OK'; deleted: number; skipped: Array<{ key: string; reason: SweepSkipReason }>; legacyLeftToLegacyPath: number; complete: boolean; scanTruncated: boolean; audit: AuditEvent[] }
  | { status: 'REFUSED'; code: 'INPUT_INVALID' | 'AUDIT_DAYS_EXCEEDS_KVS_TTL' | 'STALE_FENCE' | 'DELETION_IN_PROGRESS'; details: string[] }
  | { status: 'RATE_LIMITED'; deleted: number; retryAfterSeconds: number | null; resumable: true };

const audit = (clock: Clock, deleted: number, hash: string): AuditEvent => ({
  eventId: `ev_${sha256Hex(`EVIDENCE_RETENTION_SWEPT\n${hash}\n${deleted}`).slice(0, 32)}`, occurredAtUtc: new Date(clock.nowMs()).toISOString(), kind: 'EVIDENCE_RETENTION_SWEPT', actor: NO_ACTOR,
  capability: 'DELETE_EVIDENCE', outcome: 'ALLOWED', subjectRef: null, evidenceContentHash: hash, reasonCode: null,
});

export async function executeRetentionSweep(kv: KvStore, deps: { fence: Fence; clock: Clock }, policy: RetentionPolicy = {}, opts: { maxKeys?: number; maxScanKeys?: number } = {}): Promise<SweepResult> {
  const maxKeys = opts.maxKeys ?? 200;
  if (!deps?.fence || !Number.isInteger(deps.fence.token) || deps.fence.token < 1 || !deps.clock || !Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > 1000) return { status: 'REFUSED', code: 'INPUT_INVALID', details: [] };
  if ((await kv.get(DELETE_JOB_KEY)) !== undefined) return { status: 'REFUSED', code: 'DELETION_IN_PROGRESS', details: [] };
  const now = deps.clock.nowMs();
  const plan = await planRetentionSweep(kv, now, policy, { maxScanKeys: opts.maxScanKeys });
  if (plan.status !== 'OK') return { status: 'REFUSED', code: plan.code, details: plan.details };
  const raw = evidenceRawDays();
  const targets: Array<{ key: string; kind: 'RUN_RAW' | 'RUN_AUDIT' | 'RECORD'; runId?: string }> = [];
  for (const r of plan.runs) for (const key of r.keys) targets.push({ key, kind: r.expired === 'RAW' ? 'RUN_RAW' : 'RUN_AUDIT', runId: r.runId });
  for (const r of plan.records) targets.push({ key: r.key, kind: 'RECORD' });
  const skipped: Array<{ key: string; reason: SweepSkipReason }> = []; let deleted = 0; let attempted = 0; let complete = true;
  const runAge = async (runId: string): Promise<number | null> => { const rec = await readJobRecord(kv, runId); const t = rec ? parseUtcIso(rec.job.createdAtUtc) : null; return t === null ? null : Math.floor((now - t) / DAY); };
  try {
    for (const t of targets) {
      const a = ttlAssignment(t.key); const fam = familyForKey(t.key);
      if (!a || !fam) { skipped.push({ key: t.key, reason: 'UNREGISTERED_KEY' }); continue; }
      if (a.ttlClass === NO_EXPIRY_CLASS) { skipped.push({ key: t.key, reason: 'NO_EXPIRY_CLASS' }); continue; }
      if (t.kind !== 'RECORD') {
        const age = await runAge(t.runId as string);
        if (age === null) { skipped.push({ key: t.key, reason: 'RUN_NOT_FOUND' }); continue; }
        const need = t.kind === 'RUN_RAW' ? raw : plan.auditDays;
        if (age < need) { skipped.push({ key: t.key, reason: 'NOT_EXPIRED_AT_EXECUTION' }); continue; }
      } else {
        const v = (await kv.get(t.key)) as { createdAtUtc?: unknown; payload?: { runId?: unknown; evidenceRunId?: unknown } } | undefined;
        const created = parseUtcIso(v?.createdAtUtc);
        if (v === undefined || created === null || Math.floor((now - created) / DAY) < plan.auditDays) { skipped.push({ key: t.key, reason: 'NOT_EXPIRED_AT_EXECUTION' }); continue; }
        const ref = typeof v.payload?.runId === 'string' ? v.payload.runId : typeof v.payload?.evidenceRunId === 'string' ? v.payload.evidenceRunId : null;
        if (ref) { const rec = await readJobRecord(kv, ref); const ra = await runAge(ref); if (rec && rec.job.state === 'COMMITTED' && ra !== null && ra < plan.auditDays) { skipped.push({ key: t.key, reason: 'REFERENCED_BY_LIVE_RUN' }); continue; } }
      }
      if (attempted >= maxKeys) { complete = false; break; }
      if (!(await deps.fence.check())) return { status: 'REFUSED', code: 'STALE_FENCE', details: [] };
      attempted++;
      await kv.delete(t.key); deleted++;
    }
  } catch (e) {
    if (isRateLimited(e)) return { status: 'RATE_LIMITED', deleted, retryAfterSeconds: retryAfterOf(e), resumable: true };
    throw e;
  }
  return { status: 'OK', deleted, skipped, legacyLeftToLegacyPath: plan.legacy.length, complete: complete && !plan.scanTruncated, scanTruncated: plan.scanTruncated, audit: deleted > 0 ? [audit(deps.clock, deleted, sha256Hex(targets.map((x) => x.key).join('\n')))] : [] };
}
