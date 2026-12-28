// Regression tests for six independently identified defects in the guarded install evaluators. Each was written to FAIL against the evaluators as audited in PR #78 (head 5e77469c) and PASS after correction.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateInstalled, evaluateDeployments, classifyInstall, evaluatePriorInstalls, manifestHasNoLicensing, INSTALL_FIXED, OUTCOMES } from '../install_lib.mjs';

const FIX = JSON.parse(readFileSync(new URL('./fixtures/cli_16.2.0.json', import.meta.url), 'utf8'));
const one = JSON.parse(FIX.install_list_one.stdout);
const withIns = (o) => JSON.stringify([{ ...one[0], ...o }]);
const dropKey = (k) => { const e = { ...one[0] }; delete e[k]; return JSON.stringify([e]); };

// D1: the installation status must be present and exactly the recognised healthy value.
test('D1 installation status: missing, empty, unrecognised or unhealthy statuses are refused; the real healthy value passes', () => {
  assert.ok(evaluateInstalled(withIns({}), 0).ok, 'real fixture value passes');
  assert.equal(evaluateInstalled(dropKey('status'), 0).ok, false, 'missing status');
  for (const s of ['', null, 42, 'Unknown', 'Upgrade available', 'Failed', 'up-to-date ']) assert.equal(evaluateInstalled(withIns({ status: s }), 0).ok, false, JSON.stringify(s));
});

// D2: an INSTALL_REJECTED exit with one empty inventory is ambiguous (the CLI also raises it after acceptance): never a definitive FAILED without a later confirming empty read.
const emptyList = { json: '[]', rc: 0 };
const failedInstall = (extra = {}) => ({ attempted: true, installRc: '1', installErrCode: 'INSTALL_REJECTED', postInstalls: emptyList, ...extra });
test('D2 ambiguous INSTALL_REJECTED + one empty inventory is UNKNOWN, FAILED only with a later confirming empty read', () => {
  assert.equal(classifyInstall(failedInstall()).outcome, OUTCOMES.UNKNOWN);
  assert.equal(classifyInstall(failedInstall({ laterInstalls: { json: '[]', rc: 0 } })).outcome, OUTCOMES.FAILED);
  assert.equal(classifyInstall(failedInstall({ laterInstalls: { json: withIns({}), rc: 0 } })).outcome, OUTCOMES.INCOMPLETE, 'an installation appearing later');
  assert.equal(classifyInstall(failedInstall({ laterInstalls: { json: 'x', rc: 1 } })).outcome, OUTCOMES.UNKNOWN, 'unreadable later read');
});

// D3: licensing must be detected through every valid YAML spelling.
const BASE = 'app:\n  id: ari:cloud:ecosystem::app/59d86182-c1c6-49ea-b2fb-6ee5be52b7fc\n';
test('D3 manifest licensing detection survives alternative YAML representations', () => {
  assert.equal(manifestHasNoLicensing(BASE), true, 'plain manifest has none');
  for (const [name, m] of Object.entries({
    block: BASE + '  licensing:\n    enabled: true\n',
    flowMap: 'app: {id: x, licensing: {enabled: true}}\n',
    doubleQuotedKey: BASE + '  "licensing":\n    enabled: true\n',
    singleQuotedKey: BASE + "  'licensing' :\n    enabled: true\n",
    explicitKey: BASE + '  ? licensing\n  : {enabled: true}\n',
    escapedKey: BASE + '  "licen\\x73ing":\n    enabled: true\n',
    upperCase: BASE + '  Licensing:\n    enabled: true\n',
    anchorAlias: BASE + '  x: &l {enabled: true}\n  licensing: *l\n',
    tagged: BASE + '  !!str licensing: {enabled: true}\n',
  })) assert.equal(manifestHasNoLicensing(m), false, name);
  assert.equal(manifestHasNoLicensing('app: {id: "x #", licensing: {enabled: true}}\n'), false, 'a # inside a quoted value must not hide the key');
  assert.equal(manifestHasNoLicensing(BASE + '  # licensing: disabled by owner\n'), false, 'fail closed: even a commented key is refused (the signed manifest digest is the primary binding)');
  assert.equal(manifestHasNoLicensing(BASE + 'permissions:\n  scopes:\n    - read:license-info:jira\n'), true, 'a scope that merely contains the word is not a key');
});

