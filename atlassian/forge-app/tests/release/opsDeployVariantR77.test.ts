/**
 * OPS-DEPLOY overlay variant (R77, non-production): the cross-environment deployment journey is wired ONLY in a staged variant tree. Proves: the shipped manifest, shell wiring and bundle inputs are byte-identical before and after a
 * build; the variant manifest adds only the documented write scopes and no scheduledTrigger, function or external block; the staged wiring supplies deps.opsDeploy and nothing else; the source view and trust are default-deny
 * (no source tenant or trust policy = no source = every plan refused); production and the shipped app id are refused. A hosted deployment of this variant is NOT proven here.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { sha256, manifestDelta } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build } from '../../tools/variants/build_variant.mjs';
import { resolveDeploySource, resolveDeploySourcePolicy, DEPLOY_SOURCE_TENANT_ENV, DEPLOY_SOURCE_POLICY_ENV } from '../../variants/ops-deploy/deploySource';
import { deployWorld, GRANT_MAPPING } from '../support/r77/deployWorld.mts';
import { createJiraConfigRestoreAdapter } from '../../variants/write-config-restore/jiraConfigRestorePort';
import { SyntheticJira } from '../support/r77/syntheticJira.mts';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const APPID = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444';
const mkDist = () => { const d = mkdtempSync(join(tmpdir(), 'ft-dist-')); writeFileSync(join(d, 'index.html'), '<html></html>'); writeFileSync(join(d, 'app.js'), 'x'); return d; };
const run = (o: Record<string, unknown> = {}) => { const out = mkdtempSync(join(tmpdir(), 'ft-vb-')); return { out, r: build({ variant: 'ops-deploy', env: 'staging', appId: APPID, out, distDir: mkDist(), git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {}, ...o }) }; };
const sha = (r: string) => sha256(readFileSync(join(APP, r)));
const SNAP = { get: async () => ({ status: 'NOT_FOUND' as const }), getPayload: async () => ({ status: 'NOT_FOUND' as const }) };

describe('ops-deploy variant: staged wiring, manifest delta, shipped files untouched', () => {
  it('is registered as a wired variant over the restore adapter and the deploy source module; its doc exists', () => {
    const v = registry.variants['ops-deploy']; expect(v.overlay).toBe('variants/ops-deploy/overlay.json'); expect(v.adapters).toContain('variants/ops-deploy/deploySource.ts'); expect(existsSync(join(APP, v.doc))).toBe(true); expect(registry.allowedEnvironments).not.toContain('production');
  });
  it('a build leaves every shipped shell file and the shipped manifest byte-identical, and the staged tree differs only by deps.ts (+ the kept original)', () => {
    const SHELL = ['src/infra/enterprise/deps.ts', 'src/enterprise/scheduled.ts', 'src/infra/enterprise/forgeRuntime.ts', 'src/gadget-resolver.ts', 'manifest.yml']; const before = SHELL.map(sha);
    const { out, r } = run(); expect(r.ok, JSON.stringify(r)).toBe(true); expect(SHELL.map(sha)).toEqual(before); expect(r.record).toMatchObject({ variant: 'ops-deploy', wires: ['deps.opsDeploy', 'deps.opsDeployImport'], nonProduction: true, deployed: false, signed: false, adaptersWired: true });
    expect(r.record.overlay.map((o: any) => o.target)).toEqual(['src/infra/enterprise/deps.ts']);
    const deps = readFileSync(join(out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(deps).toMatch(/opsDeploy:/); expect(deps).toMatch(/opsDeployImport: \{ store: imports/); expect(deps).not.toMatch(/opsRestore|opsAccess|opsRecert|opsJourney|writeRestore/); expect(deps).toMatch(/WRITE_CAPABILITY_TARGET_CHANGE/); expect(deps).toMatch(/resolveDeploySource/); expect(deps).toMatch(/allowWrites: \(\) => sw\.enabled\(\)/); expect(deps).toMatch(/restoreAccessPolicyProvider/);
    expect(readFileSync(join(out, 'app/src/infra/enterprise/deps.base.ts'), 'utf8')).toBe(readFileSync(join(APP, 'src/infra/enterprise/deps.ts'), 'utf8'));
  });
  it('the staged manifest adds ONLY lines to the shipped one (no scheduledTrigger, function, consumer, external or classic scope); the write scopes are exactly the documented set', () => {
    const { out, r } = run(); const staged = readFileSync(join(out, 'app/manifest.yml'), 'utf8'); expect(manifestDelta(shipped, staged.replace(APPID.split('/')[1], '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc'))).toMatchObject({ ok: true });
    const added = (r.record.manifestAddedLines as string[]).join('\n'); expect(added).toMatch(/write:permission:jira/); expect(added).toMatch(/write:project-role:jira/); expect(added).not.toMatch(/scheduledTrigger|function:|consumer:|external|fetch|delete:|manage:|write:(?!field|permission|project-role)/);
    const count = (m: string, re: RegExp) => (m.match(re) ?? []).length; expect(count(staged, /^\s+scheduledTrigger:/gm)).toBe(count(shipped, /^\s+scheduledTrigger:/gm)); expect(count(staged, /^\s+- key: /gm)).toBe(count(shipped, /^\s+- key: /gm));
  });
  it('production, a production environment variable and the shipped app id are refused before anything is written', () => {
    const p = run({ env: 'production' }); expect(p.r.ok).toBe(false); expect(p.r.refused).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(readdirSync(p.out)).toEqual([]);
    const a = run({ appId: `ari:cloud:ecosystem::app/${registry.refuse.appIds[0]}` }); expect(a.r.refused).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED'); expect(readdirSync(a.out)).toEqual([]);
  });
  it('the build is deterministic: two builds give the same id', () => { const a = run(); const b = run(); expect(a.r.record.buildId).toBe(b.r.record.buildId); });
});

describe('ops-deploy variant: the source view and trust are default-deny', () => {
  it('no source tenant, an invalid one, or no trust policy: no source / no trusted fingerprint (every plan is refused downstream)', () => {
    expect(resolveDeploySource({}, SNAP)).toBeUndefined(); for (const t of ['', 'x', 'bad tenant!', 'a'.repeat(101), '../x']) expect(resolveDeploySource({ [DEPLOY_SOURCE_TENANT_ENV]: t }, SNAP), t).toBeUndefined();
    const s = resolveDeploySource({ [DEPLOY_SOURCE_TENANT_ENV]: 'tenant-A' }, SNAP)!; expect(s.tenantId).toBe('tenant-A'); expect(s.snapshotPolicy).toEqual({ trustedFingerprints: [], keyHistory: [], environment: 'staging' });
    for (const bad of ['{', '[]', '{"trustedFingerprints":"x","keyHistory":[]}', JSON.stringify({ trustedFingerprints: new Array(21).fill('a'), keyHistory: [] })]) expect(resolveDeploySourcePolicy({ [DEPLOY_SOURCE_POLICY_ENV]: bad }).trustedFingerprints, bad).toEqual([]);
    expect(resolveDeploySourcePolicy({ [DEPLOY_SOURCE_POLICY_ENV]: JSON.stringify({ trustedFingerprints: ['fp1'], keyHistory: [] }) })).toEqual({ trustedFingerprints: ['fp1'], keyHistory: [], environment: 'staging' });
  });
  it('without a configured source the journey refuses every proposal and sends nothing (SOURCE_VIEW_UNAVAILABLE)', async () => {
    const w = deployWorld({ noSource: true }); const p = await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() }); expect(p.ok).toBe(false); expect(p.code).toBe('SOURCE_VIEW_UNAVAILABLE'); expect(w.jira.posts).toHaveLength(0);
  });
  it('the target adapter can only ADD one grant or one group actor: removal paths exist only to answer FORBIDDEN and send nothing; a closed or unreadable switch sends nothing', async () => {
    const jira = new SyntheticJira().addScheme('20000'); jira.groups.add('prod-group'); const mk = (allow: () => Promise<boolean>) => createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => 0, allowWrites: allow });
    const closed = mk(async () => false); const r = await closed.permissions.addGrant('20000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'prod-group' } }, 'k1'); expect(r.status).toBe('FORBIDDEN'); expect(jira.posts).toHaveLength(0);
    const broken = mk(async () => { throw new Error('unreadable'); }); expect((await broken.permissions.addGrant('20000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'prod-group' } }, 'k2')).status).toBe('FORBIDDEN'); expect(jira.posts).toHaveLength(0);
  });
});
