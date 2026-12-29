/**
 * R77 C8 proof: built UI assets exist at the CI step that runs the tests, and FT_REQUIRE_DIST=1 turns a missing bundle into a FAILURE (never a skip, never a pass).
 *  (1) workflow order: the cold-install proof (which runs build:gadget, which builds src/gadget-ui into dist/) runs BEFORE the test step; no step in between removes dist; the test step sets the variable;
 *  (2) the build path really produces dist/*.js (gadget-ui vite outDir) and the bundle is git-ignored (so "repo clean after proof" holds with a bundle present);
 *  (3) every dist-content test goes through distUnavailable (no other early-return-as-pass);
 *  (4) hermetic simulation in a temp project: build (stand-in bundle) -> gated test PASSES with FT_REQUIRE_DIST=1; remove the bundle -> the SAME test FAILS (not skipped); without the variable it is SKIPPED.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import YAML from 'yaml';

const APP = join(__dirname, '../..'); const WF = join(APP, '../../.github/workflows/ci-core.yml');
const steps: Array<{ name?: string; run?: string; env?: Record<string, string> }> = YAML.parse(readFileSync(WF, 'utf8')).jobs['forge-app-suite'].steps;
const idx = (re: RegExp): number => steps.findIndex((s) => re.test(s.name ?? ''));

describe('R77 C8: workflow order guarantees a built bundle at the test step', () => {
  it('cold-install proof precedes the test step, the test step sets FT_REQUIRE_DIST=1, nothing between them deletes the bundle', () => {
    const proof = idx(/Install and build exactly as the cold-install proof does/), test = idx(/^Run tests \(forge-app\)/);
    expect(proof).toBeGreaterThan(-1); expect(test).toBeGreaterThan(proof);
    expect(steps[test].env?.FT_REQUIRE_DIST).toBe('1');
    for (const s of steps.slice(proof + 1, test)) expect(s.run ?? '', s.name).not.toMatch(/rm\s+-rf?\s+[^\n]*dist|git\s+clean|git\s+checkout\s+--|npm\s+run\s+clean/);
  });
  it('the proof runs build:gadget, which builds the gadget UI into dist/ (and the bundle is git-ignored)', () => {
    const proofScript = readFileSync(join(APP, 'tools/prove_clean_install.sh'), 'utf8'); expect(proofScript).toMatch(/npm run build:gadget/);
    const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')); expect(pkg.scripts['build:gadget']).toMatch(/cd src\/gadget-ui && npm ci && npm run build\b/);
    expect(readFileSync(join(APP, 'src/gadget-ui/vite.config.ts'), 'utf8')).toMatch(/outDir:\s*'dist'/);
    expect(spawnSync('git', ['check-ignore', '-q', 'src/gadget-ui/dist/app.js'], { cwd: APP }).status).toBe(0);
  });
  it('every dist-content test uses distUnavailable (a vacuous early return would defeat the gate)', () => {
    for (const f of ['tests/ui_fatal_customer_safety_contract.test.ts', 'tests/enterprise_acceptance/resolver_callers_r76.test.ts', 'tests/ui_v745_effective_kind_contract.test.ts', 'tests/migration/no_fixture_in_release.test.ts'])
      expect(readFileSync(join(APP, f), 'utf8'), f).toMatch(/distUnavailable\(/);
  });
});

describe('R77 C8: hermetic build / remove-bundle simulation of the gate', () => {
  const vitestBin = join(APP, 'node_modules/vitest/vitest.mjs');
  function project(): { dir: string; dist: string } {
    const dir = mkdtempSync(join(tmpdir(), 'distgate-')); const dist = join(dir, 'dist');
    writeFileSync(join(dir, 'vitest.config.mjs'), "export default { test: { include: ['gated.test.mts'], root: " + JSON.stringify(dir) + " } };\n");
    writeFileSync(join(dir, 'gated.test.mts'), `import { it, expect } from 'vitest'; import fs from 'node:fs'; import path from 'node:path';
import { distUnavailable } from ${JSON.stringify(join(APP, 'tests/support/distGate.mts'))};
const walk = (d) => fs.readdirSync(d).flatMap((n) => { const p = path.join(d, n); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
it('dist-content check', (ctx) => { const dist = ${JSON.stringify(dist)}; if (!fs.existsSync(dist) || !walk(dist).some((f) => /\\.(js|mjs)$/.test(f))) distUnavailable(ctx, 'UI bundle not built'); expect(fs.readFileSync(path.join(dist, 'app.js'), 'utf8')).toContain('bundle'); });
`);
    return { dir, dist };
  }
  const run = (dir: string, require: boolean) => {
    const out = join(dir, 'r.json');
    const r = spawnSync('node', [vitestBin, 'run', '--config', join(dir, 'vitest.config.mjs'), '--reporter=json', `--outputFile=${out}`], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...(require ? { FT_REQUIRE_DIST: '1' } : { FT_REQUIRE_DIST: '' }) } });
    const j = JSON.parse(readFileSync(out, 'utf8')); return { exit: r.status, passed: j.numPassedTests, failed: j.numFailedTests, pending: j.numPendingTests };
  };
  it('build -> PASS with FT_REQUIRE_DIST=1; remove the bundle -> FAIL (not skip, not pass); without the variable the same absence is a visible SKIP', () => {
    const { dir, dist } = project();
    try {
      mkdirSync(dist); writeFileSync(join(dist, 'app.js'), '/* bundle */');
      expect(run(dir, true)).toMatchObject({ exit: 0, passed: 1, failed: 0, pending: 0 });
      rmSync(dist, { recursive: true });
      expect(run(dir, true)).toMatchObject({ failed: 1, passed: 0, pending: 0 }); expect(run(dir, true).exit).not.toBe(0);
      expect(run(dir, false)).toMatchObject({ exit: 0, passed: 0, failed: 0, pending: 1 });
      mkdirSync(dist); writeFileSync(join(dist, 'index.html'), '<html/>');   // assets but NO js: still "not built"
      expect(run(dir, true)).toMatchObject({ failed: 1, passed: 0 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});
