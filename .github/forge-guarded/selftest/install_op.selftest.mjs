// Focused tests for the guarded INSTALL-ONLY operation: request validation, approval verification (real git + real SSH signatures), pre/post-install evaluators, workflow contract, mutual exclusivity with deploy, replay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateInstallRequest, verifyInstallApproval, evaluateNoInstall, evaluateInstalled, evaluateProvenance, evaluateRunRecord, manifestHasNoLicensing, INSTALL_FIXED } from '../install_lib.mjs';
import { verifyApproval } from '../verify_approval.mjs';
import { claim, opRecord, deployGate, receipt } from '../guarded_lib.mjs';

const REF = 'refs/heads/forge-guarded/run', VAL = 'a'.repeat(40), CAND = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01', AC = 'c'.repeat(40);
const REL = 'atlassian/forge-app/tools/release/approvals/install-89d1026a.json';
const good = () => ({ mode: 'dry_run', candidate_sha: CAND, approval_commit: AC, approval_path: REL, approval_id: 'inst-89d1026a-20261225a' });
const v = (o) => validateInstallRequest(JSON.stringify(o), REF, VAL);

test('request: exact five keys, execution ref only, install-*.json approval path only', () => {
  assert.ok(v(good()).ok);
  assert.equal(validateInstallRequest(JSON.stringify(good()), 'refs/heads/main', VAL).ok, false);
  assert.equal(v({ ...good(), extra: 1 }).ok, false);
  assert.equal(v({ ...good(), mode: 'upgrade' }).ok, false);
  assert.equal(v({ ...good(), approval_path: REL.replace('install-', 'dev-staging-') }).ok, false, 'a deploy-style approval path is refused');
  assert.equal(v({ ...good(), approval_path: REL.replace('approvals/', 'approvals/../') }).ok, false);
  assert.equal(v({ ...good(), approval_id: 'short' }).ok, false);
  assert.equal(v({ ...good(), approval_id: 'probe-0123456789abcdef' }).ok, false);
  assert.equal(v({ ...good(), approval_commit: CAND }).ok, false);
  assert.equal(v({ ...good(), candidate_sha: VAL }).ok, false);
});

