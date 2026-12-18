/**
 * Runtime builder F / free-versus-paid enforcement END TO END with the real registry: five licence states plus malformed, the never-paywalled floor after a lapse,
 * 0 paid effects when unlicensed, grace as configured, scheduled gate, and "nothing is activated" (no manifest licensing, no scope change).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerEnterpriseModules } from '../../../../src/resolvers/enterprise/registry';
import { FEATURE_POLICY, FREE_FLOOR_FEATURES } from '../../../../src/domain/enterprise/capabilityTiers';
import { makeFixture, fakeResolver, licensedRequest, LICENSE, T0, type LicenseName } from '../../../support/enterprise/runtime.mts';
import { makeDemoModule, newEffects, DEMO_FREE_KEYS, DEMO_PAID_KEYS } from '../../../support/enterprise/demoModule.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';

const APP = join(__dirname, '..', '..', '..', '..');
const STATES: LicenseName[] = ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'];
const PAID_STATES = new Set<LicenseName>(['active', 'trial']);
const ON = { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' };

function setup(o: Parameters<typeof makeFixture>[0] = {}) {
  const fx = makeFixture({ env: ON, installSecret: syntheticInstallSecret('s'), ...o }); const effects = newEffects(); const r = fakeResolver();
  registerEnterpriseModules(r, [makeDemoModule(effects)], fx.deps);
  return { fx, effects, r };
}

describe('every licence state against every demo key (free floor and paid)', () => {
  for (const st of STATES) {
    it(`${st}: free-floor keys always run; paid keys run only for active and trial; a refusal is LICENSE_REQUIRED and runs nothing`, async () => {
      const { effects, r, fx } = setup();
      for (const k of DEMO_FREE_KEYS) expect(await r.defs[k](licensedRequest(st)), k).toMatchObject({ ok: true });
      const freeCalls = effects.calls.length; expect(freeCalls).toBe(DEMO_FREE_KEYS.length);
      const before = fx.world.kvs.rawKeys('ft:gov:v1:demo').length;
      for (const k of DEMO_PAID_KEYS) {
        const out = await r.defs[k](licensedRequest(st)) as any;
        if (PAID_STATES.has(st)) expect(out.ok, `${st} ${k}`).toBe(true);
        else expect(out, `${st} ${k}`).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', retryable: false });
      }
      if (!PAID_STATES.has(st)) { expect(effects.calls.length).toBe(freeCalls); expect(fx.world.kvs.rawKeys('ft:gov:v1:demo').length).toBe(before); }   // 0 paid effects
    });
  }
  it('the LICENSE_REQUIRED message keeps the floor visible and names no date or plan', async () => {
    const { r } = setup(); const out = await r.defs.ft_demoCampaignRead_v1(licensedRequest('expired')) as any;
    expect(out.reason).toContain('Stored evidence, collection, export and deletion remain available'); expect(JSON.stringify(out)).not.toMatch(/2026|2027|COMMERCIAL/);
  });
});

describe('existing free customers keep the FREE floor, also after a lapse', () => {
  it('the floor features are exactly the FREE rows and none needs a licence; offline verification has no server capability at all', () => {
    expect([...FREE_FLOOR_FEATURES].sort()).toEqual(['COLLECT_MANUAL', 'COVERAGE_VIEW', 'DELETE_STORED_EVIDENCE', 'EXPORT_PACK_V4', 'EXPORT_PACK_V5', 'EXPORT_STORED_EVIDENCE', 'OFFLINE_VERIFICATION', 'READ_STORED_EVIDENCE', 'RECHECK_LIFECYCLE']);
    expect(FEATURE_POLICY.OFFLINE_VERIFICATION.capability).toBeNull();
  });
  it('after a lapse (expired, inactive, absent, malformed): collection, coverage, recheck, format-4 export, deletion, reading and exporting stored evidence all still work', async () => {
    for (const st of ['expired', 'inactive', 'undefined', 'malformed'] as const) {
      const { r } = setup();
      for (const k of DEMO_FREE_KEYS) expect(await r.defs[k](licensedRequest(st)), `${st} ${k}`).toMatchObject({ ok: true });
    }
  });
  it('the floor is also available while identity persistence is OFF (identity gating never blocks the floor)', async () => {
    const { r } = setup({ env: {}, installSecret: null });
    for (const k of DEMO_FREE_KEYS) expect(await r.defs[k](licensedRequest('undefined')), k).toMatchObject({ ok: true });
  });
  it('R76 final closure: the format 5 export of EXISTING evidence is free floor like format 4 (never licence-gated); a genuinely paid feature on a free capability (drift) is still gated', async () => {
    const { r } = setup();
    expect(await r.defs.ft_demoExportV4_v1(licensedRequest('inactive'))).toMatchObject({ ok: true });
    expect(await r.defs.ft_demoExportV5_v1(licensedRequest('inactive'))).toMatchObject({ ok: true });
    expect(await r.defs.ft_demoExportV5_v1(licensedRequest('undefined'))).toMatchObject({ ok: true });
    expect(await r.defs.ft_demoDrift_v1(licensedRequest('inactive'))).toMatchObject({ status: 'LICENSE_REQUIRED' });
  });
});

describe('grace and transition as configured (no persisted state: the observation loader is injected)', () => {
  const obs = (lapsedSinceMs: number | null) => ({ lastState: 'UNLICENSED', lastObservedAtMs: T0 - 1000, firstObservedAtMs: T0 - 90 * 86_400_000, lapsedSinceMs });
  it('default: no grace. Configured: inside the window paid features keep working, outside they stop; never-licensed gets no grace; the loader runs only after the administrator is verified', async () => {
    let loads = 0; const lapsed = obs(T0 - 2 * 86_400_000);
    const cfg = { lapseGraceMs: 3 * 86_400_000, transitionNoticeMs: 0 };
    const a = setup({ licensing: cfg, loadObservation: () => { loads += 1; return lapsed; } });
    expect(await a.r.defs.ft_demoCampaignRead_v1(licensedRequest('expired'))).toMatchObject({ ok: true });
    expect(await a.r.defs.ft_demoCampaignRead_v1(licensedRequest('undefined'))).toMatchObject({ status: 'LICENSE_REQUIRED' });
    const b = setup({ licensing: { lapseGraceMs: 86_400_000, transitionNoticeMs: 0 }, loadObservation: () => lapsed });
    expect(await b.r.defs.ft_demoCampaignRead_v1(licensedRequest('expired'))).toMatchObject({ status: 'LICENSE_REQUIRED' });
    const c = setup(); expect(await c.r.defs.ft_demoCampaignRead_v1(licensedRequest('expired'))).toMatchObject({ status: 'LICENSE_REQUIRED' });
    const d = setup({ licensing: cfg, loadObservation: () => { loads += 1; return lapsed; }, transport: undefined });
    (d.fx.transport as any).script = 'NOT_ADMIN'; const before = loads;
    await d.r.defs.ft_demoCampaignRead_v1(licensedRequest('expired')); expect(loads).toBe(before);
  });
});

describe('nothing is activated: no manifest licensing, no scope or egress change, no production licence override', () => {
  const manifest = readFileSync(join(APP, 'manifest.yml'), 'utf8');
  it('manifest has no app.licensing block and no licensing enable', () => {
    expect(manifest).not.toMatch(/^\s*licensing\s*:/m);
    expect(manifest).not.toMatch(/enabled:\s*true\s*\n\s*#?\s*licens/i);
    const app = /^app:\s*\n((?:[ \t]+.*\n|\n)*)/m.exec(manifest);
    expect(app).not.toBeNull(); expect(app![1]).not.toMatch(/licens/i);
  });
  it('production source never imports the injected licence source or the synthetic test support', () => {
    const deps = readFileSync(join(APP, 'src/infra/enterprise/deps.ts'), 'utf8');
    expect(deps).not.toMatch(/injectedLicenseSource|snapshotToRawLicense|syntheticActors/);
  });
  it('the non-production licence-state mechanism is documented as HOSTED_UNVERIFIED (forge install --license active|inactive|trial)', () => {
    const doc = readFileSync(join(APP, 'docs/enterprise/RUNTIME_AUTHORISATION_F.md'), 'utf8');
    expect(doc).toContain('forge install --environment development --license active');
    expect(doc).toMatch(/HOSTED_UNVERIFIED/);
  });
});
