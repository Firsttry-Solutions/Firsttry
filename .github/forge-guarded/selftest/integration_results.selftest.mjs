// Deploy and install refuse a commit without BOTH guard integration results (workflow file, job, exact commit, 31 tests, 0 skipped). Negatives use the production evaluator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateIntegrationResults, WORKFLOW_PATH } from '../integration_results_gate.mjs';

const S = 'a'.repeat(40), O = 'b'.repeat(40);
const TAP = '2026-12-30T00:00:00.0000000Z tap_gate=PASS tests=31 skipped=0\n';
const CAND = (c = S) => `${TAP}2026-12-30T00:00:01.0000000Z candidate_gate=PASS commit=${c} tree=${'c'.repeat(40)} manifest=${'d'.repeat(64)} buildDigest=${'e'.repeat(64)}\n`;
const job = (name, o = {}) => ({ id: name === 'integration' ? 1 : 2, name, status: 'completed', conclusion: 'success', head_sha: S, steps: [{ name: 'x', conclusion: 'success' }], ...o });
const run = (o = {}) => ({ id: 10, run_attempt: 1, path: WORKFLOW_PATH, head_sha: S, status: 'completed', conclusion: 'success', ...o });
const good = (o = {}) => ({ runs: [run()], jobsOf: () => [job('integration'), job('integration-candidate')], logOf: (j) => (j.name === 'integration' ? TAP : CAND()), ...o });
const why = (o, sha = S) => evaluateIntegrationResults(sha, o).join('\n');

