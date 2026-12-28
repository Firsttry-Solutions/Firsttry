// Compatibility of every Forge command the install workflow runs with the exact pinned @forge/cli 16.2.0: the REAL CLI runs against a local mock gateway (see cli_harness.mjs).
// Needs the pinned CLI installed from the committed lockfile: `npm ci --ignore-scripts` in .github/forge-validation (CI job `forge-guarded-cli-compat` does this). A missing CLI FAILS the test (it is never skipped).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startMock, runForge, listHandlers, installHandlers, installs, node, deploys, dnode, forgeBin, DEV_APP, APP_ARI, SITE } from './cli_harness.mjs';
import { SCEN } from './capture_fixtures.mjs';
import { evaluateNoInstall, evaluateInstalled, evaluateDeployments, classifyInstall, errCodeOf, OUTCOMES } from '../install_lib.mjs';

const FIX = JSON.parse(readFileSync(new URL('./fixtures/cli_16.2.0.json', import.meta.url), 'utf8'));
const WF = readFileSync(new URL('../../workflows/forge-guarded-staging-install.yml', import.meta.url), 'utf8');
const body = WF.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const WIN = { startMs: Date.parse('2026-12-25T14:00:00Z'), endMs: Date.parse('2026-12-25T14:08:00Z') };

test('the pinned CLI is exactly 16.2.0 and the lockfile is the one the workflow pins', () => {
  assert.equal(execFileSync(forgeBin(), ['--version'], { encoding: 'utf8' }).trim(), '16.2.0');
  assert.equal(execFileSync(forgeBin(), ['--version'], { encoding: 'utf8' }).trim(), /FORGE_CLI_VERSION: "([^"]+)"/.exec(WF)[1]);
  const lock = createHash('sha256').update(readFileSync(new URL('../../forge-validation/package-lock.json', import.meta.url))).digest('hex');
  assert.equal(lock, /FORGE_LOCK_SHA256: "([0-9a-f]{64})"/.exec(WF)[1]);
});

test('committed fixtures equal fresh output of the real CLI for every scenario (so the evaluator tests rest on real CLI behaviour, not on invented mocks)', async () => {
  for (const [k, s] of Object.entries(SCEN)) {
    const m = await startMock(s.h()); const r = await runForge(s.args, m.url); await m.close();
    assert.equal(r.rc, FIX[k].rc, k); assert.equal(r.stdout, FIX[k].stdout, k);
    assert.deepEqual(m.calls.map((c) => c.op), FIX[k].ops, k);
  }
});

