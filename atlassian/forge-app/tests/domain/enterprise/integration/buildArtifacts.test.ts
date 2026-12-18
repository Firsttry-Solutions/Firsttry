/** R66: the committed generator command and its documentation stay consistent with the repository's own generators. */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const APP = join(__dirname, '..', '..', '..', '..');
const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

describe('gen:build-artifacts', () => {
  it('is an npm script that runs the committed generator, and the generators it runs are exactly the ones build:gadget runs, in that order', async () => {
    expect(pkg.scripts['gen:build-artifacts']).toBe('node tools/gen_build_artifacts.mjs');
    const mod = await import(join(APP, 'tools', 'gen_build_artifacts.mjs'));
    const order = [...pkg.scripts['build:gadget'].matchAll(/node (tools\/(?:build_meta|gen_ui_build_meta|gen_backend_build_identity|gen_licence_build_config|gen_ui_build_identity)\.mjs)/g)].map((m) => m[1]);
    expect(mod.GENERATORS).toEqual(order);
    for (const g of mod.GENERATORS) expect(existsSync(join(APP, g))).toBe(true);
  });
  it('every required output is gitignored (so nothing generated is ever committed) and none is tracked', async () => {
    const mod = await import(join(APP, 'tools', 'gen_build_artifacts.mjs'));
    for (const f of mod.REQUIRED_OUTPUTS as string[]) {
      expect(() => execFileSync('git', ['check-ignore', '-q', f], { cwd: APP })).not.toThrow();
      expect(execFileSync('git', ['ls-files', f], { cwd: APP, encoding: 'utf8' }).trim()).toBe('');
    }
  });
  it('the generator script performs no network access and does not write the wall clock', () => {
    const src = readFileSync(join(APP, 'tools', 'gen_build_artifacts.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/https?:\/\/|fetch\(|npm (ci|install)|Date\.now|new Date\(/);
  });
  it('the reproducibility document names every required output and the command', () => {
    const doc = readFileSync(join(APP, 'docs', 'enterprise', 'BUILD_REPRODUCIBILITY.md'), 'utf8');
    expect(doc).toContain('npm run gen:build-artifacts');
    for (const f of ['src/build/backend_build.ts', 'src/build/buildIdentityBackend.gen.ts', 'buildIdentity.gen.ts', 'ui_build_meta.ts', 'ui_build_meta.json']) expect(doc).toContain(f);
  });
});
