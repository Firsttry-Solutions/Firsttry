// The exact-candidate gate (production evaluateCandidateEvidence + CLI), the workflow wiring, and the required-gate table. Negatives use the production validator, not a copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateCandidateEvidence } from '../candidate_gate.mjs';
import { HISTORICAL_CANDIDATE } from '../candidate_under_test.mjs';
import { requiredFor, evaluate } from '../../../tools/ci/required_gate.mjs';

const C = 'e'.repeat(40), T = 'f'.repeat(40), h = (c) => c.repeat(64);
const ident = (o = {}) => ({ commit: C, tree: T, manifestSha256: h('1'), buildDigest: h('2'), assetsSha256: h('3'), bindingDigest: h('4'), dirty: false, ...o });
const good = (o = {}) => ({ start: ident(), end: ident(), otherCommitApprovalRefused: true, candidateShaEnv: C, ...o });
const ok = (ev, commit = C, extra = {}) => evaluateCandidateEvidence(ev, commit, extra);

test('complete evidence for the commit under test passes', () => assert.deepEqual(ok(good()), []));
test('RED: evidence missing', () => { assert.notEqual(ok(undefined).length, 0); assert.notEqual(ok(null).length, 0); });
test('RED: the historical candidate 89d1026a in the candidate job (as the commit under test or in the evidence)', () => {
  assert.match(ok(good(), HISTORICAL_CANDIDATE).join('\n'), /historical/);
  const hist = good({ start: ident({ commit: HISTORICAL_CANDIDATE }), end: ident({ commit: HISTORICAL_CANDIDATE }), candidateShaEnv: HISTORICAL_CANDIDATE });
  assert.match(ok(hist, HISTORICAL_CANDIDATE).join('\n'), /historical/); assert.match(ok(hist).join('\n'), /not the commit under test/); assert.match(ok(hist).join('\n'), /evidence names the historical/);
});
test('RED: evidence for another commit than the one under test', () => assert.match(ok(good({ start: ident({ commit: 'd'.repeat(40) }), end: ident({ commit: 'd'.repeat(40) }) })).join('\n'), /not the commit under test/));
test('RED: the tests were run without the commit under test as their parameter (tests silently used the historical default)', () => { assert.match(ok(good({ candidateShaEnv: null })).join('\n'), /parameterised/); assert.match(ok(good({ candidateShaEnv: HISTORICAL_CANDIDATE })).join('\n'), /parameterised/); });
test('RED: a dirty candidate tree at the start or at the end', () => { for (const ph of ['start', 'end']) assert.match(ok(good({ [ph]: ident({ dirty: true }) })).join('\n'), new RegExp(ph + ': candidate working tree not proven clean')); assert.notEqual(ok(good({ start: ident({ dirty: undefined }) })).length, 0); });
test('RED: a changed build digest, binding digest, tree or manifest hash between start and end', () => {
  for (const k of ['buildDigest', 'bindingDigest', 'assetsSha256', 'manifestSha256']) assert.match(ok(good({ end: ident({ [k]: h('9') }) })).join('\n'), new RegExp(k + ' changed'));
  assert.match(ok(good({ end: ident({ tree: 'a'.repeat(40) }) })).join('\n'), /tree changed/);
});
test('RED: missing start/end evidence or malformed hashes', () => { assert.match(ok(good({ end: undefined })).join('\n'), /end missing/); assert.match(ok(good({ start: ident({ buildDigest: 'abc' }) })).join('\n'), /buildDigest missing or malformed/); });
test('RED: no proof that an approval for another commit is refused', () => { assert.match(ok(good({ otherCommitApprovalRefused: false })).join('\n'), /another commit/); assert.match(ok(good({ otherCommitApprovalRefused: undefined })).join('\n'), /another commit/); });
test('RED: evidence that disagrees with the candidate directory (HEAD, tree, manifest hash)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ft-cg-')); const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q', '.'); mkdirSync(join(dir, 'atlassian/forge-app'), { recursive: true }); writeFileSync(join(dir, 'atlassian/forge-app/manifest.yml'), 'app: x\n'); g('add', '-A'); g('commit', '-q', '-m', 'c');
  const head = g('rev-parse', 'HEAD'), tree = g('rev-parse', 'HEAD^{tree}'), mf = createHash('sha256').update('app: x\n').digest('hex');
  const ev = good({ start: ident({ commit: head, tree, manifestSha256: mf }), end: ident({ commit: head, tree, manifestSha256: mf }), candidateShaEnv: head });
  assert.deepEqual(ok(ev, head, { candDir: dir }), []);
  assert.match(ok({ ...ev, start: { ...ev.start, tree: 'a'.repeat(40) } }, head, { candDir: dir }).join('\n'), /tree differs/);
  assert.match(ok({ ...ev, start: { ...ev.start, manifestSha256: h('7') } }, head, { candDir: dir }).join('\n'), /manifest hash differs/);
  assert.match(ok(good(), C, { candDir: dir }).join('\n'), /HEAD is not the commit under test/);
});
test('CLI: exits non-zero without evidence and with the historical candidate, zero for good evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ft-cgc-')); const f = join(dir, 'e.json'); const gate = new URL('../candidate_gate.mjs', import.meta.url).pathname;
  assert.notEqual(spawnSync('node', [gate, join(dir, 'none.json'), C, dir], { encoding: 'utf8' }).status, 0);
  // a real candidate directory (git repo with the manifest), evidence derived from it
  const cd = mkdtempSync(join(tmpdir(), 'ft-cgd-')); const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: cd, encoding: 'utf8' }).trim();
  g('init', '-q', '.'); mkdirSync(join(cd, 'atlassian/forge-app'), { recursive: true }); writeFileSync(join(cd, 'atlassian/forge-app/manifest.yml'), 'app: x\n'); g('add', '-A'); g('commit', '-q', '-m', 'c');
  const head = g('rev-parse', 'HEAD'), tree = g('rev-parse', 'HEAD^{tree}'), mf = createHash('sha256').update('app: x\n').digest('hex');
  const real = good({ start: ident({ commit: head, tree, manifestSha256: mf }), end: ident({ commit: head, tree, manifestSha256: mf }), candidateShaEnv: head });
  writeFileSync(f, JSON.stringify(real)); assert.equal(spawnSync('node', [gate, f, head, cd], { encoding: 'utf8' }).status, 0);
  // the third argument is mandatory: without it (or with a folder that does not exist / is a file) the commit, tree and manifest checks cannot run, so the gate is red, even for evidence that is otherwise complete
  for (const args of [[f, head], [f, head, join(cd, 'nope')], [f, head, f]]) { const r = spawnSync('node', [gate, ...args], { encoding: 'utf8' }); assert.notEqual(r.status, 0, args.join(' ')); assert.match(r.stderr, /candidate_gate=FAIL candidate directory missing/); assert.doesNotMatch(r.stdout, /PASS/); }
  // a wrong tree in the evidence is red when the directory is given
  writeFileSync(f, JSON.stringify({ ...real, start: { ...real.start, tree: 'a'.repeat(40) } })); assert.notEqual(spawnSync('node', [gate, f, head, cd], { encoding: 'utf8' }).status, 0);
  writeFileSync(f, JSON.stringify(good({ start: ident({ commit: HISTORICAL_CANDIDATE }), end: ident({ commit: HISTORICAL_CANDIDATE }), candidateShaEnv: HISTORICAL_CANDIDATE }))); assert.notEqual(spawnSync('node', [gate, f, HISTORICAL_CANDIDATE, cd], { encoding: 'utf8' }).status, 0);
  writeFileSync(f, '{not json'); assert.notEqual(spawnSync('node', [gate, f, C, cd], { encoding: 'utf8' }).status, 0);
});
test('wiring: the workflow has both jobs, no path filter, the candidate job runs the same 31 with zero skips and the gate; the required table demands both on every PR', () => {
  const wf = readFileSync(new URL('../../workflows/forge-guarded-integration-selftests.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(wf.split('jobs:')[0], /paths:/, 'a path filter would let an application-only change skip exact-candidate verification');
  assert.match(wf, /^  integration:$/m); assert.match(wf, /^  integration-candidate:$/m);
  const cand = wf.slice(wf.indexOf('  integration-candidate:'));
  assert.match(cand, /CANDIDATE_SHA: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/); assert.match(cand, /trial merge tree differs from the tested head tree/); assert.match(wf.split('jobs:')[0], /push:\s*\n\s*branches: \[main\]/, 'the merge commit on main gets its own result'); assert.match(cand, /EXPECTED_INTEGRATION_TESTS/); assert.match(cand, /tap_gate\.mjs/); assert.match(cand, /candidate_gate\.mjs/); assert.match(cand, /CANDIDATE_EVIDENCE_FILE/);
  assert.doesNotMatch(cand, /CANDIDATE_SHA: 89d1026a/);
  const table = JSON.parse(readFileSync(new URL('../../required-checks.json', import.meta.url), 'utf8'));
  for (const n of ['integration', 'integration-candidate']) { const c = table.checks.find((x) => x.name === n); assert.ok(c && c.always === true && !c.pending && c.workflow === 'forge-guarded-integration-selftests.yml', n); }
});
test('the 31 historical tests are preserved: both test files declare them, parameterised by the candidate module only', () => {
  const a = readFileSync(new URL('./approval_integration.selftest.mjs', import.meta.url), 'utf8'), d = readFileSync(new URL('./deploy_job_paths.selftest.mjs', import.meta.url), 'utf8');
  assert.equal((a.match(/^test\(/gm) || []).length, 21); assert.equal((d.match(/^test\(/gm) || []).length, 10);
  for (const s of [a, d]) { assert.match(s, /candidate_under_test\.mjs/); assert.doesNotMatch(s, /CAND_SHA = '89d1026a/); }
});

test('an empty CANDIDATE_SHA never becomes the historical candidate when a candidate directory is in play (production module, real import)', () => {
  const run = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', "import('./.github/forge-guarded/candidate_under_test.mjs').then((m) => console.log(m.CAND_SHA))"], { cwd: new URL('../../../', import.meta.url).pathname, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const bad = run({ CAND_DIR: '/x', CANDIDATE_SHA: '' }); assert.notEqual(bad.status, 0); assert.match(bad.stderr, /CANDIDATE_SHA is empty/);
  assert.notEqual(run({ CAND_DIR: '/x' }).status, 0);
  assert.equal(run({ CAND_DIR: '/x', CANDIDATE_SHA: C }).stdout.trim(), C);
  assert.equal(run({}).stdout.trim(), HISTORICAL_CANDIDATE);
});
test('planted app-only changes (source, gadget UI, docs, lock, manifest) require BOTH jobs through the production path table; a job that never started or is missing from the run is red', () => {
  const table = JSON.parse(readFileSync(new URL('../../required-checks.json', import.meta.url), 'utf8'));
  for (const f of ['atlassian/forge-app/src/gadget-resolver.ts', 'atlassian/forge-app/src/gadget-ui/src/main.ts', 'atlassian/forge-app/package-lock.json', 'atlassian/forge-app/manifest.yml', 'README.md']) {
    const req = requiredFor([f], table); assert.ok(req.includes('integration') && req.includes('integration-candidate'), f);
  }
  const head = 'a'.repeat(40), T0 = { headSha: head, elapsedMinutes: 90, graceMinutes: 10, maxWaitMinutes: 120 };
  const run = (jobs, extra = {}) => ({ id: 1, runAttempt: 1, path: '.github/workflows/forge-guarded-integration-selftests.yml', event: 'pull_request', headSha: head, status: 'completed', conclusion: 'success', jobs, ...extra });
  const ok = { name: 'integration', status: 'completed', conclusion: 'success' }, okC = { name: 'integration-candidate', status: 'completed', conclusion: 'success' };
  const req = ['integration', 'integration-candidate'];
  assert.equal(evaluate(table, req, [run([ok, okC])], T0).state, 'PASS');
  assert.equal(evaluate(table, req, [], T0).state, 'FAIL', 'the workflow never started');
  assert.equal(evaluate(table, req, [run([ok])], T0).state, 'FAIL', 'the candidate job is not in the run');
  assert.equal(evaluate(table, req, [run([ok, { ...okC, conclusion: 'skipped' }])], T0).state, 'FAIL', 'a skipped candidate job');
  assert.equal(evaluate(table, req, [run([{ ...ok, conclusion: 'failure' }, okC], { conclusion: 'failure' })], T0).state, 'FAIL', 'the historical result is red');
  assert.equal(evaluate(table, req, [run([ok, okC], { headSha: 'b'.repeat(40) })], T0).state, 'FAIL', 'a run for another commit does not count');
});
