/**
 * Lane 2 / (2) persistent checkpoint contract (cursor per dataset, chunk progress, counters; corruption and regression detection)
 * and the time-budget manager (soft / hard budgets, injected clock, clock regression).
 */
import { describe, it, expect } from 'vitest';
import {
  buildCheckpoint, initialCheckpoint, validateCheckpoint, checkProgression, emptyProgress, nextPendingKey, checkpointFinished, sealedKeys, COLLECTION_ORDER, ZERO_COUNTERS, type Checkpoint,
} from '../../../../src/domain/enterprise/collection/checkpoint';
import { TimeBudget, BUDGETS, BatchLatencyEstimator, BudgetExceededError, leaseCoversBatch } from '../../../../src/domain/enterprise/collection/timeBudget';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { advance } from './support/fixtures.mts';

const JOB = 'a'.repeat(64), PLAN = 'b'.repeat(64);
const init = (): Checkpoint => {
  const r = initialCheckpoint(JOB, PLAN, { collect: ['accounts', 'projects'], notAttempted: [{ kind: 'projectRoles', reason: 'NO_ADMIN_CONTEXT' }] });
  if (!r.ok) throw new Error((r.errors ?? []).join());
  return r.value;
};

describe('checkpoint contract', () => {
  it('initial checkpoint: planned datasets PENDING, un-attempted ones recorded with their reason, hash sealed, frozen', () => {
    const c = init();
    expect(c.datasets.accounts.status).toBe('PENDING');
    expect(c.datasets.projectRoles).toMatchObject({ status: 'NOT_ATTEMPTED', failureCode: 'NO_ADMIN_CONTEXT' });
    expect(c.batchIndex).toBe(0);
    expect(c.checkpointHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(c)).toBe(true);
    expect(c.datasets.permissionSchemes).toBeUndefined();
  });
  it('is deterministic and key-order independent', () => {
    expect(init().checkpointHash).toBe(init().checkpointHash);
    const a = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 0, datasets: { accounts: emptyProgress(), projects: emptyProgress() }, counters: ZERO_COUNTERS, bufferHash: null });
    const b = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 0, datasets: { projects: emptyProgress(), accounts: emptyProgress() }, counters: ZERO_COUNTERS, bufferHash: null });
    expect(a.value?.checkpointHash).toBe(b.value?.checkpointHash);
  });
  it('detects every kind of corruption: flipped field, truncated record, unknown field, wrong hash, impossible status combination', () => {
    const c = advance(init(), 'accounts', 50);
    expect(validateCheckpoint(c).ok).toBe(true);
    expect(validateCheckpoint({ ...c, counters: { ...c.counters, jiraCalls: c.counters.jiraCalls + 1 } }).errors).toContain('CHECKPOINT_HASH_MISMATCH');
    expect(validateCheckpoint({ ...c, datasets: { ...c.datasets, accounts: { ...c.datasets.accounts, cursor: { kind: 'OFFSET', startAt: 7 } } } }).errors).toContain('CHECKPOINT_HASH_MISMATCH');
    const { datasets: _d, counters: _c, ...truncated } = c as any;   // a record cut short (fields missing)
    expect(validateCheckpoint(truncated).ok).toBe(false);
    expect(validateCheckpoint({ ...c, extra: 1 }).ok).toBe(false);
    expect(validateCheckpoint({ ...c, checkpointHash: 'z'.repeat(64) }).ok).toBe(false);
    expect(validateCheckpoint(null).errors).toContain('CHECKPOINT_INVALID_SHAPE');
    const sealedNoManifest = { ...c.datasets.accounts, status: 'SEALED' as const, coverageState: 'COMPLETE' as const, sealedManifestHash: null };
    expect(buildCheckpoint({ ...c, datasets: { ...c.datasets, accounts: sealedNoManifest } }).errors).toContain('SEALED_WITHOUT_MANIFEST_OR_COVERAGE:accounts');
    const pendingWithProgress = { ...emptyProgress(), recordsCollected: 3 };
    expect(buildCheckpoint({ ...c, datasets: { ...c.datasets, accounts: pendingWithProgress } }).errors).toContain('PENDING_WITH_PROGRESS:accounts');
    const completeWithAnomaly = { ...c.datasets.accounts, status: 'SEALED' as const, coverageState: 'COMPLETE' as const, sealedManifestHash: 'c'.repeat(64), anomaly: 'REPEATED_PAGE' };
    expect(buildCheckpoint({ ...c, datasets: { ...c.datasets, accounts: completeWithAnomaly } }).errors).toContain('COMPLETE_WITH_ANOMALY:accounts');
  });
  it('never echoes a hostile value in an error', () => {
    const r = validateCheckpoint({ ...init(), jobId: 'user@example.com' });
    expect(JSON.stringify(r.errors)).not.toContain('example.com');
  });
  it('progression: adjacent batch index, monotone cursor, chunks, records and counters; SEALED datasets are immutable', () => {
    const c0 = init(), c1 = advance(c0, 'accounts', 50), c2 = advance(c1, 'accounts', 50);
    expect(checkProgression(c0, c1)).toEqual([]);
    expect(checkProgression(c1, c2)).toEqual([]);
    expect(checkProgression(c2, c1)).toEqual(expect.arrayContaining(['BATCH_INDEX_NOT_ADJACENT', 'CURSOR_REGRESSED:accounts', 'RECORDS_REGRESSED:accounts', 'CHUNKS_WRITTEN_REGRESSED:accounts']));
    const sealed = advance(c1, 'accounts', 5, { seal: { state: 'COMPLETE' } });
    const tampered = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: sealed.batchIndex + 1, datasets: { ...sealed.datasets, accounts: { ...sealed.datasets.accounts, recordsCollected: 999 } }, counters: sealed.counters, bufferHash: null }).value as Checkpoint;
    expect(checkProgression(sealed, tampered)).toContain('SEALED_DATASET_CHANGED:accounts');
    expect(checkProgression(c1, { ...c2, jobId: 'c'.repeat(64) } as Checkpoint)).toContain('JOB_ID_CHANGED');
    expect(checkProgression(null, c1)).toEqual([]);
    expect(checkProgression(null, advance(c2, 'accounts', 1))).toContain('FIRST_CHECKPOINT_BATCH_INDEX_INVALID');
  });
  it('a failed dataset cannot be revived and an anomaly cannot be cleared by a later checkpoint', () => {
    const c0 = init();
    const failed = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 1, datasets: { ...c0.datasets, accounts: { ...c0.datasets.accounts, status: 'FAILED', failureCode: 'HTTP_500' } }, counters: ZERO_COUNTERS, bufferHash: null }).value as Checkpoint;
    const revived = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 2, datasets: { ...failed.datasets, accounts: { ...failed.datasets.accounts, status: 'IN_PROGRESS', failureCode: null, cursor: { kind: 'OFFSET', startAt: 1 }, chunksWritten: 1, recordsCollected: 1 } }, counters: ZERO_COUNTERS, bufferHash: null }).value as Checkpoint;
    expect(checkProgression(failed, revived)).toContain('FAILED_DATASET_REVIVED:accounts');
    const anomalous = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 1, datasets: { ...c0.datasets, accounts: { ...c0.datasets.accounts, status: 'IN_PROGRESS', anomaly: 'REPEATED_PAGE', cursor: { kind: 'OFFSET', startAt: 5 }, chunksWritten: 1, recordsCollected: 5 } }, counters: ZERO_COUNTERS, bufferHash: null }).value as Checkpoint;
    const cleared = buildCheckpoint({ jobId: JOB, planHash: PLAN, batchIndex: 2, datasets: { ...anomalous.datasets, accounts: { ...anomalous.datasets.accounts, anomaly: null, cursor: { kind: 'OFFSET', startAt: 6 }, chunksWritten: 2, recordsCollected: 6 } }, counters: ZERO_COUNTERS, bufferHash: null }).value as Checkpoint;
    expect(checkProgression(anomalous, cleared)).toContain('ANOMALY_CLEARED:accounts');
  });
  it('helpers: finished, sealed keys, next pending key follows the collection order', () => {
    let c = init();
    expect(checkpointFinished(c)).toBe(false);
    expect(nextPendingKey(c, COLLECTION_ORDER)).toBe('accounts');
    c = advance(c, 'accounts', 5, { seal: { state: 'COMPLETE' } });
    expect(sealedKeys(c)).toEqual(['accounts']);
    expect(nextPendingKey(c, COLLECTION_ORDER)).toBe('projects');
    c = advance(c, 'projects', 5, { seal: { state: 'UNKNOWN' } });
    expect(checkpointFinished(c)).toBe(true);
    expect(nextPendingKey(c, COLLECTION_ORDER)).toBeNull();
  });
});

