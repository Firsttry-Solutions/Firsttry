// node install_cli.mjs validate|verify|noinstall|version|installed|manifest ... : thin wrappers for the install workflow. Prints only fixed codes; never raw CLI output.
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { validateInstallRequest, verifyInstallApproval, evaluateNoInstall, evaluateDeployedVersion, evaluateInstalled, manifestHasNoLicensing, INSTALL_FIXED } from './install_lib.mjs';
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
  const ok = manifestHasNoLicensing(read(a1)) && new RegExp(`ari:cloud:ecosystem::app/${INSTALL_FIXED.appId}$`, 'm').test(read(a1));
  out(`manifest_gate=${ok ? 'PASS' : 'FAIL'} (DEV app id, no licensing)`); process.exit(ok ? 0 : 1);
} else if (cmd === 'noinstall' || cmd === 'version' || cmd === 'installed') {
  const j = read(a1), rc = a2;
  const v = cmd === 'noinstall' ? evaluateNoInstall(j, rc) : cmd === 'version' ? evaluateDeployedVersion(j, rc, INSTALL_FIXED.deployedVersion) : evaluateInstalled(j, rc);
  out(v.ok ? `${cmd}_check=PASS${v.installationId ? ' installation_id=' + v.installationId : ''}` : `${cmd}_check=FAIL code=${v.code}`); process.exit(v.ok ? 0 : 1);
} else { console.error('unknown command'); process.exit(2); }
