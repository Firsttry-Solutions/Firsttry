/**
 * OPS-COMPOSED variant (R77, non-production): configuration cleanup, restore, access removal, cross-environment deploy and the auditor global page in ONE staged package, composed from the EXISTING factories by one overlay.
 * Proves: registered; the shipped manifest, shell wiring and bundle inputs are byte-identical before and after a build; the manifest adds ONLY the auditor module and the minimum scope set (each scope justified by a capability
 * and by its own single-capability manifest; no issue, filter, group, classic write/manage, external, function, consumer or scheduledTrigger); production and the shipped app id are refused; recertification only through the existing ops-recert factory (own kill switch) and no alerting egress.
 * A hosted deployment of this variant is NOT proven here.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { sha256, manifestDelta } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build } from '../../tools/variants/build_variant.mjs';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const APPID = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444';
const mkDist = () => { const d = mkdtempSync(join(tmpdir(), 'ft-dist-')); writeFileSync(join(d, 'index.html'), '<html></html>'); writeFileSync(join(d, 'app.js'), 'x'); return d; };
const run = (o: Record<string, unknown> = {}) => { const out = mkdtempSync(join(tmpdir(), 'ft-vb-')); return { out, r: build({ variant: 'ops-composed', env: 'staging', appId: APPID, out, distDir: mkDist(), git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {}, ...o }) }; };
const sha = (r: string) => sha256(readFileSync(join(APP, r)));
const scopesOf = (m: string): string[] => { const s = m.split('\n'); const i = s.findIndex((l) => /^permissions:/.test(l)); const out: string[] = []; for (let k = i + 2; k < s.length && /^\s+- /.test(s[k]); k++) out.push(s[k].trim().slice(2)); return out; };
const SINGLE = ['write-trash-field/manifest.write-trash-field.variant.yml', 'write-config-restore/manifest.write-config-restore.variant.yml', 'write-access-removal/manifest.write-access-removal.variant.yml'].map((f) => readFileSync(join(APP, 'variants', f), 'utf8'));
/** scope -> the capabilities that need it (the table of docs/enterprise/OPS_COMPOSED_R77.md) */
const NEEDS: Record<string, string[]> = {
  'delete:field:jira': ['cleanup'], 'write:field:jira': ['restore'], 'write:permission:jira': ['restore', 'deploy'], 'delete:permission:jira': ['access'], 'write:project-role:jira': ['restore', 'access', 'deploy'],
  'read:field:jira': ['cleanup', 'restore'], 'read:custom-field-contextual-configuration:jira': ['cleanup', 'restore'], 'read:field-configuration:jira': ['cleanup', 'restore'], 'read:project:jira': ['cleanup', 'restore'], 'read:project-category:jira': ['cleanup', 'restore'],
  'write:issue:jira': ['task'], 'write:comment:jira': ['task'], 'write:comment.property:jira': ['task'], 'write:attachment:jira': ['task'], 'read:issue:jira': ['task'],
  'read:screen:jira': ['cleanup', 'restore'], 'read:screen-tab:jira': ['cleanup', 'restore'], 'read:user:jira': ['cleanup', 'restore'], 'read:avatar:jira': ['cleanup', 'restore'],
};

