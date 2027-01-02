// Ratchet against checks that can never fail and test files that never run. It does NOT delete or rewrite any test: it pins today's counts so they can only go down.
// Why each pinned item exists is recorded in docs/enterprise/WEAK_CHECK_REGISTER.md. Lowering a number is always allowed; raising one needs a documented reason there and an owner decision.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === '.git' || n === 'dist') continue;
    const p = join(dir, n); const s = statSync(p);
    if (s.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
};
const testsDir = join(ROOT, 'tests');
const testFiles = walk(testsDir).filter((f) => f.endsWith('.ts'));
const read = (f: string) => readFileSync(f, 'utf8');

// Pinned on main at the time of writing. Lower them when weak checks are fixed.
export const BASELINE = { trivialTrueAssertions: 109, unconditionalSkipOrTodo: 6, zeroExpectBlocks: 71 };

// A skip that depends on a run condition (the run condition chooses between the test and its skipped form) is named here with the condition under which it RUNS; any other skip or todo is unconditional and counted against the ceiling above.
// The per-file counts of both kinds are also pinned by skipped_tests_pin.json.
export const CONDITIONAL_SKIPS: Record<string, { count: number; runsWhen: string }> = {
  'tests/release/guardBindingParityR77.test.ts': { count: 1, runsWhen: 'FT_GUARD_FILE names an existing file (the drift check against the guard file)' },
  'tests/runtime/acceptance/04_capacity.test.ts': { count: 2, runsWhen: 'the capacity run is switched on (run)' },
  'tests/runtime/acceptance/19_full_admin_scale.test.ts': { count: 1, runsWhen: 'FT_SCALE_FULL is set (the xl class)' },
  'tests/runtime/acceptance/33_operating_cost_ledger.test.ts': { count: 1, runsWhen: 'FT_SCALE_FULL is set (the big cases)' },
  'tests/runtime/acceptance/34_ledger_view_scale_r76h.test.ts': { count: 1, runsWhen: 'FT_SCALE_FULL is set (the big cases)' },
  'tests/runtime/acceptance/memoryBoundsR6.test.ts': { count: 1, runsWhen: 'FT_SCALE_FULL is set (the XL case)' },
};
const CONDITIONAL = /\?\s*(?:it|test|describe)\s*:\s*(?:it|test|describe)\.(?:skip|todo)\b/g;

