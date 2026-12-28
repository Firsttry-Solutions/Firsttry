// End-to-end matrix over the REAL EXECUTE and Post-install steps of the install workflow, run under Actions' shell flags (`bash -e`) with a controlled
// substitute for `forge` (no network, no real installation). Covers non-zero exits, timeouts/cancellation, missing and malformed responses,
// delayed installation visibility, intervening deployments and outcome accuracy. Used by the no-secret CI job on a GitHub-hosted runner as well.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, chmodSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OUTCOMES, evaluateDeployments } from '../install_lib.mjs';

const Y = readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8');
const FG = new URL('..', import.meta.url).pathname;
const FIX = JSON.parse(readFileSync(new URL('./fixtures/cli_16.2.0.json', import.meta.url), 'utf8'));
const fx = (k) => FIX[k].stdout;
const stepScript = (name, next) => { const s = Y.indexOf(name), e = next ? Y.indexOf(next, s) : Y.indexOf('\n    outputs:', s); assert.ok(s > 0 && e > s, name); const b = Y.slice(s, e); return b.slice(b.indexOf('run: |\n') + 7).split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n'); };
const EXEC = stepScript('- name: EXECUTE the single fresh install', '\n      - name: Post-install verification');
const POST = stepScript('- name: Post-install verification');
const WIN = { startMs: Date.parse('2026-12-25T14:00:00Z'), endMs: Date.parse('2026-12-25T14:08:00Z') };
const FP = evaluateDeployments(fx('deploy_list_one'), 0, WIN).fingerprint;
const ENV0 = { SITE: 'one-atlas-y8y2x.atlassian.net', INSTALL_MAJOR: '3', DEV_APP_ID: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', FORGE_EMAIL: 'owner@example.invalid', FORGE_API_TOKEN: 'SECRET-TOKEN-VALUE' };

// c: { install: bash body for `forge install`, installs: [stdout, rc], deploys: [stdout, rc], attempt: github attempt, skipExec, killExec }
function run(c) {
  const d = mkdtempSync(join(tmpdir(), 'ft-mx-')); const T = join(d, 'tmp'), bin = join(d, 'bin'), V = join(T, 'val/.github');
  mkdirSync(join(T, 'ws'), { recursive: true }); mkdirSync(V, { recursive: true }); mkdirSync(bin);
  cpSync(FG, join(V, 'forge-guarded'), { recursive: true, filter: (p) => !p.includes('/selftest') });
  writeFileSync(join(T, 'run_window.json'), JSON.stringify(WIN)); writeFileSync(join(T, 'want_version'), '3.0.0\n'); writeFileSync(join(T, 'deploy_fp_pre.txt'), FP);
  const w = (f, s) => writeFileSync(join(d, f), s);
  w('installs.out', c.installs?.[0] ?? ''); w('deploys.out', c.deploys?.[0] ?? '');
  writeFileSync(join(bin, 'forge'), `#!/bin/bash
if [[ "$1" == install && "$2" == list ]]; then cat "${d}/installs.out"; exit ${c.installs?.[1] ?? 1}; fi
if [[ "$1" == deploy && "$2" == list ]]; then cat "${d}/deploys.out"; exit ${c.deploys?.[1] ?? 1}; fi
if [[ "$1" == install ]]; then ${c.install ?? 'exit 0'}; fi
exit 99\n`); chmodSync(join(bin, 'forge'), 0o755);
  const summary = join(d, 'summary.txt'), gout = join(d, 'gh_output.txt'); writeFileSync(summary, ''); writeFileSync(gout, '');
  const env = { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: T, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: gout, GITHUB_RUN_ATTEMPT: String(c.attempt ?? 1), FP_EXPECT: join(T, 'deploy_fp_pre.txt'), RUN_WINDOW_FILE: join(T, 'run_window.json'), WANT_VERSION_FILE: join(T, 'want_version'), ...ENV0 };
  let ex = null;
  if (!c.skipExec) { w('exec.sh', EXEC); ex = spawnSync('bash', ['-e', join(d, 'exec.sh')], { encoding: 'utf8', env, timeout: c.killExec ? 1500 : 30000, killSignal: 'SIGKILL' }); }
  w('post.sh', POST); const po = spawnSync('bash', ['-e', join(d, 'post.sh')], { encoding: 'utf8', env });
  const outcome = /^outcome=(.+)$/m.exec(readFileSync(gout, 'utf8'))?.[1] ?? null;
  const text = (ex ? (ex.stdout || '') + (ex.stderr || '') : '') + (po.stdout || '') + (po.stderr || '') + readFileSync(summary, 'utf8');
  const r = { ex, po, outcome, text, code: /code=([A-Z_0-9]+)/.exec(po.stdout || '')?.[1] ?? null, rcFile: existsSync(join(T, 'install.rc')) ? readFileSync(join(T, 'install.rc'), 'utf8').trim() : null, errLeft: existsSync(join(T, 'install.err')) };
  rmSync(d, { recursive: true, force: true }); return r;
}
const GOOD = { installs: [fx('install_list_one'), 0], deploys: [fx('deploy_list_one'), 0] };
const EMPTY = { installs: [fx('install_list_empty'), 0], deploys: [fx('deploy_list_one'), 0] };
const REJ = 'echo "Error: [INSTALL_REJECTED] SECRET-TOKEN-VALUE owner@example.invalid" >&2; exit 1';

test('verified: exit 0, exactly one matching installation, unchanged deployment => the only success', () => {
  const r = run({ ...GOOD }); assert.equal(r.outcome, OUTCOMES.VERIFIED); assert.equal(r.po.status, 0); assert.equal(r.rcFile, '0');
});
test('non-zero exit with INSTALL_REJECTED and ONE empty readable inventory => UNKNOWN (ambiguous; a definitive FAILED needs a later confirming read, defect D2)', () => {
  const r = run({ ...EMPTY, install: REJ }); assert.equal(r.outcome, OUTCOMES.UNKNOWN); assert.notEqual(r.po.status, 0); assert.equal(r.rcFile, '1');
  assert.match(r.text, /FORGE_ERROR code=INSTALL_REJECTED/); assert.doesNotMatch(r.text.replace(/::add-mask::\S+/g, ''), /SECRET-TOKEN-VALUE|owner@example/);
});
test('non-zero exit without a definitive code, or with an unreadable inventory => UNKNOWN, never FAILED', () => {
  for (const c of [{ ...EMPTY, install: 'echo "boom" >&2; exit 2' }, { installs: ['', 1], deploys: [fx('deploy_list_one'), 0], install: REJ }, { installs: ['not json', 0], deploys: [fx('deploy_list_one'), 0], install: REJ }]) { const r = run(c); assert.equal(r.outcome, OUTCOMES.UNKNOWN); assert.notEqual(r.po.status, 0); }
});
test('non-zero exit but an installation is observed => INCOMPLETE (the install may have landed)', () => {
  const r = run({ ...GOOD, install: 'exit 1' }); assert.equal(r.outcome, OUTCOMES.INCOMPLETE);
});
test('timeout / cancellation mid-install (step killed, no exit code recorded) => UNKNOWN, or INCOMPLETE if an installation is visible', () => {
  const a = run({ ...EMPTY, install: 'exec sleep 30', killExec: true }); assert.equal(a.rcFile, null); assert.equal(a.outcome, OUTCOMES.UNKNOWN);
  const b = run({ ...GOOD, install: 'exec sleep 30', killExec: true }); assert.equal(b.outcome, OUTCOMES.INCOMPLETE);
});
test('cancelled before the install command was reached => NOT_ATTEMPTED (and never VERIFIED)', () => {
  const r = run({ ...EMPTY, skipExec: true }); assert.equal(r.outcome, OUTCOMES.NOT_ATTEMPTED);
});
test('missing, empty, malformed or failed post-install responses after exit 0 => UNKNOWN (never VERIFIED, never FAILED)', () => {
  for (const installs of [['', 0], ['not json', 0], ['{"x":1}', 0], [fx('install_list_missing_nodes'), 0], [fx('install_list_graphql_error'), 1], ['', 1]]) { const r = run({ installs, deploys: [fx('deploy_list_one'), 0] }); assert.equal(r.outcome, OUTCOMES.UNKNOWN, JSON.stringify(installs).slice(0, 40)); }
});
test('delayed installation visibility: exit 0 but the inventory is still empty => UNKNOWN (the owner reconciles later; not a failure)', () => {
  const r = run({ ...EMPTY }); assert.equal(r.outcome, OUTCOMES.UNKNOWN); assert.match(r.text, /EXIT_0_BUT_NO_INSTALLATION_OBSERVED/);
});
test('observed installation with unreadable or changed deployments, wrong site or two installations => INCOMPLETE', () => {
  for (const c of [{ installs: GOOD.installs, deploys: ['', 1] }, { installs: GOOD.installs, deploys: [fx('deploy_list_two'), 0] }, { installs: GOOD.installs, deploys: [fx('deploy_list_empty'), 0] }, { installs: [fx('install_list_two'), 0], deploys: GOOD.deploys }, { installs: [fx('install_list_host_unresolved'), 0], deploys: GOOD.deploys }]) { const r = run(c); assert.equal(r.outcome, OUTCOMES.INCOMPLETE, JSON.stringify(c).slice(0, 60)); }
});
test('a re-run (attempt 2+) never records a success or NOT_ATTEMPTED; the receipt expression maps an empty outcome to UNKNOWN', () => {
  const r = run({ ...GOOD, attempt: 2, skipExec: true }); assert.equal(r.outcome, OUTCOMES.UNKNOWN); assert.match(r.text, /RERUN_ATTEMPT_NOT_1/);
  const m = /RESULT: \$\{\{ (.+?) \}\}/.exec(Y); assert.ok(m, 'receipt RESULT expression present');
  const ev = (attempt, out) => { const github = { run_attempt: attempt }, needs = { install: { outputs: { outcome: out } } }; return Function('github', 'needs', `return ${m[1]};`)(github, needs); };
  assert.equal(ev(1, OUTCOMES.VERIFIED), OUTCOMES.VERIFIED); assert.equal(ev(1, ''), OUTCOMES.UNKNOWN); assert.equal(ev(2, OUTCOMES.VERIFIED), OUTCOMES.UNKNOWN); assert.equal(ev(1, undefined), OUTCOMES.UNKNOWN);
});
test('every case yields exactly one of the five outcomes and the unpublished stderr file is gone after the post step', () => {
  for (const c of [{ ...GOOD }, { ...EMPTY, install: REJ }, { ...EMPTY }, { ...EMPTY, skipExec: true }]) { const r = run(c); assert.ok(Object.values(OUTCOMES).includes(r.outcome)); assert.equal(r.errLeft, false); }
});
