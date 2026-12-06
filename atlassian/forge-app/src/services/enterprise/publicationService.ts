/**
 * Publication service (R66 Integration A): composes publishDatasets / resumePublication with the real adapters and closes the unknown-outcome gap.
 *
 *  publishRun          refuses while a deletion job is open; runs publishDatasets; if the call THROWS (a platform error after an applied write: the response was lost) it does not
 *                      report a failure: it reads the durable job record. COMMITTED and presentable -> REPLAY_COMMITTED (reconciled); all dataset manifests verify -> resume
 *                      finishes it (register + commit); otherwise INTERRUPTED (resumable, nothing presentable). A kill ends the invocation: the next call with the same input
 *                      resumes from storage (idempotent). The original error is returned as the cause, never dropped.
 *  reconcileDrafts     periodic entry point for Lane B's scheduler: scans DRAFT jobs older than a lease window; each is resumed (finished when complete) or abandoned (swept).
 *                      A younger DRAFT is left alone; a job whose recorded fence token is newer than ours is protected by publication's own STALE_FENCE refusal.
 *  isPresentable       a run is presentable as committed ONLY when readPublicationState says so (marker + manifests + chunks verify + chain registration recorded).
 */
import { publishDatasets, resumePublication, readPublicationState, type PublicationInput, type PublicationResult, type PublicationState, type ResumeResult } from '../../domain/enterprise/publication';
import { isRateLimited, retryAfterOf, LIST_PAGE_SIZE, type KvStore, type PublicationDeps } from '../../domain/enterprise/kvPort';
import { parseJobRecord } from '../../domain/enterprise/jobRecord';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { DELETE_JOB_KEY } from '../../infra/kvlock';

export type ServicePublicationResult =
  | PublicationResult
  | { status: 'COMMITTED' | 'REPLAY_COMMITTED'; replay: true; reconciled: true; runId: string; runManifestHash: string; chain: unknown; audit: unknown[]; cause: string }
  | { status: 'INTERRUPTED'; runId: string; phase: PublicationState['phase']; resumable: true; cause: string }
  | { status: 'REFUSED'; code: 'DELETION_IN_PROGRESS'; details: string[] };

const causeText = (e: unknown): string => `${(e as { code?: unknown })?.code ?? (e as Error)?.name ?? 'ERROR'}`;

export async function deletionOpen(kv: KvStore): Promise<boolean> { return (await kv.get(DELETE_JOB_KEY)) !== undefined; }
export async function isPresentable(runId: string, kv: KvStore): Promise<boolean> { return (await readPublicationState(runId, kv)).presentable; }

export async function publishRun(input: PublicationInput, deps: PublicationDeps): Promise<ServicePublicationResult> {
  if (await deletionOpen(deps.kv)) return { status: 'REFUSED', code: 'DELETION_IN_PROGRESS', details: [] };
  try {
    return await publishDatasets(input, deps);
  } catch (e) {
    const runId = input?.job?.jobId;
    if (typeof runId !== 'string') throw e;
    let state: PublicationState;
    try { state = await readPublicationState(runId, deps.kv); } catch (readErr) { throw Object.assign(new Error(`PUBLICATION_OUTCOME_UNKNOWN_AND_UNREADABLE:${causeText(e)}`), { cause: readErr, originalError: e }); }
    if (state.phase === 'COMMITTED' && state.presentable) {
      const r = await resumePublication(runId, deps);
      if (r.status === 'COMMITTED' || r.status === 'REPLAY_COMMITTED') return { ...r, status: 'REPLAY_COMMITTED', replay: true, reconciled: true, cause: causeText(e) };
    }
    if (state.phase === 'DATA_COMPLETE') {
      const r = await resumePublication(runId, deps);
      if (r.status === 'COMMITTED' || r.status === 'REPLAY_COMMITTED') return { ...r, replay: true, reconciled: true, cause: causeText(e) };
      if (r.status === 'RATE_LIMITED') return { status: 'INTERRUPTED', runId, phase: state.phase, resumable: true, cause: 'RATE_LIMITED' };
    }
    return { status: 'INTERRUPTED', runId, phase: state.phase, resumable: true, cause: causeText(e) };
  }
}

