// Honest results of the audit: a phase with an open part ends OPEN (never PASS), the open parts are listed one by one, OPEN changes no score, and a list that is missing or does not match is a FAIL.
// Run: node --test --test-force-exit .github/forge-guarded/selftest/audit_honest_results.selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const AUDIT = join(root, 'atlassian/forge-app/tools/audit/v3_1');
const bash = (script, E, libDir = join(AUDIT, 'lib')) => spawnSync('bash', ['-c', `set -uo pipefail; export E="${E}"; source "${libDir}/common.sh"; ${script}`], { encoding: 'utf8' });
const fresh = () => { const E = mkdtempSync(join(tmpdir(), 'ft-open-')); writeFileSync(join(E, 'results.json'), '{"results":[]}'); return E; };
const results = (E) => JSON.parse(readFileSync(join(E, 'results.json'), 'utf8')).results;
// the scenario every check below uses: phase 09 has an open part, phase 01 has none
const scenario = (libDir) => {
  const E = fresh(); const r = bash('phase_open 09 "a hosted case is missing" HOSTED; phase_open 09 "queue is a double" SIMULATED; phase_pass 09 "ran"; phase_pass 01 "ran"; open_check', E, libDir);
  return { E, r, res: results(E) };
};
test('a phase with an open part ends OPEN (not PASS), the list has one line for each open part, and the check prints the number, the list and "not production acceptance"', () => {
  const { E, r, res } = scenario();
  assert.equal(res.find((x) => x.phase === '09').status, 'OPEN'); assert.equal(res.find((x) => x.phase === '01').status, 'PASS');
  assert.equal(readFileSync(join(E, 'PHASE_OPEN.txt'), 'utf8'), '09|a hosted case is missing|HOSTED\n09|queue is a double|SIMULATED\n');
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /OPEN parts: 2/); assert.match(r.stdout, /CONDITIONAL_ACCEPT is not production acceptance/);
});
test('no open part: PASS and "OPEN parts: 0"', () => {
  const E = fresh(); const r = bash('phase_pass 09 "ran"; open_check', E); assert.equal(results(E)[0].status, 'PASS'); assert.match(r.stdout, /OPEN parts: 0/); assert.equal(existsSync(join(E, 'PHASE_OPEN.txt')), false);
});
test('a missing list, an open phase with no line, a line for a phase that is not open, and a list with no open phase are each a FAIL (open_check returns 1)', () => {
  const missing = fresh(); writeFileSync(join(missing, 'results.json'), JSON.stringify({ results: [{ phase: '09', status: 'OPEN', message: 'm' }] })); assert.equal(bash('open_check', missing).status, 1);
  const unlisted = fresh(); writeFileSync(join(unlisted, 'results.json'), JSON.stringify({ results: [{ phase: '09', status: 'OPEN' }, { phase: '07', status: 'OPEN' }] })); writeFileSync(join(unlisted, 'PHASE_OPEN.txt'), '09|x|HOSTED\n'); const u = bash('open_check', unlisted); assert.equal(u.status, 1); assert.match(u.stdout, /phase 07 ends OPEN with no line/);
  const stray = fresh(); writeFileSync(join(stray, 'results.json'), JSON.stringify({ results: [{ phase: '09', status: 'OPEN' }, { phase: '01', status: 'PASS' }] })); writeFileSync(join(stray, 'PHASE_OPEN.txt'), '09|x|HOSTED\n01|y|HOSTED\n'); const s = bash('open_check', stray); assert.equal(s.status, 1); assert.match(s.stdout, /phase 01, which does not end OPEN/);
  const none = fresh(); writeFileSync(join(none, 'PHASE_OPEN.txt'), '09|x|HOSTED\n'); assert.equal(bash('open_check', none).status, 1);
  const unreadable = fresh(); writeFileSync(join(unreadable, 'results.json'), 'not json'); assert.equal(bash('open_check', unreadable).status, 1);
});
test('the kind of an open part must be SIMULATED, HOSTED or NOT RUN, and the text one line without "|"', () => {
  for (const bad of ['phase_open 09 "x" PASS', 'phase_open 09 "a|b" HOSTED', 'phase_open 09 "" HOSTED']) { const E = fresh(); assert.notEqual(bash(bad, E).status, 0, bad); }
});
test('OPEN changes no score and no pass mark: the same results with OPEN or with PASS give the same final score line', () => {
  const run = (status) => { const E = fresh(); writeFileSync(join(E, 'results.json'), JSON.stringify({ results: [{ phase: '09', status, message: 'm', severity: '' }, { phase: '01', status: 'PASS', message: 'm', severity: '' }] }));
    return spawnSync('bash', ['-c', `set -uo pipefail; export E="${E}"; source "${AUDIT}/lib/common.sh"; source "${AUDIT}/lib/scoring.sh"; compute_final_score`], { encoding: 'utf8' }).stdout.trim(); };
  const a = run('OPEN'), b = run('PASS'); assert.ok(/^\d+\|/.test(a), a); assert.equal(a, b);
});
test('MUTANT: if an open phase were written as PASS, the check and the scenario are red', () => {
  const lib = mkdtempSync(join(tmpdir(), 'ft-mut-')); const src = readFileSync(join(AUDIT, 'lib/common.sh'), 'utf8');
  assert.ok(src.includes('write_json_result "$phase" "OPEN"')); writeFileSync(join(lib, 'common.sh'), src.replace('write_json_result "$phase" "OPEN"', 'write_json_result "$phase" "PASS"'));
  const { res, r } = scenario(lib); assert.equal(res.find((x) => x.phase === '09').status, 'PASS'); assert.notEqual(r.status, 0, 'open_check must fail when an open phase is reported as PASS but the list names it');
});
// ---- every phase named in the review records its open parts in its own script; a removed phase_open line is red ----
const PHASES = { '02': 'lib/secrets.sh', '07': 'lib/runtime.sh', '08': 'lib/sast.sh', '09': 'lib/quota.sh', '11': 'lib/legal.sh' };
const recordsOpen = (text, ph) => new RegExp(`phase_open "${ph}" `).test(text);
test('phases 02, 07, 08, 09 and 11 each record an open part with phase_open; phase 01 prints the real numbers; the phase 07 skip is no longer "PASS_WITH_SKIPS"', () => {
  for (const [ph, f] of Object.entries(PHASES)) assert.ok(recordsOpen(readFileSync(join(AUDIT, f), 'utf8'), ph), `phase ${ph} must record its open part`);
  const sc = readFileSync(join(AUDIT, 'lib/supply_chain.sh'), 'utf8'); assert.match(sc, /phase_pass "01" ".*\$\{low_vulns\} low.*\$\{total_dupes\}/); assert.doesNotMatch(sc, /no vulns, no dupes/);
  assert.doesNotMatch(readFileSync(join(AUDIT, 'lib/runtime.sh'), 'utf8'), /PASS_WITH_SKIPS" "/);
});
test('phase 11 run with the setting the audit itself uses (outside links switched off) ends OPEN and names the links; it is not a PASS', () => {
  const audit = readFileSync(join(AUDIT, 'run_f100_hostile_audit_v3_1.sh'), 'utf8'); assert.match(audit, /^export FT_SKIP_EXTERNAL_LINKS=1$/m);
  const E = fresh(); const repo = mkdtempSync(join(tmpdir(), 'ft-legal-')); const r = bash(`export REPO_DIR="${repo}" FT_SKIP_EXTERNAL_LINKS=1 RESULTS_JSON="${E}/results.json"; source "${AUDIT}/lib/legal.sh"; run_legal; open_check`, E);
  assert.equal(r.status, 0, r.stdout + r.stderr); const last = results(E).filter((x) => x.phase === '11' && x.status !== 'FLAG'); assert.deepEqual(last.map((x) => x.status), ['OPEN']);
  assert.match(readFileSync(join(E, 'PHASE_OPEN.txt'), 'utf8'), /^11\|outside links were not opened[^|\n]*\|NOT RUN$/m);
});
// ---- a search that did not run is a FAIL, never a clean result ----
const libWith = (file, from, to) => { const d = mkdtempSync(join(tmpdir(), 'ft-lib-')); for (const n of readdirSync(join(AUDIT, 'lib'))) copyFileSync(join(AUDIT, 'lib', n), join(d, n)); if (file) { const s = readFileSync(join(d, file), 'utf8'); assert.ok(s.includes(from), from); writeFileSync(join(d, file), s.split(from).join(to)); } return d; };
const brokenRg = () => { const d = mkdtempSync(join(tmpdir(), 'ft-rg-')); writeFileSync(join(d, 'rg'), '#!/bin/sh\nexit 2\n', { mode: 0o755 }); return d; };
const app = () => { const d = mkdtempSync(join(tmpdir(), 'ft-app-')); mkdirSync(join(d, 'src')); mkdirSync(join(d, 'node_modules')); writeFileSync(join(d, 'src/a.ts'), 'export const a = 1;\n'); return d; };
const runPhase = (fn, file, { path = '', lib = join(AUDIT, 'lib'), repo = app(), exc = '' } = {}) => { const E = fresh(); const r = bash(`set -e; export REPO_DIR="${repo}"; ${exc ? `export FT_AUDIT_SECRET_EXCEPTIONS="${exc}"; ` : ''}${path ? `export PATH="${path}:$PATH"; ` : ''}source "${lib}/${file}"; ${fn}`, E, lib); return { E, r, res: results(E) }; };
const end = (x, ph) => x.res.filter((y) => y.phase === ph && y.status !== 'FLAG').map((y) => y.status);
test('a phase whose searches did not run (ripgrep answers 2) ends FAIL and lists them; with a working ripgrep the same phase passes', () => {
  for (const [ph, fn, f] of [['04', 'run_exfiltration', 'exfiltration.sh'], ['05', 'run_forge_specific', 'forge_specific.sh']]) {
    const good = runPhase(fn, f); assert.deepEqual(end(good, ph), ['PASS'], good.r.stdout + good.r.stderr);
    const bad = runPhase(fn, f, { path: brokenRg() }); assert.deepEqual(end(bad, ph), ['FAIL']); assert.notEqual(bad.r.status, 0); assert.match(readFileSync(join(bad.E, `PHASE_${ph}_searches_not_run.txt`), 'utf8'), /^rc=2\|/m);
    const mut = runPhase(fn, f, { path: brokenRg(), lib: libWith('common.sh', '"$rc" -ge 2', '"$rc" -ge 99') }); assert.deepEqual(end(mut, ph), ['PASS'], 'MUTANT: without the record the broken search reads as a clean PASS, and the line above is red');
  }
});
test('a search that finds nothing (ripgrep answers 1) is a result, not a failure; also inside $( ), a pipe and "|| true"', () => {
  const E = fresh(); const r = bash('phase_start 09 x >/dev/null; a=$(rg zzz /etc/hostname 2>/dev/null || true); b=$(echo q | rg zzz || true); phase_pass 09 ok', E); assert.equal(results(E)[0].status, 'PASS', r.stdout + r.stderr);
  const F = fresh(); bash('phase_start 09 x >/dev/null; a=$(echo q | rg "(" 2>/dev/null | head -1 || true); phase_pass 09 ok', F); assert.equal(results(F)[0].status, 'FAIL');
});
// one planted find for each of the 15 patterns of phase 02; the samples are built here so that this file holds no secret-shaped text
const J = () => ['eyJ' + 'abc123', 'def456', 'ghi789'].join('.');
const SAMPLES = [
  J(), 'Bearer ' + J(), '-'.repeat(5) + 'BEGIN PRIVATE ' + 'KEY' + '-'.repeat(5), 'ghp' + '_' + 'Ab1'.repeat(12), 'github' + '_pat_' + 'Ab1_'.repeat(8),
  'xox' + 'b-' + '1234567891', 'sk' + '_live_' + 'Qw3'.repeat(8), 'rk' + '_live_' + 'Qw3'.repeat(8), 'AK' + 'IA' + 'Q1W2E3R4T5Y6U7I8', 'AT' + 'BB' + 'Qw3rTy7uIo9pAs',
  ...['password', 'secret', 'api_key', 'private_key', 'bearer_token'].map((n) => `const ${n} = "${'Qw3rTy7uIo9pAsDf5gHj'}";`),
];
const gitIn = (repo, ...a) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a]).status, 0, a.join(' '));
const cleanRepo = () => { const repo = app(); gitIn(repo, 'init', '-q'); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'x'); return repo; };
test('phase 02: the clean tree is OPEN (never PASS) and names only what was not run (trufflehog, history bound); the old "first pattern only" line is gone', () => {
  const clean = runPhase('run_secrets', 'secrets.sh', { repo: cleanRepo() }); assert.deepEqual(end(clean, '02'), ['OPEN'], clean.r.stdout + clean.r.stderr);
  const open = readFileSync(join(clean.E, 'PHASE_OPEN.txt'), 'utf8'); assert.doesNotMatch(open, /only the first of its/);
  if (spawnSync('sh', ['-c', 'command -v trufflehog']).status !== 0) assert.match(open, /^02\|trufflehog was not run[^|\n]*\|NOT RUN$/m);
  assert.equal(SAMPLES.length, 15);
});
test('phase 02: each of the 15 patterns finds its own planted find, once in a file of the tree and once in an old commit (removed since); each ends FAIL', () => {
  SAMPLES.forEach((sample, i) => {
    const inFile = cleanRepo(); writeFileSync(join(inFile, 'src/k.ts'), sample + '\n');
    const f = runPhase('run_secrets', 'secrets.sh', { repo: inFile }); assert.deepEqual(end(f, '02'), ['FAIL'], `pattern ${i + 1} in a file: ` + f.r.stdout.slice(-400));
    assert.match(readFileSync(join(f.E, 'PHASE_02_secrets_findings.txt'), 'utf8'), /\[WT SECRET\]/, `pattern ${i + 1} in a file`);
    const old = cleanRepo(); writeFileSync(join(old, 'src/k.ts'), sample + '\n'); gitIn(old, 'add', '.'); gitIn(old, 'commit', '-qm', 'add'); gitIn(old, 'rm', '-q', 'src/k.ts'); gitIn(old, 'commit', '-qm', 'remove');
    const h = runPhase('run_secrets', 'secrets.sh', { repo: old }); assert.deepEqual(end(h, '02'), ['FAIL'], `pattern ${i + 1} in an old commit: ` + h.r.stdout.slice(-400));
    assert.match(readFileSync(join(h.E, 'PHASE_02_secrets_findings.txt'), 'utf8'), /HISTORY SECRETS FOUND/, `pattern ${i + 1} in an old commit`);
  });
});
// ---- exceptions: one entry for each find (commit, path, sha256 of the whole line, class, reason); no cut, no word filter ----
import { createHash } from 'node:crypto';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const COVERED = Array.from({ length: 10 }, (_, i) => `aws_${i} = "${'AK' + 'IA' + 'Q1W2E3R4T5Y6U7I' + i}"`);
const entryOf = (object, path, line, extra = {}) => ({ kind: 'commit', object, path, lineSha256: sha('+' + line), class: 'SYNTHETIC_FIXTURE', reason: 'invented value of a self-test', ...extra });
const excFile = (entries) => { const f = join(mkdtempSync(join(tmpdir(), 'ft-exc-')), 'e.json'); writeFileSync(f, JSON.stringify({ schema: 1, entries })); return f; };
const planted = (lines, path = 'docs/n.md') => { const repo = cleanRepo(); mkdirSync(join(repo, 'docs'), { recursive: true }); writeFileSync(join(repo, path), lines.join('\n') + '\n'); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'add'); const c = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(); return { repo, commit: c }; };
const summaryOf = (r) => JSON.parse(readFileSync(join(r.E, 'PHASE_02_exceptions_summary.json'), 'utf8'));
test('phase 02 exceptions: a planted key after ten covered lines is found (no cut at ten); with all eleven covered the phase is OPEN and says how many finds entries covered; never PASS', () => {
  const lines = [...COVERED, `k = "${SAMPLES[2]}"`]; const { repo, commit } = planted(lines);
  const ten = COVERED.map((l) => entryOf(commit, 'docs/n.md', l));
  const r1 = runPhase('run_secrets', 'secrets.sh', { repo, exc: excFile(ten) }); assert.deepEqual(end(r1, '02'), ['FAIL'], r1.r.stdout.slice(-300)); assert.equal(summaryOf(r1).uncovered, 1);
  const all = runPhase('run_secrets', 'secrets.sh', { repo, exc: excFile([...ten, entryOf(commit, 'docs/n.md', lines[10], { class: 'STRUCTURALLY_INVALID_NON_CREDENTIAL' })]) });
  assert.deepEqual(end(all, '02'), ['OPEN'], all.r.stdout.slice(-400)); assert.equal(summaryOf(all).covered, 11); assert.match(all.r.stdout, /"covered":11/);
  // MUTANT: the old cut of ten lines hides the eleventh find
  const cut = runPhase('run_secrets', 'secrets.sh', { repo, exc: excFile(ten), lib: libWith('secret_find_lines.sh', '"${FT_ARGS[@]}" "$3" 2>/dev/null) || true', '"${FT_ARGS[@]}" "$3" 2>/dev/null | head -10) || true') }); assert.notDeepEqual(end(cut, '02'), ['FAIL'], 'MUTANT: with the cut the planted key is not reported');
});
test('phase 02 exceptions: a covered line with one character changed, and the same line in a new commit, are finds again', () => {
  const { repo, commit } = planted(COVERED); const ex = excFile(COVERED.map((l) => entryOf(commit, 'docs/n.md', l)));
  assert.deepEqual(end(runPhase('run_secrets', 'secrets.sh', { repo, exc: ex }), '02'), ['OPEN']);
  const changed = planted(COVERED.map((l, i) => (i === 3 ? l.replace('Q1W2', 'Q1W3') : l))); const exC = excFile(COVERED.map((l) => entryOf(changed.commit, 'docs/n.md', l)));
  assert.deepEqual(end(runPhase('run_secrets', 'secrets.sh', { repo: changed.repo, exc: exC }), '02'), ['FAIL'], 'one changed character: the entry no longer fits');
  const again = planted(COVERED); assert.notEqual(again.commit, commit);
  assert.deepEqual(end(runPhase('run_secrets', 'secrets.sh', { repo: again.repo, exc: ex }), '02'), ['FAIL'], 'the same lines in a new commit are not covered by the old entries');
  // MUTANTS: a match that ignores the line hash, or the commit, would cover both
  const look = (expr) => libWith('secret_exceptions.mjs', '  const i = byKey.get(k);', `  const i = byKey.get(k) ?? ${expr};`);
  const noHash = runPhase('run_secrets', 'secrets.sh', { repo: changed.repo, exc: exC, lib: look("[...byKey.entries()].find(([x]) => x.startsWith([f.kind, f.object, f.path, ''].join('\\u0001')))?.[1]") }); assert.notDeepEqual(end(noHash, '02'), ['FAIL'], 'MUTANT without the line hash');
  const noObj = runPhase('run_secrets', 'secrets.sh', { repo: again.repo, exc: ex, lib: look("[...byKey.entries()].find(([x]) => x.endsWith('\\u0001' + f.sha))?.[1]") }); assert.notDeepEqual(end(noObj, '02'), ['FAIL'], 'MUTANT without the commit');
});
test('phase 02 exceptions: a bad entry, a double entry, a class that may never be excepted, a path under src, a wildcard path and secret-like text in the file each end FAIL', () => {
  const { repo, commit } = planted(COVERED); const good = COVERED.map((l) => entryOf(commit, 'docs/n.md', l));
  const variants = {
    double: [...good, good[0]], genuine: good.map((e, i) => (i === 0 ? { ...e, class: 'GENUINE_CREDENTIAL' } : e)), unresolved: good.map((e, i) => (i === 0 ? { ...e, class: 'UNRESOLVED' } : e)),
    unknownClass: good.map((e, i) => (i === 0 ? { ...e, class: 'LOOKS_FINE' } : e)), wildcard: good.map((e, i) => (i === 0 ? { ...e, path: 'docs/*' } : e)), src: good.map((e, i) => (i === 0 ? { ...e, path: 'src/a.ts' } : e)),
    extraField: good.map((e, i) => (i === 0 ? { ...e, any: true } : e)), shortObject: good.map((e, i) => (i === 0 ? { ...e, object: commit.slice(0, 12) } : e)), noReason: good.map((e, i) => (i === 0 ? { ...e, reason: '' } : e)),
    secretText: good.map((e, i) => (i === 0 ? { ...e, reason: `copied ${SAMPLES[2]}` } : e)),
  };
  for (const [name, entries] of Object.entries(variants)) assert.deepEqual(end(runPhase('run_secrets', 'secrets.sh', { repo, exc: excFile(entries) }), '02'), ['FAIL'], name);
});
// ---- no raw value in the evidence folder or the output; the search of src has no word filter and no cut; all tags are searched ----
const everyFileText = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => readFileSync(join(d.parentPath ?? d.path, d.name), 'utf8')).join('\n');
const withTagAndOldCommit = (key) => { const repo = cleanRepo(); writeFileSync(join(repo, 'src/k.ts'), `const a = "${key}";\n`); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'add'); gitIn(repo, 'rm', '-q', 'src/k.ts'); gitIn(repo, 'commit', '-qm', 'remove'); gitIn(repo, 'tag', '-a', 'v1', '-m', `tag text ${key}`); writeFileSync(join(repo, 'src/k.ts'), `const b = "${key}";\n`); return repo; };
test('phase 02 evidence: a planted key in src, in an old commit and in a tag message: its text stands in no file of the evidence folder and not in the output; the places, pattern numbers and hashes do', () => {
  const KEY = SAMPLES[2]; const repo = withTagAndOldCommit(KEY); const r = runPhase('run_secrets', 'secrets.sh', { repo }); assert.deepEqual(end(r, '02'), ['FAIL']);
  const all = everyFileText(r.E) + '\n' + r.r.stdout + r.r.stderr; assert.ok(!all.includes(KEY), 'the key text is in the evidence or the output'); assert.ok(!all.includes(KEY.slice(0, 16)), 'the start of the key is in the evidence or the output');
  const report = readFileSync(join(r.E, 'PHASE_02_finds_report.txt'), 'utf8'); assert.match(report, /^commit [0-9a-f]{40} \S+ pattern \d+ sha256 [0-9a-f]{64} NOT COVERED$/m); assert.match(report, /^tag [0-9a-f]{40} \(message\) pattern \d+ sha256 [0-9a-f]{64} NOT COVERED$/m);
  assert.match(readFileSync(join(r.E, 'PHASE_02_secrets_findings.txt'), 'utf8'), /^\[WT SECRET\] src\/k\.ts:1 pattern \d+ sha256 [0-9a-f]{64} NOT COVERED/m);
  // MUTANT: a raw line written again is found by the same check
  const raw = runPhase('run_secrets', 'secrets.sh', { repo, lib: libWith('secret_find_lines.sh', "printf '%s\\t%s\\t%s\\t%s\\t%s\\n' \"$1\" \"$2\" \"$p\" \"$(ft_linehash \"$t\")\" \"$(ft_patnums \"$t\")\" >> \"$4\"", "printf '%s\\t%s\\t%s\\t%s\\t%s\\n' \"$1\" \"$2\" \"$p\" \"$(ft_linehash \"$t\")\" \"$(ft_patnums \"$t\")\" >> \"$4\"; printf '%s\\n' \"$t\" >> \"$4.raw\"") });
  assert.ok(everyFileText(raw.E).includes(KEY), 'MUTANT with a raw line written must be visible to the check');
});
test('phase 02 src search: no word filter and no cut: a key with the word EXAMPLE and a fifth match in one file are both finds; all tags are searched', () => {
  const repo = cleanRepo(); const lines = Array.from({ length: 6 }, (_, i) => `const k${i} = "${'AK' + 'IA' + 'Q1W2E3R4T5Y6U7I' + i}";`); writeFileSync(join(repo, 'src/k.ts'), lines.join('\n') + '\nconst ex = "' + SAMPLES[2] + '_EXAMPLE";\n');
  const r = runPhase('run_secrets', 'secrets.sh', { repo }); assert.deepEqual(end(r, '02'), ['FAIL']); const n = (readFileSync(join(r.E, 'PHASE_02_secrets_findings.txt'), 'utf8').match(/^\[WT SECRET\] src\/k\.ts:\d+ /gm) ?? []).length; assert.ok(n >= 7, `all matches are reported, got ${n}`);
  const many = cleanRepo(); for (let i = 0; i < 101; i++) gitIn(many, 'tag', '-a', `t${i}`, '-m', `m${i}`); writeFileSync(join(many, 'note.txt'), 'x\n'); gitIn(many, 'add', '.'); gitIn(many, 'commit', '-qm', 'n'); gitIn(many, 'tag', '-a', 'last', '-m', `m ${SAMPLES[2]}`);
  const t = runPhase('run_secrets', 'secrets.sh', { repo: many }); assert.deepEqual(end(t, '02'), ['FAIL'], 'the tag after the hundredth is searched'); assert.match(readFileSync(join(t.E, 'PHASE_02_finds_report.txt'), 'utf8'), /^tag /m);
});
// ---- a search that stops half way, merge commits, NUL bytes, the exceptions file named ----
const killAfterFirst = (kind) => libWith('secret_find_lines.sh', 'ft_emit_finds() {', `ft_emit_finds() { if [ "$1" = ${kind} ]; then if [ -e "$4.k" ]; then kill -9 $$; fi; : > "$4.k"; fi;`);
test('phase 02: a history search or a tag search killed half way (exit 137) is a FAIL that names it; with the kill taken out the phase is not FAIL', () => {
  const repo = cleanRepo(); for (const n of ['a', 'b']) { writeFileSync(join(repo, `${n}.txt`), `${n}\n`); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', n); }
  const h = runPhase('run_secrets', 'secrets.sh', { repo, lib: killAfterFirst('commit') }); assert.deepEqual(end(h, '02'), ['FAIL']); assert.match(readFileSync(join(h.E, 'PHASE_02_searches_not_run.txt'), 'utf8'), /^rc=137\|history search did not finish/m);
  gitIn(repo, 'tag', '-a', 't1', '-m', 'one'); gitIn(repo, 'tag', '-a', 't2', '-m', 'two');
  const t = runPhase('run_secrets', 'secrets.sh', { repo, lib: killAfterFirst('tag') }); assert.deepEqual(end(t, '02'), ['FAIL']); assert.match(readFileSync(join(t.E, 'PHASE_02_searches_not_run.txt'), 'utf8'), /^rc=137\|tag search did not finish/m);
  assert.notDeepEqual(end(runPhase('run_secrets', 'secrets.sh', { repo }), '02'), ['FAIL'], 'without the kill the same repository is not FAIL');
});
test('phase 02: a find in a merge commit ("diff --cc") has the path of its file; a NUL byte in a src file does not hide later lines (rg -a)', () => {
  const repo = cleanRepo(); const br = () => spawnSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim(); const main = br();
  writeFileSync(join(repo, 'm.txt'), 'base\n'); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'base'); gitIn(repo, 'checkout', '-qb', 'side'); writeFileSync(join(repo, 'm.txt'), 'side\n'); gitIn(repo, 'commit', '-qam', 'side');
  gitIn(repo, 'checkout', '-q', main); writeFileSync(join(repo, 'm.txt'), 'main\n'); gitIn(repo, 'commit', '-qam', 'main'); spawnSync('git', ['-C', repo, 'merge', '--no-edit', 'side'], { encoding: 'utf8' });
  writeFileSync(join(repo, 'm.txt'), `resolved\nk = "${SAMPLES[2]}"\n`); gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'merge');
  const r = runPhase('run_secrets', 'secrets.sh', { repo }); assert.deepEqual(end(r, '02'), ['FAIL']); const rep = readFileSync(join(r.E, 'PHASE_02_finds_report.txt'), 'utf8');
  assert.match(rep, /^commit [0-9a-f]{40} m\.txt pattern \d+ /m, rep.slice(0, 300)); assert.ok(!/^commit [0-9a-f]{40} \(message\) pattern/m.test(rep), 'a commit find with an empty path');
  const m = runPhase('run_secrets', 'secrets.sh', { repo, lib: libWith('secret_find_lines.sh', '/^diff --(git|cc|combined) /', '/^diff --git /') }); assert.match(readFileSync(join(m.E, 'PHASE_02_finds_report.txt'), 'utf8'), /^commit [0-9a-f]{40} \(message\) pattern/m, 'MUTANT: --cc not read gives an empty path');
  const nul = cleanRepo(); writeFileSync(join(nul, 'src/n.ts'), Buffer.concat([Buffer.from(`k = "${SAMPLES[2]}"\n`), Buffer.from('a\0\n'), Buffer.from(`j = "${SAMPLES[2]}"\n`)]));
  const wtLines = (x) => (readFileSync(join(x.E, 'PHASE_02_secrets_findings.txt'), 'utf8').match(/^\[WT SECRET\] src\/n\.ts:\d+ /gm) ?? []).length;
  const withA = runPhase('run_secrets', 'secrets.sh', { repo: nul }); assert.deepEqual(end(withA, '02'), ['FAIL']); assert.equal(wtLines(withA), 2, 'the line after the NUL byte is a find too');
  const noA = runPhase('run_secrets', 'secrets.sh', { repo: nul, lib: libWith('secrets.sh', 'rg -a -n -P', 'rg -n -P') }); assert.ok(wtLines(noA) < 2, 'MUTANT without -a hides the line after the NUL byte');
});
test('phase 02: the exceptions file used and its sha256 are printed; a file that is not the repository\'s own is an open part (NOT RUN)', () => {
  const { repo, commit } = planted(COVERED); const f = excFile(COVERED.map((l) => entryOf(commit, 'docs/n.md', l))); const r = runPhase('run_secrets', 'secrets.sh', { repo, exc: f });
  assert.ok(r.r.stdout.includes(`exceptions file used: ${f} (sha256 ${sha(readFileSync(f))})`)); assert.match(readFileSync(join(r.E, 'PHASE_OPEN.txt'), 'utf8'), /exceptions file used is not the repository's own file/);
  const own = runPhase('run_secrets', 'secrets.sh', { repo: cleanRepo() }); assert.doesNotMatch(readFileSync(join(own.E, 'PHASE_OPEN.txt'), 'utf8'), /not the repository's own file/); assert.match(own.r.stdout, /exceptions file used: .*secret_scan_history_exceptions\.json \(sha256 none/);
});
test('phase 02 MUTANTS: the old loop put back (only the first pattern searched) or the old -e-less call leaves planted finds unnoticed and the tests above red', () => {
  const lib = libWith('secrets.sh', 'FT_ARGS+=(-e "$pat")', '[ ${#FT_ARGS[@]} -eq 0 ] && FT_ARGS+=(-e "$pat")');
  const missed = SAMPLES.map((sample, i) => { const old = cleanRepo(); writeFileSync(join(old, 'src/k.ts'), sample + '\n'); gitIn(old, 'add', '.'); gitIn(old, 'commit', '-qm', 'add'); gitIn(old, 'rm', '-q', 'src/k.ts'); gitIn(old, 'commit', '-qm', 'remove'); return end(runPhase('run_secrets', 'secrets.sh', { repo: old, lib }), '02')[0] !== 'FAIL' ? i + 1 : 0; }).filter(Boolean);
  assert.deepEqual(missed, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 'with only the first pattern searched, the old commits of patterns 3 to 15 go unnoticed (pattern 2 contains a JWT, which pattern 1 finds)');
  const repo = cleanRepo(); writeFileSync(join(repo, 'src/k.ts'), SAMPLES[2] + '\n');
  const old = runPhase('run_secrets', 'secrets.sh', { repo, lib: libWith('secrets.sh', 'rg -a -n -P --no-filename "${FT_ARGS[@]}" "$f" 2>/dev/null', 'rg -a -n -P --no-filename "${FT_ARGS[@]}" "$f.gone" 2>/dev/null') }); assert.deepEqual(end(old, '02'), ['FAIL']); assert.match(JSON.stringify(old.res), /did not run/, 'MUTANT: a src search that errors is refused as a search that did not run');
});
test('phase 02: a history search that does not run (ripgrep answers 2) is a FAIL that lists the history search; a git show that fails is listed too', () => {
  const bad = runPhase('run_secrets', 'secrets.sh', { repo: cleanRepo(), path: brokenRg() }); assert.deepEqual(end(bad, '02'), ['FAIL']);
  assert.match(readFileSync(join(bad.E, 'PHASE_02_searches_not_run.txt'), 'utf8'), /^rc=2\|-a -n -P --no-filename -e .* -e .* -e /m, 'a line of the history loop (one call with all the patterns)');
  const lib = libWith('secrets.sh', 'git -C "${repo_dir}" show "${commit}" --no-color > "$txt"', 'git -C "${repo_dir}" show "${commit}-none" --no-color > "$txt"');
  const g = runPhase('run_secrets', 'secrets.sh', { repo: cleanRepo(), lib }); assert.deepEqual(end(g, '02'), ['FAIL']); assert.match(readFileSync(join(g.E, 'PHASE_02_searches_not_run.txt'), 'utf8'), /^rc=git\|show /m);
});
test('MUTANTS: removing the phase_open line of any named phase makes the check above red', () => {
  for (const [ph, f] of Object.entries(PHASES)) { const text = readFileSync(join(AUDIT, f), 'utf8'); const mutated = text.replace(new RegExp(`phase_open "${ph}" `, 'g'), 'true "' + ph + '" '); assert.equal(recordsOpen(mutated, ph), false, `mutant for phase ${ph} must be detected`); }
});
test('the audit script and the five-run script print the number and the list and "CONDITIONAL_ACCEPT is not production acceptance"; the decision file carries the list', () => {
  const a = readFileSync(join(AUDIT, 'run_f100_hostile_audit_v3_1.sh'), 'utf8'); assert.match(a, /open_check/); assert.match(a, /echo "\$\{OPEN_REPORT\}"[\s\S]*99_FINAL_DECISION\.txt/); assert.match(a, /FINAL_DECISION="REJECT"/);
  const s = readFileSync(join(AUDIT, 'run_stability_5x.sh'), 'utf8'); assert.match(s, /OPEN parts:/); assert.match(s, /CONDITIONAL_ACCEPT is not production acceptance/);
  assert.match(s, /^cat "\$\{STABILITY_DIR\}\/SUCCESS\.txt"$/m, 'the whole list is printed'); assert.doesNotMatch(s, /tail -n? ?\d+ "\$\{STABILITY_DIR\}\/SUCCESS\.txt"/, 'no cut of the list');
});
