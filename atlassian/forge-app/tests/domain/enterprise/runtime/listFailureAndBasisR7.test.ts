/**
 * an earlier change, items 2, 3 and 4.
 *  2  a list that is too big for one step fails THAT list only (named); the lists that completed are published.
 *  3  a COMPLETE accounts listing states only what was established (ALL_PAGES_READ_NO_SHIFT_SEEN) with its read times, stored with the evidence; never "every account".
 *  4  the first read time is null when it was not stored (the job record is gone and the evidence carries none); it is never replaced by a seal time. It is stored WITH the evidence.
 */
import { describe, it, expect } from 'vitest';
import { CollectionExecutor, MemoryBoundExceeded, KvReadBudgetBatchTooLarge } from '../../../../src/infra/enterprise/collectionExecutor';
import { initialCheckpoint } from '../../../../src/domain/enterprise/collection/checkpoint';
import { readTimesBasis, firstReadOfBasis, ACCOUNTS_BASIS } from '../../../../src/domain/enterprise/collection/planner';
import { collectionStatusView } from '../../../../src/domain/enterprise/collection/status';
import { defaultStalenessRules } from '../../../../src/domain/enterprise/collection/planner';
import { coverageRecordsOfRun } from '../../../../src/infra/enterprise/collectionEvaluation';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { validateChunkManifest } from '../../../../src/domain/enterprise/shardedEvidence';
import { evaluateAccountCoverage } from '../../../../src/resolvers/coverage';

const who = { accountId: 'SYN_admin' };
const DAY = 86_400_000;

function ctxOf(kinds: string[]) {
  const cp = initialCheckpoint('job_' + 'd'.repeat(32), 'e'.repeat(64), { collect: kinds as never, notAttempted: [] });
  if (!cp.ok) throw new Error('cp ' + (cp as any).errors);
  const stats = { requests: 5, pointsCharged: 5, burst429: 0, quota429: 0, retries: 0 };
  return { job: { jobId: cp.value.jobId, contextKind: 'ADMIN_INITIATED', plan: { datasets: kinds }, checkpoint: cp.value }, checkpoint: cp.value, governor: { stats } } as any;
}

describe('item 2: a list too big for one step fails that list only', () => {
  for (const [name, err, code] of [['MemoryBoundExceeded', new MemoryBoundExceeded(2, 1), 'MEMORY_BOUND_EXCEEDED'], ['KvReadBudgetBatchTooLarge', new KvReadBudgetBatchTooLarge(9, 1), 'KV_READ_BUDGET_BATCH_TOO_LARGE']] as const) {
    it(`${name}: the working list is FAILED with ${code}; the other lists are untouched (the runner continues and publishes the complete ones)`, async () => {
      const ex: any = new (CollectionExecutor as any)({ kv: {}, store: {}, clock: { nowMs: () => 1 }, chain: {}, jira: {} } as never);
      ex.runBatchCore = async () => { throw err; };
      const ctx = ctxOf(['accounts', 'projects', 'permissionSchemes']);
      const out = await ex.runBatch(ctx);
      expect(out.kind).toBe('PROGRESS');
      const d = out.checkpoint.datasets;
      expect(d.accounts.status, 'the first pending list is the one that was too big').toBe('FAILED'); expect(d.accounts.failureCode).toBe(code);
      expect(d.projects.status).toBe('PENDING'); expect(d.permissionSchemes.status).toBe('PENDING');
    });
  }
});

