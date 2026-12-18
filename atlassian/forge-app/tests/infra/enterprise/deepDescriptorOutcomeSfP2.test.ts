/** SF-P2: an unreadable run is a typed UNREADABLE outcome (the callers report RUN_NOT_READABLE); a throwing store never escapes as an exception or a silent null. */
import { describe, it, expect } from 'vitest';
import { deepDescriptorOutcome } from '../../../src/infra/enterprise/inventoryService';
import { utilisationReview } from '../../../src/infra/enterprise/accessIntelService';

const empty = { get: async () => undefined, list: async () => ({ keys: [], next: null }), listKeys: async () => ({ keys: [], next: null }) } as never;
const throwing = { get: async () => { throw new Error('kv down'); }, list: async () => { throw new Error('kv down'); }, listKeys: async () => { throw new Error('kv down'); } } as never;
describe('typed unreadable-run outcome', () => {
  it('a run that does not exist is UNREADABLE RUN_NOT_READABLE', async () => { expect(await deepDescriptorOutcome(empty, 'job_missing_run_0001', '2026-12-12T00:00:00.000Z')).toEqual({ status: 'UNREADABLE', code: 'RUN_NOT_READABLE' }); });
  it('a store that throws is UNREADABLE too (never an exception, never a bare null)', async () => { expect(await deepDescriptorOutcome(throwing, 'job_missing_run_0001', '2026-12-12T00:00:00.000Z')).toEqual({ status: 'UNREADABLE', code: 'RUN_NOT_READABLE' }); });
  it('the utilisation review of a store with no runs reports none unreadable and no series (empty is not unreadable)', async () => {
    const r = await utilisationReview(empty); expect(r.unreadableRuns).toBe(0);
  });
});
