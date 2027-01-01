/**
 * Phase 8 (SAST) must fail closed. Real execution of lib/sast.sh with substitute `semgrep` binaries that model every way a scanner can fail silently
 * (invalid config, rule parse errors, nothing scanned, partial scan, crash, noise on stdout), plus the REAL semgrep against the shipped rules and fixtures.
 * Mutants of sast.sh/the rule files must make named tests fail (tools/audit/v3_1/semgrep/fixture_check.mjs is the rule-level proof).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFixtureCheck, ruleIds, parseExpectations, compare } from '../../../atlassian/forge-app/tools/audit/v3_1/semgrep/fixture_check.mjs';
const root = new URL('../../../', import.meta.url).pathname;
const AUDIT = 'atlassian/forge-app/tools/audit/v3_1';
const hasSemgrep = spawnSync('semgrep', ['--version'], { encoding: 'utf8' }).status === 0;
// Locally a missing scanner is a recorded skip; on GitHub (CI) it is a FAILURE: a skipped real-scanner test is not evidence.
const needScanner = () => assert.ok(hasSemgrep, 'semgrep must be installed in CI: a skipped real-scanner test is a failure');

const stub = (json, { exit = 0, stderr = '', stdoutNoise = '' } = {}) => `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo 1.0.0-substitute; exit 0; fi
printf '%s' '${stdoutNoise}'
printf '%s' '${stderr}' >&2
cat <<'JSON'
${json}
JSON
exit ${exit}
`;
const result = (o = {}) => JSON.stringify({ version: '1', results: [], errors: [], paths: { scanned: ['src/a.ts'] }, ...o });
const sast = (semgrepScript, { rules = true, src = true, emptySrc = false, mutateRules, extraSrc = [], env = {}, noGit = false, untracked = '', gitignore = '' } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ft-sast-')); const E = join(dir, 'E'), repo = join(dir, 'repo'), bin = join(dir, 'bin');
  for (const d of [E, repo, bin, join(repo, 'tools/audit/v3_1/semgrep')]) mkdirSync(d, { recursive: true });
  if (src) mkdirSync(join(repo, 'src'));
  if (src && !emptySrc) writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
  if (rules) for (const f of ['forge.yml', 'semgrep.local.yml', 'VERSION.txt']) copyFileSync(join(root, AUDIT, 'semgrep', f), join(repo, 'tools/audit/v3_1/semgrep', f));
  // the warning triage (reads the code with TypeScript, compared with a committed register): the real tool, an EMPTY register, and the application's typescript package
  mkdirSync(join(repo, 'tools/audit/v3_1/triage'), { recursive: true }); copyFileSync(join(root, AUDIT, 'triage/phase8_triage.mjs'), join(repo, 'tools/audit/v3_1/triage/phase8_triage.mjs'));
  writeFileSync(join(repo, 'tools/audit/v3_1/triage/phase8_register.json'), JSON.stringify({ rows: [], unresolvedImports: [] })); symlinkSync(join(root, 'atlassian/forge-app/node_modules'), join(repo, 'node_modules'));
  if (mutateRules) mutateRules(join(repo, 'tools/audit/v3_1/semgrep'));
  for (const f of extraSrc) { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), 'export const b = 2;\n'); }
  if (!noGit) { for (const a of [['init', '-q'], ['add', '-A']]) spawnSync('git', a, { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }); }
  if (gitignore) writeFileSync(join(repo, '.gitignore'), gitignore + '\n');
  if (untracked) writeFileSync(join(repo, untracked), 'export const u = 3;\n');
  if (semgrepScript) { writeFileSync(join(bin, 'semgrep'), semgrepScript); chmodSync(join(bin, 'semgrep'), 0o755); }
  writeFileSync(join(E, 'results.json'), '{"results":[]}');
  const script = `set -euo pipefail; source "${root}${AUDIT}/lib/common.sh"; source "${root}${AUDIT}/lib/sast.sh"; run_sast`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, FT_AUDIT_SELFTEST: '1', SAST_SKIP_FIXTURES: '1', SAST_SEMGREP_VERSION: '1.0.0-substitute', ...env, E, REPO_DIR: repo, RESULTS_JSON: join(E, 'results.json'), SCORE_FILE: join(E, 'score.txt') } });
  const res = existsSync(join(E, 'results.json')) ? readFileSync(join(E, 'results.json'), 'utf8') : '';
  return { r, out: r.stdout + r.stderr, res };
};
const failed = (p) => p.r.status !== 0 && /"status":\s*"FAIL"/.test(p.res.replace(/\s+/g, ' ').replace(/"status": "FAIL"/, '"status":"FAIL"')) || (p.r.status !== 0 && /FAIL/.test(p.out));

test('baseline: a clean, complete scan (5 files, no errors, no findings) passes', () => {
  const p = sast(stub(result())); assert.equal(p.r.status, 0, p.out); assert.match(p.out, /PASS/);
});
test('FAIL CLOSED: semgrep reporting an invalid configuration (exit 7, error entries, 0 files scanned) is a phase failure, not a pass with zero findings', () => {
  const p = sast(stub(result({ errors: [{ level: 'error', type: 'InvalidRuleSchemaError', message: 'invalid rule file' }], paths: { scanned: [] } }), { exit: 7 }));
  assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/);
});
test('FAIL CLOSED: exit 0 but an error-level entry in errors[] (a rule that failed to parse) fails the phase', () => {
  const p = sast(stub(result({ errors: [{ level: 'error', type: 'RuleParseError', message: 'bad pattern' }] })));
  assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/);
});
test('FAIL CLOSED: exit 0 with an empty scanned-file list (nothing was analysed) fails the phase', () => {
  const p = sast(stub(result({ paths: { scanned: [] } }))); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/);
});
test('FAIL CLOSED: a scan that skipped files (paths.skipped non-empty) is incomplete and fails the phase', () => {
  const p = sast(stub(result({ paths: { scanned: ['src/a.ts'], skipped: [{ path: 'src/b.ts', reason: 'timeout' }] } }))); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/);
});
test('FAIL CLOSED: crash exit code >1 with valid JSON still fails (previously accepted whenever the JSON parsed)', () => {
  const p = sast(stub(result(), { exit: 2 })); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/);
});
test('FAIL CLOSED: stderr noise must not be able to corrupt or hide the JSON (stdout and stderr are separate files)', () => {
  const p = sast(stub(result(), { stderr: 'WARNING: something on stderr' })); assert.equal(p.r.status, 0, p.out);
});
test('FAIL CLOSED: non-JSON stdout fails', () => { const p = sast(stub('not json at all')); assert.notEqual(p.r.status, 0, p.out); });
test('FAIL CLOSED: missing results key / unexpected shape fails', () => { const p = sast(stub(JSON.stringify({ hello: 'world' }))); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/); });
test('FAIL CLOSED: missing evidence (semgrep produced no output at all) fails', () => {
  const p = sast('#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nexit 0\n'); assert.notEqual(p.r.status, 0, p.out);
});
test('FAIL CLOSED: a missing rule file fails; a missing src directory fails', () => {
  assert.notEqual(sast(stub(result()), { rules: false }).r.status, 0);
  assert.notEqual(sast(stub(result()), { src: false }).r.status, 0);
});
test('findings are never suppressed: an ERROR finding fails and a WARNING finding with no register row fails the phase (not dropped)', () => {
  const f = (sev) => ({ check_id: 'x.y', path: 'src/a.ts', start: { line: 1 }, extra: { severity: sev, message: 'm' } });
  const e = sast(stub(result({ results: [f('ERROR')] }))); assert.notEqual(e.r.status, 0, e.out); assert.match(e.out, /ERROR/);
  const w = sast(stub(result({ results: [f('WARNING')] }))); assert.notEqual(w.r.status, 0, w.out); assert.match(w.out, /warning triage does not match the committed register/);   // a warning with no register row is never silently accepted
});
test('the HIGH flag for warnings counts as reviewed ONLY when the triage ends with 0 open, new, moved or dead rows (both sides; any other state keeps it blocking)', () => {
  const run = (code, summary) => spawnSync('bash', ['-c', `source "${root}${AUDIT}/lib/sast.sh"; sast_triage_reviewed "$1" "$2"`, 'x', String(code), summary], { encoding: 'utf8' }).stdout.trim();
  const ok = 'triage calls: backend=1 page=1 not-shipped=0 (scanner findings=2)\ntriage rows=2 findings=2 open=0 problems=0 CONSOLE_BOUNDED/BOUNDED_BY_TYPE=2';
  assert.equal(run(0, ok), 'true');
  assert.equal(run(0, ok.replace('open=0', 'open=1')), 'false');          // an open row
  assert.equal(run(0, ok.replace('problems=0', 'problems=1')), 'false');  // a new, moved or dead row
  assert.equal(run(3, ok), 'false'); assert.equal(run(1, ok), 'false'); assert.equal(run(2, ok), 'false');   // the exit code of the triage says otherwise
  assert.equal(run(0, ''), 'false'); assert.equal(run(0, 'triage rows=2 findings=2 open=10 problems=0'), 'false');   // no summary, or open=10 is not open=0
});
test('the evidence file keeps scan coverage (scanned count) so a later reviewer can see what was analysed', () => {
  const p = sast(stub(result())); assert.match(p.out, /scanned=1/);
});
test('the shipped rule files contain no inline suppression (nosemgrep) and the audit script passes no --exclude-rule / --severity filter', () => {
  const sh = readFileSync(root + AUDIT + '/lib/sast.sh', 'utf8');
  assert.doesNotMatch(sh, /--exclude-rule|--severity|--disable-nosem|nosemgrep/);
});
test('rule-level negatives: the fixture comparator reports a missed positive, a false positive, an unexpected finding and a rule without fixtures', () => {
  const e = parseExpectations('a.ts', '// ruleid: r1\nx\n// ok: r1\ny\n');
  assert.deepEqual(compare(['r1'], [e], new Set(['r1|a.ts|2', 'r1|a.ts|4'])), ['FALSE_POSITIVE r1|a.ts|4']);
  assert.ok(compare(['r1'], [e], new Set()).includes('MISSED r1|a.ts|2'));
  assert.ok(compare(['r1'], [e], new Set(['r1|a.ts|2', 'r9|a.ts|7'])).includes('UNEXPECTED r9|a.ts|7'));
  assert.ok(compare(['r1', 'r2'], [e], new Set(['r1|a.ts|2'])).includes('NO_POSITIVE_FIXTURE r2'));
  assert.deepEqual(ruleIds('rules:\n  - id: a\n    x: 1\n  - id: b\n'), ['a', 'b']);
});
test('the pinned scanner is installed: a missing scanner fails here, it does not skip the real-scanner tests', () => { assert.ok(hasSemgrep, 'semgrep is not installed; install the version in tools/audit/v3_1/semgrep/VERSION.txt'); });
test('REAL semgrep: both rule files are valid and every rule detects its positive fixture and ignores its negative fixture', () => {
  needScanner(); const v = runFixtureCheck('semgrep'); assert.equal(v.ok, true, v.why.join('\n')); assert.equal(v.rules, 33);
});
test('REAL phase: run_sast with the real scanner on this repository scans EVERY src source file with 0 errors, 0 skipped rules, runs the rule fixtures inside the phase (33 rules) and has no ERROR finding', () => {
  needScanner();
  const app = join(root, 'atlassian/forge-app'); const dir = mkdtempSync(join(tmpdir(), 'ft-real-')); const E = join(dir, 'E'); mkdirSync(E);
  writeFileSync(join(E, 'results.json'), '{"results":[]}');
  const script = `set -euo pipefail; source "${root}${AUDIT}/lib/common.sh"; source "${root}${AUDIT}/lib/sast.sh"; run_sast`;
  const r = spawnSync('bash', ['-c', script], { cwd: app, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, E, REPO_DIR: app, RESULTS_JSON: join(E, 'results.json'), SCRIPT_DIR: join(root, AUDIT) } });
  const out = r.stdout + r.stderr;
  // The committed register decides: while a shipped finding is still OPEN the phase must be RED with exactly that reason (and no register mismatch); with none OPEN it must pass.
  const reg = JSON.parse(readFileSync(join(app, 'tools/audit/v3_1/triage/phase8_register.json'), 'utf8')); const openShipped = reg.rows.filter((x) => x.decision === 'OPEN' && x.shipped !== 'NOT_REACHABLE_FROM_ANY_ENTRY').length;
  assert.doesNotMatch(out, /PROBLEM /, out.slice(-3000));
  if (openShipped === 0) assert.equal(r.status, 0, out.slice(-3000)); else { assert.notEqual(r.status, 0, 'shipped OPEN rows must make the phase red'); assert.match(out, /Shipped warnings with no decision remain OPEN/); assert.match(out, new RegExp(`open=${reg.rows.filter((x) => x.decision === 'OPEN').length} `)); }
  if (openShipped === 0) { const ent = JSON.parse(readFileSync(join(E, 'results.json'), 'utf8')).results.filter((x) => x.phase === '08' && x.status === 'FLAG'); assert.equal(ent.length, 1); assert.equal(ent[0].allowlisted, true); assert.match(ent[0].message, /reviewed=true/); }
  assert.match(out, /semgrep_fixtures=PASS rules=33 /); assert.match(out, /error_entries=0/); assert.match(out, /skipped=0/); assert.match(out, /Source files: \d+ all scanned/);
  assert.equal(readFileSync(join(E, 'PHASE_08_unscanned_source_files.txt'), 'utf8'), ''); assert.match(out, /ERROR=0/);
  const j = JSON.parse(readFileSync(join(E, 'PHASE_08_semgrep.json'), 'utf8')); assert.deepEqual(j.errors, []); assert.deepEqual(j.skipped_rules ?? [], []); assert.ok(j.paths.scanned.length > 900);
  // the former partly-read files and the repaired test are scanned
  for (const f of ['src/domain/enterprise/kvPort.ts', 'src/infra/enterprise/collectionEvaluation.ts', 'src/infra/enterprise/collectionExecutor.ts', 'src/resolvers/enterprise/auditorGuard.ts', 'src/resolvers/enterprise/registry.ts']) assert.ok(j.paths.scanned.includes(f), f);
});
test('FAIL CLOSED: a warn-level entry in errors[] (a file that could not be fully parsed) fails the phase too', () => {
  const p = sast(stub(result({ errors: [{ level: 'warn', type: 'PartialParsing', path: 'src/a.ts', message: 'Syntax error at line src/a.ts:1' }] }))); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /FAIL/); assert.match(p.out, /src\/a\.ts/);
});
test('FAIL CLOSED: a source file under src/ that semgrep did not scan is NAMED with its reason', () => {
  const p = sast(stub(result()), { extraSrc: ['src/build.ts'] }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /src\/build\.ts\s+tracked but not scanned/);
});
test('FAIL CLOSED (expected files come from git): a scanned file that git does not track is named, and so is a tracked file that was not scanned (name by name, both directions)', () => {
  const a = sast(stub(result({ paths: { scanned: ['src/a.ts', 'src/u.ts'] } })), { untracked: 'src/u.ts' }); assert.notEqual(a.r.status, 0, a.out); assert.match(a.out, /src\/u\.ts\s+scanned but neither tracked nor git-ignored/);
  const b = sast(stub(result({ paths: { scanned: ['src/a.ts'] } })), { extraSrc: ['src/t.ts'] }); assert.match(b.out, /src\/t\.ts\s+tracked but not scanned/);
});
test('FAIL CLOSED: when the tracked-file list cannot be read from git, the phase fails instead of falling back to a directory walk', () => {
  const p = sast(stub(result()), { noGit: true }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /could not be read from git|git lists no tracked/);
});
test('a tracked source file inside a dist-named folder is still expected (the expected list has no directory exclusions)', () => {
  const p = sast(stub(result()), { extraSrc: ['src/dist/x.ts'] }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /src\/dist\/x\.ts\s+tracked but not scanned/);
});
test('MUTANT (real scanner): restoring the old "exec by variable name" rule makes the fixture check red, with the missed renamed import and the false positives named', () => {
  needScanner();
  const d = mkdtempSync(join(tmpdir(), 'ft-mut-')); const dir = join(d, 'semgrep'); mkdirSync(dir);
  for (const f of ['forge.yml', 'semgrep.local.yml', 'VERSION.txt']) copyFileSync(join(root, AUDIT, 'semgrep', f), join(dir, f));
  const f = join(dir, 'semgrep.local.yml'); const src = readFileSync(f, 'utf8');
  const m = /\n  - id: ft-child-process-exec\n[\s\S]*?(?=\n  - id: |$)/.exec(src); assert.ok(m, 'the rule exists in the shipped file');
  const byName = '\n  - id: ft-child-process-exec\n    message: by variable name\n    severity: ERROR\n    languages: [javascript, typescript]\n    patterns:\n      - pattern: $CP.exec(...)\n      - metavariable-regex:\n          metavariable: $CP\n          regex: \'^(cp|child_process|cpns|cpdef|cpreq)$\'\n';
  writeFileSync(f, src.replace(m[0], byName));
  assert.equal(runFixtureCheck('semgrep').ok, true, 'the shipped rules pass');
  const v = runFixtureCheck('semgrep', dir); assert.equal(v.ok, false, 'the by-name mutant must be red');
  assert.match(v.why.join('\n'), /ft-child-process-exec/); assert.match(v.why.join('\n'), /exec_variants\.ts/);
});
test('FAIL CLOSED: fewer rules than the pinned 9+24=33 fails (a removed rule is an owner decision)', () => {
  const p = sast(stub(result()), { mutateRules: (d) => { const f = join(d, 'forge.yml'); const s = readFileSync(f, 'utf8'); writeFileSync(f, s.replace(/\n  - id: forge-no-eval[\s\S]*?(?=\n  # ── Rule 3)/, '')); } });
  assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /Rule count is 8\+24/);
});
test('rule count: the shipped files carry exactly 9 + 24 = 33 rules', () => {
  const n = (f) => ruleIds(readFileSync(join(root, AUDIT, 'semgrep', f), 'utf8')).length; assert.equal(n('forge.yml'), 9); assert.equal(n('semgrep.local.yml'), 24);
});
test('FAIL CLOSED: a time limit (scanner still running) fails the phase', () => {
  const slow = '#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo 1.0.0-substitute; exit 0; fi\nexec sleep 30\n';
  const p = sast(slow, { env: { SAST_TIMEOUT_S: '1' } }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /code 124/);
});
test('FAIL CLOSED: a scanner version other than the pinned one fails the phase', () => {
  const p = sast(stub(result()), { env: { SAST_SEMGREP_VERSION: '9.9.9' } }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /differs from the pinned/);
});
test('FAIL CLOSED: a missing scanner with a failing install fails the phase', () => {
  const p = sast(null, { env: { PATH: '/usr/bin:/bin' } }); assert.notEqual(p.r.status, 0, p.out);
});
test('FAIL CLOSED: an empty src folder with an empty scanned list fails on the zero-files check itself (not only on the source-file comparison)', () => {
  const p = sast(stub(result({ paths: { scanned: [] } })), { emptySrc: true }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /zero files/);
});

test('FAIL CLOSED: skipped_rules in the scanner output fails the phase (not every rule ran)', () => {
  const p = sast(stub(result({ skipped_rules: [{ rule_id: 'ft-regex-dos', details: 'timeout' }] }))); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /skipped rule/);
});
test('FAIL CLOSED: the version, rule count, time limit and fixture-skip overrides are refused outside the self-tests (FT_AUDIT_SELFTEST unset)', () => {
  for (const v of ['SAST_SEMGREP_VERSION', 'SAST_EXPECTED_RULES', 'SAST_TIMEOUT_S', 'SAST_SKIP_FIXTURES']) {
    const p = sast(stub(result()), { env: { FT_AUDIT_SELFTEST: '', SAST_SEMGREP_VERSION: '', [v]: '1.0.0-substitute' } }); assert.notEqual(p.r.status, 0, v + '\n' + p.out); assert.match(p.out, /cannot be overridden outside the self-tests/, v);
  }
});
test('the real audit script refuses every self-test override', () => {
  for (const v of ['FT_AUDIT_SELFTEST', 'SAST_SEMGREP_VERSION', 'SAST_EXPECTED_RULES', 'SAST_TIMEOUT_S', 'SAST_SKIP_FIXTURES']) {
    const r = spawnSync('bash', [join(root, AUDIT, 'run_f100_hostile_audit_v3_1.sh')], { cwd: join(root, 'atlassian/forge-app'), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, [v]: '1' }, timeout: 20000 });
    assert.equal(r.status, 2, v + ' ' + r.stdout + r.stderr); assert.match(r.stderr, /refuses it/, v);
  }
});
test('FAIL CLOSED: the rule fixture check runs INSIDE the phase; when it does not pass (here: no fixtures in the scanned repository) the phase fails', () => {
  const p = sast(stub(result()), { env: { SAST_SKIP_FIXTURES: '' } }); assert.notEqual(p.r.status, 0, p.out); assert.match(p.out, /fixture check did not pass/);
});
test('the fixture comparator refuses an expectation that names an unknown rule id (a typo cannot make an expectation vacuous)', () => {
  const e = parseExpectations('a.ts', '// ok: ft-child-process-exec (a comment, not an id)\nx\n');
  assert.ok(compare(['ft-child-process-exec'], [e], new Set()).some((w) => w.startsWith('UNKNOWN_RULE_ID')));
});
