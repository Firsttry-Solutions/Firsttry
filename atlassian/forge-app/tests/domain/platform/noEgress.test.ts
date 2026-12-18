/**
 * WS6 (XP20-XP23) no-egress guard. Forge has no egress in this product: the cross-platform slice is fixtures and pure mappers only.
 *  - no source file under src/ imports @forge/network or any HTTP client;
 *  - package.json declares no @forge/network dependency;
 *  - the Forge manifest declares no external permissions (fetch/backend/client/etc.) and no egress section;
 *  - the platform code and its fixtures never call a network API, never read credentials or the environment, and the only transport is the injected read-only port
 *    (fixture transports are plain objects defined in tests/support/platform).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const ROOT = join(__dirname, '../../..');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' || n === 'build' ? [] : walk(p)) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : []; });
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const importsOf = (s: string) => [...strip(s).matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
const HTTP_CLIENTS = [/^@forge\/network/, /^axios/, /^node-fetch/, /^undici/, /^got$/, /^superagent/, /^request$/, /^(node:)?(http|https|http2|net|tls|dns|dgram)$/];

describe('no egress / no @forge/network', () => {
  it('no source file imports @forge/network or an HTTP client', () => {
    const files = walk(join(ROOT, 'src')).filter((f) => !/gadget-ui/.test(f));
    expect(files.length).toBeGreaterThan(300);
    for (const f of files) for (const imp of importsOf(readFileSync(f, 'utf8'))) if (/^@forge\/network|^axios|^node-fetch|^undici/.test(imp)) throw new Error(`${relative(ROOT, f)} imports ${imp}`);
  });
  it('package.json declares no @forge/network (or HTTP client) dependency', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')); const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
    expect(deps.filter((d) => /^@forge\/network$|^axios$|^node-fetch$|^undici$/.test(d))).toEqual([]);
  });
  it('the Forge manifest has no external permission block and no egress/fetch declaration (production and non-production variants)', () => {
    for (const m of ['manifest.yml', 'manifest.nonprod-licence.yml']) {
      const t = readFileSync(join(ROOT, m), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
      expect(/^\s*external\s*:/m.test(t), `${m} has an external block`).toBe(false); expect(/\b(fetch|egress)\s*:/i.test(t), `${m} declares fetch/egress`).toBe(false); expect(/@forge\/network/.test(t)).toBe(false);
    }
  });
  it('platform code and fixtures use no network API, environment or credential access; transports are injected', () => {
    const files = [...walk(join(ROOT, 'src/domain/platform')), ...walk(join(ROOT, 'tests/support/platform'))]; expect(files.length).toBeGreaterThanOrEqual(15);
    for (const f of files) {
      const s = strip(readFileSync(f, 'utf8'));
      for (const imp of importsOf(s)) expect(HTTP_CLIENTS.some((re) => re.test(imp)), `${relative(ROOT, f)} imports ${imp}`).toBe(false);
      for (const re of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /process\.env/, /requestJira|requestConfluence|requestBitbucket|asApp\(\)|asUser\(\)/]) expect(re.test(s), `${relative(ROOT, f)} ${re}`).toBe(false);
    }
  });
  it('src/domain/platform carries no scheme URL literal (the runtime URL allowlist gate stays unchanged; documentation URLs live in docs/)', () => {
    for (const f of walk(join(ROOT, 'src/domain/platform'))) expect(/https?:\/\//.test(readFileSync(f, 'utf8')), relative(ROOT, f)).toBe(false);
  });
  it('every ReadTransport implementation in the fixtures is an in-memory object (no socket, no file, no timer)', () => {
    for (const f of walk(join(ROOT, 'tests/support/platform'))) { const s = strip(readFileSync(f, 'utf8')); for (const re of [/setTimeout|setInterval/, /from\s+['"](node:)?(fs|net|http|https|child_process)['"]/]) expect(re.test(s), `${relative(ROOT, f)} ${re}`).toBe(false); }
  });
});
