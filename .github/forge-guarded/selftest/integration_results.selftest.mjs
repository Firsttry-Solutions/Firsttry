// Deploy and install refuse a commit without BOTH guard integration results (workflow file, job, exact commit, 31 tests, 0 skipped). Negatives use the production evaluator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateIntegrationResults, statusFromGit, WORKFLOW_PATH } from '../integration_results_gate.mjs';
import { gateWiringProblems, gateStepLines, GATE_RUN_TEXT, GATE_STEP_NAME, isReviewedGateStep } from '../integration_gate_wiring.mjs';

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

// ---- the REAL gate process against recorded GitHub answers (fetch replaced by a preload; no network, no token value is real) ----
import { spawnSync } from 'node:child_process';
const GATE = join(import.meta.dirname, '..', 'integration_results_gate.mjs'), STUB = join(import.meta.dirname, 'fetch_stub.mjs');
const dir = mkdtempSync(join(tmpdir(), 'gate-cli-'));
const apiRoutes = (o = {}) => {
  const runs = o.runs ?? [run()]; const jobs = o.jobs ?? [job('integration'), job('integration-candidate')]; const logs = o.logs ?? { 1: TAP, 2: CAND() };
  return [
    ...(o.pre ?? []),
    { match: '^repos/[^/]+/[^/]+/actions/runs\\?', json: { workflow_runs: runs } },
    { match: '/compare/', json: { status: o.ancestry ?? 'ahead' } },
    { match: '/actions/runs/\\d+/jobs', json: { jobs } },
    { match: '/actions/jobs/1/logs', text: logs[1] }, { match: '/actions/jobs/2/logs', text: logs[2] },
  ];
};
function gate(routes, { sha = S, token = 'stub-token-not-real', repo = REPO } = {}) {
  const f = join(dir, 'r' + Math.random().toString(16).slice(2) + '.json'); writeFileSync(f, JSON.stringify({ routes }));
  const env = { PATH: process.env.PATH, FT_STUB_FILE: f, GITHUB_REPOSITORY: repo }; if (token) env.GH_TOKEN = token;
  const r = spawnSync(process.execPath, ['--import', STUB, GATE, sha], { encoding: 'utf8', env });
  return { code: r.status, out: r.stdout + r.stderr };
}
test('CLI POSITIVE: both jobs green for the exact commit, 31 tests, 0 skipped, candidate line for the commit, commit in main: PASS, exit 0', () => { const r = gate(apiRoutes()); assert.equal(r.code, 0, r.out); assert.match(r.out, /integration_results_gate=PASS commit=a{40}/); });
test('CLI NEGATIVE: wrong commit (runs exist only for another commit; candidate line names another commit)', () => {
  let r = gate(apiRoutes({ runs: [run({ head_sha: O })] })); assert.equal(r.code, 1); assert.match(r.out, /no push run/);
  r = gate(apiRoutes({ logs: { 1: TAP, 2: CAND(O) } })); assert.equal(r.code, 1); assert.match(r.out, /candidate_gate=PASS for commit/);
});
test('CLI NEGATIVE: missing checks (no run, no jobs, one job only, empty log)', () => {
  let r = gate(apiRoutes({ runs: [] })); assert.equal(r.code, 1);
  r = gate(apiRoutes({ jobs: [] })); assert.equal(r.code, 1); assert.match(r.out, /expected exactly 1/);
  r = gate(apiRoutes({ jobs: [job('integration')] })); assert.equal(r.code, 1); assert.match(r.out, /integration-candidate: 0 results/);
  r = gate(apiRoutes({ logs: { 1: '', 2: CAND() } })); assert.equal(r.code, 1); assert.match(r.out, /does not show tap_gate=PASS/);
});
test('CLI NEGATIVE: a failed job, a failed run, a gate line saying FAIL', () => {
  let r = gate(apiRoutes({ jobs: [job('integration', { conclusion: 'failure' }), job('integration-candidate')] })); assert.equal(r.code, 1); assert.match(r.out, /failure/);
  r = gate(apiRoutes({ runs: [run({ conclusion: 'failure' })] })); assert.equal(r.code, 1);
  r = gate(apiRoutes({ logs: { 1: TAP + 'tap_gate=FAIL tests=30\n', 2: CAND() } })); assert.equal(r.code, 1); assert.match(r.out, /failed gate line/);
});
test('CLI NEGATIVE: cancellation and skips (a cancelled run or job, a skipped or cancelled step, tests reported skipped)', () => {
  let r = gate(apiRoutes({ runs: [run({ conclusion: 'cancelled' })] })); assert.equal(r.code, 1); assert.match(r.out, /cancelled/);
  r = gate(apiRoutes({ jobs: [job('integration', { conclusion: 'cancelled' }), job('integration-candidate')] })); assert.equal(r.code, 1);
  r = gate(apiRoutes({ jobs: [job('integration', { steps: [{ name: 'Run the integration selftests', conclusion: 'skipped' }] }), job('integration-candidate')] })); assert.equal(r.code, 1); assert.match(r.out, /is skipped/);
  r = gate(apiRoutes({ logs: { 1: '2026-12-30T00:00:00.0000000Z tap_gate=PASS tests=31 skipped=2\n', 2: CAND() } })); assert.equal(r.code, 1);
});
test('CLI NEGATIVE: authentication failure and API failure each stop the gate (never a pass): no token, 401, 403, 404, 500, a network error, a broken body', () => {
  let r = gate(apiRoutes(), { token: '' }); assert.equal(r.code, 1); assert.match(r.out, /needs a 40-hex commit, GITHUB_REPOSITORY and GH_TOKEN/);
  for (const status of [401, 403, 404, 500, 502]) { r = gate([{ match: '.', status, json: { message: 'x' } }]); assert.equal(r.code, 1, String(status)); assert.match(r.out, new RegExp('cannot read the results: .*-> ' + status)); }
  r = gate([{ match: '.', fail: true }]); assert.equal(r.code, 1); assert.match(r.out, /cannot read the results/);
  r = gate([{ match: '.', text: '<html>not json</html>' }]); assert.equal(r.code, 1); assert.match(r.out, /cannot read the results/);
  r = gate(apiRoutes({ pre: [{ match: '/actions/jobs/2/logs', status: 500, text: 'x' }] })); assert.equal(r.code, 1);   // the logs of one job unreadable
});
test('CLI NEGATIVE: a commit that is not in main history, a non-40-hex argument, another repository', () => {
  let r = gate(apiRoutes({ ancestry: 'diverged' })); assert.equal(r.code, 1); assert.match(r.out, /not in main|main history|ancestor/i);
  r = gate(apiRoutes(), { sha: 'abc' }); assert.equal(r.code, 1);
  r = gate(apiRoutes({ runs: [run({ head_repository: { full_name: 'someone/else' } })] })); assert.equal(r.code, 1);
});
test('CLI: pagination is followed and only the five-page window is read (a green run on page 2 counts; the LATEST run decides)', () => {
  const many = Array.from({ length: 100 }, (_, i) => run({ id: 100 + i, path: 'other.yml' }));
  const r = gate(apiRoutes({ runs: [...many, run({ id: 300 })] })); assert.equal(r.code, 0, r.out);
  const red = gate(apiRoutes({ runs: [run({ id: 10 }), run({ id: 11, conclusion: 'failure' })] })); assert.equal(red.code, 1);
});

