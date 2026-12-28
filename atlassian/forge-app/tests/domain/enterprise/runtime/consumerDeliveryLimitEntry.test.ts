/**
 * The delivery limit in the REAL exported entry point of the queue consumer: it is checked first, from the event alone, before the retention setting, any port or any storage read.
 * A store that hangs from its very first read must not keep one message alive: at most the limit's number of deliveries, and the refusing delivery makes no store call.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';

import { createRequire } from 'node:module';
const calls = { retention: 0 };
// The entry loads the retention wrapper with a lazy `require` (the platform packages are not available here): that load is replaced by one whose first store read (the retention setting) never answers.
const NodeModule: any = createRequire(import.meta.url)('node:module'); const realLoad = NodeModule._load;
NodeModule._load = function (request: string, ...rest: unknown[]) { return /evidenceRetentionForge$/.test(request) ? { withEnforcedEvidenceRetention: () => { calls.retention++; return new Promise(() => undefined); } } : realLoad.call(this, request, ...rest); };
import { handler } from '../../../../src/enterprise/consumer';

const LIMIT = COLLECTION_POLICY.maxJobAttempts;
afterAll(() => { NodeModule._load = realLoad; });
describe('the exported consumer entry refuses a delivery at the limit before any store call', () => {
  it('a store that hangs from its first read: deliveries 1..limit-1 start work (and hang), the limit-th and every later one end at once with zero store calls', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let c = 0; c < LIMIT - 1; c++) void (handler as any)({ payload: { jobId: 'job_x', seq: 1 }, retryContext: { retryCount: c } }, { cloudId: 'x' });
    expect(calls.retention, 'the working deliveries reached the store').toBe(LIMIT - 1);
    const before = calls.retention;
    for (const c of [LIMIT - 1, LIMIT, LIMIT + 40]) {
      const r = await Promise.race([(handler as any)({ payload: { jobId: 'job_x', seq: 1 }, retryContext: { retryCount: c } }, { cloudId: 'x' }), new Promise((res) => setTimeout(() => res('HUNG'), 500))]);
      expect(r, `delivery ${c + 1} ends at once`).toBeUndefined();
    }
    expect(calls.retention, 'the refused deliveries made no store call').toBe(before);
    expect(warn.mock.calls.some((a) => String(a[0]).startsWith('CONSUMER_DELIVERY_LIMIT'))).toBe(true);
    warn.mockRestore();
  });
});
