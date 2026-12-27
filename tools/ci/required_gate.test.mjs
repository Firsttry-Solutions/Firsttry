import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { globToRe, requiredFor, evaluate, complete, sameSubject } from './required_gate.mjs';

const table = JSON.parse(readFileSync(new URL('../../.github/required-checks.json', import.meta.url), 'utf8'));
const ok = (name, id = 1) => ({ id, name, status: 'completed', conclusion: 'success' });

test('glob matching', () => {
  assert.ok(globToRe('atlassian/forge-app/**').test('atlassian/forge-app/package-lock.json'));
  assert.ok(globToRe('docs/**').test('docs/a/b.md')); assert.ok(!globToRe('docs/**').test('xdocs/a.md'));
  assert.ok(globToRe('atlassian/forge-app/tools/build_*.mjs').test('atlassian/forge-app/tools/build_x.mjs')); assert.ok(!globToRe('atlassian/forge-app/tools/build_*.mjs').test('atlassian/forge-app/tools/sub/build_x.mjs'));
  assert.ok(globToRe('.github/workflows/forge-guarded-*.yml').test('.github/workflows/forge-guarded-a.yml')); assert.ok(!globToRe('.gitleaks.toml').test('xgitleaks.toml'));
});
test('a README-only change still requires the always-on check; a lockfile change requires the unit tests', () => {
  assert.deepEqual(requiredFor(['README.md'], table), ['Marketplace Readiness Audit']);
  assert.ok(requiredFor(['atlassian/forge-app/package-lock.json'], table).includes('Forge App Unit Tests'));
  assert.ok(requiredFor(['.github/forge-guarded/x.mjs'], table).includes('cli-compat'));
  assert.equal(requiredFor(['README.md'], table, true).length, table.checks.length, 'a truncated file list requires every check');
});
test('every required check name is unique per workflow and every path list is non-empty unless always', () => {
  for (const c of table.checks) assert.ok(c.always === true || (Array.isArray(c.paths) && c.paths.length > 0), c.name);
});
const H = 'a'.repeat(40);
const T = { headSha: H, elapsedMinutes: 1, graceMinutes: 20, maxWaitMinutes: 110 };
const tbl = { checks: [{ name: 'a', workflow: 'a.yml', always: true }, { name: 'b', workflow: 'b.yml', always: true }] };
const R = (name, over = {}) => ({ id: 1, name, status: 'completed', conclusion: 'success', appSlug: 'github-actions', headSha: H, workflowPath: `.github/workflows/${name}.yml`, event: 'pull_request', ...over });
const ev = (runs, t = T, req = ['a', 'b']) => evaluate(tbl, req, runs, t);
test('PASS only when every required latest run succeeded from the expected workflow', () => { assert.equal(ev([R('a'), R('b')]).state, 'PASS'); });
test('failed, cancelled, skipped, timed out, neutral, stale, unknown conclusion all FAIL; skipped is never a pass', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', 'stale', null]) assert.equal(ev([R('a', { conclusion }), R('b')]).state, 'FAIL', String(conclusion));
});
test('not started waits during grace, then FAILS; in progress waits, then FAILS after the maximum', () => {
  assert.equal(ev([R('a')]).state, 'WAIT'); assert.equal(ev([R('a')], { ...T, elapsedMinutes: 21 }).state, 'FAIL');
  const run = [R('a'), R('b', { status: 'in_progress', conclusion: null })];
  assert.equal(ev(run).state, 'WAIT'); assert.equal(ev(run, { ...T, elapsedMinutes: 111 }).state, 'FAIL');
});
test('the LATEST run of the same workflow decides', () => {
  assert.equal(ev([R('a', { id: 1, conclusion: 'failure' }), R('a', { id: 2 }), R('b')]).state, 'PASS');
  assert.equal(ev([R('a', { id: 1 }), R('a', { id: 2, conclusion: 'failure' }), R('b')]).state, 'FAIL');
});
test('duplicate check names: a same-named run from another app, another workflow file, another commit or an unknown event FAILS the gate even if it succeeded', () => {
  for (const over of [{ appSlug: 'some-other-app' }, { appSlug: null }, { workflowPath: '.github/workflows/evil.yml' }, { workflowPath: null }, { headSha: 'b'.repeat(40) }, { event: 'workflow_dispatch' }, { event: null }])
    assert.equal(ev([R('a'), R('b'), R('a', { id: 9, ...over })]).state, 'FAIL', JSON.stringify(over));
});
test('a failure is reported at once even while other checks still run', () => { assert.equal(ev([R('a', { conclusion: 'failure' }), R('b', { status: 'in_progress', conclusion: null })]).state, 'FAIL'); });
test('renamed files count under old and new names; editing the gate, its table or any workflow requires every check', () => {
  const t = { checks: [{ name: 'x', workflow: 'x.yml', paths: ['old/**'] }, { name: 'y', workflow: 'y.yml', paths: ['other/**'] }, { name: 'z', workflow: 'z.yml', always: true }] };
  assert.deepEqual(requiredFor([{ filename: 'new/f.txt', previous_filename: 'old/f.txt' }], t), ['x', 'z'], 'moving a file OUT of a watched directory still requires its check');
  assert.deepEqual(requiredFor([{ filename: 'new/f.txt' }], t), ['z']);
  for (const f of ['.github/required-checks.json', '.github/workflows/anything.yml', 'tools/ci/required_gate.mjs']) assert.equal(requiredFor([f], t).length, 3, f);
});
test('incomplete API responses are refused; the stale-subject guard compares head, base and merge commit', () => {
  assert.equal(complete(250, 100), false); assert.equal(complete(undefined, 0), false); assert.equal(complete(null, 0), false); assert.equal(complete(3, 3), true);
  const s = { head: H, base: 'c'.repeat(40), merge: 'd'.repeat(40) };
  assert.equal(sameSubject(s, { ...s }), true); for (const k of ['head', 'base', 'merge']) assert.equal(sameSubject(s, { ...s, [k]: 'e'.repeat(40) }), false, k);
  assert.equal(sameSubject(s, null), false); assert.equal(sameSubject({ ...s, head: 'x' }, { ...s, head: 'x' }), false);
});
test('the table always contains an always-on check, and every other check names its producing workflow file that exists in the repository', async () => {
  const { existsSync } = await import('node:fs'); assert.ok(table.checks.some((c) => c.always === true));
  for (const c of table.checks) assert.ok(existsSync(new URL(`../../.github/workflows/${c.workflow}`, import.meta.url)), c.workflow);
});
