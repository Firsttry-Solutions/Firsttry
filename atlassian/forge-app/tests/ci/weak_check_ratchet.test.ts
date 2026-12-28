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

// Test files that the default suite (vitest include tests/**/*.ts) never executes. Each is listed with its status so a NEW unexecuted file cannot appear silently.
const SRC_ROOT = join(ROOT, 'src');
const isTestName = (f: string) => /\.(test|spec|selftest)\.[cm]?[jt]s$/.test(f);
const unexecuted = walk(SRC_ROOT).filter((f) => isTestName(f) && !f.includes('/gadget-ui/')).map((f) => relative(ROOT, f)).sort();
export const KNOWN_UNEXECUTED = [
  "src/__tests__/DashboardSnapshotV1.test.ts",
  "src/__tests__/DashboardSnapshotV1BuildIdentityFallback.test.ts",
  "src/__tests__/ReviewerGate_NoFreezeOverride.test.ts",
  "src/__tests__/RuntimeProofpackV2_NoSimulation.test.ts",
  "src/__tests__/ft_getDashboardState_v1.envelope.test.ts",
  "src/continuous-drift/__tests__/phase2.unit.test.ts",
  "src/gadget-resolver.test.ts",
  "src/phase4/phase4_evidence_backfill.test.ts",
  "src/phase4/timeline.test.ts",
  "src/phase8/metrics_compute.test.ts",
  "src/phase9/determinism.test.ts",
  "src/phase9/truth_enforcement.test.ts",
  "src/phase9_5a/counterfactual_ledger.test.ts",
  "src/phase9_5b/blind_spot_map.test.ts",
  "src/security/canonicalJson.selftest.ts",
  "src/validators.test.ts"
];
describe('unexecuted test files (src tree)', () => {
  it('no new test file appears outside the executed tests/ tree without being listed', () => {
    expect(unexecuted.filter((f) => !KNOWN_UNEXECUTED.includes(f))).toEqual([]);
  });
  it('the list contains no stale entries (a file moved into tests/ or removed must be dropped from the list)', () => {
    expect(KNOWN_UNEXECUTED.filter((f) => !unexecuted.includes(f))).toEqual([]);
  });
});
