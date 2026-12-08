/** Packaged asset contract (R70 task A): every manifest resource path exists after the build, has an index.html whose script/stylesheet references resolve to files in the package, and contains no source maps or node_modules. Runs ONLY when FT_REQUIRE_UI_GRAPH=1 (Core CI sets it after build:gadget): during the general `npm test` a partial or stale dist may exist, which is not the packaged result. */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import YAML from 'yaml';

const ROOT = join(__dirname, '../..');
const manifest = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
const resources: Array<{ key: string; path: string }> = manifest.resources ?? [];
const required = process.env.FT_REQUIRE_UI_GRAPH === '1';
const built = resources.every((r) => existsSync(join(ROOT, r.path, 'index.html')));
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

describe('packaged assets', () => {
  it('are present when required', () => { if (required) expect(built, 'run npm run build:gadget before this gate').toBe(true); });
  it.runIf(required)('every manifest resource has a resolvable entry and no stray files', () => {
    expect(resources.length).toBeGreaterThan(0);
    for (const r of resources) {
      const dir = join(ROOT, r.path); const html = readFileSync(join(dir, 'index.html'), 'utf8');
      const refs = [...html.matchAll(/(?:src|href)="(\.\/)?([^"#?]+)"/g)].map((m) => m[2]).filter((p) => !/^(https?:)?\/\//.test(p));
      expect(refs.length, `${r.key}: index.html references no assets`).toBeGreaterThan(0);
      for (const p of refs) expect(existsSync(join(dir, p)), `${r.key}: ${p} referenced by index.html is missing`).toBe(true);
      const files = walk(dir);
      expect(files.filter((f) => /\.map$/.test(f) || /node_modules/.test(f)), `${r.key}: source maps or node_modules shipped`).toEqual([]);
    }
  });
});
