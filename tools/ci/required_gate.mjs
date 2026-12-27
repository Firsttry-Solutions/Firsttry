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
/** Paths whose change makes EVERY check required: the gate, its table, any workflow. A pull request that edits the verification itself is verified as strictly as possible. */
export const SELF_PATHS = ['.github/required-checks.json', '.github/workflows/**', 'tools/ci/**'];
/** files: [{ filename, previous_filename? }] or plain strings. A renamed file counts under BOTH its old and new name. A truncated list (>= 3000 files) requires everything. */
export function requiredFor(files, table, truncated = false) {
  const names = files.flatMap((f) => (typeof f === 'string' ? [f] : [f.filename, f.previous_filename].filter((x) => typeof x === 'string')));
  const strict = truncated || SELF_PATHS.some((p) => { const re = globToRe(p); return names.some((f) => re.test(f)); });
  return table.checks.filter((c) => c.always === true || strict || (c.paths ?? []).some((p) => { const re = globToRe(p); return names.some((f) => re.test(f)); })).map((c) => c.name);
}
const TRUSTED_APP = 'github-actions';
const EVENTS = new Set(['pull_request', 'push']);
/**
 * runs: [{ id, name, status, conclusion, appSlug, headSha, workflowPath, event }] for the head commit (workflowPath/event come from the workflow RUN the check run belongs to, not from the check run's own text).
 * A required check passes only when EVERY run carrying its name comes from the GitHub Actions app, from the expected workflow file, for a pull_request or push event on the exact head commit,
 * and the latest of them completed with conclusion "success". A same-named run from another app, another workflow file, another commit or an unknown event makes the check AMBIGUOUS and fails the gate.
 */
export function evaluate(table, required, runs, { headSha, elapsedMinutes, graceMinutes, maxWaitMinutes }) {
  const failures = [], waiting = [];
  for (const name of required) {
    const spec = table.checks.find((c) => c.name === name);
    const mine = runs.filter((r) => r.name === name);
    if (mine.length === 0) { if (elapsedMinutes >= graceMinutes) failures.push(`${name}: never started`); else waiting.push(name); continue; }
    const bad = mine.find((r) => r.appSlug !== TRUSTED_APP || r.workflowPath !== `.github/workflows/${spec.workflow}` || r.headSha !== headSha || !EVENTS.has(r.event));
    if (bad) { failures.push(`${name}: ambiguous or untrusted run (app/workflow/commit/event does not match)`); continue; }
    const latest = mine.slice().sort((a, b) => b.id - a.id)[0];
    if (latest.status !== 'completed') { waiting.push(name); continue; }
    if (latest.conclusion !== 'success') failures.push(`${name}: ${latest.conclusion}`);
  }
  if (failures.length > 0) return { state: 'FAIL', failures, waiting };
  if (waiting.length > 0) return elapsedMinutes >= maxWaitMinutes ? { state: 'FAIL', failures: waiting.map((w) => `${w}: still running after ${maxWaitMinutes} min`), waiting } : { state: 'WAIT', failures, waiting };
  return { state: 'PASS', failures, waiting };
}
/** Completeness: an API list is usable only when every page was read and the count matches what the API reported. */
export function complete(totalReported, collected) { return Number.isInteger(totalReported) && totalReported === collected; }
/** Stale-result guard: the pull request must still be the same head, base and merge commit at the end as at the start. */
export function sameSubject(a, b) { return !!a && !!b && a.head === b.head && a.base === b.base && a.merge === b.merge && /^[0-9a-f]{40}$/.test(a.head) && /^[0-9a-f]{40}$/.test(a.base); }

async function main() {
  const [tablePath] = process.argv.slice(2); const table = JSON.parse(readFileSync(tablePath, 'utf8'));
  const { GH_TOKEN, REPO, PR, HEAD_SHA } = process.env;
  if (!GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(REPO ?? '') || !/^\d+$/.test(PR ?? '') || !/^[0-9a-f]{40}$/.test(HEAD_SHA ?? '')) { console.error('GATE_CONFIG_INVALID'); process.exit(1); }
  const gh = async (path) => { const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'ft-required-gate' } }); if (!r.ok) throw new Error('GH_' + r.status); return r.json(); };
  const subject = async () => { const p = await gh(`pulls/${PR}`); return { head: p.head.sha, base: p.base.sha, merge: p.merge_commit_sha ?? null }; };
  const first = await subject(); if (first.head !== HEAD_SHA) throw new Error('STALE_EVENT: the pull request head moved before the gate started');
  const files = []; for (let page = 1; page <= 30; page++) { const batch = await gh(`pulls/${PR}/files?per_page=100&page=${page}`); files.push(...batch); if (batch.length < 100) break; }
  const required = requiredFor(files, table, files.length >= 3000);
  console.log(`changed_files=${files.length} required=${JSON.stringify(required)}`);
  const runCache = new Map();
  const runOf = async (details) => { const m = /\/actions\/runs\/(\d+)\//.exec(details ?? ''); if (!m) return null; if (!runCache.has(m[1])) runCache.set(m[1], await gh(`actions/runs/${m[1]}`)); return runCache.get(m[1]); };
  const t0 = Date.now();
  for (;;) {
    const collected = []; let total = null;
    for (let page = 1; page <= 20; page++) { const j = await gh(`commits/${HEAD_SHA}/check-runs?per_page=100&page=${page}`); total = j.total_count; collected.push(...j.check_runs); if (j.check_runs.length < 100) break; }
    if (!complete(total, collected.length)) throw new Error(`INCOMPLETE_API_RESPONSE total=${total} collected=${collected.length}`);
    const runs = [];
    for (const r of collected) {
      if (!required.includes(r.name)) continue;
      const wr = r.app?.slug === TRUSTED_APP ? await runOf(r.details_url) : null;
      runs.push({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, appSlug: r.app?.slug ?? null, headSha: r.head_sha, workflowPath: wr?.path ?? null, event: wr?.event ?? null });
    }
    const res = evaluate(table, required, runs, { headSha: HEAD_SHA, elapsedMinutes: (Date.now() - t0) / 60000, graceMinutes: table.graceMinutes, maxWaitMinutes: table.maxWaitMinutes });
    if (res.state === 'WAIT') { console.log(`waiting for: ${res.waiting.join(', ')}`); await new Promise((r) => setTimeout(r, 60000)); continue; }
    if (res.state === 'FAIL') { console.log('GATE=FAIL'); for (const f of res.failures) console.log('  ' + f); process.exit(1); }
    const last = await subject(); if (!sameSubject(first, last)) { console.log('GATE=FAIL\n  the pull request changed while the gate ran (head/base/merge commit differ)'); process.exit(1); }
    console.log(`GATE=PASS head=${first.head} base=${first.base} merge=${first.merge} run=${process.env.GITHUB_RUN_ID ?? ''}/${process.env.GITHUB_RUN_ATTEMPT ?? ''}`); return;
  }
}
if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) main().catch((e) => { console.error('GATE_ERROR ' + e.message); process.exit(1); });
