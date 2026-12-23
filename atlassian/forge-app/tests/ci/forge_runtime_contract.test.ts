/**
 * UNMOCKED contract against the REAL installed Forge SDK packages. Unit tests mock @forge/api, so they cannot see a dependency
 * change that removes an export the app relies on. This test exists because @forge/api 8.5.1 (no `storage` export) was once
 * installed while ~70 modules imported { storage } from '@forge/api': every storage call would have failed on Forge.
 * The shipped graph now stores through @forge/kvs and the direct @forge/api is 8.6.1 (accepted by @forge/kvs and @forge/events; DOMUTILS remediation)
 * (one copy in the tree). This test therefore asserts the removal is real and that the SDK surface the backend imports exists.
 * NOT a Forge deployment: it proves the SDK surface the backend imports exists in node_modules, nothing about the platform.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require_ = createRequire(import.meta.url);
const APP = path.resolve(__dirname, '..', '..');
const SRC = path.join(APP, 'src');
const api: any = require_('@forge/api');

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec.replace(/\.(js|mjs|cjs)$/, ''));
  for (const c of [base + '.ts', base + '.tsx', path.join(base, 'index.ts')]) if (fs.existsSync(c)) return c;
  return null;
}
const manifest = fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8');
const entries = [...manifest.matchAll(/handler:\s*(\S+)/g)].map((m) => path.join(SRC, m[1].replace(/\.[^.]+$/, '') + '.ts'));
const reachable = (() => {
  const seen = new Set<string>(); const q = [...entries];
  while (q.length) {
    const f = q.pop()!; if (seen.has(f) || !fs.existsSync(f)) continue; seen.add(f);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) { const r = resolveImport(f, m[1]); if (r) q.push(r); }
  }
  return [...seen];
})();

describe('the installed @forge/api provides what the backend imports (real module, no mocks)', () => {
  it('no longer exports the legacy key-value storage or its query helpers (removed in @forge/api 8.0.0); the app stores through @forge/kvs', () => {
    expect(api.storage).toBeUndefined();
    expect(api.WhereConditions).toBeUndefined();
    const kvs: any = require_('@forge/kvs');
    for (const m of ['get', 'set', 'delete', 'query']) expect(typeof kvs.kvs[m], `kvs.${m}`).toBe('function');
  });
  it('exports the product request API (default asUser/asApp/requestJira) and route', () => {
    expect(typeof api.default.asUser).toBe('function');
    expect(typeof api.default.asApp).toBe('function');
    expect(typeof api.default.requestJira).toBe('function');
    expect(typeof api.route).toBe('function');
  });
  it('every NAMED import from @forge/api in manifest-reachable backend code exists in the real module', () => {
    const missing: string[] = [];
    for (const f of reachable) {
      const t = fs.readFileSync(f, 'utf8');
      for (const m of t.matchAll(/import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]+)\}\s*from\s*['"]@forge\/api['"]/g)) {
        for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) if (!(n in api)) missing.push(`${path.relative(SRC, f)}:${n}`);
      }
    }
    expect(missing).toEqual([]);
  });
  it('@forge/resolver default export is a constructible Resolver with define/getDefinitions', () => {
    const R = require_('@forge/resolver').default;
    const r = new R();
    expect(typeof r.define).toBe('function');
    expect(typeof r.getDefinitions).toBe('function');
  });
  it('package.json pins the installed @forge/api, and it is the same copy @forge/kvs resolves (no second version in the tree)', () => {
    const v = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).dependencies['@forge/api'];
    expect(v).toBe(require_('@forge/api/package.json').version);
    expect(fs.existsSync(path.join(APP, 'node_modules', '@forge', 'kvs', 'node_modules', '@forge', 'api'))).toBe(false);
    const lock = JSON.parse(fs.readFileSync(path.join(APP, 'package-lock.json'), 'utf8')).packages as Record<string, { version?: string }>;
    const copies = Object.keys(lock).filter((k) => k === 'node_modules/@forge/api' || k.endsWith('/node_modules/@forge/api'));
    expect(copies).toEqual(['node_modules/@forge/api']);
  });
});

describe('storage API usage reachable from the manifest only uses methods that exist', () => {
  it('no reachable module calls storage.list() directly (it does not exist on real Forge); enumeration goes through infra/list_by_prefix', () => {
    const hits = reachable.filter((f) => !f.endsWith(path.join('infra', 'list_by_prefix.ts')) && /\bstorage\.list\s*\(/.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
  it('no reachable module calls storage.query({...}) with an object argument (the real API is a builder with no arguments)', () => {
    const hits = reachable.filter((f) => /\bstorage\.query\s*\(\s*\{/.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
  it('the legacy @forge/storage package is no longer installed at all (nothing can reach the unsupported legacy storage at runtime)', () => {
    expect(fs.existsSync(path.join(APP, 'node_modules', '@forge', 'storage'))).toBe(false);
  });
});
