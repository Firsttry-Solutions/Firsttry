// audit phase 06 ("double run") must compare two runs that really executed tests. It used to pick a .mjs script that vitest does not collect (0 tests, success false) and still printed PASS.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const APP = join(__dirname, '..', '..');
const sh = readFileSync(join(APP, 'tools', 'audit', 'v3_1', 'lib', 'determinism.sh'), 'utf8');
describe('audit phase 06 double run', () => {
  const candidates = [...sh.matchAll(/^\s+"\$\{repo_dir\}\/([^"]+)"$/gm)].map((m) => m[1]).filter((p) => /\.test\.ts$|\.mjs$/.test(p));
  it('names only existing, vitest-collected test files (under tests/, *.test.ts)', () => {
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) { expect(existsSync(join(APP, c)), c).toBe(true); expect(c, c).toMatch(/^tests\/.+\.test\.ts$/); }
  });
  // The real shell function (tools/audit/v3_1/lib/determinism.sh `_ft_p06_double_run`) is run with a stand-in `npx` that answers like vitest with the JSON reporter and saves the two artifact hashes.
  const H64 = 'a'.repeat(64), H64B = 'b'.repeat(64);
  function runFn(mode: string): { status: number | null; out: string } {
    const dir = mkdtempSync(join(tmpdir(), 'ft-p06-')); const bin = join(dir, 'bin'); mkdirSync(bin); const e = join(dir, 'E'); mkdirSync(e);
    writeFileSync(join(bin, 'npx'), `#!/bin/bash
n=$(cat "$FAKE_DIR/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$FAKE_DIR/count"
ok='{"numTotalTests":1,"numPassedTests":1,"numFailedTests":0,"numPendingTests":0,"numTodoTests":0,"success":true,"startTime":'$n'}'
zip=${H64}; pdf=${H64}
case "$FAKE_MODE" in
  zero) ok='{"numTotalTests":0,"numPassedTests":0,"numFailedTests":0,"numPendingTests":0,"numTodoTests":0,"success":false}';;
  empty) ok='';;
  skipped) ok='{"numTotalTests":1,"numPassedTests":0,"numFailedTests":0,"numPendingTests":1,"numTodoTests":0,"success":true}';;
  second-failed) [ "$n" = 2 ] && ok='{"numTotalTests":1,"numPassedTests":0,"numFailedTests":1,"numPendingTests":0,"numTodoTests":0,"success":false}';;
  zip-differs) [ "$n" = 2 ] && zip=${H64B};;
  pdf-differs) [ "$n" = 2 ] && pdf=${H64B};;
  no-hash) zip=;;
  short-hash) pdf=abc123;;
esac
[ -n "$FT_PHASE06_HASH_FILE" ] && [ "$FAKE_MODE" != no-file ] && printf 'ZIP=%s\nPDF=%s\n' "$zip" "$pdf" > "$FT_PHASE06_HASH_FILE"
printf '%s' "$ok"
`.replace(/\$\{H64\}/g, H64).replace(/\$\{H64B\}/g, H64B), { mode: 0o755 });
    const r = spawnSync('bash', ['-c', `export E="${e}"; source "${join(APP, 'tools/audit/v3_1/lib/common.sh')}"; source "${join(APP, 'tools/audit/v3_1/lib/determinism.sh')}"; _ft_p06_double_run "${dir}" "tests/x.test.ts" "${e}"`], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: dir, FAKE_MODE: mode } });
    rmSync(dir, { recursive: true, force: true }); return { status: r.status, out: r.stdout + r.stderr };
  }
  it('two equal real runs are green', () => { const r = runFn('good'); expect(r.status, r.out).toBe(0); expect(r.out).toContain('Run 1 ZIP sha256'); expect(r.out).toContain('Run 2 PDF sha256'); });
  for (const [mode, why] of [['zero', 'a run with 0 tests'], ['empty', 'empty output'], ['skipped', 'only a skipped test'], ['second-failed', 'the second run failed'], ['zip-differs', 'different ZIP hashes'], ['pdf-differs', 'different PDF hashes'], ['no-hash', 'a missing hash'], ['short-hash', 'a hash that is not 64 hex'], ['no-file', 'no hash file at all']] as const)
    it(`RED: ${why}`, () => { const r = runFn(mode); expect(r.status, r.out).not.toBe(0); expect(r.out).toMatch(/FAIL/); });
  it('NEGATIVE: the former candidate (a .mjs script) really reports 0 tests under vitest, so the old check had nothing to compare', () => {
    const r = spawnSync('npx', ['vitest', 'run', '--reporter=json', 'src/milestone1/__tests__/run_export_full_pack_test.mjs'], { cwd: APP, encoding: 'utf8', timeout: 60000 });
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')) || '{}');
    expect(j.numTotalTests ?? 0).toBe(0); expect(j.success).not.toBe(true);
  }, 70000);
});
