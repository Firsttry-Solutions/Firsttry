// Six of the seven milestone-1 proof scripts live under src/milestone1/__tests__ as plain node scripts and were collected by no command. They are run here, one test each (the seventh, run_export_full_pack_test, runs once in milestone1_export_full_pack.test.ts, which audit phase 06 runs twice); a script that exits non-zero fails its test.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
const APP = join(__dirname, '..', '..');
const SCRIPTS = ['run_access_determinism_test', 'run_dependency_graph_stability_test', 'run_no_jira_mutation_scan', 'run_no_webtrigger_scan', 'run_privilege_context_test', 'run_roa_eligibility_proof'];
// run once in its own wrapper (tests/legacy_src/milestone1_export_full_pack.test.ts); not run a second time here
const RUN_IN_OWN_WRAPPER = ['run_export_full_pack_test'];
describe('milestone 1 proof scripts', () => {
  it('the script that runs in its own wrapper has that wrapper', () => { for (const s of RUN_IN_OWN_WRAPPER) expect(existsSync(join(APP, 'tests', 'legacy_src', 'milestone1_export_full_pack.test.ts')), s).toBe(true); });
  for (const s of SCRIPTS) it(`${s}.mjs exits 0`, () => {
    const r = spawnSync(process.execPath, [join('src', 'milestone1', '__tests__', `${s}.mjs`)], { cwd: APP, encoding: 'utf8', timeout: 60000 });
    expect(r.status, (r.stdout + r.stderr).slice(-600)).toBe(0);
  }, 70000);
});