describe('time budget (injected clock)', () => {
  const clock = (start: number) => { let t = start; return { clock: { nowMs: () => t }, set: (v: number) => { t = v; }, add: (d: number) => { t += d; } }; };
  it('canStartBatch is true only while now + p95 + write margin < soft budget', () => {
    const c = clock(1_000_000);
    const b = TimeBudget.of(c.clock, 'ADMIN_UI');
    expect(BUDGETS.ADMIN_UI).toMatchObject({ softMs: 15_000, hardMs: 20_000 });
    expect(b.canStartBatch(5_000)).toBe(true);
    c.add(8_000);
    expect(b.canStartBatch(5_000)).toBe(true);     // 8000 + 5000 + 1500 < 15000
    c.add(1_000);
    expect(b.canStartBatch(5_000)).toBe(false);    // 9000 + 5000 + 1500 >= 15000? 15500 >= 15000
    expect(b.remainingSoftMs()).toBe(6_000);
    c.add(6_000);
    expect(b.softExceeded()).toBe(true);
    expect(b.hardExceeded()).toBe(false);
    c.add(5_000);
    expect(b.hardExceeded()).toBe(true);
    expect(() => b.assertWithinHard()).toThrow(BudgetExceededError);
  });
  it('queue consumer and pump budgets are below the platform limits; a bad p95 is treated as the per-batch cap, never as zero', () => {
    expect(BUDGETS.QUEUE_CONSUMER.hardMs).toBeLessThan(300_000);
    expect(BUDGETS.PUMP.hardMs).toBeLessThan(55_000);
    const b = TimeBudget.of(clock(0).clock, 'QUEUE_CONSUMER');
    expect(b.canStartBatch(Number.NaN)).toBe(true);
    expect(b.canStartBatch(-5)).toBe(true);
    expect(b.canStartBatch(Number.POSITIVE_INFINITY)).toBe(true);
    const near = clock(0); const bb = TimeBudget.of(near.clock, 'QUEUE_CONSUMER'); near.add(BUDGETS.QUEUE_CONSUMER.softMs - COLLECTION_POLICY.maxBatchMs + 1);
    expect(bb.canStartBatch(Number.NaN)).toBe(false);
  });
  it('a clock that goes BACKWARDS never extends the budget: elapsed time is the high-water mark', () => {
    const c = clock(5_000_000);
    const b = TimeBudget.of(c.clock, 'ADMIN_UI');
    c.add(14_000);
    expect(b.elapsedMs()).toBe(14_000);
    c.set(5_000_000);                       // regression to the start
    expect(b.elapsedMs()).toBe(14_000);
    expect(b.canStartBatch(10)).toBe(false);
    c.set(5_000_000 + 15_500);
    expect(b.softExceeded()).toBe(true);
  });
  it('rejects an invalid budget spec', () => {
    expect(() => new TimeBudget(clock(0).clock, { softMs: 10, hardMs: 5, writeMarginMs: 0 })).toThrow('BUDGET_SPEC_INVALID');
    expect(() => new TimeBudget(clock(0).clock, { softMs: 0, hardMs: 5, writeMarginMs: 0 })).toThrow('BUDGET_SPEC_INVALID');
  });
  it('the batch estimator starts pessimistic, converges to the observed duration, ignores unusable observations and stays within the cap', () => {
    const e = new BatchLatencyEstimator();
    expect(e.p95Ms()).toBe(COLLECTION_POLICY.maxBatchMs);
    for (let i = 0; i < 40; i++) e.observe(2_000);
    expect(e.p95Ms()).toBeGreaterThanOrEqual(3_000);
    expect(e.p95Ms()).toBeLessThan(3_200);
    const before = e.p95Ms();
    e.observe(Number.NaN); e.observe(-1); e.observe(Number.POSITIVE_INFINITY);
    expect(e.p95Ms()).toBe(before);
    e.observe(10 ** 9);
    expect(e.p95Ms()).toBeLessThanOrEqual(COLLECTION_POLICY.maxBatchMs);
    expect(() => new BatchLatencyEstimator(0)).toThrow();
  });
  it('a holder may start another batch only if the lease still covers the batch plus the margin', () => {
    const B = COLLECTION_POLICY.maxBatchMs, M = COLLECTION_POLICY.leaseMarginMs;
    expect(leaseCoversBatch(120_000, 0, B)).toBe(true);
    expect(leaseCoversBatch(100_000, 100_000 - (B + M), B)).toBe(true);        // remaining = batch + margin
    expect(leaseCoversBatch(100_000, 100_000 - (B + M) + 1, B)).toBe(false);   // one millisecond short
    expect(leaseCoversBatch(100_000, 100_000 - (B + M) + 1, 10 * B)).toBe(false);   // a larger p95 is clamped to the batch cap, never above
  });
});
