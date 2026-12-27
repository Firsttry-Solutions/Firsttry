/**
 * Audit round 6 (review finding 7). Every release execution path must go through the guard (trusted owner signature, exact candidate binding, replay claim).
 * This selftest enumerates the repository's shell scripts and workflows and fails when:
 *   - a shell script runs a mutating `forge deploy` / `forge install` (anything but `list` / `--help`) without the fail-closed refusal marker;
 *   - a workflow other than the guarded ones runs a mutating forge deploy/install;
 *   - a workflow sets FT_GUARD_TEST_GRAPHQL_URL (the guard's test-only GraphQL override) or a ledger directory other than the runner-temp one next to the durable claim step.
 * Guard v6 (round 7): the guard now refuses FT_GUARD_TEST_GRAPHQL_URL, always needs the pinned owner signature for --execute, and accepts --ledger-dir only with --claim-proof; this test still pins how every caller uses them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const root = new URL('../../../', import.meta.url).pathname;
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const MARK = '# FT-RELEASE-GATE: refused-unguarded';
const mutating = (line) => {
  const t = line.trim(); if (t.startsWith('#') || /^(echo|printf|log|log_info|log_error|warn|info|pass|fail)\b/.test(t) || /^[-*>|]\s/.test(t) || /^-\s/.test(t) || /\\`forge\s/.test(t)) return false;   // comments, messages and documentation lines (a markdown list line, an escaped-backtick doc line) are not commands
  // v6 (round 7, finding 6): ANY `forge deploy|install` word pair on a command line counts, however it is prefixed (`timeout $VAR`, `sudo`, `env X=1`, `command`, a variable holding the binary, `if !`, a pipe...).
  // Only `list` / `--help` / `-h` as the first argument is read-only; help text inside echo/printf/comments is skipped above.
  const m = /(?:^|[^\w])(?:forge|\$\{?[A-Za-z_]*FORGE[A-Za-z_]*\}?)["']?\s+(deploy|install)\b(.*)/.exec(t); if (!m) return false;
  return !/^\s*(list|--help|-h)\b/.test(m[2]);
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
test('the detector itself: every prefix form of a mutating forge deploy/install is seen (timeout with a variable, sudo, a variable holding the binary, if !), and help/list/whoami/messages are not', () => {
  const yes = ['timeout $T_LONG forge deploy --environment "$ENV" --verbose > x 2>&1', '  timeout $T_LONG forge install --upgrade \\', 'sudo forge deploy -e production', '"$FORGE_BIN" deploy -e production', 'if ! forge deploy -e x; then', 'forge install --upgrade -e production', 'timeout 600 forge deploy -e production'];
  const no = ['forge install list --environment x', 'forge deploy --help', 'echo "forge deploy"', '# forge deploy', 'timeout $T_SHORT forge whoami', 'log "  [X] forge deploy -e production"', '- Installation method: \\`forge install -e development\\`'];
  assert.deepEqual(yes.filter((l) => !mutating(l)), [], 'missed');
  assert.deepEqual(no.filter((l) => mutating(l)), [], 'false alarm');
});
test('guard v6 callers: every guard call that uses --ledger-dir also passes --claim-proof, and every call with --execute or --require-signed-approval passes --allowed-signers (the pinned owner file); the gate step writes the proof only on PASS', () => {
  const bad = [];
  for (const f of ['.github/workflows/forge-guarded-staging-deploy.yml', '.github/workflows/forge-guarded-staging-install.yml']) {
    const y = readFileSync(root + f, 'utf8');
    for (const m of y.matchAll(/ft_release_guard\.mjs[\s\S]*?guard\.out" 2>&1/g)) {
      const call = m[0];
      if (/--ledger-dir/.test(call) && !/--claim-proof "\$RUNNER_TEMP\/claim_proof\.json"/.test(call)) bad.push(`${f}: --ledger-dir without --claim-proof`);
      if (/--(execute|require-signed-approval)\b/.test(call) && !/--allowed-signers "\$RUNNER_TEMP\/val\/\.github\/forge-guarded\/allowed_signers_owner_release\.txt"/.test(call)) bad.push(`${f}: signed/execute call without the pinned --allowed-signers`);
    }
  }
  assert.deepEqual(bad, []);
  const dep = readFileSync(root + '.github/workflows/forge-guarded-staging-deploy.yml', 'utf8');
  assert.match(dep, /CLAIM_PROOF_FILE: \$\{\{ runner\.temp \}\}\/claim_proof\.json/);
  const cli = readFileSync(root + '.github/forge-guarded/claim_cli.mjs', 'utf8');
  assert.match(cli, /if \(g\.ok && e\.CLAIM_PROOF_FILE\)/);
});
