/**
 * at the total-time limit of a FULL collection (policy value mocked down here so the limit is reached in virtual hours; the real value, 14 days, is an approval decision),
 * results saved earlier stay byte-identical and readable, and the result shows the first and the last time anything was read.
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../src/domain/enterprise/collection/policy', async (orig) => {
  const m: any = await orig();
  return { ...m, COLLECTION_POLICY: Object.freeze({ ...m.COLLECTION_POLICY, fullMaxTotalMs: 195 * 60_000, fullNoProgressMs: 195 * 60_000 }) };
});
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { COLLECTION_POLICY } from '../../../src/domain/enterprise/collection/policy';
import { coverageRecordsOfRun } from '../../../src/infra/enterprise/collectionEvaluation';
import { latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { collectionStatusView } from '../../../src/domain/enterprise/collection/status';
import { defaultStalenessRules } from '../../../src/domain/enterprise/collection/planner';
import { readPublicationState } from '../../../src/domain/enterprise/publication';
import { DAY_MS } from '../../../src/domain/enterprise/collection/policy';

const who = { accountId: 'SYN_admin' };
const tenant = () => customSpec('medium', { name: 'lim-medium', users: 4000, projects: 260, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 } as any);
async function drive(a: any, id: string, kind: 'SHALLOW' | 'FULL') {
  let last: any;
  for (let i = 0; i < 3000; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: id, collectionKind: kind }, who);
    if (last?.data?.job?.terminal) return last.data.job;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  throw new Error('no terminal state');
}
const snapshot = async (kv: any, runId: string) => {
  const out: Record<string, string> = {};
  for (const prefix of ['ft:gov:v1:chunk:', 'ft:gov:v1:manifest:', 'ft:gov:v1:rman:']) {
    let cursor: string | null = null;
    do { const p: any = await kv.list(prefix, cursor, 100); for (const k of p.keys) out[k] = JSON.stringify(await kv.get(k)); cursor = p.nextCursor; } while (cursor);
  }
  void runId; return out;
};
describe('FULL collection reaches its total-time limit', () => {
  it('earlier saved results are byte-identical and readable; the result shows the first and the last read time', async () => {
    expect(COLLECTION_POLICY.fullMaxTotalMs, 'the policy value is mocked in this file').toBe(195 * 60_000);
    const a = makeAcceptance({ identity: 'ON', tenant: tenant(), sizeClass: 'medium', firstSlice: true } as never);
    const first = await drive(a, 'lim-first-0001', 'SHALLOW');
    expect(first.state).toBe('COMMITTED');
    const run1 = await latestCommittedRun(a.rt.kv); expect(run1).not.toBeNull();
    const before = await snapshot(a.rt.kv, run1!.runId); expect(Object.keys(before).length).toBeGreaterThan(0);
    await a.rt.world.advance(13 * 3_600_000);   // past the manual cool-down
    const full = await drive(a, 'lim-full-0001', 'FULL');
    // ended at the limit (not by completing): the reason is the limit, never a silent success
    const rec: any = await a.rt.store.getJob(full.jobId);
    const sealed = Object.entries(rec.checkpoint.datasets).filter(([, v]: any) => v.status === 'SEALED').map(([k]) => k);
    expect(rec.deadlineAtMs - rec.createdAtMs, 'the job ran to the total-time limit and not past it').toBe(COLLECTION_POLICY.fullMaxTotalMs);
    expect(full.terminalReason, 'ended at the limit with what was read so far, labelled partial').toBe('PARTIAL_COMMITTED');
    expect(sealed.length, 'several datasets were read and saved before the limit').toBeGreaterThanOrEqual(2);
    expect(Object.values(rec.checkpoint.datasets).some((v: any) => v.status === 'FAILED'), 'the datasets that did not finish are not claimed').toBe(true);
    const after = await snapshot(a.rt.kv, run1!.runId);
    for (const [k, v] of Object.entries(before)) expect(after[k], `earlier saved bytes of ${k.slice(0, 60)}`).toBe(v);
    const st = await readPublicationState(run1!.runId, a.rt.kv as never);
    expect(st.presentable, 'the earlier result is still readable and verifies').toBe(true); expect(st.verification).toBe('VERIFIED');
    const latest = await latestCommittedRun(a.rt.kv); expect(latest).not.toBeNull(); expect(latest!.runId, 'the partial result is a new run; the earlier one was not touched').toBe(full.jobId);
    const view = collectionStatusView({ records: await coverageRecordsOfRun(a.rt.kv as never, latest!.runId), rules: defaultStalenessRules(DAY_MS, 7 * DAY_MS), nowMs: a.rt.world.clock.now(), scheduler: null, control: null });
    expect(view.readSpan, 'the result shows when reading started and when it last read').not.toBeNull();
    expect(Date.parse(view.readSpan!.firstReadAtUtc), 'datasets were read at different times, so the span is not a single instant').toBeLessThan(Date.parse(view.readSpan!.lastReadAtUtc));
    const times = view.datasets.map((d) => d.readAtUtc).filter((t): t is string => t !== null).map(Date.parse);
    // Changed assertion, item 4: the first read time of the span is the earliest first accepted read STORED WITH the evidence (not the earliest seal time as before); the last read stays the latest seal time.
    const evFirsts = Object.values(rec.checkpoint.datasets).map((v: any) => v.firstReadAtMs).filter((n: unknown): n is number => typeof n === 'number');
    expect(Date.parse(view.readSpan!.firstReadAtUtc)).toBe(Math.min(...evFirsts)); expect(Math.min(...evFirsts)).toBeLessThanOrEqual(Math.min(...times)); expect(Date.parse(view.readSpan!.lastReadAtUtc)).toBe(Math.max(...times));
    // The first read time is the earliest FIRST ACCEPTED READ saved with each dataset (not the first seal time), and never later than the first seal
    const firsts = Object.values(rec.checkpoint.datasets).map((v: any) => v.firstReadAtMs).filter((n: unknown): n is number => typeof n === 'number');
    expect(firsts.length, 'every dataset that was read carries the time of its first accepted read').toBeGreaterThanOrEqual(sealed.length);
    const viewFirst = collectionStatusView({ firstReadMs: Math.min(...firsts), records: await coverageRecordsOfRun(a.rt.kv as never, latest!.runId), rules: defaultStalenessRules(DAY_MS, 7 * DAY_MS), nowMs: a.rt.world.clock.now(), scheduler: null, control: null });
    expect(Date.parse(viewFirst.readSpan!.firstReadAtUtc)).toBe(Math.min(...firsts)); expect(Math.min(...firsts)).toBeLessThanOrEqual(Math.min(...times));
    expect(Date.parse(viewFirst.readSpan!.lastReadAtUtc)).toBe(Math.max(...times));
  }, 900_000);
});
