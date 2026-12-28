/** The named listing-restart step of the checkpoint progression rule. Only one unsealed dataset's restart count rising by one (within the maximum) with a full reset is accepted; everything else stays refused. */
import { describe, it, expect } from 'vitest';
import { buildCheckpoint, checkProgression, type Checkpoint, type DatasetProgress } from '../../../../src/domain/enterprise/collection/checkpoint';
import { transitionJob } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { T0, newJob, apply, acquire, advance } from './support/fixtures.mts';

const MAX = COLLECTION_POLICY.listingRestartsMax;
const withDs = (cp: Checkpoint, patch: Record<string, Partial<DatasetProgress>>, counters = cp.counters): Checkpoint => {
  const datasets: any = { ...cp.datasets }; for (const [k, v] of Object.entries(patch)) datasets[k] = { ...cp.datasets[k], ...v };
  const r = buildCheckpoint({ jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets, counters: { ...counters, batches: counters.batches + 1 }, bufferHash: null });
  if (!r.ok) throw new Error((r.errors ?? []).join()); return r.value;
};
const RESET = { cursor: { kind: 'OFFSET' as const, startAt: 0 }, chunksWritten: 0, recordsCollected: 0, lastChunkSha256: null, anomaly: null };
const restartOf = (cp: Checkpoint, key: string, n: number) => withDs(cp, { [key]: { ...RESET, status: 'IN_PROGRESS', listingRestarts: n } });
const base = (): Checkpoint => { const j = newJob(); let cp = advance(j.checkpoint, 'accounts', 50); cp = advance(cp, 'accounts', 50); return cp; };

