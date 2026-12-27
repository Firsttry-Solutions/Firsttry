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
/** Paths whose change is FLAGGED (a warning, plus the gate tests run from both the base branch and the pull request): the gate, its table, any workflow. It does not add checks that the workflows would not start. */
export const SELF_PATHS = ['.github/required-checks.json', '.github/workflows/**', 'tools/ci/**'];
/** files: [{ filename, previous_filename? }] or plain strings. A renamed file counts under BOTH its old and new name. A truncated list (>= 3000 files) requires everything.
 *  `baseWorkflows`: workflow file names that exist on the BASE branch; a 'pending' table entry is required only once its workflow file exists there. */
export function requiredFor(files, table, truncated = false, baseWorkflows = null) {
  const names = files.flatMap((f) => (typeof f === 'string' ? [f] : [f.filename, f.previous_filename].filter((x) => typeof x === 'string')));
  const strict = truncated;   // only an unreadable (truncated) file list requires everything; editing the gate is flagged by selfEdit, not turned into checks that may never start
  return table.checks.filter((c) => (!c.pending || (baseWorkflows && baseWorkflows.has(c.workflow))) && (c.always === true || strict || (c.paths ?? []).some((p) => { const re = globToRe(p); return names.some((f) => re.test(f)); }))).map((c) => c.name);
}
/** True when the change touches the gate, its table, its tests or any workflow: the pull request is then flagged and verified as strictly as possible. */
export function selfEdit(files) {
  const names = files.flatMap((f) => (typeof f === 'string' ? [f] : [f.filename, f.previous_filename].filter((x) => typeof x === 'string')));
  return SELF_PATHS.some((p) => { const re = globToRe(p); return names.some((f) => re.test(f)); });
}
const EVENT = 'pull_request';
/**
 * runs: workflow RUNS for the head commit, event pull_request only: [{ id, runAttempt, path, event, headSha, status, conclusion, jobs: [{ name, status, conclusion }] | null }].
 * A required check is judged from the latest run of ITS workflow file (never from a check name alone, so a same-named check from another app or file cannot count) and from the job of that name
 * inside that run: the run must be completed/success and EVERY job with the check's name must be completed/success (a skipped or missing job fails).
 */
export function evaluate(table, required, runs, { headSha, elapsedMinutes, graceMinutes, maxWaitMinutes }) {
  const failures = [], waiting = [];
  for (const name of required) {
    const spec = table.checks.find((c) => c.name === name);
    const mine = runs.filter((r) => r.path === `.github/workflows/${spec.workflow}` && r.event === EVENT && r.headSha === headSha);
    if (mine.length === 0) { if (elapsedMinutes >= graceMinutes) failures.push(`${name}: never started`); else waiting.push(name); continue; }
    const latest = mine.slice().sort((a, b) => b.id - a.id || b.runAttempt - a.runAttempt)[0];
    if (latest.status !== 'completed') { waiting.push(name); continue; }
    if (latest.conclusion !== 'success') { failures.push(`${name}: workflow run ${latest.conclusion}`); continue; }
    const jobs = (latest.jobs ?? []).filter((j) => j.name === name);
    if (jobs.length === 0) { failures.push(`${name}: no job of that name in the run`); continue; }
    const notOk = jobs.find((j) => j.status !== 'completed' || j.conclusion !== 'success');
    if (notOk) failures.push(`${name}: job ${notOk.status === 'completed' ? notOk.conclusion : notOk.status}`);
  }
  if (failures.length > 0) return { state: 'FAIL', failures, waiting };
  if (waiting.length > 0) return elapsedMinutes >= maxWaitMinutes ? { state: 'FAIL', failures: waiting.map((w) => `${w}: still running after ${maxWaitMinutes} min`), waiting } : { state: 'WAIT', failures, waiting };
  return { state: 'PASS', failures, waiting };
}
/** Completeness: an API list is usable only when every page was read and the count matches what the API reported. */
export function complete(totalReported, collected) { return Number.isInteger(totalReported) && totalReported === collected; }
/** Stale-result guard: the pull request must still be the same head, base and merge commit at the end as at the start. */
export function sameSubject(a, b) { return !!a && !!b && a.head === b.head && a.base === b.base && a.merge === b.merge && /^[0-9a-f]{40}$/.test(a.head) && /^[0-9a-f]{40}$/.test(a.base); }
/** Retry only transient failures (network error, 5xx, 429); a 4xx is a definite answer. */
export async function withRetry(fn, { tries = 4, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; const m = /^GH_(\d+)$/.exec(e.message); const transient = !m || Number(m[1]) >= 500 || Number(m[1]) === 429; if (!transient || i === tries - 1) throw e; await sleep(500 * 2 ** i); }
  }
  throw last;
}

