/**
 * HARDEN R76g: (1) evidence state x EVERY resolver key matrix on the real registry guard (handlers stubbed to {ok:true}: only the licence decision is observed), (2) static guard that no licence/freshness default to FRESH
 * (or optional evidence parameter) can appear in production source. Evidence states are SIMULATED (injected port); no hosted or production evidence is claimed.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixture, fakeResolver, request, LICENSE } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS, lapseClassOfKey } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { missingEvidence, unavailableEvidence, type LicenceEvidence } from '../../../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement } from '../../../../src/domain/enterprise/entitlement';

const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK' })])) });
const ev = (raw: unknown, status: LicenceEvidence['status'] = 'FRESH', source: LicenceEvidence['source'] = 'PLATFORM_CONTEXT'): LicenceEvidence => ({ raw, status, source, observedAtMs: null, anomalies: [] });
const world = (port: unknown) => { const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-r76g') }); (fx.deps as { license: unknown }).license = port; const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps); return r; };
const portOf = (e: LicenceEvidence | 'THROW' | 'REJECT' | 'GARBAGE' | 'NOEVIDENCEFN') => ({ read: () => undefined, evidence: () => { if (e === 'THROW') throw new Error('x'); if (e === 'REJECT') return Promise.reject(new Error('x')); if (e === 'GARBAGE') return { status: 'FRESH' }; return e; } });
const ACTIVE = LICENSE.active;
const BAD: Array<[string, LicenceEvidence | 'THROW' | 'REJECT' | 'GARBAGE']> = [
  ['STALE active observation', ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION')], ['MISSING', missingEvidence('x')], ['UNAVAILABLE', unavailableEvidence('x')], ['port throws', 'THROW'], ['port rejects', 'REJECT'], ['malformed port answer', 'GARBAGE'],
  ['inactive', ev({ active: false })], ['expired', ev({ active: false, subscriptionEndDate: '2020-01-01T00:00:00Z' })], ['malformed licence value', ev({ active: 'yes' })], ['never licensed', ev(undefined)],
];
const keys = Object.keys(world(portOf(ev(ACTIVE))).defs).filter((k) => /^ft_/.test(k));
const premium = keys.filter((k) => lapseClassOfKey(k) === 'NEW_PAID_WORK');
const nonPremium = keys.filter((k) => lapseClassOfKey(k) !== 'NEW_PAID_WORK' && lapseClassOfKey(k) !== 'CONTINUE_AUTHORISED_WORK');

describe('matrix: evidence state x every NEW_PAID_WORK resolver key', () => {
  it('there are premium keys and non-premium keys (negative control against an empty matrix)', () => { expect(premium.length).toBeGreaterThan(10); expect(nonPremium.length).toBeGreaterThan(10); });
  it('POSITIVE CONTROL: fresh ACTIVE evidence is not refused by the licence guard for a sample of premium keys (the guard is observable)', async () => {
    const r = world(portOf(ev(ACTIVE))); let granted = 0;
    for (const k of premium) { const out: any = await r.defs[k](request({ license: ACTIVE })); if (out.ok === true) granted++; }
    expect(granted).toBeGreaterThan(premium.length / 2);
  });
  for (const [name, e] of BAD) it(`${name}: NO premium key is granted`, async () => {
    const r = world(portOf(e)); const granted: string[] = [];
    // the request ALSO carries an ACTIVE context licence: a bad evidence port must win over it
    for (const k of premium) { const out: any = await r.defs[k](request({ license: ACTIVE })); if (out.ok === true) granted.push(k); }
    expect(granted).toEqual([]);
  });
  it('a deps.license with NO evidence capability grants no premium key even with an ACTIVE context licence', async () => {
    const r = world({ read: (q: any) => q?.context?.license }); const granted: string[] = [];
    for (const k of premium) { const out: any = await r.defs[k](request({ license: ACTIVE })); if (out.ok === true) granted.push(k); }
    expect(granted).toEqual([]);
  });
});

describe('matrix: free-floor / evidence / integrity keys stay available in EVERY evidence state', () => {
  const free = nonPremium.filter((k) => ['FREE_FLOOR', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION'].includes(lapseClassOfKey(k)));
  it('there are free-floor keys including revoke/withdraw', () => { expect(free.length).toBeGreaterThan(5); expect(free).toEqual(expect.arrayContaining(['ft_revokeRole_v1'])); });
  for (const [name, e] of [['ACTIVE', ev(ACTIVE)] as const, ...BAD]) it(`${name}: no free-floor key is refused BY THE LICENCE GUARD`, async () => {
    const r = world(portOf(e)); const refused: string[] = [];
    for (const k of free) { const out: any = await r.defs[k](request({ license: ACTIVE })); if (out.ok !== true && /LICEN[CS]E|LICENCE_/.test(JSON.stringify(out))) refused.push(k); }
    expect(refused).toEqual([]);
  });
});

describe('classifyEntitlement has NO default (omitted / unrecognised status is never FRESH)', () => {
  it.each([[undefined], [null], ['fresh'], ['OK'], [1]])('status %s with an ACTIVE value is UNKNOWN, not LICENSED', (st) => {
    expect((classifyEntitlement({ present: true, active: true } as never, Date.now(), st as never)).state).toBe('UNKNOWN');
  });
});

describe('STATIC GUARD: no licence / freshness default to FRESH or optional evidence parameter in production source', () => {
  const SRC = join(__dirname, '../../../../src');
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'gadget-ui' || n === 'build' ? [] : walk(p)) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []; });
  const files = walk(SRC).map((f) => [f.slice(SRC.length + 1), readFileSync(f, 'utf8')] as const);
  const DEFAULTS_TO_FRESH = (l: string): boolean => !/^\s*(export\s+)?type\s/.test(l) && /(\?\?|\|\||[^=!<>]=(?!=|>))\s*['"]FRESH['"]/.test(l);
  const code = (l: string) => l.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
  it('no `?? \'FRESH\'`, `|| \'FRESH\'`, `= \'FRESH\'` default on a line that concerns a licence, entitlement or evidence', () => {
    const bad: string[] = [];
    for (const [f, s] of files) s.split('\n').forEach((raw, i) => { const l = code(raw); if (DEFAULTS_TO_FRESH(l) && /licen[cs]e|entitle|evidence|freshness/i.test(l) && !/planner|viewModels/.test(f)) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 120)}`); });
    expect(bad).toEqual([]);
  });
  it('NEGATIVE CONTROL: the guard pattern does catch the historical fail-open spellings', () => { for (const l of ["const f = ev.freshness ?? 'FRESH';", "function g(freshness = 'FRESH') {}", "licence = x || 'FRESH'"]) expect(DEFAULTS_TO_FRESH(l), l).toBe(true); expect(DEFAULTS_TO_FRESH("export type LicenceFreshness = 'FRESH' | 'STALE';")).toBe(false); expect(DEFAULTS_TO_FRESH("if (f === 'FRESH') return")).toBe(false); });
  it('a catch block never yields FRESH', () => { const bad = files.filter(([, s]) => /catch\s*(\([^)]*\))?\s*\{\s*return\s+(['"]FRESH['"]|platformContextEvidence)/.test(s)).map(([f]) => f); expect(bad).toEqual([]); });
  it('licence EVIDENCE objects with status FRESH are built only by the three reviewed constructors', () => {
    const ALLOWED = new Set(['domain/enterprise/licenceFreshness.ts', 'infra/enterprise/licenceEvidence.ts']);
    const bad = files.filter(([f, s]) => !ALLOWED.has(f) && /status:\s*['"]FRESH['"][^\n]*source:\s*['"](PLATFORM_CONTEXT|INSTALLATION_OBSERVATION)['"]/.test(s)).map(([f]) => f); expect(bad).toEqual([]);
  });
  it('no optional licence / freshness / evidenceStatus parameter or field except the reviewed `licenceEvidence?` on CollectionPorts (derived by portsLicenceEvidence: absent = MISSING)', () => {
    const bad: string[] = [];
    for (const [f, s] of files) s.split('\n').forEach((raw, i) => { const l = code(raw); if (/\b(licen[cs]eFreshness|licenceFreshness|freshness|licenceEvidence|licenseEvidence|evidenceStatus)\??\s*[:?]/.test(l) && /\b(licen[cs]eFreshness|licenceFreshness|freshness|licenceEvidence|licenseEvidence|evidenceStatus)\?:/.test(l) && !(f === 'infra/enterprise/collectionRuntime.ts' && /licenceEvidence\?: LicenceEvidence/.test(l))) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 120)}`); });
    expect(bad).toEqual([]);
  });
  it('classifyEntitlement and ScheduledGateInput declare freshness as REQUIRED', () => {
    expect(readFileSync(join(SRC, 'domain/enterprise/entitlement.ts'), 'utf8')).toMatch(/classifyEntitlement\(read: LicenseRead, nowMs: number, freshness: LicenceEvidenceStatus\)/);
    expect(readFileSync(join(SRC, 'domain/enterprise/assurance/licensing.ts'), 'utf8')).toMatch(/freshness: LicenceEvidenceStatus \}/);
  });
});
