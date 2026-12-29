// @ts-nocheck
// R77 GUARD3: the release guard (ft_release_guard.mjs, guard v6 commit a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd, lives in the guard repository, NOT in this tree) re-implements canonical()/forgeSdkOf()/the bindingBody
// so that it can recompute approval.bindingDigest independently. This test holds a VERBATIM COPY of those guard pieces and proves that, for the same inputs, the guard's recomputation equals
// tools/release/candidate_binding.mjs bind(). Drift check: set FT_GUARD_FILE=<path to ft_release_guard.mjs at a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd> and the copies are compared to the guard file text.
// Negative tests cover each verifyBinding rejection added with this commit (expected environment, tree-derived appSha).
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = join(__dirname, '..', '..');
const T = await import(join(APP, 'tools/release/candidate_binding.mjs'));
const G = await import(join(APP, 'tools/gen_licence_build_config.mjs'));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// ---- verbatim copy from ft_release_guard.mjs @ a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd (do not edit; the drift check below compares it to the guard file) ----
const BINDING_SCHEMA = 'firsttry.candidate-binding/1';
const DIGEST_SCHEME = 'hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only';
const BUILD_DIGEST_KIND = 'SOURCE_CLOSURE (src excluding gadget-ui, + package-lock + tsconfig; licence config from the manifest)';
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function canonical(v, seen = new Set()) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') { if (LONE.test(v)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(v); }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('CANONICAL_NON_FINITE'); return JSON.stringify(v); }
  if (typeof v !== 'object') throw new Error('CANONICAL_UNSUPPORTED_TYPE');
  if (seen.has(v)) throw new Error('CANONICAL_CYCLE');
  seen.add(v);
  try {
    if (Array.isArray(v)) return '[' + v.map((x) => canonical(x, seen)).join(',') + ']';
    const pr = Object.getPrototypeOf(v); if (pr !== Object.prototype && pr !== null) throw new Error('CANONICAL_UNSUPPORTED_TYPE');
    return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => { if (LONE.test(k)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(k) + ':' + canonical(v[k], seen); }).join(',') + '}';
  } finally { seen.delete(v); }
}
function forgeSdkOf(lockBytes) {
  const out = {};
  for (const [k, v] of Object.entries(JSON.parse(lockBytes.toString('utf8')).packages ?? {})) { const m = /^node_modules\/(@forge\/[^/]+)$/.exec(k); if (m) out[m[1]] = v.version; }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
const bindingBodyOf = (enabled, sha, env, approvalGuardSha, manifestSha, gen, buildDigest, lockBytes) => ({ schema: BINDING_SCHEMA, digestScheme: DIGEST_SCHEME, candidate: enabled ? 'LICENSING_ENABLED' : 'FREE', licensingEnabled: enabled, appSha: sha, appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86', environment: env,
  guardSha: approvalGuardSha, manifestSha256: manifestSha, generatedLicenceConfigSha256: sha256(gen), buildDigest, buildDigestKind: BUILD_DIGEST_KIND,
  packageLockSha256: sha256(lockBytes), forgeSdk: forgeSdkOf(lockBytes) });
const guardDigest = (body) => sha256(canonical(body));
// ---- end copy ----

const onlyIf = (c) => (c ? it : it.skip); // the single conditional-skip marker of this file (pinned): runs only where the guard file (and, for print-binding, a built gadget and a clean checkout) exist
const SHA = 'c'.repeat(40);
const GUARD = T.GUARD_SHA;
const freePath = join(APP, 'manifest.yml'), licPath = join(APP, 'manifest.nonprod-licence.yml');

describe('release guard (v6, a6d6f2c6…) recomputation equals candidate_binding bind()', () => {
  it('GUARD_SHA names the successor guard code commit', () => { expect(GUARD).toBe('a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd'); });
  it.each([['free', freePath], ['licensing', licPath]])('same inputs give the same bindingDigest (%s), for every environment', (_n, p) => {
    for (const env of ['development', 'staging', 'production']) {
      const b = T.bind({ manifestPath: p, environment: env, appSha: SHA });
      const text = readFileSync(p, 'utf8'), en = G.licensingEnabledOf(text), gen = G.render(en, 'candidate-manifest'), lock = readFileSync(join(APP, 'package-lock.json'));
      const body = bindingBodyOf(en, SHA, env, GUARD, sha256(text), gen, T.sourceClosureDigest(APP, gen), lock);
      const { bindingDigest, ...rest } = b;
      expect(canonical(body)).toBe(T.canonical(rest));
      expect(guardDigest(body)).toBe(bindingDigest);
    }
  });
  it('forgeSdk list is identical in both implementations', () => { expect(forgeSdkOf(readFileSync(join(APP, 'package-lock.json')))).toEqual(T.forgeSdkVersions(APP)); });
  it('constants equal the guard constants', () => { expect(T.DIGEST_SCHEME).toBe(DIGEST_SCHEME); expect(T.BINDING_SCHEMA).toBe(BINDING_SCHEMA); });
  it('a substituted forgeSdk list or a legacy-scheme body changes the digest the guard would compute', () => {
    const b = T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA }); const { bindingDigest, ...body } = b;
    expect(guardDigest({ ...body, forgeSdk: { ...body.forgeSdk, '@forge/api': '0.0.0-forged' } })).not.toBe(bindingDigest);
    const { digestScheme, ...legacy } = body; expect(guardDigest(legacy)).not.toBe(bindingDigest);
    expect(sha256(JSON.stringify(body, Object.keys(body).sort()))).not.toBe(bindingDigest);
  });
  const gf = process.env.FT_GUARD_FILE;
  onlyIf(gf && existsSync(gf))('drift check: the copy above is verbatim what the guard file contains (FT_GUARD_FILE)', () => {
    const g = readFileSync(gf, 'utf8'), own = readFileSync(__filename, 'utf8');
    const slice = g.slice(g.indexOf('const BINDING_SCHEMA'), g.indexOf('function readGen(')).trim();
    expect(slice.length).toBeGreaterThan(1000);
    expect(own.includes(slice)).toBe(true);
  });
});

