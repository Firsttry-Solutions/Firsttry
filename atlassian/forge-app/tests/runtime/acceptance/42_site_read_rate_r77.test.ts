/**
 * the SITE (all executors together) stays under the 4,000 storage reads per minute platform limit. Largest size (xl, FT_SCALE_FULL=1; medium otherwise), two administrators pressing
 * the collection at the same time plus the hourly scheduled run, commit and early result included. MEASURED_LOCAL (virtual time, fake platform that enforces the limit): peak read units in any minute and
 * the number of reads the platform refused.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { COLLECTION_POLICY } from '../../../src/domain/enterprise/collection/policy';

const FULL = process.env.FT_SCALE_FULL === '1';
const A = { accountId: 'SYN_admin_a' }, B = { accountId: 'SYN_admin_b' };
describe('site storage reads per minute', () => {
  it.each(FULL ? (['xl'] as const) : (['medium'] as const))('%s: two administrators plus the hourly run stay below the platform limit with no refused read', async (tier) => {
    const a = makeAcceptance({ identity: 'ON', tenant: tier, sizeClass: tier, firstSlice: true, startMs: Date.UTC(2026, 11, 5, 10, 0, 0) } as never);
    const w = a.rt.world; const t0 = w.clock.now(); let nextPump = t0; let last: any; let terminalAt: number | null = null;
    for (let i = 0; i < 4000 && (terminalAt === null || w.clock.now() - terminalAt < 2 * 3_600_000); i++) {
      if (terminalAt === null) {
        const ra = await a.call('ft_startCollectionJob_v1', { clientRequestId: `site-${tier}-a-0001`, collectionKind: 'FULL' }, A);
        const rb = await a.call('ft_startCollectionJob_v1', { clientRequestId: `site-${tier}-b-0001`, collectionKind: 'FULL' }, B);
        last = ra ?? rb; if (ra?.data?.job?.terminal || rb?.data?.job?.terminal) terminalAt = w.clock.now();
      }
      if (w.clock.now() >= nextPump) { await a.rt.pump(); await a.rt.drain(); nextPump += 3_600_000; }
      const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
      await w.advance(terminalAt !== null ? 600_000 : resume && resume > w.clock.now() ? resume - w.clock.now() + 1_000 : 2_000);
    }
    const k = w.meter.kvs; const virtualHours = Math.round(((w.clock.now() - t0) / 3_600_000) * 10) / 10;
    process.stdout.write(`\n[R77_SITE_READS] ${JSON.stringify({ tier, virtualHours, peakReadUnitsPerMinute: k.peakReadUnitsPerMinute, platformLimit: 4000, refusedReads: k.refusedReads, refusedWrites: k.refusedWrites, totalReads: k.reads, perExecutorBudget: COLLECTION_POLICY.kvReadBudgetPerMinute, finalState: last?.data?.job?.state ?? null })}\n`);
    expect(terminalAt, 'the job reached a terminal state').not.toBeNull();
    expect(k.refusedReads, 'the platform refused no read').toBe(0);
    expect(k.peakReadUnitsPerMinute, 'peak read units in any minute').toBeLessThan(4_000);
  }, 3_600_000);
});