// ---- the REAL workflow step: its own shell text, taken from each real workflow file, run by bash the way the runner runs it (-e, pipefail), against recorded answers; the NEXT step must never be reached on a refusal ----
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
function runRealStep(wfName, routes, { token = 'stub-token-not-real', mutateText } = {}) {
  const wt = mutateText ? mutateText(text(wfName)) : text(wfName); const lines = gateStepLines(wt); assert.ok(lines, `${wfName}: no single gate step`);
  const i = lines.indexOf('        run: |'); assert.ok(i > 0, `${wfName}: gate step has no run block`);
  const runText = lines.slice(i + 1).map((l) => l.slice(10)).join('\n') + '\n';
  const tmp = mkdtempSync(join(dir, 'step-')); mkdirSync(join(tmp, 'val/.github/forge-guarded'), { recursive: true });
  copyFileSync(GATE, join(tmp, 'val/.github/forge-guarded/integration_results_gate.mjs'));
  writeFileSync(join(tmp, 'request.validated.json'), JSON.stringify({ candidate_sha: S })); const f = join(tmp, 'routes.json'); writeFileSync(f, JSON.stringify({ routes }));
  const env = { PATH: process.env.PATH, RUNNER_TEMP: tmp, GITHUB_REPOSITORY: REPO, FT_STUB_FILE: f, NODE_OPTIONS: `--import ${STUB}` }; if (token) env.GH_TOKEN = token; // GH_TOKEN stands for ${{ github.token }}
  const r = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runText], { encoding: 'utf8', env });
  // the runner starts the next step only if this one succeeded (no if:, no continue-on-error: both are refused by the wiring check)
  const nextMarker = join(tmp, 'next-step-reached'); if (r.status === 0) writeFileSync(nextMarker, 'x');
  return { code: r.status, out: r.stdout + r.stderr, nextReached: existsSync(nextMarker) };
}
for (const wf of flows) {
  test(`REAL STEP (${wf}): its text is the reviewed text; success lets the next step run`, () => {
    const lines = gateStepLines(text(wf)); assert.equal(lines[0], `      - name: ${GATE_STEP_NAME}`);
    assert.equal(lines.slice(lines.indexOf('        run: |') + 1).map((l) => l.slice(10)).join('\n') + '\n', GATE_RUN_TEXT);
    const r = runRealStep(wf, apiRoutes()); assert.equal(r.code, 0, r.out); assert.match(r.out, /integration_results_gate=PASS commit=a{40}/); assert.equal(r.nextReached, true);
  });
  const refusals = {
    'wrong commit': apiRoutes({ runs: [run({ head_sha: O })] }),
    'missing checks (no run)': apiRoutes({ runs: [] }),
    'missing checks (one job)': apiRoutes({ jobs: [job('integration')] }),
    'failed job': apiRoutes({ jobs: [job('integration', { conclusion: 'failure' }), job('integration-candidate')] }),
    'failed run': apiRoutes({ runs: [run({ conclusion: 'failure' })] }),
    'cancelled run': apiRoutes({ runs: [run({ conclusion: 'cancelled' })] }),
    'cancelled job': apiRoutes({ jobs: [job('integration', { conclusion: 'cancelled' }), job('integration-candidate')] }),
    'skipped step': apiRoutes({ jobs: [job('integration', { steps: [{ name: 'Run the integration selftests', conclusion: 'skipped' }] }), job('integration-candidate')] }),
    'skipped tests': apiRoutes({ logs: { 1: '2026-12-30T00:00:00.0000000Z tap_gate=PASS tests=31 skipped=2\n', 2: CAND() } }),
    'commit not in main': apiRoutes({ ancestry: 'diverged' }),
    'API 401': [{ match: '.', status: 401, json: { message: 'Bad credentials' } }],
    'API 403': [{ match: '.', status: 403, json: { message: 'forbidden' } }],
    'API 500': [{ match: '.', status: 500, json: { message: 'x' } }],
    'network failure': [{ match: '.', fail: true }],
  };
  for (const [k, routes] of Object.entries(refusals)) test(`REAL STEP (${wf}) REFUSES: ${k}; the next step is never reached`, () => { const r = runRealStep(wf, routes); assert.notEqual(r.code, 0, r.out); assert.equal(r.nextReached, false); });
  test(`REAL STEP (${wf}) REFUSES: no token (authentication failure); the next step is never reached`, () => { const r = runRealStep(wf, apiRoutes(), { token: '' }); assert.notEqual(r.code, 0, r.out); assert.equal(r.nextReached, false); });
  test(`REAL STEP (${wf}): a step changed to hide a refusal is caught by the wiring check AND by running it (mutants)`, () => {
    const muts = { 'or true': (t) => t.replace('"$CANDIDATE"\n', '"$CANDIDATE" || true\n'), 'set +e': (t) => t.replace('set -euo pipefail\n          CANDIDATE=', 'set +e\n          CANDIDATE='), 'gate removed': (t) => t.replace('node "$RUNNER_TEMP/val/.github/forge-guarded/integration_results_gate.mjs" "$CANDIDATE"', 'true').replace(/integration_results_gate\.mjs/g, 'x') };
    for (const [m, f] of Object.entries(muts)) { const t = f(text(wf)); assert.notEqual(t, text(wf), m); assert.ok(gateWiringProblems(t, wf).length > 0, `${wf}: ${m} not red in wiring`); }
    // "|| true" hides a refusal when executed (the next step runs): that is exactly why the whole-step comparison exists and why it is red above; the unmutated step never lets it through
    const hidden = runRealStep(wf, apiRoutes({ runs: [] }), { mutateText: muts['or true'] }); assert.equal(hidden.nextReached, true, 'the "|| true" mutant lets the next step run on a refusal');
    assert.equal(runRealStep(wf, apiRoutes({ runs: [] })).nextReached, false);
  });
}
test('a SECOND COPY of the gate step in another job (build, claim, deploy) or in the verify job turns the wiring red; so does a copy that is not the reviewed step', () => {
  for (const wf of flows) {
    const t = text(wf); const lines = gateStepLines(t); const step = lines.join('\n'); assert.equal(gateWiringProblems(t, wf).length, 0);
    for (const job of [...t.matchAll(/^  ([a-z][a-z-]*):\n/gm)].map((m) => m[1]).filter((j) => !['on', 'permissions', 'env', 'jobs', 'defaults', 'concurrency'].includes(j))) {
      const at = t.indexOf(`\n  ${job}:\n`); const stepsAt = t.indexOf('\n    steps:\n', at); if (stepsAt < 0) continue;
      const withCopy = t.slice(0, stepsAt + '\n    steps:\n'.length) + step + '\n' + t.slice(stepsAt + '\n    steps:\n'.length);
      assert.ok(gateWiringProblems(withCopy, wf).length > 0, `${wf}: a copy in job ${job} is not red`);
    }
  }
});
test('the replay helper leaves out ONLY the reviewed step of the verify job: another job, another name, another body or an extra env key is never left out', () => {
  assert.equal(isReviewedGateStep('verify', GATE_STEP_NAME, GATE_RUN_TEXT, { GH_TOKEN: '${{ github.token }}' }), true);
  assert.equal(isReviewedGateStep('build', GATE_STEP_NAME, GATE_RUN_TEXT, { GH_TOKEN: '${{ github.token }}' }), false);
  assert.equal(isReviewedGateStep('verify', 'Another name', GATE_RUN_TEXT, { GH_TOKEN: '${{ github.token }}' }), false);
  assert.equal(isReviewedGateStep('verify', GATE_STEP_NAME, GATE_RUN_TEXT + 'echo hi\n', { GH_TOKEN: '${{ github.token }}' }), false);
  assert.equal(isReviewedGateStep('verify', GATE_STEP_NAME, GATE_RUN_TEXT.replace('pipefail', 'pipefail || true'), { GH_TOKEN: '${{ github.token }}' }), false);
  assert.equal(isReviewedGateStep('verify', GATE_STEP_NAME, GATE_RUN_TEXT, { GH_TOKEN: '${{ github.token }}', X: '1' }), false);
  assert.equal(isReviewedGateStep('verify', GATE_STEP_NAME, GATE_RUN_TEXT, { GH_TOKEN: 'x' }), false);
});
