/**
 * The F100 offline audit (tools/audit/v3_1) is credential-free: it must RUN (no unconditional refusal), and it must never perform a remote release operation.
 * Real execution of lib/runtime.sh (Phase 7) with a recording substitute `forge` on PATH; plus source-level negatives proving the deployment prohibition stays effective.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = new URL('../../../', import.meta.url).pathname;
const AUDIT = 'atlassian/forge-app/tools/audit/v3_1';
const REMOTE = /\bforge\b["']?\s+(deploy|install|build|login|tunnel|logout|variables|environments|webtrigger|create|register|eligibility|providers|storage|containers)\b/;
const FAKE_FORGE = (log) => `#!/usr/bin/env bash\necho "forge $*" >> "${log}"\ncase "$1" in lint) echo "You must be logged in to run forge lint (substitute CLI)"; exit 1;; *) echo "substitute forge refuses $1" >&2; exit 97;; esac\n`;
const phase7 = (extraEnv = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ft-audit-'));
  const E = join(dir, 'E'), repo = join(dir, 'repo'), bin = join(dir, 'bin'), log = join(dir, 'forge_calls.txt');
  for (const d of [E, repo, bin]) mkdirSync(d);
  writeFileSync(join(repo, 'package.json'), '{"name":"x","scripts":{}}');
  writeFileSync(join(bin, 'forge'), FAKE_FORGE(log)); chmodSync(join(bin, 'forge'), 0o755);
  writeFileSync(join(E, 'results.json'), '{"results":[]}');
  const script = `set -euo pipefail; source "${root}${AUDIT}/lib/common.sh"; source "${root}${AUDIT}/lib/runtime.sh"; run_runtime`;
  const r = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, E, REPO_DIR: repo, RESULTS_JSON: join(E, 'results.json'), SCORE_FILE: join(E, 'score.txt'), FT_SKIP_TESTS_IN_AUDIT: '1', ...extraEnv }, encoding: 'utf8' });
  return { r, E, calls: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [], read: (f) => (existsSync(join(E, f)) ? readFileSync(join(E, f), 'utf8') : null) };
};
test('Phase 7 executes (no unconditional refusal), reaches its result, and the only forge command it runs is the local-or-auth-skipped lint', () => {
  const p = phase7();
  assert.equal(p.r.status, 0, p.r.stdout + p.r.stderr);
  assert.doesNotMatch(p.r.stdout + p.r.stderr, /REFUSED: ungated/);
  assert.deepEqual(p.calls, ['forge lint']);
});
test('negative: no remote release operation (deploy, install, build, login, tunnel...) is invoked by Phase 7', () => { const p = phase7(); assert.equal(p.calls.filter((c) => REMOTE.test(c)).length, 0, p.calls.join('|')); });
test('the legacy deployment dry-run is recorded as skipped and OUTSTANDING, never as passed', () => {
  const p = phase7();
  assert.match(p.read('PHASE_07_skipped.txt'), /^forge_deploy_dry:remote_release_operation_not_run_by_offline_audit$/m);
  assert.doesNotMatch(p.read('PHASE_07_ran.txt') ?? '', /forge_deploy/);
  assert.match(p.read('PHASE_07_forge_deploy_dry.txt'), /OUTSTANDING/);
  assert.match(p.read('results.json'), /"phase": "07",\s*"status": "OPEN",\s*"message": "Runtime execution gates: [^"]*part\(s\) still OPEN/); assert.doesNotMatch(p.read('results.json'), /PASS_WITH_SKIPS/);
  assert.match(p.read('results.json'), /hosted deployment verification is outstanding/);
  assert.match(p.read('PHASE_OPEN.txt'), /^07\|hosted deployment check was not performed[^|\n]*\|HOSTED$/m);
});
test('negative: a substitute forge that refuses every non-lint command cannot be provoked into a pass by Phase 7 (any deploy attempt would show in the call log)', () => {
  const p = phase7(); assert.ok(p.calls.every((c) => c === 'forge lint'));
});
test('source: no script in the offline audit tree runs a remote forge command', () => {
  const files = execFileSync('git', ['ls-files', AUDIT], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => /\.(sh|mjs)$/.test(f));
  assert.ok(files.length > 10);
  const bad = [];
  for (const f of files) for (const l of readFileSync(root + f, 'utf8').split('\n')) { const t = l.trim(); if (t.startsWith('#') || /^(echo|printf|log\w*|phase_\w+)\b/.test(t) || /^[-*>|"']/.test(t)) continue; if (REMOTE.test(t)) bad.push(`${f}: ${t.slice(0, 80)}`); }
  assert.deepEqual(bad, []);
});
test('negative: the detector flags the legacy command and its remote siblings, so the check above is not vacuous', () => {
  for (const line of ['forge deploy --dry-run --verbose', 'forge deploy -e staging', 'forge install --upgrade', 'forge build', 'forge login', '"$FORGE" deploy']) assert.ok(REMOTE.test(line.replace('"$FORGE"', 'forge')), line);
  for (const line of ['forge lint', 'forge --version', 'forge settings set usage-analytics false']) assert.equal(REMOTE.test(line), false, line);
});
test('the unconditional refusal is gone from the audit runtime library but every legacy release script keeps its refusal', () => {
  assert.doesNotMatch(readFileSync(root + AUDIT + '/lib/runtime.sh', 'utf8'), /FT-RELEASE-GATE: refused-unguarded|REFUSED: ungated|exit 78/);
  for (const f of ['atlassian/forge-app/tools/deploy_and_prove_release.sh', 'atlassian/forge-app/tools/prod_deploy_and_upgrade.sh', 'atlassian/forge-app/tools/postdeploy_verify_bundle.sh', 'tools/marketplace_push_and_deploy.sh']) {
    const b = readFileSync(root + f, 'utf8'); assert.match(b, /FT-RELEASE-GATE: refused-unguarded/, f); const r = spawnSync('bash', [root + f], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpdir() } }); assert.equal(r.status, 78, f);
  }
});
