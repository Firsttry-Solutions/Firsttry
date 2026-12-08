/** R76: entitlement freshness and grace policy, stale reporting, no production licence override, SDK compatibility of the Forge binding. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { LICENCE_STALE_WINDOW_MS, LICENCE_TTL_MS, LICENCE_WORK_CLASSES, licenceFreshnessOf, licenceWorkDecision, type LicenceWorkClass } from '../../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot, paidFeaturesAllowed } from '../../../src/domain/enterprise/entitlement';
import { chunkBoundaryGate, scheduledRunGate } from '../../../src/domain/enterprise/assurance/licensing';
import { reconcileLicence } from '../../../src/domain/enterprise/licenceFallback';

const NOW = Date.UTC(2026, 11, 8, 12); const cfg = { lapseGraceMs: 0, transitionNoticeMs: 0 };
const active = { active: true, isEvaluation: false };
const a = (raw: unknown, f: 'FRESH' | 'STALE' = 'FRESH') => classifyEntitlement(readLicenseSnapshot(raw), NOW, f);

describe('freshness boundaries', () => {
  it('<= TTL fresh, TTL..TTL+30min stale, beyond or negative: nothing', () => {
    expect(licenceFreshnessOf(0)).toBe('FRESH'); expect(licenceFreshnessOf(LICENCE_TTL_MS - 1)).toBe('FRESH');
    expect(licenceFreshnessOf(LICENCE_TTL_MS)).toBe('STALE'); expect(licenceFreshnessOf(LICENCE_TTL_MS + LICENCE_STALE_WINDOW_MS - 1)).toBe('STALE');
    expect(licenceFreshnessOf(LICENCE_TTL_MS + LICENCE_STALE_WINDOW_MS)).toBeNull(); expect(licenceFreshnessOf(-1)).toBeNull(); expect(licenceFreshnessOf(NaN)).toBeNull();
  });
});

describe('a stale snapshot is reported LICENCE_STALE and never as active', () => {
  it('stale active -> UNKNOWN / LICENCE_STALE, paid not allowed; stale trial likewise; the anomaly is exposed', () => {
    for (const raw of [active, { active: true, isEvaluation: true }]) { const x = a(raw, 'STALE'); expect([x.state, x.reason, paidFeaturesAllowed(x)]).toEqual(['UNKNOWN', 'LICENCE_STALE', false]); expect(x.anomalies).toContain('LICENCE_STALE'); }
    expect(a(active).state).toBe('LICENSED');
  });
  it('stale evidence of a lapse stays a lapse; absent and malformed are unchanged', () => {
    expect(a({ active: false }, 'STALE').state).toBe('UNLICENSED'); expect(a(undefined, 'STALE').reason).toBe('LICENSE_UNDEFINED'); expect(a({ active: 'x' }, 'STALE').state).toBe('UNKNOWN');
  });
  it('reconcile flags stale cache answers; the new-run gate refuses them; the chunk gate lets an authorised run finish; a stale lapse still aborts', () => {
    const r = reconcileLicence(undefined, { source: 'FALLBACK_API', outcome: 'OK', raw: active, fromCache: true, stale: true, reason: 'x' }); expect(r.freshness).toBe('STALE');
    const g = (raw: unknown, f: 'FRESH' | 'STALE') => ({ serverContext: { license: raw }, nowMs: NOW, observation: null, config: cfg, freshness: f });
    expect(scheduledRunGate(g(active, 'STALE')).run).toBe(false); expect(scheduledRunGate(g(active, 'FRESH')).run).toBe(true);
    expect(chunkBoundaryGate(g(active, 'STALE')).continue).toBe(true); expect(chunkBoundaryGate(g({ active: false }, 'STALE')).continue).toBe(false); expect(chunkBoundaryGate(g(undefined, 'FRESH')).continue).toBe(false);
  });
});

describe('policy table (licenceWorkDecision)', () => {
  const states: Array<[string, { state: string; reason: string }]> = [['FRESH active', a(active)], ['FRESH trial', a({ active: true, isEvaluation: true })], ['STALE', a(active, 'STALE')], ['lapsed', a({ active: false })], ['unlicensed', a(undefined)], ['unknown', a({ active: 'x' })]];
  const expected: Record<string, Partial<Record<LicenceWorkClass, boolean>>> = {
    'FRESH active': { NEW_PAID_WORK: true, CONTINUE_AUTHORISED_WORK: true, EVIDENCE_EXPORT: true },
    'FRESH trial': { NEW_PAID_WORK: true, CONTINUE_AUTHORISED_WORK: true, EVIDENCE_EXPORT: true },
    STALE: { NEW_PAID_WORK: false, CONTINUE_AUTHORISED_WORK: true, EVIDENCE_EXPORT: true },
    lapsed: { NEW_PAID_WORK: false, CONTINUE_AUTHORISED_WORK: false, EVIDENCE_EXPORT: true },   // R76d: export of EXISTING evidence survives a lapse (owner directive R76 E)
    unlicensed: { NEW_PAID_WORK: false, CONTINUE_AUTHORISED_WORK: false, EVIDENCE_EXPORT: false },
    unknown: { NEW_PAID_WORK: false, CONTINUE_AUTHORISED_WORK: false, EVIDENCE_EXPORT: true },
  };
  it.each(states)('%s', (name, asmt) => {
    for (const w of LICENCE_WORK_CLASSES) {
      const never = ['FREE_FLOOR', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION'].includes(w);
      expect(licenceWorkDecision(asmt, w).allowed, `${name}/${w}`).toBe(never ? true : expected[name][w]);
    }
  });
  it('unknown work class fails closed', () => { expect(licenceWorkDecision(a(active), 'SOMETHING' as never).allowed).toBe(false); });
  it('the stale-window refusal is explicit', () => { expect(licenceWorkDecision(a(active, 'STALE'), 'NEW_PAID_WORK').code).toBe('LICENCE_STALE_NO_NEW_PAID_WORK'); });
});

describe('no production licence override', () => {
  const walk = (d: string, o: string[] = []): string[] => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? (n === 'node_modules' || n === 'gadget-ui' ? 0 : walk(p, o)) : /\.tsx?$/.test(n) && o.push(p); } return o; };
  const src = join(__dirname, '../../../src');
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  it('the adapter, composition, binding, coordination and build-config modules read no environment variable, flag store or request value', () => {
    for (const f of ['licenseApiAdapter', 'licenceComposition', 'licenceForge', 'licenceCoordination', 'licenceBuildConfig']) {
      const t = strip(readFileSync(join(src, 'infra/enterprise', `${f}.ts`), 'utf8')); expect(t, f).not.toMatch(/process\.env|import\.meta\.env|FLAGS|getFlags|override|OVERRIDE|force/i);
    }
  });
  it('nothing in src names a licence override, force-active or bypass switch', () => {
    const bad = walk(src).filter((f) => !f.endsWith('assurance/threatModel.ts') && /LICEN[CS]E_?(OVERRIDE|FORCE|BYPASS|ALWAYS_ACTIVE)|FORCE_?ACTIVE|FT_LICEN[CS]E_/i.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });
  it('the manifest.yml (production) declares no licensing and the production handler wires only the build switch', () => {
    expect(readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8')).not.toMatch(/licensing/);
    expect(strip(readFileSync(join(src, 'enterprise/scheduled.ts'), 'utf8'))).not.toMatch(/process\.env/);
  });
});

describe('SDK compatibility (installed @forge/api 8.5.1)', () => {
  const src = join(__dirname, '../../../src');
  it('requestAtlassian is typed RequestProductMethod(url: Route) and the SDK rejects a plain string path; the binding therefore builds the path with route', () => {
    const d = readFileSync(join(__dirname, '../../../node_modules/@forge/api/out/index.d.ts'), 'utf8');
    expect(d).toMatch(/export type RequestProductMethod = \(url: Route, init\?: RequestInit\) => Promise<APIResponse>;/); expect(d).toMatch(/requestAtlassian: RequestProductMethod;/);
    const js = readFileSync(join(__dirname, '../../../node_modules/@forge/api/out/api/fetch.js'), 'utf8');
    expect(js).toMatch(/requestAtlassian: wrapRequestProduct\(__fetchProduct\(\{ provider: 'app', remote: 'stargate'/); expect(js).toMatch(/const requestProduct = |const wrapRequestProduct = \(requestProduct\) => \(path, init\) => \{\s*const safeUrl = \(0, safeUrl_1\.requireSafeUrl\)\(path\)/);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sdk = require('@forge/api'); expect(() => sdk.asApp().requestAtlassian('/forge/app/v1/license', { method: 'GET' })).toThrow(/You must create your route/);
    const bind = readFileSync(join(src, 'infra/enterprise/licenceForge.ts'), 'utf8'); expect(bind).toMatch(/route`\/forge\/app\/v1\/license`/); expect(bind).toMatch(/asApp\(\)/); expect(bind).not.toMatch(/asUser|requestJira|fetch\(/);
    expect(sdk.route`/forge/app/v1/license`.value).toBe('/forge/app/v1/license');
  });
});