test('both jobs green for the exact commit, 31 tests, 0 skipped, candidate gate for that commit: accepted', () => assert.deepEqual(evaluateIntegrationResults(S, good()), []));
test('RED: no run for the commit (also a run for another commit, another workflow file, a path that only ends the same)', () => {
  assert.match(why(good({ runs: [] })), /both results are missing/);
  assert.match(why(good({ runs: [run({ head_sha: O })] })), /both results are missing/);
  assert.match(why(good({ runs: [run({ path: '.github/workflows/ci-core.yml' })] })), /both results are missing/);
  assert.match(why(good({ runs: [run({ path: 'x/' + WORKFLOW_PATH })] })), /both results are missing/);
});
test('RED: the commit is not 40-hex', () => { for (const c of ['', 'abc', 'A'.repeat(40), S + '0']) assert.match(why(good(), c), /40-hex/); });
test('RED: one job missing, or duplicated (each of the two results is mandatory)', () => {
  assert.match(why(good({ jobsOf: () => [job('integration')] })), /integration-candidate: 0 results/);
  assert.match(why(good({ jobsOf: () => [job('integration-candidate')] })), /job integration: 0 results/);
  assert.match(why(good({ jobsOf: () => [job('integration'), job('integration'), job('integration-candidate')] })), /integration: 2 results/);
});
test('RED: a job failed, was cancelled, skipped or is still running; a skipped or cancelled step', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', null, 'neutral']) assert.match(why(good({ jobsOf: () => [job('integration', { conclusion }), job('integration-candidate')] })), /not completed\/success/, String(conclusion));
  assert.match(why(good({ jobsOf: () => [job('integration'), job('integration-candidate', { status: 'in_progress', conclusion: null })] })), /not completed\/success/);
  assert.match(why(good({ jobsOf: () => [job('integration', { steps: [{ name: 'Run the integration selftests', conclusion: 'skipped' }] }), job('integration-candidate')] })), /step "Run the integration selftests" is skipped/);
});
test('RED: the run itself did not succeed; the LATEST run decides (an earlier green run does not hide a later red one)', () => {
  assert.match(why(good({ runs: [run({ conclusion: 'failure' })] })), /not completed\/success/);
  assert.match(why(good({ runs: [run({ id: 10 }), run({ id: 11, conclusion: 'failure' })] })), /latest run 11/);
  assert.deepEqual(evaluateIntegrationResults(S, good({ runs: [run({ id: 10, conclusion: 'failure' }), run({ id: 11 })] })), []);
});
test('RED: the log does not show all 31 tests with 0 skipped (30 tests, 2 skipped, no line, a line printed inside other text)', () => {
  for (const log of ['', 'tap_gate=PASS tests=30 skipped=0\n', 'tap_gate=PASS tests=31 skipped=2\n', 'tap_gate=PASS tests=31\n', 'tap_gate=FAIL 1 skipped\n', 'echo tap_gate=PASS tests=31 skipped=0 done\n', 'tap_gate=PASS tests=311 skipped=0\n'])
    assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? log : CAND()) })), /job integration: the log does not show tap_gate=PASS/, JSON.stringify(log));
  assert.match(why(good({ logOf: (j) => (j.name === 'integration-candidate' ? 'tap_gate=PASS tests=30 skipped=0\n' : TAP) })), /job integration-candidate: the log does not show tap_gate=PASS/);
});
test('RED: the candidate job did not gate THIS commit (another commit, historical candidate, missing line)', () => {
  assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? TAP : CAND(O)) })), /candidate_gate=PASS for commit/);
  assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? TAP : CAND('89d1026a69f7f82c545f55cb76c55cbfa4a20b01')) })), /candidate_gate=PASS for commit/);
  assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? TAP : TAP) })), /candidate_gate=PASS for commit/);
  assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? TAP : `candidate_gate=PASS commit=${S}x tree=1\n${TAP}`) })), /candidate_gate=PASS for commit/);
});
test('RED: jobs that belong to another commit are not results for this one', () => {
  assert.match(why(good({ jobsOf: () => [job('integration', { head_sha: O }), job('integration-candidate', { head_sha: O })] })), /0 results/);
});
const text = (n) => readFileSync(new URL(`../../workflows/${n}`, import.meta.url), 'utf8');
// the verify job = from "  verify:" to the next top-level job ("  build:" / "  <name>:" at two-space indent)
const verifyJob = (n) => { const t = text(n); const a = t.indexOf('\n  verify:\n'); const m = /\n  [a-z-]+:\n/g; m.lastIndex = a + 12; const b = m.exec(t); return t.slice(a, b ? b.index : t.length); };
test('wiring: deploy and install run the gate in the verify job (no environment, no secrets), before anything is consumed and before the approval step, with actions: read', () => {
  for (const n of ['forge-guarded-staging-deploy.yml', 'forge-guarded-staging-install.yml']) {
    const v = verifyJob(n);
    assert.match(v, /\n    permissions:\n      contents: read\n      actions: read\n/, n); assert.doesNotMatch(v, /\n    environment:|secrets\./, n);
    const gate = v.indexOf('integration_results_gate.mjs'), appr = v.indexOf('id: vc'), valid = v.indexOf('id: v\n');
    assert.ok(valid > 0 && gate > valid && gate < appr, `${n}: validation ${valid}, gate ${gate}, approval verification ${appr}`);
    const step = v.slice(v.lastIndexOf('      - name:', gate), v.indexOf('      - name:', gate));
    assert.match(step, /GH_TOKEN: \$\{\{ github\.token \}\}/); assert.doesNotMatch(step, /continue-on-error|\n        if:/, n);
    // the downstream jobs wait for verify, so nothing starts without the gate
    const t = text(n); for (const j of ['build', 'claim', 'deploy', 'install', 'receipt']) { const k = t.indexOf(`\n  ${j}:\n`); if (k >= 0) assert.match(t.slice(k, k + 900), /needs:.*(verify|build|claim)/s, `${n} ${j}`); }
  }
});
test('wiring: the two jobs the gate demands exist in the integration workflow under exactly those names, and the two gates print the lines it reads', () => {
  const t = text('forge-guarded-integration-selftests.yml'); assert.match(t, /\n  integration:\n/); assert.match(t, /\n  integration-candidate:\n/);
  assert.match(readFileSync(new URL('../tap_gate.mjs', import.meta.url), 'utf8'), /tap_gate=PASS tests=\$\{expected\} skipped=0/);
  assert.match(readFileSync(new URL('../candidate_gate.mjs', import.meta.url), 'utf8'), /candidate_gate=PASS commit=\$\{ev\.start\.commit\} /);
});
