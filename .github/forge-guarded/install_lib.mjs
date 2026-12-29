// Pure logic for the guarded INSTALL-ONLY operation (DEV app, staging environment, one named site, product Jira, fresh install only).
// Deploy and install are mutually exclusive by construction: the install approval carries operation "install" and its own exact key set, which the deploy verifier (unchanged) refuses as unknown fields;
// a deploy approval lacks those keys and is refused here. Claim/receipt/replay protection is the existing guarded_lib (unchanged). Nothing here calls the network.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const INSTALL_REF = 'refs/heads/forge-guarded/run';
export const INSTALL_FIXED = Object.freeze({
  operation: 'install', appId: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', environment: 'staging', environmentId: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0',
  site: 'one-atlas-y8y2x.atlassian.net', product: 'jira', deployedVersion: '3.0.0', guardSha: 'a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd',
});
const REQ_KEYS = ['mode', 'candidate_sha', 'approval_commit', 'approval_path', 'approval_id'];
const INST_ID = /^inst-[A-Za-z0-9._-]{11,123}$/;   // 16..128 chars in total, exactly the request validation's id length bounds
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
  if (typeof r.approval_id !== 'string' || !/^[A-Za-z0-9._-]{16,128}$/.test(r.approval_id) || !r.approval_id.startsWith('inst-')) return { ok: false, error: 'approval_id invalid (install approval ids start with inst-)' };
  return { ok: true, value: { ...r } };
}

// deploy* fields bind the approval to the exact guarded deployment of the candidate (its claim and receipt records), so a version number alone is never the evidence.
// Optional signed field: the owner's explicit acceptance that the deployment carries no Forge build tag (the unchanged guard runs a plain `forge deploy`, which creates none). Without it, an install is refused when no tag is bound.
const OPTIONAL_KEYS = ['acceptUnboundBuildTag'];
const KEYS = ['approvalId', 'operation', 'applicationSha', 'appId', 'environment', 'environmentId', 'site', 'product', 'deployedVersion', 'manifestSha256', 'guardSha', 'deployApprovalId', 'deployApprovalCommit', 'deployRunId', 'deployBuildOutputsSha256', 'reconciledInstallApprovalIds', 'approvedBy', 'approvedAt', 'expiresAt'];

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
  for (const k of Object.keys(a)) need(KEYS.includes(k) || OPTIONAL_KEYS.includes(k), 'unexpected approval field: ' + k.slice(0, 40));
  need(a.acceptUnboundBuildTag === undefined || a.acceptUnboundBuildTag === true, 'acceptUnboundBuildTag, when present, must be exactly true');
  for (const k of KEYS) need(a[k] !== undefined, 'missing approval field: ' + k);
  need(a.operation === 'install', 'approval operation is not install');
  need(a.approvalId === o.approvalId && INST_ID.test(String(a.approvalId)), 'approvalId does not equal the request or is not a valid inst- id');
  need(a.applicationSha === o.candidateSha, 'applicationSha does not equal the requested candidate');
  for (const k of ['appId', 'environment', 'environmentId', 'site', 'product']) need(a[k] === INSTALL_FIXED[k], `approval ${k} is not the approved install target`);
  need(typeof a.deployedVersion === 'string' && VERSION_RE.test(a.deployedVersion), 'approval deployedVersion is not a plain MAJOR.MINOR.PATCH version');
  need(a.guardSha === o.guardCodeSha, 'approval guardSha is not the approved guard code commit');
  need(typeof a.deployApprovalId === 'string' && /^[A-Za-z0-9._-]{16,128}$/.test(a.deployApprovalId) && a.deployApprovalId !== a.approvalId, 'deployApprovalId invalid or equal to the install approval id');
  need(HEX40.test(a.deployApprovalCommit || ''), 'deployApprovalCommit invalid');
  need(/^\d{5,20}$/.test(String(a.deployRunId ?? '')), 'deployRunId invalid');
  need(HEX64.test(a.deployBuildOutputsSha256 || ''), 'deployBuildOutputsSha256invalid');
  need(Array.isArray(a.reconciledInstallApprovalIds) && a.reconciledInstallApprovalIds.length <= 10 && a.reconciledInstallApprovalIds.every((x) => typeof x === 'string' && INST_ID.test(x) && x !== a.approvalId) && new Set(a.reconciledInstallApprovalIds).size === a.reconciledInstallApprovalIds.length, 'reconciledInstallApprovalIds must be a list (possibly empty) of earlier inst- approval ids the owner has reconciled');
  need(a.manifestSha256 === o.candidateManifestSha256 && HEX64.test(a.manifestSha256 || ''), 'approved manifest digest does not equal the candidate manifest.yml');
  const ex = Date.parse(a.expiresAt), ap = Date.parse(a.approvedAt);
  need(Number.isFinite(ex) && Number.isFinite(ap), 'approvedAt/expiresAt invalid');
  need(ex > now, 'approval expired');
  need(ap <= now + 5 * 60 * 1000, 'approvedAt is in the future');
  need(ex - ap <= maxMs && ex - now <= maxMs, `approval lifetime exceeds ${o.maxHours ?? 24} hours`);
  return { ok: errors.length === 0, errors, approvalSha256: sha256(git(o.guardDir, 'show', `HEAD:${o.approvalPath}`)), deployedVersion: typeof a.deployedVersion === 'string' && VERSION_RE.test(a.deployedVersion) ? a.deployedVersion : null };
}

