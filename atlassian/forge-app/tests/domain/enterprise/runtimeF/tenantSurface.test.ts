/**
 * Runtime builder F / tenant isolation over the full registered surface: cross-tenant contexts, storage key namespaces under a two-installation run, module-level
 * state in infra/enterprise and resolvers/enterprise (the domain scan lives in assurance/tenantIsolation.test.ts), and dynamic-code hygiene of the runtime files.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { registerEnterpriseModules } from '../../../../src/resolvers/enterprise/registry';
import { createWorld } from '../../../support/scale/index.mts';
import { scanModuleLevelState } from '../../../support/assurance/moduleStateScan.mts';
import { findForeignMaterial } from '../../../support/assurance/tenantLeak.mts';
import { blankCommentsAndStrings } from '../../../support/assurance/resolverEnumeration.mts';
import { makeFixture, fakeResolver, licensedRequest, CLOUD_A, CLOUD_B } from '../../../support/enterprise/runtime.mts';
import { makeDemoModule, newEffects, DEMO_FREE_KEYS, DEMO_PAID_KEYS } from '../../../support/enterprise/demoModule.mts';
import { loadRuntimeModules } from '../../../support/enterprise/allModules.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { KEY_NAMESPACE } from '../../../../src/domain/enterprise/storageKeys';

const APP = join(__dirname, '..', '..', '..', '..');
const walk = (d: string): string[] => { try { return readdirSync(d).filter((n) => n !== 'node_modules' && n !== 'dist').flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(p) ? [p] : []; }); } catch (e) { return []; } };
const RUNTIME_FILES = [...walk(join(APP, 'src/infra/enterprise')), ...walk(join(APP, 'src/resolvers/enterprise')), ...['scheduled', 'consumer'].map((n) => join(APP, 'src/enterprise', `${n}.ts`)).filter((f) => { try { return statSync(f).isFile(); } catch (e) { return false; } })];

describe('module-level state in the runtime layers', () => {
  it('scans at least the F files and finds no module-level mutable state in infra/enterprise, resolvers/enterprise or the B handlers', () => {
    expect(RUNTIME_FILES.some((f) => f.endsWith('infra/enterprise/authContext.ts'))).toBe(true);
    expect(RUNTIME_FILES.some((f) => f.endsWith('resolvers/enterprise/registry.ts'))).toBe(true);
    const findings = RUNTIME_FILES.flatMap((f) => scanModuleLevelState(readFileSync(f, 'utf8'), f.slice(APP.length + 1)));
    expect(findings).toEqual([]);
  });
  it('no runtime file uses the legacy tenant-key helpers, child processes, eval or dynamic function construction', () => {
    for (const f of RUNTIME_FILES) {
      const code = blankCommentsAndStrings(readFileSync(f, 'utf8'));
      expect(code, f).not.toMatch(/resolveTenantKey|resolveTenantIdentity|\btenantKey\b/);
      expect(code, f).not.toMatch(/child_process|\beval\s*\(|new\s+Function\s*\(|\bexecSync\b|\bspawn\s*\(/);
    }
  });
  it('no source file of the whole app (outside tests and generated bundles) imports child_process or calls eval / new Function', () => {
    const src = walk(join(APP, 'src')).filter((f) => !/verifierSource\.generated|\/build\//.test(f));
    const offenders = src.filter((f) => /child_process|\beval\s*\(|new\s+Function\s*\(/.test(blankCommentsAndStrings(readFileSync(f, 'utf8')))).map((f) => f.slice(APP.length + 1));
    expect(offenders).toEqual([]);
  });
  it('the runtime layers import no network client and read no process environment except the Forge shell (forgeRuntime.ts)', () => {
    for (const f of RUNTIME_FILES.filter((x) => !x.endsWith('forgeRuntime.ts') && !x.endsWith('forgePumpEnv.ts'))   /* R76 PRIV4 candidate: the pump's own Forge shell for the privacy-reporting flag */) {
      const code = blankCommentsAndStrings(readFileSync(f, 'utf8'));
      expect(code, f).not.toMatch(/\bfetch\s*\(|process\s*\.\s*env\b|from\s+['"]node:https?['"]|from\s+['"]https?['"]/);
    }
  });
});

