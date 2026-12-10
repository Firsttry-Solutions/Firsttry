/**
 * R77 CI runtime: the Layer-0 gate may skip its own `npm test` only when tools/ci/suite_reuse.mjs proves the strict CI suite pass in THIS job is for the identical source, lock/dependency,
 * generated-artifact and configuration state. Each dimension has a negative control: altering it must reject reuse (and the L0 gate then runs the suite).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync, rmSync, chmodSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import YAML from 'yaml';

const APP = join(__dirname, '../..');
const GEN = ['src/build/backend_build.ts', 'src/build/buildIdentityBackend.gen.ts', 'src/build/licenceBuild.gen.ts', 'src/gadget-ui/src/build/ui_build_meta.json', 'src/gadget-ui/src/build/buildIdentity.gen.ts', 'src/gadget-ui/src/ui_build_meta.ts', 'tools/.build_meta.json'];
const GE = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

describe('suite reuse identity (tools/ci/suite_reuse.mjs) and the L0 gate', () => {
  let d: string; let md: string; let marker: string; let report: string;
  const w = (rel: string, c: string) => { mkdirSync(dirname(join(d, rel)), { recursive: true }); writeFileSync(join(d, rel), c); };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: { ...process.env, ...GE } }).trim();
  const baseEnv = () => ({ ...process.env, GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'forge-app-tests', GITHUB_WORKSPACE: d, RUNNER_TEMP: md, FT_REQUIRE_DIST: '1' } as Record<string, string>);
  const cli = (cmd: string, env: Record<string, string | undefined> = {}, ...extra: string[]) => spawnSync('node', [join(d, 'tools/ci/suite_reuse.mjs'), cmd, marker, ...extra], { encoding: 'utf8', env: { ...baseEnv(), ...env } as any });
  const okReport = (o: object = {}) => writeFileSync(report, JSON.stringify({ success: true, numFailedTests: 0, numFailedTestSuites: 0, numTotalTests: 20, numPassedTests: 17, numPendingTests: 3, numTodoTests: 0, numTotalTestSuites: 4, ...o }));
  /** begin + record = a valid marker */
  const mark = () => { expect(cli('begin').status).toBe(0); okReport(); const r = cli('record', {}, report); expect(r.status, r.stderr).toBe(0); };
  const rejects = (env: Record<string, string | undefined>, why: RegExp) => { const r = cli('check', env); expect(r.status, r.stdout).toBe(1); expect(r.stderr).toMatch(why); };

  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'reuse-')); md = mkdtempSync(join(tmpdir(), 'reuse-tmp-')); marker = join(md, 'm.marker'); report = join(md, 'r.json');
    mkdirSync(join(d, 'tools/ci'), { recursive: true });
    copyFileSync(join(APP, 'tools/ci/suite_reuse.mjs'), join(d, 'tools/ci/suite_reuse.mjs')); copyFileSync(join(APP, 'tools/gen_build_artifacts.mjs'), join(d, 'tools/gen_build_artifacts.mjs'));
    copyFileSync(join(APP, 'tools/proof_backbone_l0.sh'), join(d, 'tools/proof_backbone_l0.sh'));
    w('package.json', JSON.stringify({ scripts: { test: 'vitest run', pretest: 'x', posttest: 'y' } })); w('package-lock.json', '{"a":1}'); w('src/gadget-ui/package-lock.json', '{"b":1}');
    w('vitest.config.ts', 'export default {}'); w('vitest.setup.ts', '//'); w('tools/proof_backbone_l0.mjs', ''); w('tools/verify_backbone_contract.mjs', ''); w('tools/backbone_forbidden_strings.sh', 'exit 0\n');
    w('.gitignore', 'node_modules/\nsrc/build/\nsrc/gadget-ui/src/build/\nsrc/gadget-ui/src/ui_build_meta.ts\ntools/.build_meta.json\nsrc/gadget-ui/dist/\n');
    w('node_modules/.package-lock.json', '{"inst":1}'); for (const g of GEN) w(g, `gen ${g}`); w('src/gadget-ui/dist/app.js', 'bundle');
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  });
  afterEach(() => { rmSync(d, { recursive: true, force: true }); rmSync(md, { recursive: true, force: true }); });

  it('POSITIVE: unchanged state, same run/attempt/job, strict env -> reuse accepted and the counts are reported', () => {
    mark(); const r = cli('check'); expect(r.status, r.stderr).toBe(0); expect(r.stdout).toMatch(/REUSE ACCEPTED.*suite\.total=20.*suite\.skipped=3/);
  });
  it('no marker -> rejected', () => rejects({}, /no marker/));
  it('stale marker (a new commit after the suite ran) -> rejected', () => { mark(); w('x.txt', 'new'); git('add', '-A'); git('commit', '-q', '-m', 'y'); rejects({}, /source\.head|source\.tree/); });
  it('dirty tree (untracked file) -> rejected, and begin refuses to record one', () => { mark(); w('stray.txt', 's'); rejects({}, /not clean/); rmSync(join(d, 'stray.txt')); w('stray.txt', ''); const b = cli('begin'); expect(b.status).toBe(1); });
  it('modified tracked file -> rejected', () => { mark(); appendFileSync(join(d, 'package.json'), ' '); rejects({}, /not clean/); });
  it('changed root package-lock.json (committed, so the tree is clean) -> rejected on the lock dimension', () => { mark(); w('package-lock.json', '{"a":2}'); git('add', '-A'); git('commit', '-q', '-m', 'lock'); rejects({}, /deps\.lock_root/); });
  it('changed gadget-ui package-lock.json -> rejected on the lock dimension', () => { mark(); w('src/gadget-ui/package-lock.json', '{"b":2}'); git('add', '-A'); git('commit', '-q', '-m', 'lock'); rejects({}, /deps\.lock_gadget_ui/); });
  it('installed tree changed (node_modules/.package-lock.json, ignored by git) -> rejected', () => { mark(); w('node_modules/.package-lock.json', '{"inst":2}'); rejects({}, /deps\.installed_tree/); });
  it('generated file changed (ignored by git, so the tree is clean) -> rejected', () => { mark(); w(GEN[0], 'tampered'); rejects({}, /generated\.files/); });
  it('dist (build:gadget output) file changed, added -> rejected', () => { mark(); w('src/gadget-ui/dist/app.js', 'other'); rejects({}, /generated\.dist/); w('src/gadget-ui/dist/app.js', 'bundle'); expect(cli('check').status).toBe(0); w('src/gadget-ui/dist/extra.js', 'x'); rejects({}, /generated\.dist/); });
  it('vitest config changed -> rejected on the config dimension', () => { mark(); w('vitest.config.ts', 'export default { test: { testTimeout: 1 } }'); git('add', '-A'); git('commit', '-q', '-m', 'cfg'); rejects({}, /config\.vitest_config/); });
  it('non-strict env at check time (FT_REQUIRE_DIST unset or 0) -> rejected; begin also refuses', () => {
    mark(); rejects({ FT_REQUIRE_DIST: '0' }, /strict mode required/); rejects({ FT_REQUIRE_DIST: undefined }, /strict mode required/);
    expect(cli('begin', { FT_REQUIRE_DIST: '0' }).status).toBe(1);
  });
  it('different run id / run attempt / job / workspace -> rejected', () => {
    mark(); rejects({ GITHUB_RUN_ID: '101' }, /job\.GITHUB_RUN_ID/); rejects({ GITHUB_RUN_ATTEMPT: '2' }, /job\.GITHUB_RUN_ATTEMPT/); rejects({ GITHUB_JOB: 'other' }, /job\.GITHUB_JOB/); rejects({ GITHUB_WORKSPACE: '/elsewhere' }, /job\.GITHUB_WORKSPACE/);
  });
  it('CI variables absent (a local run) -> rejected; marker outside RUNNER_TEMP -> rejected', () => {
    mark(); rejects({ GITHUB_RUN_ID: undefined }, /GITHUB_RUN_ID is not set/); rejects({ RUNNER_TEMP: join(md, 'sub') }, /not under RUNNER_TEMP/);
  });
  it('node version / config env change -> rejected (NODE_OPTIONS)', () => { mark(); rejects({ NODE_OPTIONS: '--max-old-space-size=64' }, /config\.NODE_OPTIONS/); });
  it('record refuses and writes NO marker when: the suite changed a generated file, the report is not a clean pass, or counts are inconsistent', () => {
    expect(cli('begin').status).toBe(0); w(GEN[1], 'mutated by a test'); okReport(); expect(cli('record', {}, report).status).toBe(1); expect(existsSync(marker)).toBe(false);
    w(GEN[1], `gen ${GEN[1]}`); expect(cli('begin').status).toBe(0);
    okReport({ success: false }); expect(cli('record', {}, report).status).toBe(1); okReport({ numFailedTests: 1 }); expect(cli('record', {}, report).status).toBe(1);
    okReport({ numPassedTests: 5 }); expect(cli('record', {}, report).status).toBe(1); expect(existsSync(marker)).toBe(false);
  });

  describe('L0 gate integration (proof_backbone_l0.sh Step 1, npm stubbed)', () => {
    let called: string;
    const l0 = (env: Record<string, string | undefined> = {}) => {
      // stub dir is OUTSIDE the repo (it must not dirty the tree); `npm -v` answers with the real version so the deps dimension is unchanged
      const realNpm = execFileSync('npm', ['-v'], { encoding: 'utf8' }).trim(); mkdirSync(join(md, 'bin'), { recursive: true }); called = join(md, 'npm_called');
      writeFileSync(join(md, 'bin/npm'), `#!/bin/bash\nif [ "$1" = "-v" ]; then echo ${realNpm}; exit 0; fi\necho "$@" >> "${called}"\n`); chmodSync(join(md, 'bin/npm'), 0o755);
      return spawnSync('bash', [join(d, 'tools/proof_backbone_l0.sh')], { encoding: 'utf8', env: { ...baseEnv(), PATH: `${join(md, 'bin')}:${process.env.PATH}`, FT_L0_SUITE_MARKER: marker, ...env } as any });
    };
    const suiteRan = () => existsSync(called) && readFileSync(called, 'utf8').includes('test');
    it('valid marker: the gate does NOT run npm test and says so; every later gate step still runs', () => { mark(); const r = l0(); expect(r.status, r.stderr).toBe(0); expect(suiteRan()).toBe(false); expect(r.stdout).toContain('REUSE ACCEPTED'); expect(r.stdout).toContain('BACKBONE LAYER-0 VERIFICATION PASSED'); });
    for (const [name, alter, env] of [
      ['no marker', () => {}, {}], ['changed generated file', () => w(GEN[2], 'x'), {}], ['changed dist', () => w('src/gadget-ui/dist/app.js', 'x'), {}], ['dirty tree', () => w('s.txt', 's'), {}],
      ['non-strict env', () => {}, { FT_REQUIRE_DIST: '0' }], ['different attempt', () => {}, { GITHUB_RUN_ATTEMPT: '2' }], ['different run', () => {}, { GITHUB_RUN_ID: '999' }],
    ] as Array<[string, () => void, Record<string, string>]>) it(`${name}: the gate falls back to running the full suite`, () => {
      if (name !== 'no marker') mark(); alter(); const r = l0(env); expect(r.status, r.stderr).toBe(0); expect(suiteRan()).toBe(true); expect(r.stdout).not.toContain('REUSE ACCEPTED');
    });
  });
});

