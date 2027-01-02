// The audit prints its REAL decision and separate counts; a conditional result is never printed as PASS; the marketplace release script does not accept a conditional, open or missing audit decision as a release gate.
// Run: node --test --test-force-exit .github/forge-guarded/selftest/audit_verdict_words.selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, cpSync, rmSync, chmodSync, utimesSync } from 'node:fs';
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
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const gate = (decision, results, o = {}) => {
  const T = mkdtempSync(join(tmpdir(), 'ft-e2e-')); const AUD = join(T, 'aud'); mkdirSync(join(AUD, 'artifacts'), { recursive: true }); mkdirSync(join(T, 'E/01_gates'), { recursive: true }); mkdirSync(join(T, 'E/99_verdict'), { recursive: true });
  const mark = join(T, 'mark'); writeFileSync(mark, '');
  const old = new Date(Date.now() - 3_600_000); const fresh = new Date(Date.now() + 5_000);
  writeFileSync(join(AUD, 'artifacts/results.json'), JSON.stringify({ results })); if (decision !== null) writeFileSync(join(AUD, 'artifacts/99_FINAL_DECISION.txt'), decision + '\nmore\n');
  if (o.binding !== 'missing') writeFileSync(join(AUD, 'artifacts/RUN_BINDING.txt'), `commit=${o.binding === 'othercommit' ? 'f'.repeat(40) : COMMIT}\nevidence_root=${o.binding === 'otherroot' ? '/tmp/some_other_run' : AUD}\n`);
  utimesSync(join(AUD, 'artifacts/results.json'), o.stale ? old : fresh, o.stale ? old : fresh); utimesSync(mark, new Date(), new Date());
  const block = slice(e2e, '# Stale or foreign results are refused', 'FAIL_COUNT=');
  const r = spawnSync('bash', ['-c', `set -u; E="${join(T, 'E')}"; AUDIT_DIR="${AUD}"; AUDIT_START_MARK="${mark}"; AUDIT_EXPECTED_COMMIT="${o.expected ?? COMMIT}"; log_error() { echo "ERR $*"; }; ${block}\necho CONTINUED`], { encoding: 'utf8' });
  let v = ''; try { v = readFileSync(join(T, 'E/99_verdict/FINAL_VERDICT.txt'), 'utf8'); } catch { /* none written */ }
  return { rc: r.status, out: r.stdout, v };
};
test('release script: CONDITIONAL_ACCEPT, an open phase, a missing decision each stop the gate; only ACCEPT with no open phase continues', () => {
  for (const [d, res] of [['CONDITIONAL_ACCEPT', [{ phase: '01', status: 'PASS' }]], ['ACCEPT', [{ phase: '09', status: 'OPEN' }]], [null, [{ phase: '01', status: 'PASS' }]]]) { const g = gate(d, res); assert.equal(g.rc, 1, `${d}: ${g.out}`); assert.match(g.v, /^FAIL: Audit decision=/); assert.doesNotMatch(g.out, /CONTINUED/); }
  const ok = gate('ACCEPT', [{ phase: '01', status: 'PASS' }]); assert.equal(ok.rc, 0); assert.match(ok.out, /CONTINUED/);
});
test('release script: an unreadable, empty or structureless results file stops the gate even when the decision file says ACCEPT', () => {
  for (const raw of ['not json', '', '{}', '{"results":null}']) {
    const T = mkdtempSync(join(tmpdir(), 'ft-e2e-')); for (const d of ['aud/artifacts', 'E/01_gates', 'E/99_verdict']) mkdirSync(join(T, d), { recursive: true });
    writeFileSync(join(T, 'aud/artifacts/results.json'), raw); writeFileSync(join(T, 'aud/artifacts/99_FINAL_DECISION.txt'), 'ACCEPT\n');
    const block = slice(e2e, 'cp "$AUDIT_DIR/artifacts/results.json"', 'FAIL_COUNT=');
    const r = spawnSync('bash', ['-c', `set -Eeuo pipefail; E="${T}/E"; AUDIT_DIR="${T}/aud"; log_error() { echo "ERR $*"; }; ${block}\necho CONTINUED`], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, `${JSON.stringify(raw)}: ${r.stdout}`); assert.doesNotMatch(r.stdout, /CONTINUED/); assert.match(readFileSync(join(T, 'E/99_verdict/FINAL_VERDICT.txt'), 'utf8'), /^FAIL: /);
  }
});
// tools/production/run_enterprise_audit.sh on a small source tree. rg is replaced by a grep stand-in so the test needs no extra tool.
const enterprise = (source, { breakFile, replace, edit } = {}) => {
  const T = mkdtempSync(join(tmpdir(), 'ft-ent-')); cpSync(join(APP, 'tools/production'), join(T, 'tools/production'), { recursive: true }); cpSync(join(APP, 'manifest.yml'), join(T, 'manifest.yml'));
  mkdirSync(join(T, 'src')); mkdirSync(join(T, 'bin')); mkdirSync(join(T, 'ev')); writeFileSync(join(T, 'src/a.ts'), source);
  writeFileSync(join(T, 'bin/rg'), '#!/bin/bash\ngrep -rnE -A "$([[ "$*" == *"-A 5"* ]] && echo 5 || echo 0)" -- "$1" "$2"\n'); chmodSync(join(T, 'bin/rg'), 0o755);
  if (breakFile) { if (replace === undefined) rmSync(join(T, 'tools/production', breakFile)); else writeFileSync(join(T, 'tools/production', breakFile), replace); }
  if (edit) { const p = join(T, 'tools/production', edit[0]); const t = readFileSync(p, 'utf8'); assert.ok(t.includes(edit[1]), 'mutant anchor'); writeFileSync(p, t.replace(edit[1], edit[2])); }
  const r = spawnSync('bash', [join(T, 'tools/production/run_enterprise_audit.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${join(T, 'bin')}:${process.env.PATH}`, FT_PROD_READY_E: join(T, 'ev') } });
  return { rc: r.status, out: r.stdout + r.stderr, verdict: readFileSync(join(T, 'ev/14_enterprise_audit/ENTERPRISE_AUDIT_VERDICT.txt'), 'utf8').trim() };
};
const TAIL = '// fetch( is not used here\nconst home = "https://x.atlassian.net";\n';
const READ = `export const f = (api) => api.asUser().requestJira(route\`/rest/api/3/myself\`, { method: 'GET' });\n${TAIL}`;
const WRITE = `export const f = (api) => api.asUser().requestJira(route\`/rest/api/3/issue\`, { method: 'POST' });\n${TAIL}`;
test('enterprise source scan: clean source passes its own checks without claiming readiness; a write call fails', () => {
  const ok = enterprise(READ); assert.equal(ok.rc, 0, ok.out); assert.equal(ok.verdict, 'PASS'); assert.match(ok.out, /not release, Marketplace or production acceptance/); assert.doesNotMatch(ok.out, /Ready for|blockers closed|Threat model documented/);
  const bad = enterprise(WRITE); assert.equal(bad.rc, 1); assert.equal(bad.verdict, 'FAIL');
});
test('enterprise source scan: a classifier that is missing, crashes or answers nonsense is a failure, never "no write calls"', () => {
  for (const o of [{}, { replace: 'process.exit(3)' }, { replace: 'console.log("ok")' }, { replace: '' }]) { const r = enterprise(WRITE, { breakFile: 'processor_requestjira.mjs', ...o }); assert.equal(r.rc, 1, `${JSON.stringify(o)}: ${r.out}`); assert.equal(r.verdict, 'FAIL'); }
});
test('enterprise source scan: a scope table that was not generated is a failure, not an optional skip', () => {
  const r = enterprise(READ, { breakFile: 'generate_scope_justification.mjs' }); assert.equal(r.rc, 1, r.out); assert.equal(r.verdict, 'FAIL'); assert.match(r.out, /Scope justification was not generated/);
});
test('mutant: a skipped scope step that no longer counts turns the verdict file to PASS, so the test above would be red', () => {
  const r = enterprise(READ, { breakFile: 'generate_scope_justification.mjs', edit: ['run_enterprise_audit.sh', '  SCOPE_PASS=0\n  OVERALL_EXIT=1\n', '  SCOPE_PASS=0\n'] }); assert.equal(r.verdict, 'PASS'); assert.equal(r.rc, 0);
});
test('the operator documents and scripts never call a conditional audit a pass, a success or a permission to deploy', () => {
  const read = (p) => readFileSync(join(APP, p), 'utf8');
  for (const p of ['docs/ops/04_deploy_run.md', 'docs/ops/05_audit_runbook.md', 'docs/ops/08_release_procedure.md', 'docs/ops/README.md', 'tools/production/run_prod_ready_audit.sh']) assert.doesNotMatch(read(p), /Deploy allowed|Deployment allowed|deployment allowed|is success\b|Audit pass confirmed|Production ready\.|all 5 runs PASS\b/, p);
  for (const p of ['docs/ops/04_deploy_run.md', 'docs/ops/08_release_procedure.md']) { const t = read(p); const gate = t.indexOf('bash tools/release/verify_release_mode.sh --mode release --pr "$PR" --release-sha "$(git rev-parse HEAD)"'); assert.ok(gate > t.indexOf('audit_exit=$?') && gate > 0, `${p}: the release gate stands after the audit`); }
});
// Stale evidence: a PASS left in the evidence directory by an earlier run.
const interrupted = (script, step, edit) => {
  const T = mkdtempSync(join(tmpdir(), 'ft-stale-')); cpSync(join(APP, 'tools/production'), join(T, 'tools/production'), { recursive: true }); mkdirSync(join(T, 'ev/14_enterprise_audit'), { recursive: true }); mkdirSync(join(T, 'ev/09_release'), { recursive: true });
  const verdict = join(T, 'ev', script === 'run_enterprise_audit.sh' ? '14_enterprise_audit/ENTERPRISE_AUDIT_VERDICT.txt' : 'PROD_READY_VERDICT.txt'); writeFileSync(verdict, 'PASS\n');
  writeFileSync(join(T, 'tools/production', step), '#!/bin/bash\ntouch "$FT_MARK"\nkill -9 "$(cat "$FT_MARK.pid")"\n');
  if (edit) { const p = join(T, 'tools/production', script); const t = readFileSync(p, 'utf8'); assert.ok(t.includes(edit), 'mutant anchor'); writeFileSync(p, t.replace(edit, '')); }
  const r = spawnSync('bash', ['-c', 'echo $$ > "$FT_MARK.pid"; exec bash "$1"', 'run', join(T, 'tools/production', script)], { encoding: 'utf8', env: { ...process.env, FT_PROD_READY_E: join(T, 'ev'), FT_MARK: join(T, 'mark') } });
  assert.ok(readFileSync(join(T, 'mark'), 'utf8') === '', 'the first step really started'); assert.notEqual(r.status, 0, 'the run was really interrupted'); return readFileSync(verdict, 'utf8').trim();
};
const STALE = [['run_enterprise_audit.sh', 'audit_requestjira_map.sh', 'echo "FAIL" > "${VERDICT_FILE}"\n\n'], ['run_prod_ready_audit.sh', 'verify_tests_clean.sh', 'echo "FAIL" > "$VERDICT_FILE"\n\n']];
test('stale evidence: a PASS left by an earlier run does not survive an interrupted run; without the reset it would (mutants)', () => {
  for (const [script, step, reset] of STALE) { assert.equal(interrupted(script, step), 'FAIL', script); assert.equal(interrupted(script, step, reset), 'PASS', `${script} mutant`); }
});
test('stale evidence: the release script refuses to run outside the guarded route, and never reuses facts of an earlier run', () => {
  const r = spawnSync('bash', [join(APP, 'tools/marketplace/release_marketplace_ready_e2e.sh')], { encoding: 'utf8' }); assert.equal(r.status, 78); assert.match(r.stderr, /REFUSED/);
  const part = slice(e2e, '# 1.4 - Claims consistency', 'V="$TF_DIR/verifiers"'); assert.ok(part.indexOf('regenerate_trust_facts.sh') > 0 && part.indexOf('regenerate_trust_facts.sh') < part.indexOf('TF_DIR=')); assert.doesNotMatch(part, /not found, regenerating/);
});
test('release script: a result from another commit, from another run, an older file left in the folder, or with no binding is refused even when it says ACCEPT with no open part; the matching, fresh one continues', () => {
  const okRes = [{ phase: '01', status: 'PASS' }];
  for (const [name, o] of [['another commit', { binding: 'othercommit' }], ['another run folder', { binding: 'otherroot' }], ['no binding file', { binding: 'missing' }], ['older than this run', { stale: true }], ['unknown current commit', { expected: 'UNKNOWN' }]]) {
    const g = gate('ACCEPT', okRes, o); assert.equal(g.rc, 1, `${name}: ${g.out}`); assert.match(g.v, /^FAIL: Audit result not bound/, name); assert.doesNotMatch(g.out, /CONTINUED/, name);
  }
  const ok = gate('ACCEPT', okRes); assert.equal(ok.rc, 0, ok.out); assert.match(ok.out, /CONTINUED/);
});
test('the runner writes the binding (commit and evidence root) and the release script reads this run\'s folder from its own log, not from the shared latest link', () => {
  const det = readFileSync(join(APP, 'tools/audit/v3_1/run_deterministic.sh'), 'utf8'); assert.match(det, /RUN_BINDING\.txt/); assert.match(det, /commit=\$\(git -C/);
  assert.doesNotMatch(e2e, /readlink -f \/tmp\/ft_audit_deterministic_latest/); assert.match(e2e, /\^  Evidence: /);
});