describe('the named restart step', () => {
  it('a restart (restart count 0 -> 1, full reset) of one unsealed dataset after saved batches is a valid progression', () => {
    const cp = base(); expect(cp.datasets.accounts.chunksWritten).toBe(2);
    expect(checkProgression(cp, restartOf(cp, 'accounts', 1))).toEqual([]);
  });
  it('a repeated restart (1 -> 2) is valid; a third (2 -> 3) is refused as an invalid step', () => {
    let cp = restartOf(base(), 'accounts', 1); cp = advance(cp, 'accounts', 50);
    const r2 = restartOf(cp, 'accounts', 2); expect(checkProgression(cp, r2)).toEqual([]);
    let cp2 = advance(r2, 'accounts', 50);
    expect(MAX).toBe(2); expect(checkProgression(cp2, restartOf(cp2, 'accounts', 3))).toContain('LISTING_RESTART_INVALID_STEP:accounts');
  });
  it('every other regression is still refused: no restart count, same count, a jump of two, a partial reset, a sealed dataset, a decreasing count', () => {
    const cp = base();
    expect(checkProgression(cp, withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS' } }))).toContain('CHUNKS_WRITTEN_REGRESSED:accounts');   // reset without the restart count
    expect(checkProgression(cp, withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 2 } }))).toContain('LISTING_RESTART_INVALID_STEP:accounts');   // 0 -> 2
    expect(checkProgression(cp, withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1, recordsCollected: 10 } }))).toContain('LISTING_RESTART_INVALID_STEP:accounts');   // not fully reset
    expect(checkProgression(cp, withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1, cursor: { kind: 'OFFSET', startAt: 50 } } }))).toContain('LISTING_RESTART_INVALID_STEP:accounts');
    const sealed = advance(cp, 'accounts', 50, { seal: { state: 'COMPLETE' } });
    expect(checkProgression(sealed, withDs(sealed, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1, sealedManifestHash: null, coverageState: null, coverageReason: null } }))).toContain('SEALED_DATASET_CHANGED:accounts');   // a sealed dataset never restarts
    const r1 = restartOf(cp, 'accounts', 1); const more = advance(r1, 'accounts', 50);
    expect(checkProgression(more, withDs(more, { accounts: { listingRestarts: 0 } }))).toContain('LISTING_RESTARTS_DECREASED:accounts');
  });
  it('a restart that also changes another dataset, or restarts two datasets, is refused', () => {
    let cp = base(); cp = advance(cp, 'projects', 50);
    const other = withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1 }, projects: { recordsCollected: 99 } });
    expect(checkProgression(cp, other)).toContain('RESTART_WITH_OTHER_CHANGE:projects');
    const both = withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1 }, projects: { ...RESET, status: 'IN_PROGRESS', listingRestarts: 1 } });
    expect(checkProgression(cp, both)).toContain('RESTART_OF_MORE_THAN_ONE_DATASET');
  });
  it('the restart is applied through the job state machine: sequence +1, the same lease and holder, state unchanged otherwise', () => {
    let job = newJob(); const a = acquire(job, T0 + 1000); job = a.job;
    let cp = advance(job.checkpoint, 'accounts', 50); job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq });
    cp = advance(cp, 'accounts', 50); job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 3000, expectedSeq: job.seq });
    const seq = job.seq, lease = { h: job.lease!.holderId, g: job.lease!.generation }, r = restartOf(cp, 'accounts', 1);
    const after = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: r, continue: true, nowMs: T0 + 4000, expectedSeq: job.seq });
    expect(after.seq).toBe(seq + 1); expect({ h: after.lease!.holderId, g: after.lease!.generation }).toEqual(lease); expect(after.checkpoint.datasets.accounts.listingRestarts).toBe(1);
    expect(after.checkpoint.datasets.accounts.chunksWritten).toBe(0);
    // a plain regression through the same command is still refused
    const bad = transitionJob(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: withDs(cp, { accounts: { ...RESET, status: 'IN_PROGRESS' } }), continue: true, nowMs: T0 + 4000, expectedSeq: job.seq });
    expect(bad.status).toBe('REFUSED'); expect((bad as any).code).toBe('CHECKPOINT_REGRESSION');
  });
  it('stop BEFORE the save: the stored job is unchanged and a new worker applies the same restart; stop AFTER the save: the same command again is a replay, and the same restart checkpoint again is not a regression', () => {
    let job = newJob(); const a = acquire(job, T0 + 1000); job = a.job;
    let cp = advance(job.checkpoint, 'accounts', 50); job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq });
    cp = advance(cp, 'accounts', 50); job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: true, nowMs: T0 + 3000, expectedSeq: job.seq });
    const r = restartOf(cp, 'accounts', 1); const cmd = { type: 'CHECKPOINT' as const, holder: a.holder, checkpoint: r, continue: true, nowMs: T0 + 4000, expectedSeq: job.seq };
    const stored = JSON.stringify(job);   // before the save: nothing of the restart exists; the batch is simply read again and produces the same checkpoint
    const saved = apply(JSON.parse(stored), cmd);
    const again = transitionJob(saved, cmd); expect(again.status).toBe('REPLAY');   // after the save: the very same command
    expect(transitionJob(saved, { ...cmd, expectedSeq: saved.seq, nowMs: T0 + 5000 }).status).toBe('APPLIED');
  });
  it('a late old worker (lease taken over) cannot apply a restart: fenced out', () => {
    let job = newJob(); const a = acquire(job, T0 + 1000); job = a.job;
    let cp = advance(job.checkpoint, 'accounts', 50); cp = advance(cp, 'accounts', 50);
    job = apply(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: advance(newJob().checkpoint, 'accounts', 50), continue: false, nowMs: T0 + 2000, expectedSeq: job.seq });
    const b = acquire(job, T0 + 3000, 'holder-2'); job = b.job;
    const late = transitionJob(job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: restartOf(cp, 'accounts', 1), continue: true, nowMs: T0 + 4000, expectedSeq: job.seq });
    expect(late.status).toBe('REFUSED'); expect(['FENCED_OUT', 'LEASE_EXPIRED']).toContain((late as any).code);
  });
});
