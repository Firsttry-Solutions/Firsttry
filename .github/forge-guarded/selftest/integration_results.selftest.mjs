// Deploy and install refuse a commit without BOTH guard integration results (workflow file, job, exact commit, 31 tests, 0 skipped). Negatives use the production evaluator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateIntegrationResults, statusFromGit, WORKFLOW_PATH } from '../integration_results_gate.mjs';
import { gateWiringProblems } from '../integration_gate_wiring.mjs';

const S = 'a'.repeat(40), O = 'b'.repeat(40);
const TAP = '2026-12-30T00:00:00.0000000Z tap_gate=PASS tests=31 skipped=0\n';
const CAND = (c = S) => `${TAP}2026-12-30T00:00:01.0000000Z candidate_gate=PASS commit=${c} tree=${'c'.repeat(40)} manifest=${'d'.repeat(64)} buildDigest=${'e'.repeat(64)}\n`;
const job = (name, o = {}) => ({ id: name === 'integration' ? 1 : 2, name, status: 'completed', conclusion: 'success', head_sha: S, steps: [{ name: 'x', conclusion: 'success' }], ...o });
const REPO = 'firsttry-solutions/firsttry';
const run = (o = {}) => ({ id: 10, run_attempt: 1, path: WORKFLOW_PATH, head_sha: S, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'main', head_repository: { full_name: REPO }, ...o });
const good = (o = {}) => ({ repo: REPO, ancestry: 'ahead', runs: [run()], jobsOf: () => [job('integration'), job('integration-candidate')], logOf: (j) => (j.name === 'integration' ? TAP : CAND()), ...o });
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

