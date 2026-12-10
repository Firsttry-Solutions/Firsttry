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

/** main: A; old: A-B (integrated into main by merge); frozen: A-F (never merged); cp: A-C cherry-picked (-x) onto main; unrec: A-U (never merged). */
function fixture() {
  const d = mkdtempSync(join(tmpdir(), 'ft-br-')); dirs.push(d);
  git(d, 'init', '-q', '-b', 'main'); const a = commit(d, 'a', 'A');
  git(d, 'checkout', '-q', '-b', 'old'); const b = commit(d, 'b', 'B');
  git(d, 'checkout', '-q', '-b', 'frozen', a); const f = commit(d, 'f', 'F');
  git(d, 'checkout', '-q', '-b', 'cp', a); const c = commit(d, 'c', 'C');
  git(d, 'checkout', '-q', '-b', 'unrec', a); const u = commit(d, 'u', 'U');
  git(d, 'checkout', '-q', 'main'); git(d, 'merge', '-q', '--no-ff', 'old', '-m', 'merge old'); git(d, 'cherry-pick', '-x', c);
  const main = git(d, 'rev-parse', 'HEAD');
  const reg = { schema: 2, defaultClass: 'UNRECONCILED', rules: [{ match: '^verify/', class: 'HISTORICAL_EVIDENCE' }],
    active: [{ name: 'main' }],
    frozen: [{ name: 'frozen', tip: f }], production: [],
    unreconciled: [{ name: 'unrec', tip: u, verdict: 'not reconciled', nextStep: 'review' }],
    obsolete: [
      { class: 'INTEGRATED_AND_SUPERSEDED', successor: main, via: 'ancestor', names: ['old'], tips: [b] },
      { class: 'INTEGRATED_AND_SUPERSEDED', successor: main, via: 'cherry-pick', commits: [c], names: ['cp'], tips: [c] } ],
    authorised: [] };
  return { d, a, b, c, f, u, main, reg };
}
const run = (x, reg = x.reg, head = 'HEAD') => R.checkRegistry(reg, { cwd: x.d, head });
const txt = (r) => r.problems.join('\n');

