// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const APP = join(__dirname, '..', '..');
const T = await import(join(APP, 'tools/release/candidate_binding.mjs'));
const G = await import(join(APP, 'tools/gen_licence_build_config.mjs'));
const free = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const SHA = 'a'.repeat(40);
const scratch = mkdtempSync(join(tmpdir(), 'ft-cand-'));
const licText = T.deriveLicensingManifest(free);
const licPath = join(scratch, 'manifest.licensing.yml'); writeFileSync(licPath, licText);
const freePath = join(APP, 'manifest.yml');
const bf = () => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA });
const V = { expectEnvironment: 'staging', expectAppSha: SHA };
const bl = () => T.bind({ manifestPath: licPath, environment: 'staging', appSha: SHA });

const B13_FULL = 'b13b39af71c051d574c7af86b6f1cc4103062293';
describe('R76F licensing-enabled candidate is derived from the free manifest (not edited into it)', () => {
  it('differs from the free manifest by exactly the two licensing lines, and flips only the generated switch', () => {
    const a = free.split('\n'), b = licText.split('\n');
    expect(b.length - a.length).toBe(2);
    expect(b.filter((l) => !a.includes(l))).toEqual(['  licensing:', '    enabled: true']);
    expect(G.licensingEnabledOf(free)).toBe(false);
    expect(G.licensingEnabledOf(licText)).toBe(true);
  });
  it('matches the tracked non-production licence manifest byte for byte (single source of truth)', () => { expect(licText).toBe(readFileSync(join(APP, 'manifest.nonprod-licence.yml'), 'utf8')); });
  it('the production manifest.yml carries no licensing block and the tool refuses to overwrite it or a non-free source', () => {
    expect(/^\s{2}licensing:/m.test(free)).toBe(false);
    expect(() => T.deriveLicensingManifest(licText)).toThrow('SOURCE_MANIFEST_NOT_FREE');
    expect(() => T.deriveLicensingManifest(free.replace('  runtime:', '  rt:'))).toThrow('APP_RUNTIME_ANCHOR_NOT_FOUND');
    expect(() => execFileSync('node', [join(APP, 'tools/release/candidate_binding.mjs'), 'gen-licensing', '--out', freePath], { stdio: 'pipe' })).toThrow();
  });
  it('derivation is deterministic', () => { expect(T.deriveLicensingManifest(free)).toBe(licText); });
});

describe('R76F generator determinism and build inclusion', () => {
  it.each([['free', freePath, 'false'], ['licensing-enabled', licPath, 'true']])('gen_licence_build_config is byte-identical across two runs (%s) and renders the manifest value', (_n, p, v) => {
    const run = () => { execFileSync('node', [join(APP, 'tools/gen_licence_build_config.mjs'), '--manifest', p], { cwd: APP, stdio: 'pipe' }); return readFileSync(join(APP, 'src/build/licenceBuild.gen.ts'), 'utf8'); };
    const x = run(), y = run();
    expect(x).toBe(y); expect(x).toContain(`MANIFEST_LICENSING_ENABLED: boolean = ${v}`);
    execFileSync('node', [join(APP, 'tools/gen_licence_build_config.mjs')], { cwd: APP, stdio: 'pipe' });   // restore the production-manifest value
  });
  it('the generated file is reachable from the shipped scheduled handler import chain and is a required, untracked build artifact', () => {
    const chain = ['src/enterprise/scheduled.ts', 'src/infra/enterprise/licenceBuildConfig.ts'].map((f) => readFileSync(join(APP, f), 'utf8'));
    expect(chain[0]).toContain("from '../infra/enterprise/licenceBuildConfig'");
    expect(chain[1]).toContain("from '../../build/licenceBuild.gen'");
    expect(readFileSync(join(APP, 'tools/gen_build_artifacts.mjs'), 'utf8')).toContain(T.GEN_REL);
    expect(readFileSync(join(APP, 'package.json'), 'utf8')).toContain('node tools/gen_licence_build_config.mjs');
    expect(execFileSync('git', ['ls-files', T.GEN_REL], { cwd: APP, encoding: 'utf8' }).trim()).toBe('');
  });
});

