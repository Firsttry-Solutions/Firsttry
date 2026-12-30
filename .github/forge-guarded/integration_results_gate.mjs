// Deploy and install refuse a commit that has not passed BOTH guard integration results. usage: node integration_results_gate.mjs <40-hex commit>   (env: GITHUB_REPOSITORY, GH_TOKEN; actions: read)
// For the exact commit: the workflow file .github/workflows/forge-guarded-integration-selftests.yml must have run on that commit (its head_sha), and in its LATEST run both jobs `integration`
// (historical regression) and `integration-candidate` (exact commit) must have concluded success, with no skipped step, and their logs must show `tap_gate=PASS tests=31 skipped=0` (all 31 tests, none
// skipped); the candidate job's log must also show `candidate_gate=PASS commit=<that commit>`. Nothing else counts: no other workflow, no other commit, no earlier run, no missing result.
// The check runs in the `verify` job, which has no environment and no Forge or Atlassian sign-in data, before the request is accepted.
export const WORKFLOW_PATH = '.github/workflows/forge-guarded-integration-selftests.yml';
export const TESTS = 31;
const H40 = /^[0-9a-f]{40}$/;
/** runs: workflow runs listed for the commit; jobsOf(run) -> jobs of that run; logOf(job) -> log text; repo = "owner/name" of THIS repository; ancestry = the compare status of main against the commit
 *  (`compare/<commit>...main`: "ahead" or "identical" = the commit is in main's history). All plain data, so the same code judges fixtures and the real API. */
// the log's own time stamp is the only thing allowed before a gate line
const TS = '(?:\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z )?';
export const IN_MAIN_STATUSES = ['ahead', 'identical'];
export const countLines = (log, re) => (String(log ?? '').match(re) ?? []).length;
export function evaluateIntegrationResults(sha, { repo, runs, jobsOf, logOf, ancestry }) {
  const why = [];
  if (!H40.test(sha || '')) return ['the commit is not a full 40-hex commit'];
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) return ['this repository is not named (owner/name): runs of other repositories cannot be told apart'];
  if (!IN_MAIN_STATUSES.includes(ancestry)) why.push(`the commit is not in main's history (compare status ${JSON.stringify(ancestry ?? null)}): a commit outside main can carry its own weakened workflow and tests`);
  // Only a push run on main of THIS repository counts, filtered BEFORE the latest is chosen: a run from a fork, another branch, a pull request or a manual start never counts and never hides a red run on main.
  const mine = (runs ?? []).filter((r) => r && r.path === WORKFLOW_PATH && r.head_sha === sha && r.event === 'push' && r.head_branch === 'main' && String(r.head_repository?.full_name ?? '').toLowerCase() === repo.toLowerCase());
  if (!mine.length) return [...why, `no push run of ${WORKFLOW_PATH} on main exists for commit ${sha}: both results are missing`];
  const run = mine.reduce((a, b) => (Number(b.id) > Number(a.id) || (b.id === a.id && Number(b.run_attempt) > Number(a.run_attempt)) ? b : a));
  if (run.status !== 'completed' || run.conclusion !== 'success') why.push(`the latest run ${run.id} of ${WORKFLOW_PATH} for this commit is ${run.status}/${run.conclusion}, not completed/success`);
  const jobs = (jobsOf(run) ?? []).filter((j) => j && (j.head_sha === undefined || j.head_sha === sha));
  for (const name of ['integration', 'integration-candidate']) {
    const same = jobs.filter((j) => j.name === name);
    if (same.length !== 1) { why.push(`job ${name}: ${same.length} results in run ${run.id}, expected exactly 1`); continue; }
    const job = same[0];
    if (job.status !== 'completed' || job.conclusion !== 'success') why.push(`job ${name} is ${job.status}/${job.conclusion}, not completed/success`);
    if (!Array.isArray(job.steps) || job.steps.length === 0) why.push(`job ${name}: no steps are listed, so nothing shows that anything ran`);
    for (const s of job.steps ?? []) if (s.conclusion === 'skipped' || s.conclusion === 'cancelled') why.push(`job ${name}: step "${s.name}" is ${s.conclusion}`);
    const log = logOf(job) ?? '';
    if (/(?:^|\s)(?:tap_gate|candidate_gate)=FAIL\b/m.test(log)) why.push(`job ${name}: the log shows a failed gate line (tap_gate=FAIL or candidate_gate=FAIL)`);
    if (!new RegExp(`^${TS}tap_gate=PASS tests=${TESTS} skipped=0\\s*$`, 'm').test(log)) why.push(`job ${name}: the log does not show tap_gate=PASS for all ${TESTS} tests with 0 skipped`);
    // the candidate line stands at the start of its line (after the log's own time stamp only) and appears exactly once, for this commit
    if (name === 'integration-candidate' && countLines(log, new RegExp(`^${TS}candidate_gate=PASS commit=${sha} `, 'gm')) !== 1) why.push(`job ${name}: the log does not show candidate_gate=PASS for commit ${sha} exactly once at the start of a line`);
  }
  return why;
}
/** The compare status of main against a commit, read from a real git repository (the same relation GitHub's compare answers): ahead = commit is an ancestor of main. */
export function statusFromGit(execGit, sha, main = 'main') {
  const is = (a, b) => { try { execGit(['merge-base', '--is-ancestor', a, b]); return true; } catch { return false; } };
  const m = execGit(['rev-parse', main]).trim();
  if (m === sha) return 'identical';
  if (is(sha, m)) return 'ahead';
  if (is(m, sha)) return 'behind';
  return 'diverged';
}
async function api(path, token, text = false) {
  const r = await fetch(`https://api.github.com/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'integration-results-gate' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status}`);
  return text ? r.text() : r.json();
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const sha = process.argv[2], repo = process.env.GITHUB_REPOSITORY, token = process.env.GH_TOKEN;
  if (!H40.test(sha || '') || !repo || !token) { console.error('integration_results_gate=FAIL needs a 40-hex commit, GITHUB_REPOSITORY and GH_TOKEN'); process.exit(1); }
  try {
    const runs = []; for (let page = 1; page <= 5; page++) { const r = await api(`repos/${repo}/actions/runs?head_sha=${sha}&event=push&branch=main&per_page=100&page=${page}`, token); runs.push(...r.workflow_runs); if (r.workflow_runs.length < 100) break; }
    const mine = runs.filter((r) => r.path === WORKFLOW_PATH && r.head_sha === sha && r.event === 'push' && r.head_branch === 'main' && String(r.head_repository?.full_name ?? '').toLowerCase() === repo.toLowerCase());
    const ancestry = (await api(`repos/${repo}/compare/${sha}...main`, token)).status;
    const cache = new Map(), logs = new Map();
    if (mine.length) {
      const latest = mine.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));
      const j = await api(`repos/${repo}/actions/runs/${latest.id}/jobs?filter=latest&per_page=100`, token); cache.set(latest.id, j.jobs);
      for (const job of j.jobs) logs.set(job.id, await api(`repos/${repo}/actions/jobs/${job.id}/logs`, token, true));
    }
    const why = evaluateIntegrationResults(sha, { repo, ancestry, runs, jobsOf: (r) => cache.get(r.id) ?? [], logOf: (j) => logs.get(j.id) });
    if (why.length) { console.error('integration_results_gate=FAIL\n' + why.join('\n')); process.exit(1); }
    console.log(`integration_results_gate=PASS commit=${sha} both jobs success, ${TESTS} tests each, 0 skipped`);
  } catch (e) { console.error('integration_results_gate=FAIL cannot read the results: ' + e.message); process.exit(1); }
}