import { evaluatePriorInstalls, verifyDeployApprovalFile, errCodeOf, parseCliArray, evaluateDeployments, classifyInstall, OUTCOMES, DEPLOY_TOLERANCE_MS } from '../install_lib.mjs';
const FIX = JSON.parse(readFileSync(new URL('./fixtures/cli_16.2.0.json', import.meta.url), 'utf8'));   // stdout + exit code of the REAL pinned @forge/cli 16.2.0 (regenerate with capture_fixtures.mjs)
const out = (k) => FIX[k].stdout, rcOf = (k) => FIX[k].rc;
const WIN = { startMs: Date.parse('2026-12-25T14:00:00Z'), endMs: Date.parse('2026-12-25T14:08:00Z') };   // the fixture deployment is 14:04:10
test('inventory (real CLI output): only a readable empty array is "no installation"; any installation, error exit, empty or non-array stdout refuses', () => {
  assert.ok(evaluateNoInstall(out('install_list_empty'), rcOf('install_list_empty')).ok);
  assert.equal(evaluateNoInstall(out('install_list_one'), 0).code, 'EXISTING_INSTALLATION');
  assert.equal(evaluateNoInstall(out('install_list_two'), 0).code, 'EXISTING_INSTALLATION');
  assert.equal(evaluateNoInstall(out('install_list_missing_nodes'), rcOf('install_list_missing_nodes')).code, 'LIST_FAILED');
  assert.equal(evaluateNoInstall(out('install_list_graphql_error'), rcOf('install_list_graphql_error')).code, 'LIST_FAILED');
  for (const bad of ['', 'not json', '{}', '[1]', 'null', 'Update available\n[]x']) assert.equal(evaluateNoInstall(bad, 0).code, 'LIST_UNRECOGNISED', JSON.stringify(bad));
  assert.equal(evaluateNoInstall('[{"environment":"staging"}]', 0).code, 'LIST_UNRECOGNISED');
});
test('parser: ANSI colour codes are stripped; leading banner text is refused (never guessed around)', () => {
  assert.deepEqual(parseCliArray('\u001b[32m[]\u001b[39m\n'), []);
  assert.equal(parseCliArray('note\n[]'), null);
});
test('deployment identity (real CLI output): one Success staging deployment of major 3 inside the deploy run window and nothing after it', () => {
  const ok = evaluateDeployments(out('deploy_list_one'), 0, WIN); assert.ok(ok.ok); assert.match(ok.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(evaluateDeployments(out('deploy_list_one'), 0, { startMs: Date.parse('2026-12-25T09:00:00Z'), endMs: Date.parse('2026-12-25T09:05:00Z') }).code, 'INTERVENING_DEPLOYMENT_AFTER_RUN', 'a later deployment than the recorded run is an intervening one');
  assert.equal(evaluateDeployments(out('deploy_list_one'), 0, { startMs: Date.parse('2026-12-25T15:00:00Z'), endMs: Date.parse('2026-12-25T15:05:00Z') }).code, 'DEPLOY_NOT_FOUND_IN_RUN_WINDOW', 'a version number from another time is not the recorded run');
  assert.equal(evaluateDeployments(out('deploy_list_failed_status'), 0, WIN).code, 'DEPLOYMENT_NOT_SUCCESSFUL');
  assert.equal(evaluateDeployments(out('deploy_list_two'), 0, WIN).code, 'INTERVENING_DEPLOYMENT_AFTER_RUN', 'a newer deployment (even another major) listed first is refused');
  assert.equal(evaluateDeployments(out('deploy_list_empty'), 0, WIN).code, 'DEPLOY_LIST_UNRECOGNISED');
  assert.equal(evaluateDeployments(out('deploy_list_missing_nodes'), 0, WIN).code, 'DEPLOY_LIST_UNRECOGNISED', 'the CLI prints [] when the server returns no deployments node: never evidence');
  assert.equal(evaluateDeployments(out('deploy_list_app_id_override_flag'), rcOf('deploy_list_app_id_override_flag'), WIN).code, 'DEPLOY_LIST_FAILED');
  assert.equal(evaluateDeployments(out('deploy_list_one'), 0, null).code, 'DEPLOY_WINDOW_MISSING');
  const row = JSON.parse(out('deploy_list_one'))[0];
  const L = (rows) => JSON.stringify(rows);
  assert.equal(evaluateDeployments(L([row, { ...row, createdAt: '2026-12-25T14:05:00.000Z' }]), 0, WIN).code, 'DEPLOY_IDENTITY_AMBIGUOUS_IN_RUN_WINDOW', 'two deployments inside the window cannot be told apart');
  assert.equal(evaluateDeployments(L([{ ...row, majorVersion: '4' }]), 0, WIN).code, 'DEPLOYED_MAJOR_MISMATCH');
  assert.equal(evaluateDeployments(L([{ ...row, environmentKey: 'production' }]), 0, WIN).code, 'DEPLOY_ENVIRONMENT_MISMATCH');
  assert.equal(evaluateDeployments(L([{ ...row, createdAt: 'yesterday' }]), 0, WIN).code, 'DEPLOY_ENTRY_UNRECOGNISED');
  assert.equal(evaluateDeployments(L([{ ...row, createdAt: new Date(WIN.startMs - DEPLOY_TOLERANCE_MS - 1000).toISOString() }]), 0, WIN).code, 'DEPLOY_NOT_FOUND_IN_RUN_WINDOW');
  const full = Array.from({ length: 100 }, (_, k) => ({ ...row, createdAt: new Date(Date.parse('2026-11-01T00:00:00Z') + k * 1000).toISOString() })); full[0] = row;
  assert.equal(evaluateDeployments(L(full), 0, WIN).code, 'DEPLOY_LIST_POSSIBLY_PARTIAL', 'a full first page may hide a silently dropped later page (CLI stops paging without error): refuse');
  const older = { ...row, createdAt: '2026-12-20T10:00:00.000Z' };
  assert.ok(evaluateDeployments(L([row, older]), 0, WIN).ok, 'older deployments before the window are history, not interference');
  assert.equal(evaluateDeployments(L([row]), 0, WIN).fingerprint, evaluateDeployments(L([row, older]), 0, WIN).fingerprint, 'history does not change the fingerprint');
  assert.ok(!JSON.stringify(ok).includes('Deployer Person'), 'person names never leave the evaluator');
});
test('post-install (real CLI output): exactly one installation, environment, resolved host, product and major version; an unresolved host or any gap is UNVERIFIED', () => {
  assert.deepEqual(evaluateInstalled(out('install_list_one'), 0), { ok: true, installationId: 'ari:cloud:ecosystem::installation/aaaa-bbbb', notEchoed: ['appId', 'minorVersion'] });
  assert.equal(evaluateInstalled(out('install_list_host_unresolved'), 0).code, 'POST_UNVERIFIED_SITE_UNRESOLVED', 'the CLI prints the cloud id when the host cannot be resolved');
  assert.equal(evaluateInstalled(out('install_list_empty'), 0).code, 'POST_COUNT_0');
  assert.equal(evaluateInstalled(out('install_list_two'), 0).code, 'POST_COUNT_2');
  assert.equal(evaluateInstalled(out('install_list_missing_nodes'), 1).code, 'POST_LIST_FAILED');
  const one = JSON.parse(out('install_list_one'))[0], L = (o) => JSON.stringify([o]);
  for (const [k, v, code] of [['environment', 'production', 'POST_ENVIRONMENT_MISMATCH'], ['site', 'other.atlassian.net', 'POST_SITE_MISMATCH'], ['product', 'Confluence', 'POST_PRODUCT_MISMATCH'], ['appVersion', '2', 'POST_VERSION_MISMATCH'], ['majorVersion', '2 (Latest)', 'POST_VERSION_MISMATCH'], ['id', 'x', 'POST_NO_INSTALLATION_ID']]) assert.equal(evaluateInstalled(L({ ...one, [k]: v }), 0).code, code, k);
  for (const [k, code] of [['environment', 'POST_UNVERIFIED_ENVIRONMENT_MISSING'], ['site', 'POST_UNVERIFIED_SITE_MISSING'], ['product', 'POST_UNVERIFIED_PRODUCT_MISSING'], ['appVersion', 'POST_UNVERIFIED_VERSION_MISSING'], ['majorVersion', 'POST_UNVERIFIED_VERSION_MISSING']]) { const o = { ...one }; delete o[k]; assert.equal(evaluateInstalled(L(o), 0).code, code, k); }
  assert.equal(evaluateInstalled(L({ id: one.id, environment: 'staging', unit: 'u', connectedTo: [] }), 0).code, 'POST_NOT_A_SITE_INSTALLATION');
});
const depFp = evaluateDeployments(out('deploy_list_one'), 0, WIN).fingerprint;
const base = (o = {}) => ({ attempted: true, installRc: '0', postInstalls: { json: out('install_list_one'), rc: '0' }, postDeploys: { json: out('deploy_list_one'), rc: '0' }, window: WIN, preFingerprint: depFp, ...o });
test('outcomes: the five outcomes (NOT_ATTEMPTED, FAILED, VERIFIED, INCOMPLETE, UNKNOWN) are distinct; nothing ambiguous is called verified or failed', () => {
  assert.equal(classifyInstall({ attempted: false }).outcome, OUTCOMES.NOT_ATTEMPTED);
  assert.deepEqual([classifyInstall(base()).outcome, classifyInstall(base()).code], [OUTCOMES.VERIFIED, 'OK']);
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'INSTALL_REJECTED', postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'one empty read after a rejection is ambiguous (defect D2)');
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'INSTALL_REJECTED', postInstalls: { json: out('install_list_empty'), rc: '0' }, laterInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.FAILED, 'confirmed by a later empty read');
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'INSTALL_FAILED', postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'INSTALL_FAILED can also mean accepted-without-task-id: the install may still land');
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: null, postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'unknown failure with nothing listed may still land');
  assert.equal(classifyInstall(base({ preFingerprint: '' })).code, 'PRE_FINGERPRINT_MISSING');
  assert.equal(classifyInstall(base({ installRc: '1' })).outcome, OUTCOMES.INCOMPLETE, 'command failed but an installation exists: reconcile');
  assert.equal(classifyInstall(base({ installRc: '1', postInstalls: { json: '', rc: '1' } })).outcome, OUTCOMES.UNKNOWN, 'command failed and the state is unreadable');
  assert.equal(classifyInstall(base({ installRc: 'NO_RC' })).outcome, OUTCOMES.INCOMPLETE, 'the install step was killed (timeout/runner loss): the install may still land');
  assert.equal(classifyInstall(base({ installRc: 'NO_RC', postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'still no installation does not prove nothing will land');
  assert.equal(classifyInstall(base({ postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'exit 0 but nothing listed');
  assert.equal(classifyInstall(base({ postInstalls: { json: out('install_list_host_unresolved'), rc: '0' } })).code, 'POST_UNVERIFIED_SITE_UNRESOLVED');
  assert.equal(classifyInstall(base({ postInstalls: null })).outcome, OUTCOMES.UNKNOWN); assert.equal(classifyInstall(base({ postInstalls: null })).code, 'POST_LIST_NOT_READ');
  assert.equal(classifyInstall({ attempted: true, installRc: 'NO_RC', postInstalls: null }).outcome, OUTCOMES.UNKNOWN);
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'DEPLOYMENT_NOT_FOUND', postInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.UNKNOWN, 'one empty read after a rejection is ambiguous (defect D2)');
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'DEPLOYMENT_NOT_FOUND', postInstalls: { json: out('install_list_empty'), rc: '0' }, laterInstalls: { json: out('install_list_empty'), rc: '0' } })).outcome, OUTCOMES.FAILED, 'confirmed by a later empty read');
  assert.equal(classifyInstall(base({ installRc: '1', installErrCode: 'INSTALL_REJECTED' })).outcome, OUTCOMES.INCOMPLETE, 'rejected but an installation is present: observed, reconcile');
  assert.equal(classifyInstall(base({ postDeploys: null })).code, 'POST_POST_DEPLOY_LIST_NOT_READ');
  assert.equal(classifyInstall(base({ postDeploys: { json: out('deploy_list_two'), rc: '0' } })).code, 'POST_INTERVENING_DEPLOYMENT_AFTER_RUN', 'a deployment during the install is flagged');
  assert.equal(classifyInstall(base({ preFingerprint: 'f'.repeat(64) })).code, 'POST_DEPLOYMENTS_CHANGED_DURING_INSTALL');
  for (const o of Object.values(OUTCOMES)) assert.match(o, /^INSTALL_/);
  assert.equal(classifyInstall(base({ postInstalls: { json: '[{"x":1}]', rc: '0' } })).outcome, OUTCOMES.INCOMPLETE, 'any visible entry counts as an observed installation');
  assert.equal(classifyInstall(base({ postInstalls: { json: 'garbage', rc: '0' } })).outcome, OUTCOMES.UNKNOWN);
  assert.equal(new Set(Object.values(OUTCOMES)).size, 5);
  assert.match(readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8'), new RegExp(`\\|\\| '${OUTCOMES.UNKNOWN}'`), 'the receipt default for a skipped/cancelled job or an unrun classifier is exactly the UNKNOWN outcome (no sixth value)');
});

