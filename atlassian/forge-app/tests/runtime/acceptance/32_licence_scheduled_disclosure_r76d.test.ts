/**
 * R76d: whether a scheduled/async Forge context carries `license` is UNVERIFIED hosted. When it does not, the pump must not silently do nothing for a (possibly paying) customer: the pump report and the ONE status record
 * (the monitoring panel's failure visibility, pumpStatus.ts) show LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, once per day while it persists, and the entry is withdrawn when a licence is seen again. Real handler composition.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { readPumpStatus, monitoringView, LICENCE_CONTEXT_STEP, LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT } from '../../../src/infra/enterprise/pumpStatus';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const who = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', { name: 'lic76d', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
function pumpWith(a: any, licenseRaw: unknown) {
  const h = createScheduledHandler(() => ({ ...a.rt.ports, licenseRaw }), () => async () => []);
  return async () => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error?.message}`); return out.value as { outcome: string; licenceContext?: string }; };
}
const status = async (a: any) => (await readPumpStatus(a.rt.kv)).steps[LICENCE_CONTEXT_STEP];

describe('licence absent in the scheduled context', () => {
  it('an opted-in installation with no licence value gets a visible failure entry (not silence); it is written once a day, shown in the monitoring view, and withdrawn when a licence is present again', async () => {
    const a = fresh(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    const absent = pumpWith(a, undefined);
    expect(await absent()).toMatchObject({ outcome: 'UNLICENSED', licenceContext: 'ABSENT_RECORDED' });
    expect(await status(a)).toMatchObject({ code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, count: 1 });
    await a.rt.world.advance(HOUR); expect(await absent()).toMatchObject({ outcome: 'UNLICENSED', licenceContext: 'ABSENT_UNCHANGED' });   // hourly pump: no write storm
    const st: any = await a.call('ft_getCollectionStatus_v1', {}, who);
    expect(st.data.monitoring.steps.find((s: any) => s.step === LICENCE_CONTEXT_STEP)).toMatchObject({ state: 'FAILING', code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, essential: false });
    await a.rt.world.advance(25 * HOUR); await absent(); expect((await status(a)).count).toBe(2);   // still failing a day later: the count shows how long
    // a licence is seen again: the pump RECOVERS the condition (one read, one write). Until then it is never aged out, however old (R76f: an error older than two days is NOT healthy).
    const shown = async () => ((await a.call('ft_getCollectionStatus_v1', {}, who)) as any).data.monitoring;
    await a.rt.world.advance(49 * HOUR); const stillOpen = await shown();
    expect(stillOpen.steps.find((s: any) => s.step === LICENCE_CONTEXT_STEP)).toMatchObject({ state: 'FAILING', code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, failures: 2 });
    expect(stillOpen.health.state, 'an old unresolved condition is never healthy').not.toBe('HEALTHY'); expect(stillOpen.health.state).toBe('LICENCE_UNAVAILABLE'); expect(stillOpen.health.conditions[0]).toMatchObject({ code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, unresolved: true, count: 2 });
    const first = (await status(a)).firstFailedAtUtc;
    await absent(); expect((await status(a)).firstFailedAtUtc, 'a later observation keeps firstSeen').toBe(first); expect((await status(a)).count).toBe(3);
    const seen = await pumpWith(a, { active: true, isEvaluation: false })(); expect(seen.outcome).toBe('RAN'); expect((seen as any).licenceContextRecovery).toBe('RECOVERED');
    expect(await status(a)).toMatchObject({ code: null, count: 0 }); expect((await shown()).steps.find((s: any) => s.step === LICENCE_CONTEXT_STEP)).toMatchObject({ state: 'OK', code: null });
    await a.rt.world.advance(HOUR); await absent(); expect(await status(a)).toMatchObject({ code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, count: 1 });   // a returning absence starts a new condition
  });
  it('an expired (present) licence is a normal lapse and records NO disclosure; an installation that never opted in records nothing at all', async () => {
    const a = fresh(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    expect(await pumpWith(a, { active: false })()).toMatchObject({ outcome: 'UNLICENSED' }); expect((await pumpWith(a, { active: false })()).licenceContext).toBeUndefined(); expect(await status(a)).toBeUndefined();
    const b = fresh(); expect((await pumpWith(b, undefined)()).outcome).toBe('NOT_OPTED_IN'); expect(await status(b)).toBeUndefined();
  });
  it('the monitoring view helper renders the entry as a failing, non-essential step with a bounded code', () => {
    const v = monitoringView({ collectionEnabled: true, scheduleEnabled: true, maxPointsPerHour: 1, version: 1 } as never, { v: 1, updatedAtUtc: '2026-12-08T00:00:00.000Z', deferred: [], steps: { [LICENCE_CONTEXT_STEP]: { code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, count: 1, firstFailedAtUtc: null, lastFailedAtUtc: null, lastSuccessAtUtc: null, cursor: null } } });
    expect(v.steps[0]).toMatchObject({ step: LICENCE_CONTEXT_STEP, state: 'FAILING', essential: false }); expect(LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT).toMatch(/^[A-Z0-9_:.-]{1,60}$/);
  });
});
