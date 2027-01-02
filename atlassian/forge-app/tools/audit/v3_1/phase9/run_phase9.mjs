// Phase 9 runner. Runs tests/phase9/registered_handlers.test.ts with the repository's own vitest (nothing is downloaded or installed here) in a process started with --expose-gc,
// then checks the run against tools/audit/v3_1/phase9/cases.json: red on a missing, extra, skipped, todo or failed case, a test file other than the one named, a run that
// reports no memory sample for a case, or a memory growth above the limit. Memory is measured inside the vitest worker, the process that runs the app.
// usage: node run_phase9.mjs <evidence dir>      (exit 0 = all cases ran and passed)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..', '..', '..', '..');
export const TEST_FILE = 'tests/phase9/registered_handlers.test.ts';
// The platform gives a function 512 MB. The app's own share is limited to 380 MB; what the test rig itself needs (the fake Jira, the store and the queue in the same process, measured as the smallest resident size
// sampled in the run) is added, so the limit is 380 MB + the rig's measured share and never the old 1,536 MB.
export const APP_RSS_MB = 380;
export const MAX_RSS_MB = 512;   // the platform's own ceiling: the limit can never be higher than this plus the rig (see limitFor)
export const limitFor = (memLines) => APP_RSS_MB + Math.min(...memLines.map((m) => m.rssMb), APP_RSS_MB);
export const WORK_SAMPLE_CASES = ['P9-01-large-site', 'P9-16-medium-site-memory'];   // sampled while the app works (after every run), not only at the start and end

/** Pure check: `report` is vitest's JSON report, `cases` the fixed list, `memLines` the parsed memory samples. Returns the list of problems (empty = green). */
export function evaluate(report, cases, memLines) {
  const problems = [];
  const files = (report?.testResults ?? []).map((f) => f.name.replace(/\\/g, '/'));
  if (files.length !== 1 || !files[0].endsWith('/' + TEST_FILE)) problems.push(`the run did not execute exactly ${TEST_FILE}: ${files.join(', ') || 'no file'}`);
  const results = (report?.testResults ?? []).flatMap((f) => f.assertionResults ?? []);
  const byName = new Map();
  for (const r of results) { const id = String(r.title); if (byName.has(id)) problems.push(`case ${id} ran twice`); byName.set(id, r); }
  for (const c of cases) {
    const r = byName.get(c);
    if (!r) { problems.push(`missing case: ${c}`); continue; }
    if (r.status !== 'passed') problems.push(`case ${c} is ${r.status} (only passed counts; skipped, todo and pending are red)`);
  }
  for (const id of byName.keys()) if (!cases.includes(id)) problems.push(`extra case not in cases.json: ${id}`);
  if (report?.numTotalTests !== cases.length) problems.push(`vitest counted ${report?.numTotalTests} tests, cases.json has ${cases.length}`);
  for (const k of ['numFailedTests', 'numPendingTests', 'numTodoTests']) if (report?.[k]) problems.push(`${k} = ${report[k]}`);
  for (const f of report?.testResults ?? []) if (f.status !== 'passed') problems.push(`file status ${f.status}: ${String(f.message ?? '').slice(0, 200)}`);
  for (const c of cases) {
    const pts = memLines.filter((m) => m.case === c).map((m) => m.point);
    if (!pts.includes('start') || !pts.includes('end')) problems.push(`no memory sample (start and end) for case ${c}`);
  }
  const peak = Math.max(0, ...memLines.map((m) => m.rssMb)); const lim = limitFor(memLines);
  if (peak > lim) problems.push(`peak resident memory ${peak} MB is above ${lim} MB (${APP_RSS_MB} MB for the app plus the rig's own ${lim - APP_RSS_MB} MB)`);
  for (const c of WORK_SAMPLE_CASES) if (memLines.filter((m) => m.case === c && m.point === 'work').length < 1) problems.push(`no memory samples taken while the app works in ${c}`);
  if (!memLines.some((m) => /^growth-medium-/.test(m.point))) problems.push('the memory growth measurement at medium size (P9-16) is missing');
  if (!memLines.some((m) => /^growth-(?!medium-)/.test(m.point))) problems.push('the memory growth measurement of P9-14 is missing');
  return problems;
}

export function run(evidenceDir) {
  mkdirSync(evidenceDir, { recursive: true });
  const spec = JSON.parse(readFileSync(join(HERE, 'cases.json'), 'utf8')); const cases = spec.cases;
  const memFile = join(evidenceDir, 'PHASE_09_memory_samples.jsonl'); const jsonFile = join(evidenceDir, 'PHASE_09_vitest_report.json');
  writeFileSync(memFile, '');
  const vitest = join(APP, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitest)) return { problems: ['vitest is not installed in this checkout (the runner never downloads anything)'], cases };
  const r = spawnSync(process.execPath, ['--expose-gc', vitest, 'run', TEST_FILE, '--reporter=json', `--outputFile=${jsonFile}`, '--no-file-parallelism'], { cwd: APP, encoding: 'utf8', env: { ...process.env, FT_PHASE9_MEMORY_FILE: memFile, NODE_OPTIONS: '--expose-gc', CI: '1' }, maxBuffer: 64 * 1024 * 1024, timeout: 25 * 60_000 });
  writeFileSync(join(evidenceDir, 'PHASE_09_vitest_stdout.txt'), (r.stdout ?? '') + '\n' + (r.stderr ?? ''));
  let report; try { report = JSON.parse(readFileSync(jsonFile, 'utf8')); } catch { return { problems: [`vitest produced no readable report (exit ${r.status}, signal ${r.signal})`], cases }; }
  const mem = readFileSync(memFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const problems = evaluate(report, cases, mem);
  if (r.status !== 0 && problems.length === 0) problems.push(`vitest exited ${r.status} although every case passed`);
  const summary = { cases: cases.length, passed: (report.numPassedTests ?? 0), peakRssMb: Math.max(0, ...mem.map((m) => m.rssMb)), limitMb: limitFor(mem), openCases: spec.open_cases ?? [], growthSample: mem.find((m) => /^growth-(?!medium-)/.test(m.point))?.point ?? null, growthSampleMedium: mem.find((m) => /^growth-medium-/.test(m.point))?.point ?? null, problems };
  writeFileSync(join(evidenceDir, 'PHASE_09_summary.json'), JSON.stringify(summary, null, 2) + '\n');
  return { problems, cases, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2]; if (!dir) { console.error('usage: run_phase9.mjs <evidence dir>'); process.exit(2); }
  const say = (l) => console.log('SIMULATED: ' + l);   // every line of the result says so: Jira, storage, queue and clock are doubles (the app's handlers are real)
  const { problems, cases, summary } = run(dir);
  if (problems.length) { say(`phase 9: RED (${problems.length})`); for (const p of problems) say('  ' + p); process.exit(1); }
  const open = summary.openCases.length;
  say(`phase 9: ${open ? 'OPEN' : 'PASS (simulated)'}: ${cases.length} counted cases ran through the registered handlers and passed; ${open} requirement(s) OPEN and not counted; peak resident memory ${summary.peakRssMb} MB (limit ${summary.limitMb} MB); ${summary.growthSample}; ${summary.growthSampleMedium ?? 'no medium-size growth sample'}`);
  say('  Jira, storage, queue and clock are SIMULATED by the test world (an invented site, an in-memory store, scripted faults); the app\'s own handlers are real. This is not hosted proof: platform limits, real latency and tenant isolation need the hosted acceptance.');
  say('  hosted cases: 0 (OPEN)');
  for (const o of summary.openCases) say(`  OPEN, not counted: ${o.id}: ${o.why}`);
}