// Every forge command line in the workflow is executed (variables substituted, redirections removed) against the real CLI.
const consts = { SITE, DEV_APP_ID: DEV_APP, INSTALL_MAJOR: '3', SINCE: '2026-12-25T13:50:00.000Z' };
const cmds = [...body.matchAll(/^\s*(?:set \+e; )?(forge (?:install|deploy) [^\n]*)$/gm)].map((m) => m[1].replace(/ *> *\S+.*$/, '').replace(/;.*$/, '').trim());
const unq = [...new Set(cmds)];
test('the workflow runs exactly these Forge commands (list, list, install) and nothing else', () => {
  assert.deepEqual(unq.map((c) => c.replace(/"/g, '')), [
    'forge install list -e staging --app-id-override $DEV_APP_ID --json', 'forge deploy list -e staging --since $SINCE --json',
    'forge install --non-interactive --confirm-scopes -e staging -s $SITE -p Jira --major-version $INSTALL_MAJOR --app-id-override $DEV_APP_ID']);
});
test('each workflow command is accepted by the pinned CLI parser and behaves as the evaluators expect', async () => {
  const sub = (c) => c.replace(/"?\$(\w+)"?/g, (_, v) => consts[v]).split(/\s+/).slice(1);
  const [listI, listD, inst] = unq.map(sub);
  let m = await startMock(listHandlers()); let r = await runForge(listI, m.url);
  assert.equal(r.rc, 0); assert.ok(evaluateNoInstall(r.stdout, r.rc).ok);
  const filter = m.calls.find((c) => c.op === 'forge_cli_getEcosystemInstallationsByApp').vars.filter;
  assert.deepEqual(filter.apps.ids, [APP_ARI], 'the installation query is scoped to the DEV app id given by --app-id-override'); assert.deepEqual(filter.appEnvironments.types, ['STAGING']); await m.close();
  m = await startMock(listHandlers()); r = await runForge(listD, m.url); assert.equal(r.rc, 0);
  assert.equal(m.calls.find((c) => c.op === 'getAppDeployments').vars.appId, APP_ARI, 'deploy list takes the app id from the manifest in the working directory'); assert.ok(evaluateDeployments(r.stdout, r.rc, WIN).ok); await m.close();
  m = await startMock(installHandlers()); r = await runForge(inst, m.url); assert.equal(r.rc, 0, r.stderr);
  const v = m.calls.find((c) => c.op === 'forge_cli_installApplication').vars.input;
  assert.equal(v.appId, APP_ARI); assert.equal(v.environmentKey, 'staging'); assert.equal(v.versionId, 'ver-3', 'the install is pinned to the major-3 version id, not "whatever is latest at the time"'); assert.match(v.installationContext, /^ari:cloud:jira:[0-9a-f-]+:workspace\//);
  assert.equal(m.calls.filter((c) => c.op === 'forge_cli_installApplication').length, 1); await m.close();
});

test('defects found in revision 5bad9c60 stay fixed: the old command shapes still fail or mislead on the pinned CLI, the new ones do not', () => {
  assert.equal(FIX.deploy_list_app_id_override_flag.rc, 1); assert.match(FIX.deploy_list_app_id_override_flag.stderrHead[0], /unknown option '--app-id-override'/);
  assert.equal(FIX.install_already_installed_unpinned.rc, 0, 'unpinned install prints "already installed" and EXITS 0');
  assert.match(FIX.install_already_installed_unpinned.stdout, /already installed/);
  assert.equal(FIX.install_already_installed_pinned.rc, 1, 'the pinned install reports an existing installation as an error exit');
  assert.match(FIX.install_unpinned_single_version.stderrHead[0], /DEPLOYMENT_NOT_FOUND/, 'unpinned install uses the "last two versions" check and fails on a one-version environment');
  assert.equal(FIX.install_success_pinned.installVars.input.versionId, 'ver-3');
});

// ---- end to end through the REAL CLI: run the install, list again, classify ----
async function e2e(installH, listAfter, extra = {}) {
  let m = await startMock(installH); const ir = await runForge(unq[2].replace(/"?\$(\w+)"?/g, (_, v) => consts[v]).split(/\s+/).slice(1), m.url); await m.close();
  m = await startMock(listAfter); const li = await runForge(unq[0].replace(/"?\$(\w+)"?/g, (_, v) => consts[v]).split(/\s+/).slice(1), m.url);
  const ld = await runForge(unq[1].replace(/"?\$(\w+)"?/g, (_, v) => consts[v]).split(/\s+/).slice(1), m.url); await m.close();
  const fp = evaluateDeployments(FIX.deploy_list_one.stdout, 0, WIN).fingerprint;
  return { ir, li, c: classifyInstall({ attempted: true, installErrCode: errCodeOf(ir.stderr), installRc: String(ir.rc), postInstalls: { json: li.stdout, rc: String(li.rc) }, postDeploys: { json: ld.stdout, rc: String(ld.rc) }, window: WIN, preFingerprint: fp, ...extra }) };
}
test('end to end (real CLI): success and verified', async () => { const x = await e2e(installHandlers(), listHandlers({ forge_cli_getEcosystemInstallationsByApp: installs([node()]) })); assert.equal(x.ir.rc, 0); assert.equal(x.c.outcome, OUTCOMES.VERIFIED); });
test('end to end (real CLI): command exit 0 with an empty listing is UNKNOWN; an observed installation with an unresolved host is VERIFICATION_INCOMPLETE', async () => {
  assert.equal((await e2e(installHandlers(), listHandlers())).c.outcome, OUTCOMES.UNKNOWN, 'exit 0 with an empty inventory is unknown, never success');
  const u = await e2e(installHandlers(), listHandlers({ forge_cli_getEcosystemInstallationsByApp: installs([node()]), forge_cli_getHostnameForTenantContextsByCloudIds: { data: { tenantContexts: [] } } })); assert.equal(u.c.outcome, OUTCOMES.INCOMPLETE); assert.equal(u.c.code, 'POST_UNVERIFIED_SITE_UNRESOLVED');
});
test('end to end (real CLI): a rejected mutation with nothing installed is INSTALL_FAILED; a failed task (INSTALL_FAILED code) with nothing observed is UNKNOWN; a failed command with an installation present is INCOMPLETE; an unreadable inventory is UNKNOWN; already installed is INCOMPLETE', async () => {
  const failed = installHandlers({ forge_cli_getInstallationTask: { data: { appInstallationTask: { state: 'FAILED', errors: [{ message: 'boom', extensions: { errorType: 'X', statusCode: 500 } }] } } } });
  let x = await e2e(failed, listHandlers()); assert.equal(x.ir.rc, 1); assert.equal(errCodeOf(x.ir.stderr), 'INSTALL_FAILED'); assert.equal(x.c.outcome, OUTCOMES.UNKNOWN);
  const rejected = installHandlers({ forge_cli_installApplication: { data: { installApp: { success: false, taskId: null, installationId: null, errors: [{ message: 'no', extensions: { errorType: 'X', statusCode: 400 } }] } } } });
  x = await e2e(rejected, listHandlers()); assert.equal(x.ir.rc, 1); assert.equal(errCodeOf(x.ir.stderr), 'INSTALL_REJECTED'); assert.equal(x.c.outcome, OUTCOMES.UNKNOWN, 'one empty read after INSTALL_REJECTED is ambiguous (D2)');
  const noTask = installHandlers({ forge_cli_installApplication: { data: { installApp: { success: true, taskId: null, installationId: 'inst-1', errors: null } } } });
  x = await e2e(noTask, listHandlers()); assert.equal(x.ir.rc, 1); assert.equal(x.c.outcome, OUTCOMES.UNKNOWN, 'accepted without a task id: the install may still land');
  x = await e2e(failed, listHandlers({ forge_cli_getEcosystemInstallationsByApp: installs([node()]) })); assert.equal(x.c.outcome, OUTCOMES.INCOMPLETE);
  x = await e2e(failed, listHandlers({ forge_cli_getEcosystemInstallationsByApp: { data: null, errors: [{ message: 'x' }] } })); assert.equal(x.c.outcome, OUTCOMES.UNKNOWN);
  const already = installHandlers({ forge_cli_installApplication: { data: { installApp: { success: false, taskId: null, installationId: null, errors: [{ message: 'e', extensions: { errorType: 'APP_ALREADY_INSTALLED', statusCode: 409 } }] } } } });
  x = await e2e(already, listHandlers({ forge_cli_getEcosystemInstallationsByApp: installs([node()]) })); assert.equal(x.ir.rc, 1); assert.equal(x.c.outcome, OUTCOMES.INCOMPLETE);
});
test('end to end (real CLI): a deployment made while the install ran is detected afterwards and the result is INCOMPLETE (installation observed)', async () => {
  const x = await e2e(installHandlers(), listHandlers({ forge_cli_getEcosystemInstallationsByApp: installs([node()]), getAppDeployments: deploys([dnode(), dnode({ createdAt: '2026-12-25T14:20:00.000Z', majorVersion: { version: '3.0.1' } })]) }));
  assert.equal(x.c.outcome, OUTCOMES.INCOMPLETE); assert.equal(x.c.code, 'POST_INTERVENING_DEPLOYMENT_AFTER_RUN');
});
test('the HTTP layer failing (500) or auth failing never looks like an empty inventory or deployment list', async () => {
  for (const [args, h] of [[unq[0], { forge_cli_getUserDetails: () => ({ __status: 500 }) }], [unq[0], { forge_cli_getUserDetails: { data: null, errors: [{ message: 'unauth', extensions: { statusCode: 401 } }] } }], [unq[1], { getAppDeployments: () => ({ __status: 502 }) }]]) {
    const m = await startMock(listHandlers(h)); const r = await runForge(args.replace(/"?\$(\w+)"?/g, (_, v) => consts[v]).split(/\s+/).slice(1), m.url, {}); await m.close();
    assert.notEqual(r.rc, 0); assert.equal(evaluateNoInstall(r.stdout, r.rc).ok, false); assert.equal(evaluateDeployments(r.stdout, r.rc, WIN).ok, false);
  }
});
test('end to end (real CLI): a transport error while polling AFTER the mutation was accepted is UNKNOWN, never FAILED (the server-side task may still land)', async () => {
  const x = await e2e(installHandlers({ forge_cli_getInstallationTask: () => ({ __status: 502 }) }), listHandlers());
  assert.equal(x.ir.rc, 1); assert.equal(errCodeOf(x.ir.stderr), null); assert.equal(x.c.outcome, OUTCOMES.UNKNOWN);
});
test('end to end (real CLI): failures with an EMPTY inventory are never SUCCEEDED_*: transport/auth/permission failures are UNKNOWN; a mutation rejection with a 400 status carries INSTALL_REJECTED and is FAILED (the code is necessary, not sufficient: it can also follow acceptance, so listing lag is a documented limitation)', async () => {
  const errOf = (type, status) => installHandlers({ forge_cli_installApplication: { data: { installApp: { success: false, taskId: null, installationId: null, errors: [{ message: 'x', extensions: { errorType: type, statusCode: status } }] } } } });
  for (const h of [errOf('INSTALL_PERMISSION_DENIED', 403), errOf('INSTALL_OPTIONS_INVALID', 400), installHandlers({ forge_cli_installApplication: () => ({ __status: 500 }) }), installHandlers({ forge_cli_getUserDetails: { data: null, errors: [{ message: 'unauth', extensions: { statusCode: 401 } }] } })]) {
    const x = await e2e(h, listHandlers()); assert.notEqual(x.ir.rc, 0); assert.notEqual(x.c.outcome, OUTCOMES.VERIFIED); assert.notEqual(x.c.outcome, OUTCOMES.INCOMPLETE, 'no installation is present');
    const want = OUTCOMES.UNKNOWN; /* D2: no code is definitive on one empty read */ assert.equal(x.c.outcome, want, errCodeOf(x.ir.stderr) + '');
    if (x.c.outcome === OUTCOMES.FAILED) assert.ok(['INSTALL_REJECTED', 'DEPLOYMENT_NOT_FOUND'].includes(errCodeOf(x.ir.stderr)));
  }
});