// D4: the observed build tag must be bound to the intended build when one is intended; when none is intended the result says so.
const W = { startMs: Date.parse('2026-12-25T14:00:00Z'), endMs: Date.parse('2026-12-25T14:08:00Z') };
const dep = (tag) => JSON.stringify([{ createdAt: '2026-12-25T14:04:10Z', environmentKey: 'staging', majorVersion: '3', status: 'Success', ...(tag === undefined ? {} : { buildTag: tag }) }]);
test('D4 deployment identity binds the observed build tag to the intended one', () => {
  assert.ok(evaluateDeployments(dep('ft-abc123'), 0, W, undefined, undefined, 'ft-abc123').ok);
  assert.equal(evaluateDeployments(dep('ft-other'), 0, W, undefined, undefined, 'ft-abc123').code, 'DEPLOY_BUILD_TAG_MISMATCH');
  assert.equal(evaluateDeployments(dep(undefined), 0, W, undefined, undefined, 'ft-abc123').code, 'DEPLOY_BUILD_TAG_MISSING');
  const noIntent = evaluateDeployments(dep('ft-abc123'), 0, W);
  assert.ok(noIntent.ok); assert.equal(noIntent.buildTagBound, false, 'no intended tag: identity by window only, stated explicitly');
  assert.equal(evaluateDeployments(dep('ft-abc123'), 0, W, undefined, undefined, 'ft-abc123').buildTagBound, true);
});

// D5: a prior receipt must be bound to the claim it answers (approval id, candidate, run, attempt).
const CAND = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01', AC = 'c'.repeat(40), cur = 'inst-89d1026a-20261225b', prev = 'inst-89d1026a-20261225a';
const claimRec = { approvalId: prev, approvalCommit: AC, candidate: CAND, runId: '51915270133', runAttempt: '1' };
const rcpt = (o = {}) => ({ approvalId: prev, approvalCommit: AC, run_id: '51915270133', run_attempt: '1', candidate: CAND, deploy_job_result: 'INSTALL_SUCCEEDED_VERIFIED', ...o });
test('D5 prior receipt evaluation requires a receipt bound to its claim', () => {
  assert.ok(evaluatePriorInstalls(cur, [{ approvalId: prev, claim: claimRec, receipt: rcpt() }], []).ok);
  for (const [n, r] of Object.entries({
    bareResult: { deploy_job_result: 'INSTALL_SUCCEEDED_VERIFIED' },
    wrongApprovalId: rcpt({ approvalId: 'inst-89d1026a-2026122500z' }),
    wrongCandidate: rcpt({ candidate: 'd'.repeat(40) }),
    wrongRun: rcpt({ run_id: '1' }),
    wrongAttempt: rcpt({ run_attempt: '2' }),
    noApprovalCommit: rcpt({ approvalCommit: undefined }),
    otherApprovalCommit: rcpt({ approvalCommit: 'e'.repeat(40) }),
  })) assert.equal(evaluatePriorInstalls(cur, [{ approvalId: prev, claim: claimRec, receipt: r }], []).ok, false, n);
  assert.equal(evaluatePriorInstalls(cur, [{ approvalId: prev, receipt: rcpt() }], []).ok, false, 'a receipt without its claim record');
});

// D4 reporting: the result of the deployment-identity check and of a verified install states whether a build tag was bound.
test('D4 the install CLI publishes build_tag_bound for the deploy identity check and the verified outcome', () => {
  const src = readFileSync(new URL('../install_cli.mjs', import.meta.url), 'utf8');
  assert.match(src, /deploy_identity_check=PASS build_tag_bound=/); assert.match(src, /' build_tag_bound=' \+ \(r\.buildTagBound === true\)/);
});

// D6: fixed diagnostic line from real CLI 16.2.0 error shapes; nothing else is copied.
import { diagnose, sanitize } from '../sanitize.mjs';
test('D6 diagnose publishes only the error code (or NONE) and a UUID/32-hex request id (or NONE)', () => {
  const U = '123e4567-e89b-12d3-a456-426614174000', H = 'a'.repeat(32);
  assert.equal(diagnose('Error: [INSTALL_REJECTED] Installation error: no (requestId: ' + U + ')'), 'FORGE_DIAG code=INSTALL_REJECTED request_id=' + U);
  assert.equal(diagnose('Error: [INSTALL_FAILED] failed\nlater text\nfollowing request ID: ' + H), 'FORGE_DIAG code=INSTALL_FAILED request_id=' + H, 'text spanning lines');
  assert.equal(diagnose('Error: HTTP 403 forbidden requestId=' + U), 'FORGE_DIAG code=NONE request_id=' + U, 'bare error: no code');
  assert.equal(diagnose('Error: [INSTALL_REJECTED] x (requestId: not-an-id-SECRET-TOKEN)'), 'FORGE_DIAG code=INSTALL_REJECTED request_id=NONE', 'a non-UUID id is not published');
  assert.equal(diagnose('Error: [INSTALL_REJECTED] x (requestId: ' + U + 'ff)'), 'FORGE_DIAG code=INSTALL_REJECTED request_id=NONE', 'longer than a UUID');
  assert.equal(diagnose('   \n'), null);
  assert.doesNotMatch(String(diagnose('Error: [INSTALL_REJECTED] owner@example.invalid SECRET-TOKEN-VALUE (requestId: ' + U + ')')), /owner@|SECRET/);
  assert.ok(Array.isArray(sanitize('')));
});

