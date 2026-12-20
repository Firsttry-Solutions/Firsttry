/**
 * Hosted-staging acceptance HARNESS (tools/variants/acceptance). Unit-tested against fakes ONLY: the harness has not been run against any hosted install and these tests prove no hosted behaviour. They prove: dry by default,
 * production and mismatched inputs refused, read-only command allow-list, token never recorded, evidence never above HOSTED_INSTRUMENTED, manual steps never auto-passed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { acceptanceRefusals, runAcceptance, scenariosFor, cliAllowed, CLASS_EXECUTED, CLASS_DRY } from '../../tools/variants/acceptance/acceptance_lib.mjs';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
const APPID = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444'; const SITE = 'https://synthetic-test.atlassian.net'; const SENTINEL = 'NOT-A-REAL-CREDENTIAL';
const WIRED = Object.keys(registry.variants).filter((v) => registry.variants[v].overlay);
const buildOf = (variant: string, over: Record<string, unknown> = {}) => ({ variant, outputAppId: APPID, environment: 'staging', nonProduction: true, deployed: false, signed: false, buildId: 'b'.repeat(32), sourceSha: 'c'.repeat(40), wires: [], ...over });
const penv = { FORGE_API_TOKEN: SENTINEL, FORGE_EMAIL: 'owner@example.invalid' };
const mkPorts = (answer: (argv: string[]) => { status: number; stdout: string } = (a) => ({ status: 0, stdout: `ok ${APPID.split('/')[1]} ENTERPRISE_ALERT_EGRESS ENTERPRISE_WRITE_RESTORE_FIELD ENTERPRISE_WRITE_TRASH_FIELD ENTERPRISE_WRITE_CONFIG_RESTORE ENTERPRISE_WRITE_ACCESS_REMOVAL ENTERPRISE_WRITE_TARGET_CHANGE ENTERPRISE_WRITE_CREATE_TASK ENTERPRISE_OPS_LICENCE FT_S0_PROBE FT_S0_SYNTHETIC_SITE FT_S0_INSTALLATION FT_S0_SUBJECTS ${a.join(' ')}`.replace(/--since|logs/g, '') })) => {
  const calls: { kind: string; arg: unknown }[] = [];
  return { calls, exec: async (argv: string[], childEnv: Record<string, string>) => { calls.push({ kind: 'exec', arg: { argv, childEnv } }); return answer(argv); }, http: async (m: string, url: string) => { calls.push({ kind: 'http', arg: { m, url } }); return { status: 200, text: '{"deploymentType":"Cloud"}' }; } };
};
const base = (variant: string, over: Record<string, unknown> = {}) => ({ registry, variant, env: 'staging', appId: APPID, site: SITE, build: buildOf(variant), processEnv: penv, ports: mkPorts(), ...over });

describe('refusals (production, mismatch, missing credentials)', () => {
  it('allows a staging variant with a matching build record (dry needs no token)', () => { expect(acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: APPID, build: buildOf('ops-journey') })).toEqual([]); });
  it('refuses production, unnamed and unknown environments and production env vars', () => {
    const b = (o: object) => acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: APPID, build: buildOf('ops-journey'), ...o });
    expect(b({ env: 'production' })).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(b({ env: undefined })).toContain('ENVIRONMENT_NOT_NAMED'); expect(b({ env: 'prod' })).toContain('ENVIRONMENT_NOT_ALLOWED');
    for (const k of ['FORGE_ENVIRONMENT', 'FT_ENV', 'NODE_ENV', 'FT_RELEASE_MODE']) expect(b({ processEnv: { [k]: 'Production' } }).join()).toContain(`PRODUCTION_ENV_VAR_REFUSED:${k}`);
  });
  it('refuses every shipped / production app id and malformed ids, even when the build record names them', () => {
    for (const id of registry.refuse.appIds) { const a = `ari:cloud:ecosystem::app/${id}`; expect(acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: a, build: buildOf('ops-journey', { outputAppId: a }) })).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED'); }
    expect(acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: 'app/1', build: buildOf('ops-journey') })).toContain('APP_ID_MISSING_OR_MALFORMED');
  });
  it('requires a build record of the SAME variant, app id and environment, marked non-production and not deployed by the build', () => {
    const r = (o: object) => acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: APPID, build: buildOf('ops-journey', o) });
    expect(r({ variant: 'ops-restore' })).toContain('BUILD_VARIANT_MISMATCH'); expect(r({ outputAppId: 'ari:cloud:ecosystem::app/bbbbbbbb-1111-2222-3333-444444444444' })).toContain('BUILD_APP_ID_MISMATCH'); expect(r({ environment: 'development' })).toContain('BUILD_ENVIRONMENT_MISMATCH');
    expect(r({ nonProduction: false })).toContain('BUILD_NOT_MARKED_NON_PRODUCTION'); expect(r({ deployed: true })).toContain('BUILD_RECORD_STATE_UNEXPECTED'); expect(acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: APPID, build: undefined })).toContain('VARIANT_BUILD_RECORD_MISSING');
  });
  it('executing needs the token, the e-mail, an atlassian.net https site and an explicit synthetic-site confirmation', () => {
    const e = (o: object) => acceptanceRefusals({ registry, variant: 'ops-journey', env: 'staging', appId: APPID, build: buildOf('ops-journey'), execute: true, ...o });
    expect(e({})).toEqual(expect.arrayContaining(['FORGE_API_TOKEN_MISSING', 'FORGE_EMAIL_MISSING', 'SITE_REQUIRED_TO_EXECUTE', 'SYNTHETIC_SITE_CONFIRMATION_REQUIRED']));
    for (const bad of ['http://x.atlassian.net', 'https://example.com', 'https://x.atlassian.net.evil.com', 'https://evil.com/x.atlassian.net']) expect(e({ site: bad, processEnv: penv, confirmSyntheticSite: true })).toContain('SITE_NOT_AN_ATLASSIAN_CLOUD_HTTPS_HOST');
    expect(e({ site: SITE, processEnv: penv, confirmSyntheticSite: true })).toEqual([]);
  });
});

describe('dry by default', () => {
  it.each(WIRED)('%s: no command and no HTTP request is made without --execute; the plan is emitted as NOT_EXECUTED_DRY_RUN', async (v) => {
    const ports = mkPorts(); const r = await runAcceptance(base(v, { ports, processEnv: {}, site: undefined }));
    expect(r.ok).toBe(true); expect(ports.calls).toEqual([]); expect(r.evidence.evidenceClass).toBe(CLASS_DRY); expect(r.evidence.executed).toBe(false);
    expect(r.evidence.steps.every((s: any) => ['NOT_EXECUTED_DRY_RUN', 'MANUAL_PENDING'].includes(s.status))).toBe(true);
  });
  it('a refused run executes nothing and says so', async () => { const ports = mkPorts(); const r = await runAcceptance(base('ops-journey', { ports, env: 'production', execute: true })); expect(r.ok).toBe(false); expect(ports.calls).toEqual([]); expect(r.evidence.steps).toEqual([]); expect(r.refused).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); });
});

describe('executed runs (against fakes)', () => {
  const ex = { execute: true, confirmSyntheticSite: true };
  it.each(WIRED)('%s: read-only steps run with allow-listed commands only; evidence is HOSTED_INSTRUMENTED, the token is never in arguments or evidence, manual steps stay pending', async (v) => {
    const ports = mkPorts(); const r = await runAcceptance(base(v, { ...ex, ports }));
    expect(r.ok, JSON.stringify(r.evidence.steps.filter((s: any) => s.status.startsWith('OBSERVED_UNEXP')))).toBe(true); expect(r.evidence.evidenceClass).toBe(CLASS_EXECUTED);
    const execs = ports.calls.filter((c) => c.kind === 'exec').map((c: any) => c.arg); expect(execs.length).toBeGreaterThan(0);
    for (const e of execs) { expect(cliAllowed(e.argv), e.argv.join(' ')).toBe(true); expect(e.argv.join(' ')).not.toContain(SENTINEL); expect(Object.keys(e.childEnv).sort()).toEqual(['FORGE_API_TOKEN', 'FORGE_EMAIL']); }
    expect(ports.calls.filter((c) => c.kind === 'http').every((c: any) => c.arg.m === 'GET' && c.arg.url.startsWith(SITE))).toBe(true);
    expect(JSON.stringify(r.evidence)).not.toContain(SENTINEL); expect(JSON.stringify(r.evidence)).not.toContain('owner@example.invalid'); expect(r.evidence.tokenPresent).toBe(true);
    expect(r.evidence.steps.filter((s: any) => s.kind === 'manual').every((s: any) => s.status === 'MANUAL_PENDING')).toBe(true); expect(r.evidence.summary.manualPending).toBeGreaterThan(0);
    for (const s of r.evidence.steps.filter((x: any) => x.kind !== 'manual')) { expect(s.outputSha256).toMatch(/^[0-9a-f]{64}$/); expect(s).not.toHaveProperty('output'); expect(s).not.toHaveProperty('stdout'); }
  });
  it('an unexpected observation, a failing command, a forbidden marker in the logs and a thrown error each fail the run (nothing is hidden)', async () => {
    const mk = (answer: (a: string[]) => { status: number; stdout: string }) => runAcceptance(base('ops-journey', { ...ex, ports: mkPorts(answer) }));
    expect((await mk(() => ({ status: 1, stdout: '' }))).ok).toBe(false);
    const logsBad = await mk((a) => ({ status: 0, stdout: a[1] === 'logs' ? 'x WRITE_APPLIED y' : `${APPID.split('/')[1]} ENTERPRISE_WRITE_TRASH_FIELD` })); expect(logsBad.ok).toBe(false); expect(logsBad.evidence.steps.find((s: any) => s.id === 'V-T2.logs').forbiddenSeen).toBe(1);
    const threw = await runAcceptance(base('ops-journey', { ...ex, ports: { ...mkPorts(), exec: async () => { throw new Error(`boom ${SENTINEL}`); } } })); expect(threw.ok).toBe(false); expect(JSON.stringify(threw.evidence)).not.toContain(SENTINEL);
  });
  it('token text in command output is redacted before it is digested and never recorded', async () => {
    const r = await runAcceptance(base('ops-journey', { ...ex, ports: mkPorts((a) => ({ status: 0, stdout: `${APPID.split('/')[1]} ENTERPRISE_WRITE_TRASH_FIELD ${SENTINEL} ${a[1]}` })) })); expect(JSON.stringify(r.evidence)).not.toContain(SENTINEL);
  });
  it('operator attestation is recorded as OPERATOR_ATTESTED, never as a harness pass; an attested FAIL fails the run', async () => {
    const r = await runAcceptance(base('alerting-egress', { ...ex, attest: { A1: 'PASS', A2: 'FAIL', 'V-T0': 'MAYBE' } })); const s = (id: string) => r.evidence.steps.find((x: any) => x.id === id);
    expect(s('A1')).toMatchObject({ status: 'OPERATOR_ATTESTED', attestedOutcome: 'PASS' }); expect(s('A2')).toMatchObject({ status: 'OPERATOR_ATTESTED', attestedOutcome: 'FAIL' }); expect(s('V-T0').status).toBe('MANUAL_PENDING'); expect(r.ok).toBe(false);
  });
});

describe('command and claim discipline', () => {
  it('only read-only forge verbs pass the allow-list; deploy, install, uninstall, variables set, delete, tunnel and anything else are refused', () => {
    for (const ok of [['forge', 'lint'], ['forge', 'install', 'list', '-e', 'staging'], ['forge', 'variables', 'list', '-e', 'staging'], ['forge', 'logs', '-e', 'staging', '--since', '15m']]) expect(cliAllowed(ok), ok.join(' ')).toBe(true);
    for (const bad of [['forge', 'deploy'], ['forge', 'install'], ['forge', 'install', '-e', 'staging'], ['forge', 'uninstall'], ['forge', 'variables', 'set', 'A', 'B'], ['forge', 'variables', 'unset', 'A'], ['forge', 'delete'], ['forge', 'tunnel'], ['forge', 'login'], ['sh', '-c', 'forge deploy'], ['forge', 'logs', 'delete'], [], 'forge deploy', ['forge', 'lint', 5]]) expect(cliAllowed(bad as any), JSON.stringify(bad)).toBe(false);
  });
  it('every wired variant has the V-T scenarios and its own scenarios; every command step in every scenario is allow-listed; no step writes', () => {
    for (const v of WIRED) {
      const steps = scenariosFor({ variant: v, env: 'staging', appId: APPID }); const ids = steps.map((s: any) => s.id); for (const id of ['V-T0', 'V-T1.install', 'V-T1.consent', 'V-T2.site', 'V-T2.logs', 'V-T2.baseline', 'V-T3.uninstall', 'F.flags']) expect(ids, v).toContain(id);
      expect(steps.length, v).toBeGreaterThan(8); for (const s of steps.filter((x: any) => x.kind === 'cli')) expect(cliAllowed(s.argv), `${v} ${s.id}`).toBe(true); for (const s of steps.filter((x: any) => x.kind === 'http')) expect(s.method).toBe('GET');
    }
  });
  it('the harness sources make no hosted-proof claim and contain no deploy / install / uninstall / webhook-delivery call; evidence classes are only the instrumented and not-executed ones', () => {
    const src = ['acceptance_lib.mjs', 'run_acceptance.mjs'].map((f) => readFileSync(join(APP, 'tools/variants/acceptance', f), 'utf8')); const code = src.map((t) => t.replace(/^\s*\/\/.*$/gm, '')).join('\n');
    expect(code).not.toMatch(/HOSTED_PROVEN|HOSTED_VERIFIED|RELEASE_READY|PRODUCTION_APPROVED/); expect(code).not.toMatch(/['"]deploy['"]|['"]uninstall['"]|hooks\.slack\.com\/services|npm publish|-X\s*POST|method:\s*['"](POST|PUT|PATCH|DELETE)['"]/);
    expect([CLASS_EXECUTED, CLASS_DRY]).toEqual(['HOSTED_INSTRUMENTED', 'NOT_EXECUTED_DRY_RUN']);
  });
});
