// node verify_cli.mjs : offline verification of request + approval. Reads the validated request JSON path from argv[2], constants from the reviewed workflow via env.
import { readFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { verifyApproval } from './verify_approval.mjs';
const e = process.env; const req = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const manifestSha256 = e.CANDIDATE_MANIFEST_SHA256;
const r = verifyApproval({ guardDir: e.GUARD_DIR, approvalCommit: req.approval_commit, approvalPath: req.approval_path, approvalId: req.approval_id, candidateSha: req.candidate_sha, candidateManifestSha256: manifestSha256,
  allowedSignersFile: e.ALLOWED_SIGNERS_FILE, allowedSignersSha256: e.ALLOWED_SIGNERS_SHA256, signerFingerprint: e.SIGNER_FINGERPRINT, guardCodeSha: e.GUARD_CODE_SHA, guardFileSha256: e.GUARD_FILE_SHA256,
  guardFileRel: 'atlassian/forge-app/tools/release/ft_release_guard.mjs', appId: e.DEV_APP_ID, environmentId: e.STAGING_ENV_ID, maxHours: 24 });
const sum = [`approval_verification=${r.ok ? 'PASS' : 'FAIL'} signer=trusted-fingerprint expiry_max_hours=24`, ...(r.errors || []).map((x) => 'refused: ' + x)];
console.log(sum.join('\n')); if (e.GITHUB_STEP_SUMMARY) appendFileSync(e.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
if (!r.ok) process.exit(1);
appendFileSync(e.GITHUB_OUTPUT, `approve_rule=${r.approveRule || ''}\napproval_sha256=${r.approvalSha256}\n`);
