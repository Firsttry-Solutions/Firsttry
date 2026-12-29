// Regression for the failed S0 install attempt (run 51915270133): the EXECUTE step ran under GitHub's default `bash -e`, so a non-zero `forge install`
// aborted the step before its exit code was recorded. This runs the REAL step script from the workflow YAML under the same shell flags as Actions
// (`bash -e`) with a fake `forge`, and asserts the exit code is recorded, the step itself succeeds, and only a secret-free error code is published.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, chmodSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const Y = readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8');
const SAN = new URL('../sanitize.mjs', import.meta.url).pathname;
const start = Y.indexOf('- name: EXECUTE the single fresh install');
const end = Y.indexOf('\n      - name: Post-install verification', start);
assert.ok(start > 0 && end > start, 'EXECUTE step located');
const block = Y.slice(start, end);
const runAt = block.indexOf('run: |\n');
const script = block.slice(runAt + 'run: |\n'.length).split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');

function runStep(forgeBody) {
  const d = mkdtempSync(join(tmpdir(), 'ft-exec-')); const T = join(d, 'tmp'), bin = join(d, 'bin');
  mkdirSync(join(T, 'ws'), { recursive: true }); mkdirSync(join(T, 'val/.github/forge-guarded'), { recursive: true }); mkdirSync(bin);
  copyFileSync(SAN, join(T, 'val/.github/forge-guarded/sanitize.mjs'));
  writeFileSync(join(bin, 'forge'), '#!/bin/bash\n' + forgeBody + '\n'); chmodSync(join(bin, 'forge'), 0o755);
  writeFileSync(join(d, 's.sh'), script);
  const summary = join(d, 'summary.txt'); writeFileSync(summary, '');
  const r = spawnSync('bash', ['-e', join(d, 's.sh')], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: T, SITE: 'one-atlas-y8y2x.atlassian.net', INSTALL_MAJOR: '3', DEV_APP_ID: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', FORGE_EMAIL: 'owner@example.invalid', FORGE_API_TOKEN: 'SECRET-TOKEN-VALUE', GITHUB_STEP_SUMMARY: summary } });
  const rd = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8').trim() : null);
  const out = { status: r.status, out: (r.stdout || '') + (r.stderr || ''), summary: readFileSync(summary, 'utf8'), rc: rd('install.rc'), attempt: rd('install.attempt'), err: rd('install.err') };
  rmSync(d, { recursive: true, force: true }); return out;
}

test('EXECUTE step under bash -e: a failing forge install exits non-zero but its exit code is still recorded and the step succeeds', () => {
  const r = runStep('echo "Error: [INSTALL_REJECTED] token SECRET-TOKEN-VALUE owner@example.invalid denied" >&2; exit 1');
  assert.equal(r.attempt, 'ATTEMPTED');
  assert.equal(r.rc, '1', 'the exit code of the failed install must be recorded (it was never written in run 51915270133)');
  assert.equal(r.status, 0, 'the step itself must succeed so the post step classifies it');
});

test('EXECUTE step: publishes only a fixed secret-free error code and the exit code, never raw stderr', () => {
  const r = runStep('echo "Error: [INSTALL_REJECTED] token SECRET-TOKEN-VALUE owner@example.invalid denied" >&2; exit 1');
  const all = (r.out + r.summary).split('\n').filter((l) => !l.startsWith('::add-mask::')).join('\n'); // the runner consumes ::add-mask:: commands; they never appear in logs
  assert.match(all, /forge_exit_code=1/);
  assert.match(all, /FORGE_ERROR code=INSTALL_REJECTED/);
  assert.doesNotMatch(all, /SECRET-TOKEN-VALUE|owner@example\.invalid|denied/, 'no raw stderr, token or e-mail in logs or summary');
});

test('EXECUTE step: success path records rc 0 and publishes no error code; unknown stderr yields no error line', () => {
  const ok = runStep('exit 0'); assert.equal(ok.rc, '0'); assert.equal(ok.status, 0); assert.doesNotMatch(ok.out + ok.summary, /FORGE_ERROR/);
  const odd = runStep('echo "something unparseable SECRET-TOKEN-VALUE" >&2; exit 2'); assert.equal(odd.rc, '2'); assert.match(odd.out + odd.summary, /forge_exit_code=2/); assert.doesNotMatch(odd.out + odd.summary, /SECRET-TOKEN-VALUE|unparseable/);
});
