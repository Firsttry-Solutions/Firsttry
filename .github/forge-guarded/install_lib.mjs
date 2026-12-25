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

const KEYS = ['approvalId', 'operation', 'applicationSha', 'appId', 'environment', 'environmentId', 'site', 'product', 'deployedVersion', 'manifestSha256', 'guardSha', 'approvedBy', 'approvedAt', 'expiresAt'];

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
// The newest deployment on staging must be exactly the approved version (provenance of what would be installed).
export function evaluateDeployedVersion(json, rc, version) {
  if (String(rc) !== '0') return { ok: false, code: 'DEPLOY_LIST_FAILED' };
  const l = asList(json); if (!l || l.length === 0) return { ok: false, code: 'DEPLOY_LIST_UNRECOGNISED' };
  const vs = l.map((d) => pick(d, 'version', 'appVersion', 'majorVersion')).map((v) => (v === undefined ? undefined : String(v)));
  if (vs.some((v) => v === undefined)) return { ok: false, code: 'DEPLOY_VERSION_UNRECOGNISED' };
  const newest = vs[0]; // forge lists newest first; the check below also refuses if any LATER-listed entry is a higher version
  const num = (v) => v.split('.').map((x) => Number(x));
  const cmp = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  if (vs.some((v) => !/^\d+(\.\d+){0,2}$/.test(v))) return { ok: false, code: 'DEPLOY_VERSION_UNRECOGNISED' };
  const top = vs.reduce((m, v) => (cmp(v, m) > 0 ? v : m), vs[0]);
  return cmp(top, version) === 0 && cmp(newest, version) === 0 ? { ok: true } : { ok: false, code: 'DEPLOYED_VERSION_MISMATCH' };
}
// After the install: exactly one installation, on the approved site, product, environment and app, with a non-empty id; version equals the approved one when the listing reports it.
export function evaluateInstalled(json, rc, want = INSTALL_FIXED) {
  if (String(rc) !== '0') return { ok: false, code: 'POST_LIST_FAILED' };
  const l = asList(json); if (!l) return { ok: false, code: 'POST_LIST_UNRECOGNISED' };
  if (l.length !== 1) return { ok: false, code: 'POST_COUNT_' + l.length };
  const i = l[0]; const id = pick(i, 'id', 'installationId');
  if (!id || typeof id !== 'string' || !/^[A-Za-z0-9._-]{4,80}$/.test(id)) return { ok: false, code: 'POST_NO_INSTALLATION_ID' };
  const site = pick(i, 'site', 'siteUrl', 'url'); if (norm(site) !== norm(want.site)) return { ok: false, code: 'POST_SITE_MISMATCH' };
  const prod = pick(i, 'product', 'productName'); if (String(prod ?? '').toLowerCase() !== want.product) return { ok: false, code: 'POST_PRODUCT_MISMATCH' };
  const env = pick(i, 'environmentKey', 'environment'); if (String(env ?? '').toLowerCase() !== want.environment) return { ok: false, code: 'POST_ENVIRONMENT_MISMATCH' };
  const app = pick(i, 'appId', 'app'); if (app !== undefined && !String(app).includes(want.appId)) return { ok: false, code: 'POST_APP_MISMATCH' };
  const ver = pick(i, 'version', 'appVersion', 'majorVersion'); if (ver !== undefined && String(ver).split('.')[0] !== want.deployedVersion.split('.')[0]) return { ok: false, code: 'POST_VERSION_MISMATCH' };
  return { ok: true, installationId: id };
}
// Zero cost (machine-checkable part): the candidate manifest must not enable licensing/billing.
export function manifestHasNoLicensing(manifestText) {
  return !/^\s*licensing\s*:/m.test(manifestText);
}
