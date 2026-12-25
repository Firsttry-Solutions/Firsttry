// node install_cli.mjs validate|verify|provenance|since|noinstall|deploys|classify|manifest ... : thin wrappers for the install workflow. Prints only fixed codes; never raw CLI output.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validateInstallRequest, verifyInstallApproval, evaluateNoInstall, evaluateDeployments, evaluateInstalled, evaluateProvenance, evaluateRunRecord, classifyInstall, errCodeOf, OUTCOMES, manifestHasNoLicensing, INSTALL_FIXED } from './install_lib.mjs';
const e = process.env, [cmd, a1, a2] = process.argv.slice(2);
const out = (s) => { console.log(s); if (e.GITHUB_STEP_SUMMARY) appendFileSync(e.GITHUB_STEP_SUMMARY, s + '\n'); };
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
if (cmd === 'validate') {
  const v = validateInstallRequest(e.REQUEST_JSON, e.GITHUB_REF, e.GITHUB_SHA);
  if (!v.ok) { console.error('REFUSED: ' + v.error); process.exit(1); }
  writeFileSync(a1, JSON.stringify(v.value)); process.exit(0);
} else if (cmd === 'verify') {
  const req = JSON.parse(readFileSync(a1, 'utf8'));
  const r = verifyInstallApproval({ guardDir: e.GUARD_DIR, approvalCommit: req.approval_commit, approvalPath: req.approval_path, approvalId: req.approval_id, candidateSha: req.candidate_sha, candidateManifestSha256: e.CANDIDATE_MANIFEST_SHA256,
    allowedSignersFile: e.ALLOWED_SIGNERS_FILE, allowedSignersSha256: e.ALLOWED_SIGNERS_SHA256, signerFingerprint: e.SIGNER_FINGERPRINT, guardCodeSha: e.GUARD_CODE_SHA, maxHours: 24 });
  out([`install_approval_verification=${r.ok ? 'PASS' : 'FAIL'} signer=trusted-fingerprint expiry_max_hours=24`, ...(r.errors || []).map((x) => 'refused: ' + x)].join('\n'));
  if (!r.ok) process.exit(1);
  appendFileSync(e.GITHUB_OUTPUT, `approval_sha256=${r.approvalSha256}\n`);
} else if (cmd === 'manifest') {
  const ok = manifestHasNoLicensing(read(a1)) && new RegExp(`^\\s*id:\\s*ari:cloud:ecosystem::app/${INSTALL_FIXED.appId}\\s*$`, 'm').test(read(a1));
  out(`manifest_gate=${ok ? 'PASS' : 'FAIL'} (DEV app id, no licensing)`); process.exit(ok ? 0 : 1);
} else if (cmd === 'provenance') {
  // Reads the guarded deploy's own durable claim and receipt tags and run record from GitHub (read-only) and binds them to the approval's deploy* fields. Writes the run window for the version check.
  const req = JSON.parse(readFileSync(a1, 'utf8')), repo = e.GITHUB_REPOSITORY;
  const ap = JSON.parse(execFileSync('git', ['-C', e.GUARD_DIR, 'show', `HEAD:${req.approval_path}`], { encoding: 'utf8' }));
  const gh = async (path) => { const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${e.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'ft-guarded-install' }, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('http ' + r.status); return r.json(); };
  const tagRecord = async (ns) => { const ref = await gh(`git/ref/tags/${ns}/${createHash('sha256').update(ap.deployApprovalId).digest('hex')}`); const tg = await gh(`git/tags/${ref.object.sha}`); return JSON.parse(tg.message); };
  let v;
  try {
    const [c, r, run] = await Promise.all([tagRecord('ft-claim'), tagRecord('ft-receipt'), gh(`actions/runs/${ap.deployRunId}`)]);
    v = evaluateProvenance(ap, c, r); if (v.ok) v = evaluateRunRecord(run, ap.deployRunId, c);
  } catch { v = { ok: false, code: 'PROVENANCE_READ_FAILED' }; }
  out(v.ok ? 'provenance_check=PASS (claim, receipt and run record bind candidate, approval commit, run id, attempt 1, artifact digest and success)' : `provenance_check=FAIL code=${v.code}`);
  if (!v.ok) process.exit(1);
  writeFileSync(a2, JSON.stringify(v.window));
} else if (cmd === 'since') {
  // Lower bound for `forge deploy list --since`: 10 minutes before the deploy run started, so the CLI's unfiltered-by-environment paging stays far below its 100-per-page limit.
  const w = JSON.parse(read(e.RUN_WINDOW_FILE) || 'null'); if (!w || !Number.isFinite(w.startMs)) { console.error('since=FAIL'); process.exit(1); }
  process.stdout.write(new Date(w.startMs - 600000).toISOString());
} else if (cmd === 'noinstall') {
  const v = evaluateNoInstall(read(a1), a2); out(v.ok ? 'noinstall_check=PASS' : `noinstall_check=FAIL code=${v.code}`); process.exit(v.ok ? 0 : 1);
} else if (cmd === 'deploys') {
  // Deployment identity from the real `forge deploy list --json`: exactly one Success deployment of the approved major inside the recorded run window and nothing after it.
  // FP_OUT: write the fingerprint; FP_EXPECT: it must equal the fingerprint recorded earlier (an intervening deployment changes it).
  const window = e.RUN_WINDOW_FILE ? JSON.parse(read(e.RUN_WINDOW_FILE) || 'null') : null;
  let v = evaluateDeployments(read(a1), a2, window);
  if (v.ok && e.FP_EXPECT && v.fingerprint !== read(e.FP_EXPECT).trim()) v = { ok: false, code: 'DEPLOY_STATE_CHANGED_SINCE_PRECHECK' };
  if (v.ok && e.FP_OUT) writeFileSync(e.FP_OUT, v.fingerprint);
  out(v.ok ? 'deploy_identity_check=PASS (exactly one successful staging deployment of the approved major inside the recorded deploy run window; none after it)' : `deploy_identity_check=FAIL code=${v.code}`); process.exit(v.ok ? 0 : 1);
} else if (cmd === 'classify') {
  // classify <attemptFlag> <installRcFile> <postInstallsJson> <postInstallsRc> <postDeploysJson> <postDeploysRc>
  const [flag, rcFile, pij, pir, pdj, pdr, errFile] = process.argv.slice(3);
  const attempted = read(flag).trim() === 'ATTEMPTED';
  const window = e.RUN_WINDOW_FILE ? JSON.parse(read(e.RUN_WINDOW_FILE) || 'null') : null;
  const r = classifyInstall({ attempted, installErrCode: attempted && errFile ? errCodeOf(read(errFile)) : null, installRc: attempted ? (read(rcFile).trim() || 'NO_RC') : null, postInstalls: pir ? { json: read(pij), rc: pir } : null,
    postDeploys: pdr ? { json: read(pdj), rc: pdr } : null, window, preFingerprint: e.FP_EXPECT ? read(e.FP_EXPECT).trim() : null });
  out(`install_outcome=${r.outcome} code=${r.code}${r.installationId ? ' installation_id=' + r.installationId : ''}${r.outcome === OUTCOMES.VERIFIED ? '' : ' (no retry; the approval stays consumed until the owner reconciles it)'}`);
  if (e.GITHUB_OUTPUT) appendFileSync(e.GITHUB_OUTPUT, `outcome=${r.outcome}\n`);
  process.exit(r.outcome === OUTCOMES.VERIFIED ? 0 : 1);
} else { console.error('unknown command'); process.exit(2); }
