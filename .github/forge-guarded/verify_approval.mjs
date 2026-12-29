// Offline verification of the trusted approval BEFORE any durable consumption. No network, no secrets. Everything is checked against constants pinned in the reviewed workflow.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const KEYS = ['approvalId', 'applicationSha', 'target', 'appId', 'environment', 'environmentId', 'guardSha', 'buildTag', 'assetsSha256', 'deployedManifestSha256', 'licensingEnabled', 'generatedLicenceConfigSha256', 'buildDigest', 'packageLockSha256', 'digestScheme', 'bindingDigest', 'approvedBy', 'approvedAt', 'expiresAt', 'acknowledgedLintRules'];
const REQUIRED = KEYS.filter((k) => k !== 'acknowledgedLintRules');

// o: { guardDir (clean checkout of the approval commit), approvalCommit, approvalPath, approvalId, candidateSha, candidateManifestSha256, allowedSignersFile, allowedSignersSha256, signerFingerprint,
//      guardCodeSha, guardFileSha256, guardFileRel, appId, environmentId, now?, maxHours? }
export function verifyApproval(o) {
  const errors = []; const need = (c, m) => { if (!c) errors.push(m); };
  const now = o.now ?? Date.now(); const maxMs = (o.maxHours ?? 24) * 3600 * 1000;
  let approval = null;
  try {
    need(sha256(readFileSync(o.allowedSignersFile)) === o.allowedSignersSha256, 'allowed-signers file differs from the pinned trusted identity');
    need(git(o.guardDir, 'rev-parse', 'HEAD') === o.approvalCommit, 'checked-out commit is not the requested approval commit');
    need(git(o.guardDir, 'rev-parse', 'HEAD^') === o.guardCodeSha, 'approval commit is not directly on the approved guard code commit');
    need(sha256(readFileSync(`${o.guardDir}/${o.guardFileRel}`)) === o.guardFileSha256, 'guard file differs from the approved guard');
    need(git(o.guardDir, 'diff', '--name-only', 'HEAD^', 'HEAD') === o.approvalPath, 'approval commit must change exactly the approval file');
    need(git(o.guardDir, 'status', '--porcelain') === '', 'guard checkout is not clean');
    const sv = spawnSync('git', ['-C', o.guardDir, '-c', `gpg.ssh.allowedSignersFile=${o.allowedSignersFile}`, 'verify-commit', '--verbose', 'HEAD'], { encoding: 'utf8' });
    const sigOut = sv.status === 0 ? (sv.stdout || '') + (sv.stderr || '') : '';
    need(sigOut.includes('Good "git" signature') && sigOut.includes(o.signerFingerprint), 'approval commit is not signed by the trusted owner release identity');
    approval = JSON.parse(git(o.guardDir, 'show', `HEAD:${o.approvalPath}`));
  } catch (e) { errors.push('verification step failed: ' + String(e.message).split('\n')[0].slice(0, 120)); }
  if (!approval || typeof approval !== 'object' || Array.isArray(approval)) { errors.push('approval is not a JSON object'); return { ok: false, errors }; }
  for (const k of Object.keys(approval)) need(KEYS.includes(k), 'unexpected approval field: ' + k.slice(0, 40));
  for (const k of REQUIRED) need(approval[k] !== undefined, 'missing approval field: ' + k);
  need(approval.approvalId === o.approvalId, 'approvalId does not equal the request');
  need(approval.applicationSha === o.candidateSha, 'applicationSha does not equal the requested candidate');
  need(approval.target === 'dev' && approval.appId === o.appId, 'approval target/app is not the DEV application');
  need(approval.environment === 'staging' && approval.environmentId === o.environmentId, 'approval environment is not the approved staging environment id');
  need(typeof approval.buildTag === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(approval.buildTag), 'approval buildTag is missing or malformed (lower case letters, digits, . _ -; at most 64 characters)');
  need(approval.guardSha === o.guardCodeSha, 'approval guardSha is not the approved guard code commit');
  need(approval.licensingEnabled === false, 'licensing must be disabled');
  need(approval.deployedManifestSha256 === o.candidateManifestSha256, 'approved manifest digest does not equal the candidate manifest.yml');
  need(approval.digestScheme !== undefined && /^[0-9a-f]{64}$/.test(approval.bindingDigest || ''), 'binding digest missing or malformed');
  const ex = Date.parse(approval.expiresAt), ap = Date.parse(approval.approvedAt);
  need(Number.isFinite(ex) && Number.isFinite(ap), 'approvedAt/expiresAt invalid');
  need(ex > now, 'approval expired');
  need(ap <= now + 5 * 60 * 1000, 'approvedAt is in the future');
  need(ex - ap <= maxMs, `approval lifetime exceeds ${o.maxHours ?? 24} hours`);
  need(ex - now <= maxMs, `approval expires more than ${o.maxHours ?? 24} hours from now`);
  let approveRule = null;
  if (approval.acknowledgedLintRules !== undefined) {
    need(Array.isArray(approval.acknowledgedLintRules) && approval.acknowledgedLintRules.length === 1 && approval.acknowledgedLintRules[0] === 'MAJOR_VERSION_RULE', 'acknowledgedLintRules may only be exactly ["MAJOR_VERSION_RULE"]');
    approveRule = 'MAJOR_VERSION_RULE';
  }
  return { ok: errors.length === 0, errors, approvalSha256: sha256(git(o.guardDir, 'show', `HEAD:${o.approvalPath}`)), approveRule };
}
