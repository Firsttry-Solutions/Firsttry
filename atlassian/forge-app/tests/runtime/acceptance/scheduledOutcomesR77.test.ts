/** R77 P08: the scheduled-run outcomes read from the ledger (no slot assignment needed), and their use in the period-coverage section. Synthetic platform only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { RunLedger, readScheduledOutcomes } from '../../../src/infra/enterprise/scheduleRuntime';
import { buildPeriodCoverage } from '../../../src/domain/enterprise/reporting/periodCoverage';

const slot = (d: number) => new Date(Date.UTC(2026, 11, d)).toISOString().replace('.000Z', 'Z');
describe('readScheduledOutcomes', () => {
  it('an empty ledger yields no slots and no observed start; heads are read as the newest status per slot, sorted; the observed start is the earliest slot found', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const kv = a.rt.kv; const clock = a.rt.ports.clock; const l = new RunLedger(kv, clock);
    expect(await readScheduledOutcomes(kv)).toEqual({ observedFromUtc: null, slots: [] });
    await l.append(slot(8), 'PLANNED'); await l.append(slot(8), 'STARTED'); await l.append(slot(8), 'COMPLETE', { jobId: 'job-0000001', runCompleteness: 'COMPLETE' }); await l.append(slot(1), 'PLANNED'); await l.append(slot(1), 'STARTED'); await l.append(slot(1), 'FAILED', { reason: 'SYNTH_FAIL' }); await l.append(slot(15), 'SKIPPED', { reason: 'MISSED_SLOT' });
    const r = await readScheduledOutcomes(kv);
    expect(r).toEqual({ observedFromUtc: slot(1), slots: [{ slotStartUtc: slot(1), status: 'FAILED' }, { slotStartUtc: slot(8), status: 'COMPLETE' }, { slotStartUtc: slot(15), status: 'SKIPPED' }] });
    const pc: any = buildPeriodCoverage({ periodStartUtc: '2026-11-20T00:00:00.000Z', periodEndUtc: '2026-12-20T00:00:00.000Z', expectedCadenceHours: 168, failuresRecorded: false, scheduled: r as never, runs: [] });
    expect(pc.ok).toBe(true); expect(JSON.stringify(pc.value.scheduled)).toMatch(/"failed":1/); expect(JSON.stringify(pc.value.scheduled)).toMatch(/"complete":1/);
  });
  it('more heads than the bound: null (no statement); an altered record throws (a read failure, never a partial history)', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const kv = a.rt.kv; const l = new RunLedger(kv, a.rt.ports.clock);
    for (const d of [1, 8, 15]) await l.append(slot(d), 'PLANNED');
    expect(await readScheduledOutcomes(kv, 2)).toBeNull();
    const key = a.rt.world.kvs.rawKeys('ft:gov:v1:').find((k: string) => k.startsWith('ft:gov:v1:run:'));
    expect(key).toBeTruthy(); const rec = a.rt.world.kvs.rawGet(key!) as any; a.rt.world.kvs.rawSet(key!, { ...rec, payload: { ...rec.payload, status: 'COMPLETE' } });
    await expect(readScheduledOutcomes(kv)).rejects.toThrow(/LEDGER_RECORD_UNREADABLE/);
  });
});