describe('R76F no production entitlement override in shipped source', () => {
  const walk = (d, out = []) => { for (const n of readdirSync(d)) { const p = join(d, n); if (relative(APP, p).startsWith('src/gadget-ui')) continue; statSync(p).isDirectory() ? walk(p, out) : /\.(ts|tsx|js|mjs)$/.test(n) && out.push(p); } return out; };
  const files = walk(join(APP, 'src'));
  it('no LICENSE_OVERRIDE / forced-licence env name, and every process.env read in src is on the reviewed allowlist', () => {
    // Reviewed inventory of process.env reads in shipped src (R76F). None names a licence/entitlement input; a NEW name fails this test and needs review.
    const ALLOWED = new Set(['VITEST', 'ENTERPRISE_FIRST_SLICE', 'NODE_ENV', 'FT_ALLOW_TEST_PLAN_ASSIGNMENT', 'FORGE_ENVIRONMENT', 'FORGE_ENV', 'FIRSTRY_DEBUG_VIEW_TOKEN', 'FT_BUILD_SHA', 'FT_BUILD_TIME_UTC', 'FT_FIXED_UTC', 'FT_DIAG_TOKEN', 'FIRSTRY_INGEST_TOKEN', 'FT_DELETION_SETTLE_MS', 'FORGE_APP_VERSION', 'FORGE_APP_ID', 'FORGE_INSTALLATION_ID', 'FT_EXPORT_SCHEMA_PATH', 'FT_MANIFEST_PATH', 'FT_SRC_ROOT', 'FT_FORGE_RUNTIME', 'FT_APP_VERSION', 'ENV_VAR']);
    const bad = [], unknown = [];
    for (const f of files) {
      const t = readFileSync(f, 'utf8');
      if (/LICEN[CS]E[_A-Z]*OVERRIDE|FORCE_?(ALLOW|LICEN)|ENTITLEMENT_?(OVERRIDE|BYPASS)|LICEN[CS]E_?BYPASS/i.test(t.replace(/No override exists:[^\n]*/g, ''))) bad.push(relative(APP, f));
      for (const m of t.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)) if (!ALLOWED.has(m[1]) && !/\.generated\.ts$/.test(f)) unknown.push(`${relative(APP, f)}:${m[1]}`);
    }
    expect(bad).toEqual([]); expect(unknown).toEqual([]);
  });
  it('licence/entitlement modules read no environment and do not use the env-driven clock', () => {
    const lic = files.filter((f) => /(licen[cs]e|entitlement)/i.test(relative(APP, f)) && !/gadget-ui/.test(f));
    expect(lic.length).toBeGreaterThan(8);
    const bad = lic.filter((f) => { const t = readFileSync(f, 'utf8'); return /process\.env(?!\.(VITEST|NODE_ENV|FT_ALLOW_TEST_PLAN_ASSIGNMENT)\b)/.test(t) || /determinism\/clock/.test(t); });
    expect(bad.map((f) => relative(APP, f))).toEqual([]);
  });
  it('setPlan test hook is hard-gated and not called from shipped code; only the three reviewed licence-evidence entry points (scheduled, consumer, resolver deps) consume the build switch', () => {
    const callers = files.filter((f) => /\bsetTenantPlan\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('entitlement_engine.ts'));
    expect(callers.map((f) => relative(APP, f))).toEqual([]);
    expect(readFileSync(join(APP, 'src/entitlements/entitlement_engine.ts'), 'utf8')).toContain("throw new Error('ENTITLEMENT_SET_PLAN_TEST_ONLY");
    const users = files.filter((f) => /LICENCE_FALLBACK_BUILD|MANIFEST_LICENSING_ENABLED/.test(readFileSync(f, 'utf8'))).map((f) => relative(APP, f)).sort();
    // R76f: reviewed consumers of the manifest-generated switch = the three licence-evidence entry points (scheduled, consumer, resolver deps) via licenceBuildConfig; no other file may read it
    expect(users.every((u) => ['src/build/licenceBuild.gen.ts', 'src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts', 'src/infra/enterprise/deps.ts', 'src/infra/enterprise/licenceBuildConfig.ts', 'src/infra/enterprise/licenceForge.ts'].includes(u))).toBe(true);
  });
  it('negative control: the scanner would catch an injected override name', () => { expect(/LICEN[CS]E[_A-Z]*OVERRIDE/i.test('const x = process.env.LICENSE_OVERRIDE')).toBe(true); });
});