// D3 contract: the install CLI must pass the candidate manifest digest to the deploy-approval check (removing it left every other selftest green).
test('D3 install_cli passes candidateManifestSha256 from the hosted job environment to verifyDeployApprovalFile', () => {
  const src = readFileSync(new URL('../install_cli.mjs', import.meta.url), 'utf8');
  const call = /verifyDeployApprovalFile\(\{[^}]*\}\)/.exec(src); assert.ok(call, 'the provenance step calls verifyDeployApprovalFile');
  assert.match(call[0], /candidateManifestSha256:\s*e\.CANDIDATE_MANIFEST_SHA256\s*\|\|\s*e\.RV_MANIFEST_SHA256/, 'the digest comes from the job environment');
});
// D6 contract: the FORGE_DIAG line is printed FIRST, so the workflow's head -n 20 can never cut it off after progress lines.
import { spawnSync as spawnSync } from 'node:child_process';
test('D6 the sanitize CLI prints FORGE_DIAG as the first line even after more than 20 progress lines', () => {
  const U = '123e4567-e89b-12d3-a456-426614174000';
  const input = Array.from({ length: 30 }, () => 'Deploying app').join('\n') + '\nError: [INSTALL_REJECTED] x (requestId: ' + U + ')\n';
  const r = spawnSync(process.execPath, [new URL('../sanitize.mjs', import.meta.url).pathname], { input, encoding: 'utf8' });
  const first20 = r.stdout.split('\n').slice(0, 20);
  assert.equal(first20[0], 'FORGE_DIAG code=INSTALL_REJECTED request_id=' + U); assert.ok(first20.includes('FORGE_ERROR code=INSTALL_REJECTED') || r.stdout.includes('FORGE_DIAG'));
});

// D4: the deploy records the Forge build tag in the receipt; the install requires the SAME tag on the deployment it verifies (before and after the install).
import { evaluateProvenance, isBuildTag, evaluateDeployments as evalDep, classifyInstall as classify } from '../install_lib.mjs';
test('D4 build tag: format, receipt carriage, and identity binding', () => {
  assert.ok(isBuildTag('3.0.0-abc_1.2:x+y')); for (const bad of ['', 'a b', 'x'.repeat(81), null, 12, 'a;b', '$(x)']) assert.equal(isBuildTag(bad), false, String(bad));
  const H40 = 'a'.repeat(40), H64 = 'b'.repeat(64);
  const ap = { deployApprovalId: 'dep-1', deployApprovalCommit: H40, applicationSha: H40, deployRunId: '99', deployBuildOutputsSha256: H64 };
  const claim = { v: 1, approvalId: 'dep-1', approvalCommit: H40, candidate: H40, validationCommit: H40, approvalSha256: H64, buildOutputsSha256: H64, runId: '99', runAttempt: '1' };
  const rc = (extra) => ({ approvalId: 'dep-1', approvalCommit: H40, candidate: H40, run_id: '99', run_attempt: '1', deploy_job_result: 'success', ...extra });
  assert.deepEqual(evaluateProvenance(ap, claim, rc({ build_tag: 'tag-1' })), { ok: true, buildTag: 'tag-1', buildTagBound: true });
  assert.equal(evaluateProvenance(ap, claim, rc({})).code, 'PROVENANCE_BUILD_TAG_UNBOUND', 'no tag: the install is refused by default');
  assert.equal(evaluateProvenance({ ...ap, acceptUnboundBuildTag: false }, claim, rc({})).code, 'PROVENANCE_BUILD_TAG_UNBOUND');
  assert.deepEqual(evaluateProvenance({ ...ap, acceptUnboundBuildTag: true }, claim, rc({})), { ok: true, buildTag: null, buildTagBound: false }, 'only the signed acceptance lets an unbound deployment through, and it stays reported as not bound');
  assert.equal(evaluateProvenance(ap, claim, rc({ build_tag: 'bad tag!' })).code, 'PROVENANCE_BUILD_TAG_INVALID');
  const win = { startMs: Date.parse('2026-12-25T10:00:00Z'), endMs: Date.parse('2026-12-25T10:20:00Z') };
  const list = (t) => JSON.stringify([{ createdAt: '2026-12-25T10:05:00Z', createdBy: 'x', environmentKey: 'staging', majorVersion: '3', status: 'Success', buildTag: t }]);
  assert.equal(evalDep(list('tag-1'), 0, win, undefined, undefined, 'tag-1').buildTagBound, true);
  assert.equal(evalDep(list('tag-2'), 0, win, undefined, undefined, 'tag-1').code, 'DEPLOY_BUILD_TAG_MISMATCH');
  assert.equal(evalDep(list(undefined), 0, win, undefined, undefined, 'tag-1').code, 'DEPLOY_BUILD_TAG_MISSING');
  assert.equal(evalDep(list('tag-2'), 0, win).buildTag, 'tag-2', 'the deploy job can read the tag it will record');
});