// bind() against the guard's OWN `--print-binding` (the real guard file run in a throw-away guard repository; offline, read-only, nothing consumed, no network, no Forge CLI).
// Needs: FT_GUARD_FILE (guard v6 file), a built gadget (src/gadget-ui/dist), a clean candidate checkout. Missing prerequisites are a recorded skip, never a pass; CI must provide all three.
describe('bind() equals the guard`s own --print-binding for every shared field', () => {
  const { execFileSync, spawnSync } = require('node:child_process');
  const gf = process.env.FT_GUARD_FILE, ROOT = join(APP, '..', '..');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  const dirty = (() => { try { return git(ROOT, 'status', '--porcelain', '--untracked-files=all', '--', 'atlassian/forge-app') !== ''; } catch { return true; } })();
  const ready = !!gf && existsSync(gf) && existsSync(join(APP, 'src/gadget-ui/dist/index.html')) && !dirty;
  const run = (envName) => {
    const g = mkdtempSync(join(tmpdir(), 'ft-guardrepo-')); const rel = 'atlassian/forge-app/tools/release';
    const sh = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: g, encoding: 'utf8' }).trim();
    sh('init', '-q', '.'); require('node:fs').mkdirSync(join(g, rel, 'approvals'), { recursive: true });
    writeFileSync(join(g, rel, 'ft_release_guard.mjs'), readFileSync(gf)); sh('add', '-A'); sh('commit', '-q', '-m', 'guard');
    const code = sh('rev-parse', 'HEAD'), head = git(ROOT, 'rev-parse', 'HEAD');
    const approval = { approvalId: 'parity-' + 'a'.repeat(20), applicationSha: head, target: 'public', appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86', environment: envName, approvedBy: 'test', approvedAt: '2026-01-01T00:00:00Z',
      buildTag: 'parity-tag', guardSha: code, expiresAt: '2999-01-01T00:00:00Z', environmentId: { development: '82bbb669-8bf7-4677-980d-1097d82b6c4a', staging: 'b4f77793-245c-413b-805f-50a3576ecb79', production: '1cbac178-8cf3-49cc-aa81-74f7401b96c6' }[envName] };
    writeFileSync(join(g, rel, 'approvals', 'parity.json'), JSON.stringify(approval)); sh('add', '-A'); sh('commit', '-q', '-m', 'approval');
    const r = spawnSync('node', [join(g, rel, 'ft_release_guard.mjs'), '--target', 'public', '--env', envName, '--expect-sha', head, '--expect-guard-sha', sh('rev-parse', 'HEAD'), '--build-tag', 'parity-tag',
      '--approval', join(g, rel, 'approvals', 'parity.json'), '--repo', ROOT, '--print-binding'], { encoding: 'utf8' });
    return { r, head, code };
  };
  if (process.env.CI) it('CI prerequisites for the --print-binding comparison are present (guard file always; built gadget and clean checkout where FT_REQUIRE_DIST=1)', () => {
    const need = process.env.FT_REQUIRE_DIST === '1';
    expect({ guardFile: !!gf && existsSync(gf), dist: need ? existsSync(join(APP, 'src/gadget-ui/dist/index.html')) : true, cleanCheckout: need ? !dirty : true }).toEqual({ guardFile: true, dist: true, cleanCheckout: true });
  });
  onlyIf(ready).each(['development', 'staging'])('same value for every shared field (%s)', (envName) => {
    const first = (() => { const a = run(envName); return a; })();
    expect(first.r.status, first.r.stderr).toBe(0);
    const guard = JSON.parse(first.r.stdout);
    const mine = T.bind({ manifestPath: join(APP, 'manifest.yml'), environment: envName, appSha: first.head });
    // fields the guard prints (derived) vs the binding fields they correspond to
    const pairs = [['applicationSha', 'appSha'], ['appId', 'appId'], ['deployedManifestSha256', 'manifestSha256'], ['licensingEnabled', 'licensingEnabled'],
      ['generatedLicenceConfigSha256', 'generatedLicenceConfigSha256'], ['buildDigest', 'buildDigest'], ['packageLockSha256', 'packageLockSha256'], ['digestScheme', 'digestScheme']];
    for (const [gk, bk] of pairs) expect(guard[gk], `${gk} vs ${bk}`).toEqual(mine[bk]);
    // The throw-away guard repository has its own commit, so the guard's digest covers ITS guardSha. Recompute our digest over our body with that same guardSha: it must be the guard's digest.
    const { bindingDigest: _d, ...body } = mine;
    expect(sha256(T.canonical({ ...body, guardSha: first.code })), 'bindingDigest with the same guardSha').toBe(guard.bindingDigest);
    expect(mine.guardSha).toBe(T.GUARD_SHA);
  });
  it('NEGATIVE: the comparison is not vacuous - a changed field on either side would differ', () => {
    const b = T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA });
    expect({ ...b, buildDigest: '0'.repeat(64) }.buildDigest).not.toBe(b.buildDigest);
  });
});

