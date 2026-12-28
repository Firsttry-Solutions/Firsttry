import { describe, it, expect } from 'vitest';
import { CollectionExecutor, STOP_CHECK_TIMEOUT_MS } from '../../../../src/infra/enterprise/collectionExecutor';

const mk = (emergencyStop?: () => Promise<boolean>) => new CollectionExecutor({ kv: {} as any, store: {} as any, clock: { nowMs: () => 0 } as any, chain: {} as any, jira: {} as any, ...(emergencyStop ? { emergencyStop } : {}) } as any);
const ctx = (soft = false) => ({ budget: { softExceeded: () => soft } });
const stopNow = (e: CollectionExecutor, c = ctx()) => (e as any).stopNow(c) as Promise<boolean>;

describe('emergency stop check between pages is bounded and fail-safe', () => {
  it('no stop port and time left: keep reading; budget spent: stop', async () => { expect(await stopNow(mk())).toBe(false); expect(await stopNow(mk(), ctx(true))).toBe(true); });
  it('a stop in force stops; no stop continues', async () => { expect(await stopNow(mk(async () => true))).toBe(true); expect(await stopNow(mk(async () => false))).toBe(false); });
  it('a check that throws, rejects or returns something other than true/false is treated as STOP only when it fails (a non-true answer is not a stop)', async () => {
    expect(await stopNow(mk(async () => { throw new Error('kvs down'); }))).toBe(true);
    expect(await stopNow(mk(() => Promise.reject(new Error('x'))))).toBe(true);
    expect(await stopNow(mk((() => { throw new Error('sync'); }) as any))).toBe(true);
  });
  it('a store that never answers cannot keep a batch reading: the check gives up after the bound and stops', async () => {
    const t0 = Date.now(); const r = await stopNow(mk(() => new Promise<boolean>(() => undefined)));
    expect(r).toBe(true); expect(Date.now() - t0).toBeGreaterThanOrEqual(STOP_CHECK_TIMEOUT_MS - 50); expect(Date.now() - t0).toBeLessThan(STOP_CHECK_TIMEOUT_MS + 1500);
  }, 10_000);
});
