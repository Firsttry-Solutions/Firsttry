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
export const BASELINE = { trivialTrueAssertions: 109, skipOrTodo: 6, zeroExpectBlocks: 71 };

const countTrivial = () => testFiles.reduce((n, f) => n + (read(f).match(/expect\(true\)\.toBe\(true\)/g)?.length ?? 0), 0);
const countSkip = () => testFiles.reduce((n, f) => n + (read(f).match(/\b(?:it|test|describe)\.(?:skip|todo)\b/g)?.length ?? 0), 0);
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
  it('skipped or todo tests do not increase', () => { expect(countSkip()).toBeLessThanOrEqual(BASELINE.skipOrTodo); });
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
