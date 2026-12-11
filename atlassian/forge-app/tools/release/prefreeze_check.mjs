#!/usr/bin/env node
/**
 * prefreeze_check.mjs: ONE cheap, offline, fail-closed gate to run BEFORE any expensive acceptance/staging run (target < 2 min, no network).
 * Catches the failures that keep recurring: stale generated docs/trust inventories, stale traceability matrix, manifest/fingerprint/scope drift, licence build config vs manifest,
 * candidate-binding inconsistency, stale integrity baselines (lock, manifest) and the Pages source gates (c9), the cheap Marketplace Pack steps CI runs, and superseded candidate SHAs left in live surfaces.
 * Usage: node tools/release/prefreeze_check.mjs [--only c1,c2] [--superseded sha8,sha8] [--json]
 * Exit 0 only when every check PASSes; a check that cannot run (missing tool/module) is a FAIL, never a skip.
 * Side effects: regenerates docs/trust (as CI does) and gitignored build artifacts; it never commits and leaves regenerated files in place so a FAIL can be committed.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parse } from 'yaml';

export const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFESTS = ['manifest.yml', 'manifest.nonprod-licence.yml'];
const FORGE_MANIFEST_MODULES = [process.env.FT_FORGE_MANIFEST_MODULE, '/opt/node22/lib/node_modules/@forge/cli/node_modules/@forge/manifest', join(APP, 'node_modules/@forge/manifest')].filter(Boolean);
export const MAX_FUNCTION_KEY = 23;

/**
 * R77-L6: every temporary path this gate writes or reads lives under ONE per-run directory (mkdtemp, or FT_PREFREEZE_RUN_DIR when a caller wants to name it), never under a fixed /tmp name shared by concurrent
 * jobs or worktrees. The two "latest" symlinks the Marketplace Pack scripts maintain (trust facts and pack verdict) are redirected into it with the scripts' own env overrides, so a second session on the same machine
 * can no longer repoint what c5 reads. The checks themselves are unchanged: the same scripts run over the same inputs and the same verdict must be PASS.
 */
