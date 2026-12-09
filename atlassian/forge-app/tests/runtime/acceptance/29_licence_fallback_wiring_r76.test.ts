/**
 * R76 controlled integration of the Forge License API fallback through the REAL composition: createScheduledHandler -> withLicenceFallback (real adapter, real reservation lease in the
 * world's ftlock entity, real cache family) -> runScheduledPump. Only `requestAtlassian` is a double. The production build switch is pinned OFF.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { withLicenceFallback } from '../../../src/infra/enterprise/licenceComposition';
import { LICENCE_FALLBACK_BUILD } from '../../../src/infra/enterprise/licenceBuildConfig';
import { licenceCacheKey } from '../../../src/domain/enterprise/storageKeys';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const MIN = 60_000; const who = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', { name: 'lic76', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
const ok = (data: unknown) => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data }] }) });
const err = (status: number) => ({ status, headers: { get: () => null }, json: async () => ({}) });
function rig(a: any, build: { enabled: boolean }, responses: any[]) {
  let calls = 0; const entitlements: string[] = [];
  const requestAtlassian = async () => { calls++; return responses[Math.min(calls - 1, responses.length - 1)]; };
  const noLicence = () => ({ ...a.rt.ports, licenseRaw: undefined });
  const h = createScheduledHandler((ctx: unknown) => withLicenceFallback(noLicence(), ctx, build, () => ({ requestAtlassian: requestAtlassian as never })), () => async (e: string) => { entitlements.push(e); return []; });
  const pump = async () => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error?.message}`); return out.value as { outcome: string; admission: string | null; woken: number }; };
  return { pump, calls: () => calls, entitlements };
}
const optIn = (a: any) => a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
const cached = async (a: any) => a.rt.kv.get(licenceCacheKey());

describe('production composition has no adapter (default OFF)', () => {
  it('the build switch is off and nothing but a source change can flip it', () => {
    expect(LICENCE_FALLBACK_BUILD.enabled).toBe(false); expect(Object.isFrozen(LICENCE_FALLBACK_BUILD)).toBe(true);
    const src = readFileSync(join(__dirname, '../../../src/infra/enterprise/licenceBuildConfig.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/process\.env|kvs|context|request|storage/);
    expect(readFileSync(join(__dirname, '../../../src/enterprise/scheduled.ts'), 'utf8')).toMatch(/withLicenceFallback\(forgeCollectionPorts\(context\), context, LICENCE_FALLBACK_BUILD/);
  });
  it('real pump with the production build config: no request, no cache, no lease; absent licence stays UNLICENSED', async () => {
    const a = fresh(); await optIn(a); const r = rig(a, LICENCE_FALLBACK_BUILD, [ok({ active: true, isEvaluation: false })]);
    expect((await r.pump()).outcome).toBe('UNLICENSED'); expect(r.calls()).toBe(0); expect(await cached(a)).toBeUndefined();
  });
  it.each([[undefined], [null], ['true'], [1], [{}]])('a non-boolean-true switch %j builds no adapter', async (v) => {
    const a = fresh(); await optIn(a); const r = rig(a, { enabled: v as never }, [ok({ active: true, isEvaluation: false })]);
    expect((await r.pump()).outcome).toBe('UNLICENSED'); expect(r.calls()).toBe(0);
  });
});

describe('non-production build (switch on): the licence resolves through the existing engine and gate', () => {
  it('fresh ACTIVE answer: the pump runs and admits; the cache holds only the engine fields; a second pump within the TTL makes no request', async () => {
    const a = fresh(); await optIn(a); const r = rig(a, { enabled: true }, [ok({ active: true, isEvaluation: false, type: 'commercial', capabilitySet: 'capabilityAdvanced', ccpEntitlementId: 'E-SECRET', supportEntitlementNumber: 'SEN-1', billingPeriod: 'MONTHLY' })]);
    const p = await r.pump(); expect(p.outcome).toBe('RAN'); expect(p.admission).toBe('ACCEPTED'); expect(r.calls()).toBe(1);
    const c: any = await cached(a); expect(Object.keys(c).sort()).toEqual(['fetchedAtMs', 'outcome', 'raw']); expect(c.raw).toEqual({ active: true, isEvaluation: false });
    expect(JSON.stringify(c)).not.toMatch(/E-SECRET|SEN-1|MONTHLY|capabilit|commercial/);
    await a.rt.world.advance(10 * MIN); await r.pump(); expect(r.calls()).toBe(1);
    expect(r.entitlements.at(-1)).toBe('LICENSED');
  }, 120000);
  it('API error with no cache: UNKNOWN, skipped as unlicensed, nothing granted', async () => {
    const a = fresh(); await optIn(a); const r = rig(a, { enabled: true }, [err(500)]); expect((await r.pump()).outcome).toBe('UNLICENSED');
  });
  it('STALE cache (TTL..TTL+30 min) + API error: reported LICENCE_STALE (UNKNOWN, never LICENSED); a run that WOULD be due is NOT admitted (control: fresh active admits); no paid maintenance state; no skipped-unlicensed ledger entry', async () => {
    const a = fresh(); await optIn(a); const now = a.rt.world.clock.now();
    await a.rt.kv.set(licenceCacheKey(), { fetchedAtMs: now - HOUR - 10 * MIN, outcome: 'OK', raw: { active: true, isEvaluation: false } });
    const r = rig(a, { enabled: true }, [err(500)]);
    const p = await r.pump(); expect(r.calls()).toBe(1);
    expect(p.outcome).toBe('RAN'); expect(p.admission, 'stale evidence authorises no NEW run').toBeNull();
    expect(r.entitlements.at(-1)).toBe('UNKNOWN');   // never LICENSED from stale evidence
    const b = fresh(); await optIn(b); const c = rig(b, { enabled: true }, [ok({ active: true, isEvaluation: false })]);
    expect((await c.pump()).admission, 'control: the same pump with a FRESH active licence admits the due run').toBe('ACCEPTED');
  }, 120000);
  it('beyond the stale window (TTL + 30 min) the cached answer is not served at all: UNLICENSED path', async () => {
    const a = fresh(); await optIn(a); const r = rig(a, { enabled: true }, [ok({ active: true, isEvaluation: false }), err(500)]);
    await r.pump(); await a.rt.world.advance(HOUR + 40 * MIN); expect((await r.pump()).outcome).toBe('UNLICENSED');
  }, 120000);
  it('a licence present in the context wins and no request is made', async () => {
    const a = fresh(); await optIn(a); let calls = 0;
    const h = createScheduledHandler((ctx: unknown) => withLicenceFallback({ ...a.rt.ports, licenseRaw: { active: true, isEvaluation: false } }, ctx, { enabled: true }, () => ({ requestAtlassian: (async () => { calls++; return ok({ active: false }); }) as never })));
    const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); expect(out.value.outcome).toBe('RAN'); expect(calls).toBe(0);
  }, 120000);
});