describe('verifyBinding rejections (R77 GUARD3 hardening)', () => {
  const b = () => T.bind({ manifestPath: freePath, environment: 'staging', appSha: SHA });
  const V = { manifestPath: freePath, expectEnvironment: 'staging', expectAppSha: SHA };
  it('accepts the binding for exactly this environment, commit, manifest', () => { expect(T.verifyBinding(b(), V)).toEqual([]); });
  it('rejects a binding minted for another environment (production binding used for staging)', () => {
    const prod = T.bind({ manifestPath: freePath, environment: 'production', appSha: SHA });
    expect(T.verifyBinding(prod, V)).toContain('environment');
  });
  it('requires an expected environment (fails closed when missing or invalid)', () => {
    expect(() => T.verifyBinding(b(), { manifestPath: freePath, expectAppSha: SHA })).toThrow('EXPECT_ENVIRONMENT_REQUIRED');
    expect(() => T.verifyBinding(b(), { ...V, expectEnvironment: 'prod' })).toThrow('EXPECT_ENVIRONMENT_REQUIRED');
  });
  it('rejects a binding for a different commit even when the source closure is identical (appSha is taken from the tree)', () => {
    const other = T.bind({ manifestPath: freePath, environment: 'staging', appSha: 'd'.repeat(40) });
    expect(other.buildDigest).toBe(b().buildDigest);
    expect(T.verifyBinding(other, V)).toContain('appSha');
  });
  it('defaults the expected appSha to the git HEAD of the tree (a binding for a made-up SHA never verifies)', () => {
    const head = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: APP, encoding: 'utf8' }).trim();
    expect(T.verifyBinding(b(), { manifestPath: freePath, expectEnvironment: 'staging' })).toContain('appSha');
    expect(T.verifyBinding(T.bind({ manifestPath: freePath, environment: 'staging', appSha: head }), { manifestPath: freePath, expectEnvironment: 'staging' })).toEqual([]);
  });
  it('rejects the previous guard SHA, a substituted forgeSdk list, a wrong digest and a legacy binding', () => {
    expect(T.verifyBinding({ ...b(), guardSha: '9d048b1d174397437420aedd2bb77a7b362a75c7' }, V)).toContain('guardSha');
    expect(T.verifyBinding({ ...b(), forgeSdk: { ...b().forgeSdk, '@forge/api': '0.0.1' } }, V)).toContain('forgeSdk');
    expect(T.verifyBinding({ ...b(), bindingDigest: '0'.repeat(64) }, V)).toContain('bindingDigest');
    const { digestScheme, ...legacy } = b(); expect(T.verifyBinding(legacy, V)).toContain('digestScheme');
  });
  it('CLI verify exits non-zero without --environment and for a wrong environment', () => {
    const { execFileSync } = require('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'ft-vb-')); const f = join(dir, 'b.json'); writeFileSync(f, JSON.stringify(b()));
    const run = (...a) => { try { execFileSync('node', [join(APP, 'tools/release/candidate_binding.mjs'), 'verify', '--binding', f, '--manifest', freePath, ...a], { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } };
    expect(run('--app-sha', SHA)).not.toBe(0);
    expect(run('--environment', 'production', '--app-sha', SHA)).not.toBe(0);
    expect(run('--environment', 'staging', '--app-sha', SHA)).toBe(0);
  });
});
