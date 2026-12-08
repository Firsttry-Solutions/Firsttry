/**
 * Runtime builder F / registration gate: every enterprise key is classified, enumerated and routed through the single registration authority. Covers the demo
 * module (all classification shapes) and, when present in the tree (merge time), every module of the other runtime branches.
 */
import { lapseClassOfKey } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { DELEGATED_CAPABILITY_ROLE } from '../../../../src/domain/enterprise/sharedContracts';
import { declareWiring } from '../../../../src/resolvers/enterprise/modules';
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { registerEnterpriseModules, validateEnterpriseModules, enterpriseClassificationRows, enterpriseGaps } from '../../../../src/resolvers/enterprise/registry';
import { combinedClassification } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { makeFixture, fakeResolver, request, licensedRequest } from '../../../support/enterprise/runtime.mts';
import { makeDemoModule, newEffects } from '../../../support/enterprise/demoModule.mts';
import { loadRuntimeModules } from '../../../support/enterprise/allModules.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { blankCommentsAndStrings } from '../../../support/assurance/resolverEnumeration.mts';

const APP = join(__dirname, '..', '..', '..', '..');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(p) ? [p] : []; });
const mk = (m: ReturnType<typeof makeDemoModule>[]) => m;

describe('classification gate', () => {
  const demo = makeDemoModule(newEffects());
  it('the demo module is valid, has no gaps, and its rows combine with the shipped table without collision', () => {
    expect(validateEnterpriseModules([demo])).toEqual([]); expect(enterpriseGaps([demo])).toEqual([]);
    const rows = enterpriseClassificationRows([demo]);
    expect(rows.length).toBe(Object.keys(demo.resolvers).length);
    expect(combinedClassification(rows).length).toBe(26 + rows.length);
  });
  it('registration defines exactly the classified keys: recording resolver double, real handler map', () => {
    const r = fakeResolver(); const fx = makeFixture();
    const defined = registerEnterpriseModules(r, [demo], fx.deps);
    expect(defined).toEqual(Object.keys(r.defs).sort() as never);
    expect(defined).toEqual(enterpriseClassificationRows([demo]).map((x) => x.key));
  });
  const bad: Array<[string, Partial<ReturnType<typeof makeDemoModule>>, string]> = [
    ['an unclassified key', { classification: {} }, 'KEY_UNCLASSIFIED'],
    ['VIEW_PUBLIC_STATUS under an enterprise class (would bypass the administrator check)', { resolvers: { ft_pub_v1: async () => 1 }, classification: { ft_pub_v1: { class: 'ADMIN', capability: 'VIEW_PUBLIC_STATUS' } }, separation: undefined }, 'CAPABILITY_PUBLIC_NOT_ALLOWED'],
    ['a feature of another capability', { resolvers: { ft_f_v1: async () => 1 }, classification: { ft_f_v1: { class: 'ADMIN', capability: 'COLLECT', feature: 'EXPORT_PACK_V4' } }, separation: undefined }, 'FEATURE_INVALID'],
    ['a paid feature under the free class', { resolvers: { ft_f_v1: async () => 1 }, classification: { ft_f_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE', feature: 'EXPORT_PACK_V5' } }, separation: undefined }, 'PAID_CAPABILITY_WITHOUT_LICENCE_GATE'],
    ['an unknown attribution class', { resolvers: { ft_f_v1: async () => 1 }, classification: { ft_f_v1: { class: 'ADMIN', capability: 'COLLECT', attribution: 'MAYBE' as never } }, separation: undefined }, 'ATTRIBUTION_INVALID'],
    ['a separation hook for a key that does not exist', { separation: { ft_ghost_v1: () => 'DIFFERENT_ACTOR' } }, 'SEPARATION_HOOK_INVALID'],
  ];
  for (const [name, over, code] of bad) it(`refuses ${name}`, () => {
    const m = { ...demo, ...over, ...(code === 'KEY_UNCLASSIFIED' ? {} : { resolvers: over.resolvers ?? demo.resolvers, classification: over.classification ?? demo.classification }) };
    expect(validateEnterpriseModules([m as never]).join(' ')).toContain(code);
  });
  it('soft gaps are reported: undeclared attribution and an APPROVE key without a separation hook', () => {
    const m = { ...demo, classification: { ...demo.classification, ft_demoApprove_v1: { class: 'ADMIN_LICENSED' as const, capability: 'APPROVE' as const } }, separation: {} };
    expect(enterpriseGaps([m])).toEqual(['ATTRIBUTION_UNDECLARED:demo:ft_demoApprove_v1', 'SEPARATION_HOOK_MISSING:demo:ft_demoApprove_v1']);
  });
  it('the shipped list in this tree has every key classified (empty or coordinator-wired)', () => {
    expect(validateEnterpriseModules(ENTERPRISE_MODULES)).toEqual([]);
  });
});

describe('single registration authority: no other enterprise file defines a resolver', () => {
  it('only registry.ts calls .define( among the enterprise resolver/infra/handler files', () => {
    const files = [...walk(join(APP, 'src/resolvers/enterprise')), ...walk(join(APP, 'src/infra/enterprise')), ...['scheduled', 'consumer'].map((n) => join(APP, 'src/enterprise', `${n}.ts`)).filter((f) => { try { return statSync(f).isFile(); } catch (e) { return false; } })];
    const offenders = files.filter((f) => !f.endsWith('resolvers/enterprise/registry.ts') && /\.define\s*\(/.test(blankCommentsAndStrings(readFileSync(f, 'utf8'))));
    expect(offenders.map((f) => f.slice(APP.length + 1))).toEqual([]);
  });
});

describe('all runtime modules present in this tree (fixture for merge time)', () => {
  it('loads every module of the other runtime branches, or says explicitly which are absent', async () => {
    const { loaded: loadedRaw, skipped } = await loadRuntimeModules();
    const loaded = loadedRaw.map(declareWiring);   // R67: modules.ts declares attribution / feature / separation centrally
    for (const s of skipped) console.info(s);
    expect(loaded.length + skipped.length).toBe(4);
    if (loaded.length === 0) { expect(skipped.length).toBe(4); return; }
    expect(validateEnterpriseModules(loaded)).toEqual([]);
    expect(enterpriseGaps(loaded), 'every key must declare attribution (NONE or PERSON_ATTRIBUTED_WRITE) and every APPROVE key needs a separation hook').toEqual([]);
    const r = fakeResolver(); const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('s') });
    const keys = registerEnterpriseModules(r, loaded, fx.deps);
    expect([...keys].sort()).toEqual(enterpriseClassificationRows(loaded).map((x) => x.key).sort());
    expect(combinedClassification(enterpriseClassificationRows(loaded)).length).toBe(26 + keys.length);
  });
  it('every registered key (demo + loaded modules) refuses: no identity, wrong tenant, non-administrator, and (paid) unlicensed, before any handler effect', async () => {
    const { loaded } = await loadRuntimeModules(); const effects = newEffects();
    const modules = [makeDemoModule(effects), ...loaded];
    const rows = enterpriseClassificationRows(modules);
    const probes: Array<[string, unknown, string]> = [['no identity', request({ accountId: null, license: { active: true } }), 'NO_IDENTITY'], ['wrong tenant', request({ cloudId: null, license: { active: true } }), 'TENANT_MISMATCH']];
    for (const [label, req, code] of probes) {
      const fx = makeFixture(); const r = fakeResolver(); registerEnterpriseModules(r, modules, fx.deps);
      for (const row of rows) expect(await r.defs[row.key](req), `${label} ${row.key}`).toMatchObject({ ok: false, debugCode: code });
      expect(fx.transport.calls()).toBe(0);
    }
    const fx = makeFixture({ transport: (await import('../../../support/enterprise/runtime.mts')).scriptedTransport('NOT_ADMIN') }); const r = fakeResolver(); registerEnterpriseModules(r, modules, fx.deps);
    // administrator-only keys: NOT_ADMINISTRATOR; DELEGATED capabilities (one shared table): a caller with no role assignment gets ROLE_NOT_ASSIGNED (never an allow)
    for (const row of rows) expect(await r.defs[row.key](licensedRequest('active')), row.key).toMatchObject({ ok: false, debugCode: DELEGATED_CAPABILITY_ROLE[row.capability] ? 'ROLE_NOT_ASSIGNED' : 'NOT_ADMINISTRATOR' });
    const fx2 = makeFixture(); const r2 = fakeResolver(); registerEnterpriseModules(r2, modules, fx2.deps);
    // R76d: a lapse refuses every licensed key whose lapse class is NEW paid work or in-flight continuation; keys the table classes as existing-evidence access/export are not licence-gated (licenceLapsePolicy.ts)
    for (const row of rows.filter((x) => x.classification === 'ADMIN_LICENSED' && (['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK'] as string[]).includes(lapseClassOfKey(x.key)))) expect(await r2.defs[row.key](licensedRequest('inactive')), row.key).toMatchObject({ ok: false, debugCode: 'LICENSE_REQUIRED' });
    for (const row of rows.filter((x) => x.classification === 'ADMIN_LICENSED' && !(['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK'] as string[]).includes(lapseClassOfKey(x.key)))) expect(await r2.defs[row.key](licensedRequest('inactive')), row.key).not.toMatchObject({ debugCode: 'LICENSE_REQUIRED' });
    expect(effects.calls).toEqual([]);
    expect(mk).toBeDefined();
  });
});
