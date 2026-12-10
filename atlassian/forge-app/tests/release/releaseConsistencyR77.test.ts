// @ts-nocheck
/**
 * R77 release consistency gate: negative and positive controls. Each control materialises a throw-away scratch copy of this repository (tools/release/release_consistency_check.mjs
 * materialize) and mutates ONLY the scratch copy; the real tree is never touched. A deliberately stale integrity artifact must be rejected by NAME with its regenerate command, and a
 * consistent tree must pass.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import YAML from 'yaml';

const APP = join(__dirname, '..', '..');
const R = await import(join(APP, 'tools/release/release_consistency_check.mjs'));
const A = 'atlassian/forge-app';
const dirs: string[] = [];
const git = (d, ...a) => execFileSync('git', a, { cwd: d, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const commit = (d, m) => { git(d, 'add', '-A'); git(d, 'commit', '-q', '--allow-empty', '-m', m); };
const hashLine = (d, f) => `${execFileSync('sha256sum', [f], { cwd: join(d, A), encoding: 'utf8' }).split(' ')[0]}  ${f}\n`;
/** A scratch copy whose integrity baselines are consistent with its lock and manifest (what a correctly prepared candidate looks like). */
function consistentFixture({ nodeModules = false } = {}) {
  const m = R.materialize({ repo: APP, nodeModules }); dirs.push(m.dir);
  for (const [f, b] of [['package-lock.json', 'package-lock.json'], ['manifest.yml', 'manifest.yml']]) writeFileSync(join(m.dir, A, `docs/evidence/baselines/${b}.sha256`), hashLine(m.dir, f));
  commit(m.dir, 'consistent fixture');
  return m.dir;
}
const check = (dir, only, extra = {}) => R.runChecks({ root: dir, only, ...extra });
const BASELINES = ['lock_baseline', 'manifest_baseline', 'lock_sync'];
// CI evidence (R77 CI runtime): this hook removes ~10 scratch repositories, three of them with a hard-linked copy of node_modules. Measured on an idle 4-core host it takes 7.3 s of the 10 s default
// hookTimeout; with CPU and disk contention it took 13.2 s (same host, same tree). Core run 48499030363 failed here with "Hook timed out in 10000ms" at this line. The cleanup is correct work
// that cannot be skipped, so this hook alone gets a bounded timeout; the global hookTimeout is unchanged.
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); }, 120000);

describe('impact map', () => {
  it('maps package-lock.json to its integrity baseline check and manifest.yml to baseline, fingerprint and binding checks', () => {
    const i = R.changedFilesImpact([`${A}/package-lock.json`, `${A}/manifest.yml`, 'README.md']);
    const checks = i.flatMap((x) => x.checks);
    expect(checks).toEqual(expect.arrayContaining(['lock_baseline', 'manifest_baseline', 'manifest_fingerprint', 'prefreeze_c4']));
    expect(i.some((x) => x.files.includes('README.md'))).toBe(false);
  });
  it('every mapped check id exists; every check id is unique', () => {
    const ids = R.CHECKS.map((c) => c.id); expect(new Set(ids).size).toBe(ids.length);
    for (const m of R.IMPACT_MAP) for (const c of m.checks) expect(ids, `${m.name} -> ${c}`).toContain(c);
  });
  it('mirrors the commands the CI workflows run (a workflow that drops or renames them breaks this test)', () => {
    const wf = (n) => readFileSync(join(APP, '../../.github/workflows', n), 'utf8');
    expect(wf('pages-validate.yml')).toMatch(/bash tools\/pages_source_gates\.sh/); expect(wf('pages-validate.yml')).toMatch(/bash tests\/pages_publication\/run\.sh/);
    expect(wf('ci-marketplace-pack.yml')).toMatch(/regenerate_trust_facts\.sh/); expect(wf('docs-gate.yml')).toMatch(/bash tools\/validate_docs\.sh/);
    expect(wf('ci-core.yml')).toMatch(/verify_ui_naming_contract\.sh/); expect(wf('reviewer_demo_guard.yml')).toMatch(/shellcheck/);
    const gate = readFileSync(join(APP, 'tools/enterprise_docs_gate.sh'), 'utf8');
    expect(gate).toMatch(/sha256sum -c docs\/evidence\/baselines\/package-lock\.json\.sha256/); expect(gate).toMatch(/sha256sum -c docs\/evidence\/baselines\/manifest\.yml\.sha256/);
    expect(readFileSync(join(APP, '../../tools/pages_source_gates.sh'), 'utf8')).toMatch(/enterprise_docs_gate\.sh/);
  });
});

