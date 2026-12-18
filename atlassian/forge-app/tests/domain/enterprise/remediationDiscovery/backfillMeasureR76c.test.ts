/** R76c harness measurement of the priority-index backfill (HARNESS counts; hosted Forge cost is UNVERIFIED). Prints a table and pins the bounds the docs state. */
import { describe, it, expect } from 'vitest';
import { priorityIndexBackfillStep, BACKFILL_LIMITS } from '../../../../src/infra/enterprise/priorityIndexBackfillStep';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';
import type { KvStore } from '../../../../src/domain/enterprise/kvPort';

const CPX = KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix;
describe('backfill measurement', () => {
  it.each([20, 300, 990])('campaign of %i items', async (n) => {
    const w = await listWorld(n);
    const sizeOfIndex = w.kv.kv.listByPrefix(CPX).filter((k: string) => !k.startsWith(`${CPX}ctr:`)).reduce((a, k) => a + Buffer.byteLength(w.kv.kv.get(k) as string), 0);
    const reads = { get: 0, list: 0 }; let writes = 0; let bytes = 0;
    const campaigns = { get: async (k: string) => { reads.get++; return w.kv.get(k); }, listKeys: async (p: string, c: string | null, l: number) => { reads.list++; return w.kv.listKeys(p, c, l); } };
    const kv: KvStore = { get: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }), set: async (k, v) => { writes++; bytes += Buffer.byteLength(String(v)); w.kv.tamper(k, String(v)); } };
    for (const k of w.kv.kv.listByPrefix(CPX).filter((k: string) => !k.startsWith(`${CPX}ctr:`))) (w.kv as any).kv.delete(k);
    const listBefore = await (async () => { w.reset(); const r = await w.call(); return { reads: r.counts.storageReads, ms: r.ms }; })();
    let runs = 0; let maxReads = 0, maxWrites = 0;
    for (;;) { const r0 = reads.get + reads.list, w0 = writes; const r = await priorityIndexBackfillStep({ kv, clock: { nowMs: () => 1_800_000_000_000 }, governance: w.governance, campaigns, deletionInProgress: async () => false }); runs++; maxReads = Math.max(maxReads, reads.get + reads.list - r0); maxWrites = Math.max(maxWrites, writes - w0); if (typeof r === 'object' || /sealed=1/.test(String(r))) break; }
    const migReads = reads.get + reads.list;
    const r0 = reads.get + reads.list; await priorityIndexBackfillStep({ kv, clock: { nowMs: () => 1_800_000_000_000 }, governance: new (w.governance.constructor as any)(), campaigns, deletionInProgress: async () => false }); const verifyReads = reads.get + reads.list - r0;
    w.reset(); const lr = await w.call(); const listAfter = { reads: lr.counts.storageReads, ms: lr.ms };
    console.log(`MEASURE n=${n} invocations=${runs} migrationReads=${migReads} migrationWrites=${writes} bytesWritten=${bytes} maxReadsPerRun=${maxReads} maxWritesPerRun=${maxWrites} steadyIndexBytes=${sizeOfIndex} cleanVerifyReads=${verifyReads} listReadsBefore=${listBefore.reads} listReadsAfter=${listAfter.reads} listMsBefore=${listBefore.ms.toFixed(0)} listMsAfter=${listAfter.ms.toFixed(0)}`);
    expect(runs).toBe(Math.ceil(Math.ceil(n / 25) / BACKFILL_LIMITS.BUILDS)); expect(bytes).toBe(sizeOfIndex); expect(listAfter.reads).toBeLessThan(listBefore.reads);
  }, 120000);
});