const CLAIM = { v: 1, approvalId: 'dev-stg-89d1026a-20261225a', approvalCommit: 'd'.repeat(40), approvalSha256: 'e'.repeat(64), candidate: CAND, buildOutputsSha256: 'f'.repeat(64), validationCommit: 'a'.repeat(40), runId: '51789334294', runAttempt: '1', approveRule: 'MAJOR_VERSION_RULE' };
const RECEIPT = { approvalId: CLAIM.approvalId, approvalCommit: CLAIM.approvalCommit, run_id: '51789334294', run_attempt: '1', candidate: CAND, deploy_job_result: 'success' };
const DA = { applicationSha: CAND, deployApprovalId: CLAIM.approvalId, deployApprovalCommit: CLAIM.approvalCommit, deployRunId: '51789334294', deployBuildOutputsSha256: CLAIM.buildOutputsSha256 };
const RUN = { head_sha: 'a'.repeat(40), id: 51789334294, path: '.github/workflows/forge-guarded-staging-deploy.yml', head_branch: 'forge-guarded/run', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', run_attempt: 1, run_started_at: '2026-12-25T14:00:00Z', updated_at: '2026-12-25T14:08:00Z' };
test('provenance: claim and receipt of the guarded deploy must bind candidate, approval commit, run id, attempt 1, artifact digest and success', () => {
  assert.equal(evaluateProvenance(DA, CLAIM, RECEIPT).code, 'PROVENANCE_BUILD_TAG_UNBOUND', 'a receipt with no build tag is refused unless the signed approval accepts it');
  assert.ok(evaluateProvenance({ ...DA, acceptUnboundBuildTag: true }, CLAIM, RECEIPT).ok);
  assert.ok(evaluateProvenance(DA, CLAIM, { ...RECEIPT, build_tag: 'tag-1' }).ok);
  const bad = (a, c, r) => evaluateProvenance({ ...DA, ...a }, { ...CLAIM, ...c }, { ...RECEIPT, ...r }).code;
  assert.equal(evaluateProvenance(DA, null, RECEIPT).code, 'PROVENANCE_RECORD_MISSING');
  assert.equal(evaluateProvenance(DA, CLAIM, null).code, 'PROVENANCE_RECORD_MISSING');
  assert.equal(bad({ deployApprovalId: 'other-approval-id-1234' }, {}, {}), 'PROVENANCE_APPROVAL_ID_MISMATCH');
  assert.equal(bad({}, { approvalCommit: 'c'.repeat(40) }, {}), 'PROVENANCE_APPROVAL_COMMIT_MISMATCH');
  assert.equal(bad({}, { candidate: 'c'.repeat(40) }, {}), 'PROVENANCE_CANDIDATE_MISMATCH');
  assert.equal(bad({}, {}, { candidate: 'c'.repeat(40) }), 'PROVENANCE_CANDIDATE_MISMATCH');
  assert.equal(bad({ deployRunId: '1111111111' }, {}, {}), 'PROVENANCE_RUN_MISMATCH');
  assert.equal(bad({}, { runAttempt: '2' }, {}), 'PROVENANCE_ATTEMPT_MISMATCH');
  assert.equal(bad({ deployBuildOutputsSha256: '0'.repeat(64) }, {}, {}), 'PROVENANCE_BUILD_DIGEST_MISMATCH');
  assert.equal(bad({}, {}, { deploy_job_result: 'failure' }), 'PROVENANCE_DEPLOY_NOT_SUCCESSFUL');
});
test('provenance: the run record must be the successful attempt-1 dispatch of the deploy workflow on the locked ref', () => {
  const r = evaluateRunRecord(RUN, '51789334294'); assert.ok(r.ok); assert.equal(r.window.startMs, WIN.startMs);
  const code = (o) => evaluateRunRecord({ ...RUN, ...o }, '51789334294').code;
  assert.equal(evaluateRunRecord(null, '1').code, 'RUN_RECORD_MISSING');
  assert.ok(evaluateRunRecord(RUN, '51789334294', CLAIM).ok);
  assert.equal(evaluateRunRecord({ ...RUN, head_sha: 'b'.repeat(40) }, '51789334294', CLAIM).code, 'RUN_HEAD_NOT_CLAIM_VALIDATION_COMMIT', 'the run must have executed the validation commit the claim recorded');
  assert.equal(evaluateRunRecord({ ...RUN, head_sha: undefined }, '51789334294', CLAIM).code, 'RUN_HEAD_NOT_CLAIM_VALIDATION_COMMIT');
  assert.equal(evaluateProvenance(DA, { ...CLAIM, approvalSha256: 'xyz' }, RECEIPT).code, 'PROVENANCE_RECORD_MALFORMED');
  assert.equal(evaluateProvenance(DA, { ...CLAIM, v: 2 }, RECEIPT).code, 'PROVENANCE_RECORD_MALFORMED');
  assert.equal(code({ id: 5 }), 'RUN_ID_MISMATCH');
  assert.equal(code({ path: '.github/workflows/forge-guarded-probe.yml' }), 'RUN_NOT_THE_DEPLOY_WORKFLOW');
  assert.equal(code({ head_branch: 'main' }), 'RUN_NOT_FROM_LOCKED_REF');
  assert.equal(code({ event: 'push' }), 'RUN_NOT_FROM_LOCKED_REF');
  assert.equal(code({ conclusion: 'failure' }), 'RUN_NOT_SUCCESSFUL');
  assert.equal(code({ run_attempt: 2 }), 'RUN_ATTEMPT_NOT_1');
  assert.equal(code({ updated_at: '2026-12-25T13:00:00Z' }), 'RUN_TIMES_INVALID');
});
test('manifest gate: licensing block refuses', () => {
  assert.ok(manifestHasNoLicensing('app:\n  id: x\n  runtime:\n    name: nodejs22.x\n'));
  assert.ok(!manifestHasNoLicensing('app:\n  licensing:\n    enabled: true\n'));
});
// ---- real git + real SSH signatures ----
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let W, signers, keyA, keyB, guardSha, fp, signersSha;
const MAN = 'b'.repeat(64);
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const approval = (o = {}) => ({ approvalId: 'inst-89d1026a-20261225a', operation: 'install', applicationSha: CAND, appId: INSTALL_FIXED.appId, environment: 'staging', environmentId: INSTALL_FIXED.environmentId, site: INSTALL_FIXED.site, product: 'jira', deployedVersion: '3.0.0', manifestSha256: MAN, guardSha: '', deployApprovalId: 'dev-stg-89d1026a-20261225a', deployApprovalCommit: 'd'.repeat(40), deployRunId: '51789334294', deployBuildOutputsSha256: 'f'.repeat(64), reconciledInstallApprovalIds: [], approvedBy: 'test', approvedAt: iso(-60000), expiresAt: iso(3600000), ...o });
function mk(a, key) {
  const d = mkdtempSync(join(W, 'g-')); sh(W, 'git', ['clone', '-q', '--shared', join(W, 'guard'), d]); sh(d, 'git', ['checkout', '-q', '--detach', guardSha]);
  sh(d, 'git', ['config', 'user.name', 'o']); sh(d, 'git', ['config', 'user.email', 'o@e.test']); sh(d, 'git', ['config', 'gpg.format', 'ssh']); sh(d, 'git', ['config', 'gpg.ssh.program', 'ssh-keygen']); if (key) sh(d, 'git', ['config', 'user.signingkey', key]);
  mkdirSync(join(d, REL, '..'), { recursive: true }); writeFileSync(join(d, REL), JSON.stringify({ ...a, guardSha: a.guardSha === '' ? guardSha : a.guardSha }, null, 2));
  sh(d, 'git', ['add', '-A']); sh(d, 'git', ['commit', '-q', key ? '-S' : '--no-gpg-sign', '-m', 'approval']);
  return { dir: d, commit: sh(d, 'git', ['rev-parse', 'HEAD']) };
}
const ver = (c, over = {}) => verifyInstallApproval({ guardDir: c.dir, approvalCommit: c.commit, approvalPath: REL, approvalId: 'inst-89d1026a-20261225a', candidateSha: CAND, candidateManifestSha256: MAN, allowedSignersFile: signers, allowedSignersSha256: signersSha, signerFingerprint: fp, guardCodeSha: guardSha, maxHours: 24, ...over });
test('setup', () => {
  W = mkdtempSync(join(tmpdir(), 'ft-inst-')); const g = join(W, 'guard'); mkdirSync(g);
  sh(g, 'git', ['init', '-q']); sh(g, 'git', ['config', 'user.name', 'g']); sh(g, 'git', ['config', 'user.email', 'g@e.test']); sh(g, 'git', ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(g, 'README'), 'guard'); sh(g, 'git', ['add', '-A']); sh(g, 'git', ['commit', '-q', '-m', 'guard']); guardSha = sh(g, 'git', ['rev-parse', 'HEAD']);
  keyA = join(W, 'a'); keyB = join(W, 'b'); for (const k of [keyA, keyB]) sh(W, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', k, '-C', 'k']);
  signers = join(W, 'allowed'); writeFileSync(signers, `owner namespaces="git" ${readFileSync(keyA + '.pub', 'utf8').trim()}\n`); signersSha = createHash('sha256').update(readFileSync(signers)).digest('hex');
  fp = sh(W, 'ssh-keygen', ['-lf', keyA + '.pub']).split(' ')[1];
});
test('approval: a correctly signed install approval verifies', () => { const r = ver(mk(approval(), keyA)); assert.deepEqual(r.errors, []); assert.ok(r.ok); });
// CHANGED CASE (version): the approval's version is now its own (checked against what Forge lists, see the version tests at the end); the case that a well-formed other version is refused by the code is replaced by a malformed version being refused.
test('approval: wrong site, wrong environment, wrong app, wrong version, wrong product, wrong candidate, wrong manifest are refused', () => {
  const cases = [['deployApprovalId', 'inst-89d1026a-20261225a', /deployApprovalId/], ['deployApprovalCommit', 'zz', /deployApprovalCommit/], ['deployRunId', 'abc', /deployRunId/], ['deployBuildOutputsSha256', 'short', /deployBuildOutputsSha256/], ['site', 'other.atlassian.net', /site is not the approved/], ['environment', 'production', /environment is not/], ['environmentId', 'b4f77793-245c-413b-805f-50a3576ecb79', /environmentId is not/], ['appId', '21f0bae2-05f4-49ab-96a6-cc4f245bde86', /appId is not/], ['deployedVersion', '3.1', /deployedVersion is not a plain/], ['product', 'confluence', /product is not/], ['applicationSha', 'd'.repeat(40), /applicationSha/], ['manifestSha256', 'e'.repeat(64), /manifest digest/]];
  for (const [k, val, re] of cases) { const r = ver(mk(approval({ [k]: val }), keyA)); assert.equal(r.ok, false, k); assert.match(r.errors.join('|'), re, k); }
});
test('approval: wrong operation, deploy-shaped approval, unknown field, missing field are refused (mutual exclusivity)', () => {
  assert.match(ver(mk(approval({ operation: 'deploy' }), keyA)).errors.join('|'), /operation is not install/);
  const dep = { ...approval(), target: 'dev', assetsSha256: 'x' }; delete dep.operation; delete dep.site;
  const r = ver(mk(dep, keyA)); assert.equal(r.ok, false); assert.match(r.errors.join('|'), /unexpected approval field|missing approval field/);
  const extra = ver(mk(approval({ acknowledgedLintRules: ['MAJOR_VERSION_RULE'] }), keyA)); assert.match(extra.errors.join('|'), /unexpected approval field: acknowledgedLintRules/);
  const m = approval(); delete m.site; assert.match(ver(mk(m, keyA)).errors.join('|'), /missing approval field: site/);
});
test('approval: expired, over 24 hours, future-dated, unsigned, wrong signer, wrong id and wrong parent are refused', () => {
  assert.match(ver(mk(approval({ approvedAt: iso(-7200000), expiresAt: iso(-3600000) }), keyA)).errors.join('|'), /expired/);
  assert.match(ver(mk(approval({ expiresAt: iso(7 * 86400000) }), keyA)).errors.join('|'), /lifetime exceeds 24 hours/);
  assert.match(ver(mk(approval({ approvedAt: iso(3600000), expiresAt: iso(7200000) }), keyA)).errors.join('|'), /in the future/);
  assert.match(ver(mk(approval(), null)).errors.join('|'), /not signed by the trusted owner/);
  assert.match(ver(mk(approval(), keyB)).errors.join('|'), /not signed by the trusted owner/);
  assert.match(ver(mk(approval(), keyA), { approvalId: 'inst-other-0000000001' }).errors.join('|'), /approvalId does not equal/);
  assert.match(ver(mk(approval(), keyA), { guardCodeSha: 'f'.repeat(40) }).errors.join('|'), /not directly on the approved guard code commit|guardSha/);
});
test('mutual exclusivity both ways: the unchanged deploy verifier refuses an install approval', () => {
  const c = mk(approval(), keyA);
  const r = verifyApproval({ guardDir: c.dir, approvalCommit: c.commit, approvalPath: REL, approvalId: 'inst-89d1026a-20261225a', candidateSha: CAND, candidateManifestSha256: MAN, allowedSignersFile: signers, allowedSignersSha256: signersSha, signerFingerprint: fp, guardCodeSha: guardSha, guardFileSha256: 'x', guardFileRel: 'README', appId: INSTALL_FIXED.appId, environmentId: INSTALL_FIXED.environmentId, maxHours: 24 });
  assert.equal(r.ok, false); assert.match(r.errors.join('|'), /unexpected approval field: operation|missing approval field/);
});

// ---- replay: the existing create-only claim, in-memory GitHub ----
function fakeGh() { const refs = new Map(), tags = new Map(); let n = 0; return async (m, p, b) => {
  if (m === 'POST' && p.endsWith('/git/tags')) { const sha = 't' + (++n).toString(16).padStart(39, '0'); tags.set(sha, b); return { status: 201, json: { sha } }; }
  if (m === 'POST' && p.endsWith('/git/refs')) { if (refs.has(b.ref)) return { status: 422, json: {} }; refs.set(b.ref, b.sha); return { status: 201, json: {} }; }
  if (m === 'GET' && p.includes('/git/ref/')) { const k = 'refs/' + p.split('/git/ref/')[1]; return refs.has(k) ? { status: 200, json: { object: { sha: refs.get(k), type: 'tag' } } } : { status: 404, json: {} }; }
  if (m === 'GET' && p.includes('/git/tags/')) { const t = tags.get(p.split('/git/tags/')[1]); return t ? { status: 200, json: { message: t.message } } : { status: 404, json: {} }; }
  return { status: 500, json: {} }; }; }
test('replay: a second claim of the same install approval, a rerun attempt, and a mismatching claim are all refused; a receipt closes the operation', async () => {
  const gh = fakeGh(); const op = { approvalId: 'inst-89d1026a-20261225a', approvalCommit: AC, approvalSha256: 'a'.repeat(64), candidate: CAND, buildOutputsSha256: MAN, validationCommit: VAL, runId: '1', runAttempt: '1', approveRule: '' };
  assert.ok((await claim(gh, 'o/r', opRecord(op))).ok);
  assert.equal((await claim(gh, 'o/r', opRecord({ ...op, runId: '2' }))).reason, 'ALREADY_CLAIMED');
  assert.equal((await claim(gh, 'o/r', opRecord({ ...op, runAttempt: '2' }))).reason, 'CLAIM_RECORD_INVALID');
  assert.ok((await deployGate(gh, 'o/r', op)).ok);
  assert.equal((await deployGate(gh, 'o/r', { ...op, runId: '9' })).reason, 'CLAIM_DOES_NOT_MATCH_THIS_OPERATION');
  assert.equal((await deployGate(gh, 'o/r', { ...op, runAttempt: '2' })).reason, 'RERUN_REFUSED_ATTEMPT_2');
  assert.ok((await receipt(gh, 'o/r', op.approvalId, AC, { run_id: '1' })).ok);
  assert.equal((await deployGate(gh, 'o/r', op)).reason, 'RECEIPT_EXISTS_ALREADY_EXECUTED');
});

// ---- workflow contract ----
const y = readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8');
const body = y.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const job = (n) => { const m = body.match(new RegExp(`\\n  ${n}:\\n([\\s\\S]*?)(?=\\n  [a-z]+:\\n|$)`)); assert.ok(m, n); return m[1]; };
test('install workflow: dispatch only with the five inputs; inputs only via one JSON env value', () => {
  const on = /\non:\n([\s\S]*?)\npermissions:/.exec(body)[1];
  assert.deepEqual([...on.matchAll(/^      (\w+):\n/gm)].map((m) => m[1]), ['mode', 'candidate_sha', 'approval_commit', 'approval_path', 'approval_id']);
  for (const bad of ['push:', 'schedule:', 'pull_request', 'workflow_run', 'repository_dispatch']) assert.ok(!on.includes(bad), bad);
  assert.ok(!/github\.event\.inputs|inputs\.\w+ *\}\}/.test(body.replace(/toJSON\(inputs\)/g, '')));
  assert.equal((body.match(/REQUEST_JSON: \$\{\{ toJSON\(inputs\) \}\}/g) || []).length, 2);
});
test('install workflow: exactly one forge install, fresh, pinned to major 3 and fixed; no deploy, upgrade, uninstall, production, other target, lint approval or licence option', () => {
  const installs = [...body.matchAll(/forge install (?!list)[^\n]*/g)].map((m) => m[0]); assert.equal(installs.length, 1);
  assert.match(installs[0], /^forge install --non-interactive --confirm-scopes -e staging -s "\$SITE" -p Jira --major-version "\$INSTALL_MAJOR" --app-id-override "\$DEV_APP_ID" >/);
  assert.ok(!/forge (deploy |uninstall|lint)/.test(body.replace(/forge deploy list/g, '')));
  for (const bad of ['--upgrade', '--license', '--users-with-access', '--demo-site', '-e production', '--env production', 'ENTERPRISE_', 'continue-on-error', 'retry', '21f0bae2', 'ft_release_guard', '--approve']) assert.ok(!body.includes(bad), bad);
  assert.match(body, /SITE: "one-atlas-y8y2x\.atlassian\.net"/); assert.match(body, /DEV_APP_ID: "59d86182-c1c6-49ea-b2fb-6ee5be52b7fc"/); assert.match(body, /INSTALL_MAJOR: "3"/);
  for (const m of body.matchAll(/forge deploy list[^\n]*/g)) assert.ok(!/--app-id-override|--non-interactive/.test(m[0]), 'deploy list has no --app-id-override in the pinned CLI (it reads the manifest in the working directory)');
});
test('install workflow: deploy workflow still forbids any forge install (deploy-only contract preserved)', () => {
  const d = readFileSync(new URL('../../workflows/forge-guarded-staging-deploy.yml', import.meta.url), 'utf8');
  assert.ok(!/forge install (?!list)/.test(d.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')));
});
test('install workflow: Forge secrets only in the four credential steps of the install job; contents: write only in claim and receipt; candidate scripts never run', () => {
  assert.equal((body.match(/secrets\.FORGE_API_TOKEN/g) || []).length, 4);
  for (const j of ['verify', 'claim', 'receipt']) assert.ok(!/FORGE_/.test(job(j)), j);
  for (const j of ['claim', 'receipt']) assert.match(job(j), /contents: write/);
  for (const j of ['verify', 'install']) assert.ok(!/contents: write/.test(job(j)), j);
  assert.ok(!/npm (ci|run)/.test(job('verify') + job('claim') + job('receipt')));
  assert.equal((job('install').match(/npm ci --ignore-scripts/g) || []).length, 1, 'only the pinned Forge CLI lockfile install; no candidate dependency install');
  assert.ok(!/cand\/atlassian\/forge-app\b[^\n]*npm/.test(body));
  const steps = job('install').split('\n      - name:').slice(1);
  for (const s of steps.filter((x) => /secrets\.FORGE_API_TOKEN/.test(x))) assert.match(s, /forge (install|deploy) list|forge install --non-interactive/);
});
test('install workflow: provenance, then the gate (inventory + deployment identity), then the install, then an always-run classification; rerun refused; claim gate before any credential', () => {
  const names = job('install').split('\n      - name:').slice(1).map((s) => s.split('\n')[0].trim());
  const i = names.findIndex((n) => /^EXECUTE the single fresh install/.test(n)); assert.ok(i > 1);
  assert.match(names[i - 1], /^Repeated no-installation and deployment identity gate immediately before the install/);
  assert.match(names[i - 2], /^Deployment provenance re-read immediately before the install gate/);
  assert.match(names[i + 1], /^Post-install verification and classification/);
  const steps = job('install').split('\n      - name:').slice(1);
  assert.match(steps[i - 1], /noinstall[\s\S]*forge deploy list[\s\S]*deploys/, 'inventory AND deployment identity are rechecked in the gate step');
  assert.match(steps[i - 1], /FP_EXPECT/, 'the gate compares with the pre-check fingerprint');
  assert.match(steps[i], /install\.attempt/); assert.match(steps[i], /timeout-minutes: 10/); assert.match(steps[i], /exit 0/, 'the install exit code is classified, not trusted (the step never fails before the classification)');
  assert.match(steps[i + 1], /if: \$\{\{ always\(\) && env\.IN_MODE == 'execute' \}\}/); assert.match(steps[i + 1], /classify/);
  assert.equal((job('install').match(/forge install --non-interactive/g) || []).length, 1);
  const claimGate = names.findIndex((n) => /^Claim gate before any credential/.test(n)), firstSecret = steps.findIndex((s) => /secrets\.FORGE_API_TOKEN/.test(s));
  assert.ok(claimGate >= 0 && claimGate < firstSecret);
  for (const n of ['Repeated no-installation and deployment identity gate', 'EXECUTE the single fresh install', 'Claim gate before any credential']) assert.match(job('install'), new RegExp(`- name: ${n}[^\\n]*\\n        if: \\$\\{\\{ env.IN_MODE == 'execute' \\}\\}`));
  assert.match(job('install'), /GITHUB_RUN_ATTEMPT" == "1"/);
  assert.match(job('install'), /environment: firsttry-guarded-deploy/); assert.match(job('claim'), /environment: firsttry-guarded-claim/);
  assert.match(job('install'), /outputs:\n      outcome: \$\{\{ steps\.post\.outputs\.outcome \}\}/);
  assert.match(y, /RESULT: \$\{\{ \(github\.run_attempt == 1 && needs\.install\.outputs\.outcome\) \|\| 'INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED' \}\}/, 'the receipt records the classified outcome, never a bare job result');
});

// ---- R1: the deploy approval named by the claim must be the real owner-signed file ----
const DREL = 'atlassian/forge-app/tools/release/approvals/dev-staging-test.json';
function mkAt(rel, a, key) {
  const d = mkdtempSync(join(W, 'd-')); sh(W, 'git', ['clone', '-q', '--shared', join(W, 'guard'), d]); sh(d, 'git', ['checkout', '-q', '--detach', guardSha]);
  sh(d, 'git', ['config', 'user.name', 'o']); sh(d, 'git', ['config', 'user.email', 'o@e.test']); sh(d, 'git', ['config', 'gpg.format', 'ssh']); sh(d, 'git', ['config', 'gpg.ssh.program', 'ssh-keygen']); if (key) sh(d, 'git', ['config', 'user.signingkey', key]);
  mkdirSync(join(d, rel, '..'), { recursive: true }); const text = JSON.stringify(a, null, 2); writeFileSync(join(d, rel), text);
  sh(d, 'git', ['add', '-A']); sh(d, 'git', ['commit', '-q', key ? '-S' : '--no-gpg-sign', '-m', 'deploy approval']);
  return { dir: d, commit: sh(d, 'git', ['rev-parse', 'HEAD']), sha: createHash('sha256').update(text).digest('hex') };
}
test('R1 deploy approval file: real signed commit on the guard whose file hash equals the claim hash and names the same approval and candidate verifies; every deviation refuses', () => {
  const MSHA = 'b'.repeat(64);
  const da = { approvalId: 'dev-stg-89d1026a-20261225a', applicationSha: CAND, licensingEnabled: false, deployedManifestSha256: MSHA };
  const c = mkAt(DREL, da, keyA);
  const o = { dir: c.dir, commit: c.commit, guardCodeSha: guardSha, allowedSignersFile: signers, signerFingerprint: fp, deployApprovalId: da.approvalId, applicationSha: CAND, claimApprovalSha256: c.sha, candidateManifestSha256: MSHA };
  assert.deepEqual(verifyDeployApprovalFile(o), { ok: true });
  assert.equal(verifyDeployApprovalFile({ ...o, candidateManifestSha256: 'c'.repeat(64) }).code, 'DEPLOY_APPROVAL_FILE_UNVERIFIED', 'D3: manifest digest differs');
  assert.equal(verifyDeployApprovalFile({ ...o, candidateManifestSha256: undefined }).code, 'DEPLOY_APPROVAL_FILE_UNVERIFIED', 'D3: no candidate digest supplied');
  { const lic = mkAt(DREL, { ...da, licensingEnabled: true }, keyA); assert.equal(verifyDeployApprovalFile({ ...o, dir: lic.dir, commit: lic.commit, claimApprovalSha256: lic.sha }).code, 'DEPLOY_APPROVAL_FILE_UNVERIFIED', 'D3: licensingEnabled true'); const nol = mkAt(DREL, { approvalId: da.approvalId, applicationSha: CAND, deployedManifestSha256: MSHA }, keyA); assert.equal(verifyDeployApprovalFile({ ...o, dir: nol.dir, commit: nol.commit, claimApprovalSha256: nol.sha }).code, 'DEPLOY_APPROVAL_FILE_UNVERIFIED', 'D3: licensingEnabled absent'); }
  assert.equal(verifyDeployApprovalFile({ ...o, claimApprovalSha256: '0'.repeat(64) }).code, 'DEPLOY_APPROVAL_FILE_UNVERIFIED', 'claim hash differs from the actual file');
  assert.equal(verifyDeployApprovalFile({ ...o, deployApprovalId: 'dev-stg-other-1234567890' }).ok, false);
  assert.equal(verifyDeployApprovalFile({ ...o, applicationSha: 'c'.repeat(40) }).ok, false);
  assert.equal(verifyDeployApprovalFile({ ...o, guardCodeSha: 'e'.repeat(40) }).ok, false, 'not directly on the approved guard');
  assert.equal(verifyDeployApprovalFile({ ...o, signerFingerprint: 'SHA256:other' }).ok, false);
  assert.equal(verifyDeployApprovalFile({ ...o, commit: 'e'.repeat(40) }).ok, false);
  const wrongKey = mkAt(DREL, da, keyB); assert.equal(verifyDeployApprovalFile({ ...o, dir: wrongKey.dir, commit: wrongKey.commit, claimApprovalSha256: wrongKey.sha }).ok, false, 'signed by an untrusted key');
  const unsigned = mkAt(DREL, da, null); assert.equal(verifyDeployApprovalFile({ ...o, dir: unsigned.dir, commit: unsigned.commit, claimApprovalSha256: unsigned.sha }).ok, false);
  const inst = mkAt('atlassian/forge-app/tools/release/approvals/install-x.json', da, keyA); assert.equal(verifyDeployApprovalFile({ ...o, dir: inst.dir, commit: inst.commit, claimApprovalSha256: inst.sha }).ok, false, 'an install approval is not a deploy approval');
  const elsewhere = mkAt('docs/other.json', da, keyA); assert.equal(verifyDeployApprovalFile({ ...o, dir: elsewhere.dir, commit: elsewhere.commit, claimApprovalSha256: elsewhere.sha }).ok, false);
});
test('R1 approval: reconciledInstallApprovalIds is mandatory (list, <=10, inst- ids, no self, no duplicates)', () => {
  assert.deepEqual(ver(mk(approval({ reconciledInstallApprovalIds: ['inst-earlier-20261225a'] }), keyA)).errors, []);
  for (const bad of [undefined, 'inst-earlier-20261225a', ['x'], ['inst-89d1026a-20261225a'], ['inst-earlier-20261225a', 'inst-earlier-20261225a'], Array.from({ length: 11 }, (_, i) => `inst-earlier-2026122${i}a`)]) {
    const a = approval({ reconciledInstallApprovalIds: bad }); if (bad === undefined) delete a.reconciledInstallApprovalIds;
    assert.equal(ver(mk(a, keyA)).ok, false, JSON.stringify(bad));
  }
});
// ---- R2: prior install claims must have a safe receipt or a signed reconciliation ----
test('R2 prior installs: no claim, safe receipts and reconciled ids pass; missing/UNKNOWN/INCOMPLETE receipts block until the signed approval lists them', () => {
  const cur = 'inst-89d1026a-20261225b', prev = 'inst-89d1026a-20261225a';
  const CAND = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01';
  const rc = (r) => ({ approvalId: prev, claim: { approvalId: prev, approvalCommit: 'c'.repeat(40), candidate: CAND, runId: '51915270133', runAttempt: '1' }, receipt: r === null ? null : { approvalId: prev, approvalCommit: 'c'.repeat(40), candidate: CAND, run_id: '51915270133', run_attempt: '1', deploy_job_result: r } });
  assert.ok(evaluatePriorInstalls(cur, [], []).ok);
  for (const r of ['INSTALL_FAILED', 'INSTALL_NOT_ATTEMPTED', 'INSTALL_SUCCEEDED_VERIFIED']) assert.ok(evaluatePriorInstalls(cur, [rc(r)], []).ok, r);
  for (const r of [null, 'INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED', 'INSTALL_SUCCEEDED_VERIFICATION_INCOMPLETE', 'success', '']) assert.deepEqual(evaluatePriorInstalls(cur, [rc(r)], []), { ok: false, code: 'PRIOR_INSTALL_UNRECONCILED', blocked: [prev] }, String(r));
  assert.ok(evaluatePriorInstalls(cur, [rc('INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED')], [prev]).ok, 'owner-signed reconciliation unblocks exactly that id');
  assert.equal(evaluatePriorInstalls(cur, [rc(null)], ['inst-other-0000000000']).ok, false);
  assert.equal(evaluatePriorInstalls(cur, [{ approvalId: 'inst-abcdefghijk', receipt: null }], []).ok, false, '16-character inst- ids (the shortest the request allows) are not skipped');
  assert.ok(validateInstallRequest(JSON.stringify({ mode: 'dry_run', candidate_sha: 'a'.repeat(40), approval_commit: 'b'.repeat(40), approval_path: 'atlassian/forge-app/tools/release/approvals/install-x.json', approval_id: 'inst-abcdefghijk' }), 'refs/heads/forge-guarded/run', 'c'.repeat(40)).ok);
  assert.equal(validateInstallRequest(JSON.stringify({ mode: 'dry_run', candidate_sha: 'a'.repeat(40), approval_commit: 'b'.repeat(40), approval_path: 'atlassian/forge-app/tools/release/approvals/install-x.json', approval_id: 'abcdefghijklmnop' }), 'refs/heads/forge-guarded/run', 'c'.repeat(40)).ok, false);
  assert.ok(evaluatePriorInstalls(cur, [{ approvalId: cur, receipt: null }], []).ok, 'the current id is the claim gate\'s job');
  assert.ok(evaluatePriorInstalls(cur, [{ approvalId: 'dev-stg-89d1026a-20261225a', receipt: null }], []).ok, 'deploy claims are not install claims');
});
test('R4 errCodeOf strips ANSI colour codes', () => assert.equal(errCodeOf('\u001b[31mError: [INSTALL_REJECTED] x\u001b[39m'), 'INSTALL_REJECTED'));
test('R1 workflow: re-run attempt 2+ can never record NOT_ATTEMPTED; receipt records UNKNOWN for attempt != 1; prior gate runs in the verify job before the claim; deploy approval file verified in both provenance steps', () => {
  const y = readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8');
  const post = y.slice(y.indexOf('id: post')), receipt = y.slice(y.indexOf('RESULT:'), y.indexOf('RESULT:') + 200);
  assert.match(post, /GITHUB_RUN_ATTEMPT" != "1"[\s\S]*?outcome=INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED[\s\S]*?exit 1[\s\S]*?fi/);
  assert.ok(post.indexOf('GITHUB_RUN_ATTEMPT') < post.indexOf('classify'), 'attempt guard precedes the classification');
  assert.match(receipt, /github\.run_attempt == 1 && needs\.install\.outputs\.outcome\) \|\| 'INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED'/);
  const verifyJob = y.slice(y.indexOf('  verify:'), y.indexOf('  claim:'));
  assert.match(verifyJob, /install_cli\.mjs" prior /); assert.ok(y.indexOf('install_cli.mjs" prior') < y.indexOf('  claim:'));
  assert.equal((y.match(/DEPLOY_APPROVAL_DIR=/g) || []).length, 2);
});


// The deployed version is the SIGNED APPROVAL's, compared with what Forge lists; it is not a constant of the code.
const asMajor = (json, n) => json.replace(/"(majorVersion)": "3( \(Latest\))?"/g, `"$1": "${n}$2"`).replace(/"appVersion": "3"/g, `"appVersion": "${n}"`);
test('version: an approval for another version of the app verifies and carries its version; a malformed version is refused', () => {
  const ok = ver(mk(approval({ deployedVersion: '4.1.0' }), keyA)); assert.deepEqual(ok.errors, []); assert.equal(ok.ok, true); assert.equal(ok.deployedVersion, '4.1.0');
  for (const bad of ['3.0', 'v3.0.0', '', '3.0.0-beta', 7]) { const r = ver(mk(approval({ deployedVersion: bad }), keyA)); assert.equal(r.ok, false, String(bad)); assert.match(r.errors.join('|'), /deployedVersion/, String(bad)); }
});
test('version: the listing of the installation and the deployment are compared with the approved version (major 4 verifies for an approval of 4.1.0, major 3 does not, and the reverse)', () => {
  const four = { ...INSTALL_FIXED, deployedVersion: '4.1.0' };
  const fp4 = evaluateDeployments(asMajor(out('deploy_list_one'), 4), 0, WIN, '4').fingerprint;
  const b4 = base({ want: four, preFingerprint: fp4, postInstalls: { json: asMajor(out('install_list_one'), 4), rc: '0' }, postDeploys: { json: asMajor(out('deploy_list_one'), 4), rc: '0' } });
  assert.deepEqual([classifyInstall(b4).outcome, classifyInstall(b4).code], [OUTCOMES.VERIFIED, 'OK']);
  assert.equal(classifyInstall(base({ want: four })).code, 'POST_VERSION_MISMATCH', 'Forge lists major 3 but the approval is for 4.1.0');
  assert.equal(classifyInstall(base({ postInstalls: { json: asMajor(out('install_list_one'), 4), rc: '0' }, postDeploys: { json: asMajor(out('deploy_list_one'), 4), rc: '0' } })).code, 'POST_VERSION_MISMATCH', 'the default approval version is 3.0.0: major 4 listed is a mismatch');
  assert.equal(evaluateDeployments(asMajor(out('deploy_list_one'), 4), 0, WIN, '4').ok, true);
});

test('cleanup', () => rmSync(W, { recursive: true, force: true }));