describe('negative controls: stale integrity artifacts are rejected by name', () => {
  it('POSITIVE: a tree whose baselines match its lock and manifest passes the integrity checks', async () => {
    const d = consistentFixture();
    const r = await check(d, BASELINES);
    expect(r.ok).toBe(true); expect(r.results.map((x) => x.status)).toEqual(['PASS', 'PASS', 'PASS']);
  }, 60000);

  it('package-lock.json changed, baseline not refreshed (the Candidate 8e / hotfix3 failure) -> lock_baseline FAILS naming the baseline and the regenerate command', async () => {
    const d = consistentFixture();
    const lock = join(d, A, 'package-lock.json'); const j = JSON.parse(readFileSync(lock, 'utf8')); j.overrides = { ...(j.overrides ?? {}), 'css-what': '8.1.0' }; writeFileSync(lock, JSON.stringify(j, null, 2) + '\n');
    commit(d, 'lock changed, baseline stale');
    const r = await check(d, BASELINES);
    expect(r.ok).toBe(false);
    const f = r.results.find((x) => x.status === 'FAIL');
    expect(f.id).toBe('lock_baseline');
    expect(f.detail).toContain('docs/evidence/baselines/package-lock.json.sha256'); expect(f.detail).toContain('sha256sum package-lock.json >'); expect(f.detail).toMatch(/recorded : [0-9a-f]{64}/);
    // fail closed on the FIRST stale artifact: later checks were not run
    expect(r.results.map((x) => x.id)).toEqual(['lock_baseline']);
    // regenerating exactly as the message says makes it pass again (same command CI's gate evaluates)
    writeFileSync(join(d, A, 'docs/evidence/baselines/package-lock.json.sha256'), hashLine(d, 'package-lock.json'));
    expect((await check(d, BASELINES)).ok).toBe(true);
  }, 60000);

  it('impacted checks run first: with lock_baseline mapped as impacted it is reported before others', async () => {
    const d = consistentFixture();
    appendFileSync(join(d, A, 'manifest.yml'), '# drift\n'); appendFileSync(join(d, A, 'package-lock.json'), '\n'); commit(d, 'both drift');
    const r = await check(d, BASELINES, { impacted: ['manifest_baseline'], keepGoing: true });
    expect(r.results.map((x) => x.id)).toEqual(['manifest_baseline', 'lock_baseline', 'lock_sync']);
    expect(r.results.filter((x) => x.status === 'FAIL').map((x) => x.id)).toEqual(['manifest_baseline', 'lock_baseline']);
  }, 60000);

  it('manifest.yml altered without its baseline -> manifest_baseline FAILS naming the manifest baseline', async () => {
    const d = consistentFixture();
    appendFileSync(join(d, A, 'manifest.yml'), '# altered without refreshing the baseline\n'); commit(d, 'manifest drift');
    const r = await check(d, ['manifest_baseline']);
    expect(r.ok).toBe(false); expect(r.results[0].detail).toContain('docs/evidence/baselines/manifest.yml.sha256'); expect(r.results[0].detail).toContain('sha256sum manifest.yml >');
  }, 60000);

  it('missing baseline file is a FAIL, never a skip', async () => {
    const d = consistentFixture(); rmSync(join(d, A, 'docs/evidence/baselines/package-lock.json.sha256')); commit(d, 'baseline deleted');
    const r = await check(d, ['lock_baseline']); expect(r.ok).toBe(false); expect(r.results[0].detail).toMatch(/required input missing: .*package-lock\.json\.sha256/);
  }, 60000);

  it('package.json dependency added without regenerating package-lock.json -> lock_sync FAILS', async () => {
    const d = consistentFixture(); const p = join(d, A, 'package.json'); const j = JSON.parse(readFileSync(p, 'utf8')); j.dependencies = { ...j.dependencies, 'left-pad': '1.3.0' }; writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); commit(d, 'dep added');
    const r = await check(d, ['lock_sync']); expect(r.ok).toBe(false); expect(r.results[0].detail).toMatch(/disagrees with package\.json \(dependencies\)/);
  }, 60000);

  it('a tool that is not installed is a FAIL by default and NOT_RUN only with the explicit flag', async () => {
    const d = consistentFixture(); const saved = process.env.PATH; process.env.PATH = '/nonexistent';
    try {
      const strict = await check(d, ['reviewer_demo_guard']); const lax = await check(d, ['reviewer_demo_guard'], { allowMissingTools: true });
      expect(strict.ok).toBe(false); expect(strict.results[0].detail).toMatch(/tool not installed/); expect(lax.results[0].status).toBe('NOT_RUN'); expect(lax.ok).toBe(true);
    } finally { process.env.PATH = saved; }
  }, 60000);

  it('stale generated Pages output (site/ edited by hand) with consistent baselines -> pages_source_gates FAILS naming site/; the consistent tree PASSES', async () => {
    const d = consistentFixture({ nodeModules: true });
    const ok = await check(d, ['pages_source_gates']);
    expect(ok.results[0].detail, 'consistent tree must pass the full Pages source gates').toMatch(/pass/); expect(ok.ok).toBe(true);
    const f = join(d, 'site/index.html'); appendFileSync(f, '<!-- hand edit -->\n'); commit(d, 'site hand edit');
    const bad = await check(d, ['pages_source_gates']);
    expect(bad.ok).toBe(false); expect(bad.results[0].detail).toMatch(/site\/ is not byte-identical|generated drift/);
    expect(bad.results[0].hint).toContain('tools/build_pages.sh');
  }, 180000);

  it('stale generated trust facts (docs/trust edited so it differs from regeneration) -> prefreeze_c1 FAILS naming docs/trust', async () => {
    const d = consistentFixture({ nodeModules: true });
    const ok = await check(d, ['prefreeze_c1']); expect(ok.ok, ok.results[0].detail).toBe(true);
    commit(d, 'clean after regeneration');
    appendFileSync(join(d, A, 'docs/trust/generated/manifest_scopes.md'), '\nSTALE LINE\n'); commit(d, 'stale generated doc');
    const bad = await check(d, ['prefreeze_c1']);
    expect(bad.ok).toBe(false); expect(bad.results[0].detail).toMatch(/docs\/trust/); expect(bad.results[0].detail).toMatch(/regenerate_trust_facts\.sh/);
  }, 240000);
});

