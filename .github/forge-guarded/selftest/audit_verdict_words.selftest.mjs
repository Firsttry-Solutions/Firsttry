// The audit prints its REAL decision and separate counts; a conditional result is never printed as PASS; the marketplace release script does not accept a conditional, open or missing audit decision as a release gate.
// Run: node --test --test-force-exit .github/forge-guarded/selftest/audit_verdict_words.selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const APP = join(root, 'atlassian/forge-app');
const audit = readFileSync(join(APP, 'tools/audit/v3_1/run_f100_hostile_audit_v3_1.sh'), 'utf8');
const e2e = readFileSync(join(APP, 'tools/marketplace/release_marketplace_ready_e2e.sh'), 'utf8');
const slice = (text, from, to) => { const a = text.indexOf(from); const b = text.indexOf(to, a); assert.ok(a >= 0 && b > a, `markers ${from} .. ${to}`); return text.slice(a, b); };
const verdictBlock = () => slice(audit, '# Print the REAL decision', 'echo ""\necho "${OPEN_REPORT}"');
const run = (decision, { results, open } = {}) => {
  const E = mkdtempSync(join(tmpdir(), 'ft-verdict-'));
  if (results !== undefined) writeFileSync(join(E, 'results.json'), JSON.stringify({ results }));
  if (open !== undefined) writeFileSync(join(E, 'PHASE_OPEN.txt'), open);
  const r = spawnSync('bash', ['-c', `set -uo pipefail; E="${E}"; FINAL_DECISION="${decision}"; ${verdictBlock()}`], { encoding: 'utf8' });
  return { out: r.stdout, rc: r.status };
};
const MIX = { results: [{ phase: '01', status: 'PASS' }, { phase: '02', status: 'PASS' }, { phase: '03', status: 'FAIL' }, { phase: '09', status: 'OPEN' }, { phase: '07', status: 'OPEN' }], open: '09|a case is missing|NOT RUN\n09|queue is a double|SIMULATED\n07|no hosted site|HOSTED\n07|second hosted gap|HOSTED\n' };
test('conditional decision with open parts: the real decision and separate counts are printed; no line says PASS for the whole audit', () => {
  const { out } = run('CONDITIONAL_ACCEPT', MIX);
  assert.match(out, /^ENTERPRISE_AUDIT_DECISION: CONDITIONAL_ACCEPT$/m);
  assert.match(out, /^ENTERPRISE_AUDIT_COUNTS: phases_passed=2 phases_failed=1 phases_open=2 parts_not_run=1 parts_hosted_unverified=2 parts_simulated=1$/m);
  assert.match(out, /^ENTERPRISE_AUDIT_VERDICT: CONDITIONAL_ACCEPT WITH OPEN PARTS \(not run: 1, hosted-unverified: 2, simulated: 1; this is not PASS/m);
  assert.doesNotMatch(out, /VERDICT: PASS/);
});
test('one open part, one failed part, one not run, one hosted-unverified: each is named on its own count', () => {
  const one = (open, res) => run('CONDITIONAL_ACCEPT', { results: [{ phase: '09', status: res }], open }).out;
  assert.match(one('09|x|NOT RUN\n', 'OPEN'), /phases_open=1 parts_not_run=1 parts_hosted_unverified=0 parts_simulated=0/);
  assert.match(one('09|x|HOSTED\n', 'OPEN'), /phases_open=1 parts_not_run=0 parts_hosted_unverified=1/);
  assert.match(one(undefined, 'FAIL'), /phases_passed=0 phases_failed=1 phases_open=0/);
});
test('a failed decision prints FAIL with the decision; a conditional decision with no open part is still not PASS; unreadable results give UNKNOWN and never a clean line', () => {
  assert.match(run('REJECT', MIX).out, /^ENTERPRISE_AUDIT_VERDICT: FAIL \(REJECT\)$/m);
  const clean = run('CONDITIONAL_ACCEPT', { results: [{ phase: '01', status: 'PASS' }] }).out; assert.match(clean, /VERDICT: CONDITIONAL_ACCEPT \(no open part; this is not production acceptance\)/); assert.doesNotMatch(clean, /VERDICT: PASS/);
  const none = run('CONDITIONAL_ACCEPT').out; assert.match(none, /phases_passed=UNKNOWN/); assert.doesNotMatch(none, /VERDICT: PASS/); assert.match(none, /WITH OPEN PARTS/);
});
test('the old line is gone from the script, and the old block put back turns the behaviour test red (mutant)', () => {
  assert.doesNotMatch(audit, /echo "ENTERPRISE_AUDIT_VERDICT: PASS"/);
  const old = 'if [[ "$FINAL_DECISION" == "CONDITIONAL_ACCEPT" ]]; then echo "ENTERPRISE_AUDIT_VERDICT: PASS"; else echo "ENTERPRISE_AUDIT_VERDICT: FAIL"; fi';
  const r = spawnSync('bash', ['-c', `FINAL_DECISION=CONDITIONAL_ACCEPT; ${old}`], { encoding: 'utf8' });
  assert.match(r.stdout, /VERDICT: PASS/, 'the mutant really prints PASS'); assert.throws(() => assert.doesNotMatch(r.stdout, /VERDICT: PASS/));
});
// the release script: a conditional, open or missing decision is not release acceptance
const gate = (decision, results) => {
  const T = mkdtempSync(join(tmpdir(), 'ft-e2e-')); const AUD = join(T, 'aud'); mkdirSync(join(AUD, 'artifacts'), { recursive: true }); mkdirSync(join(T, 'E/01_gates'), { recursive: true }); mkdirSync(join(T, 'E/99_verdict'), { recursive: true });
  writeFileSync(join(AUD, 'artifacts/results.json'), JSON.stringify({ results })); if (decision !== null) writeFileSync(join(AUD, 'artifacts/99_FINAL_DECISION.txt'), decision + '\nmore\n');
  const block = slice(e2e, 'cp "$AUDIT_DIR/artifacts/results.json"', 'FAIL_COUNT=');
  const r = spawnSync('bash', ['-c', `set -u; E="${join(T, 'E')}"; AUDIT_DIR="${AUD}"; log_error() { echo "ERR $*"; }; ${block}\necho CONTINUED`], { encoding: 'utf8' });
  let v = ''; try { v = readFileSync(join(T, 'E/99_verdict/FINAL_VERDICT.txt'), 'utf8'); } catch { /* none written */ }
  return { rc: r.status, out: r.stdout, v };
};
test('release script: CONDITIONAL_ACCEPT, an open phase, a missing decision each stop the gate; only ACCEPT with no open phase continues', () => {
  for (const [d, res] of [['CONDITIONAL_ACCEPT', [{ phase: '01', status: 'PASS' }]], ['ACCEPT', [{ phase: '09', status: 'OPEN' }]], [null, [{ phase: '01', status: 'PASS' }]]]) { const g = gate(d, res); assert.equal(g.rc, 1, `${d}: ${g.out}`); assert.match(g.v, /^FAIL: Audit decision=/); assert.doesNotMatch(g.out, /CONTINUED/); }
  const ok = gate('ACCEPT', [{ phase: '01', status: 'PASS' }]); assert.equal(ok.rc, 0); assert.match(ok.out, /CONTINUED/);
});
