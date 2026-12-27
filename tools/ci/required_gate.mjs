// The always-running "Required release checks" gate. Pure decision logic (tested) plus a polling CLI used by .github/workflows/required-gate.yml.
// A required check passes ONLY when its latest run on the head commit has conclusion "success". Failure, cancelled, skipped, timed_out, neutral, action_required, or never starting all FAIL.
// usage (workflow): node tools/ci/required_gate.mjs <table.json>   env: GH_TOKEN, REPO, PR, HEAD_SHA
import { readFileSync } from 'node:fs';

/** Glob -> RegExp. `**` crosses directories, `*` does not, `?` is one non-slash character. Everything else is literal. */
export function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}
/** Names of the checks required for this change set. A truncated file list (>= 3000 files) requires everything. */
export function requiredFor(files, table, truncated = false) {
  return table.checks.filter((c) => c.always === true || truncated || (c.paths ?? []).some((p) => { const re = globToRe(p); return files.some((f) => re.test(f)); })).map((c) => c.name);
}
/** runs: [{ id, name, status, conclusion }] on the head commit. Returns { state: 'PASS' | 'WAIT' | 'FAIL', failures: string[], waiting: string[] }. */
export function evaluate(required, runs, { elapsedMinutes, graceMinutes, maxWaitMinutes }) {
  const failures = [], waiting = [];
  for (const name of required) {
    const mine = runs.filter((r) => r.name === name).sort((a, b) => b.id - a.id);
    if (mine.length === 0) { (elapsedMinutes >= graceMinutes ? failures : waiting).push(elapsedMinutes >= graceMinutes ? `${name}: never started` : name); continue; }
    const latest = mine[0];
    if (latest.status !== 'completed') { waiting.push(name); continue; }
    if (latest.conclusion !== 'success') failures.push(`${name}: ${latest.conclusion}`);
  }
  if (failures.length > 0) return { state: 'FAIL', failures, waiting };
  if (waiting.length > 0) return elapsedMinutes >= maxWaitMinutes ? { state: 'FAIL', failures: waiting.map((w) => `${w}: still running after ${maxWaitMinutes} min`), waiting } : { state: 'WAIT', failures, waiting };
  return { state: 'PASS', failures, waiting };
}

async function main() {
  const [tablePath] = process.argv.slice(2); const table = JSON.parse(readFileSync(tablePath, 'utf8'));
  const { GH_TOKEN, REPO, PR, HEAD_SHA } = process.env;
  if (!GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(REPO ?? '') || !/^\d+$/.test(PR ?? '') || !/^[0-9a-f]{40}$/.test(HEAD_SHA ?? '')) { console.error('GATE_CONFIG_INVALID'); process.exit(1); }
  const gh = async (path) => { const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'ft-required-gate' } }); if (!r.ok) throw new Error('GH_' + r.status); return r.json(); };
  const files = []; for (let page = 1; page <= 30; page++) { const batch = await gh(`pulls/${PR}/files?per_page=100&page=${page}`); files.push(...batch.map((f) => f.filename)); if (batch.length < 100) break; }
  const required = requiredFor(files, table, files.length >= 3000);
  console.log(`changed_files=${files.length} required=${JSON.stringify(required)}`);
  const t0 = Date.now();
  for (;;) {
    const j = await gh(`commits/${HEAD_SHA}/check-runs?per_page=100`);
    const runs = j.check_runs.map((r) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion }));
    const r = evaluate(required, runs, { elapsedMinutes: (Date.now() - t0) / 60000, graceMinutes: table.graceMinutes, maxWaitMinutes: table.maxWaitMinutes });
    if (r.state === 'PASS') { console.log('GATE=PASS'); return; }
    if (r.state === 'FAIL') { console.log('GATE=FAIL'); for (const f of r.failures) console.log('  ' + f); process.exit(1); }
    console.log(`waiting for: ${r.waiting.join(', ')}`);
    await new Promise((res) => setTimeout(res, 60000));
  }
}
if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) main().catch((e) => { console.error('GATE_ERROR ' + e.message); process.exit(1); });