// ---- evaluators over the REAL output of the pinned @forge/cli 16.2.0 (see selftest/fixtures/cli_16.2.0.json, captured from the real CLI). Anything unrecognised fails closed. ----
// Real shapes (verified against the CLI's own code and fixtures):
//   forge install list --json  -> [{ id: "ari:cloud:ecosystem::installation/..", environment: "staging", site: "<host>" (the CLOUD ID when the host cannot be resolved), product: "Jira",
//                                  majorVersion: "3 (Latest)", appVersion: "3", status }]   (no app id, no minor version; unit installs carry unit/connectedTo instead of site/product)
//   forge deploy list --json   -> [{ createdAt, createdBy (a person name: never printed), environmentKey, majorVersion: "3" (major only), status: "Success" | raw state, buildTag, expiry*, }]
//   An error is a non-zero exit with nothing on stdout; deploy list prints "[]" when the server returns no deployments node (so "[]" is never proof of absence of an error).
const ANSI = /\u001b\[[0-9;]*m/g;
export function parseCliArray(stdout) {
  const s = String(stdout ?? '').replace(ANSI, '').trim(); if (!s.startsWith('[')) return null;
  let r; try { r = JSON.parse(s); } catch { return null; } return Array.isArray(r) && r.every((x) => x && typeof x === 'object' && !Array.isArray(x)) ? r : null;
}
const INSTALL_ID = /^[A-Za-z0-9:._\/-]{4,200}$/, CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HEALTHY_INSTALL_STATUS = 'Up-to-date';
const majorOf = (v) => String(v).split('.')[0];
export const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

// Fresh install only: any installation of the app on the staging environment refuses (this also refuses upgrades). Empty stdout or a non-array is an error, never "no installation".
export function evaluateNoInstall(json, rc) {
  if (String(rc) !== '0') return { ok: false, code: 'LIST_FAILED' };
  const l = parseCliArray(json); if (!l) return { ok: false, code: 'LIST_UNRECOGNISED' };
  if (l.some((i) => typeof i.id !== 'string' || i.id.length === 0)) return { ok: false, code: 'LIST_UNRECOGNISED' };
  return l.length === 0 ? { ok: true } : { ok: false, code: 'EXISTING_INSTALLATION' };
}

// Deployment identity. Forge exposes NO artifact digest, no full version and no build input hash through the CLI, so identity is established by the signed chain (approval -> claim -> receipt -> run record)
// PLUS the Forge listing itself: exactly one successful staging deployment created inside that run's time window, of the approved major version, and no deployment of any kind created after it.
// Returns a fingerprint of the relevant entries (person names excluded) so a later listing can be compared for intervening deployments.
export const DEPLOY_TOLERANCE_MS = 120000;
// The CLI fetches ALL environments' deployments in pages of 100 (filtering by environment afterwards, client side) and silently stops (rc 0) if a later page returns no nodes. The workflow bounds the fetch with `--since <run start - 10 min>`; a result of 100 or more entries is refused as possibly partial (fail closed). This is a bounded mitigation, not proof for the whole environment history.
export const DEPLOY_PAGE_SIZE = 100;
// D4: the Forge deployment build tag (an immutable per-deployment label shown by `forge deploy list`). Its exact format is not documented, so only a conservative character class is accepted; anything else is never recorded or trusted.
export const BUILD_TAG_RE = /^[A-Za-z0-9._:+-]{1,80}$/;
export const isBuildTag = (t) => typeof t === 'string' && BUILD_TAG_RE.test(t);
export function evaluateDeployments(json, rc, window, wantMajor = majorOf(INSTALL_FIXED.deployedVersion), envKey = INSTALL_FIXED.environment, wantBuildTag = null) {
  if (String(rc) !== '0') return { ok: false, code: 'DEPLOY_LIST_FAILED' };
  const l = parseCliArray(json); if (!l || l.length === 0) return { ok: false, code: 'DEPLOY_LIST_UNRECOGNISED' };
  if (l.length >= DEPLOY_PAGE_SIZE) return { ok: false, code: 'DEPLOY_LIST_POSSIBLY_PARTIAL' };
  if (!window || !Number.isFinite(window.startMs) || !Number.isFinite(window.endMs)) return { ok: false, code: 'DEPLOY_WINDOW_MISSING' };
  const rows = [];
  for (const d of l) {
    const ts = Date.parse(d.createdAt);
    if (!Number.isFinite(ts) || typeof d.status !== 'string' || typeof d.majorVersion !== 'string' || typeof d.environmentKey !== 'string') return { ok: false, code: 'DEPLOY_ENTRY_UNRECOGNISED' };
    if (d.environmentKey !== envKey) return { ok: false, code: 'DEPLOY_ENVIRONMENT_MISMATCH' };
    rows.push({ ts, createdAt: d.createdAt, status: d.status, majorVersion: d.majorVersion, buildTag: typeof d.buildTag === 'string' ? d.buildTag : null });
  }
  const lo = window.startMs - DEPLOY_TOLERANCE_MS, hi = window.endMs + DEPLOY_TOLERANCE_MS;
  const relevant = rows.filter((r) => r.ts >= lo).sort((a, b) => a.ts - b.ts || a.createdAt.localeCompare(b.createdAt));
  const fingerprint = sha256(JSON.stringify(relevant.map(({ createdAt, status, majorVersion, buildTag }) => [createdAt, status, majorVersion, buildTag])));
  if (relevant.some((r) => r.ts > hi)) return { ok: false, code: 'INTERVENING_DEPLOYMENT_AFTER_RUN', fingerprint };
  if (relevant.length === 0) return { ok: false, code: 'DEPLOY_NOT_FOUND_IN_RUN_WINDOW', fingerprint };
  if (relevant.length > 1) return { ok: false, code: 'DEPLOY_IDENTITY_AMBIGUOUS_IN_RUN_WINDOW', fingerprint };
  const one = relevant[0];
  if (one.status !== 'Success') return { ok: false, code: 'DEPLOYMENT_NOT_SUCCESSFUL', fingerprint };
  if (one.majorVersion !== wantMajor) return { ok: false, code: 'DEPLOYED_MAJOR_MISMATCH', fingerprint };
  if (wantBuildTag !== null) {
    if (typeof wantBuildTag !== 'string' || wantBuildTag.length === 0 || one.buildTag === null) return { ok: false, code: 'DEPLOY_BUILD_TAG_MISSING', fingerprint };
    if (one.buildTag !== wantBuildTag) return { ok: false, code: 'DEPLOY_BUILD_TAG_MISMATCH', fingerprint };
  }
  return { ok: true, fingerprint, deployedAt: one.createdAt, buildTag: one.buildTag, buildTagBound: wantBuildTag !== null };   // buildTagBound false: identity rests on the signed chain and the run window only, NOT on a build tag
}
// The guarded deploy run itself: the exact workflow, locked ref, dispatch, attempt 1, completed and successful. Returns its time window.
export function evaluateRunRecord(run, runId, claim = null) {
  if (!run || typeof run !== 'object') return { ok: false, code: 'RUN_RECORD_MISSING' };
  if (String(run.id) !== String(runId)) return { ok: false, code: 'RUN_ID_MISMATCH' };
  if (String(run.path).replace(/@.*$/, '') !== '.github/workflows/forge-guarded-staging-deploy.yml') return { ok: false, code: 'RUN_NOT_THE_DEPLOY_WORKFLOW' };
  if (run.head_branch !== 'forge-guarded/run' || run.event !== 'workflow_dispatch') return { ok: false, code: 'RUN_NOT_FROM_LOCKED_REF' };
  if (run.status !== 'completed' || run.conclusion !== 'success') return { ok: false, code: 'RUN_NOT_SUCCESSFUL' };
  if (Number(run.run_attempt) !== 1) return { ok: false, code: 'RUN_ATTEMPT_NOT_1' };
  if (claim && (!HEX40.test(String(claim.validationCommit)) || run.head_sha !== claim.validationCommit)) return { ok: false, code: 'RUN_HEAD_NOT_CLAIM_VALIDATION_COMMIT' };
  const startMs = Date.parse(run.run_started_at || run.created_at), endMs = Date.parse(run.updated_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return { ok: false, code: 'RUN_TIMES_INVALID' };
  return { ok: true, window: { startMs, endMs } };
}

// After the install: exactly one installation whose listing shows the exact approved environment, site, product and major version. The listing does NOT echo the app id (the query is scoped by the app id the CLI was given)
// and carries no minor version: the result says so (notEchoed) and never claims more. A site that is the cloud id (host unresolved), a unit install, or any missing field is UNVERIFIED, never ok.
export function evaluateInstalled(json, rc, want = INSTALL_FIXED) {
  if (String(rc) !== '0') return { ok: false, code: 'POST_LIST_FAILED' };
  const l = parseCliArray(json); if (!l) return { ok: false, code: 'POST_LIST_UNRECOGNISED' };
  if (l.length !== 1) return { ok: false, code: 'POST_COUNT_' + l.length };
  const i = l[0];
  if (typeof i.id !== 'string' || !INSTALL_ID.test(i.id)) return { ok: false, code: 'POST_NO_INSTALLATION_ID' };
  if (i.unit !== undefined || i.connectedTo !== undefined) return { ok: false, code: 'POST_NOT_A_SITE_INSTALLATION' };
  if (i.environment === undefined) return { ok: false, code: 'POST_UNVERIFIED_ENVIRONMENT_MISSING' }; if (String(i.environment) !== want.environment) return { ok: false, code: 'POST_ENVIRONMENT_MISMATCH' };
  if (i.site === undefined) return { ok: false, code: 'POST_UNVERIFIED_SITE_MISSING' }; if (CLOUD_ID.test(String(i.site))) return { ok: false, code: 'POST_UNVERIFIED_SITE_UNRESOLVED' };
  if (String(i.site).toLowerCase() !== want.site) return { ok: false, code: 'POST_SITE_MISMATCH' };
  if (i.product === undefined) return { ok: false, code: 'POST_UNVERIFIED_PRODUCT_MISSING' }; if (String(i.product).toLowerCase() !== want.product) return { ok: false, code: 'POST_PRODUCT_MISMATCH' };
  const wantMajor = majorOf(want.deployedVersion);
  if (i.status !== HEALTHY_INSTALL_STATUS) return { ok: false, code: i.status === undefined ? 'POST_UNVERIFIED_STATUS_MISSING' : 'POST_STATUS_UNRECOGNISED' };   // the only status the pinned CLI prints for a healthy, current installation (fixture install_list_one)
  if (i.appVersion === undefined || i.majorVersion === undefined) return { ok: false, code: 'POST_UNVERIFIED_VERSION_MISSING' };
  if (String(i.appVersion) !== wantMajor || majorOf(String(i.majorVersion).split(' ')[0]) !== wantMajor) return { ok: false, code: 'POST_VERSION_MISMATCH' };
  return { ok: true, installationId: i.id, notEchoed: ['appId', 'minorVersion'] };
}

// The four outcomes of an execute run. NOTHING here ever triggers a retry; anything not fully verified keeps the approval consumed until the owner reconciles it.
// Five recorded outcomes. Only VERIFIED is success; only FAILED allows the owner to consider a replacement approval (and only after reconciliation); every other outcome keeps the approval consumed with NO retry until the owner reconciles it.
//  NOT_ATTEMPTED  - the install command was never reached.
//  FAILED         - definitive rejection: a CLI error code raised at/before mutation rejection AND an empty, readable inventory.
//  VERIFIED       - exit 0, exactly one matching installation, unchanged deployment fingerprint, exactly one in-window deployment.
//  INCOMPLETE     - an installation WAS OBSERVED in the inventory but verification did not complete (mismatch, unresolved site, deployments changed, command failed/hung while an installation exists).
//  UNKNOWN        - NO installation observed and no definitive rejection (non-definitive CLI failure, killed/timeout, unreadable inventory, exit 0 with an empty inventory): the install may still land; reconcile before anything else. Never reported as success.
export const OUTCOMES = Object.freeze({ NOT_ATTEMPTED: 'INSTALL_NOT_ATTEMPTED', FAILED: 'INSTALL_FAILED', VERIFIED: 'INSTALL_SUCCEEDED_VERIFIED', INCOMPLETE: 'INSTALL_SUCCEEDED_VERIFICATION_INCOMPLETE', UNKNOWN: 'INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED' });
// INSTALL_FAILED is deliberately NOT here: the CLI also emits it when the mutation succeeded but returned no task id, or the polled task failed with a 5xx while the install may still land. These CLI codes are NECESSARY, not sufficient, for FAILED: INSTALL_REJECTED is also raised after acceptance (a polled task failing with a 4xx other than 429, success:false carrying a task/installation id, or without a status code), so FAILED additionally requires an empty readable inventory, and listing lag after an accepted install is unmeasured (documented limitation). Any other non-zero exit (e.g. a transport error while polling) may leave a task still running: INCOMPLETE, never FAILED.
export const DEFINITIVE_FAILURE = new Set(['INSTALL_REJECTED', 'DEPLOYMENT_NOT_FOUND']);
export const errCodeOf = (stderr) => (/^Error: \[([A-Z_]+)\]/m.exec(String(stderr ?? '').replace(ANSI, '')) || [])[1] ?? null;
export function classifyInstall(i) {
  const O = OUTCOMES;
  if (!i.attempted) return { outcome: O.NOT_ATTEMPTED, code: 'INSTALL_COMMAND_NOT_REACHED' };
  const list = i.postInstalls, ins = list ? evaluateNoInstall(list.json, list.rc) : null;
  const parsedList = list ? parseCliArray(list.json) : null;
  const observed = String(list?.rc) === '0' && Array.isArray(parsedList) && parsedList.length > 0;   // at least one installation entry was read
  const emptyReadable = ins !== null && ins.ok;  // (readable, empty)
  const unknown = (code) => ({ outcome: O.UNKNOWN, code });
  const incomplete = (code) => ({ outcome: O.INCOMPLETE, code });
  if (i.installRc === 'NO_RC') return observed ? incomplete('INSTALL_COMMAND_DID_NOT_FINISH_INSTALLATION_OBSERVED') : unknown('INSTALL_COMMAND_DID_NOT_FINISH_NO_INSTALLATION_OBSERVED');
  if (String(i.installRc) !== '0') {
    if (emptyReadable && DEFINITIVE_FAILURE.has(i.installErrCode)) {
      // One empty read is a snapshot: the CLI also raises these codes after acceptance, so the install may still land. FAILED needs a LATER, independent, readable empty read.
      const later = i.laterInstalls ? evaluateNoInstall(i.laterInstalls.json, i.laterInstalls.rc) : null;
      const laterParsed = i.laterInstalls ? parseCliArray(i.laterInstalls.json) : null;
      if (later && later.ok) return { outcome: O.FAILED, code: 'INSTALL_REJECTED_NO_INSTALLATION_PRESENT_CONFIRMED_LATER' };
      if (String(i.laterInstalls?.rc) === '0' && Array.isArray(laterParsed) && laterParsed.length > 0) return incomplete('INSTALL_COMMAND_FAILED_BUT_INSTALLATION_APPEARED_LATER');
      return unknown('INSTALL_REJECTED_AMBIGUOUS_NO_CONFIRMING_LATER_READ');
    }
    if (observed) return incomplete('INSTALL_COMMAND_FAILED_BUT_INSTALLATION_OBSERVED');
    return unknown(emptyReadable ? 'INSTALL_COMMAND_FAILED_NON_DEFINITIVE_NO_INSTALLATION_OBSERVED' : 'INSTALL_COMMAND_FAILED_STATE_UNREADABLE');
  }
  if (!list) return unknown('POST_LIST_NOT_READ');
  if (!observed) return unknown(emptyReadable ? 'EXIT_0_BUT_NO_INSTALLATION_OBSERVED' : 'POST_LIST_UNREADABLE');
  const v = evaluateInstalled(list.json, list.rc, i.want ?? INSTALL_FIXED);
  if (!v.ok) return incomplete(v.code);
  const dep = i.postDeploys ? evaluateDeployments(i.postDeploys.json, i.postDeploys.rc, i.window, majorOf((i.want ?? INSTALL_FIXED).deployedVersion), undefined, isBuildTag(i.wantBuildTag) ? i.wantBuildTag : null) : { ok: false, code: 'POST_DEPLOY_LIST_NOT_READ' };
  if (!dep.ok) return incomplete('POST_' + dep.code);
  if (!i.preFingerprint) return incomplete('PRE_FINGERPRINT_MISSING');
  if (dep.fingerprint !== i.preFingerprint) return incomplete('POST_DEPLOYMENTS_CHANGED_DURING_INSTALL');
  return { outcome: O.VERIFIED, code: 'OK', installationId: v.installationId, buildTagBound: dep.buildTagBound === true };
}

// Authoritative provenance of the deployment being installed: the guarded deploy's own durable claim and receipt records (candidate, signed approval commit, run id, artifact digest, success result).
export function evaluateProvenance(a, claimRec, receiptRec) {
  if (!claimRec || !receiptRec) return { ok: false, code: 'PROVENANCE_RECORD_MISSING' };
  const c = claimRec, r = receiptRec;
  if (c.v !== 1 || !HEX40.test(String(c.approvalCommit)) || !HEX40.test(String(c.candidate)) || !HEX40.test(String(c.validationCommit)) || !HEX64.test(String(c.approvalSha256)) || !HEX64.test(String(c.buildOutputsSha256)) || !HEX40.test(String(r.approvalCommit)) || !HEX40.test(String(r.candidate))) return { ok: false, code: 'PROVENANCE_RECORD_MALFORMED' };
  if (c.approvalId !== a.deployApprovalId || r.approvalId !== a.deployApprovalId) return { ok: false, code: 'PROVENANCE_APPROVAL_ID_MISMATCH' };
  if (c.approvalCommit !== a.deployApprovalCommit || r.approvalCommit !== a.deployApprovalCommit) return { ok: false, code: 'PROVENANCE_APPROVAL_COMMIT_MISMATCH' };
  if (c.candidate !== a.applicationSha || r.candidate !== a.applicationSha) return { ok: false, code: 'PROVENANCE_CANDIDATE_MISMATCH' };
  if (String(c.runId) !== String(a.deployRunId) || String(r.run_id) !== String(a.deployRunId)) return { ok: false, code: 'PROVENANCE_RUN_MISMATCH' };
  if (c.runAttempt !== '1' || String(r.run_attempt) !== '1') return { ok: false, code: 'PROVENANCE_ATTEMPT_MISMATCH' };
  if (c.buildOutputsSha256 !== a.deployBuildOutputsSha256) return { ok: false, code: 'PROVENANCE_BUILD_DIGEST_MISMATCH' };
  if (r.deploy_job_result !== 'success') return { ok: false, code: 'PROVENANCE_DEPLOY_NOT_SUCCESSFUL' };
  if (r.build_tag !== undefined && r.build_tag !== null && !isBuildTag(r.build_tag)) return { ok: false, code: 'PROVENANCE_BUILD_TAG_INVALID' };
  const tag = isBuildTag(r.build_tag) ? r.build_tag : null;
  if (tag === null && a.acceptUnboundBuildTag !== true) return { ok: false, code: 'PROVENANCE_BUILD_TAG_UNBOUND' };   // no tag recorded by the deploy: identity is not bound; refused unless the signed approval accepts that
  return { ok: true, buildTag: tag, buildTagBound: tag !== null };
}
// Zero cost (machine-checkable part): the candidate manifest must not enable licensing/billing.
// Secondary, fail-closed check (the primary binding is the owner-signed approval's manifestSha256, which fixes the exact manifest bytes). No comment stripping: a '#' inside a quoted value must never hide a key.
// A manifest is refused if any licensing-like KEY can appear (a word starting 'licens', quoted or not, followed by ':'), or if YAML constructs that can build or alias a key are present (escapes in double-quoted scalars, anchors, aliases, tags, merge keys, complex keys).
// A scope or value that merely contains the word (not as a key) is NOT refused.
export function manifestHasNoLicensing(manifestText) {
  const text = String(manifestText);
  if (/licens[A-Za-z]*["']?\s*:/i.test(text)) return false;                               // key spelled in any case, plain, quoted, block or flow
  if (/^\s*\?\s+["']?licens/im.test(text)) return false;                               // explicit '? licensing' key
  if (/"[^"\n]*\\/.test(text) || /\\\s*$/m.test(text)) return false;                // escapes in double-quoted scalars (\x73, \u0073, folded lines)
  if (/(^|[\s\[{,:-])[&*][A-Za-z0-9_-]/m.test(text)) return false;                      // anchors and aliases
  if (/(^|[\s\[{,:-])![^\s]*/m.test(text) || /^\s*<<\s*:/m.test(text) || /^\s*\?\s/m.test(text)) return false;   // tags, merge keys, complex keys
  return true;
}

// R2 machine enforcement: before ANY new install approval is consumed, every earlier install claim (approval ids starting inst-) must have a receipt that is definitive and safe
// (FAILED, NOT_ATTEMPTED or VERIFIED), unless the owner's signed approval lists that earlier id in reconciledInstallApprovalIds (the owner's recorded reconciliation).
// A claim with no receipt, an UNKNOWN or INCOMPLETE receipt, or an unreadable receipt blocks.
export const SAFE_PRIOR = new Set(['INSTALL_FAILED', 'INSTALL_NOT_ATTEMPTED', 'INSTALL_SUCCEEDED_VERIFIED']);
export function evaluatePriorInstalls(currentId, priors, reconciled) {
  const blocked = [];
  for (const p of priors) {
    if (!p || !INST_ID.test(String(p.approvalId))) continue;
    if (p.approvalId === currentId) continue;
    if ((reconciled || []).includes(p.approvalId)) continue;
    const r = p.receipt && typeof p.receipt === 'object' ? p.receipt : null, c = p.claim && typeof p.claim === 'object' ? p.claim : null;
    // A safe result counts only from a receipt bound to ITS claim: same approval id, candidate, run and first attempt, with a well-formed approval commit.
    const bound = r && c && r.approvalId === p.approvalId && c.approvalId === p.approvalId && HEX40.test(String(r.approvalCommit)) && HEX40.test(String(r.candidate)) && r.candidate === c.candidate && r.approvalCommit === c.approvalCommit
      && /^\d{5,20}$/.test(String(r.run_id)) && String(r.run_id) === String(c.runId) && String(r.run_attempt) === '1' && String(c.runAttempt) === '1';
    if (bound && SAFE_PRIOR.has(r.deploy_job_result)) continue;
    blocked.push(p.approvalId);
  }
  return blocked.length === 0 ? { ok: true } : { ok: false, code: 'PRIOR_INSTALL_UNRECONCILED', blocked: blocked.slice(0, 5) };
}

// R1: the deploy approval named by the signed install approval must be the real, owner-signed approval commit whose file hash equals the claim's approvalSha256.
// o: { dir (checkout at the deploy approval commit), commit, guardCodeSha, allowedSignersFile, signerFingerprint, deployApprovalId, applicationSha, claimApprovalSha256 }
export function verifyDeployApprovalFile(o) {
  const errors = []; const need = (c, m) => { if (!c) errors.push(m); };
  try {
    need(git(o.dir, 'rev-parse', 'HEAD') === o.commit, 'deploy approval checkout is not the named commit');
    need(git(o.dir, 'rev-parse', 'HEAD^') === o.guardCodeSha, 'deploy approval commit is not directly on the approved guard code commit');
    const path = git(o.dir, 'diff', '--name-only', 'HEAD^', 'HEAD');
    need(/^atlassian\/forge-app\/tools\/release\/approvals\/[A-Za-z0-9._-]{1,80}\.json$/.test(path) && !path.includes('\n') && !path.split('/').pop().startsWith('install-'), 'deploy approval commit must change exactly one deploy approval file');
    const sv = spawnSync('git', ['-C', o.dir, '-c', `gpg.ssh.allowedSignersFile=${o.allowedSignersFile}`, 'verify-commit', '--verbose', 'HEAD'], { encoding: 'utf8' });
    const so = sv.status === 0 ? (sv.stdout || '') + (sv.stderr || '') : '';
    need(so.includes('Good "git" signature') && so.includes(o.signerFingerprint), 'deploy approval commit is not signed by the trusted owner release identity');
    const text = git(o.dir, 'show', `HEAD:${path}`);
    need(sha256(text) === o.claimApprovalSha256, 'claim approvalSha256 does not equal the hash of the signed deploy approval file');
    const j = JSON.parse(text);
    need(j.approvalId === o.deployApprovalId && j.applicationSha === o.applicationSha, 'signed deploy approval does not name the same approval id and candidate');
    // D3: the owner-signed deploy approval itself must say licensing is disabled and name the exact manifest bytes being installed.
    need(j.licensingEnabled === false, 'signed deploy approval does not state licensingEnabled=false');
    need(HEX64.test(String(o.candidateManifestSha256 ?? '')) && j.deployedManifestSha256 === o.candidateManifestSha256, 'signed deploy approval manifest digest does not equal the candidate manifest.yml');
  } catch (e) { errors.push('deploy approval verification failed: ' + String(e.message).split('\n')[0].slice(0, 100)); }
  return errors.length === 0 ? { ok: true } : { ok: false, code: 'DEPLOY_APPROVAL_FILE_UNVERIFIED', errors };
}