describe('ci-core.yml wiring of the reuse', () => {
  const steps: any[] = YAML.parse(readFileSync(join(APP, '../../.github/workflows/ci-core.yml'), 'utf8')).jobs['forge-app-tests'].steps;
  const idx = (re: RegExp) => steps.findIndex((s) => re.test(s.name ?? ''));
  it('the strict test step precedes the Layer-0 gate, keeps FT_REQUIRE_DIST=1 and npm test, records via suite_reuse; the gate keeps verify:backbone:l0 in strict env', () => {
    const t = idx(/^Run tests \(forge-app\)/), l0 = idx(/Layer-0 Backbone/);
    expect(t).toBeGreaterThan(-1); expect(l0).toBeGreaterThan(t);
    expect(steps[t].env.FT_REQUIRE_DIST).toBe('1'); expect(steps[t].run).toMatch(/^\s*npm test\b/m); expect(steps[t].run).toContain('suite_reuse.mjs begin'); expect(steps[t].run).toContain('suite_reuse.mjs record');
    expect(steps[l0].run).toMatch(/npm run verify:backbone:l0/); expect(steps[l0].env.FT_REQUIRE_DIST).toBe('1'); expect(steps[l0].env.FT_L0_SUITE_MARKER).toContain('ft_suite_reuse.marker');
  });
  it('the cold-install proof (its own npm test, pre-build, no bundle) is untouched', () => { expect(readFileSync(join(APP, 'tools/prove_clean_install.sh'), 'utf8')).toMatch(/Running 'npm test' \(full test suite\)/); });
});
