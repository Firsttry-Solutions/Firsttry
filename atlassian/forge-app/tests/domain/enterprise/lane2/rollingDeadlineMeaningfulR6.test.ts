/** The rolling deadline moves only for MEANINGFUL progress, and the absolute deadline is enforced independently of the stored (movable) deadline. */
import { describe, it, expect } from 'vitest';
import { buildCheckpoint } from '../../../../src/domain/enterprise/collection/checkpoint';
import { transitionJob, absoluteDeadlineMs, deadlineOf, progressMeasure } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { COLLECTION_POLICY, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { T0, newJob, apply, acquire, advance } from './support/fixtures.mts';

const idle = (cp: any) => { const r = buildCheckpoint({ jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: cp.datasets, counters: { ...cp.counters, batches: cp.counters.batches + 1, jiraCalls: cp.counters.jiraCalls + 1 }, bufferHash: null }); if (!r.ok) throw new Error(r.errors?.join()); return r.value; };

describe('rolling deadline: meaningful progress only', () => {
  it('a checkpoint that changes only counters and the batch number does NOT move the deadline; one that adds records does', () => {
    let job = newJob(); const a = acquire(job, T0 + 1000); job = a.job; const d0 = job.deadlineAtMs;
    let cp = idle(job.checkpoint);
    job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq });
    expect(job.deadlineAtMs, 'an empty step is not progress').toBe(d0);
    cp = advance(cp, 'accounts', 50);
    job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 3000, expectedSeq: job.seq });
    expect(job.deadlineAtMs, 'records read move it').toBe(T0 + 3000 + COLLECTION_POLICY.fullNoProgressMs);
  });
  it('a checkpoint whose hash changes but which reads nothing more (a restart-style reset after saved work, or only an anomaly note) does NOT move the deadline', () => {
    let job = newJob(); const a = acquire(job, T0 + 1000); job = a.job;
    const cp = advance(job.checkpoint, 'accounts', 50);
    job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq });
    const d1 = job.deadlineAtMs;
    const noted = buildCheckpoint({ jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: { ...cp.datasets, accounts: { ...cp.datasets.accounts, anomaly: 'SHORT_PAGE' } }, counters: { ...cp.counters, batches: cp.counters.batches + 1 }, bufferHash: null });
    if (!noted.ok) throw new Error(noted.errors?.join());
    job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: noted.value, continue: true, nowMs: T0 + 3000, expectedSeq: job.seq });
    expect(job.lastProgressAtMs, 'the checkpoint did change (the no-progress clock saw it)').toBe(T0 + 3000);
    expect(job.deadlineAtMs, 'but nothing more was read, so the rolling deadline did not move').toBe(d1);
  });
  it('a listing restart (records back to 0) is not progress', () => {
    const cp0 = advance(advance(newJob().checkpoint, 'accounts', 50), 'accounts', 50);
    const reset = idle({ ...cp0, datasets: { ...cp0.datasets, accounts: { ...cp0.datasets.accounts, cursor: { kind: 'OFFSET', startAt: 0 }, chunksWritten: 0, recordsCollected: 0, lastChunkSha256: null, chunkShas: '', listingRestarts: 1 } } });
    expect(progressMeasure(reset)).toBeLessThan(progressMeasure(cp0));
  });
  it('the absolute deadline is computed from the creation time and the policy, whatever the stored deadline says', () => {
    const job = newJob(); const tampered = { ...job, deadlineAtMs: job.createdAtMs + 400 * 24 * HOUR_MS };
    expect(absoluteDeadlineMs(tampered)).toBe(job.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs);
    expect(deadlineOf(tampered)).toBe(job.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs);
    const r = transitionJob({ ...tampered, state: 'QUEUED' } as any, { type: 'ACQUIRE', holderId: 'h1', nowMs: job.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs + 1, expectedSeq: job.seq } as any);
    expect(r.status === 'APPLIED' ? (r as any).job.state : r.status, 'a stored deadline past the cap cannot keep a job running').not.toBe('RUNNING');
  });
  it('a long chain of small real progress steps never moves the deadline past the absolute cap', () => {
    let job = newJob(); let now = T0; const a = acquire(job, now + 1000); job = a.job; let cp = job.checkpoint;
    const cap = job.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs;
    for (let i = 0; i < 40; i++) { now = T0 + (i + 1) * 20 * HOUR_MS; cp = advance(cp, 'accounts', 1); const r = transitionJob(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: now, expectedSeq: job.seq } as any); if (r.status !== 'APPLIED') break; job = (r as any).job; expect(job.deadlineAtMs).toBeLessThanOrEqual(cap); }
  });
});
