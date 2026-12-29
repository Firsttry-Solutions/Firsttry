/** The gadget retries a named storage-read pause itself, bounded and visible. */
import { describe, it, expect } from 'vitest';
import { invokeWithPause, MAX_PAUSES, MAX_WAIT_MS, runExport } from '../../../../src/gadget-ui/src/components/ExportAction';

const pause = (at: number) => ({ ok: false, code: 'KV_READ_BUDGET', retryable: true, resumeAfterMs: at });
describe('invokeWithPause', () => {
  it('waits until the named resume time, says so on screen, then returns the answer', async () => {
    let t = 1_000_000; const slept: number[] = []; const seen: string[] = []; let n = 0;
    const r = await invokeWithPause(async () => (n++ < 2 ? pause(t + 20_000) : { ok: true, data: 'page' }), 'k', {}, { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, onProgress: (x) => seen.push(x) });
    expect(r).toEqual({ ok: true, data: 'page' }); expect(slept).toEqual([21_000, 21_000]); expect(seen).toHaveLength(2); expect(seen[0]).toMatch(/KV_READ_BUDGET/); expect(seen[0]).toMatch(/pause 1 of at most 40/);
  });
  it('is bounded: a wait never exceeds the cap and after MAX_PAUSES the export ends retryable with the name in the message', async () => {
    let t = 0; const slept: number[] = [];
    const r = await invokeWithPause(async () => pause(t + 10 * 60_000), 'k', {}, { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
    expect(slept).toHaveLength(MAX_PAUSES); expect(Math.max(...slept)).toBeLessThanOrEqual(MAX_WAIT_MS);
    expect(r).toMatchObject({ ok: false, code: 'KV_READ_BUDGET', retryable: true }); expect(String(r.reason)).toMatch(/KV_READ_BUDGET/);
  });
  it('every other answer is returned untouched, with no wait (a pause without a resume time is not retried)', async () => {
    const slept: number[] = []; for (const v of [{ ok: false, code: 'EXPORT_NOT_COMMITTED' }, { ok: false, code: 'KV_READ_BUDGET' }, { ok: true }]) expect(await invokeWithPause(async () => v, 'k', {}, { sleep: async (ms) => { slept.push(ms); } })).toBe(v);
    expect(slept).toEqual([]);
  });
  it('runExport: the open call itself is retried through a pause, and a refused open still ends with its message', async () => {
    let n = 0; const sleeps: number[] = [];
    const out = await runExport({ invoke: async () => (n++ === 0 ? pause(5_000) : { ok: false, reason: 'No.', retryable: false }), runRef: 'run_0123456789abcdef', hasher: { sha256Hex: async () => '0' }, sleep: async (ms) => { sleeps.push(ms); }, now: () => 0 });
    expect(sleeps).toEqual([6_000]); expect(out).toMatchObject({ ok: false, retryable: false });
  });
});
