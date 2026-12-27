import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * A skipped test is not evidence, and neither is a run narrowed by `.only` (it silently skips every other test in the file). The set of explicit skip/todo markers in the suite is PINNED: adding one (or moving one to another file) fails this test until the pin file is reviewed and changed
 * in the same pull request, so a test cannot be silently switched off. Removing a skip is also reported (the pin must shrink with it).
 */
const ROOT = join(__dirname, '..');
const PIN = join(__dirname, 'skipped_tests_pin.json');
const MARK = /\b(?:it|test|describe|suite)(?:\.(?:concurrent|sequential|shuffle))*\.(?:skip|todo|skipIf|runIf|only)\b|\b(?:xit|xtest|xdescribe)\(|\bctx\.skip\(|\bcontext\.skip\(|\.skip\(\s*(?:true|false|!)/g;

function walk(dir: string, out: string[]): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (n === 'node_modules') continue;
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(test\.)?(ts|mts|mjs|js)$/.test(n)) out.push(p);
  }
  return out;
}
export function currentSkips(): Record<string, number> {
  const m: Record<string, number> = {};
  for (const f of walk(ROOT, [])) {
    const rel = relative(ROOT, f).split('\\').join('/');
    if (rel === 'ci/skipped_tests_pin.test.ts') continue;
    const n = (readFileSync(f, 'utf8').match(MARK) ?? []).length;
    if (n > 0) m[rel] = n;
  }
  return Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)));
}

describe('the list of skipped/todo test markers is pinned', () => {
  it('matches tests/ci/skipped_tests_pin.json exactly (add a skip only together with a reviewed change to the pin)', () => {
    const pinned = JSON.parse(readFileSync(PIN, 'utf8')) as { markers: Record<string, number> };
    expect(currentSkips()).toEqual(pinned.markers);
  });
  it('the detector sees the markers it is meant to see', () => {
    const re = new RegExp(MARK.source, 'g');
    for (const s of ['it.skip("x")', 'describe.skip(', 'test.todo("x")', 'it.skipIf(c)(', 'xit(', 'ctx.skip(', 'it.only(', 'describe.only(', 'it.concurrent.skip(', 'test.sequential.skip(', 'it.concurrent.only(', 'describe.concurrent.todo(']) expect(s.match(re), s).not.toBeNull();
    expect('it("ordinary skipped word in a string")'.match(re)).toBeNull();
  });
});