// ---- review corrections (E4) ----
test('RED: only a push run on main of THIS repository counts, and it is filtered before the latest is chosen', () => {
  for (const [k, v] of [['event', 'pull_request'], ['event', 'workflow_dispatch'], ['head_branch', 'feature'], ['head_repository', { full_name: 'someone/firsttry' }], ['head_repository', null]]) assert.match(why(good({ runs: [run({ [k]: v })] })), /both results are missing/, `${k}=${JSON.stringify(v)}`);
  // a newer green pull request run, a newer green fork run and a newer manual run do not hide a red run on main
  const red = run({ id: 10, conclusion: 'failure' });
  for (const hide of [run({ id: 11, event: 'pull_request' }), run({ id: 12, head_repository: { full_name: 'fork/firsttry' } }), run({ id: 13, event: 'workflow_dispatch' }), run({ id: 14, head_branch: 'other' })]) assert.match(why(good({ runs: [red, hide] })), /latest run 10 .*failure/, JSON.stringify(hide));
  assert.match(why({ ...good(), repo: '' }), /not named/);
});
test('RED: a commit that is not in main history is refused (statuses ahead and identical only)', () => {
  for (const st of ['behind', 'diverged', '', undefined, null]) assert.match(why(good({ ancestry: st })), /not in main's history/, String(st));
  for (const st of ['ahead', 'identical']) assert.deepEqual(evaluateIntegrationResults(S, good({ ancestry: st })), []);
});
test('ancestry from a REAL small git repository: ancestor of main, main itself, a commit only on a side branch, a descendant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ft-anc-')); const git = (a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']); const c = (m) => { writeFileSync(join(dir, 'f'), m); git(['add', '-A']); git(['commit', '-qm', m]); return git(['rev-parse', 'HEAD']).trim(); };
  const c1 = c('one'); const c2 = c('two'); git(['checkout', '-qb', 'side', c1]); const side = c('side-only (its own weakened workflow)'); git(['checkout', '-q', 'main']);
  const ex = (a) => git(a);
  assert.equal(statusFromGit(ex, c1), 'ahead'); assert.equal(statusFromGit(ex, c2), 'identical'); assert.equal(statusFromGit(ex, side), 'diverged');
  git(['update-ref', 'refs/heads/main', c1]); assert.equal(statusFromGit(ex, side), 'behind'); git(['update-ref', 'refs/heads/main', side]); assert.equal(statusFromGit(ex, c1), 'ahead'); git(['update-ref', 'refs/heads/main', c1]); assert.equal(statusFromGit(ex, c2), 'behind');
  // the evaluator, fed with the real relation, accepts main history and refuses the side commit
  git(['update-ref', 'refs/heads/main', c2]);
  const okRes = (sha, anc) => evaluateIntegrationResults(sha, { ...good({ ancestry: anc }), runs: [run({ head_sha: sha })], jobsOf: () => [job('integration', { head_sha: sha }), job('integration-candidate', { head_sha: sha })], logOf: (j) => (j.name === 'integration' ? TAP : CAND(sha)) });
  assert.deepEqual(okRes(c1, statusFromGit(ex, c1)), []); assert.match(okRes(side, statusFromGit(ex, side)).join('\n'), /not in main's history/);
});
test('RED: the log lines: candidate line at the start of its line and exactly once; any FAIL line; a job with no steps', () => {
  const cand = (log) => why(good({ logOf: (j) => (j.name === 'integration' ? TAP : log) }));
  assert.match(cand(`${TAP}x candidate_gate=PASS commit=${S} tree=1\n`), /exactly once at the start of a line/);          // not at the start of the line
  assert.match(cand(`${CAND()}${CAND()}`), /exactly once/);                                                                // twice
  assert.match(cand(`${TAP}echo "candidate_gate=PASS commit=${S} "\n`), /exactly once/);
  assert.match(cand(`${CAND()}candidate_gate=FAIL commit=${S}\n`), /failed gate line/); assert.match(cand(`${CAND()}2026-12-30T00:00:02Z tap_gate=FAIL 1 skipped\n`), /failed gate line/);
  assert.match(why(good({ logOf: (j) => (j.name === 'integration' ? `${TAP}tap_gate=FAIL 3 failed\n` : CAND()) })), /failed gate line/);
  for (const steps of [[], undefined]) assert.match(why(good({ jobsOf: () => [job('integration', { steps }), job('integration-candidate')] })), /no steps are listed/);
  assert.deepEqual(evaluateIntegrationResults(S, good()), []);
});
// ---- wiring: the whole gate step and the job keys, in both workflows ----
const flows = ['forge-guarded-staging-deploy.yml', 'forge-guarded-staging-install.yml'];
test('wiring: both real workflows are exactly as reviewed', () => { for (const n of flows) assert.deepEqual(gateWiringProblems(text(n), n), []); });
test('RED wiring: each of "|| true", set +e, GITHUB_SHA for the candidate, continue-on-error on the step or the job, an if:, an added key turns the check red', () => {
  const STEP_RUN = 'node "$RUNNER_TEMP/val/.github/forge-guarded/integration_results_gate.mjs" "$CANDIDATE"';
  const muts = {
    'or-true': (t) => t.replace(STEP_RUN, STEP_RUN + ' || true'),
    'set +e': (t) => t.replace('set -euo pipefail\n          CANDIDATE=', 'set +e\n          CANDIDATE='),
    'GITHUB_SHA': (t) => t.replace('CANDIDATE="$(node -p "require(\'$RUNNER_TEMP/request.validated.json\').candidate_sha")"', 'CANDIDATE="$GITHUB_SHA"'),
    'step continue-on-error': (t) => t.replace('        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          CANDIDATE=', '        continue-on-error: true\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          CANDIDATE='),
    'step if': (t) => t.replace('        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          CANDIDATE=', "        if: always()\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          CANDIDATE="),
    'job continue-on-error': (t) => t.replace('\n  verify:\n', '\n  verify:\n    continue-on-error: true\n'),
    'job environment': (t) => t.replace('\n  verify:\n', '\n  verify:\n    environment: staging\n'),
    'job strategy': (t) => t.replace('\n  verify:\n', '\n  verify:\n    strategy:\n      fail-fast: false\n'),
    'extra step key': (t) => t.replace('          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          CANDIDATE=', '          GH_TOKEN: ${{ github.token }}\n          EXTRA: 1\n        run: |\n          set -euo pipefail\n          CANDIDATE='),
    'gate removed': (t) => t.replace(STEP_RUN, 'true'),
    'a step before switches errors off': (t) => t.replace('      - name: Both guard integration results', '      - run: set +e\n      - name: Both guard integration results'),
  };
  for (const n of flows) for (const [k, f] of Object.entries(muts)) { const t = f(text(n)); assert.notEqual(t, text(n), `${n}: mutation ${k} changed nothing`); assert.ok(gateWiringProblems(t, n).length > 0, `${n}: mutation "${k}" is not red`); }
});
