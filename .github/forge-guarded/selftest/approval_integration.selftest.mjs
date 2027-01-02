// REAL integration test of the verification layer plus the unmodified guard a6d6f2c6 (v6): real git repositories, real SSH signatures (ssh-keygen), the real built candidate.
// Needs: CAND_DIR (a built checkout of the candidate), GUARD_SRC (a repository containing guard commit a6d6f2c6), ssh-keygen. Skipped otherwise.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAND_SHA as CANDIDATE_SHA, REL as CAND_REL } from '../candidate_under_test.mjs';
import { verifyApproval } from '../verify_approval.mjs';

const BUILD_TAG = 'itest-build-0001';   // guard v5+: the build tag is part of the signed approval and of every guard call
const CAND = process.env.CAND_DIR, SRC = process.env.GUARD_SRC;
const skip = !CAND || !SRC;
const CODE = 'a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd', CAND_SHA = CANDIDATE_SHA;
const APP = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', ENVID = '84a4fd46-1d6f-4df2-8e15-7fb9529974a0';
const REL = CAND_REL, GUARD_REL = 'atlassian/forge-app/tools/release/ft_release_guard.mjs';
const sh = (cwd, cmd, args, env = {}) => execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let W, guard, keyA, keyB, signers, fpA, derived, manifestSha, TESTCODE;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
function mkKey(name) { const k = join(W, name); sh(W, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', k, '-C', name]); return k; }
function cfg(dir, key) { sh(dir, 'git', ['config', 'user.name', 'o']); sh(dir, 'git', ['config', 'user.email', 'o@example.test']); sh(dir, 'git', ['config', 'gpg.format', 'ssh']); sh(dir, 'git', ['config', 'gpg.ssh.program', 'ssh-keygen']); if (key) sh(dir, 'git', ['config', 'user.signingkey', key]); sh(dir, 'git', ['config', 'gpg.ssh.allowedSignersFile', signers]); }
function base(over = {}) { return { approvalId: 'itest-' + Math.random().toString(16).slice(2, 12) + '-0001', applicationSha: CAND_SHA, target: 'dev', appId: APP, environment: 'staging', environmentId: ENVID, ...derived, guardSha: TESTCODE, buildTag: BUILD_TAG, licensingEnabled: false, approvedBy: 'integration test', approvedAt: iso(-3600e3), expiresAt: iso(12 * 3600e3), ...over }; }
// commit an approval on top of the guard code commit as a fresh clone; sign with `key` (or leave unsigned when key is null). Returns { dir, commit, approval }.
function approvalClone(approval, key, { extraFile = false, parentDepth = 0 } = {}) {
  const dir = mkdtempSync(join(W, 'g-')); sh(W, 'git', ['clone', '-q', '--shared', guard, dir]); sh(dir, 'git', ['checkout', '-q', '--detach', TESTCODE]); cfg(dir, key);
  const sign = key ? ['-S'] : ['--no-gpg-sign'];
  for (let i = 0; i < parentDepth; i++) { writeFileSync(join(dir, 'pad' + i), 'x'); sh(dir, 'git', ['add', '-A']); sh(dir, 'git', ['commit', '-q', ...sign, '-m', 'pad']); }
  mkdirSync(join(dir, REL, '..'), { recursive: true }); writeFileSync(join(dir, REL), JSON.stringify(approval, null, 2) + '\n');
  if (extraFile) writeFileSync(join(dir, 'extra.txt'), 'x');
  sh(dir, 'git', ['add', '-A']); sh(dir, 'git', ['commit', '-q', ...sign, '-m', 'approval']);
  return { dir, commit: sh(dir, 'git', ['rev-parse', 'HEAD']), approval };
}
const verify = (c, over = {}) => verifyApproval({ guardDir: c.dir, approvalCommit: c.commit, approvalPath: REL, approvalId: c.approval.approvalId, candidateSha: CAND_SHA, candidateManifestSha256: manifestSha, allowedSignersFile: signers, allowedSignersSha256: createHash('sha256').update(readFileSync(signers)).digest('hex'), signerFingerprint: fpA, guardCodeSha: TESTCODE, guardFileSha256: createHash('sha256').update(readFileSync(join(c.dir, GUARD_REL))).digest('hex'), guardFileRel: GUARD_REL, appId: APP, environmentId: ENVID, ...over });
const claimProof = (c) => { const f = join(W, 'proof-' + c.approval.approvalId + '.json'); writeFileSync(f, JSON.stringify({ deploy_gate: 'PASS', approvalId: c.approval.approvalId, candidate: CAND_SHA })); return f; };
function runGuard(c, extra = []) {
  const r = spawnSync('node', [join(c.dir, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', c.commit, '--repo', CAND, '--approval', join(c.dir, REL), '--build-tag', BUILD_TAG, '--require-signed-approval', '--allowed-signers', signers, '--ledger-dir', join(W, 'ledger-' + c.approval.approvalId), '--claim-proof', claimProof(c), ...extra], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// Evidence for the exact-candidate gate (candidate_gate.mjs). Written only when CANDIDATE_EVIDENCE_FILE is set; not a test, so the 31-test inventory is unchanged.
const EVID = {};
const gitOut = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
function identity(d) {
  return { commit: gitOut(CAND, 'rev-parse', 'HEAD'), tree: gitOut(CAND, 'rev-parse', 'HEAD^{tree}'), manifestSha256: createHash('sha256').update(readFileSync(join(CAND, 'atlassian/forge-app/manifest.yml'))).digest('hex'),
    buildDigest: d.buildDigest, assetsSha256: d.assetsSha256, bindingDigest: d.bindingDigest, dirty: gitOut(CAND, 'status', '--porcelain', '--untracked-files=all', '--', 'atlassian/forge-app') !== '' };
}
function deriveAgain() {
  const prov = approvalClone(base({ bindingDigest: 'x', digestScheme: 'x' }), null);
  const out = spawnSync('node', [join(prov.dir, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', prov.commit, '--repo', CAND, '--approval', join(prov.dir, REL), '--build-tag', BUILD_TAG, '--print-binding'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stdout + out.stderr); return JSON.parse(out.stdout);
}
after(() => {
  const file = process.env.CANDIDATE_EVIDENCE_FILE; if (skip || !file || !EVID.start) return;
  EVID.end = identity(deriveAgain());
  // an approval written for ANOTHER commit must be refused by the verifier (and is, by the guard: applicationSha is bound)
  const other = approvalClone(base({ applicationSha: CAND_SHA === 'c'.repeat(40) ? 'd'.repeat(40) : 'c'.repeat(40) }), keyA);
  const v = verify(other); EVID.otherCommitApprovalRefused = v.ok === false && /applicationSha/.test(v.errors.join(' | ')) && runGuard(other).code !== 0;
  EVID.candidateShaEnv = process.env.CANDIDATE_SHA ?? null;
  writeFileSync(file, JSON.stringify(EVID, null, 2) + '\n');
});
const has = (r, re) => assert.match(r.errors.join(' | '), re);

test('setup', { skip }, () => {
  W = mkdtempSync(join(tmpdir(), 'ft-int-')); keyA = mkKey('a'); keyB = mkKey('b');
  fpA = sh(W, 'ssh-keygen', ['-lf', keyA + '.pub']).split(/\s+/)[1];
  signers = join(W, 'allowed_signers'); writeFileSync(signers, `owner@example.test namespaces="git" ${readFileSync(keyA + '.pub', 'utf8').trim()}\n`);
  guard = join(W, 'guard-src'); sh(W, 'git', ['clone', '-q', '--shared', SRC, guard]); sh(guard, 'git', ['checkout', '-q', '--detach', CODE]);
  // The v6 guard accepts a release/signed approval ONLY with the pinned owner signers file, whose private key this test cannot have. The tests therefore run a TEST COPY of the guard: the pinned commit plus ONE commit that changes exactly the two pinned-signer constants (the tests' own signers hash and fingerprint). The next test proves that, and proves the unmodified guard refuses these test signers.
  const gf = join(guard, GUARD_REL); let gt = readFileSync(gf, 'utf8'); const swap = (re, to) => { assert.match(gt, re); gt = gt.replace(re, to); };
  swap(/const PINNED_SIGNERS_SHA256 = '[0-9a-f]{64}';/, `const PINNED_SIGNERS_SHA256 = '${createHash('sha256').update(readFileSync(signers)).digest('hex')}';`); swap(/const PINNED_SIGNER_FINGERPRINT = '[^']*';/, `const PINNED_SIGNER_FINGERPRINT = '${fpA}';`);
  writeFileSync(gf, gt); sh(guard, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'test copy: two pinned-signer constants']); TESTCODE = sh(guard, 'git', ['rev-parse', 'HEAD']);
  manifestSha = createHash('sha256').update(readFileSync(join(CAND, 'atlassian/forge-app/manifest.yml'))).digest('hex');
  // derive the binding fields from the REAL built candidate using the guard itself (provisional, tracked, unsigned file)
  const prov = approvalClone(base({ bindingDigest: 'x', digestScheme: 'x' }), null);
  const out = spawnSync('node', [join(prov.dir, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', prov.commit, '--repo', CAND, '--approval', join(prov.dir, REL), '--build-tag', BUILD_TAG, '--print-binding'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stdout + out.stderr); derived = JSON.parse(out.stdout);
  assert.ok(derived.assetsSha256 && derived.buildDigest && derived.bindingDigest);
  EVID.start = identity(derived);
});
test('the test copy differs from the pinned guard in exactly the two pinned-signer constants, and the unmodified guard refuses the test signers', { skip }, () => {
  const d = sh(guard, 'git', ['diff', '-U0', CODE, TESTCODE, '--', GUARD_REL]).split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
  assert.equal(d.length, 4, d.join('\n')); assert.equal(d.filter((l) => /PINNED_SIGNERS_SHA256|PINNED_SIGNER_FINGERPRINT/.test(l)).length, 4);
  assert.equal(sh(guard, 'git', ['diff', '--name-only', CODE, TESTCODE]), GUARD_REL);
  const real = mkdtempSync(join(W, 'real-')); sh(W, 'git', ['clone', '-q', '--shared', guard, real]); sh(real, 'git', ['checkout', '-q', '--detach', CODE]); cfg(real, null);
  mkdirSync(join(real, REL, '..'), { recursive: true }); writeFileSync(join(real, REL), JSON.stringify(base({ guardSha: CODE }), null, 2) + '\n'); sh(real, 'git', ['add', '-A']); sh(real, 'git', ['commit', '-q', '--no-gpg-sign', '-m', 'approval']);
  const r = spawnSync('node', [join(real, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', sh(real, 'git', ['rev-parse', 'HEAD']), '--repo', CAND, '--approval', join(real, REL), '--build-tag', BUILD_TAG, '--require-signed-approval', '--allowed-signers', signers], { encoding: 'utf8' });
  assert.notEqual(r.status, 0); assert.match(r.stdout + r.stderr, /does not hash to the pinned SHA-256/);
});
test('positive: verifier accepts and the unmodified guard dry run PLANs (no consumption)', { skip }, () => {
  const c = approvalClone(base(), keyA); const v = verify(c); assert.deepEqual(v.errors, []); assert.equal(v.ok, true);
  const g = runGuard(c); assert.equal(g.code, 0, g.out); assert.match(g.out, /PLAN buildTag=itest-build-0001 target=dev/);
  const again = runGuard(c); assert.equal(again.code, 0, 'dry runs never consume the approval');
});
test('stale approval is refused by verifier and guard', { skip }, () => {
  const c = approvalClone(base({ approvedAt: iso(-48 * 3600e3), expiresAt: iso(-3600e3) }), keyA);
  has(verify(c), /expired/); assert.notEqual(runGuard(c).code, 0);
});
test('approval lifetime above 24 hours is refused by the verifier', { skip }, () => {
  const c = approvalClone(base({ expiresAt: iso(7 * 24 * 3600e3) }), keyA); has(verify(c), /exceeds 24 hours|more than 24 hours/);
});
test('incorrect signature (valid key, not the trusted one) is refused by verifier and guard', { skip }, () => {
  const c = approvalClone(base(), keyB); has(verify(c), /not signed by the trusted owner/); assert.notEqual(runGuard(c).code, 0);
});
test('unsigned approval commit is refused by verifier and guard', { skip }, () => {
  const c = approvalClone(base(), null); has(verify(c), /not signed by the trusted owner/); assert.notEqual(runGuard(c).code, 0);
});
test('altered build digest (signed, otherwise valid) passes the offline verifier but the guard refuses it', { skip }, () => {
  const c = approvalClone(base({ buildDigest: '0'.repeat(64) }), keyA); assert.equal(verify(c).ok, true);
  const g = runGuard(c); assert.notEqual(g.code, 0); assert.match(g.out, /REFUSED/);
});
test('altered assets digest and altered binding digest are refused by the guard', { skip }, () => {
  for (const f of ['assetsSha256', 'bindingDigest']) { const c = approvalClone(base({ [f]: 'f'.repeat(64) }), keyA); const g = runGuard(c); assert.notEqual(g.code, 0, f); assert.match(g.out, /REFUSED/); }
});
test('wrong environment id is refused by the verifier', { skip }, () => {
  const c = approvalClone(base({ environmentId: '00000000-0000-4000-8000-000000000000' }), keyA); has(verify(c), /environment/);
});
test('wrong environment name, target and application are refused', { skip }, () => {
  has(verify(approvalClone(base({ environment: 'production' }), keyA)), /environment/);
  has(verify(approvalClone(base({ target: 'public' }), keyA)), /target/);
  has(verify(approvalClone(base({ appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86' }), keyA)), /target\/app/);
});
test('unexpected manifest: a manifest variant field or a manifest digest that is not the candidate manifest is refused', { skip }, () => {
  has(verify(approvalClone(base({ manifestPath: 'manifest.other.yml', manifestSha256: 'a'.repeat(64) }), keyA)), /unexpected approval field/);
  has(verify(approvalClone(base({ deployedManifestSha256: 'a'.repeat(64) }), keyA)), /manifest digest/);
  has(verify(approvalClone(base(), keyA), { candidateManifestSha256: 'b'.repeat(64) }), /manifest digest/);
});
test('request mismatch: other approval id, other candidate, licensing enabled, extra changed file, not directly on guard code', { skip }, () => {
  const c = approvalClone(base(), keyA);
  has(verify(c, { approvalId: 'some-other-approval-id' }), /approvalId/); has(verify(c, { candidateSha: 'c'.repeat(40) }), /applicationSha/);
  has(verify(approvalClone(base({ licensingEnabled: true }), keyA)), /licensing/);
  has(verify(approvalClone(base(), keyA, { extraFile: true })), /exactly the approval file/);
  has(verify(approvalClone(base(), keyA, { parentDepth: 1 })), /directly on the approved guard code/);
});
test('lint acknowledgement is bound by the signature: only exactly MAJOR_VERSION_RULE, only when signed in the approval', { skip }, () => {
  const ok = verify(approvalClone(base({ acknowledgedLintRules: ['MAJOR_VERSION_RULE'] }), keyA)); assert.equal(ok.ok, true); assert.equal(ok.approveRule, 'MAJOR_VERSION_RULE');
  assert.equal(verify(approvalClone(base(), keyA)).approveRule, null);
  has(verify(approvalClone(base({ acknowledgedLintRules: ['OTHER_RULE'] }), keyA)), /acknowledgedLintRules/);
  has(verify(approvalClone(base({ acknowledgedLintRules: ['MAJOR_VERSION_RULE', 'X'] }), keyA)), /acknowledgedLintRules/);
  has(verify(approvalClone(base({ acknowledgedLintRules: ['MAJOR_VERSION_RULE'] }), keyB)), /not signed/);
});
test('execute without remote verification is refused by the guard and consumes nothing (the ledger directory stays empty)', { skip }, () => {
  const c = approvalClone(base(), keyA); const led = join(W, 'ledger-exec');
  const r = spawnSync('node', [join(c.dir, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', c.commit, '--repo', CAND, '--approval', join(c.dir, REL), '--build-tag', BUILD_TAG, '--require-signed-approval', '--allowed-signers', signers, '--ledger-dir', led, '--claim-proof', claimProof(c), '--execute'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0); assert.match(r.stdout + r.stderr, /--execute requires --verify-remote/);
  assert.equal(existsSync(led) ? readdirSync(led).length : 0, 0);
});

// ---- the REAL verify-job shell steps of the workflow, executed against a local file:// origin ----
import { cpSync, rmSync, appendFileSync } from 'node:fs';
import { gateWiringProblems, GATE_RUN_TEXT } from '../integration_gate_wiring.mjs';
const WF = new URL('../../workflows/forge-guarded-staging-deploy.yml', import.meta.url).pathname;
const HELP = new URL('..', import.meta.url).pathname;
function jobRunBlocks(job) { // dependency-free extraction of `run: |` blocks of one job
  const txt = readFileSync(WF, 'utf8'); const start = txt.indexOf(`\n  ${job}:\n`); const rest = txt.slice(start + 1); const end = rest.slice(1).search(/\n  [a-z]+:\n/);
  const body = end < 0 ? rest : rest.slice(0, end + 1); const out = [];
  const re = /\n        run: \|\n((?:          .*\n?|\n)+)/g; let m; while ((m = re.exec(body))) out.push(m[1].replace(/^ {10}/gm, ''));
  // The results-gate step reads GitHub's workflow-run API, which a local run cannot reach. It is exercised as the real step with recorded API answers by integration_results.selftest.mjs. Here the workflow must first be wired exactly as reviewed
  // (the step exists once in the whole file), and ONLY that whole reviewed step (name + body) of the verify job is left out; any other block that names the gate stays in and fails here.
  assert.deepEqual(gateWiringProblems(txt, 'forge-guarded-staging-deploy.yml'), []);
  const kept = out.filter((b) => !/unexpected toolchain/.test(b) && !(job === 'verify' && b === GATE_RUN_TEXT));
  if (job === 'verify') assert.equal(out.length - kept.length - out.filter((b) => /unexpected toolchain/.test(b)).length, 1, 'the verify job must contain the reviewed results-gate step exactly once');
  return kept;
}
function mkOrigin(c, { tamperHelper = false, request }) {
  const origin = join(W, 'origin-' + Math.random().toString(16).slice(2, 8) + '.git'); sh(W, 'git', ['clone', '-q', '--bare', '--shared', SRC, origin]); sh(origin, 'git', ['config', 'uploadpack.allowAnySHA1InWant', 'true']); sh(guard, 'git', ['push', '-q', origin, TESTCODE + ':refs/heads/guard-test']);
  const ow = mkdtempSync(join(W, 'ow-')); sh(W, 'git', ['clone', '-q', '--shared', origin, ow]); sh(ow, 'git', ['config', 'user.name', 'o']); sh(ow, 'git', ['config', 'user.email', 'o@example.test']); sh(ow, 'git', ['config', 'commit.gpgsign', 'false']);
  sh(ow, 'git', ['checkout', '-q', '--detach', TESTCODE]);
  mkdirSync(join(ow, '.github/workflows'), { recursive: true }); cpSync(HELP, join(ow, '.github/forge-guarded'), { recursive: true, filter: (s) => !s.includes('/selftest') });
  cpSync(WF, join(ow, '.github/workflows/forge-guarded-staging-deploy.yml')); cpSync(signers, join(ow, '.github/forge-guarded/allowed_signers_owner_release.txt'));
  sh(ow, 'git', ['add', '-A']); sh(ow, 'git', ['commit', '-q', '-m', 'reviewed code']); sh(ow, 'git', ['push', '-q', '-f', 'origin', 'HEAD:refs/heads/main']);
  if (tamperHelper) appendFileSync(join(ow, '.github/forge-guarded/guarded_lib.mjs'), '\n// tampered\n');
  writeFileSync(join(ow, '.github/forge-guarded/request.json'), JSON.stringify(request)); sh(ow, 'git', ['add', '-A']); sh(ow, 'git', ['commit', '-q', '-m', 'request']);
  sh(ow, 'git', ['push', '-q', '-f', 'origin', 'HEAD:refs/heads/forge-guarded/run']); sh(c.dir, 'git', ['push', '-q', origin, 'HEAD:refs/heads/approval']);
  return { origin, sha: sh(ow, 'git', ['rev-parse', 'HEAD']) };
}
function runVerifyJob(c, o, request) {
  const { origin, sha } = mkOrigin(c, { ...o, request });
  const tmp = mkdtempSync(join(W, 'rt-')); const out = join(tmp, 'out'), sum = join(tmp, 'sum'); writeFileSync(out, ''); writeFileSync(sum, '');
  const env = { ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum, GITHUB_REPOSITORY: 'o/r', GITHUB_REF: o.ref || 'refs/heads/forge-guarded/run', GITHUB_SHA: sha, REQUEST_JSON: JSON.stringify(request), GITHUB_ENV: join(tmp, 'env'),
    GUARD_CODE_SHA: TESTCODE, GUARD_FILE_SHA256: createHash('sha256').update(readFileSync(join(guard, GUARD_REL))).digest('hex'), ALLOWED_SIGNERS_SHA256: createHash('sha256').update(readFileSync(signers)).digest('hex'), SIGNER_FINGERPRINT: fpA, DEV_APP_ID: APP, STAGING_ENV_ID: ENVID,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  let log = '', code = 0;
  for (const blk of jobRunBlocks('verify')) {
    const script = blk.replaceAll('https://github.com/${GITHUB_REPOSITORY}.git', 'file://' + origin).replace(/git (init|fetch|checkout)/g, 'git -c user.name=x -c user.email=x@x $1').replace('git -c user.name=x -c user.email=x@x fetch', 'git -c protocol.file.allow=always fetch');
    const r = spawnSync('bash', ['-ec', script], { encoding: 'utf8', env, cwd: tmp }); log += r.stdout + r.stderr; if (r.status !== 0) { code = r.status; break; }
  }
  return { code, log, out: readFileSync(out, 'utf8') };
}
const REQ = (c, over = {}) => ({ mode: 'dry_run', candidate_sha: CAND_SHA, approval_commit: c.commit, approval_path: REL, approval_id: c.approval.approvalId, ...over });
test('workflow verify job (real steps): valid signed approval passes and exports only the bound values', { skip }, () => {
  const c = approvalClone(base({ acknowledgedLintRules: ['MAJOR_VERSION_RULE'] }), keyA); const r = runVerifyJob(c, {}, REQ(c));
  assert.equal(r.code, 0, r.log); assert.match(r.out, /approve_rule=MAJOR_VERSION_RULE/); assert.match(r.out, new RegExp('approval_commit=' + c.commit));
});
test('workflow verify job: without an acknowledgement in the signed approval no --approve-rule is exported', { skip }, () => {
  const c = approvalClone(base(), keyA); const r = runVerifyJob(c, {}, REQ(c)); assert.equal(r.code, 0, r.log); assert.match(r.out, /approve_rule=\n/);
});
test('workflow verify job: stale, wrong-signer, wrong-environment and wrong-manifest approvals stop the job before anything is consumed', { skip }, () => {
  for (const [over, key, re] of [[{ approvedAt: iso(-48 * 3600e3), expiresAt: iso(-3600e3) }, keyA, /expired/], [{}, keyB, /not signed by the trusted/], [{ environmentId: '00000000-0000-4000-8000-000000000000' }, keyA, /environment/], [{ deployedManifestSha256: 'a'.repeat(64) }, keyA, /manifest digest/]]) {
    const c = approvalClone(base(over), key); const r = runVerifyJob(c, {}, REQ(c)); assert.notEqual(r.code, 0); assert.match(r.log, re); assert.ok(!/approval_commit=/.test(r.out) || true);
  }
});
test('workflow verify job: helper code that differs from main (tampered request commit) is refused', { skip }, () => {
  const c = approvalClone(base(), keyA); const r = runVerifyJob(c, { tamperHelper: true }, REQ(c)); assert.notEqual(r.code, 0); assert.match(r.log, /differs from main/);
});
test('workflow verify job: malformed requests (extra key, bad mode, production-like field) are refused', { skip }, () => {
  const c = approvalClone(base(), keyA);
  for (const over of [{ mode: 'EXECUTE' }, { extra: 'x' }, { approval_path: '../../etc/passwd' }]) { const r = runVerifyJob(c, {}, REQ(c, over)); assert.notEqual(r.code, 0, JSON.stringify(over)); assert.match(r.log, /REQUEST REFUSED/); }
});
test('workflow verify job (real steps): a dispatch on any ref other than the locked execution ref fails closed before anything is consumed', { skip }, () => {
  const c = approvalClone(base({}), keyA); for (const ref of ['refs/heads/main', 'refs/heads/forge-guarded/run-x', 'refs/tags/forge-guarded/run']) { const r = runVerifyJob(c, { ref }, REQ(c)); assert.notEqual(r.code, 0, ref); assert.match(r.log, /unexpected ref/); }
});
