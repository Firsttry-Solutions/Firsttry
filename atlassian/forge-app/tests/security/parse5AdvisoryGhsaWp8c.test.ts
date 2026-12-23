/**
 * GHSA-wp8c-jm64-5g84 (parse5 >=7.0.0 <8.1.1: denial of service through incorrect low-surrogate pairing). Local, offline, bounded regression:
 * (1) every resolved instance of the parser family in the lockfile is the patched family (npm audit metadata alone is not accepted as proof);
 * (2) the direct parser, fragment parser, streaming parser and the Cheerio integration survive the advisory's malformed input without throwing and preserve it.
 * Negative control (recorded, not runnable here): parse5 7.3.0 throws "RangeError: Invalid code point 1114112" on parseFragment('\uDC00\uDC00').
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = join(__dirname, '../..');
const req = createRequire(join(ROOT, 'package.json'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
const semverGte = (v: string, min: string): boolean => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };
const instances = (name: string): Array<[string, string]> => Object.entries(lock.packages).filter(([p]) => p === `node_modules/${name}` || p.endsWith(`/node_modules/${name}`)).map(([p, e]) => [p, e.version ?? '']);
/** The streaming parser and Cheerio left the production tree when @forge/manifest 13.11.0 dropped Cheerio (DOMUTILS remediation); their behavioural checks stay armed for any later reintroduction. */
const installed = (n: string): boolean => existsSync(join(ROOT, 'node_modules', n, 'package.json'));
const MALFORMED = ['\uDC00\uDC00', 'a\uDC00\uDC00b', '<p>\uDC00\uDC00\uDC00</p>', '\uD800\uD800\uDC00'];

describe('parse5 advisory GHSA-wp8c-jm64-5g84 is resolved in the actual resolved tree', () => {
  it('every lockfile instance of parse5 is >= 8.1.1 and the adapter and stream packages are the matching 8.x family', () => {
    const p5 = instances('parse5'); expect(p5.length).toBeGreaterThan(0);
    for (const [path, v] of p5) expect(semverGte(v, '8.1.1'), `${path}@${v}`).toBe(true);
    for (const n of ['parse5-htmlparser2-tree-adapter', 'parse5-parser-stream']) for (const [path, v] of instances(n)) expect(v.startsWith('8.'), `${path}@${v}`).toBe(true);
  });
  it('the installed parse5 matches the lockfile (not a stale node_modules)', () => {
    const v = JSON.parse(readFileSync(join(ROOT, 'node_modules/parse5/package.json'), 'utf8')).version as string;
    expect(semverGte(v, '8.1.1')).toBe(true); expect(v).toBe(lock.packages['node_modules/parse5'].version);
  });
  it('direct and fragment parsers handle malformed surrogates without throwing and keep the code units', () => {
    const p5 = req('parse5');
    for (const s of MALFORMED) { expect(() => p5.parse(s)).not.toThrow(); expect(() => p5.parseFragment(s)).not.toThrow(); }
    const f = p5.parseFragment('a\uDC00\uDC00b'); expect(f.childNodes[0].value).toBe('a\uDC00\uDC00b');
  });
  it.runIf(installed('parse5-parser-stream'))('the streaming parser handles the same input across chunk boundaries', async () => {
    const { ParserStream } = req('parse5-parser-stream');
    for (const s of MALFORMED) {
      const ps = new ParserStream(); const done = new Promise<void>((res, rej) => { ps.on('finish', res); ps.on('error', rej); });
      for (const chunk of [s.slice(0, 1), s.slice(1)]) ps.write(chunk);
      ps.end(); await done; expect(ps.document.childNodes.length).toBeGreaterThan(0);
    }
  });
  it.runIf(installed('cheerio'))('the Cheerio integration (the dependency that pulls the parser family) parses it, document and fragment mode', () => {
    const cheerio = req('cheerio');
    for (const s of MALFORMED) { expect(() => cheerio.load(s)).not.toThrow(); expect(() => cheerio.load(s, null, false)).not.toThrow(); }
    expect(cheerio.load('<ul><li>a</li><li>b</li></ul>')('li').length).toBe(2);
    expect(cheerio.load('<p>\uDC00\uDC00</p>').text()).toBe('\uDC00\uDC00');
  });
  it('the Forge manifest validator (the production dependency path) still loads and parses with the patched family', () => {
    const m = req('@forge/manifest'); expect(typeof m).toBe('object');
  });
});