let RUN_DIR = null;
export const prefreezeRunDir = () => (RUN_DIR ??= process.env.FT_PREFREEZE_RUN_DIR ? (mkdirSync(process.env.FT_PREFREEZE_RUN_DIR, { recursive: true }), process.env.FT_PREFREEZE_RUN_DIR) : mkdtempSync(join(tmpdir(), 'ft-prefreeze-run-')));
export const prefreezeRunPaths = (dir = prefreezeRunDir()) => ({ trustFactsLatest: join(dir, 'trustfacts_latest'), packLatest: join(dir, 'pack_latest'), site: join(dir, 'site') });
const runEnv = () => { const p = prefreezeRunPaths(); return { ...process.env, FT_TRUSTFACTS_LATEST: p.trustFactsLatest, FT_PACK_LATEST: p.packLatest }; };
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20, env: runEnv(), ...opts });
const git = (...a) => sh('git', a);
const tail = (r, n = 6) => `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-n).join('\n');
const run = (label, cmd, args) => { const r = sh(cmd, args); if (r.error || r.status !== 0) throw new Error(`${label} failed (rc=${r.status ?? r.error?.code}):\n${tail(r)}`); return r; };

/** Pure: function keys longer than the Forge limit (R68 gate). */
export function longFunctionKeys(manifestObj, max = MAX_FUNCTION_KEY) {
  const fns = manifestObj?.modules?.function;
  return Array.isArray(fns) ? fns.map((f) => String(f?.key ?? '')).filter((k) => k.length > max) : [];
}

/** Stale-identifier scan: tracked, git-grep'd, fixed-string, case-insensitive. Returns "path:line" hits. The config file itself is excluded. */
export function scanSuperseded(shas, paths, cwd = APP) {
  const bad = shas.filter((s) => !/^[0-9a-f]{8,40}$/i.test(s));
  if (bad.length) throw new Error(`invalid superseded SHA entries: ${bad.join(',')}`);
  if (!shas.length) throw new Error('superseded SHA list is empty (fail-closed: nothing would be checked)');
  const args = ['grep', '-n', '-I', '-i', '-F', ...shas.flatMap((s) => ['-e', s]), '--', ...paths, ':!tools/release/prefreeze_superseded.json', ':!tools/release/prefreeze_check.mjs', ':!tools/release/branch_registry.json'];
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status === 1) return [];
  if (r.status !== 0) throw new Error(`git grep failed: ${r.stderr}`);
  return r.stdout.trim().split('\n').map((l) => l.split(':').slice(0, 2).join(':'));
}

/** Pure: customer-facing wording scan over tracked files. Returns "path:line: text" hits. */
export function scanWording(cfg, cwd = APP, root = join(cwd, '..', '..')) {
  const ex = new RegExp(cfg.excludePathRegex, 'i');
  const pats = cfg.patterns.map((p) => new RegExp(p));
  const r = spawnSync('git', ['ls-files', '-z', '--', ...cfg.scanRoots.map((s) => join(root, s))], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  const hits = [];
  for (const f of r.stdout.split('\0').filter(Boolean)) {
    if (ex.test(f) || !/\.(md|html|txt|json|css|js|xml)$/i.test(f)) continue;
    let t; try { t = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    const lines = t.split('\n');
    if (lines.slice(0, 40).some((l) => l.includes(cfg.headerMarker))) continue;
    lines.forEach((l, i) => { if (pats.some((p) => p.test(l))) hits.push(`${f}:${i + 1}: ${l.trim().slice(0, 80)}`); });
  }
  return hits;
}

/** Reuses the release consistency gate's own checks (same code CI-mirroring commands) instead of duplicating them. */
async function viaConsistency(ids) {
  const { CHECKS } = await import('./release_consistency_check.mjs');
  const root = join(APP, '..', '..');
  const out = [];
  for (const id of ids) { const c = CHECKS.find((x) => x.id === id); if (!c) throw new Error(`release consistency check ${id} missing`); out.push(await c.run(root)); }
  return out.join('; ');
}

const checks = {
  c1_generated_docs() {
    const WATCH = ['docs/trust'];
    run('regenerate_trust_facts.sh', 'bash', ['tools/marketplace/regenerate_trust_facts.sh']);
    const st = git('status', '--porcelain', '--', ...WATCH).stdout.trim();
    if (st) throw new Error(`generated trust facts are STALE (regenerated output differs from the tree; commit it):\n${st}\nfix: cd atlassian/forge-app && bash tools/marketplace/regenerate_trust_facts.sh && git add docs/trust`);
    const m = sh('node', ['tools/gen_traceability_matrix.mjs', '--check']);
    if (m.status !== 0) throw new Error(`traceability matrix/docs stale:\n${tail(m)}\nfix: node tools/gen_traceability_matrix.mjs --sha $(git rev-parse HEAD)`);
    return 'docs/trust regenerated and clean; traceability matrix up to date';
  },
  async c2_manifest() {
    const req = createRequire(import.meta.url);
    const modPath = FORGE_MANIFEST_MODULES.find((p) => existsSync(p));
    if (!modPath) throw new Error('@forge/manifest not found (set FT_FORGE_MANIFEST_MODULE); cannot validate offline');
    const M = req(modPath);
    const out = [];
    for (const f of MANIFESTS) {
      const prev = process.cwd(); process.chdir(APP);
      let r; try { r = await M.validate(false, f); } finally { process.chdir(prev); }
      const errs = r.errors ?? [];
      if (!r.success || errs.length) throw new Error(`${f}: offline manifest validation failed: ${errs.slice(0, 5).map((e) => e.message).join(' | ')}`);
      const long = longFunctionKeys(parse(readFileSync(join(APP, f), 'utf8')));
      if (long.length) throw new Error(`${f}: function keys > ${MAX_FUNCTION_KEY} chars: ${long.join(', ')}`);
      out.push(`${f} valid`);
    }
    const { deriveLicensingManifest } = await import('./candidate_binding.mjs');
    const [free, lic] = MANIFESTS.map((f) => readFileSync(join(APP, f), 'utf8'));
    if (deriveLicensingManifest(free) !== lic) throw new Error('manifest.nonprod-licence.yml is not exactly the licensing-enabled derivation of manifest.yml');
    const v = sh('npx', ['vitest', 'run', 'tests/ci/manifest_fingerprint.test.ts', 'tests/security/scopeAllowlist.spec.ts', 'tests/security/scopeRationale.spec.ts']);
    if (v.status !== 0) throw new Error(`manifest fingerprint / scope allowlist tests failed:\n${tail(v, 14)}`);
    return `${out.join(', ')}; free<->licence derivation identical; fingerprint+scope tests pass`;
  },
  async c3_build_artifacts() {
    run('gen_build_artifacts.mjs', 'node', ['tools/gen_build_artifacts.mjs']);
    run('gen_build_artifacts.mjs --check', 'node', ['tools/gen_build_artifacts.mjs', '--check']);
    const { licensingEnabledOf, render } = await import('../gen_licence_build_config.mjs');
    const want = render(licensingEnabledOf(readFileSync(join(APP, 'manifest.yml'), 'utf8')), 'manifest.yml');
    const have = readFileSync(join(APP, 'src/build/licenceBuild.gen.ts'), 'utf8');
    if (have !== want) throw new Error('src/build/licenceBuild.gen.ts disagrees with manifest.yml licensing state');
    const tracked = git('ls-files', '--', 'src/build/licenceBuild.gen.ts', 'src/build/backend_build.ts', 'src/build/buildIdentityBackend.gen.ts').stdout.trim();
    if (tracked) throw new Error(`generated build files must not be tracked:\n${tracked}`);
    return 'build artifacts regenerate; licenceBuild.gen.ts matches manifest.yml; none tracked';
  },
  async c4_candidate_binding() {
    const dir = mkdtempSync(join(tmpdir(), 'ft-prefreeze-'));
    const lic = join(dir, 'manifest.licensing.yml');
    run('gen-licensing', 'node', ['tools/release/candidate_binding.mjs', 'gen-licensing', '--out', lic]);
    const sha = git('rev-parse', 'HEAD').stdout.trim();
    const res = [];
    for (const [name, mf] of [['free', join(APP, 'manifest.yml')], ['licensing', lic]]) {
      const b = join(dir, `${name}.binding.json`);
      run(`bind ${name}`, 'node', ['tools/release/candidate_binding.mjs', 'bind', '--manifest', mf, '--environment', 'staging', '--app-sha', sha, '--out', b]);
      const ver = (manifest, env = 'staging', appSha = sha) => sh('node', ['tools/release/candidate_binding.mjs', 'verify', '--binding', b, '--manifest', manifest, '--environment', env, '--app-sha', appSha]);
      const ok = ver(mf);
      if (ok.status !== 0) throw new Error(`verify ${name} failed:\n${tail(ok)}`);
      const other = name === 'free' ? lic : join(APP, 'manifest.yml');
      if (ver(other).status === 0) throw new Error(`${name} binding verified against the OTHER candidate manifest (cross-binding must fail)`);
      if (ver(mf, 'production').status === 0) throw new Error(`${name} staging binding verified for environment production (environment must be enforced)`);
      if (ver(mf, 'staging', 'b'.repeat(40)).status === 0) throw new Error(`${name} binding verified for a different commit (app sha must be enforced)`);
      res.push(name);
    }
    return `bind+verify OK for ${res.join('+')}; cross-candidate, wrong-environment and wrong-commit verification rejected`;
  },
  c5_marketplace_pack() {
    const P = prefreezeRunPaths();
    // The facts directory is per run. When c5 runs without c1 (--only c5) nothing has produced it yet: generate it now with the same script c1 runs (same inputs, same verifiers; never a skip).
    if (!existsSync(join(P.trustFactsLatest, 'verifiers'))) run('regenerate_trust_facts.sh', 'bash', ['tools/marketplace/regenerate_trust_facts.sh']);
    const V = join(P.trustFactsLatest, 'verifiers');
    const steps = [
      ['extract_trust_doc_claims', 'bash', ['tools/marketplace/extract_trust_doc_claims.sh', V]],
      ['verify_claims_consistency', 'bash', ['tools/marketplace/verify_claims_consistency.sh', V]],
      ['verify_marketplace_docs_present', 'bash', ['tools/verify_marketplace_docs_present.sh']],
      ['verify_support_docs_have_contact', 'bash', ['tools/verify_support_docs_have_contact.sh']],
      ['verify_docs_no_unverified_claims', 'bash', ['tools/verify_docs_no_unverified_claims.sh']],
      ['verify_contacts_consistent', 'bash', ['tools/verify_contacts_consistent.sh']],
      ['verify_claims_denylist --sources', 'node', ['tools/verify_claims_denylist.mjs', '--sources']],
      ['offline linkability (build_docs_site_offline)', 'bash', ['tools/marketplace/build_docs_site_offline.sh', P.site]],
      ['verify_privacy_security_pack', 'bash', ['tools/marketplace/verify_privacy_security_pack.sh']],
    ];
    for (const [l, c, a] of steps) run(l, c, a);
    const verdict = readFileSync(join(P.packLatest, '05_verdict/VERDICT.txt'), 'utf8').split('\n')[0];
    if (verdict !== 'PASS') throw new Error(`marketplace pack verdict: ${verdict}`);
    return `${steps.length} Marketplace Pack steps pass (verdict PASS)`;
  },
  c6_stale_identifiers() {
    const cfg = JSON.parse(readFileSync(join(APP, 'tools/release/prefreeze_superseded.json'), 'utf8'));
    const extra = (process.argv.find((a, i) => process.argv[i - 1] === '--superseded') ?? '').split(',').filter(Boolean);
    const hits = scanSuperseded([...cfg.superseded, ...extra], cfg.scanPaths);
    if (hits.length) throw new Error(`superseded candidate SHA(s) present in live surfaces:\n${hits.slice(0, 15).join('\n')}`);
    return `no superseded SHAs (${cfg.superseded.length + extra.length}) in ${cfg.scanPaths.length} live paths`;
  },
  c7_pages_rebuild() {
    const root = join(APP, '..', '..');
    run('tools/build_pages.sh', 'bash', [join(root, 'tools/build_pages.sh')]);
    const st = spawnSync('git', ['status', '--porcelain', '--', 'site'], { cwd: root, encoding: 'utf8' }).stdout.trim();
    if (st) throw new Error(`committed site/ differs from a clean deterministic rebuild (rebuilt output left in tree; review and commit):\n${st.split('\n').slice(0, 30).join('\n')}`);
    return 'site/ identical to a clean rebuild (tools/build_pages.sh)';
  },
  c8_customer_wording() {
    const cfg = JSON.parse(readFileSync(join(APP, 'tools/release/prefreeze_superseded.json'), 'utf8')).wording;
    const hits = scanWording(cfg);
    if (hits.length) throw new Error(`internal candidate names in customer-facing content (${hits.length}); reword, or move the record under an excluded path / add a '${cfg.headerMarker}' header:\n${hits.slice(0, 15).join('\n')}`);
    return `no internal candidate names in ${cfg.scanRoots.join(', ')} (allowlist: ${cfg.excludePathRegex})`;
  },
  // c9: what the Validate Pages Publication workflow runs and prefreeze used to skip: enterprise_docs_gate step 10 baseline drift (lock + manifest) and tools/pages_source_gates.sh (incl. build_pages.sh --check).
  async c9_baselines_and_pages() { return viaConsistency(['lock_baseline', 'manifest_baseline', 'lock_sync', 'pages_source_gates']); },
};

async function main() {
  const only = (process.argv.find((a, i) => process.argv[i - 1] === '--only') ?? '').split(',').filter(Boolean);
  const json = process.argv.includes('--json');
  const t0 = Date.now(); const results = [];
  for (const [name, fn] of Object.entries(checks)) {
    if (only.length && !only.some((o) => name.startsWith(o))) continue;
    const s = Date.now();
    try { const detail = await fn(); results.push({ name, ok: true, detail, ms: Date.now() - s }); }
    catch (e) { results.push({ name, ok: false, detail: String(e.message ?? e), ms: Date.now() - s }); }
    const r = results[results.length - 1];
    if (!json) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name}  (${(r.ms / 1000).toFixed(1)}s)\n      ${r.detail.split('\n').join('\n      ')}`);
  }
  const ok = results.length > 0 && results.every((r) => r.ok);
  if (json) console.log(JSON.stringify({ ok, results }, null, 2));
  else console.log(`\nPREFREEZE ${ok ? 'PASS' : 'FAIL'}  ${results.filter((r) => r.ok).length}/${results.length} checks  ${((Date.now() - t0) / 1000).toFixed(0)}s  HEAD=${git('rev-parse', '--short=8', 'HEAD').stdout.trim()}`);
  process.exit(ok ? 0 : 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
