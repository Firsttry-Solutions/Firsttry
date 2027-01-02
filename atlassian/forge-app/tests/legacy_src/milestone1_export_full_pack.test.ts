// Collected export-path test used by audit phase 06 (double run). It runs the milestone-1 export pack script (full TypeScript build, writes dist/, exports the same snapshot twice, compares ZIP and PDF hashes,
// checks the 11 required files) as ONE vitest test, so that a vitest run of this file reports 1 test that really ran, and a failing script fails it. The earlier phase-06 candidate was the .mjs script itself,
// which vitest does not collect (0 tests, success false), and the audit still printed PASS.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const APP = join(__dirname, '..', '..');
describe('export full pack (gates 6 + 7)', () => {
  it('run_export_full_pack_test.mjs exits 0 in under 60 seconds and reports both gates', () => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [join('src', 'milestone1', '__tests__', 'run_export_full_pack_test.mjs')], { cwd: APP, encoding: 'utf8', timeout: 100000 });
    const ms = Date.now() - t0;
    expect(r.status, (r.stdout + r.stderr).slice(-800)).toBe(0);
    expect(r.stdout).toContain('GATE 7 PASS: PDF hashes identical');
    // the two hashes are saved for the audit's double run (phase 06), which compares them between two runs
    const zip = /Export 2 ZIP SHA256: ([0-9a-f]{64})/.exec(r.stdout)?.[1], pdf = /PDF SHA256: ([0-9a-f]{64})/.exec(r.stdout)?.[1];
    expect(zip, 'the ZIP hash is printed (64 hex)').toMatch(/^[0-9a-f]{64}$/); expect(pdf, 'the PDF hash is printed (64 hex)').toMatch(/^[0-9a-f]{64}$/);
    if (process.env.FT_PHASE06_HASH_FILE) writeFileSync(process.env.FT_PHASE06_HASH_FILE, `ZIP=${zip}\nPDF=${pdf}\n`);
    expect(r.stdout).toContain('All 11 required files present');
    expect(ms, `took ${ms} ms`).toBeLessThan(60000);
  }, 110000);
});
