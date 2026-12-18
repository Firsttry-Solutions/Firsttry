#!/usr/bin/env node
/**
 * suite_reuse.mjs (R77 CI runtime): decides whether the Layer-0 gate may skip its own `npm test` because the strict CI "Run tests" step already passed the identical suite in THIS job.
 *
 *   begin  <marker>            record the identity of everything the suite depends on BEFORE `npm test` (refuses on a dirty tree or a non-strict environment)
 *   record <marker> <json>     after a passing `npm test`: re-derive the identity (must equal the pre-run identity: the tests changed nothing they depend on), read the vitest JSON report
 *                              (success, zero failures, passed + skipped == total) and write the marker
 *   check  <marker>            exit 0 ONLY if the marker exists, was written by this same run/attempt/job on this runner, and every identity dimension recomputed NOW equals the recorded one
 *
 * Identity dimensions (all must match; HEAD alone authorises nothing):
 *   job      GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_JOB, GITHUB_WORKSPACE (all required, non-empty) and the marker must live under RUNNER_TEMP (a per-job directory; never a cache or artifact)
 *   source   HEAD commit, its tracked-file tree hash, and `git status --porcelain` empty (no modified, staged or untracked-unignored file)
 *   deps     sha256 of package-lock.json, src/gadget-ui/package-lock.json, node_modules/.package-lock.json (installed-tree identity), node and npm versions
 *   generated sha256 over every generated file the tests read (gen_build_artifacts REQUIRED_OUTPUTS) and every file under src/gadget-ui/dist (the build:gadget output)
 *   config   FT_REQUIRE_DIST must be 1; sha256 of vitest.config.ts, vitest.setup.ts and the package.json test/pretest/posttest scripts; FT_REQUIRE_CLEAN, NODE_OPTIONS
 * Anything else (missing/unreadable/stale marker, any mismatch, no CI variables) => exit 1 and the caller runs the full suite, exactly as before.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const fileSha = (rel) => { const p = path.join(APP, rel); return fs.existsSync(p) ? sha(fs.readFileSync(p)) : 'ABSENT'; };
const git = (...a) => execFileSync('git', a, { cwd: APP, encoding: 'utf8' }).trim();
const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);

async function requiredOutputs() {
  const m = await import(pathToFileURL(path.join(APP, 'tools/gen_build_artifacts.mjs')).href);
  return m.REQUIRED_OUTPUTS;
}

export async function identity(env = process.env) {
  const L = {};
  for (const k of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'GITHUB_WORKSPACE']) { if (!env[k]) throw new Error(`${k} is not set (reuse is only possible inside a CI job)`); L[`job.${k}`] = env[k]; }
  L['job.runner_temp'] = env.RUNNER_TEMP ?? '';
  if (!env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is not set');
  L['source.head'] = git('rev-parse', 'HEAD'); L['source.tree'] = git('rev-parse', 'HEAD^{tree}');
  const dirty = git('status', '--porcelain'); if (dirty) throw new Error(`working tree is not clean:\n${dirty.split('\n').slice(0, 10).join('\n')}`);
  L['source.clean'] = '1';
  L['deps.lock_root'] = fileSha('package-lock.json'); L['deps.lock_gadget_ui'] = fileSha('src/gadget-ui/package-lock.json'); L['deps.installed_tree'] = fileSha('node_modules/.package-lock.json');
  L['deps.node'] = process.version; L['deps.npm'] = execFileSync('npm', ['-v'], { encoding: 'utf8' }).trim();
  const gen = (await requiredOutputs()).slice().sort().map((f) => `${f} ${fileSha(f)}`);
  L['generated.files'] = sha(gen.join('\n'));
  const dist = walk(path.join(APP, 'src/gadget-ui/dist')).map((f) => path.relative(APP, f)).sort().map((f) => `${f} ${fileSha(f)}`);
  L['generated.dist_files'] = String(dist.length); L['generated.dist'] = sha(dist.join('\n'));
  if (env.FT_REQUIRE_DIST !== '1') throw new Error('FT_REQUIRE_DIST is not 1 (strict mode required)');
  L['config.FT_REQUIRE_DIST'] = '1'; L['config.FT_REQUIRE_CLEAN'] = env.FT_REQUIRE_CLEAN ?? ''; L['config.NODE_OPTIONS'] = env.NODE_OPTIONS ?? '';
  L['config.vitest_config'] = fileSha('vitest.config.ts'); L['config.vitest_setup'] = fileSha('vitest.setup.ts');
  const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')); L['config.scripts'] = sha(JSON.stringify([pkg.scripts?.test, pkg.scripts?.pretest, pkg.scripts?.posttest]));
  return Object.entries(L).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
}

const markerOk = (marker, env) => { const t = path.resolve(env.RUNNER_TEMP ?? '/nonexistent') + path.sep; if (!path.resolve(marker).startsWith(t)) throw new Error(`marker ${marker} is not under RUNNER_TEMP`); };

export async function begin(marker, env = process.env) { markerOk(marker, env); fs.writeFileSync(`${marker}.pre`, await identity(env)); fs.rmSync(marker, { force: true }); }

export async function record(marker, jsonFile, env = process.env) {
  markerOk(marker, env);
  const pre = fs.readFileSync(`${marker}.pre`, 'utf8'); const post = await identity(env);
  if (pre !== post) throw new Error('identity changed while the suite ran (tests modified source, locks, generated files or dist)');
  const j = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  if (j.success !== true || j.numFailedTests !== 0 || j.numFailedTestSuites !== 0) throw new Error('vitest report is not a clean pass');
  if (j.numPassedTests + j.numPendingTests + (j.numTodoTests ?? 0) !== j.numTotalTests) throw new Error('vitest report: passed + skipped != total');
  fs.writeFileSync(marker, `${post}suite.total=${j.numTotalTests}\nsuite.passed=${j.numPassedTests}\nsuite.skipped=${j.numPendingTests}\nsuite.describe_blocks=${j.numTotalTestSuites}\n`);
  return { total: j.numTotalTests, skipped: j.numPendingTests };
}

export async function check(marker, env = process.env) {
  markerOk(marker, env);
  if (!fs.existsSync(marker)) throw new Error('no marker');
  const m = fs.readFileSync(marker, 'utf8'); const idx = m.indexOf('suite.total='); if (idx < 0) throw new Error('marker incomplete');
  const recorded = m.slice(0, idx); const now = await identity(env);
  if (recorded !== now) { const a = new Map(recorded.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2))); const diff = now.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)).filter(([k, v]) => a.get(k) !== v).map(([k]) => k); throw new Error(`identity mismatch: ${diff.join(', ') || 'shape'}`); }
  return m.slice(idx).trim().replace(/\n/g, ' ');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, marker, json] = process.argv.slice(2);
  try {
    if (cmd === 'begin') { await begin(marker); console.log(`[suite_reuse] identity recorded before the suite`); }
    else if (cmd === 'record') { const r = await record(marker, json); console.log(`[suite_reuse] strict full-suite pass recorded: ${r.total} tests, ${r.skipped} skipped`); }
    else if (cmd === 'check') { console.log(`[suite_reuse] REUSE ACCEPTED (${await check(marker)})`); }
    else { console.error('usage: suite_reuse.mjs begin|record|check <marker> [vitest.json]'); process.exit(2); }
  } catch (e) { console.error(`[suite_reuse] ${cmd}: ${e.message}`); process.exit(1); }
}
