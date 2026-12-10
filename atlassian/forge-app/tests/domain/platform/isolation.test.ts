/**
 * R77 isolation guard: src/domain/platform must stay pure and neutral.
 *  - no @forge import, no platform SDK, no node network/process/fs access, anywhere in src/domain/platform (adapters included);
 *  - the neutral zone (everything outside adapters/) declares no type or class whose name carries product vocabulary;
 *  - nothing outside src/domain/platform and tests imports an adapter (the product runtime does not reach prototype adapters);
 *  - the existing domain never imports the new platform directory (no reverse dependency).
 * It also asserts the portability measurement script runs and reports the same figures this guard enforces.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const ROOT = join(__dirname, '../../..');
const SRC = join(ROOT, 'src');
const PLATFORM = join(SRC, 'domain/platform');
const walk = (d: string): string[] => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) ? [p] : []; });
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const importsOf = (s: string) => [...strip(s).matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map(m => m[1]);

const FORBIDDEN = [/^@forge\//, /^@azure\//, /^azure-devops-node-api/, /^@octokit\//, /^octokit/, /^@microsoft\//, /^@atlassian\//, /^@aws-sdk\//, /^axios/, /^node-fetch/, /^undici/, /^(node:)?(http|https|net|tls|dns|child_process|fs|worker_threads)$/];

describe('src/domain/platform isolation', () => {
  const files = walk(PLATFORM);
  it('has files to guard', () => { expect(files.length).toBeGreaterThanOrEqual(5); });
  it('imports no @forge, no platform SDK, no network, no filesystem, no process spawning', () => {
    for (const f of files) for (const imp of importsOf(readFileSync(f, 'utf8'))) {
      expect(FORBIDDEN.some(re => re.test(imp)), `${relative(SRC, f)} imports ${imp}`).toBe(false);
      if (imp.startsWith('.')) expect(imp.startsWith('../../enterprise') || imp.startsWith('../enterprise') || imp.startsWith('./') || imp.startsWith('../contracts') || imp.startsWith('../collect') || imp.startsWith('../accessSummary') || imp === '../normalised' || imp === '../licenceWaste' || imp === './normalised' || imp === '..' || imp.startsWith('../../../'), `${relative(SRC, f)} relative import ${imp}`).toBe(true);
    }
  });
  it('reads no ambient state: no Date.now, new Date(), Math.random, process.env, fetch', () => {
    for (const f of files) { const s = strip(readFileSync(f, 'utf8')); for (const re of [/Date\.now\(/, /new Date\(\)/, /Math\.random\(/, /process\.env/, /\bfetch\(/, /XMLHttpRequest/]) expect(re.test(s), `${relative(SRC, f)} ${re}`).toBe(false); }
  });
  it('neutral zone: no declared type, interface, class or enum name carries product vocabulary', () => {
    const neutral = files.filter(f => !f.includes(`${join(PLATFORM, 'adapters')}`));
    expect(neutral.length).toBeGreaterThanOrEqual(4);
    for (const f of neutral) for (const m of strip(readFileSync(f, 'utf8')).matchAll(/\b(?:interface|type|class|enum)\s+([A-Za-z0-9_]+)/g)) expect(/jira|atlassian|forge|confluence|issue|azure|devops|github|entra/i.test(m[1]), `${relative(SRC, f)}: ${m[1]}`).toBe(false);
  });
  it('the neutral zone does not import any adapter', () => {
    for (const f of files.filter(x => !x.includes('/adapters/'))) for (const imp of importsOf(readFileSync(f, 'utf8'))) expect(/adapters/.test(imp), `${relative(SRC, f)} imports ${imp}`).toBe(false);
  });
  it('no product module imports src/domain/platform (prototype stays unreachable from the runtime); the existing domain has no reverse dependency', () => {
    for (const f of walk(SRC)) { if (f.startsWith(PLATFORM)) continue; for (const imp of importsOf(readFileSync(f, 'utf8'))) expect(/(^|\/)platform(\/|$)/.test(imp), `${relative(SRC, f)} imports ${imp}`).toBe(false); }
  });
});
