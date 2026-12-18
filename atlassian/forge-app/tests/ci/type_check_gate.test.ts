/**
 * TypeScript type-check gate: Core must invoke `tsc --noEmit` (a green Core without a TypeScript
 * invocation is not evidence of clean TypeScript), the build-identity modules tsc imports are generated
 * before it runs, and a real tsc run over the project exits 0.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const APP = path.resolve(__dirname, '..', '..');
const ROOT = path.resolve(APP, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const core = fs.readFileSync(path.join(ROOT, '.github/workflows/ci-core.yml'), 'utf8');

describe('TypeScript type-check gate', () => {
  it('type-check script runs tsc --noEmit and pretype-check generates the build-identity modules', () => {
    expect(pkg.scripts['type-check']).toBe('tsc --noEmit');
    // The integration line consolidates the four generators behind tools/gen_build_artifacts.mjs; main invoked them one by one.
    // Both forms are accepted only if every generator exists and is actually run by the consolidated entry point.
    const entry = fs.readFileSync(path.join(APP, 'tools', 'gen_build_artifacts.mjs'), 'utf8');
    expect(pkg.scripts['pretype-check']).toContain('gen_build_artifacts.mjs');
    for (const g of ['build_meta.mjs', 'gen_ui_build_meta.mjs', 'gen_backend_build_identity.mjs', 'gen_ui_build_identity.mjs']) {
      expect(fs.existsSync(path.join(APP, 'tools', g)), g).toBe(true);
      expect(entry, g).toContain(g);
    }
  });

  it('Core runs the type-check before the tests and does not depend on a missing generator', () => {
    const iType = core.indexOf('npm run type-check');
    const iTests = core.indexOf('Run tests (forge-app)');
    expect(iType).toBeGreaterThan(0);
    expect(iTests).toBeGreaterThan(iType);
    for (const m of core.matchAll(/node (tools\/[A-Za-z0-9_./-]+\.mjs)/g)) expect(fs.existsSync(path.join(APP, m[1])), m[1]).toBe(true);
  });

  it('tsc --noEmit over the project exits 0 (zero diagnostics)', () => {
    const r = spawnSync('npm', ['run', 'type-check'], { cwd: APP, encoding: 'utf8', timeout: 600000 });
    expect(r.stdout + r.stderr).not.toMatch(/error TS\d+/);
    expect(r.status).toBe(0);
  }, 650000);
});