describe('exact-SHA CI for release candidates', () => {

  const wf = (n) => YAML.parse(readFileSync(join(APP, '../../.github/workflows', n), 'utf8'));
  it('ci-core-candidate.yml runs on push to release/candidate-* and prep/candidate* with NO path filter and calls the unchanged ci-core.yml', () => {
    const w = wf('ci-core-candidate.yml');
    expect(w.on.push.branches).toEqual(expect.arrayContaining(['release/candidate-*', 'prep/candidate*']));
    expect(w.on.push.paths).toBeUndefined(); expect(w.on.push['paths-ignore']).toBeUndefined();
    expect(w.jobs.core.uses).toBe('./.github/workflows/ci-core.yml');
    expect(JSON.stringify(w)).not.toMatch(/continue-on-error|if:/); // nothing skippable or soft-failing in the wrapper
  });
  it('ci-core.yml stays reusable (workflow_call) and keeps its own filters and every gate (no bypass)', () => {
    const w = wf('ci-core.yml');
    expect('workflow_call' in w.on).toBe(true); expect(w.on.push.paths).toContain('atlassian/forge-app/**');
    const steps = JSON.stringify(w.jobs['forge-app-tests'].steps); for (const g of ['prove_clean_install.sh', 'npm test', 'type-check', 'verify_ui_naming_contract', 'run_stability_5x']) expect(steps).toContain(g);
  });
  it('marketplace-readiness.yml push has no path filter and covers prep/candidate* and release/*', () => {
    const w = wf('marketplace-readiness.yml'); expect(w.on.push.paths).toBeUndefined(); expect(w.on.push.branches).toEqual(expect.arrayContaining(['release/*', 'prep/candidate*']));
  });
  it('prefreeze c9 executes the baseline-drift and Pages source gates: stale lock baseline FAILS prefreeze', () => {
    const m = R.materialize({ repo: APP, nodeModules: true }); dirs.push(m.dir);
    writeFileSync(join(m.dir, A, 'docs/evidence/baselines/package-lock.json.sha256'), '0'.repeat(64) + '  package-lock.json\n');
    let out = ''; try { execFileSync('node', ['tools/release/prefreeze_check.mjs', '--only', 'c9'], { cwd: join(m.dir, A), encoding: 'utf8', stdio: 'pipe' }); } catch (e) { out = String(e.stdout); }
    expect(out).toMatch(/FAIL\s+c9_baselines_and_pages/); expect(out).toContain('package-lock.json.sha256');
  }, 60000);
});