describe('R76F candidate binding', () => {
  it('binds every required field, deterministically', () => {
    const b = bf();
    expect(b).toMatchObject({ candidate: 'FREE', licensingEnabled: false, appSha: SHA, appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86', environment: 'staging', guardSha: 'a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd' });
    for (const k of ['manifestSha256', 'generatedLicenceConfigSha256', 'buildDigest', 'packageLockSha256', 'bindingDigest']) expect(b[k]).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(b.forgeSdk).length).toBeGreaterThan(3); expect(Object.keys(b.forgeSdk).every((k) => k.startsWith('@forge/'))).toBe(true);
    expect(bf()).toEqual(b);
    expect(b.guardSha).toBe(T.GUARD_SHA);
  });
  it('free and licensing-enabled candidates have different manifest, generated-config, build and binding digests', () => {
    const f = bf(), l = bl();
    expect(l).toMatchObject({ candidate: 'LICENSING_ENABLED', licensingEnabled: true });
    for (const k of ['manifestSha256', 'generatedLicenceConfigSha256', 'buildDigest', 'bindingDigest']) expect(l[k]).not.toBe(f[k]);
    expect(l.packageLockSha256).toBe(f.packageLockSha256);
  });
  it('not interchangeable: each binding verifies only against its own manifest; any tampered field fails', () => {
    expect(T.verifyBinding(bf(), { ...V, manifestPath: freePath })).toEqual([]);
    expect(T.verifyBinding(bl(), { ...V, manifestPath: licPath })).toEqual([]);
    expect(T.verifyBinding(bf(), { ...V, manifestPath: licPath }).length).toBeGreaterThan(0);
    expect(T.verifyBinding(bl(), { ...V, manifestPath: freePath }).length).toBeGreaterThan(0);
    expect(T.verifyBinding({ ...bf(), buildDigest: '0'.repeat(64) }, { ...V, manifestPath: freePath })).toContain('buildDigest');
    expect(T.verifyBinding({ ...bf(), appId: '00000000-0000-0000-0000-000000000000' }, { ...V, manifestPath: freePath })).toContain('appId');
  });
  it('rejects bad environment, guard sha and app id', () => {
    expect(() => T.bind({ manifestPath: freePath, environment: 'prod', appSha: SHA })).toThrow('ENVIRONMENT_INVALID');
    expect(() => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA, guardSha: 'deadbeef' })).toThrow('GUARD_SHA_MISMATCH');
    // a prefix of the real guard commit, and a 40-hex value that merely starts with the real prefix, are both refused: only the full commit binds
    expect(() => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA, guardSha: T.GUARD_SHA.slice(0, 8) })).toThrow('GUARD_SHA_MISMATCH');
    expect(() => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA, guardSha: T.GUARD_SHA.slice(0, 8) + '0'.repeat(32) })).toThrow('GUARD_SHA_MISMATCH');
    // the superseded guard commits in FULL (v5 and b13b39af…) are refused by the production bind()
    for (const old of ['7ad87b9df9118551a6bb75b093c9d5656487aaf8', B13_FULL]) expect(() => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA, guardSha: old })).toThrow('GUARD_SHA_MISMATCH');
    expect(() => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA, appId: 'x' })).toThrow('APP_ID_INVALID');
  });
});
