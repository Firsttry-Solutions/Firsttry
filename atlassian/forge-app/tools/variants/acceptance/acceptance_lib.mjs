// Hosted-staging acceptance HARNESS for non-production variant installs (library: pure except through the injected ports). WRITTEN AND UNIT-TESTED AGAINST FAKES ONLY; it has not been run against any hosted install.
// Rules enforced in code, not by convention:
//   * DRY by default: nothing is executed unless `execute: true` (CLI: --execute). A dry run emits the plan with evidenceClass NOT_EXECUTED_DRY_RUN.
//   * Non-production only: environment must be development or staging; the app id must be the id recorded in a VARIANT_BUILD.json of the SAME variant and must not be a shipped / production id; the variant build must be nonProduction, not deployed by the build.
//   * Read-only commands only: an allow-list of CLI verbs (lint, install list, variables list, logs); every other verb (deploy, install, uninstall, variables set, delete ...) is refused. HTTP is GET-only to an https *.atlassian.net site.
//   * The Forge token is read from the process environment (FORGE_API_TOKEN) and handed only to the child process environment; it is never put in arguments, evidence or logs. Step output is recorded as a digest and a length, not as text.
//   * Evidence class is HOSTED_INSTRUMENTED at most: observations made by instrumentation on one install. This module has no code path that claims hosted proof, release readiness or customer behaviour; MANUAL steps are never marked passed by the harness
//     (an operator attestation is recorded as OPERATOR_ATTESTED, still not proof).
import { createHash } from 'node:crypto';

export const EVIDENCE_SCHEMA = 'firsttry.hosted_acceptance_evidence/1';
export const CLASS_EXECUTED = 'HOSTED_INSTRUMENTED'; export const CLASS_DRY = 'NOT_EXECUTED_DRY_RUN';
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
const ARI = /^ari:cloud:ecosystem::app\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const SITE = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net\/?$/;
/** The only CLI invocations a step may run: [binary, ...argument prefix]. Anything else is refused before it can run. */
export const CLI_ALLOW = Object.freeze([['forge', 'lint'], ['forge', 'install', 'list'], ['forge', 'variables', 'list'], ['forge', 'logs']]);
const FORBIDDEN_WORD = /^(deploy|install|uninstall|delete|remove|set|unset|create|register|publish|tunnel|login|logout|webtrigger)$/i;
export const cliAllowed = (argv) => Array.isArray(argv) && argv.every((a) => typeof a === 'string') && CLI_ALLOW.some((p) => p.every((x, i) => argv[i] === x))
  && !argv.slice(1).some((a, i) => FORBIDDEN_WORD.test(a) && !(CLI_ALLOW.some((p) => p[i + 1] === a)));   // a forbidden verb is only legal where the allow-list itself puts it (`install list`)

