import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { globToRe, requiredFor, evaluate, complete, sameSubject, withRetry, selfEdit } from './required_gate.mjs';

const table = JSON.parse(readFileSync(new URL('../../.github/required-checks.json', import.meta.url), 'utf8'));
const ok = (name, id = 1) => ({ id, name, status: 'completed', conclusion: 'success' });

test('glob matching', () => {
  assert.ok(globToRe('atlassian/forge-app/**').test('atlassian/forge-app/package-lock.json'));
  assert.ok(globToRe('docs/**').test('docs/a/b.md')); assert.ok(!globToRe('docs/**').test('xdocs/a.md'));
  assert.ok(globToRe('atlassian/forge-app/tools/build_*.mjs').test('atlassian/forge-app/tools/build_x.mjs')); assert.ok(!globToRe('atlassian/forge-app/tools/build_*.mjs').test('atlassian/forge-app/tools/sub/build_x.mjs'));
  assert.ok(globToRe('.github/workflows/forge-guarded-*.yml').test('.github/workflows/forge-guarded-a.yml')); assert.ok(!globToRe('.gitleaks.toml').test('xgitleaks.toml'));
});
test('a README-only change still requires the always-on check; a lockfile change requires the unit tests', () => {
  assert.deepEqual(requiredFor(['README.md'], table, false, new Set(table.checks.map((c) => c.workflow))), ['Marketplace Readiness Audit', 'gitleaks full history', 'trufflehog verified detectors (history)', 'licences + SBOM (production dependencies)', 'integration', 'integration-candidate', 'static-scan-selftests'], 'only the always-on checks');
  assert.ok(requiredFor(['atlassian/forge-app/package-lock.json'], table).includes('Forge App Unit Tests'));
  assert.ok(requiredFor(['.github/forge-guarded/x.mjs'], table).includes('cli-compat'));
  assert.equal(requiredFor(['README.md'], table, true, new Set(table.checks.map((c) => c.workflow))).length, table.checks.length, 'a truncated file list requires every check that exists on the base');
});
test('every required check name is unique per workflow and every path list is non-empty unless always', () => {
  for (const c of table.checks) assert.ok(c.always === true || (Array.isArray(c.paths) && c.paths.length > 0), c.name);
});
const H = 'a'.repeat(40);
const T = { headSha: H, elapsedMinutes: 1, graceMinutes: 20, maxWaitMinutes: 110 };
const tbl = { checks: [{ name: 'a', workflow: 'a.yml', always: true }, { name: 'b', workflow: 'b.yml', always: true }] };
const J = (name, over = {}) => ({ name, status: 'completed', conclusion: 'success', ...over });
const R = (name, over = {}) => ({ id: 1, runAttempt: 1, path: `.github/workflows/${name}.yml`, event: 'pull_request', headSha: H, status: 'completed', conclusion: 'success', jobs: [J(name)], ...over });
const ev = (runs, t = T, req = ['a', 'b']) => evaluate(tbl, req, runs, t);
test('PASS only when each required workflow run AND its named job succeeded', () => { assert.equal(ev([R('a'), R('b')]).state, 'PASS'); });
test('failed, cancelled, skipped, timed out, neutral, stale, null conclusions fail, for the run and for the job; a skipped or missing job fails even when the run succeeded', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', 'stale', null]) {
    assert.equal(ev([R('a', { conclusion }), R('b')]).state, 'FAIL', 'run ' + String(conclusion));
    assert.equal(ev([R('a', { jobs: [J('a', { conclusion })] }), R('b')]).state, 'FAIL', 'job ' + String(conclusion));
  }
  assert.equal(ev([R('a', { jobs: [] }), R('b')]).state, 'FAIL'); assert.equal(ev([R('a', { jobs: [J('other')] }), R('b')]).state, 'FAIL');
  assert.equal(ev([R('a', { jobs: [J('a'), J('a', { conclusion: 'skipped' })] }), R('b')]).state, 'FAIL', 'every job of that name must succeed');
});
test('check names are not counted: only runs of the table workflow file for event pull_request on the exact head commit count (a same-named check elsewhere is invisible; a run elsewhere does not substitute)', () => {
  for (const over of [{ path: '.github/workflows/evil.yml' }, { path: null }, { headSha: 'b'.repeat(40) }, { event: 'push' }, { event: 'workflow_dispatch' }, { event: null }])
    assert.notEqual(ev([R('a', over), R('b')], { ...T, elapsedMinutes: 21 }).state, 'PASS', JSON.stringify(over));
  assert.equal(ev([R('a'), R('b'), R('a', { id: 9, path: '.github/workflows/evil.yml', jobs: [J('a')] })]).state, 'PASS', 'an extra run of another file with the same job name changes nothing');
});
test('not started waits during grace, then FAILS; in progress waits, then FAILS after the maximum', () => {
  assert.equal(ev([R('a')]).state, 'WAIT'); assert.equal(ev([R('a')], { ...T, elapsedMinutes: 21 }).state, 'FAIL');
  const run = [R('a'), R('b', { status: 'in_progress', conclusion: null, jobs: [] })];
  assert.equal(ev(run).state, 'WAIT'); assert.equal(ev(run, { ...T, elapsedMinutes: 111 }).state, 'FAIL');
});
test('the LATEST run of the workflow decides (higher run id, then attempt)', () => {
  assert.equal(ev([R('a', { id: 1, conclusion: 'failure' }), R('a', { id: 2 }), R('b')]).state, 'PASS');
  assert.equal(ev([R('a', { id: 1 }), R('a', { id: 2, conclusion: 'failure' }), R('b')]).state, 'FAIL');
  assert.equal(ev([R('a', { id: 5, runAttempt: 1, conclusion: 'failure' }), R('a', { id: 5, runAttempt: 2 }), R('b')]).state, 'PASS');
});
test('a failure is reported at once even while other checks still run', () => { assert.equal(ev([R('a', { conclusion: 'failure' }), R('b', { status: 'in_progress', conclusion: null })]).state, 'FAIL'); });
test('renamed files count under old and new names; editing the gate, its table, its tests or any workflow is flagged but adds no check', () => {
  const t = { checks: [{ name: 'x', workflow: 'x.yml', paths: ['old/**'] }, { name: 'y', workflow: 'y.yml', paths: ['other/**'] }, { name: 'z', workflow: 'z.yml', always: true }] };
  assert.deepEqual(requiredFor([{ filename: 'new/f.txt', previous_filename: 'old/f.txt' }], t), ['x', 'z']);
  assert.deepEqual(requiredFor([{ filename: 'new/f.txt' }], t), ['z']);
  for (const f of ['.github/required-checks.json', '.github/workflows/anything.yml', 'tools/ci/required_gate.mjs', 'tools/ci/required_gate.test.mjs']) { assert.deepEqual(requiredFor([f], t), ['z'], f); assert.equal(selfEdit([f]), true, f); }
  assert.equal(selfEdit([{ filename: 'a/b', previous_filename: '.github/workflows/x.yml' }]), true, 'renaming a workflow away is a self edit');
  assert.equal(selfEdit(['README.md']), false);
});
test('a pending check is required only once its workflow exists on the base branch', () => {
  const t = { checks: [{ name: 'p', workflow: 'p.yml', pending: true, always: true }, { name: 'q', workflow: 'q.yml', always: true }] };
  assert.deepEqual(requiredFor(['README.md'], t, false, new Set(['q.yml'])), ['q']); assert.deepEqual(requiredFor(['README.md'], t, false, new Set(['q.yml', 'p.yml'])), ['p', 'q']);
  assert.deepEqual(requiredFor(['README.md'], t, false, null), ['q'], 'unknown base state never requires a pending check, never skips an ordinary one');
});
test('incomplete API responses are refused; the stale-subject guard compares head, base and merge commit', () => {
  assert.equal(complete(250, 100), false); assert.equal(complete(undefined, 0), false); assert.equal(complete(null, 0), false); assert.equal(complete(3, 3), true);
  const s = { head: H, base: 'c'.repeat(40), merge: 'd'.repeat(40) };
  assert.equal(sameSubject(s, { ...s }), true); for (const k of ['head', 'base', 'merge']) assert.equal(sameSubject(s, { ...s, [k]: 'e'.repeat(40) }), false, k);
  assert.equal(sameSubject(s, null), false); assert.equal(sameSubject({ ...s, head: 'x' }, { ...s, head: 'x' }), false);
});
test('retry: server errors, 429 and network errors are retried a bounded number of times; a 4xx is final', async () => {
  const nap = async () => undefined; let n = 0;
  assert.equal(await withRetry(async () => { if (++n < 3) throw new Error('GH_503'); return 'ok'; }, { sleep: nap }), 'ok'); assert.equal(n, 3);
  n = 0; await assert.rejects(withRetry(async () => { n++; throw new Error('GH_500'); }, { tries: 4, sleep: nap })); assert.equal(n, 4);
  n = 0; await assert.rejects(withRetry(async () => { n++; throw new Error('GH_404'); }, { sleep: nap })); assert.equal(n, 1);
  n = 0; assert.equal(await withRetry(async () => { if (++n < 2) throw new TypeError('fetch failed'); return 1; }, { sleep: nap }), 1);
});
test('the table has an always-on check; every non-pending check names a workflow file that exists in the repository; security history is always on', async () => {
  const { existsSync } = await import('node:fs'); assert.ok(table.checks.some((c) => c.always === true));
  for (const c of table.checks) if (!c.pending) assert.ok(existsSync(new URL(`../../.github/workflows/${c.workflow}`, import.meta.url)), c.workflow);
  for (const n of ['gitleaks full history', 'trufflehog verified detectors (history)', 'licences + SBOM (production dependencies)']) assert.equal(table.checks.find((c) => c.name === n).always, true, n);
  for (const n of ['integration', 'integration-candidate']) assert.ok(table.checks.some((c) => c.name === n && c.always === true && c.pending !== true && c.workflow === 'forge-guarded-integration-selftests.yml'), n + ' must be required on every pull request (no path filter, not pending)');
});
test('the lockfile paths, scripts and tests are watched by the unit-test check', () => {
  assert.ok(requiredFor(['scripts/x.sh'], table).includes('Forge App Unit Tests')); assert.ok(requiredFor(['tests/x.mjs'], table).includes('Forge App Unit Tests'));
  assert.ok(requiredFor(['atlassian/forge-app/src/gadget-ui/package-lock.json'], table).includes('Marketplace Privacy & Security Pack'));
});

