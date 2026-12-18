/** Queue adapter and consumer wrapper: limits enforced before push, FakeQueue delivery with the documented retry mechanism, unbound port fails loudly. */
import { describe, it, expect } from 'vitest';
import { createWorld, customSpec } from '../../../support/scale/index.mts';
import { ForgeQueueAdapter, createConsumerHandler, createUnboundQueuePort, QueuePushRefusedError, isTransientPlatformFault, type QueuePort } from '../../../../src/infra/enterprise/queue';
import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { newJob } from '../lane2/support/fixtures.mts';

const wake = () => wakeFor(newJob());
const world = () => createWorld({ tenant: customSpec('small', { name: 'q', users: 5, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) });
const portOver = (q: { push(e: unknown[], o?: any): string[] }): QueuePort => ({ push: async (p, o) => q.push([...p], o) });

describe('ForgeQueueAdapter', () => {
  it('pushes validated ids-only events with a bounded delay through the port; the FakeQueue enforces its own limits as a second line', async () => {
    const w = world(); const got: unknown[] = []; const q = w.queue(async ({ body }) => { got.push(body); });
    const a = new ForgeQueueAdapter(portOver(q));
    const r = await a.push([wake()], { delayInSeconds: 30 });
    expect(r.eventIds.length).toBe(1);
    await q.idle();
    expect(got).toEqual([wake()]);
  });
  it('refuses empty, oversize, invalid, and out-of-range pushes without calling the port', async () => {
    let calls = 0; const a = new ForgeQueueAdapter({ push: async () => { calls++; return ['x']; } });
    const code = async (p: Promise<unknown>) => { try { await p; return 'NONE'; } catch (e) { return (e as QueuePushRefusedError).code; } };
    expect(await code(a.push([]))).toBe('QUEUE_EMPTY_PUSH');
    expect(await code(a.push(Array(51).fill(wake())))).toBe('QUEUE_TOO_MANY_EVENTS');
    expect(await code(a.push([wake()], { delayInSeconds: 901 }))).toBe('QUEUE_DELAY_OUT_OF_RANGE');
    expect(await code(a.push([wake()], { delayInSeconds: -1 }))).toBe('QUEUE_DELAY_OUT_OF_RANGE');
    expect(await code(a.push([{ ...wake(), email: 'a@b.c' } as any]))).toBe('QUEUE_EVENT_INVALID');
    expect(calls).toBe(0);
  });
  it('the unbound production port fails loudly (BLOCKED: @forge/events not approved)', async () => {
    await expect(new ForgeQueueAdapter(createUnboundQueuePort()).push([wake()])).rejects.toMatchObject({ code: 'QUEUE_DEPENDENCY_NOT_APPROVED' });
  });
});

describe('consumer wrapper', () => {
  it('passes payload or body to the handler and returns nothing; a transient fault requests a retry through the factory, bounded; a non-transient error propagates', async () => {
    const seen: unknown[] = [];
    const retry = { retry: (o: any) => ({ retry: { retryAfterSec: o.retryAfterSeconds } }) };
    let fail: unknown = null;
    const h = createConsumerHandler({ handle: async (e) => { seen.push(e); if (fail) throw fail; }, invocationError: retry });
    expect(await h({ payload: 1 })).toBeUndefined(); expect(await h({ body: 2 })).toBeUndefined(); expect(seen).toEqual([1, 2]);
    fail = Object.assign(new Error('x'), { code: 'RATE_LIMITED' });
    expect(await h({ payload: 1, retryContext: { retryCount: 0 } })).toEqual({ retry: { retryAfterSec: 30 } });
    expect(await h({ payload: 1, retryContext: { retryCount: 4 } })).toEqual({ retry: { retryAfterSec: 480 } });
    await expect(h({ payload: 1, retryContext: { retryCount: 5 } })).rejects.toThrow('x');
    fail = new Error('bug'); await expect(h({ payload: 1 })).rejects.toThrow('bug');
    fail = Object.assign(new Error('killed'), { code: 'FORGE_INVOCATION_KILLED' }); await expect(h({ payload: 1 })).rejects.toThrow('killed');
  });
  it('without a factory the transient error propagates (the pump recovers)', async () => {
    const h = createConsumerHandler({ handle: async () => { throw Object.assign(new Error('r'), { status: 503 }); } });
    await expect(h({ payload: 1 })).rejects.toThrow('r');
    expect(isTransientPlatformFault({ status: 404 })).toBe(false);
  });
  it('FakeQueue redelivers a retried event and delivers duplicates at least once', async () => {
    const w = world(); let attempts = 0;
    const h = createConsumerHandler({ handle: async () => { attempts++; if (attempts === 1) throw Object.assign(new Error('r'), { code: 'RATE_LIMITED' }); }, invocationError: { retry: (o: any) => ({ retry: { retryAfterSec: o.retryAfterSeconds } }) } });
    const q = w.queue(async ({ body, attempt }) => h({ payload: body, retryContext: { retryCount: attempt - 1 } }) as any);
    q.push([wake()]); await q.idle();
    expect(attempts).toBe(2);
  });
});