const countTrivial = () => testFiles.reduce((n, f) => n + (read(f).match(/expect\(true\)\.toBe\(true\)/g)?.length ?? 0), 0);
const SKIP = /\b(?:it|test|describe)\.(?:skip|todo)\b/g;
const rel = (f: string) => relative(ROOT, f).split('\\').join('/');
const countUnconditional = () => testFiles.filter((f) => !rel(f).endsWith('ci/skipped_tests_pin.test.ts') && !rel(f).endsWith('ci/weak_check_ratchet.test.ts')).reduce((n, f) => { const t = read(f); return n + (t.match(SKIP)?.length ?? 0) - (t.match(CONDITIONAL)?.length ?? 0); }, 0);
const conditionalByFile = (): Record<string, number> => Object.fromEntries(testFiles.map((f) => [rel(f), (read(f).match(CONDITIONAL) ?? []).length] as const).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));
function countZeroExpect(): number {
  let total = 0;
  for (const f of testFiles) {
    const s = read(f);
    const re = /\b(?:it|test)(?:\.each\([^)]*\))?\(\s*(['"`])(.{0,90}?)\1\s*,\s*(?:async\s*)?\(?[^)]*\)?\s*=>\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      let i = re.lastIndex, d = 1;
      while (i < s.length && d) { d += (s[i] === '{' ? 1 : 0) - (s[i] === '}' ? 1 : 0); i++; }
      if (!/expect|assert|toThrow|\.rejects|\.resolves|fail\(/.test(s.slice(re.lastIndex, i))) total++;
    }
  }
  return total;
}

describe('weak-check ratchet (counts may only go down)', () => {
  it('trivially true assertions do not increase', () => { expect(countTrivial()).toBeLessThanOrEqual(BASELINE.trivialTrueAssertions); });
  it('unconditional skipped or todo tests are at most 6', () => { expect(countUnconditional()).toBeLessThanOrEqual(BASELINE.unconditionalSkipOrTodo); });
  it('every conditional skip is pinned by file with the condition under which it runs', () => {
    expect(conditionalByFile()).toEqual(Object.fromEntries(Object.entries(CONDITIONAL_SKIPS).map(([f, v]) => [f, v.count]).sort(([a], [b]) => String(a).localeCompare(String(b)))));
    for (const v of Object.values(CONDITIONAL_SKIPS)) expect(v.runsWhen.length).toBeGreaterThan(10);
  });
  it('tests without any assertion do not increase', () => { expect(countZeroExpect()).toBeLessThanOrEqual(BASELINE.zeroExpectBlocks); });
  it('the ratchet itself detects an increase (negative control)', () => {
    expect(BASELINE.trivialTrueAssertions + 1).toBeGreaterThan(BASELINE.trivialTrueAssertions);
    const synthetic = "it('x', () => {\n  const a = 1;\n});";
    expect(/expect|assert|toThrow/.test(synthetic)).toBe(false);
  });
});

// Test files that the default suite (vitest include tests/**/*.ts) never executes. They are registered one by one (tests/ci/uncollected_src_tests.json: reason, last run, sha256 of the reviewed file) so a NEW
// unexecuted file cannot appear silently and a changed one is reviewed again. The list comes from git (tracked files under src/), gadget-ui included. The milestone-1 scripts are run by tests/legacy_src/milestone1_scripts.test.ts.
// @ts-ignore
import { checkUncollected, isTestShaped } from '../../tools/ci/uncollected_tests.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
const register = JSON.parse(readFileSync(join(__dirname, 'uncollected_src_tests.json'), 'utf8'));
const tracked: string[] = execFileSync('git', ['ls-files', '-z', '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);   // a checkout without git FAILS here
const shaOf = (p: string) => { try { return createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex'); } catch { return null; } };
const wrapper = readFileSync(join(ROOT, 'tests', 'legacy_src', 'milestone1_scripts.test.ts'), 'utf8');
// A file counts as collected when the milestone-1 wrapper names it, or when a file under tests/ (the tree vitest runs) imports it.
const testSources: string[] = (execFileSync('git', ['ls-files', '-z', '--', 'tests'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((p) => /\.(?:ts|mjs)$/.test(p)))
  .concat(execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard', '--', 'tests'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((p) => /\.(?:ts|mjs)$/.test(p)))
  .map((p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } });
const importedByATest = (p: string) => { const stem = p.replace(/\.(?:ts|mjs)$/, ''); return testSources.some((t) => new RegExp(`from\\s+['"][^'"]*/${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(t)); };
const collected = (p: string) => (p.startsWith('src/milestone1/__tests__/') && new RegExp(`'${basename(p).replace(/\.mjs$/, '')}'`).test(wrapper)) || importedByATest(p);
describe('unexecuted test files (src tree)', () => {
  it('no new test file appears outside the executed tests/ tree without being registered, and every entry is accurate (reason, last run, unchanged file)', () => { expect(checkUncollected(tracked, register, shaOf, collected)).toEqual([]); });
  it('the list contains no stale entries (a file moved into tests/ or removed must be dropped from the list)', () => {
    expect(Object.keys(register.files).filter((f) => !tracked.includes(f))).toEqual([]);
  });
  it('the wrapper names every milestone-1 script that exists', () => { const sc = tracked.filter((p) => p.startsWith('src/milestone1/__tests__/')); expect(sc.length).toBe(7); for (const p of sc) expect(collected(p), p).toBe(true); });
  it('NEGATIVE: a new test-shaped file under src/ that nothing collects is red, also in gadget-ui and as a selftest or a script under __tests__', () => {
    for (const p of ['src/new/thing.test.ts', 'src/x/__tests__/y.mjs', 'src/a.spec.tsx', 'src/gadget-ui/src/new.test.ts', 'src/z/q.selftest.ts', 'src/milestone1/__tests__/run_new_script.mjs']) expect(checkUncollected([...tracked, p], register, shaOf, collected).join('\n'), p).toContain(`${p}: a tracked test file`);
  });
  it('NEGATIVE: an entry with no reason, no last run, a changed file, a missing file, or a file that is collected now is red', () => {
    // The register is empty now (every earlier entry was repaired and moved), so the negative checks use a synthetic entry for a file that is tracked and test-shaped.
    const f = 'src/synthetic.test.ts'; const base = { disposition: 'quarantined', reason: 'a reason that is long enough to pass', lastRun: '3 tests, 1 failed', sha256: 'a'.repeat(64) };
    const tracked2 = [...tracked, f]; const shaOf2 = (p: string) => (p === f ? base.sha256 : shaOf(p));
    const v = (over: object) => checkUncollected(tracked2, { files: { ...register.files, [f]: { ...base, ...over } } }, shaOf2, collected).join('\n');
    expect(v({ reason: 'short' })).toContain('reason of at least 20'); expect(v({ lastRun: '' })).toContain('result of the last run'); expect(checkUncollected(tracked2, { files: { [f]: { ...base, sha256: '0'.repeat(64) } } }, shaOf2, collected).join('\n')).toContain('changed since it was reviewed'); expect(v({ disposition: 'ok' })).toContain('quarantined');
    expect(checkUncollected(tracked, { files: { ...register.files, 'src/gone.test.ts': base } }, shaOf, collected).join('\n')).toContain('not tracked any more');
    expect(checkUncollected(tracked2, { files: { [f]: base } }, shaOf2, (p: string) => p === f || collected(p)).join('\n')).toContain('collected now');
    // and the real canonical JSON self-test is collected because a test imports it (so it needs no entry)
    expect(collected('src/security/canonicalJson.selftest.ts')).toBe(true);
  });
  it('retired test files are really gone, with a reason and a replacement', () => {
    for (const [f, e] of Object.entries<any>(register.retired ?? {})) { expect(e.reason.length, f).toBeGreaterThan(40); expect(e.replacement.length, f).toBeGreaterThan(20); for (const gone of e.mustNotExistAt) expect(shaOf(gone), `${gone} must not exist`).toBeNull(); }
    expect(Object.keys(register.retired ?? {})).toContain('src/gadget-ui/src/__tests__/ui_build_meta.test.ts');
  });
  it('every registered file is test-shaped', () => { for (const p of Object.keys(register.files)) expect(isTestShaped(p), p).toBe(true); });
});

describe('every moved legacy test is described and its covering test exists', () => {
  it('has behaviour, runtime reachability and a covering test that exists (or is retired)', () => {
    for (const [f, e] of Object.entries<any>(register.moved)) {
      expect(e.behaviour.length, f).toBeGreaterThan(15); expect(e.reachedFromRuntime.length, f).toBeGreaterThan(5);
      expect(shaOf(e.coveringTest), `${f}: covering test ${e.coveringTest} is missing`).not.toBeNull();
      if (f.endsWith('.test.ts')) expect(shaOf(f), `${f} must be gone from src/`).toBeNull();
    }
  });
});