import { spawnSync as spawnBt } from 'node:child_process';
import { mkdtempSync, writeFileSync as wf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pj } from 'node:path';
test('D4 buildtag command: prints the tag only when the single in-window deployment carries one; otherwise NONE; never fails the deploy', () => {
  const d = mkdtempSync(pj(tmpdir(), 'bt-')); const now = Date.now(); const win = pj(d, 'w.json'); wf(win, JSON.stringify({ startMs: now - 60000, endMs: now + 60000 }));
  const run = (entries) => { const f = pj(d, 'd.json'); wf(f, JSON.stringify(entries)); const r = spawnBt('node', [new URL('../install_cli.mjs', import.meta.url).pathname, 'buildtag', f, '0'], { encoding: 'utf8', env: { ...process.env, RUN_WINDOW_FILE: win, GITHUB_STEP_SUMMARY: '' } }); return { rc: r.status, out: r.stdout.trim() }; };
  const one = (extra) => [{ createdAt: new Date(now).toISOString(), createdBy: 'x', environmentKey: 'staging', majorVersion: '3', status: 'Success', ...extra }];
  assert.deepEqual(run(one({ buildTag: 'tag-1' })), { rc: 0, out: 'build_tag=tag-1' });
  assert.equal(run(one({})).out, 'build_tag=NONE'); assert.equal(run(one({})).rc, 0);
  assert.match(run([]).out, /^build_tag=NONE/); assert.equal(run([]).rc, 0);
  assert.match(run(one({ buildTag: 'bad tag!' })).out, /^build_tag=NONE/);
});

// INS-02 follow-up: a missing or malformed want_version file must refuse; it never falls back to the constant version 3.0.0.
test('INS-02 deploys/classify refuse (never fall back to 3.0.0) when the want_version file is missing or malformed', () => {
  const d = mkdtempSync(pj(tmpdir(), 'wv-')); const now = Date.now(); const win = pj(d, 'w.json'); wf(win, JSON.stringify({ startMs: now - 60000, endMs: now + 60000 }));
  const dep = pj(d, 'd.json'); wf(dep, JSON.stringify([{ createdAt: new Date(now).toISOString(), createdBy: 'x', environmentKey: 'staging', majorVersion: '3', status: 'Success' }]));
  const cli = new URL('../install_cli.mjs', import.meta.url).pathname;
  const run = (args, vf) => { const env = { ...process.env, RUN_WINDOW_FILE: win }; delete env.WANT_VERSION_FILE; if (vf !== undefined) env.WANT_VERSION_FILE = vf; const r = spawnBt('node', [cli, ...args], { encoding: 'utf8', env }); return { rc: r.status, out: String(r.stdout) + String(r.stderr) }; };
  const good = pj(d, 'good'); wf(good, '3.0.0'); const bad = pj(d, 'bad'); wf(bad, '3.1'); const empty = pj(d, 'empty'); wf(empty, '');
  assert.equal(run(['deploys', dep, '0'], good).rc, 0, 'a well-formed file is accepted');
  for (const vf of [undefined, pj(d, 'absent'), bad, empty]) {
    const r = run(['deploys', dep, '0'], vf);
    assert.notEqual(r.rc, 0, `deploys must refuse (${vf}) `); assert.match(r.out, /WANT_VERSION_MISSING/);
  }
  const flag = pj(d, 'flag'); wf(flag, 'ATTEMPTED'); const rcf = pj(d, 'rc'); wf(rcf, '0');
  for (const vf of [undefined, bad]) {
    const r = run(['classify', flag, rcf, dep, '0', dep, '0'], vf);
    assert.notEqual(r.rc, 0); assert.match(r.out, /WANT_VERSION_MISSING/); assert.doesNotMatch(r.out, /install_outcome=INSTALL_SUCCEEDED_VERIFIED/);
  }
});
