// Focused tests for the guarded INSTALL-ONLY operation: request validation, approval verification (real git + real SSH signatures), pre/post-install evaluators, workflow contract, mutual exclusivity with deploy, replay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateInstallRequest, verifyInstallApproval, evaluateNoInstall, evaluateDeployedVersion, evaluateInstalled, evaluateProvenance, evaluateRunRecord, manifestHasNoLicensing, INSTALL_FIXED } from '../install_lib.mjs';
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

const lst = (a) => JSON.stringify(a);
test('pre-install: fresh install only (any existing installation, listing failure or unrecognised shape refuses; this also refuses upgrades)', () => {
  assert.ok(evaluateNoInstall(lst([]), 0).ok);
  assert.ok(evaluateNoInstall(lst({ installations: [] }), 0).ok);
  assert.equal(evaluateNoInstall(lst([{ id: 'x' }]), 0).code, 'EXISTING_INSTALLATION');
  assert.equal(evaluateNoInstall(lst([]), 1).code, 'LIST_FAILED');
  assert.equal(evaluateNoInstall('not json', 0).code, 'LIST_UNRECOGNISED');
  assert.equal(evaluateNoInstall(lst({ weird: 1 }), 0).code, 'LIST_UNRECOGNISED');
});
test('pre-install: newest deployed version must be exactly 3.0.0', () => {
  assert.ok(evaluateDeployedVersion(lst([{ version: '3.0.0' }, { version: '2.14.0' }]), 0, '3.0.0').ok);
  assert.equal(evaluateDeployedVersion(lst([{ version: '2.14.0' }]), 0, '3.0.0').code, 'DEPLOYED_VERSION_MISMATCH');
  assert.equal(evaluateDeployedVersion(lst([{ version: '3.1.0' }, { version: '3.0.0' }]), 0, '3.0.0').code, 'DEPLOYED_VERSION_MISMATCH');
  assert.equal(evaluateDeployedVersion(lst([{ version: '2.0.0' }, { version: '3.0.0' }]), 0, '3.0.0').code, 'DEPLOYED_VERSION_MISMATCH', 'a higher entry listed later is not the newest');
  assert.equal(evaluateDeployedVersion(lst([{ nope: 1 }]), 0, '3.0.0').code, 'DEPLOY_VERSION_UNRECOGNISED');
  assert.equal(evaluateDeployedVersion(lst([]), 0, '3.0.0').code, 'DEPLOY_LIST_UNRECOGNISED');
  assert.equal(evaluateDeployedVersion(lst([{ version: '3.0.0' }]), 2, '3.0.0').code, 'DEPLOY_LIST_FAILED');
});
const WIN = { startMs: Date.parse('2026-12-25T14:00:00Z'), endMs: Date.parse('2026-12-25T14:08:00Z') };
test('deploy identity: with a run window the newest deployment must be created inside it; no timestamp is an explicit UNVERIFIED link that execute refuses', () => {
  assert.deepEqual(evaluateDeployedVersion(lst([{ version: '3.0.0', createdAt: '2026-12-25T14:04:00Z' }]), 0, '3.0.0', WIN, true), { ok: true, linked: true });
  assert.equal(evaluateDeployedVersion(lst([{ version: '3.0.0', createdAt: '2026-12-25T09:00:00Z' }]), 0, '3.0.0', WIN, true).code, 'DEPLOY_TIME_OUTSIDE_RUN_WINDOW', 'a same-numbered deployment from another time is not the recorded run');
  assert.equal(evaluateDeployedVersion(lst([{ version: '3.0.0' }]), 0, '3.0.0', WIN, true).code, 'DEPLOY_LINK_UNVERIFIED');
  assert.deepEqual(evaluateDeployedVersion(lst([{ version: '3.0.0' }]), 0, '3.0.0', WIN, false), { ok: true, linked: false }, 'dry run reports the unverified link without failing');
  assert.equal(evaluateDeployedVersion(lst([{ version: '3.0.0', status: 'FAILED' }]), 0, '3.0.0', WIN, false).code, 'DEPLOYMENT_NOT_SUCCESSFUL');
});
const CLAIM = { v: 1, approvalId: 'dev-stg-89d1026a-20261225a', approvalCommit: 'd'.repeat(40), approvalSha256: 'e'.repeat(64), candidate: CAND, buildOutputsSha256: 'f'.repeat(64), validationCommit: 'a'.repeat(40), runId: '51789334294', runAttempt: '1', approveRule: 'MAJOR_VERSION_RULE' };
const RECEIPT = { approvalId: CLAIM.approvalId, approvalCommit: CLAIM.approvalCommit, run_id: '51789334294', run_attempt: '1', candidate: CAND, deploy_job_result: 'success' };
const DA = { applicationSha: CAND, deployApprovalId: CLAIM.approvalId, deployApprovalCommit: CLAIM.approvalCommit, deployRunId: '51789334294', deployBuildOutputsSha256: CLAIM.buildOutputsSha256 };
const RUN = { id: 51789334294, path: '.github/workflows/forge-guarded-staging-deploy.yml', head_branch: 'forge-guarded/run', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', run_attempt: 1, run_started_at: '2026-12-25T14:00:00Z', updated_at: '2026-12-25T14:08:00Z' };
test('provenance: claim and receipt of the guarded deploy must bind candidate, approval commit, run id, attempt 1, artifact digest and success', () => {
  assert.ok(evaluateProvenance(DA, CLAIM, RECEIPT).ok);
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
const inst = (o = {}) => ({ id: 'inst-1234', site: 'one-atlas-y8y2x.atlassian.net', product: 'jira', environmentKey: 'staging', appId: INSTALL_FIXED.appId, version: '3.0.0', ...o });
test('post-install: a listing that omits app, version, site, product or environment is UNVERIFIED, never verified', () => {
  for (const [k, code] of [['appId', 'POST_UNVERIFIED_APP_MISSING'], ['version', 'POST_UNVERIFIED_VERSION_MISSING'], ['site', 'POST_UNVERIFIED_SITE_MISSING'], ['product', 'POST_UNVERIFIED_PRODUCT_MISSING'], ['environmentKey', 'POST_UNVERIFIED_ENVIRONMENT_MISSING']]) {
    const i = inst(); delete i[k]; const r = evaluateInstalled(lst([i]), 0); assert.equal(r.ok, false, k); assert.equal(r.code, code, k);
  }
  assert.equal(evaluateInstalled(lst([{ id: 'inst-1234' }]), 0).ok, false, 'an id alone verifies nothing');
});
test('post-install: exactly one installation with id, site, app, environment, product and version', () => {
  assert.deepEqual(evaluateInstalled(lst([inst()]), 0), { ok: true, installationId: 'inst-1234' });
  assert.ok(evaluateInstalled(lst([inst({ site: 'https://ONE-ATLAS-Y8Y2X.atlassian.net/' })]), 0).ok);
  assert.equal(evaluateInstalled(lst([inst({ site: 'other.atlassian.net' })]), 0).code, 'POST_SITE_MISMATCH');
  assert.equal(evaluateInstalled(lst([inst({ environmentKey: 'production' })]), 0).code, 'POST_ENVIRONMENT_MISMATCH');
  assert.equal(evaluateInstalled(lst([inst({ product: 'confluence' })]), 0).code, 'POST_PRODUCT_MISMATCH');
  assert.equal(evaluateInstalled(lst([inst({ appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86' })]), 0).code, 'POST_APP_MISMATCH');
  assert.equal(evaluateInstalled(lst([inst({ version: '2.14.0' })]), 0).code, 'POST_VERSION_MISMATCH');
  assert.equal(evaluateInstalled(lst([inst({ version: '3.0.1' })]), 0).code, 'POST_VERSION_MISMATCH', 'a matching major with another minor/patch is not the approved version');
  assert.equal(evaluateInstalled(lst([inst({ version: '3' })]), 0).code, 'POST_VERSION_MISMATCH', 'major alone is not the full version');
  assert.ok(evaluateInstalled(lst([inst({ appId: 'ari:cloud:ecosystem::app/' + INSTALL_FIXED.appId })]), 0).ok);
  assert.equal(evaluateInstalled(lst([inst({ id: undefined })]), 0).code, 'POST_NO_INSTALLATION_ID');
  assert.equal(evaluateInstalled(lst([inst({ id: 'bad id; rm' })]), 0).code, 'POST_NO_INSTALLATION_ID');
  assert.equal(evaluateInstalled(lst([inst(), inst({ id: 'inst-2' })]), 0).code, 'POST_COUNT_2');
  assert.equal(evaluateInstalled(lst([]), 0).code, 'POST_COUNT_0');
  assert.equal(evaluateInstalled('x', 0).code, 'POST_LIST_UNRECOGNISED');
});

// ---- real git + real SSH signatures ----
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let W, signers, keyA, keyB, guardSha, fp, signersSha;
const MAN = 'b'.repeat(64);
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const approval = (o = {}) => ({ approvalId: 'inst-89d1026a-20261225a', operation: 'install', applicationSha: CAND, appId: INSTALL_FIXED.appId, environment: 'staging', environmentId: INSTALL_FIXED.environmentId, site: INSTALL_FIXED.site, product: 'jira', deployedVersion: '3.0.0', manifestSha256: MAN, guardSha: '', deployApprovalId: 'dev-stg-89d1026a-20261225a', deployApprovalCommit: 'd'.repeat(40), deployRunId: '51789334294', deployBuildOutputsSha256: 'f'.repeat(64), approvedBy: 'test', approvedAt: iso(-60000), expiresAt: iso(3600000), ...o });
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
test('approval: wrong site, wrong environment, wrong app, wrong version, wrong product, wrong candidate, wrong manifest are refused', () => {
  const cases = [['deployApprovalId', 'inst-89d1026a-20261225a', /deployApprovalId/], ['deployApprovalCommit', 'zz', /deployApprovalCommit/], ['deployRunId', 'abc', /deployRunId/], ['deployBuildOutputsSha256', 'short', /deployBuildOutputsSha256/], ['site', 'other.atlassian.net', /site is not the approved/], ['environment', 'production', /environment is not/], ['environmentId', 'b4f77793-245c-413b-805f-50a3576ecb79', /environmentId is not/], ['appId', '21f0bae2-05f4-49ab-96a6-cc4f245bde86', /appId is not/], ['deployedVersion', '3.1.0', /deployedVersion is not/], ['product', 'confluence', /product is not/], ['applicationSha', 'd'.repeat(40), /applicationSha/], ['manifestSha256', 'e'.repeat(64), /manifest digest/]];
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
test('cleanup', () => rmSync(W, { recursive: true, force: true }));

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
test('install workflow: exactly one forge install, fresh and fixed; no deploy, upgrade, uninstall, production, other target, lint approval or licence option', () => {
  const installs = [...body.matchAll(/forge install (?!list)[^\n]*/g)].map((m) => m[0]); assert.equal(installs.length, 1);
  assert.match(installs[0], /^forge install --non-interactive --confirm-scopes -e staging -s "\$SITE" -p Jira --app-id-override "\$DEV_APP_ID" >/);
  assert.ok(!/forge (deploy |uninstall|lint)/.test(body.replace(/forge deploy list/g, '')));
  for (const bad of ['--upgrade', '--major-version', '--license', '--users-with-access', '--demo-site', '-e production', '--env production', 'ENTERPRISE_', 'continue-on-error', 'retry', '21f0bae2', 'ft_release_guard', '--approve']) assert.ok(!body.includes(bad), bad);
  assert.match(body, /SITE: "one-atlas-y8y2x\.atlassian\.net"/); assert.match(body, /DEV_APP_ID: "59d86182-c1c6-49ea-b2fb-6ee5be52b7fc"/);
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
test('install workflow: the repeated no-installation gate is the step directly before the install; execute steps are execute-only; rerun refused; claim gate before any credential', () => {
  const names = job('install').split('\n      - name:').slice(1).map((s) => s.split('\n')[0].trim());
  const i = names.findIndex((n) => /^EXECUTE the single fresh install/.test(n)); assert.ok(i > 0);
  assert.match(names[i - 1], /^Repeated no-installation and deployment identity gate immediately before the install/);
  assert.match(names[i - 2], /^Deployment provenance re-read immediately before the install gate/);
  const gateBody = job('install').split('\n      - name:').slice(1)[i - 1];
  assert.match(gateBody, /forge install list[\s\S]*noinstall[\s\S]*forge deploy list[\s\S]*REQUIRE_LINK=1[^\n]*version/, 'inventory AND deployment identity are rechecked in the gate step');
  assert.match(job('install'), /Deployment provenance \(read-only[^\n]*\n\s+if:[^\n]*\n\s+env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}/);
  const claimGate = names.findIndex((n) => /^Claim gate before any credential/.test(n)), firstSecret = job('install').split('\n      - name:').slice(1).findIndex((s) => /secrets\.FORGE_API_TOKEN/.test(s));
  assert.ok(claimGate >= 0 && claimGate < firstSecret);
  for (const n of ['Repeated no-installation and deployment identity gate', 'EXECUTE the single fresh install', 'Post-install verification', 'Claim gate before any credential']) assert.match(job('install'), new RegExp(`- name: ${n}[^\\n]*\\n        if: \\$\\{\\{ env.IN_MODE == 'execute' \\}\\}`));
  assert.match(job('install'), /GITHUB_RUN_ATTEMPT" == "1"/);
  assert.match(job('install'), /environment: firsttry-guarded-deploy/); assert.match(job('claim'), /environment: firsttry-guarded-claim/);
});
