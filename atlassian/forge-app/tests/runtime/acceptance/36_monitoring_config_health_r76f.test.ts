/**
 * R76f through the real resolver composition (source-level, LOCALLY_REACHABLE; not hosted): (1) in every licence state an administrator may switch monitoring OFF, but premium ACTIVATION is refused without a valid entitlement;
 * mandatory safeguards are refused; (2) ft_getCollectionStatus_v1 exposes the explicit health state, never "healthy" while LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT (or any condition) is unresolved, even when older than two days.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT } from '../../../src/infra/enterprise/pumpStatus';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const DAY = 24 * HOUR; const admin = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', { name: 'm76f', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
const lic = (l: unknown) => ({ ...admin, license: l });
const version = async (a: any, ...l: unknown[]) => ((await a.call('ft_getCollectionStatus_v1', {}, lic(l.length ? l[0] : LICENSE.active))) as any).data.flags.version as number;
const set = async (a: any, patch: object, l: unknown) => a.call('ft_setCollectionFlags_v1', { expectedVersion: await version(a, l), ...patch }, lic(l)) as Promise<any>;
const health = async (a: any, ...l: unknown[]) => ((await a.call('ft_getCollectionStatus_v1', {}, lic(l.length ? l[0] : LICENSE.active))) as any).data.monitoring.health;
const pumpWith = (a: any, licenseRaw: unknown) => { const h = createScheduledHandler(() => ({ ...a.rt.ports, licenseRaw }), () => async () => []); return async () => { const o: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (o.value === undefined) throw new Error(`pump ${o.status}`); return o.value; }; };

describe('monitoring configuration by licence state (resolver)', () => {
  for (const name of ['inactive', 'expired', 'undefined', 'malformed'] as const) {
    it(`${name}: switching OFF / reducing is allowed; switching ON is refused (LICENSE_REQUIRED, audited, nothing changed)`, async () => {
      const a = fresh(); expect((await set(a, { scheduleEnabled: true }, LICENSE.active)).ok).toBe(true);   // opted in while licensed
      const v0 = await version(a, LICENSE[name]);
      expect(await set(a, { features: { briefingGeneration: false } }, LICENSE[name])).toMatchObject({ ok: true, data: { audit: { kind: 'FLAGS_CHANGED', outcome: 'ALLOWED' } } });
      expect(await set(a, { maxPointsPerHour: 200 }, LICENSE[name])).toMatchObject({ ok: true });
      expect(await set(a, { scheduleEnabled: false }, LICENSE[name])).toMatchObject({ ok: true });
      const v1 = await version(a, LICENSE[name]); expect(v1).toBe(v0 + 3);
      const denied = await set(a, { scheduleEnabled: true }, LICENSE[name]); expect(denied).toMatchObject({ ok: false, code: 'LICENSE_REQUIRED', status: 'LICENSE_REQUIRED', audit: { kind: 'FLAGS_CHANGE_DENIED', outcome: 'DENIED' } });
      expect(await set(a, { features: { briefingGeneration: true } }, LICENSE[name])).toMatchObject({ ok: false, code: 'LICENSE_REQUIRED' });
      expect(await version(a, LICENSE[name]), 'a refused activation changes nothing').toBe(v1);
      expect(await set(a, { scheduleEnabled: true }, LICENSE.active), 'with a valid entitlement the same activation is accepted').toMatchObject({ ok: true });
    });
  }
  it('a non-administrator is still refused for a reduction in any licence state (authority is not weakened)', async () => {
    const a = makeAcceptance({ probe: 'NOT_ADMIN' } as never); const r: any = await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: false }, lic(LICENSE.expired)); expect(r.ok).toBe(false);
  });
  it('mandatory safeguards cannot be disabled in any licence state', async () => {
    for (const l of [LICENSE.active, LICENSE.inactive, LICENSE.expired]) {
      const a = fresh(); const v = await version(a);
      for (const patch of [{ features: { 'R.sweepRetention': false } }, { auditTrail: false }, { features: { evidenceIntegrity: false } }]) expect(await set(a, patch, l)).toMatchObject({ ok: false, code: 'MANDATORY_SAFEGUARD' });
      expect(await version(a)).toBe(v);
    }
  });
});

describe('monitoring health (resolver)', () => {
  it('never opted in -> NEVER_OPTED_IN; switched off after being on -> DISABLED', async () => {
    const a = fresh(); expect(await health(a)).toMatchObject({ state: 'NEVER_OPTED_IN', healthy: false });
    await set(a, { scheduleEnabled: true }, LICENSE.active); await a.rt.world.advance(3 * HOUR); await pumpWith(a, LICENSE.active)();   // a scheduled run is recorded
    await set(a, { scheduleEnabled: false }, LICENSE.active);
    expect(await health(a)).toMatchObject({ state: 'DISABLED', healthy: false });   // "ever opted in" is inferred from recorded runs / pump status (the flags record keeps no opt-in history): documented limitation
  });
  it('licence states: unlicensed vs unavailable are distinguished for an opted-in installation', async () => {
    const a = fresh(); await set(a, { scheduleEnabled: true }, LICENSE.active);
    expect((await health(a, LICENSE.expired)).state).toBe('UNLICENSED'); expect((await health(a, LICENSE.inactive)).state).toBe('UNLICENSED'); expect((await health(a, LICENSE.undefined)).state).toBe('UNLICENSED');
    expect((await health(a, LICENSE.malformed)).state).toBe('LICENCE_UNAVAILABLE');
    expect(await health(a, LICENSE.active)).toMatchObject({ state: 'AWAITING_FIRST_RUN', healthy: false, lastSuccessfulCollectionAtUtc: null });
  });
  it('LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT stays an unresolved visible condition for days (never HEALTHY, firstSeen kept, count raised) until a scheduled pump sees a licence', async () => {
    const a = fresh(); await set(a, { scheduleEnabled: true }, LICENSE.active);
    const absent = pumpWith(a, undefined); await absent(); const first = (await health(a)).conditions[0].firstSeenUtc;
    for (let d = 0; d < 4; d++) { await a.rt.world.advance(DAY + HOUR); await absent(); }
    const h = await health(a, LICENSE.active);   // the administrator's own context IS licensed, yet the scheduled context is not: still unresolved
    expect(h).toMatchObject({ state: 'LICENCE_UNAVAILABLE', healthy: false, blockageCode: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT }); expect(h.blockageReason).toBeTruthy(); expect(h.nextAction).toBeTruthy();
    expect(h.conditions[0]).toMatchObject({ code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, unresolved: true, firstSeenUtc: first }); expect(h.conditions[0].count).toBeGreaterThanOrEqual(5);
    await a.rt.world.advance(3 * DAY);   // an error older than two days with no new write: still not healthy
    expect((await health(a)).healthy).toBe(false); expect((await health(a)).state).toBe('LICENCE_UNAVAILABLE');
    const seen = await pumpWith(a, LICENSE.active)(); expect(seen.licenceContextRecovery).toBe('RECOVERED');
    const after = await health(a); expect(after.conditions).toEqual([]); expect(after.state).not.toBe('LICENCE_UNAVAILABLE');
  });
});
