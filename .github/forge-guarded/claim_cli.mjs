// CLI wrapper used by the workflow. claim and receipt run in jobs with NO Forge credentials; gate runs in the deploy job BEFORE any credential step and has read-only access.
// node claim_cli.mjs claim|gate|receipt
import { claim, deployGate, receipt, opRecord } from './guarded_lib.mjs';
import { isBuildTag } from './install_lib.mjs';
const e = process.env; const repo = e.GITHUB_REPOSITORY;
const gh = async (method, path, body) => {
  const r = await fetch((process.env.GITHUB_API_URL || 'https://api.github.com') + path, { method, headers: { authorization: 'Bearer ' + e.GH_TOKEN, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, json };
};
const op = { approvalId: e.APPROVAL_ID, approvalCommit: e.APPROVAL_COMMIT, approvalSha256: e.APPROVAL_SHA256, candidate: e.CANDIDATE_SHA, buildOutputsSha256: e.BUILD_OUTPUTS_SHA256, validationCommit: e.GITHUB_SHA, runId: e.GITHUB_RUN_ID, runAttempt: e.GITHUB_RUN_ATTEMPT, approveRule: e.APPROVE_RULE || '' };
const cmd = process.argv[2];
if (cmd === 'claim') {
  if (String(op.runAttempt) !== '1') { console.log(JSON.stringify({ claim: 'RERUN_REFUSED_ATTEMPT_' + op.runAttempt })); process.exit(1); }
  const c = await claim(gh, repo, opRecord(op)); console.log(JSON.stringify({ claim: c.ok ? 'CLAIMED' : c.reason })); process.exit(c.ok ? 0 : 1);
} else if (cmd === 'gate') {
  const g = await deployGate(gh, repo, op); console.log(JSON.stringify({ deploy_gate: g.ok ? 'PASS' : g.reason }));
  // guard v6: only a PASS leaves a proof for the guard's --claim-proof (approval id and candidate; nothing secret); a refusal leaves none
  if (g.ok && e.CLAIM_PROOF_FILE) { const { writeFileSync } = await import('node:fs'); writeFileSync(e.CLAIM_PROOF_FILE, JSON.stringify({ deploy_gate: 'PASS', approvalId: op.approvalId, candidate: op.candidate }) + '\n', { flag: 'wx' }); }
  process.exit(g.ok ? 0 : 1);
} else if (cmd === 'receipt') {
  const r = await receipt(gh, repo, op.approvalId, op.approvalCommit, { run_id: op.runId, run_attempt: op.runAttempt, candidate: op.candidate, deploy_job_result: e.RESULT, build_tag: isBuildTag(e.BUILD_TAG) ? e.BUILD_TAG : null }); console.log(JSON.stringify({ receipt: r.ok ? 'RECORDED' : r.reason })); process.exit(r.ok ? 0 : 1);
} else { console.error('unknown command'); process.exit(2); }
