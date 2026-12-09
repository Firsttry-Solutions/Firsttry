#!/usr/bin/env node
/**
 * R77 operator-based mutation runner (additive to run_mutations.mjs; changes no product code when committed).
 *
 *   node tools/mutation/run_auto_mutations.mjs --files a.ts,b.ts [--max 40] [--report out.json] [--only-line N]
 *
 * For each target source file it derives deterministic mutants by single-token operator replacement on executable lines (not comments, imports, type-only lines):
 *   === <-> !==, == <-> !=, && <-> ||, < <-> <=, > <-> >=, true <-> false, `return null` <-> `return undefined`-free swap: `return false` <-> `return true`, `!x` negation removal at `if (!`,
 *   numeric 0 <-> 1 in comparisons. Focus tests = every test file under tests/ that mentions the module's basename (import path). Runs ONLY those tests; the original bytes are
 * ALWAYS restored (finally + signal handlers + a final `git diff --quiet` guard). KILLED = at least one focus test failed; SURVIVED = all passed; INVALID = no test executed / module failed to load
 * (type-level mutants in vitest still load, so INVALID is rare). Output: per-file killed/survived counts and the surviving mutants (line, before, after) as JSON.
 * Selection is deterministic: sites are numbered in file order and sampled evenly down to --max.
 */
import { readFileSync, writeFileSync, openSync, writeSync, fsyncSync, closeSync, existsSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2); const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const files = (opt('--files', '')).split(',').filter(Boolean); const MAX = Number(opt('--max', '40')); const OUT = opt('--report', null); const ONLY = opt('--only-line', null);
const EXCLUDE = (opt('--exclude', '')).split(',').filter(Boolean); const ONLY_OP = opt('--only-op', null); // --exclude: path substrings dropped from focus tests (to measure a 'before' state); --only-op: with --only-line, one operator
const TESTS_OVERRIDE = (opt('--tests', '')).split(',').filter(Boolean); // explicit focus tests (repo-relative) for modules reached only through a registry/handler
const PICK_FROM = opt('--pick-survivors-from', null); // re-test only mutants recorded SURVIVED in that JSONL (the 'after' measurement)
const JSONL = opt('--jsonl', null); const WORKERS = opt('--workers', '2');
const TIMEOUT_MS = Number(opt('--mutant-timeout-ms', '300000')); // per-mutant wall clock; a timeout (e.g. infinite loop) counts as KILLED with timedOut=true
const doneMutants = new Map(); // resumable at (file,line,operator): completed mutants are skipped on restart
if (JSONL && existsSync(JSONL)) for (const ln of readFileSync(JSONL, 'utf8').split('\n')) { if (!ln.trim()) continue; try { const r = JSON.parse(ln); if (r.type === 'mutant' && r.outcome) doneMutants.set(`${r.file}|${r.line}|${r.operator}`, r); } catch { /* torn last line from a crash: ignored */ } }
const emit = (o) => { if (!JSONL) return; const fd = openSync(JSONL, 'a'); try { writeSync(fd, JSON.stringify(o) + '\n'); fsyncSync(fd); } finally { closeSync(fd); } };
const sh = (c, a, o = {}) => spawnSync(c, a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, ...o });
if (sh('git', ['status', '--porcelain', '--untracked-files=no']).stdout.trim()) { console.error('tracked tree is dirty'); process.exit(2); }

const walk = (d, o = []) => { for (const n of readdirSync(d)) { if (n === 'node_modules' || n === 'gadget-ui') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, o); else if (/\.test\.(ts|mts)$/.test(n)) o.push(p); } return o; };
const TESTS = walk(join(ROOT, 'tests')).map((p) => [p, readFileSync(p, 'utf8')]);
const focusOf = (file) => { const b = basename(file).replace(/\.(ts|mts)$/, ''); const re = new RegExp(`['"/]${b}['"]`); return TESTS.filter(([p, s]) => re.test(s) && !EXCLUDE.some((x) => p.includes(x))).map(([p]) => p.replace(ROOT + '/', '')).sort(); };

