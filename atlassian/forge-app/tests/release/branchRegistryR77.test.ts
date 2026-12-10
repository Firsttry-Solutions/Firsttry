// @ts-nocheck
/** R77 branch registry: negative and positive controls on throw-away git repositories, plus the real registry against the real history. */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = join(__dirname, '..', '..');
const R = await import(join(APP, 'tools/release/branch_registry_check.mjs'));
const dirs: string[] = [];
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (d, ...a) => execFileSync('git', a, { cwd: d, env: ENV, encoding: 'utf8' }).trim();
const commit = (d, f, m) => { writeFileSync(join(d, f), m + '\n'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', m); return git(d, 'rev-parse', 'HEAD'); };
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** main: A; old: A-B (superseded, integrated into main by merge); frozen: A-F (never merged); cp: A-C cherry-picked (-x) onto main. */
function fixture() {
  const d = mkdtempSync(join(tmpdir(), 'ft-br-')); dirs.push(d);
  git(d, 'init', '-q', '-b', 'main'); const a = commit(d, 'a', 'A');
  git(d, 'checkout', '-q', '-b', 'old'); const b = commit(d, 'b', 'B');
  git(d, 'checkout', '-q', '-b', 'frozen', a); const f = commit(d, 'f', 'F');
  git(d, 'checkout', '-q', '-b', 'cp', a); const c = commit(d, 'c', 'C');
  git(d, 'checkout', '-q', 'main'); git(d, 'merge', '-q', '--no-ff', 'old', '-m', 'merge old'); git(d, 'cherry-pick', '-x', c);
  const main = git(d, 'rev-parse', 'HEAD');
  const reg = { branches: [
    { name: 'old', tip: b, status: 'INTEGRATED_AND_SUPERSEDED', successor: main, successorInHead: true, integration: { kind: 'ancestor' } },
    { name: 'cp', tip: c, status: 'INTEGRATED_AND_SUPERSEDED', successor: main, successorInHead: true, integration: { kind: 'cherry-pick', commits: [c] } },
    { name: 'frozen', tip: f, status: 'FROZEN_RELEASE', mustNotBeAncestorOfHead: true },
    { name: 'main', tip: main, status: 'ACTIVE_MAINTAINED' } ] };
  return { d, a, b, c, f, main, reg };
}
const run = (x, reg = x.reg, head = 'HEAD') => R.checkRegistry(reg, { cwd: x.d, head });

describe('branch registry check', () => {
  it('POSITIVE: a consistent registry passes', () => { const r = run(fixture()); expect(r.problems).toEqual([]); expect(r.checked).toBe(4); });
  it('a frozen branch merged into the line without reclassification FAILS naming the branch', () => {
    const x = fixture(); git(x.d, 'merge', '-q', '--no-ff', 'frozen', '-m', 'accidental merge');
    const r = run(x); expect(r.problems.join('\n')).toMatch(/frozen \(FROZEN_RELEASE\): tip .* is contained in HEAD/);
  });
  it('a superseded entry whose tip is NOT an ancestor of its recorded successor FAILS', () => {
    const x = fixture(); x.reg.branches[0].tip = x.f; const r = run(x); expect(r.problems.join('\n')).toMatch(/old: tip .* is NOT an ancestor of its recorded successor/);
  });
  it('a cherry-pick claim without the -x trailer in HEAD FAILS', () => {
    const x = fixture(); x.reg.branches[1].integration.commits = [x.f]; const r = run(x); expect(r.problems.join('\n')).toMatch(/cp: no commit in HEAD carries/);
  });
  it('a successor that is not contained in the checked line FAILS', () => {
    const x = fixture(); git(x.d, 'checkout', '-q', 'frozen'); const r = run(x); expect(r.problems.join('\n')).toMatch(/successor .* is not contained in HEAD/);
  });
  it('malformed entries FAIL: unknown status, bad SHA, missing successor, duplicate, empty registry', () => {
    const x = fixture();
    expect(run(x, { branches: [{ name: 'a', tip: x.a, status: 'DONE' }] }).problems.join()).toMatch(/unknown status/);
    expect(run(x, { branches: [{ name: 'a', tip: 'abc', status: 'FROZEN_RELEASE' }] }).problems.join()).toMatch(/40-hex/);
    expect(run(x, { branches: [{ name: 'a', tip: x.a, status: 'INTEGRATED_AND_SUPERSEDED' }] }).problems.join()).toMatch(/needs a 40-hex successor/);
    expect(run(x, { branches: [x.reg.branches[3], x.reg.branches[3]] }).problems.join()).toMatch(/duplicate/);
    expect(run(x, { branches: [] }).problems.join()).toMatch(/fail-closed/);
  });
  it('an object that is not present locally is UNVERIFIABLE (not silently passing); the CLI --strict turns it into a failure', () => {
    const x = fixture(); x.reg.branches[2].tip = 'f'.repeat(40);
    const r = run(x); expect(r.problems).toEqual([]); expect(r.unverifiable.join()).toMatch(/frozen: tip object not present/);
    const reg = join(x.d, 'reg.json'); writeFileSync(reg, JSON.stringify(x.reg));
    let rc = 0; try { execFileSync('node', [join(APP, 'tools/release/branch_registry_check.mjs'), '--registry', reg, '--strict'], { cwd: x.d, stdio: 'pipe' }); } catch (e) { rc = e.status; }
    expect(rc).toBe(1);
  });
});

describe('the committed registry against the real history', () => {
  it('has every status represented, valid shape, and no problem in this checkout (objects absent in a shallow clone are tolerated here, enforced with --strict in CI)', () => {
    const reg = JSON.parse(readFileSync(join(APP, 'tools/release/branch_registry.json'), 'utf8'));
    expect(new Set(reg.branches.map((b) => b.status))).toEqual(new Set(R.STATUSES));
    const r = R.checkRegistry(reg, { cwd: APP, head: 'HEAD' });
    expect(r.problems).toEqual([]);
  });
});
