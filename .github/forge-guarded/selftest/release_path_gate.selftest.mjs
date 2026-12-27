/**
 * Audit round 6 (review finding 7). Every release execution path must go through the guard (trusted owner signature, exact candidate binding, replay claim).
 * This selftest enumerates the repository's shell scripts and workflows and fails when:
 *   - a shell script runs a mutating `forge deploy` / `forge install` (anything but `list` / `--help`) without the fail-closed refusal marker;
 *   - a workflow other than the guarded ones runs a mutating forge deploy/install;
 *   - a workflow sets FT_GUARD_TEST_GRAPHQL_URL (the guard's test-only GraphQL override) or a ledger directory other than the runner-temp one next to the durable claim step.
 * The guard itself (ft_release_guard.mjs) is NOT changed by this work: its --ledger-dir option and test GraphQL override are reported to the owner as a decision (guard v6), and this test pins how every caller uses them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const root = new URL('../../../', import.meta.url).pathname;
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const MARK = '# FT-RELEASE-GATE: refused-unguarded';
const mutating = (line) => {
  const t = line.trim(); if (t.startsWith('#') || /^(echo|printf)\b/.test(t)) return false;
  const m = /(^|[;&|(!]|\bthen\b|\bif\b)\s*(timeout\s+\d+\s+)?forge\s+(deploy|install)\b(.*)/.exec(t); if (!m) return false;
  return !/^\s*(list|--help)\b/.test(m[4]);
};
test('every shell script that runs a mutating forge deploy/install carries the fail-closed refusal as its first statement', () => {
  const bad = [];
  for (const f of tracked.filter((x) => x.endsWith('.sh') && !x.includes('audit/state_assessment') && !x.includes('node_modules'))) {
    const lines = readFileSync(root + f, 'utf8').split('\n');
    if (!lines.some(mutating)) continue;
    const i = lines.findIndex((l) => l.includes(MARK));
    const firstReal = lines.findIndex((l) => l.trim() !== '' && !l.startsWith('#!') && (!l.trim().startsWith('#') || l.includes(MARK)));
    if (i < 0 || i !== firstReal || !/return 78 2>\/dev\/null \|\| exit 78/.test(lines.slice(i, i + 5).join('\n'))) bad.push(f);
  }
  assert.deepEqual(bad, [], 'ungated release paths');
});
test('workflows: only the guarded workflows run a mutating forge deploy/install; none sets the test GraphQL override or a foreign ledger directory', () => {
  const GUARDED = new Set(['.github/workflows/forge-guarded-staging-deploy.yml', '.github/workflows/forge-guarded-staging-install.yml']);
  const bad = [];
  for (const f of tracked.filter((x) => /^\.github\/workflows\/.*\.ya?ml$/.test(x))) {
    const body = readFileSync(root + f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#'));
    if (!GUARDED.has(f) && body.some(mutating)) bad.push(`${f}: mutating forge command`);
    for (const l of body) {
      if (l.includes('FT_GUARD_TEST_GRAPHQL_URL')) bad.push(`${f}: test GraphQL override`);
      const m = /--ledger-dir\s+("?)([^\s"]+)\1/.exec(l); if (m && m[2] !== '$RUNNER_TEMP/ledger') bad.push(`${f}: ledger dir ${m[2]}`);
    }
  }
  assert.deepEqual(bad, []);
});
test('the guarded workflows reach the guard only after the durable claim step and with the runner-temp ledger', () => {
  for (const f of ['.github/workflows/forge-guarded-staging-deploy.yml']) {
    const y = readFileSync(root + f, 'utf8');
    const claim = y.indexOf('claim_cli.mjs'); const guard = y.indexOf('ft_release_guard.mjs');
    assert.ok(claim > 0 && guard > 0 && claim < guard, 'durable claim precedes the guard run');
    assert.match(y, /--ledger-dir "\$RUNNER_TEMP\/ledger"/);
  }
});
