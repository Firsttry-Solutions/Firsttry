// Explicit acceptance of a pull request: EVERY workflow in the tree that triggers on pull_request must have a completed, successful run for the exact head commit, with every job successful (none skipped or cancelled).
// This is independent of the required-release-gate table: a table entry marked `pending` (workflow not yet on the base branch) is not excluded here, and the gate is never altered to obtain a pass.
// usage: node pr_acceptance.mjs <owner/repo> <head-sha>   (reads workflow files from the current checkout and runs through `gh api`; read-only)
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
export const triggersPullRequest = (text) => {
  const m = /^on:[ \t]*(.*)$/m.exec(text); if (!m) return false;
  if (m[1].trim()) return /\bpull_request\b/.test(m[1]);
  const body = text.slice(m.index + m[0].length).split(/\n(?=\S)/)[0];
  return /^\s{2}pull_request\s*:/m.test(body);
};
export const pullRequestWorkflows = (files) => files.filter((f) => triggersPullRequest(f.text)).map((f) => f.path).sort();
/** runs: [{id, path, event, head_sha, status, conclusion, run_attempt?, jobs:[{name, conclusion}]}]. Returns {ok, results:[{workflow, state, why}]}. */
export const evaluateAcceptance = (workflows, runs, headSha) => {
  const results = workflows.map((w) => {
    const mine = runs.filter((r) => r.path === w && r.event === 'pull_request' && r.head_sha === headSha).sort((a, b) => b.id - a.id || (b.run_attempt ?? 1) - (a.run_attempt ?? 1));
    const r = mine[0];
    if (!r) return { workflow: w, state: 'FAIL', why: 'no pull_request run for the head commit' };
    if (r.status !== 'completed') return { workflow: w, state: 'FAIL', why: `run ${r.id} is ${r.status}` };
    if (r.conclusion !== 'success') return { workflow: w, state: 'FAIL', why: `run ${r.id} concluded ${r.conclusion}` };
    if (!Array.isArray(r.jobs) || r.jobs.length === 0) return { workflow: w, state: 'FAIL', why: `run ${r.id} has no job list` };
    const bad = r.jobs.filter((j) => j.conclusion !== 'success'); if (bad.length) return { workflow: w, state: 'FAIL', why: `run ${r.id} job(s) not successful: ${bad.map((j) => `${j.name}=${j.conclusion}`).join(', ')}` };
    return { workflow: w, state: 'PASS', run: r.id, jobs: r.jobs.length };
  });
  return { ok: results.length > 0 && results.every((x) => x.state === 'PASS'), results };
};
if (import.meta.url === 'file://' + process.argv[1]) {
  const [, , repo, sha] = process.argv; const dir = '.github/workflows/';
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ path: dir + f, text: readFileSync(dir + f, 'utf8') }));
  const gh = (p) => JSON.parse(execFileSync('gh', ['api', p], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  const wf = pullRequestWorkflows(files);
  const all = gh(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`).workflow_runs;
  const runs = all.filter((r) => r.event === 'pull_request').map((r) => ({ id: r.id, path: r.path.split('@')[0], event: r.event, head_sha: r.head_sha, status: r.status, conclusion: r.conclusion, run_attempt: r.run_attempt, jobs: gh(`repos/${repo}/actions/runs/${r.id}/jobs?per_page=100`).jobs.map((j) => ({ name: j.name, conclusion: j.conclusion })) }));
  const v = evaluateAcceptance(wf, runs, sha);
  for (const x of v.results) console.log(`${x.state} ${x.workflow} ${x.run ?? ''} ${x.why ?? ''}`.trim());
  console.log(v.ok ? `pr_acceptance=PASS workflows=${wf.length}` : `pr_acceptance=FAIL workflows=${wf.length}`); process.exit(v.ok ? 0 : 1);
}