export interface ReconcileOptions { leaseWindowMs: number; maxJobs?: number; cursor?: string | null }
export interface ReconcileEntry { runId: string; outcome: 'COMMITTED' | 'ABANDONED' | 'ALREADY_ABANDONED' | 'WITHIN_LEASE' | 'UNREADABLE' | 'REFUSED' | 'RATE_LIMITED'; code?: string }
export interface ReconcileResult { scanned: number; finished: number; abandoned: number; withinLease: number; unreadable: number; refused: number; entries: ReconcileEntry[]; nextCursor: string | null; stoppedBy: 'DONE' | 'BUDGET' | 'RATE_LIMITED' | 'DELETION_IN_PROGRESS'; retryAfterSeconds: number | null }

export async function reconcileDrafts(deps: PublicationDeps, o: ReconcileOptions): Promise<ReconcileResult> {
  if (!o || !Number.isInteger(o.leaseWindowMs) || o.leaseWindowMs < 60_000) throw new Error('RECONCILE_LEASE_WINDOW_INVALID');
  const maxJobs = o.maxJobs ?? 50;
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 500) throw new Error('RECONCILE_MAX_JOBS_INVALID');
  const res: ReconcileResult = { scanned: 0, finished: 0, abandoned: 0, withinLease: 0, unreadable: 0, refused: 0, entries: [], nextCursor: null, stoppedBy: 'DONE', retryAfterSeconds: null };
  if (await deletionOpen(deps.kv)) return { ...res, stoppedBy: 'DELETION_IN_PROGRESS' };
  const prefix = KEY_FAMILIES.JOB_STATE.prefix;
  let cursor: string | null = o.cursor ?? null;
  try {
    do {
      const page = await deps.kv.list(prefix, cursor, LIST_PAGE_SIZE);
      for (const key of page.keys) {
        if (res.scanned >= maxJobs) { return { ...res, nextCursor: cursor, stoppedBy: 'BUDGET' }; }
        res.scanned++;
        const runId = key.slice(prefix.length);
        const rec = parseJobRecord(await deps.kv.get(key), runId);
        if (!rec) { res.unreadable++; res.entries.push({ runId, outcome: 'UNREADABLE' }); continue; }
        if (rec.job.state === 'COMMITTED') continue;
        const created = parseUtcIso(rec.job.createdAtUtc);
        if (created !== null && deps.clock.nowMs() - created < o.leaseWindowMs) { res.withinLease++; res.entries.push({ runId, outcome: 'WITHIN_LEASE' }); continue; }
        const r: ResumeResult = await resumePublication(runId, deps);
        if (r.status === 'COMMITTED' || r.status === 'REPLAY_COMMITTED') { res.finished++; res.entries.push({ runId, outcome: 'COMMITTED' }); }
        else if (r.status === 'ABANDONED' || r.status === 'ALREADY_ABANDONED') { res.abandoned++; res.entries.push({ runId, outcome: r.status }); }
        else if (r.status === 'RATE_LIMITED') return { ...res, entries: [...res.entries, { runId, outcome: 'RATE_LIMITED' }], nextCursor: cursor, stoppedBy: 'RATE_LIMITED', retryAfterSeconds: r.retryAfterSeconds };
        else { res.refused++; res.entries.push({ runId, outcome: 'REFUSED', code: r.status === 'REFUSED' ? r.code : r.status }); }
      }
      cursor = page.nextCursor;
    } while (cursor);
  } catch (e) {
    if (isRateLimited(e)) return { ...res, nextCursor: cursor, stoppedBy: 'RATE_LIMITED', retryAfterSeconds: retryAfterOf(e) };
    throw e;
  }
  return res;
}
