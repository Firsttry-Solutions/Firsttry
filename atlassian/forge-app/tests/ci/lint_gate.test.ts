/**
 * R77 lint gate: `npm run lint` is a real, project-pinned ESLint run (not the former no-op echo), it fails on a seeded violation, and its ratchet only ever shrinks.
 * The failure-path tests run the REAL tools/lint_ratchet.mjs and the REAL eslint.config.mjs against a throw-away fixture project (FT_LINT_ROOT) created under
 * node_modules/.cache (never under src/ or tests/, so no other source-scanning test can see it).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';

const APP = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(APP, 'tools', 'lint_ratchet.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));

function run(root: string, extra: string[] = []) {
  const r = spawnSync(process.execPath, [SCRIPT, ...extra], { cwd: root, env: { ...process.env, FT_LINT_ROOT: root }, encoding: 'utf8', timeout: 100000 });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

describe('lint gate configuration', () => {
  it('the lint script is real (not the former no-op echo) and uses the ratchet runner', () => {
    expect(pkg.scripts.lint).not.toMatch(/^echo\b/);
    expect(pkg.scripts.lint).toBe('node tools/lint_ratchet.mjs');
    expect(pkg.scripts['lint:baseline']).toBe('node tools/lint_ratchet.mjs --update');
  });

  it('eslint toolchain is pinned to exact versions in package.json and resolved in the lockfile', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(APP, 'package-lock.json'), 'utf8'));
    for (const name of ['eslint', '@eslint/js', 'typescript-eslint', 'globals']) {
      expect(pkg.devDependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
      expect(lock.packages[`node_modules/${name}`].version, name).toBe(pkg.devDependencies[name]);
      expect(lock.packages[`node_modules/${name}`].integrity, name).toMatch(/^sha512-/);
    }
  });

  it('CI Core runs `npm run lint` as its own step before the test step', () => {
    const wf = YAML.parse(fs.readFileSync(path.join(APP, '../../.github/workflows/ci-core.yml'), 'utf8'));
    const steps: Array<{ name?: string; run?: string }> = wf.jobs['forge-app-suite'].steps; // REL-19: the suite job runs lint right before its test step
    const l = steps.findIndex((x) => /npm run lint\b/.test(x.run ?? ''));
    const t = steps.findIndex((x) => /^Run tests \(forge-app\)/.test(x.name ?? ''));
    expect(l).toBeGreaterThan(-1);
    expect(l).toBeLessThan(t);
    expect((steps[l] as any)['continue-on-error']).toBeUndefined();
  });

  it('the audit runtime gate uses the project-pinned eslint and never a global one', () => {
    const sh = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/lib/runtime.sh'), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'); // code only, comments excluded
    expect(sh).not.toMatch(/command -v eslint/);
    expect(sh).not.toMatch(/npx eslint/);
    expect(sh).toMatch(/node_modules\/\.bin\/eslint/);
  });
});

describe('lint gate behaviour', () => {
  let root = '';
  const write = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
  const ratchet = (rules: Record<string, Record<string, number>>) => write('lint-ratchet.json', JSON.stringify({ schema: 'ft.lint-ratchet.v1', rules }));

  beforeAll(() => {
    const cache = path.join(APP, 'node_modules', '.cache');
    fs.mkdirSync(cache, { recursive: true });
    root = fs.mkdtempSync(path.join(cache, 'ft-lint-fixture-'));
    write('eslint.config.mjs', fs.readFileSync(path.join(APP, 'eslint.config.mjs'), 'utf8'));
    write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2020', module: 'commonjs', strict: false, skipLibCheck: true, types: ['node'] } }));
    write('tsconfig.eslint.json', JSON.stringify({ extends: './tsconfig.json', include: ['src/**/*.ts', 'tools/**/*.ts'] }));
    write('tools/ok.mjs', 'export const ok = 1;\n');
    ratchet({});
  });
  afterAll(() => { if (root && root.includes('ft-lint-fixture-')) fs.rmSync(root, { recursive: true, force: true }); });

  it('real project: `lint` passes at the recorded ratchet (exit 0)', () => {
    const r = run(APP);
    expect(r.out).toMatch(/\[lint\] eslint 10\.16\.0; files linted: \d+/);
    expect(r.out).toMatch(/\[lint\] OK/);
    expect(r.code).toBe(0);
  }, 120000);

  it('clean fixture passes', () => {
    write('src/clean.ts', 'export async function f(): Promise<number> { return 1; }\nexport async function g(): Promise<number> { return await f(); }\n');
    const r = run(root);
    expect(r.out).toMatch(/\[lint\] OK/);
    expect(r.code).toBe(0);
  }, 120000);

  it('seeded floating promise FAILS (non-zero exit, names the rule and file)', () => {
    write('src/seed.ts', 'async function f(): Promise<void> { return; }\nexport function g(): void { f(); }\n');
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NEW @typescript-eslint\/no-floating-promises: src\/seed\.ts/);
    expect(r.out).toMatch(/\[lint\] FAIL/);
    fs.rmSync(path.join(root, 'src/seed.ts'));
  }, 120000);

  it('seeded violation in tools/ (plain JS) FAILS', () => {
    write('tools/seed.mjs', 'export function f() { return undefinedGlobalFromNowhere; }\n');
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NEW no-undef: tools\/seed\.mjs/);
    fs.rmSync(path.join(root, 'tools/seed.mjs'));
  }, 120000);

  it('ratchet: recorded findings pass; one more FAILS; a stale (too high) record FAILS; --update refuses to raise', () => {
    write('src/unused.ts', 'export function f(): number { const a = 1; return 2; }\n');
    ratchet({ '@typescript-eslint/no-unused-vars': { 'src/unused.ts': 1 } });
    expect(run(root).code).toBe(0);

    write('src/unused.ts', 'export function f(): number { const a = 1; const b = 2; return 3; }\n');
    const more = run(root);
    expect(more.code).toBe(1);
    expect(more.out).toMatch(/REGRESSION @typescript-eslint\/no-unused-vars: src\/unused\.ts 2 > recorded 1/);
    const refused = run(root, ['--update']);
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(/refusing to update/);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'lint-ratchet.json'), 'utf8')).rules['@typescript-eslint/no-unused-vars']['src/unused.ts']).toBe(1);

    write('src/unused.ts', 'export function f(): number { return 3; }\n');
    const stale = run(root);
    expect(stale.code).toBe(1);
    expect(stale.out).toMatch(/STALE-RECORD @typescript-eslint\/no-unused-vars: src\/unused\.ts 0 < recorded 1/);
    expect(run(root, ['--update']).code).toBe(0);
    expect(run(root).code).toBe(0);
  }, 240000);
});