describe('branch registry check (schema 2)', () => {
  it('POSITIVE: a consistent registry passes (merged superseded stage with its successor, cherry-pick with trailer)', () => { const r = run(fixture()); expect(r.problems).toEqual([]); expect(r.checked).toBe(4); });
  it('a frozen branch merged into the line without a recorded reconciliation FAILS naming the branch', () => {
    const x = fixture(); git(x.d, 'merge', '-q', '--no-ff', 'frozen', '-m', 'accidental merge');
    expect(txt(run(x))).toMatch(/frozen \(FROZEN_RELEASE\): tip .* is contained in HEAD/);
  });
  it('an unreconciled branch merged without a recorded reconciliation FAILS', () => {
    const x = fixture(); git(x.d, 'merge', '-q', '--no-ff', 'unrec', '-m', 'merge unreconciled');
    expect(txt(run(x))).toMatch(/unrec \(UNRECONCILED\)/);
  });
  it('AUTHORISED reconciliation of the same merge passes; the authorisation needs sha, reason and approver', () => {
    const x = fixture(); git(x.d, 'merge', '-q', '--no-ff', 'unrec', '-m', 'merge unreconciled');
    x.reg.authorised = [{ sha: x.u, reason: 'reconciled against requirements X1..X3, verdict recorded', approver: 'owner decision ref 1' }];
    expect(run(x).problems).toEqual([]);
    x.reg.authorised = [{ sha: x.u, reason: 'short', approver: '' }];
    expect(txt(run(x))).toMatch(/authorised\[0\]: needs/);
  });
  it('LEGITIMATE shared ancestry is not a false blocker: a frozen tip that is an ancestor of an authorised base passes', () => {
    const x = fixture(); git(x.d, 'merge', '-q', '--no-ff', 'frozen', '-m', 'line built on the frozen base');
    const base = git(x.d, 'rev-parse', 'HEAD'); // authorised base descends from the frozen tip
    x.reg.authorised = [{ sha: base, reason: 'the line is legitimately built on this base (shared history)', approver: 'owner decision ref 2' }];
    expect(run(x).problems).toEqual([]);
  });
  it('a superseded stage merged WITHOUT its successor FAILS; with the successor in HEAD it passes', () => {
    const x = fixture(); git(x.d, 'checkout', '-q', '-b', 'line', x.a); git(x.d, 'merge', '-q', '--no-ff', 'old', '-m', 'stage only');
    const bad = run(x); expect(txt(bad)).toMatch(/old: superseded tip .* is contained in HEAD but its successor .* is not \(stage merged without its successor\)/);
    git(x.d, 'merge', '-q', '--no-ff', 'main', '-m', 'bring in the successor'); expect(run(x).problems.filter((p) => /^old:/.test(p))).toEqual([]);
  });
  it('a superseded tip that is NOT an ancestor of its recorded successor FAILS', () => {
    const x = fixture(); x.reg.obsolete[0].tips = [x.f]; expect(txt(run(x))).toMatch(/NOT an ancestor of its recorded successor/);
  });
  it('a cherry-pick claim without the -x trailer in HEAD FAILS', () => {
    const x = fixture(); x.reg.obsolete[1].commits = [x.f]; expect(txt(run(x))).toMatch(/no commit in HEAD carries/);
  });
  it('EXPERIMENTAL_OR_ABANDONED without stated evidence FAILS (never abandoned merely because integration is unproven)', () => {
    const x = fixture(); x.reg.obsolete.push({ class: 'EXPERIMENTAL_OR_ABANDONED', names: ['spike'], tips: [x.u] });
    expect(txt(run(x))).toMatch(/requires stated evidence/);
  });
  it('malformed registries FAIL: wrong schema, bad class, misaligned names, missing verdict, empty', () => {
    const x = fixture();
    expect(txt(run(x, { schema: 1 }))).toMatch(/schema must be 2/);
    expect(txt(run(x, { ...x.reg, obsolete: [{ class: 'FROZEN_RELEASE', tips: [x.f] }] }))).toMatch(/class not allowed/);
    expect(txt(run(x, { ...x.reg, obsolete: [{ class: 'HISTORICAL_EVIDENCE', names: ['a', 'b'], tips: [x.f] }] }))).toMatch(/misaligned/);
    expect(txt(run(x, { ...x.reg, unreconciled: [{ name: 'u', tip: x.u }] }))).toMatch(/needs verdict and nextStep/);
    expect(txt(run(x, { ...x.reg, frozen: [{ name: 'f', tip: 'abc' }] }))).toMatch(/40-hex/);
  });
  it('an object that is not present locally is UNVERIFIABLE (not silently passing); --strict turns it into a failure', () => {
    const x = fixture(); x.reg.obsolete[0].successor = 'e'.repeat(40);
    const r = run(x); expect(r.unverifiable.join()).toMatch(/successor object not present/);
    const reg = join(x.d, 'reg.json'); writeFileSync(reg, JSON.stringify(x.reg));
    let rc = 0; try { execFileSync('node', [join(APP, 'tools/release/branch_registry_check.mjs'), '--registry', reg, '--strict'], { cwd: x.d, stdio: 'pipe' }); } catch (e) { rc = e.status; }
    expect(rc).toBe(1);
  });
  it('classify: explicit entries win, then ordered rules, then the default (new branches need no registry upkeep)', () => {
    const x = fixture();
    expect(R.classify(x.reg, 'main')).toBe('ACTIVE_MAINTAINED'); expect(R.classify(x.reg, 'frozen')).toBe('FROZEN_RELEASE');
    expect(R.classify(x.reg, 'verify/anything')).toBe('HISTORICAL_EVIDENCE'); expect(R.classify(x.reg, 'brand-new')).toBe('UNRECONCILED');
  });
});

describe('the committed registry against the real history', () => {
  const reg = JSON.parse(readFileSync(join(APP, 'tools/release/branch_registry.json'), 'utf8'));
  it('is compact and well formed: every class represented, unreconciled entries carry a verdict, no obsolete group is mis-shaped', () => {
    const classes = new Set(['ACTIVE_MAINTAINED', 'FROZEN_RELEASE', 'PRODUCTION_MAINTENANCE', 'UNRECONCILED', ...reg.obsolete.map((g) => g.class)]);
    expect(classes).toEqual(new Set(R.CLASSES));
    expect(reg.unreconciled.every((e) => e.verdict && e.nextStep)).toBe(true);
    expect(reg.obsolete.filter((g) => g.class === 'EXPERIMENTAL_OR_ABANDONED').every((g) => g.evidence)).toBe(true);
    expect(JSON.stringify(reg).length).toBeLessThan(100000);
  });
  it('reports no problem for this checkout (objects absent in a shallow clone are tolerated here, enforced with --strict in CI)', () => {
    expect(R.checkRegistry(reg, { cwd: APP, head: 'HEAD' }).problems).toEqual([]);
  });
});
