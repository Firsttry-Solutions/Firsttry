/**
 * R77 CI runtime: the Layer-0 gate (tools/proof_backbone_l0.sh) may skip ITS OWN `npm test` only when the strict CI test step recorded a pass for the exact current commit on a clean tree.
 * Behavioural proof with stub `npm`/`node` on PATH (the script's other steps are stubbed to succeed; only whether `npm test` is invoked is observed), plus the workflow wiring.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';

const APP = join(__dirname, '../..');
const git = (d: string, ...a: string[]) => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

describe('proof_backbone_l0.sh Step 1 reuse of the strict CI suite pass', () => {
  let d: string; let md: string; let marker: string; let called: string;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'l0reuse-')); mkdirSync(join(d, 'tools')); mkdirSync(join(d, 'bin'));
    copyFileSync(join(APP, 'tools/proof_backbone_l0.sh'), join(d, 'tools/proof_backbone_l0.sh'));
    writeFileSync(join(d, 'tools/proof_backbone_l0.mjs'), ''); writeFileSync(join(d, 'tools/verify_backbone_contract.mjs'), ''); writeFileSync(join(d, 'tools/backbone_forbidden_strings.sh'), 'exit 0\n');
    md = mkdtempSync(join(tmpdir(), 'l0marker-')); called = join(md, 'npm_called'); marker = join(md, 'marker.sha'); // outside the repo: the marker must not dirty the tree under test
    writeFileSync(join(d, 'bin/npm'), `#!/bin/bash\necho "$@" >> "${called}"\n`); writeFileSync(join(d, 'bin/node'), '#!/bin/bash\nexit 0\n');
    chmodSync(join(d, 'bin/npm'), 0o755); chmodSync(join(d, 'bin/node'), 0o755);
    git(d, 'init', '-q'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'x');
  });
  afterEach(() => { rmSync(d, { recursive: true, force: true }); rmSync(md, { recursive: true, force: true }); });
  const run = (env: Record<string, string> = {}) => spawnSync('bash', [join(d, 'tools/proof_backbone_l0.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}`, ...env } });
  const ran = () => existsSync(called) && readFileSync(called, 'utf8').includes('test');

  it('no marker configured (local run): the suite runs', () => { const r = run(); expect(r.status, r.stderr).toBe(0); expect(ran()).toBe(true); });
  it('marker names the current HEAD and the tree is clean: the suite is NOT re-run, and says so', () => {
    writeFileSync(marker, git(d, 'rev-parse', 'HEAD') + '\n'); const r = run({ FT_L0_SUITE_MARKER: marker });
    expect(r.status, r.stderr).toBe(0); expect(ran()).toBe(false); expect(r.stdout).toContain('L0_SUITE_REUSE');
  });
  it('marker names a different commit: the suite runs', () => { writeFileSync(marker, '0'.repeat(40) + '\n'); const r = run({ FT_L0_SUITE_MARKER: marker }); expect(r.status, r.stderr).toBe(0); expect(ran()).toBe(true); });
  it('marker file missing: the suite runs', () => { const r = run({ FT_L0_SUITE_MARKER: join(md, 'absent') }); expect(r.status, r.stderr).toBe(0); expect(ran()).toBe(true); });
  it('tree is dirty even though the marker matches HEAD: the suite runs', () => {
    writeFileSync(marker, git(d, 'rev-parse', 'HEAD') + '\n'); writeFileSync(join(d, 'stray.txt'), 'x');
    const r = run({ FT_L0_SUITE_MARKER: marker }); expect(r.status, r.stderr).toBe(0); expect(ran()).toBe(true);
  });
});

describe('ci-core.yml wiring of the reuse', () => {
  const steps: any[] = YAML.parse(readFileSync(join(APP, '../../.github/workflows/ci-core.yml'), 'utf8')).jobs['forge-app-tests'].steps;
  const idx = (re: RegExp) => steps.findIndex((s) => re.test(s.name ?? ''));
  it('the strict test step precedes the Layer-0 gate, still runs npm test with FT_REQUIRE_DIST=1, and the gate keeps running verify:backbone:l0', () => {
    const t = idx(/^Run tests \(forge-app\)/), l0 = idx(/Layer-0 Backbone/);
    expect(t).toBeGreaterThan(-1); expect(l0).toBeGreaterThan(t);
    expect(steps[t].env.FT_REQUIRE_DIST).toBe('1'); expect(steps[t].run).toMatch(/^\s*npm test\s*$/m); expect(steps[l0].run).toMatch(/npm run verify:backbone:l0/);
    expect(steps[t].run).toContain('ft_full_suite_strict_pass.sha'); expect(steps[l0].env.FT_L0_SUITE_MARKER).toContain('ft_full_suite_strict_pass.sha');
  });
  it('the cold-install proof (its own npm test, pre-build, no bundle) is untouched', () => { expect(readFileSync(join(APP, 'tools/prove_clean_install.sh'), 'utf8')).toMatch(/Running 'npm test' \(full test suite\)/); });
});
