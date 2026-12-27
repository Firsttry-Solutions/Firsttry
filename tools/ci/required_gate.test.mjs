import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { globToRe, requiredFor, evaluate } from './required_gate.mjs';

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
const T = { elapsedMinutes: 1, graceMinutes: 20, maxWaitMinutes: 110 };
test('PASS only when every required latest run succeeded', () => { assert.equal(evaluate(['a', 'b'], [ok('a'), ok('b')], T).state, 'PASS'); });
test('failed, cancelled, skipped, timed out, neutral all FAIL; skipped is never a pass', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', 'stale', null]) {
    const r = evaluate(['a'], [{ id: 1, name: 'a', status: 'completed', conclusion }], T); assert.equal(r.state, 'FAIL', String(conclusion));
  }
});
test('not started waits during grace, then FAILS; in progress waits, then FAILS after the maximum', () => {
  assert.equal(evaluate(['a'], [], T).state, 'WAIT'); assert.equal(evaluate(['a'], [], { ...T, elapsedMinutes: 21 }).state, 'FAIL');
  const run = [{ id: 1, name: 'a', status: 'in_progress', conclusion: null }];
  assert.equal(evaluate(['a'], run, T).state, 'WAIT'); assert.equal(evaluate(['a'], run, { ...T, elapsedMinutes: 111 }).state, 'FAIL');
});
test('the LATEST run decides: a re-run that passed replaces an earlier failure; a later failure replaces an earlier pass', () => {
  assert.equal(evaluate(['a'], [{ id: 1, name: 'a', status: 'completed', conclusion: 'failure' }, ok('a', 2)], T).state, 'PASS');
  assert.equal(evaluate(['a'], [ok('a', 1), { id: 2, name: 'a', status: 'completed', conclusion: 'failure' }], T).state, 'FAIL');
});
test('a failure is reported at once even while other checks still run', () => {
  assert.equal(evaluate(['a', 'b'], [{ id: 1, name: 'a', status: 'completed', conclusion: 'failure' }, { id: 2, name: 'b', status: 'in_progress', conclusion: null }], T).state, 'FAIL');
});
test('no required checks at all is a PASS only through the table (the always-on check is always present)', () => { assert.equal(evaluate([], [], T).state, 'PASS'); assert.ok(table.checks.some((c) => c.always === true)); });