async function main() {
  const [tablePath] = process.argv.slice(2); const table = JSON.parse(readFileSync(tablePath, 'utf8'));
  const { GH_TOKEN, REPO, PR, HEAD_SHA, BASE_SHA, MERGE_SHA } = process.env;
  if (!GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(REPO ?? '') || !/^\d+$/.test(PR ?? '') || !/^[0-9a-f]{40}$/.test(HEAD_SHA ?? '') || !/^[0-9a-f]{40}$/.test(BASE_SHA ?? '') || !/^[0-9a-f]{40}$/.test(MERGE_SHA ?? '')) { console.error('GATE_CONFIG_INVALID'); process.exit(1); }
  const gh = (path) => withRetry(async () => { const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'ft-required-gate' } }); if (!r.ok) throw new Error('GH_' + r.status); return r.json(); });
  const paged = async (path, key) => { const all = []; let total = null; for (let page = 1; page <= 50; page++) { const j = await gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`); const arr = Array.isArray(j) ? j : j[key]; if (!Array.isArray(j)) total = j.total_count; all.push(...arr); if (arr.length < 100) break; } if (total !== null && !complete(total, all.length)) throw new Error(`INCOMPLETE_API_RESPONSE ${path} total=${total} collected=${all.length}`); return all; };
  const subject = async () => { const p = await gh(`pulls/${PR}`); return { head: p.head.sha, base: p.base.sha, merge: p.merge_commit_sha ?? null }; };
  const first = await subject(); if (first.head !== HEAD_SHA) throw new Error('STALE_EVENT: the pull request head moved before the gate started'); if (first.base !== BASE_SHA) throw new Error('STALE_EVENT: the base moved before the gate started'); if (first.merge !== MERGE_SHA) throw new Error('STALE_EVENT: the merge commit is not the one the event was started for (github.sha)');
  const files = await paged(`pulls/${PR}/files`, 'x');
  const baseWf = new Set(); for (const c of table.checks) { try { await gh(`contents/.github/workflows/${c.workflow}?ref=${BASE_SHA}`); baseWf.add(c.workflow); } catch (e) { if (e.message !== 'GH_404') throw e; } }
  const required = requiredFor(files, table, files.length >= 3000, baseWf);
  if (selfEdit(files)) console.log('::warning::this pull request changes the gate, its table, its tests or a workflow: this change is not covered by a review requirement: the gate tests were run from both the base branch and the pull request, and an owner must read the change');
  console.log(`changed_files=${files.length} required=${JSON.stringify(required)}`);
  const t0 = Date.now();
  for (;;) {
    const raw = await paged(`actions/runs?head_sha=${HEAD_SHA}&event=pull_request`, 'workflow_runs');
    const runs = [];
    for (const r of raw) {
      const spec = table.checks.find((c) => required.includes(c.name) && `.github/workflows/${c.workflow}` === r.path); if (!spec) continue;
      const jobs = await paged(`actions/runs/${r.id}/jobs?filter=latest`, 'jobs');
      runs.push({ id: r.id, runAttempt: r.run_attempt, path: r.path, event: r.event, headSha: r.head_sha, status: r.status, conclusion: r.conclusion, jobs: jobs.map((j) => ({ name: j.name, status: j.status, conclusion: j.conclusion })) });
    }
    const res = evaluate(table, required, runs, { headSha: HEAD_SHA, elapsedMinutes: (Date.now() - t0) / 60000, graceMinutes: table.graceMinutes, maxWaitMinutes: table.maxWaitMinutes });
    if (res.state === 'WAIT') { console.log(`waiting for: ${res.waiting.join(', ')}`); await new Promise((r) => setTimeout(r, 60000)); continue; }
    if (res.state === 'FAIL') { console.log('GATE=FAIL'); for (const f of res.failures) console.log('  ' + f); process.exit(1); }
    const last = await subject(); if (!sameSubject(first, last)) { console.log('GATE=FAIL\n  the pull request changed while the gate ran (head/base/merge commit differ)'); process.exit(1); }
    console.log(`GATE=PASS head=${first.head} base=${first.base} merge=${first.merge} run=${process.env.GITHUB_RUN_ID ?? ''}/${process.env.GITHUB_RUN_ATTEMPT ?? ''}`); return;
  }
}
if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) main().catch((e) => { console.error('GATE_ERROR ' + e.message); process.exit(1); });