describe('two installations over the full registered surface', () => {
  const run = async (tenantCloud: string, seed: string) => {
    const world = createWorld({ tenant: 'small', seed, autoDrive: true });
    const { loaded } = await loadRuntimeModules();
    const fx = makeFixture({ world, env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret(`secret-${seed}`) });
    const r = fakeResolver(); registerEnterpriseModules(r, [makeDemoModule(newEffects()), ...loaded], fx.deps);
    for (const k of [...DEMO_FREE_KEYS, ...DEMO_PAID_KEYS]) await r.defs[k](licensedRequest('active', { cloudId: tenantCloud }));
    return { world, fx, r };
  };
  it('tenant B stores nothing of tenant A: no key or value carries a cloud id, installation context, account id or the other tenant\'s pseudonym; keys stay in the enterprise namespace', async () => {
    const a = await run(CLOUD_A, 'A'); const b = await run(CLOUD_B, 'B');
    const dump = (w: typeof a.world) => Object.fromEntries(w.kvs.rawKeys('').map((k) => [k, w.kvs.rawGet(k)]));
    const da = dump(a.world); const db = dump(b.world);
    expect(Object.keys(da).length).toBeGreaterThan(0);
    const refs = (d: Record<string, any>) => Object.values(d).map((v) => v?.by).filter(Boolean) as string[];
    expect(findForeignMaterial(db, [CLOUD_A, CLOUD_A.slice(0, 8), 'SYN_admin_0001', ...refs(da)])).toEqual([]);
    expect(findForeignMaterial(da, [CLOUD_B, ...refs(db)])).toEqual([]);
    for (const d of [da, db]) for (const k of Object.keys(d)) { expect(k.startsWith(KEY_NAMESPACE) || k.startsWith('ft:gov:v1:demo')).toBe(true); expect(k).not.toMatch(/ari:cloud|SYN_|[0-9a-f]{8}-[0-9a-f]{4}-/); }
  });
  it('a context built for tenant A never authorises a request of tenant B (the invocation verifier binds the tenant)', async () => {
    const { verifyAuthContext } = await import('../../../../src/domain/enterprise/decisions/authz');
    const seen: any[] = []; const { loaded } = await loadRuntimeModules(); expect(loaded).toBeDefined();
    const fxA = makeFixture(); const rA = fakeResolver(); const m = makeDemoModule(newEffects());
    registerEnterpriseModules(rA, [{ ...m, resolvers: { ...m.resolvers, ft_demoAudit_v1: async (_q, c) => { seen.push(c); return { ok: true }; } } }], fxA.deps);
    await rA.defs.ft_demoAudit_v1(licensedRequest('active', { cloudId: CLOUD_A }));
    expect(seen[0].auth.tenantId).toBe(CLOUD_A);
    expect(verifyAuthContext(seen[0].auth, { ...seen[0].verifier, tenantId: CLOUD_B }, fxA.clock.nowMs() + 1)).toMatchObject({ valid: false, reason: 'TENANT_MISMATCH' });
  });
  it('a cross-tenant request (context of B with installation of A) is refused on every demo key before any handler effect', async () => {
    const effects = newEffects(); const fx = makeFixture(); const r = fakeResolver(); registerEnterpriseModules(r, [makeDemoModule(effects)], fx.deps);
    for (const k of Object.keys(r.defs)) expect(await r.defs[k](licensedRequest('active', { cloudId: CLOUD_B, installContext: `ari:cloud:jira::site/${CLOUD_A}` })), k).toMatchObject({ ok: false, debugCode: 'TENANT_MISMATCH' });
    expect(effects.calls).toEqual([]);
  });
});
