/**
 * Items 1 (every reader of a stored piece compares it with the manifest), 3 (a storage-read pause is passed on by name, never turned into "damaged" or "no run").
 * Each test was written to FAIL before its repair (see the an earlier change report).
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { evaluateCommittedRun } from '../../../../src/infra/enterprise/collectionEvaluation';
import { chunkKeyAddr, manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { deriveDatasetId } from '../../../../src/domain/enterprise/shardedEvidence';
import { materializeShardedSnapshot } from '../../../../src/infra/enterprise/shardedSnapshot';
import { latestRun, deepDescriptorOutcome } from '../../../../src/infra/enterprise/inventoryService';
import { unitClaimingReads } from '../../../../src/infra/enterprise/readBudgetLedger';
import { utilisationReview } from '../../../../src/infra/enterprise/accessIntelService';

const who = { accountId: 'SYN_admin' };
export async function collected(name: string) {
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name, users: 60, projects: 12, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `${name}-0001`, collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  return { a, jobId: last.data.job.jobId as string };
}
const nonLedger = (a: any) => (a.rt.world.kvs.rawKeys('') as string[]).filter((k) => !k.startsWith('ft:gov:v1:rbud:')).sort();

describe('item 1: evaluation compares every piece with its manifest', () => {
  it('an altered projects piece (valid shape, other content): nothing is evaluated, nothing is written, the answer is NAMED', async () => {
    const { a, jobId } = await collected('r8eval');
    const kv = a.rt.kv; const man: any = await kv.get(manifestKey(deriveDatasetId(jobId, 'projects')));
    const ref = man.chunks[0]; const key = chunkKeyAddr(deriveDatasetId(jobId, 'projects'), 0, ref.sha256.slice(0, 8));
    const orig: any = await kv.get(key); expect(orig?.items?.length).toBeGreaterThan(0);
    await kv.set(key, { ...orig, items: orig.items.map((x: any, i: number) => (i === 0 ? { ...x, name: 'ALTERED' } : x)) });
    const before = nonLedger(a);
    const r: any = await evaluateCommittedRun({ kv, clock: a.rt.clock ?? { nowMs: () => a.rt.world.clock.now() }, runId: jobId, previousRunId: null });
    expect(r.status).toBe('NOT_EVALUATED_INTEGRITY'); expect(r.policyRecord).toBeNull(); expect(r.driftRecord).toBeNull();
    expect(nonLedger(a), 'no governance record was written').toEqual(before);
  }, 120_000);
  it('an untouched run is still evaluated', async () => {
    const { a, jobId } = await collected('r8evalok');
    const r: any = await evaluateCommittedRun({ kv: a.rt.kv, clock: { nowMs: () => a.rt.world.clock.now() }, runId: jobId, previousRunId: null });
    expect(['EVALUATED']).toContain(r.status);
  }, 120_000);
});

/** a store whose piece reads claim from a ledger that has no units left in this minute */
const exhausted = (a: any) => unitClaimingReads(a.rt.kv, { nowMs: () => a.rt.world.clock.now(), budget: 24, tag: 't' });
async function useUp(kv: any) { const k = Object.keys((await import('../../../../src/domain/enterprise/storageKeys')).KEY_FAMILIES); void k; }

describe('item 3: a storage-read pause is passed on by name, never read as damage or as "no run"', () => {
  it('materializeShardedSnapshot, latestRun, deepDescriptorOutcome and accountCountsOf let KV_READ_BUDGET through', async () => {
    const { a, jobId } = await collected('r8pause');
    // budget 24 = one claim of 24 units per minute: the second piece read of the minute is a pause
    const kv: any = exhausted(a);
    await expect(materializeShardedSnapshot(kv, jobId)).rejects.toMatchObject({ code: 'KV_READ_BUDGET', retryable: true });
    await expect(latestRun(exhausted(a), false)).rejects.toMatchObject({ code: 'KV_READ_BUDGET' });
    await expect(deepDescriptorOutcome(exhausted(a), jobId, new Date(a.rt.world.clock.now()).toISOString())).rejects.toMatchObject({ code: 'KV_READ_BUDGET' });
    await expect(utilisationReview(exhausted(a))).rejects.toMatchObject({ code: 'KV_READ_BUDGET' });
  }, 120_000);
  it('latestRun names the newer run it passed over when that run is damaged', async () => {
    const { a, jobId } = await collected('r8newer');
    const kv = a.rt.kv; const man: any = await kv.get(manifestKey(deriveDatasetId(jobId, 'projects')));
    const key = chunkKeyAddr(deriveDatasetId(jobId, 'projects'), 0, man.chunks[0].sha256.slice(0, 8)); const orig: any = await kv.get(key);
    await kv.set(key, { ...orig, items: orig.items.map((x: any, i: number) => (i === 0 ? { ...x, name: 'ALTERED' } : x)) });
    const r: any = await latestRun(kv, false);
    expect(r.status).toBe('NONE'); expect(r.newerRunsSkipped).toEqual([{ runId: jobId, reason: 'INTEGRITY:HASH_MISMATCH' }]);
  }, 120_000);
});

describe('item 4: basis, read times and the paging disclosure are on every surface', () => {
  it('the sharded summary of the accounts dataset says what was established, when it was read and what cannot be excluded', async () => {
    const { a, jobId } = await collected('r8basis');
    const s: any = await materializeShardedSnapshot(a.rt.kv, jobId); expect(s.status).toBe('OK');
    const acc = s.snapshot?.collection?.coverage?.accounts ?? s.snapshot?.coverage?.accounts; expect(acc, JSON.stringify(Object.keys(s))).toBeDefined();
    expect(acc.summary).toMatch(/Basis: ALL_PAGES_READ_NO_SHIFT_SEEN\. Read from \d{4}-\d\d-\d\dT[0-9:.]+Z to \d{4}-\d\d-\d\dT[0-9:.]+Z\. Accounts added or removed while the pages were read cannot be excluded\./);
    expect((s.snapshot?.collection?.coverage ?? s.snapshot?.coverage)?.projects?.summary).toMatch(/Basis: .*Read from .* to /);
  }, 120_000);
});
