/**
 * Application-level replacement for the platform-level acceptance 20a (kept in the private audit record; its fault is outside the application's control: an empty application receives the same
 * redeliveries). Here the same fault is placed where the application can see it (inside the handler, the way createConsumerEntry builds it: same factory, same limit, same report) and the tests prove:
 * a bounded number of deliveries of ONE message (exactly 12: eleven that work and one that is refused), a store that hangs before the first successful read, a failure after successful work, no
 * duplicate job / evidence / publication, and measured run seconds, deliveries, storage operations and Jira calls with upper limits. The PLATFORM enforcing the counter is NOT claimed (hosted S0).
 * Each test name states what it guards; the mutants (check removed from the exported handler, check removed from createConsumerHandler, limit 100, missing counter read as reached) each fail one by name.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { createConsumerHandler } from '../../../../src/infra/enterprise/queue';
import { buildCollectionRuntime, handleWakeDelivery } from '../../../../src/infra/enterprise/collectionRuntime';

async function scheduledJob(rt: Runtime) {
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  rt.queue.enablePlatformRetry();
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
}
const evidenceKeys = (rt: Runtime): string[] => rt.world.kvs.rawKeys().filter((k: string) => /^ft:gov:v1:(chunk|manifest|rman|run|pev|job):/.test(k)).sort();
const publicationKeys = (rt: Runtime): string[] => rt.world.kvs.rawKeys().filter((k: string) => /^(ft:chain:v2:|ft:gov:v1:head:)/.test(k)).sort();
const shape = (ks: string[]) => ks.map((k) => k.split(':').slice(0, 4).join(':')).sort();

interface Measured { deliveries: number; messages: number; worstPerMessage: number; runSeconds: number; storageOps: number; jiraCalls: number; jobs: number; state: string | undefined; evidence: string[]; publications: string[]; warns: string[] }
/** failure: AFTER_WORK throws after the work was applied on the first `failFor` deliveries (default every one); NONE never fails. */
async function measure(limit: number | undefined, failure: 'AFTER_WORK' | 'NONE', failFor = Infinity): Promise<Measured> {
  const rt = makeRuntime(); await scheduledJob(rt);
  const warns: string[] = []; let n = 0;
  const handler = createConsumerHandler({
    handle: async (e) => {
      const r = buildCollectionRuntime(rt.ports, { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' }); await handleWakeDelivery(r, e as never);
      if (failure === 'AFTER_WORK' && ++n <= failFor) throw new Error('the invocation failed after the work was applied');
    },
    deliveryLimit: limit, report: (l) => warns.push(l),
  });
  rt.queue.setConsumer(async ({ body, attempt }) => handler(attempt === 1 ? { payload: body } : { payload: body, retryContext: { retryCount: attempt - 1 } }) as never);
  const jira0 = rt.world.meter.jira.calls, ops0 = rt.world.meter.kvs.ops.length, d0 = rt.queue.deliveries.length, s0 = rt.queue.runSeconds();
  await rt.drain();
  const per = new Map<string, number>(); for (const d of rt.queue.deliveries.slice(d0)) per.set(d.eventId, (per.get(d.eventId) ?? 0) + 1);
  const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length);
  return { deliveries: rt.queue.deliveries.length - d0, messages: per.size, worstPerMessage: Math.max(0, ...per.values()), runSeconds: rt.queue.runSeconds() - s0, storageOps: rt.world.meter.kvs.ops.length - ops0, jiraCalls: rt.world.meter.jira.calls - jira0, jobs: rt.jobKeys().length, state: id ? ((await rt.store.getJob(id)) as any)?.state : undefined, evidence: evidenceKeys(rt), publications: publicationKeys(rt), warns };
}

describe('retry bound at application level (replaces 20a in CI; the platform-level requirement stays open until hosted S0)', () => {
  it('the delivery limit of the application is exactly 12', () => { expect(COLLECTION_POLICY.maxJobAttempts).toBe(12); });

  it('failure after successful work on every delivery: exactly 12 deliveries of the one message (11 work, the 12th is refused with one visible reason); one job; evidence and publication equal one clean delivery; seconds, storage and Jira calls stay under their limits', async () => {
    const clean = await measure(12, 'NONE'); const f = await measure(COLLECTION_POLICY.maxJobAttempts, 'AFTER_WORK');
    expect(f.deliveries, 'deliveries of the one message').toBe(12); expect(f.messages).toBe(1); expect(f.worstPerMessage).toBe(12);
    expect(f.warns.filter((l) => l.startsWith('CONSUMER_DELIVERY_LIMIT')).length, 'exactly one refusal, at delivery 12').toBe(1); expect(f.warns[0]).toContain('delivery 12 of one wake message');
    expect(f.warns.filter((l) => l.includes('CONSUMER_RETRY_COUNTER')), 'a healthy first delivery is not a missing counter').toEqual([]);
    expect(f.runSeconds, `run seconds (measured 3.5)`).toBeLessThanOrEqual(5);
    expect(f.storageOps, `storage operations (measured 129; one clean delivery ${clean.storageOps})`).toBeLessThanOrEqual(150);
    expect(f.jiraCalls, `Jira calls (measured 5; one clean delivery ${clean.jiraCalls})`).toBeLessThanOrEqual(clean.jiraCalls);
    expect(f.jobs, 'one job').toBe(1);
    expect(f.evidence.length, 'not vacuous').toBeGreaterThan(5); expect(f.publications.length).toBeGreaterThan(0);
    expect(shape(f.evidence), 'same evidence as one clean delivery').toEqual(shape(clean.evidence));
    expect(shape(f.publications), 'one publication, as one clean delivery').toEqual(shape(clean.publications));
    console.log(`REPLACE-20a after-work limit=${JSON.stringify({ d: f.deliveries, s: f.runSeconds, ops: f.storageOps, jira: f.jiraCalls })} clean=${JSON.stringify({ d: clean.deliveries, s: clean.runSeconds, ops: clean.storageOps, jira: clean.jiraCalls })}`);
  }, 600_000);

  it('the fault ends after delivery 5: the job ends COMMITTED with one publication and no more than 12 deliveries', async () => {
    const clean = await measure(12, 'NONE'); const f = await measure(COLLECTION_POLICY.maxJobAttempts, 'AFTER_WORK', 5);
    expect(f.state).toBe('COMMITTED'); expect(f.jobs).toBe(1); expect(f.deliveries).toBeLessThanOrEqual(12); expect(f.deliveries).toBeGreaterThanOrEqual(5);
    expect(shape(f.evidence)).toEqual(shape(clean.evidence)); expect(shape(f.publications), 'one publication').toEqual(shape(clean.publications)); expect(f.warns.filter((l) => l.startsWith('CONSUMER_DELIVERY_LIMIT'))).toEqual([]);
  }, 600_000);

  it('the same fault without the limit is delivered far past 12 times (so the assertions above detect the protection being removed)', async () => {
    const f = await measure(undefined, 'AFTER_WORK');
    expect(f.worstPerMessage).toBeGreaterThan(12); expect(f.deliveries).toBeGreaterThan(24); expect(f.storageOps).toBeGreaterThan(150); expect(f.runSeconds).toBeGreaterThan(5);
    expect(f.jobs, 'redelivery after the work never creates a second job: the bound is about cost, not correctness').toBe(1);
  }, 600_000);

  it('a handler that never answers (a store that hangs from its first read): exactly 12 deliveries, delivery 12 ends at once and makes no store call, 11 hanging invocations are the whole cost', async () => {
    const rt = makeRuntime(); await scheduledJob(rt);
    const warns: string[] = []; let storeCalls = 0;
    const handler = createConsumerHandler({ handle: async () => { storeCalls++; await new Promise(() => undefined); }, deliveryLimit: COLLECTION_POLICY.maxJobAttempts, report: (l) => warns.push(l) });
    rt.queue.setConsumer(async ({ body, attempt }) => handler(attempt === 1 ? { payload: body } : { payload: body, retryContext: { retryCount: attempt - 1 } }) as never);
    const d0 = rt.queue.deliveries.length, s0 = rt.queue.runSeconds(), jira0 = rt.world.meter.jira.calls;
    await rt.drain();
    expect(rt.queue.deliveries.length - d0, 'deliveries').toBe(12); expect(storeCalls, 'the 12th delivery made no store call').toBe(11);
    expect(warns.filter((l) => l.startsWith('CONSUMER_DELIVERY_LIMIT')).length).toBe(1);
    expect(rt.queue.runSeconds() - s0, 'run seconds (11 killed invocations of 300 s)').toBeLessThanOrEqual(3_400); expect(rt.world.meter.jira.calls - jira0, 'no Jira work').toBe(0);
  }, 600_000);
});