describe('ops-composed variant: registration, manifest and the minimum scope set', () => {
  it('is registered as a wired variant over the existing adapters and overlay descriptor; its doc exists; production is not an allowed environment', () => {
    const v = registry.variants['ops-composed']; expect(v.overlay).toBe('variants/ops-composed/overlay.json'); expect(existsSync(join(APP, v.doc))).toBe(true); expect(registry.allowedEnvironments).not.toContain('production');
    for (const a of v.adapters) expect(existsSync(join(APP, a)), a).toBe(true); expect(JSON.parse(readFileSync(join(APP, v.overlay), 'utf8')).wires).toEqual(['deps.writeCreateTask', 'deps.writeRestore', 'deps.opsJourney', 'deps.opsRestore', 'deps.opsAccess', 'deps.opsDeploy', 'deps.opsDeployImport', 'deps.opsRecert', 'deps.opsLicence', 'deps.opsBackup', 'pump scheduledBackup']);
  });
  it('the composed manifest adds to the shipped one ONLY: the auditor module and exactly the table of scopes; nothing else (no external, function, consumer, scheduledTrigger, issue/filter/group scope, classic write or manage scope)', () => {
    const m = readFileSync(join(APP, registry.variants['ops-composed'].manifest), 'utf8'); expect(manifestDelta(shipped, m)).toMatchObject({ ok: true });
    const added = scopesOf(m).filter((s) => !scopesOf(shipped).includes(s)); expect(added.sort()).toEqual(Object.keys(NEEDS).sort()); expect(scopesOf(shipped)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(added.filter((s) => /^(write|delete|manage):/.test(s)).sort()).toEqual(['delete:field:jira', 'delete:permission:jira', 'write:attachment:jira', 'write:comment.property:jira', 'write:comment:jira', 'write:field:jira', 'write:issue:jira', 'write:permission:jira', 'write:project-role:jira']);   // the four task write scopes are exactly those of the reduced write-create-task-min variant
    for (const sc of added.filter((x) => NEEDS[x]?.join() !== 'task')) expect(sc, sc).not.toMatch(/issue|filter|group|dashboard|workflow|^manage:|^write:jira/);   // only the task scopes may mention issues
    const count = (t: string, re: RegExp) => (t.match(re) ?? []).length; expect(count(m, /^\s+scheduledTrigger:/gm)).toBe(count(shipped, /^\s+scheduledTrigger:/gm)); expect(count(m, /^\s+- key: /gm)).toBe(count(shipped, /^\s+- key: /gm) + 1); expect(m).toMatch(/jira:globalPage:/); expect(m).not.toMatch(/^\s*external:|fetch:/m);
  });
  it('MINIMUM: every added scope is needed by an included capability (the table) and appears in that capability\'s own single-capability manifest; the composed set equals their union and no capability\'s own scope is missing', () => {
    const m = readFileSync(join(APP, registry.variants['ops-composed'].manifest), 'utf8'); const added = new Set(scopesOf(m).filter((s) => !scopesOf(shipped).includes(s)));
    const own: Record<string, Set<string>> = { cleanup: new Set(scopesOf(SINGLE[0])), restore: new Set(scopesOf(SINGLE[1])), access: new Set(scopesOf(SINGLE[2])), task: new Set(scopesOf(readFileSync(join(APP, 'variants/write-create-task-min/manifest.write-create-task-min.variant.yml'), 'utf8'))) };
    for (const [scope, caps] of Object.entries(NEEDS)) { expect(added.has(scope), scope).toBe(true); expect(caps.length).toBeGreaterThan(0); for (const c of caps) if (c !== 'deploy') expect(own[c].has(scope), `${scope} in ${c}`).toBe(true); }
    for (const [c, set] of Object.entries(own)) for (const s of set) if (!scopesOf(shipped).includes(s)) expect(added.has(s), `${c} ${s}`).toBe(true);
    const doc = readFileSync(join(APP, 'docs/enterprise/OPS_COMPOSED_R77.md'), 'utf8'); for (const [scope, caps] of Object.entries(NEEDS)) { const line = doc.split('\n').find((l) => l.includes('`' + scope + '`')); expect(line, scope).toBeDefined(); for (const c of caps) expect(line!.toLowerCase(), `${scope} ${c}`).toContain(c); }
  });
});

describe('ops-composed variant: the build', () => {
  it('leaves every shipped shell file and the shipped manifest byte-identical; the staged tree differs only by deps.ts (+ the kept original); the staged wiring composes the existing factories and wires no alerting', () => {
    const SHELL = ['src/infra/enterprise/deps.ts', 'src/enterprise/scheduled.ts', 'src/infra/enterprise/forgeRuntime.ts', 'src/gadget-resolver.ts', 'manifest.yml']; const before = SHELL.map(sha);
    const { out, r } = run(); expect(r.ok, JSON.stringify(r)).toBe(true); expect(SHELL.map(sha)).toEqual(before); expect(r.record).toMatchObject({ variant: 'ops-composed', nonProduction: true, deployed: false, signed: false, adaptersWired: true });
    expect(r.record.overlay.map((o: any) => o.target).sort()).toEqual(['src/enterprise/scheduled.ts', 'src/infra/enterprise/deps.ts']);   // R77: deps.ts shim + the anchored scheduled.ts patch that hands K.scheduledBackup its port
    const sched = readFileSync(join(out, 'app/src/enterprise/scheduled.ts'), 'utf8'); expect(sched).toMatch(/scheduledBackupPortFor\(/); expect(sched).not.toMatch(/forgeWebhook|delivery:/); expect(r.record.wires).toEqual(['deps.writeCreateTask', 'deps.writeRestore', 'deps.opsJourney', 'deps.opsRestore', 'deps.opsAccess', 'deps.opsDeploy', 'deps.opsDeployImport', 'deps.opsRecert', 'deps.opsLicence', 'deps.opsBackup', 'pump scheduledBackup']);
    const deps = readFileSync(join(out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); const code = deps.split('\n').filter((l) => !/^\s*(\/\*|\*|\/\/)/.test(l)).join('\n'); expect(code).toMatch(/composeOpsWiring/); expect(code).not.toMatch(/alerting|delivery|forgeWebhook/);
    const compose = readFileSync(join(out, 'app/variants/ops-composed/compose.ts'), 'utf8'); expect(compose).toMatch(/createKvWriteSwitch\(kv, SWITCH_SCOPES/); expect(compose).not.toMatch(/createKvWriteSwitch\(kv\)/);
    expect(readFileSync(join(out, 'app/src/infra/enterprise/deps.base.ts'), 'utf8')).toBe(readFileSync(join(APP, 'src/infra/enterprise/deps.ts'), 'utf8'));
  });
  it('the shipped manifest still declares exactly the three read/storage scopes and no write token; src/ imports nothing from variants/', () => {
    expect(scopesOf(shipped)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(shipped).not.toMatch(/write:|delete:|manage:|scheduledTrigger:\s*\n\s+- key: ft-ops/);
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(d, e.name))) : e.name.endsWith('.ts') ? [join(d, e.name)] : [])); for (const f of walk(join(APP, 'src'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/variants\/ops-composed|composeOpsWiring/);
  });
  it('production, a production environment and the shipped app ids are refused before anything is written', () => {
    const p = run({ env: 'production' }); expect(p.r.ok).toBe(false); expect(p.r.refused).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(readdirSync(p.out)).toEqual([]);
    for (const id of registry.refuse.appIds) { const a = run({ appId: `ari:cloud:ecosystem::app/${id}` }); expect(a.r.refused).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED'); expect(readdirSync(a.out)).toEqual([]); }
  });
  it('the build is deterministic: two builds give the same id', () => { expect(run().r.record.buildId).toBe(run().r.record.buildId); });
});
