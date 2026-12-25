// Pure logic for the guarded INSTALL-ONLY operation (DEV app, staging environment, one named site, product Jira, fresh install only).
// Deploy and install are mutually exclusive by construction: the install approval carries operation "install" and its own exact key set, which the deploy verifier (unchanged) refuses as unknown fields;
// a deploy approval lacks those keys and is refused here. Claim/receipt/replay protection is the existing guarded_lib (unchanged). Nothing here calls the network.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const INSTALL_REF = 'refs/heads/forge-guarded/run';
export const INSTALL_FIXED = Object.freeze({
  operation: 'install', appId: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', environment: 'staging', environmentId: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0',
  site: 'one-atlas-y8y2x.atlassian.net', product: 'jira', deployedVersion: '3.0.0', guardSha: 'b13b39af71c051d574c7af86b6f1cc4103062293',
});
const REQ_KEYS = ['mode', 'candidate_sha', 'approval_commit', 'approval_path', 'approval_id'];
const HEX40 = /^[0-9a-f]{40}$/, HEX64 = /^[0-9a-f]{64}$/;
export const APPROVAL_DIR = 'atlassian/forge-app/tools/release/approvals/';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function validateInstallRequest(text, githubRef, githubSha) {
  if (githubRef !== INSTALL_REF) return { ok: false, error: 'unexpected ref' };
  if (!HEX40.test(githubSha || '')) return { ok: false, error: 'validation commit sha invalid' };
  let r; try { r = JSON.parse(text); } catch { return { ok: false, error: 'request is not valid JSON' }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'request must be an object' };
  const k = Object.keys(r).sort();
  if (k.length !== REQ_KEYS.length || !REQ_KEYS.every((x) => k.includes(x))) return { ok: false, error: 'request must contain exactly: ' + REQ_KEYS.join(', ') };
  if (!['dry_run', 'execute'].includes(r.mode)) return { ok: false, error: 'mode must be dry_run or execute' };
  if (!HEX40.test(r.candidate_sha) || !HEX40.test(r.approval_commit)) return { ok: false, error: 'candidate_sha and approval_commit must be 40 lowercase hex' };
  if (r.candidate_sha === githubSha || r.approval_commit === githubSha || r.candidate_sha === r.approval_commit) return { ok: false, error: 'candidate, approval commit and validation commit must all differ' };
  if (typeof r.approval_path !== 'string' || !/^atlassian\/forge-app\/tools\/release\/approvals\/install-[A-Za-z0-9._-]{1,72}\.json$/.test(r.approval_path) || r.approval_path.includes('..')) return { ok: false, error: 'approval_path must be an install-*.json file under ' + APPROVAL_DIR };
  if (typeof r.approval_id !== 'string' || !/^[A-Za-z0-9._-]{16,128}$/.test(r.approval_id) || r.approval_id.startsWith('probe-')) return { ok: false, error: 'approval_id invalid' };
  return { ok: true, value: { ...r } };
}

// deploy* fields bind the approval to the exact guarded deployment of the candidate (its claim and receipt records), so a version number alone is never the evidence.
const KEYS = ['approvalId', 'operation', 'applicationSha', 'appId', 'environment', 'environmentId', 'site', 'product', 'deployedVersion', 'manifestSha256', 'guardSha', 'deployApprovalId', 'deployApprovalCommit', 'deployRunId', 'deployBuildOutputsSha256', 'approvedBy', 'approvedAt', 'expiresAt'];

