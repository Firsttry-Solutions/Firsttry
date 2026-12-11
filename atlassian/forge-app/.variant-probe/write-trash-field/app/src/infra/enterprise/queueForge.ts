/**
 * The ONLY file that imports `@forge/events` (approved R68, pinned 3.0.11 whose `@forge/api` dependency equals the app's pinned 8.5.1: no second copy of the API package).
 * Binds the queue seam (`QueuePort`, `InvocationErrorFactory` in queue.ts) to the real `Queue` (manifest consumer queue `ft-collection-wake`) and `InvocationError`.
 * Payloads are wake events validated by `ForgeQueueAdapter` before they reach this port (ids and counters only). Nothing here reads Jira or stores anything.
 */
import { Queue, InvocationError, InvocationErrorCode } from '@forge/events';
import type { InvocationErrorFactory, QueuePort } from './queue';

export const WAKE_QUEUE_KEY = 'ft-collection-wake';

export function createForgeQueuePort(queue: Pick<Queue, 'push'> = new Queue({ key: WAKE_QUEUE_KEY })): QueuePort {
  return {
    async push(payloads, opts) {
      const events = payloads.map((body) => ({ body: body as Record<string, unknown>, ...(opts?.delayInSeconds ? { delayInSeconds: opts.delayInSeconds } : {}) }));
      const r = await queue.push(events);
      return payloads.map((_, i) => `${r.jobId}:${i}`);   // the platform returns one job id per push: event ids are job id plus position
    },
  };
}

export function createForgeInvocationErrorFactory(): InvocationErrorFactory {
  return { retry: ({ retryAfterSeconds, retryData }) => new InvocationError({ retryAfter: retryAfterSeconds, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST, ...(retryData !== undefined ? { retryData } : {}) }) };
}