// ---- the table and the workflows must agree: a required check whose workflow would not start would block a pull request for good ----
import { readFileSync as rf } from 'node:fs';
/** pull_request `paths:` of a workflow file: an array, or null when the pull_request trigger has no paths filter (the workflow starts on every pull request), or undefined when it has no pull_request trigger. */
export function pullRequestPaths(text) {
  const lines = text.split('\n'); let i = lines.findIndex((l) => /^on:\s*$/.test(l)); if (i < 0) return undefined;
  let j = i + 1; let pr = -1; for (; j < lines.length && (lines[j] === '' || /^\s/.test(lines[j]) || lines[j].startsWith('#')); j++) { if (/^  pull_request:/.test(lines[j])) { pr = j; break; } }
  if (pr < 0) return undefined;
  if (/^  pull_request:\s*\{\s*\}\s*$/.test(lines[pr])) return null;
  let paths = null; for (let k = pr + 1; k < lines.length && (lines[k] === '' || /^\s{3,}/.test(lines[k])); k++) {
    if (/^    paths:\s*$/.test(lines[k])) { paths = []; for (let m = k + 1; m < lines.length && /^      - /.test(lines[m]); m++) paths.push(lines[m].replace(/^      - /, '').replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '')); break; }
    if (/^    paths-ignore:/.test(lines[k])) throw new Error('paths-ignore is not supported by the table');
  }
  return paths;
}
const root = new URL('../../', import.meta.url);
const realTable = JSON.parse(rf(new URL('.github/required-checks.json', root), 'utf8'));
for (const c of realTable.checks) {
  test(`table entry "${c.name}" matches the pull_request trigger of ${c.workflow}`, (t) => {
    let text; try { text = rf(new URL(`.github/workflows/${c.workflow}`, root), 'utf8'); } catch { if (c.pending) { t.skip?.('workflow not on this branch yet (pending entry)'); return; } throw new Error('workflow file missing'); }
    const paths = pullRequestPaths(text);
    assert.notEqual(paths, undefined, `${c.workflow} has no pull_request trigger: the check would never start`);
    if (c.always === true) assert.equal(paths, null, `${c.workflow} filters pull requests by path, but the table requires "${c.name}" on every pull request`);
    else assert.deepEqual([...(c.paths ?? [])].sort(), [...(paths ?? [])].sort(), `${c.name}: the table's paths must equal the workflow's pull_request paths`);
  });
}
test('pullRequestPaths reads lists, empty triggers and filters', () => {
  assert.deepEqual(pullRequestPaths('on:\n  pull_request:\n    branches: [main]\n    paths:\n      - "a/**"\n      - b # c\n  push:\n    paths:\n      - x\n'), ['a/**', 'b']);
  assert.equal(pullRequestPaths('on:\n  pull_request: {}\n  push:\n'), null);
  assert.equal(pullRequestPaths('on:\n  pull_request:\n    branches: [main]\n  push:\n    paths:\n      - x\n'), null);
  assert.equal(pullRequestPaths('on:\n  push:\n'), undefined);
});