// o: { guardDir, approvalCommit, approvalPath, approvalId, candidateSha, candidateManifestSha256, allowedSignersFile, allowedSignersSha256, signerFingerprint, guardCodeSha, now?, maxHours? }
export function verifyInstallApproval(o) {
  const errors = []; const need = (c, m) => { if (!c) errors.push(m); };
  const now = o.now ?? Date.now(); const maxMs = (o.maxHours ?? 24) * 3600 * 1000;
  let a = null;
  try {
    need(sha256(readFileSync(o.allowedSignersFile)) === o.allowedSignersSha256, 'allowed-signers file differs from the pinned trusted identity');
    need(git(o.guardDir, 'rev-parse', 'HEAD') === o.approvalCommit, 'checked-out commit is not the requested approval commit');
    need(git(o.guardDir, 'rev-parse', 'HEAD^') === o.guardCodeSha, 'approval commit is not directly on the approved guard code commit');
    need(git(o.guardDir, 'diff', '--name-only', 'HEAD^', 'HEAD') === o.approvalPath, 'approval commit must change exactly the approval file');
    need(git(o.guardDir, 'status', '--porcelain') === '', 'guard checkout is not clean');
    const sv = spawnSync('git', ['-C', o.guardDir, '-c', `gpg.ssh.allowedSignersFile=${o.allowedSignersFile}`, 'verify-commit', '--verbose', 'HEAD'], { encoding: 'utf8' });
    const out = sv.status === 0 ? (sv.stdout || '') + (sv.stderr || '') : '';
    need(out.includes('Good "git" signature') && out.includes(o.signerFingerprint), 'approval commit is not signed by the trusted owner release identity');
    a = JSON.parse(git(o.guardDir, 'show', `HEAD:${o.approvalPath}`));
  } catch (e) { errors.push('verification step failed: ' + String(e.message).split('\n')[0].slice(0, 120)); }
  if (!a || typeof a !== 'object' || Array.isArray(a)) { errors.push('approval is not a JSON object'); return { ok: false, errors }; }
  for (const k of Object.keys(a)) need(KEYS.includes(k), 'unexpected approval field: ' + k.slice(0, 40));
  for (const k of KEYS) need(a[k] !== undefined, 'missing approval field: ' + k);
  need(a.operation === 'install', 'approval operation is not install');
  need(a.approvalId === o.approvalId, 'approvalId does not equal the request');
  need(a.applicationSha === o.candidateSha, 'applicationSha does not equal the requested candidate');
  for (const k of ['appId', 'environment', 'environmentId', 'site', 'product', 'deployedVersion']) need(a[k] === INSTALL_FIXED[k], `approval ${k} is not the approved install target`);
  need(a.guardSha === o.guardCodeSha, 'approval guardSha is not the approved guard code commit');
  need(typeof a.deployApprovalId === 'string' && /^[A-Za-z0-9._-]{16,128}$/.test(a.deployApprovalId) && a.deployApprovalId !== a.approvalId, 'deployApprovalId invalid or equal to the install approval id');
  need(HEX40.test(a.deployApprovalCommit || ''), 'deployApprovalCommit invalid');
  need(/^\d{5,20}$/.test(String(a.deployRunId ?? '')), 'deployRunId invalid');
  need(HEX64.test(a.deployBuildOutputsSha256 || ''), 'deployBuildOutputsSha256invalid');
  need(a.manifestSha256 === o.candidateManifestSha256 && HEX64.test(a.manifestSha256 || ''), 'approved manifest digest does not equal the candidate manifest.yml');
  const ex = Date.parse(a.expiresAt), ap = Date.parse(a.approvedAt);
  need(Number.isFinite(ex) && Number.isFinite(ap), 'approvedAt/expiresAt invalid');
  need(ex > now, 'approval expired');
  need(ap <= now + 5 * 60 * 1000, 'approvedAt is in the future');
  need(ex - ap <= maxMs && ex - now <= maxMs, `approval lifetime exceeds ${o.maxHours ?? 24} hours`);
  return { ok: errors.length === 0, errors, approvalSha256: sha256(git(o.guardDir, 'show', `HEAD:${o.approvalPath}`)) };
}

// ---- pre-install and post-install evaluators over `forge ... --json` output. Unrecognised structure always fails closed. ----
const asList = (json) => { let r; try { r = JSON.parse(json); } catch { return null; } return Array.isArray(r) ? r : r && typeof r === 'object' && Array.isArray(r.installations) ? r.installations : r && typeof r === 'object' && Array.isArray(r.deployments) ? r.deployments : null; };
const norm = (s) => String(s ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };

