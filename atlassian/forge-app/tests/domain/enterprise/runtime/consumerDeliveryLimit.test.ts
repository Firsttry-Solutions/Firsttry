/**
 * The product's own limit on deliveries of one wake message. The platform redelivers a consumer run that throws, is killed or times out for up to 24 h; a fault INSIDE the app
 * (a permanent store error, a store that answers 503 for ever, a store call that never answers, an error after the work) must therefore end in at most `maxJobAttempts`
 * deliveries of the one message, one job record, no Jira call after a licence lapse, run seconds that are reported, and a job that reaches COMMITTED once the fault has ended.
 * Each scenario injects its fault inside the app's store calls (not in a wrapper around the consumer).
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { KvsError } from '../../../support/scale/fakeKvs.mts';
import { createConsumerHandler } from '../../../../src/infra/enterprise/queue';
import { buildCollectionRuntime, handleWakeDelivery } from '../../../../src/infra/enterprise/collectionRuntime';

const H = 3_600_000;
const LIMIT = COLLECTION_POLICY.maxJobAttempts;
async function scheduledJob(rt: Runtime) {
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  rt.queue.enablePlatformRetry();
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
}
const nextWrite = (rt: Runtime) => ((rt.world.kvs as any).writeSeq as number) + 1;
const nextRead = (rt: Runtime) => ((rt.world.kvs as any).readSeq as number) + 1;
const jobState = async (rt: Runtime) => { const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); return id ? ((await rt.store.getJob(id)) as any)?.state : undefined; };

type Fault = (rt: Runtime) => void;
const FAULTS: Array<[string, Fault]> = [
  ['permanent store error on every write', (rt) => { rt.world.faults.failWritesFrom(nextWrite(rt), { error: new KvsError('PERMANENT', 'permanent store error', 400) }); }],
  ['store answers 503 on every write', (rt) => { rt.world.faults.failWritesFrom(nextWrite(rt), { error: new KvsError('UNAVAILABLE', 'store unavailable', 503) }); }],
  ['a store call that never answers', (rt) => { rt.world.faults.hangReadsFrom(nextRead(rt)); }],
  ['the follow-up wake cannot be pushed (a bounded-either-way case: it is kept to show that this fault is harmless, it does not prove the limit)', (rt) => {
    const real = rt.ports.queue.push.bind(rt.ports.queue); (rt.ports as any).queue = { push: async () => { throw new Error('follow-up wake push failed after the work'); } }; void real;
  }],
];

describe('the product limits the deliveries of one wake message itself', () => {
  for (const [name, inject] of FAULTS) {
    it(`${name}: at most ${LIMIT} deliveries, one job record, and the job commits after the fault ends`, async () => {
      const rt = makeRuntime();
      await scheduledJob(rt);
      inject(rt);
      await rt.drain();
      const tries = rt.queue.deliveries.length, secs = rt.queue.runSeconds();
      console.log(`DELIVERY-LIMIT ${name}: deliveries=${tries} runSeconds=${secs} jobs=${rt.jobKeys().length} jiraCalls=${rt.world.meter.jira.calls}`);
      expect(rt.jobKeys().length, 'one job record').toBe(1);
      expect(tries, `deliveries of the one message (platform retry window 24 h)`).toBeLessThanOrEqual(LIMIT);
      expect(secs, 'run seconds are reported').toBeGreaterThanOrEqual(0);
      // The fault ends; the next hourly wake does the work once and the job commits.
      rt.world.faults.clear();
      for (let i = 0; i < 30 && (await jobState(rt)) !== 'COMMITTED'; i++) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); }
      expect(await jobState(rt), 'COMMITTED after the fault ended').toBe('COMMITTED');
      expect(rt.jobKeys().length, 'still one job record').toBe(1);
    });
  }
  it('licence lapse during the repeats: no Jira call after the lapse, still bounded', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    rt.world.faults.failWritesFrom(nextWrite(rt), { error: new KvsError('UNAVAILABLE', 'store unavailable', 503) });
    rt.state.license = { active: false, isEvaluation: false } as any;
    const calls0 = rt.world.meter.jira.calls;
    await rt.drain();
    expect(rt.world.meter.jira.calls - calls0, 'Jira calls after lapse').toBe(0);
    expect(rt.queue.deliveries.length).toBeLessThanOrEqual(LIMIT);
  });
  it('a delivery whose counter has reached the limit does no work, leaves one visible reason and returns normally', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    const lines: string[] = []; const orig = console.warn; (console as any).warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    const calls0 = rt.world.meter.jira.calls, writes0 = rt.writes();
    try {
      const body = { jobId: 'job_x', seq: 1 };
      const res = await rt.consumerEntry({ payload: body, retryContext: { retryCount: LIMIT } }, { cloudId: 'x' });
      expect(res).toBeUndefined();
    } finally { (console as any).warn = orig; }
    expect(rt.world.meter.jira.calls - calls0, 'no Jira work').toBe(0);
    expect(rt.writes() - writes0, 'no store write').toBe(0);
    expect(lines.filter((l) => l.includes('CONSUMER_DELIVERY_LIMIT')).length, 'exactly one visible reason').toBe(1);
  });
  it('a delivery without any retry counter goes on as before and says so in the record', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    const lines: string[] = []; const orig = console.warn; (console as any).warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    try { await rt.consumerEntry({ payload: { jobId: 'job_x', seq: 1 } } as any, { cloudId: 'x' }).catch(() => undefined); } finally { (console as any).warn = orig; }
    expect(lines.filter((l) => l.includes('CONSUMER_RETRY_COUNTER_MISSING')).length).toBe(1);
    expect(lines.filter((l) => l.includes('CONSUMER_DELIVERY_LIMIT')).length).toBe(0);
  });
  it('an invocation ended after every applied write: no ONE message is delivered more than the limit (many messages are allowed to make progress)', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    rt.world.faults.killAfterWritesFrom(nextWrite(rt));
    await rt.drain();
    const perMessage = new Map<string, number>(); for (const d of rt.queue.deliveries) perMessage.set(d.eventId, (perMessage.get(d.eventId) ?? 0) + 1);
    const worst = Math.max(0, ...perMessage.values());
    expect(worst, `deliveries=${rt.queue.deliveries.length} messages=${perMessage.size} most deliveries of one message`).toBeLessThanOrEqual(LIMIT);
  });

  it('an error AFTER the work was done, on every delivery (the case of 20a): at most the limit, one record, the Jira calls of one collection only', async () => {
    const run = async (limit: number | undefined) => {
      const rt = makeRuntime(); await scheduledJob(rt);
      const handler = createConsumerHandler({ handle: async (e) => { const r = buildCollectionRuntime(rt.ports, { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' }); await handleWakeDelivery(r, e as never); throw new Error('the invocation failed after the work was done'); }, deliveryLimit: limit, report: () => undefined });
      rt.queue.setConsumer(async ({ body, attempt }) => handler({ payload: body, retryContext: { retryCount: attempt - 1 } }) as never);
      const before = rt.world.meter.jira.calls; await rt.drain();
      return { deliveries: rt.queue.deliveries.length, jobs: rt.jobKeys().length, jira: rt.world.meter.jira.calls - before };
    };
    const once = makeRuntime(); await scheduledJob(once); const b0 = once.world.meter.jira.calls; await once.drain(); const oneCollection = once.world.meter.jira.calls - b0;
    const without = await run(undefined), withLimit = await run(LIMIT);
    console.log(`DELIVERY-LIMIT error-after-work without=${JSON.stringify(without)} with=${JSON.stringify(withLimit)} oneCollection=${oneCollection}`);
    expect(without.deliveries, 'without the limit the platform keeps redelivering').toBeGreaterThan(LIMIT * 3);
    expect(withLimit.deliveries).toBeLessThanOrEqual(LIMIT); expect(withLimit.jobs, 'one record').toBe(1);
    expect(withLimit.jira, 'Jira calls of one collection only').toBeLessThanOrEqual(oneCollection);
  });

  it('without a retry counter a transient fault is NOT answered with a quick retry (every delivery would look like the first): the error goes through; with a counter the quick retry is still asked for', async () => {
    const asked: unknown[] = []; const fault = Object.assign(new Error('storage unavailable'), { status: 503 });
    const mk = () => createConsumerHandler({ handle: async () => { throw fault; }, invocationError: { retry: (o) => { asked.push(o); return new Error('retry'); } }, deliveryLimit: LIMIT, report: () => undefined });
    await expect(mk()({ payload: { jobId: 'job_x', seq: 1 } } as never)).rejects.toBe(fault); expect(asked).toEqual([]);
    const withCounter = await mk()({ payload: { jobId: 'job_x', seq: 1 }, retryContext: { retryCount: 1 } } as never); expect(asked.length).toBe(1); expect(withCounter).toBeInstanceOf(Error);
  });
});