/** Refusal codes (empty = may proceed). `build` is the parsed VARIANT_BUILD.json of the staged variant. */
export function acceptanceRefusals({ registry, variant, env, appId, site, build, processEnv = {}, execute = false, confirmSyntheticSite = false }) {
  const out = [];
  if (!registry.variants[variant]) out.push('UNKNOWN_VARIANT');
  if (!env) out.push('ENVIRONMENT_NOT_NAMED'); else if (registry.refuse.environments.includes(env)) out.push('PRODUCTION_ENVIRONMENT_REFUSED'); else if (!registry.allowedEnvironments.includes(env)) out.push('ENVIRONMENT_NOT_ALLOWED');
  for (const k of ['FORGE_ENVIRONMENT', 'FT_ENV', 'FT_ENVIRONMENT', 'NODE_ENV', 'FT_RELEASE_MODE']) if (String(processEnv[k] ?? '').toLowerCase() === 'production') out.push(`PRODUCTION_ENV_VAR_REFUSED:${k}`);
  const m = ARI.exec(String(appId ?? ''));
  if (!m) out.push('APP_ID_MISSING_OR_MALFORMED'); else if (registry.refuse.appIds.includes(m[1])) out.push('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
  if (!build || typeof build !== 'object') out.push('VARIANT_BUILD_RECORD_MISSING');
  else {
    if (build.variant !== variant) out.push('BUILD_VARIANT_MISMATCH'); if (build.outputAppId !== appId) out.push('BUILD_APP_ID_MISMATCH'); if (build.environment !== env) out.push('BUILD_ENVIRONMENT_MISMATCH');
    if (build.nonProduction !== true) out.push('BUILD_NOT_MARKED_NON_PRODUCTION'); if (build.deployed !== false || build.signed !== false) out.push('BUILD_RECORD_STATE_UNEXPECTED');
  }
  if (site !== undefined && !SITE.test(site)) out.push('SITE_NOT_AN_ATLASSIAN_CLOUD_HTTPS_HOST');
  if (execute) {
    if (!processEnv.FORGE_API_TOKEN) out.push('FORGE_API_TOKEN_MISSING'); if (!processEnv.FORGE_EMAIL) out.push('FORGE_EMAIL_MISSING');
    if (!site) out.push('SITE_REQUIRED_TO_EXECUTE'); if (!confirmSyntheticSite) out.push('SYNTHETIC_SITE_CONFIRMATION_REQUIRED');
  }
  return [...new Set(out)];
}

/** Steps. kind: 'cli' (argv from CLI_ALLOW; `expect.contains` / `expect.absent` are checked on the output without recording it), 'http' (GET only), 'manual' (instruction for the operator; never auto-passed). */
const cli = (id, title, argv, expect = {}) => ({ id, title, kind: 'cli', argv, expect });
const http = (id, title, path, expect = {}) => ({ id, title, kind: 'http', method: 'GET', path, expect });
const manual = (id, title, instruction) => ({ id, title, kind: 'manual', instruction });
export function scenariosFor({ variant, env, appId }) {
  const uuid = appId.split('/')[1];
  const flagOf = { 's0-scope-probe': 'FT_S0_PROBE', 's0-scope-probe-baseline': 'FT_S0_PROBE', 'alerting-egress': 'ENTERPRISE_ALERT_EGRESS', 'write-restore-field': 'ENTERPRISE_WRITE_RESTORE_FIELD', 'write-create-task': 'ENTERPRISE_WRITE_CREATE_TASK', 'write-create-task-min': 'ENTERPRISE_WRITE_CREATE_TASK', 'ops-journey': 'ENTERPRISE_WRITE_TRASH_FIELD', 'ops-restore': 'ENTERPRISE_WRITE_CONFIG_RESTORE', 'ops-deploy': 'ENTERPRISE_WRITE_TARGET_CHANGE', 'ops-access-removal': 'ENTERPRISE_WRITE_ACCESS_REMOVAL', 'ops-composed': 'ENTERPRISE_WRITE_TRASH_FIELD', 'ops-licence': 'ENTERPRISE_OPS_LICENCE', 'ops-recert': 'ENTERPRISE_WRITE_ACCESS_REMOVAL' }[variant];
  const flagsAll = variant === 's0-scope-probe' || variant === 's0-scope-probe-baseline' ? ['FT_S0_PROBE', 'FT_S0_SYNTHETIC_SITE', 'FT_S0_INSTALLATION', 'FT_S0_SUBJECTS'] : variant === 'ops-composed' ? ['ENTERPRISE_WRITE_TRASH_FIELD', 'ENTERPRISE_WRITE_CONFIG_RESTORE', 'ENTERPRISE_WRITE_ACCESS_REMOVAL', 'ENTERPRISE_WRITE_TARGET_CHANGE'] : [flagOf];
  const base = [
    manual('V-T0', 'Preflight: forge lint of the staged manifest (run by the coordinator or owner; this harness never claims it)', 'Run `forge lint` in the staged app directory with the variant app id; record zero errors. Not run by this harness.'),
    cli('V-T1.install', 'Installation list shows the variant app id on the synthetic site', ['forge', 'install', 'list', '-e', env], { contains: [uuid] }),
    manual('V-T1.consent', 'Consent screen lists exactly the added scopes or external host', 'Install on the synthetic site (owner action) and compare the consent screen with the added lines in VARIANT_BUILD.json manifestAddedLines.'),
    http('V-T2.site', 'The test site answers as a Jira Cloud site (GET /rest/api/3/serverInfo)', '/rest/api/3/serverInfo', { contains: ['"deploymentType":"Cloud"'] }),
    cli('V-T2.logs', 'No write or outbound marker in recent logs before any feature is enabled', ['forge', 'logs', '-e', env, '--since', '15m'], { absent: ['WRITE_APPLIED', 'ALERT_DELIVERED', 'hooks.slack.com'] }),
    manual('V-T2.baseline', 'Shipped read-only journey gives identical results', 'Run collection, dashboard, export and delete preview on synthetic data; compare with the shipped build on the same data.'),
    manual('V-T3.uninstall', 'Uninstall removes storage and secrets', 'Uninstall (owner action); list storage and secrets; expect none left.'),
  ];
  const flag = flagOf ? [cli('F.flags', `Feature flag ${flagOf} is set in this environment only as intended (name listed; value is NOT recorded)`, ['forge', 'variables', 'list', '-e', env], { contains: flagsAll })] : [];
  const specific = {
    's0-scope-probe': [manual('S0.0', 'Invocation path: open the variant\'s own Configure page "FirstTry S0 probe console (non-production)" as a site administrator: Jira settings > Apps > Manage apps > the app > Configure (there is no sidebar entry; the shipped "FirstTry Evidence" administrator page is unchanged)', 'This page is the ONLY caller of ft_s0Probe_v1 (a static Custom UI page in the variant manifest; no web trigger, no endpoint). Confirm the answer shows binding.label (baseline or expanded, from the generated build configuration), environmentType DEVELOPMENT or STAGING, and no id. With FT_S0_PROBE unset the page must answer S0_NOT_ENABLED.'), manual('S0.1', 'Run every allow-listed probe as asApp and as asUser on the SAME synthetic fixtures (pageSize 1 or 2), then the same sequence on the other build', 'Keep only the sanitised result. Run the identical sequence on BOTH s0-scope-probe-baseline and s0-scope-probe against the same site and fixtures, then compare with compareBuilds / comparePrincipals (provenance digests must match). HTTP 200 alone is not evidence: record completeness, integrity and the verdict against expected membership aliases and Permission Helper booleans.'), manual('S0.2', 'Other-user effective access', 'permissions-check for executing, admin2, ordinary and contractor against the fixture projects (direct, group, role and project-lead grants); expectations are booleans recorded from the Permission Helper before the run.'), manual('S0.3', 'Negative controls on the real site', 'pageSize 1 on a group with at least 3 members and an expected set missing one member: expect MISMATCH; an expected set with an extra alias: MISMATCH; unset FT_S0_INSTALLATION: expect S0_INSTALLATION_NOT_AUTHORISED and no Jira request')],
    's0-scope-probe-baseline': [manual('S0.0', 'Invocation path: open the variant\'s own Configure page "FirstTry S0 probe console (non-production)" as a site administrator: Jira settings > Apps > Manage apps > the app > Configure (there is no sidebar entry; the shipped "FirstTry Evidence" administrator page is unchanged)', 'This page is the ONLY caller of ft_s0Probe_v1 (a static Custom UI page in the variant manifest; no web trigger, no endpoint). Confirm the answer shows binding.label (baseline or expanded, from the generated build configuration), environmentType DEVELOPMENT or STAGING, and no id. With FT_S0_PROBE unset the page must answer S0_NOT_ENABLED.'), manual('S0.1', 'Run every allow-listed probe as asApp and as asUser on the SAME synthetic fixtures (pageSize 1 or 2), then the same sequence on the other build', 'Keep only the sanitised result. Run the identical sequence on BOTH s0-scope-probe-baseline and s0-scope-probe against the same site and fixtures, then compare with compareBuilds / comparePrincipals (provenance digests must match). HTTP 200 alone is not evidence: record completeness, integrity and the verdict against expected membership aliases and Permission Helper booleans.'), manual('S0.2', 'Other-user effective access', 'permissions-check for executing, admin2, ordinary and contractor against the fixture projects (direct, group, role and project-lead grants); expectations are booleans recorded from the Permission Helper before the run.'), manual('S0.3', 'Negative controls on the real site', 'pageSize 1 on a group with at least 3 members and an expected set missing one member: expect MISMATCH; an expected set with an extra alias: MISMATCH; unset FT_S0_INSTALLATION: expect S0_INSTALLATION_NOT_AUTHORISED and no Jira request')],
    'alerting-egress': [manual('A1', 'Save a destination as an administrator', 'Expect masked host only, secret present, no URL in any log.'), manual('A2', 'Raise an alert', 'Expect exactly one counts-and-ids message at the test webhook; no names, e-mail or issue text.'), manual('A3', 'Non-administrator refused', 'Expect refusal.'), manual('A4', 'Internal-address destination refused', 'Expect refusal and no request.'), manual('A5', '429 and 500 from the webhook', 'Expect bounded retry then dead letter; pump status reports the failure.'), manual('A6', 'Remove the destination', 'Expect secret, config, queue and dead letters gone.')],
    'write-restore-field': [manual('W1', 'Restore a synthetic field after typed confirmation', 'Expect one governed change record and the field changed. Switch the installation kill switch on first.'), manual('W2', 'Replay the same request', 'Expect no second write.'), manual('W3', 'Non-administrator refused before any write', 'Expect refusal.')],
    'write-create-task': [manual('T1', 'Propose one task for a synthetic finding, approve with a DIFFERENT administrator, dry run, then execute with typed confirmation', 'Expect exactly one issue carrying the marker label, a read-back, and a COMPLETED change record. Switch the installation kill switch on first.'), manual('T2', 'Replay the same request and re-propose the same finding', 'Expect no second issue (ALREADY_EXISTS / replay).'), manual('T3', 'Unreadable marker search', 'Expect execution refused and no issue created; an ambiguous create result ends as UNKNOWN_OUTCOME and only reconciliation can adopt or reopen.'), manual('T4', 'Link the completed task to the finding through the remediation confirmation', 'Expect a human-confirmed link; the finding is NOT counted as remediated until fresh evidence shows it.')],
    'write-create-task-min': [manual('T1', 'Propose one task for a synthetic finding, approve with a DIFFERENT administrator, dry run, then execute with typed confirmation', 'Expect exactly one issue carrying the marker label, a read-back, and a COMPLETED change record. Switch the installation kill switch on first.'), manual('T2', 'Replay the same request and re-propose the same finding', 'Expect no second issue (ALREADY_EXISTS / replay).'), manual('T3', 'Unreadable marker search', 'Expect execution refused and no issue created; an ambiguous create result ends as UNKNOWN_OUTCOME and only reconciliation can adopt or reopen.'), manual('T4', 'Link the completed task to the finding through the remediation confirmation', 'Expect a human-confirmed link; the finding is NOT counted as remediated until fresh evidence shows it.')],
    'ops-journey': [manual('J1', 'Dry-run trash of a synthetic field through the journey', 'Expect a plan, no change; then a real run with two administrators and confirmation: field trashed, record closed.'), manual('J2', 'Replay', 'Expect no second write.'), manual('J3', 'Kill switch off mid-journey', 'Expect the write refused.')],
    'ops-licence': [manual('L1', 'Read the measured inactive-account report', 'Expect counts only, seat figures UNKNOWN, savings NONE_CLAIMED / NOT_COMPUTED.'), manual('L2', 'Queue the finding, then record the review with a DIFFERENT administrator', 'Expect a review-only recommendation; the proposer cannot record the outcome; nothing changes in Jira (no deactivation, no seat release).'), manual('L3', 'Flag OFF', 'Expect every ft_opsLicence key to answer ENTERPRISE_ADAPTER_NOT_WIRED.')],
    'ops-restore': [manual('R1', 'Restore a missing synthetic field from a signed snapshot', 'Requires FT_SNAPSHOT_POLICY_JSON from the signing-key view; with no policy expect SNAPSHOT refusal (default deny).'), manual('R2', 'Restore a permission grant', 'With the default-deny access policy expect RESTORE_POLICY_DENIES_COMPONENT; widen FT_RESTORE_ACCESS_POLICY_JSON on the TEST install only, then expect two-administrator flow and independent read-back.'), manual('R3', 'Administration permissions stay denied', 'Even when widened, a grant of ADMINISTER / SYSTEM_ADMIN is refused.')],
    'ops-deploy': [manual('D1', 'Deploy one synthetic grant from a mapping', 'Requires FT_DEPLOY_SOURCE_TENANT and FT_DEPLOY_SOURCE_POLICY_JSON; with neither expect SOURCE_VIEW_UNAVAILABLE (default deny). A signed snapshot of ANOTHER site must already be in this installation store: no import path exists yet.'), manual('D2', 'Preview with an unreadable target', 'Expect UNKNOWN and no plan.'), manual('D3', 'Kill switch off', 'Expect the write refused.')],
    'ops-composed': [manual('C1', 'Only ONE capability flag set: the others refuse', 'With only ENTERPRISE_WRITE_ACCESS_REMOVAL set, restore, cleanup and deploy answer DISABLED_BY_DEPLOYMENT and their Enable refuses WRITE_DISABLED; access removal runs its own two-administrator flow.'), manual('C2', 'Per-capability kill switch', 'Enable access removal only: restore and deploy stay SWITCHED_OFF and an approved restore plan is refused KILL_SWITCH_OFF; Disable of access removal does not stop another enabled capability.'), manual('C3', 'Auditor page', 'The auditor global page opens for an auditor and is refused without the auditor flag; it needs no scope.'), manual('C4', 'Consent screen equals the table', 'Compare against the scope table in docs/enterprise/OPS_COMPOSED_R77.md; no external host and no issue, filter or group scope.')],
    'ops-recert': [manual('Q1', 'Recertification without data', 'Before any observation expect RECERT_DATA_UNAVAILABLE and no write.'), manual('Q2', 'Revoke one synthetic group grant through recertification', 'Observe, record REVOKE_REQUESTED as administrator 1, enable the recert switch, propose, approve as administrator 2, typed confirmation, execute; independent read shows it gone; it is PROVEN only after a LATER COMPLETE observation of a new run shows it absent.'), manual('Q3', 'Role-derived group, role member or individual', 'Expect RECOMMENDATION_NOT_EXECUTABLE: a review item, no write.'), manual('Q4', 'Kill switch off', 'Expect the removal refused; the access-removal switch (if present) does not open it.')],
    'ops-access-removal': [manual('X1', 'Remove one synthetic permission grant through the access journey', 'Dry run first; then two administrators and confirmation; independent read shows it gone.'), manual('X2', 'Recertification journey without a data source', 'Expect RECERT_DATA_UNAVAILABLE and no write (the source is not available in this build).'), manual('X3', 'Kill switch off', 'Expect the removal refused.')],
  }[variant] ?? [];
  return [...base, ...flag, ...specific];
}

const redact = (text, secrets) => secrets.filter(Boolean).reduce((t, s) => String(t).split(s).join('[REDACTED]'), String(text));
/**
 * Runs (or, dry, plans) the scenarios. ports: { exec(argv, envForChild) => {status, stdout}, http(method, url, headers) => {status, text} }. `attest` maps manual step id -> 'PASS'|'FAIL' (operator statement, recorded as OPERATOR_ATTESTED).
 * Returns the evidence object; `ok` is false when any executed step failed or the preconditions refused.
 */
export async function runAcceptance({ registry, variant, env, appId, site, build, processEnv = {}, execute = false, confirmSyntheticSite = false, ports = {}, attest = {}, nowIso = () => new Date().toISOString() }) {
  const refused = acceptanceRefusals({ registry, variant, env, appId, site, build, processEnv, execute, confirmSyntheticSite });
  const head = { schema: EVIDENCE_SCHEMA, variant, environment: env, appId, buildId: build?.buildId ?? null, sourceSha: build?.sourceSha ?? null, claims: 'NONE: instrumentation observations only; not hosted proof, not release approval, not customer behaviour', tokenPresent: Boolean(processEnv.FORGE_API_TOKEN) };
  if (refused.length) return { ok: false, refused, evidence: { ...head, evidenceClass: CLASS_DRY, executed: false, refused, steps: [] } };
  const steps = scenariosFor({ variant, env, appId }); const results = []; let failed = 0;
  for (const s of steps) {
    const r = { id: s.id, title: s.title, kind: s.kind };
    if (s.kind === 'manual') { const a = attest[s.id]; r.status = a === 'PASS' || a === 'FAIL' ? 'OPERATOR_ATTESTED' : 'MANUAL_PENDING'; if (a) r.attestedOutcome = a === 'PASS' ? 'PASS' : 'FAIL'; r.instruction = s.instruction; if (a === 'FAIL') failed++; results.push(r); continue; }
    if (!execute) { r.status = 'NOT_EXECUTED_DRY_RUN'; if (s.kind === 'cli') r.argv = s.argv; else r.path = s.path; results.push(r); continue; }
    try {
      let status, text;
      if (s.kind === 'cli') {
        if (!cliAllowed(s.argv)) { r.status = 'REFUSED_COMMAND_NOT_ALLOWED'; failed++; results.push(r); continue; }
        const o = await ports.exec(s.argv, { FORGE_API_TOKEN: processEnv.FORGE_API_TOKEN, FORGE_EMAIL: processEnv.FORGE_EMAIL }); status = o.status; text = o.stdout; r.argv = s.argv; r.exitStatus = status;
      } else {
        const o = await ports.http('GET', `${site.replace(/\/$/, '')}${s.path}`, { Authorization: `Basic ${Buffer.from(`${processEnv.FORGE_EMAIL}:${processEnv.FORGE_API_TOKEN}`).toString('base64')}`, Accept: 'application/json' }); status = o.status; text = o.text; r.path = s.path; r.httpStatus = status;
      }
      text = redact(text, [processEnv.FORGE_API_TOKEN]);
      const missing = (s.expect.contains ?? []).filter((x) => !text.includes(x)); const present = (s.expect.absent ?? []).filter((x) => text.includes(x)); const okStatus = s.kind === 'cli' ? status === 0 : status === 200;
      r.outputSha256 = sha(text); r.outputLength = text.length; r.missingExpected = missing.length; r.forbiddenSeen = present.length;
      r.status = okStatus && !missing.length && !present.length ? 'OBSERVED_AS_EXPECTED' : 'OBSERVED_UNEXPECTED'; if (r.status !== 'OBSERVED_AS_EXPECTED') failed++;
    } catch (e) { r.status = 'STEP_ERROR'; r.error = redact(String(e && e.message ? e.message : e), [processEnv.FORGE_API_TOKEN]).slice(0, 200); failed++; }
    results.push(r);
  }
  const evidence = { ...head, evidenceClass: execute ? CLASS_EXECUTED : CLASS_DRY, executed: execute, generatedAtUtc: nowIso(), summary: { total: results.length, failed, manualPending: results.filter((x) => x.status === 'MANUAL_PENDING').length }, steps: results };
  return { ok: failed === 0, refused: [], evidence };
}