// No installation of any kind on the staging environment (fresh install only): any existing installation refuses, which also refuses upgrades.
export function evaluateNoInstall(json, rc) {
  if (String(rc) !== '0') return { ok: false, code: 'LIST_FAILED' };
  const l = asList(json); if (!l) return { ok: false, code: 'LIST_UNRECOGNISED' };
  return l.length === 0 ? { ok: true } : { ok: false, code: 'EXISTING_INSTALLATION' };
}
// The newest deployment on staging must be exactly the approved version AND, when a run window is given, it must have been created inside the window of the recorded guarded deploy run.
// A version number alone is never exact-candidate evidence: linked=false means the Forge listing carried no usable timestamp (explicit UNVERIFIED link); requireLink turns that into a failure.
const TS_KEYS = ['createdAt', 'created', 'deployedAt', 'deployed', 'date', 'timestamp', 'updatedAt'];
export function evaluateDeployedVersion(json, rc, version, window = null, requireLink = false) {
  if (String(rc) !== '0') return { ok: false, code: 'DEPLOY_LIST_FAILED' };
  const l = asList(json); if (!l || l.length === 0) return { ok: false, code: 'DEPLOY_LIST_UNRECOGNISED' };
  const vs = l.map((d) => pick(d, 'version', 'appVersion', 'majorVersion')).map((v) => (v === undefined ? undefined : String(v)));
  if (vs.some((v) => v === undefined)) return { ok: false, code: 'DEPLOY_VERSION_UNRECOGNISED' };
  const bad = l.find((d) => { const s = pick(d, 'status', 'state'); return s !== undefined && !/^(success|succeeded|deployed|complete|completed|ok)$/i.test(String(s)); });
  if (bad && String(pick(bad, 'version', 'appVersion', 'majorVersion')) === version) return { ok: false, code: 'DEPLOYMENT_NOT_SUCCESSFUL' };
  const newest = vs[0]; // forge lists newest first; the check below also refuses if any LATER-listed entry is a higher version
  const num = (v) => v.split('.').map((x) => Number(x));
  const cmp = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  if (vs.some((v) => !/^\d+(\.\d+){0,2}$/.test(v))) return { ok: false, code: 'DEPLOY_VERSION_UNRECOGNISED' };
  const top = vs.reduce((m, v) => (cmp(v, m) > 0 ? v : m), vs[0]);
  if (!(cmp(top, version) === 0 && cmp(newest, version) === 0)) return { ok: false, code: 'DEPLOYED_VERSION_MISMATCH' };
  let linked = false;
  if (window) {
    const raw = pick(l[0], ...TS_KEYS); const ts = raw === undefined ? NaN : Date.parse(String(raw));
    if (Number.isFinite(ts)) {
      if (ts < window.startMs - 60000 || ts > window.endMs + 60000) return { ok: false, code: 'DEPLOY_TIME_OUTSIDE_RUN_WINDOW' };
      linked = true;
    }
  }
  if (requireLink && !linked) return { ok: false, code: 'DEPLOY_LINK_UNVERIFIED' };
  return { ok: true, linked };
}
// The guarded deploy run itself: the exact workflow, locked ref, dispatch, attempt 1, completed and successful. Returns its time window.
export function evaluateRunRecord(run, runId) {
  if (!run || typeof run !== 'object') return { ok: false, code: 'RUN_RECORD_MISSING' };
  if (String(run.id) !== String(runId)) return { ok: false, code: 'RUN_ID_MISMATCH' };
  if (run.path !== '.github/workflows/forge-guarded-staging-deploy.yml') return { ok: false, code: 'RUN_NOT_THE_DEPLOY_WORKFLOW' };
  if (run.head_branch !== 'forge-guarded/run' || run.event !== 'workflow_dispatch') return { ok: false, code: 'RUN_NOT_FROM_LOCKED_REF' };
  if (run.status !== 'completed' || run.conclusion !== 'success') return { ok: false, code: 'RUN_NOT_SUCCESSFUL' };
  if (Number(run.run_attempt) !== 1) return { ok: false, code: 'RUN_ATTEMPT_NOT_1' };
  const startMs = Date.parse(run.run_started_at || run.created_at), endMs = Date.parse(run.updated_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return { ok: false, code: 'RUN_TIMES_INVALID' };
  return { ok: true, window: { startMs, endMs } };
}
// After the install: exactly one installation whose listing AUTHORITATIVELY shows the exact approved id, site, product, environment, app and full deployed version.
// A listing that omits the app or the version is NOT verification: it returns an explicit UNVERIFIED code (never ok), and the workflow reports installation state UNVERIFIED until read back by another supported source.
export function evaluateInstalled(json, rc, want = INSTALL_FIXED) {
  if (String(rc) !== '0') return { ok: false, code: 'POST_LIST_FAILED' };
  const l = asList(json); if (!l) return { ok: false, code: 'POST_LIST_UNRECOGNISED' };
  if (l.length !== 1) return { ok: false, code: 'POST_COUNT_' + l.length };
  const i = l[0]; const id = pick(i, 'id', 'installationId');
  if (!id || typeof id !== 'string' || !/^[A-Za-z0-9._-]{4,80}$/.test(id)) return { ok: false, code: 'POST_NO_INSTALLATION_ID' };
  const site = pick(i, 'site', 'siteUrl', 'url'); if (site === undefined) return { ok: false, code: 'POST_UNVERIFIED_SITE_MISSING' }; if (norm(site) !== norm(want.site)) return { ok: false, code: 'POST_SITE_MISMATCH' };
  const prod = pick(i, 'product', 'productName'); if (prod === undefined) return { ok: false, code: 'POST_UNVERIFIED_PRODUCT_MISSING' }; if (String(prod).toLowerCase() !== want.product) return { ok: false, code: 'POST_PRODUCT_MISMATCH' };
  const env = pick(i, 'environmentKey', 'environment'); if (env === undefined) return { ok: false, code: 'POST_UNVERIFIED_ENVIRONMENT_MISSING' }; if (String(env).toLowerCase() !== want.environment) return { ok: false, code: 'POST_ENVIRONMENT_MISMATCH' };
  const app = pick(i, 'appId', 'app'); if (app === undefined) return { ok: false, code: 'POST_UNVERIFIED_APP_MISSING' };
  const appStr = String(app); if (appStr !== want.appId && appStr !== `ari:cloud:ecosystem::app/${want.appId}`) return { ok: false, code: 'POST_APP_MISMATCH' };
  const ver = pick(i, 'version', 'appVersion'); if (ver === undefined) return { ok: false, code: 'POST_UNVERIFIED_VERSION_MISSING' };
  if (String(ver) !== want.deployedVersion) return { ok: false, code: 'POST_VERSION_MISMATCH' };
  return { ok: true, installationId: id };
}
// Authoritative provenance of the deployment being installed: the guarded deploy's own durable claim and receipt records (candidate, signed approval commit, run id, artifact digest, success result).
export function evaluateProvenance(a, claimRec, receiptRec) {
  if (!claimRec || !receiptRec) return { ok: false, code: 'PROVENANCE_RECORD_MISSING' };
  const c = claimRec, r = receiptRec;
  if (c.approvalId !== a.deployApprovalId || r.approvalId !== a.deployApprovalId) return { ok: false, code: 'PROVENANCE_APPROVAL_ID_MISMATCH' };
  if (c.approvalCommit !== a.deployApprovalCommit || r.approvalCommit !== a.deployApprovalCommit) return { ok: false, code: 'PROVENANCE_APPROVAL_COMMIT_MISMATCH' };
  if (c.candidate !== a.applicationSha || r.candidate !== a.applicationSha) return { ok: false, code: 'PROVENANCE_CANDIDATE_MISMATCH' };
  if (String(c.runId) !== String(a.deployRunId) || String(r.run_id) !== String(a.deployRunId)) return { ok: false, code: 'PROVENANCE_RUN_MISMATCH' };
  if (c.runAttempt !== '1' || String(r.run_attempt) !== '1') return { ok: false, code: 'PROVENANCE_ATTEMPT_MISMATCH' };
  if (c.buildOutputsSha256 !== a.deployBuildOutputsSha256) return { ok: false, code: 'PROVENANCE_BUILD_DIGEST_MISMATCH' };
  if (r.deploy_job_result !== 'success') return { ok: false, code: 'PROVENANCE_DEPLOY_NOT_SUCCESSFUL' };
  return { ok: true };
}
// Zero cost (machine-checkable part): the candidate manifest must not enable licensing/billing.
export function manifestHasNoLicensing(manifestText) {
  return !/^\s*licensing\s*:/m.test(manifestText);
}
