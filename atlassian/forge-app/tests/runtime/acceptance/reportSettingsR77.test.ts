/** R77 P08/P12: the installation-wide report options (default OFF, create-only versions, free floor, audited). Synthetic platform only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';

const who = { accountId: 'SYN_admin' };
describe('ft_reportSettings_v1', () => {
  it('defaults OFF; SET is an immutable next version; replay UNCHANGED; stale seq CONFLICT; hostile input refused; works without a licence; a tampered store fails closed', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const get = () => a.call('ft_reportSettings_v1', { action: 'GET' } as never, who); const set = (p: Record<string, unknown>) => a.call('ft_reportSettings_v1', { action: 'SET', ...p } as never, who);
    expect((await get()).data).toMatchObject({ seq: 0, periodCadence: null, listDecisionsInReport: false });
    expect(await set({ expectedSeq: 0, periodCadence: 'WEEKLY' })).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 1, periodCadence: 'WEEKLY', listDecisionsInReport: false } });
    expect(await set({ expectedSeq: 1, periodCadence: 'WEEKLY' })).toMatchObject({ ok: true, data: { status: 'UNCHANGED', seq: 1 } });
    expect(await set({ expectedSeq: 0, listDecisionsInReport: true })).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await set({ expectedSeq: 1, listDecisionsInReport: true, periodCadence: 36 })).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 2, periodCadence: 36, listDecisionsInReport: true } });
    expect(await set({ expectedSeq: 2, periodCadence: null })).toMatchObject({ ok: true, data: { seq: 3, periodCadence: null, listDecisionsInReport: true } });
    expect(await set({ expectedSeq: 3, driftEvidenceInPack: true })).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 4, driftEvidenceInPack: true, periodCadence: null, listDecisionsInReport: true } });
    expect(await set({ expectedSeq: 4, driftEvidenceInPack: 'yes' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await set({ expectedSeq: 4, driftEvidenceInPack: false })).toMatchObject({ ok: true, data: { seq: 5, driftEvidenceInPack: false } });
    for (const bad of [{ expectedSeq: 5 }, { expectedSeq: 5, periodCadence: 'HOURLY' }, { expectedSeq: 5, periodCadence: 0 }, { expectedSeq: 5, periodCadence: 1.5 }, { expectedSeq: 5, periodCadence: 9000 }, { expectedSeq: 5, listDecisionsInReport: 'yes' }, { expectedSeq: -1, listDecisionsInReport: true }, { listDecisionsInReport: true }, { expectedSeq: 5, listDecisionsInReport: true, extra: 1 }])
      expect(await set(bad as never), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const noLic = { ...who, license: { active: false } }; expect((await a.call('ft_reportSettings_v1', { action: 'GET' } as never, noLic)).ok).toBe(true);
    expect(await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 5, listDecisionsInReport: false } as never, noLic)).toMatchObject({ ok: true, data: { seq: 6 } });
    const k = 'ft:gov:v1:policy:_report-settings:0000000006'; const rec = a.rt.world.kvs.rawGet(k) as any; expect(rec.previousHash).toBeTruthy();
    a.rt.world.kvs.rawSet(k, { ...rec, listDecisionsInReport: true });
    expect(await get()).toMatchObject({ ok: false, code: 'SETTINGS_STORE_INVALID' }); expect(await set({ expectedSeq: 6, listDecisionsInReport: false })).toMatchObject({ ok: false, code: 'SETTINGS_STORE_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect((await get()).ok).toBe(false);
  });
});
