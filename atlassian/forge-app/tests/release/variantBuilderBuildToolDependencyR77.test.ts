import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The S0 console builder bundles with esbuild. It must be an explicit, exact-version, development-only
// dependency of the package that owns the builder, locked in the root lockfile, so the cold-install
// proof (root `npm ci` only, before any gadget build) can resolve it. It must not rely on the
// gadget-ui package's transitive copy.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));

describe('variant builder build-tool dependency ownership', () => {
  it('esbuild is an exact-version devDependency of the root package, never a runtime dependency', () => {
    expect(pkg.devDependencies.esbuild).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.dependencies?.esbuild).toBeUndefined();
  });
  it('the root lockfile locks the declared version as a development-only package', () => {
    expect(lock.packages[''].devDependencies.esbuild).toBe(pkg.devDependencies.esbuild);
    const e = lock.packages['node_modules/esbuild'];
    expect(e.version).toBe(pkg.devDependencies.esbuild);
    expect(e.dev).toBe(true);
    expect(e.license).toBe('MIT');
  });
  it('esbuild resolves from the root package (not from gadget-ui)', () => {
    const req = createRequire(resolve(root, 'package.json'));
    const p = req.resolve('esbuild');
    expect(p.startsWith(resolve(root, 'node_modules') + '/')).toBe(true);
    expect(p.includes('gadget-ui')).toBe(false);
  });
});
