// Live replay-protection probes. Synthetic ids only ("probe-..."), probe namespace only (FT_NAMESPACE=probe is set by the probe workflow), no Forge credentials, no environment.
// node probe.mjs <phase> [arg]   phases: claim <idx> | persist | protect | invalid | receipt | crash | after-crash | rerun-refusal
import { writeFileSync, mkdirSync } from 'node:fs';
import { claim, readClaim, receipt, opRecord, claimRef, receiptRef } from './guarded_lib.mjs';
if (process.env.FT_NAMESPACE !== 'probe') { console.error('probe namespace required'); process.exit(2); }
const e = process.env, repo = e.GITHUB_REPOSITORY, ID = e.PROBE_ID;
if (!/^probe-[A-Za-z0-9._-]{12,100}$/.test(ID || '')) { console.error('synthetic probe id required'); process.exit(2); }
const gh = async (method, path, body) => {
  const r = await fetch((process.env.GITHUB_API_URL || 'https://api.github.com') + path, { method, headers: { authorization: 'Bearer ' + e.GH_TOKEN, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, json };
};
const H = (c) => c.repeat(64);
const rec = (o = {}) => opRecord({ approvalId: ID, approvalCommit: e.GITHUB_SHA, approvalSha256: H('a'), candidate: e.GITHUB_SHA, buildOutputsSha256: H('b'), validationCommit: e.GITHUB_SHA, runId: e.GITHUB_RUN_ID, runAttempt: e.GITHUB_RUN_ATTEMPT, approveRule: '', ...o });
const out = (o) => { const line = JSON.stringify({ phase: process.argv[2], id: ID.slice(0, 24), run: e.GITHUB_RUN_ID, attempt: e.GITHUB_RUN_ATTEMPT, ...o }); console.log(line); if (e.GITHUB_STEP_SUMMARY) writeFileSync(e.GITHUB_STEP_SUMMARY, line + '\n', { flag: 'a' }); return line; };
const phase = process.argv[2], arg = process.argv[3];
const refPath = () => claimRef(ID).slice('refs/'.length);
let fail = false; const expect = (cond, what) => { if (!cond) fail = true; out({ check: what, pass: !!cond }); };

if (phase === 'claim') { // one of N parallel runners
  const r = await claim(gh, repo, rec()); mkdirSync('probe-out', { recursive: true }); writeFileSync(`probe-out/claim-${arg}.json`, JSON.stringify({ idx: arg, result: r.ok ? 'CLAIMED' : r.reason })); out({ idx: arg, result: r.ok ? 'CLAIMED' : r.reason });
} else if (phase === 'persist') { // a later, separate run and runner re-claims the id claimed earlier
  const r = await claim(gh, repo, rec()); expect(!r.ok && r.reason === 'ALREADY_CLAIMED', 'separate-runner replay is refused as ALREADY_CLAIMED (got ' + (r.reason || 'CLAIMED') + ')');
} else if (phase === 'protect') { // update and deletion with the workflow token must be denied and the ref must be unchanged
  const before = await gh('GET', `/repos/${repo}/git/ref/${refPath()}`); expect(before.status === 200, 'claim ref exists before protection probes');
  const sha = before.json?.object?.sha;
  const u1 = await gh('PATCH', `/repos/${repo}/git/refs/${refPath()}`, { sha: e.GITHUB_SHA, force: false }); expect(u1.status >= 400, 'non-force update denied (status ' + u1.status + ')');
  const u2 = await gh('PATCH', `/repos/${repo}/git/refs/${refPath()}`, { sha: e.GITHUB_SHA, force: true }); expect(u2.status >= 400, 'force update denied (status ' + u2.status + ')');
  const d = await gh('DELETE', `/repos/${repo}/git/refs/${refPath()}`); expect(d.status >= 400, 'deletion denied (status ' + d.status + ')');
  const after = await gh('GET', `/repos/${repo}/git/ref/${refPath()}`); expect(after.status === 200 && after.json?.object?.sha === sha, 'ref still exists with unchanged sha');
} else if (phase === 'invalid') { // 422 from an invalid reference must NOT be classed as a duplicate
  const r = await claim(gh, repo, rec({ approvalCommit: 'f'.repeat(40) })); expect(!r.ok && r.reason !== 'ALREADY_CLAIMED', 'invalid commit is not classed as a duplicate (got ' + r.reason + ')');
  const raw = await gh('POST', `/repos/${repo}/git/refs`, { ref: claimRef(ID + '-invalid'), sha: 'f'.repeat(40) }); expect(raw.status === 422 || raw.status === 404, 'raw invalid ref POST rejected (status ' + raw.status + ')');
  const rb = await gh('GET', `/repos/${repo}/git/ref/${claimRef(ID + '-invalid').slice(5)}`); expect(rb.status === 404, 'no ref was created by the invalid request');
} else if (phase === 'receipt') {
  const a = await receipt(gh, repo, ID, e.GITHUB_SHA, { result: 'probe' }); const b = await receipt(gh, repo, ID, e.GITHUB_SHA, { result: 'probe' });
  expect(a.ok && !b.ok, 'receipt created once, replay refused (' + (b.reason || 'created twice') + ')');
} else if (phase === 'crash') { // claims, then the job dies before any receipt
  const r = await claim(gh, repo, rec());
  if (String(e.GITHUB_RUN_ATTEMPT) === '1') expect(r.ok, 'claimed before the simulated crash');
  else expect(!r.ok && r.reason === 'CLAIM_RECORD_INVALID', 'rerun attempt ' + e.GITHUB_RUN_ATTEMPT + ' refused before any claim (reason ' + (r.reason || 'CLAIMED') + ')');
  process.exit(1);
} else if (phase === 'after-crash') { // a later job in the same run: nothing can proceed; no receipt exists
  const c = await readClaim(gh, repo, ID); expect(c.ok, 'claim persists after the crash'); const r = await claim(gh, repo, rec()); const want = String(e.GITHUB_RUN_ATTEMPT) === '1' ? 'ALREADY_CLAIMED' : 'CLAIM_RECORD_INVALID'; expect(!r.ok && r.reason === want, 'reclaim after crash refused (expected ' + want + ', got ' + (r.reason || 'CLAIMED') + ')');
  const rc = await gh('GET', `/repos/${repo}/git/ref/${receiptRef(ID).slice(5)}`); expect(rc.status === 404, 'no receipt exists after the crash');
} else if (phase === 'rerun-refusal') { // evidence for owner-triggered reruns: attempt >1 can never claim
  if (String(e.GITHUB_RUN_ATTEMPT) !== '1') { out({ result: 'RERUN_REFUSED_ATTEMPT_' + e.GITHUB_RUN_ATTEMPT }); process.exit(1); }
  out({ result: 'attempt 1: use Re-run failed jobs / Re-run all jobs in the UI; attempt 2 must be refused' });
} else { console.error('unknown phase'); process.exit(2); }
process.exit(fail ? 1 : 0);