const OPS = [
  [/===/, '!=='], [/!==/, '==='], [/(?<![=!<>])==(?!=)/, '!='], [/&&/, '||'], [/\|\|/, '&&'], [/(?<![<=-])<(?![<=])/, '<='], [/(?<![>=-])>(?![>=])/, '>='], [/<=/, '<'], [/>=/, '>'],
  [/\btrue\b/, 'false'], [/\bfalse\b/, 'true'], [/\bif \(!/, 'if ('], [/\breturn null\b/, 'return {}'], [/\+ 1\b/, '- 1'], [/\b(Date\.now\(\)|nowMs) - /, '$1 + '],
];
const skipLine = (l) => /^\s*(\/\/|\*|\/\*|import |export type|export interface|type |interface )/.test(l) || /^\s*[A-Za-z_]+\??:\s*[A-Za-z'"\[]/.test(l) && !/[=(]/.test(l);
function sites(src) {
  const out = []; const lines = src.split('\n');
  lines.forEach((l, i) => { if (skipLine(l) || /^\s*$/.test(l)) return; const code = l.replace(/\/\/.*$/, ''); for (const [re, rep] of OPS) { const m = re.exec(code); if (m) out.push({ line: i + 1, idx: m.index, len: m[0].length, rep: typeof rep === 'string' ? rep.replace('$1', m[1] ?? '') : rep, before: m[0] }); } });
  return out;
}
const sample = (a, n) => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]));
function vitest(tests, bail = false) {
  const dir = mkdtempSync(join(tmpdir(), 'amut-')); const out = join(dir, 'r.json');
  const run = sh('node', ['node_modules/vitest/vitest.mjs', 'run', ...tests, '--config', 'vitest.config.mjs', '--testTimeout=60000', '--hookTimeout=60000', '--reporter=json', `--maxWorkers=${WORKERS}`, ...(bail ? ['--bail=1'] : []), `--outputFile=${out}`], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
  const timedOut = run.error?.code === 'ETIMEDOUT' || run.signal === 'SIGKILL';
  let j = null; try { j = JSON.parse(readFileSync(out, 'utf8')); } catch { /* none */ } rmSync(dir, { recursive: true, force: true });
  if (timedOut) return { total: 1, failed: 1, timedOut: true, executed: [] };
  return j ? { total: j.numTotalTests, failed: j.numFailedTests + j.numFailedTestSuites, executed: (j.testResults || []).map((t) => String(t.name).replace(ROOT + '/', '')) } : { total: 0, failed: 0, executed: [] };
}
let current = null;
const restore = () => { if (current) { writeFileSync(current.path, current.orig); current = null; } };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { restore(); process.exit(130); });

const report = {};
for (const f of files) {
  const path = join(ROOT, f); const orig = readFileSync(path, 'utf8'); const tests = TESTS_OVERRIDE.length ? TESTS_OVERRIDE : focusOf(f);
  if (tests.length === 0) { report[f] = { focusTests: [], error: 'NO_FOCUS_TESTS' }; emit({ type: 'file_error', file: f, error: 'NO_FOCUS_TESTS' }); continue; }
  const base = vitest(tests); if (base.failed > 0 || base.total === 0) { report[f] = { focusTests: tests, error: `BASELINE_NOT_GREEN failed=${base.failed} total=${base.total}` }; emit({ type: 'file_error', file: f, error: report[f].error }); continue; }
  const all = sites(orig); const surv = PICK_FROM ? new Set(readFileSync(PICK_FROM, 'utf8').split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return {}; } }).filter((r) => r.type === 'mutant' && r.outcome === 'SURVIVED').map((r) => `${r.file}|${r.line}|${r.operator}`)) : null;
  const pick = surv ? all.filter((s) => surv.has(`${f}|${s.line}|${s.before} -> ${s.rep}`)) : ONLY ? all.filter((s) => String(s.line) === ONLY && (!ONLY_OP || `${s.before} -> ${s.rep}` === ONLY_OP)) : sample(all, MAX);
  const rec = { focusTests: tests, sites: all.length, tried: 0, killed: 0, survived: 0, invalid: 0, survivors: [] };
  const lines = orig.split('\n');
  for (const s of pick) {
    const key = `${f}|${s.line}|${s.before} -> ${s.rep}`; const prior = doneMutants.get(key);
    if (prior) { rec.tried++; if (prior.outcome === 'KILLED') rec.killed++; else if (prior.outcome === 'INVALID') rec.invalid++; else { rec.survived++; rec.survivors.push({ line: s.line, before: s.before, after: s.rep, code: prior.before.slice(0, 140) }); } continue; }
    const l = lines[s.line - 1]; const mutated = l.slice(0, s.idx) + s.rep + l.slice(s.idx + s.len); const text = [...lines.slice(0, s.line - 1), mutated, ...lines.slice(s.line)].join('\n');
    current = { path, orig }; writeFileSync(path, text);
    const t0 = Date.now(); let r; try { r = vitest(tests, true); } finally { restore(); }
    rec.tried++;
    const mut = { type: 'mutant', file: f, line: s.line, operator: `${s.before} -> ${s.rep}`, before: l.trim(), after: mutated.trim(), testFilesExecuted: r.executed, focusTests: tests, vitestTotal: r.total, vitestFailed: r.failed, timedOut: !!r.timedOut, durationMs: Date.now() - t0, at: new Date().toISOString() };
    if (r.total === 0) { rec.invalid++; emit({ ...mut, outcome: 'INVALID' }); } else if (r.failed > 0) { rec.killed++; emit({ ...mut, outcome: 'KILLED' }); } else { emit({ ...mut, outcome: 'SURVIVED' }); rec.survived++; rec.survivors.push({ line: s.line, before: s.before, after: s.rep, code: l.trim().slice(0, 140) }); }
  }
  report[f] = rec; emit({ type: 'file_done', file: f, tried: rec.tried, killed: rec.killed, survived: rec.survived, invalid: rec.invalid, sites: rec.sites, tests: tests.length }); console.log(f, JSON.stringify({ tried: rec.tried, killed: rec.killed, survived: rec.survived, invalid: rec.invalid, sites: rec.sites, tests: tests.length }));
}
if (sh('git', ['diff', '--quiet']).status !== 0) { console.error('WORKING TREE DIRTY AFTER RUN'); process.exit(3); }
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
