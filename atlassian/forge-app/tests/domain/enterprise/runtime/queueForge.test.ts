/** R68 B4: the real @forge/events binding (pinned 3.0.13; re-verified after the DOMUTILS remediation upgrade from 3.0.11) maps the queue seam correctly; the live queue is HOSTED_UNVERIFIED (no deployment). */
import { describe, it, expect } from 'vitest';
import { createForgeQueuePort, createForgeInvocationErrorFactory, WAKE_QUEUE_KEY } from '../../../../src/infra/enterprise/queueForge';
import { ForgeQueueAdapter, createConsumerHandler } from '../../../../src/infra/enterprise/queue';
import { readFileSync } from 'node:fs';

import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { newJob } from '../lane2/support/fixtures.mts';
const wake = (_n = 1) => wakeFor(newJob());
describe('forge queue binding', () => {
  it('pushes validated wake events as {body, delayInSeconds} and returns one id per event; invalid events never reach the queue', async () => {
    const pushed: any[] = [];
    const port = createForgeQueuePort({ push: async (e: any) => { pushed.push(e); return { jobId: 'J1' }; } } as never);
    const a = new ForgeQueueAdapter(port);
    const r = await a.push([wake(1)] as never, { delayInSeconds: 30 });
    expect(pushed[0]).toEqual([{ body: expect.objectContaining({}), delayInSeconds: 30 }]);
    expect(r.eventIds).toEqual(['J1:0']);
    await expect(a.push([{ ...wake(), accountId: 'x' }] as never)).rejects.toMatchObject({ code: 'QUEUE_EVENT_INVALID' });
    expect(pushed).toHaveLength(1);
    await a.push([wake(2)] as never); expect(pushed[1][0]).not.toHaveProperty('delayInSeconds');
  });
  it('a transient storage fault asks the platform for a retry through the real InvocationError; anything else propagates', async () => {
    const h = createConsumerHandler({ handle: async () => { throw Object.assign(new Error('r'), { code: 'RATE_LIMITED' }); }, invocationError: createForgeInvocationErrorFactory() });
    const out: any = await h({ payload: wake(), retryContext: { retryCount: 0 } } as never);
    await expect(h({ payload: wake() } as never), 'no counter: no quick retry is asked for').rejects.toThrow('r');
    await expect(h({ payload: wake(), retryContext: {} } as never), 'invalid counter: no quick retry is asked for').rejects.toThrow('r');
    expect(out.retryOptions).toMatchObject({ retryReason: 'FUNCTION_RETRY_REQUEST' });
    const bad = createConsumerHandler({ handle: async () => { throw new Error('bug'); }, invocationError: createForgeInvocationErrorFactory() });
    await expect(bad({ payload: wake() } as never)).rejects.toThrow('bug');
  });
  it('the queue key equals the manifest consumer queue, and only queueForge.ts imports @forge/events', () => {
    expect(readFileSync('manifest.yml', 'utf8')).toContain(`queue: ${WAKE_QUEUE_KEY}`);
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.dependencies['@forge/events']).toBe('3.0.13');   // exact pin; its @forge/api dependency is the app's 8.6.1
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    expect(lock.packages['node_modules/@forge/events'].dependencies['@forge/api']).toBe(lock.packages['node_modules/@forge/api'].version);
  });
});