describe('item 3 and 4: what a complete listing establishes, with its read times', () => {
  it('the account coverage says ALL_PAGES_READ_NO_SHIFT_SEEN and never claims every account', () => {
    const c = evaluateAccountCoverage({ pages: 3, collected: 120, anomaly: null });
    expect(c.basis).toBe(ACCOUNTS_BASIS); expect(ACCOUNTS_BASIS).toBe('ALL_PAGES_READ_NO_SHIFT_SEEN');
    expect(c.summary).toContain('cannot be excluded'); expect(c.summary).toContain('not a count of every account');
  });
  it('the stored basis carries what was established and the first and last read times; the first read can be parsed back, "unknown" is not a time', () => {
    const b = readTimesBasis(ACCOUNTS_BASIS, Date.UTC(2027, 0, 5, 10, 0, 0), Date.UTC(2027, 0, 5, 10, 7, 0));
    expect(b).toBe('ALL_PAGES_READ_NO_SHIFT_SEEN;first_read=2027-01-05T10:00:00.000Z;last_read=2027-01-05T10:07:00.000Z');
    expect(firstReadOfBasis(b)).toBe(Date.UTC(2027, 0, 5, 10, 0, 0));
    const u = readTimesBasis(ACCOUNTS_BASIS, null, Date.UTC(2027, 0, 5, 10, 7, 0)); expect(u).toContain('first_read=unknown'); expect(firstReadOfBasis(u)).toBeNull();
    expect(readTimesBasis('X'.repeat(500), 1, 2).length).toBeLessThanOrEqual(300);
  });
  it('status: first read comes from the evidence, else the job record, else it is NULL (never the seal time of a dataset)', () => {
    const rec = (firstReadAtMs: number | null | undefined) => ({ kind: 'accounts', state: 'COMPLETE', freshness: 'FRESH', readAtMs: Date.UTC(2027, 0, 5, 10, 7), identity: 'asApp', basis: 'ALL_PAGES_READ_NO_SHIFT_SEEN', reason: null, contextKind: 'ADMIN_INITIATED', carriedFromRunId: null, derivedFrom: null, firstReadAtMs }) as any;
    const view = (records: any[], firstReadMs?: number | null) => collectionStatusView({ records, rules: defaultStalenessRules(DAY, 7 * DAY), nowMs: Date.UTC(2027, 0, 5, 11), scheduler: null, control: null, firstReadMs } as never);
    expect(view([rec(Date.UTC(2027, 0, 5, 10, 0))]).readSpan?.firstReadAtUtc, 'from the evidence').toBe('2027-01-05T10:00:00.000Z');
    expect(view([rec(null)], Date.UTC(2027, 0, 5, 9, 59)).readSpan?.firstReadAtUtc, 'from the job record').toBe('2027-01-05T09:59:00.000Z');
    const none = view([rec(null)], null); expect(none.readSpan?.firstReadAtUtc, 'job record missing and nothing stored').toBeNull(); expect(none.readSpan?.lastReadAtUtc).toBe('2027-01-05T10:07:00.000Z');
    expect(none.datasets.find((d) => d.kind === 'accounts')?.basis).toBe('ALL_PAGES_READ_NO_SHIFT_SEEN');
  });
  it('through the real runner: the stored accounts manifest carries the basis with both read times, and the status shows the first read from the evidence after the job record is gone', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name: 'basis7', users: 130, projects: 12, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
    let last: any;
    for (let i = 0; i < 400; i++) {
      last = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'basis7-0001', collectionKind: 'FULL' }, who);
      if (last?.data?.job?.terminal) break;
      const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
      await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
    }
    const jobId = last.data.job.jobId as string;
    const job: any = await a.rt.store.getJob(jobId);
    const firstStored = job.checkpoint.datasets.accounts.firstReadAtMs as number; expect(typeof firstStored).toBe('number');
    const mkey = [...(a.rt.world.kvs.rawKeys('ft:gov:v1:manifest:') as string[])].find((k: string) => { const m: any = a.rt.world.kvs.rawGet(k); return m?.dataset?.datasetKind === 'accounts'; }) as string;
    const m = validateChunkManifest(a.rt.world.kvs.rawGet(mkey)); expect(m.ok).toBe(true);
    const basis = (m as any).value.coverage.basis as string;
    expect(basis).toMatch(/^ALL_PAGES_READ_NO_SHIFT_SEEN;first_read=\d{4}-\d\d-\d\dT[0-9:.]+Z;last_read=\d{4}-\d\d-\d\dT[0-9:.]+Z$/);
    expect(firstReadOfBasis(basis)).toBe(firstStored); expect((m as any).value.coverage.state).toBe('COMPLETE');
    // the job record is gone (retention): the first read time still comes from the evidence
    await a.rt.world.kvs.kvs.delete?.(`ft:gov:v1:ejob:${jobId}`);
    const view = collectionStatusView({ records: await coverageRecordsOfRun(a.rt.kv, jobId), rules: defaultStalenessRules(DAY, 7 * DAY), nowMs: a.rt.world.clock.now(), scheduler: null, control: null, firstReadMs: null } as never);
    expect(view.readSpan?.firstReadAtUtc, 'from the evidence alone').toBe(new Date(firstStored).toISOString());
    expect(view.datasets.find((d) => d.kind === 'accounts')?.basis).toBe(basis);
    expect(JSON.stringify(view)).not.toMatch(/every account/i);
  }, 120_000);
});
