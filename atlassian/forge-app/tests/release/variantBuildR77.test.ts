/**
 * Variant build (non-production, deterministic, never deploys). Proves: production environments / production env vars / shipped and production app ids are refused; a variant manifest may only ADD lines to the shipped
 * manifest; the build is deterministic and records digests; the approval file is an UNSIGNED draft; the shipped manifest and bundle are byte-identical before and after; adapters are inert in the staged tree; the tool
 * contains no deploy / network / forge call. A hosted deployment of a variant is NOT proven by these tests.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { refusals, manifestDelta, withAppId, manifestAppId, sha256, overlayRefusals, applyPatches } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build, assetsDigest } from '../../tools/variants/build_variant.mjs';
// @ts-expect-error plain ESM tool
import { probe } from '../../tools/variants/probe_bundle.mjs';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const APPID = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444';
const mkDist = () => { const d = mkdtempSync(join(tmpdir(), 'ft-dist-')); writeFileSync(join(d, 'index.html'), '<html></html>'); writeFileSync(join(d, 'app.js'), 'x'); return d; };
const walk = (d: string): string[] => readdirSync(d).sort().flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const run = (variant: string, o: Record<string, unknown> = {}) => { const out = mkdtempSync(join(tmpdir(), 'ft-vb-')); const dist = mkDist(); return { out, dist, r: build({ variant, env: 'staging', appId: APPID, out, distDir: dist, git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {}, ...o }) }; };
const base = { registry, variant: 'alerting-egress', env: 'staging', appId: APPID, shippedManifest: shipped };

describe('the guard refuses production and unsafe inputs', () => {
  it('allows staging and development with a separate app id', () => { expect(refusals({ ...base })).toEqual([]); expect(refusals({ ...base, env: 'development' })).toEqual([]); });
  it('refuses production, an unnamed or unknown environment', () => {
    expect(refusals({ ...base, env: 'production' })).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(refusals({ ...base, env: undefined })).toContain('ENVIRONMENT_NOT_NAMED'); expect(refusals({ ...base, env: 'prod' })).toContain('ENVIRONMENT_NOT_ALLOWED');
  });
  it.each(['FORGE_ENVIRONMENT', 'FT_ENV', 'FT_ENVIRONMENT', 'NODE_ENV', 'FT_RELEASE_MODE'])('refuses when %s=production even with env=staging', (k) => { expect(refusals({ ...base, processEnv: { [k]: 'Production' } }).join()).toContain(`PRODUCTION_ENV_VAR_REFUSED:${k}`); });
  it('refuses the shipped, public and production app ids and a missing or malformed id', () => {
    for (const id of registry.refuse.appIds) expect(refusals({ ...base, appId: `ari:cloud:ecosystem::app/${id}` })).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
    expect(refusals({ ...base, appId: manifestAppId(shipped) })).toContain('APP_ID_EQUALS_SHIPPED_APP_ID');
    for (const bad of [undefined, '', 'app/123', 'ari:cloud:ecosystem::app/NOTAUUID']) expect(refusals({ ...base, appId: bad })).toContain('APP_ID_MISSING_OR_MALFORMED');
  });
  it('refuses an unknown variant and a non-empty or source-tree output', () => {
    expect(refusals({ ...base, variant: 'no-such-variant' })).toContain('UNKNOWN_VARIANT'); expect(refusals({ ...base, variant: 'ops-journey' })).toEqual([]); expect(refusals({ ...base, outDirState: 'NOT_EMPTY' })).toContain('OUTPUT_DIR_NOT_EMPTY'); expect(refusals({ ...base, outDirState: 'INSIDE_SOURCE_TREE' })).toContain('OUTPUT_DIR_INSIDE_SOURCE_TREE');
  });
  it('the build function refuses production before writing anything', () => { const { out, r } = run('alerting-egress', { env: 'production' }); expect(r.ok).toBe(false); expect(readdirSync(out)).toEqual([]); });
  it('refuses when the gadget dist is missing and when the checkout is dirty', () => {
    expect(run('alerting-egress', { distDir: join(tmpdir(), 'ft-no-dist-dir') }).r.refused[0]).toMatch(/GADGET_DIST_MISSING/);
    expect(run('alerting-egress', { git: (a: string[]) => (a[0] === 'status' ? ' M manifest.yml' : 'c'.repeat(40)) }).r.refused).toEqual(['CHECKOUT_NOT_CLEAN']);
  });
});

describe('a variant manifest may only add to the shipped manifest', () => {
  it.each(Object.keys(registry.variants))('%s: additive, differs from shipped, nothing shipped removed', (v) => {
    const t = readFileSync(join(APP, registry.variants[v].manifest), 'utf8'); const d = manifestDelta(shipped, t); expect(d.ok).toBe(true); expect(d.added.length).toBeGreaterThan(0);
  });
  it('a removed or changed shipped line, or a different scope, is refused', () => {
    expect(manifestDelta(shipped, shipped.replace('read:jira-work', 'read:other')).ok).toBe(false); expect(manifestDelta(shipped, shipped.split('\n').slice(1).join('\n')).ok).toBe(false);
  });
  it('withAppId replaces only the app id line', () => { const m = withAppId(shipped, APPID); expect(manifestAppId(m)).toBe(APPID); expect(manifestDelta(shipped, m)).toEqual({ ok: true, added: [] }); expect(m.split('\n').length).toBe(shipped.split('\n').length); });
});

describe('the build: deterministic, recorded, unsigned, never touching the shipped files', () => {
  it.each(Object.keys(registry.variants))('%s builds twice to byte-identical records and drafts; manifest differs from shipped only by app id and added lines', (v) => {
    const beforeManifest = sha256(readFileSync(join(APP, 'manifest.yml'))); const a = run(v); const dist = a.dist; const out2 = mkdtempSync(join(tmpdir(), 'ft-vb-'));
    expect(a.r.ok, JSON.stringify(a.r)).toBe(true); const b = build({ variant: v, env: 'staging', appId: APPID, out: out2, distDir: dist, git: (x: string[]) => (x[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {} }); expect(b.ok).toBe(true);
    for (const f of ['VARIANT_BUILD.json', 'approval.draft.UNSIGNED.json']) expect(readFileSync(join(a.out, f), 'utf8')).toBe(readFileSync(join(out2, f), 'utf8'));
    const rec = JSON.parse(readFileSync(join(a.out, 'VARIANT_BUILD.json'), 'utf8'));
    expect(rec).toMatchObject({ nonProduction: true, deployed: false, signed: false, adaptersWired: !!registry.variants[v].overlay, environment: 'staging', outputAppId: APPID, sourceSha: 'c'.repeat(40) }); expect(rec.shippedManifestSha256).toBe(beforeManifest); expect(rec.assetsSha256).toBe(assetsDigest(dist)); expect(rec.assetsSha256).toMatch(/^[0-9a-f]{64}$/);
    const staged = readFileSync(join(a.out, 'app/manifest.yml'), 'utf8'); expect(manifestAppId(staged)).toBe(APPID); expect(manifestDelta(shipped, staged).ok).toBe(true); expect(rec.outputManifestSha256).toBe(sha256(staged));
    const draft = JSON.parse(readFileSync(join(a.out, 'approval.draft.UNSIGNED.json'), 'utf8')); expect(draft).toMatchObject({ DRAFT_UNSIGNED: true, productionReleaseApproved: false, approvedBy: '[FILL: owner]' }); expect(JSON.stringify(draft)).not.toMatch(/signature|signedBy/i);
    expect(sha256(readFileSync(join(APP, 'manifest.yml')))).toBe(beforeManifest);   // the shipped manifest is untouched
  });
  it('a different input gives a different build id (the id is a hash of the recorded inputs, no timestamps)', () => {
    const a = JSON.parse(readFileSync(join(run('alerting-egress').out, 'VARIANT_BUILD.json'), 'utf8')); const b = JSON.parse(readFileSync(join(run('write-trash-field').out, 'VARIANT_BUILD.json'), 'utf8')); expect(a.buildId).not.toBe(b.buildId); expect(JSON.stringify(a)).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
  it('variants/**/*.ts is staged as a SIBLING of src/; a variant without an overlay stays inert (nothing in the staged src imports variants/)', () => {
    const { out } = run('write-trash-field'); expect(existsSync(join(out, 'app/variants/write-trash-field/forgeTrashFieldWritePort.ts'))).toBe(true); expect(existsSync(join(out, 'app/variants/common/pagedRead.ts'))).toBe(true);
    expect(walk(join(out, 'app/variants')).some((f) => f.includes('/overlay'))).toBe(false);   // overlay sources are never staged under their own name
    for (const f of walk(join(out, 'app/src')).filter((x) => /\.(ts|mts)$/.test(x))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/from ['"][./]*variants\//);
    expect(JSON.parse(readFileSync(join(out, 'VARIANT_BUILD.json'), 'utf8'))).toMatchObject({ adaptersWired: false, overlay: [], wires: [] });
  });
  it('the staged tree carries the built bundle byte-for-byte and no node_modules or gadget source', () => {
    const { out, dist } = run('alerting-egress'); expect(readFileSync(join(out, 'app/src/gadget-ui/dist/app.js'), 'utf8')).toBe(readFileSync(join(dist, 'app.js'), 'utf8')); expect(walk(join(out, 'app')).some((f) => f.includes('node_modules') || f.includes('__tests__') || f.endsWith('.test.ts'))).toBe(false);
  });
});

describe('the shipped manifest and bundle are unchanged by the existence of variants', () => {
  it('shipped manifest: no external block, no write or delete scope, not equal to any variant', () => {
    expect(shipped).not.toMatch(/^\s*external\s*:/m); expect(shipped).not.toMatch(/write:|delete:/); for (const v of Object.values<any>(registry.variants)) expect(readFileSync(join(APP, v.manifest), 'utf8')).not.toBe(shipped);
  });
  it('src/ never imports variants/ or the staging path, and the tool has no deploy, network or forge call', () => {
    const walkSrc = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walkSrc(p)) : /\.(ts|tsx|mts)$/.test(n) ? [p] : []; });
    for (const f of walkSrc(join(APP, 'src'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/from ['"][./]*variants\/|variant-adapters/);
    const tool = readFileSync(join(APP, 'tools/variants/build_variant.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '') + readFileSync(join(APP, 'tools/variants/variant_guard.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    expect(tool).not.toMatch(/\bforge\b.*(deploy|install)|fetch\(|https?:\/\/|node:https?|node:net|spawn\(|(?<!\.)\bexec\(|execSync|npm publish/); expect(tool.match(/execFileSync\('git'/g)?.length).toBe(1);
  });
  it('the registry names only variants whose manifest and adapter files exist; ops-journey is defined with the write-trash-field manifest', () => {
    for (const [n, v] of Object.entries<any>(registry.variants)) { expect(existsSync(join(APP, v.manifest)), n).toBe(true); for (const a of v.adapters) expect(existsSync(join(APP, a)), a).toBe(true); expect(existsSync(join(APP, v.doc)), v.doc).toBe(true); }
    expect(registry.variants['ops-journey'].manifest).toBe(registry.variants['write-trash-field'].manifest); expect(registry.allowedEnvironments).not.toContain('production');
  });
});

// ---------------------------------------------------------------- overlay (wiring) ----------------------------------------------------------------
const WIRED = Object.keys(registry.variants).filter((v) => registry.variants[v].overlay);
const ovl = (v: string) => JSON.parse(readFileSync(join(APP, registry.variants[v].overlay), 'utf8'));
const readApp = (r: string) => { try { return readFileSync(join(APP, r), 'utf8'); } catch { return undefined; } };
const cleanOverlay = (v: string) => ({ registry, variant: v, overlay: ovl(v), read: readApp });

describe('overlay: only the allow-listed shell wiring modules may be replaced, only from the variant\'s own overlay directory', () => {
  it('the wired variants are exactly alerting-egress, ops-access-removal, ops-composed, ops-deploy, ops-journey, ops-licence, ops-recert, ops-restore, s0-scope-probe, s0-scope-probe-baseline, write-create-task, write-create-task-min and write-restore-field; the others stay inert (auditor-global-page is a manifest-only variant). s0-scope-probe is wired ONLY by a patch of modules.ts (one default-OFF administrator key)', () => { expect([...WIRED].sort()).toEqual(['alerting-egress', 'ops-access-removal', 'ops-composed', 'ops-deploy', 'ops-journey', 'ops-licence', 'ops-recert', 'ops-restore', 's0-scope-probe', 's0-scope-probe-baseline', 'write-create-task', 'write-create-task-min', 'write-restore-field']); expect(Object.keys(registry.variants).filter((v) => !registry.variants[v].overlay).sort()).toEqual(['auditor-global-page', 'write-access-removal', 'write-config-restore', 'write-restore-field-rollback', 'write-trash-field']); });
  it.each(WIRED)('%s: its overlay descriptor passes the guard', (v) => { expect(overlayRefusals(cleanOverlay(v))).toEqual([]); });
  it('refuses a target outside the allow-list (manifest, domain code, resolvers, dist), a path escape and a source outside the variant', () => {
    const o = ovl('ops-journey');
    for (const to of ['manifest.yml', 'src/domain/enterprise/writes/trashField.ts', 'src/gadget-resolver.ts', 'src/gadget-ui/dist/app.js', '../outside.ts']) {
      expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { ...o, shims: [{ ...o.shims[0], to, keepOriginalAs: to.replace(/\.ts$/, '.base.ts') }] } }).join(), to).toMatch(/OVERLAY_TARGET_NOT_ALLOWED/);
    }
    expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { ...o, shims: [{ ...o.shims[0], from: 'variants/write-restore-field/overlay/deps.overlay.ts' }] } })).toContain('OVERLAY_SOURCE_OUTSIDE_VARIANT:variants/write-restore-field/overlay/deps.overlay.ts');
    expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { ...o, shims: [{ ...o.shims[0], keepOriginalAs: 'src/infra/enterprise/other.ts' }] } }).join()).toMatch(/OVERLAY_KEEP_NAME_INVALID/);
    expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { ...o, variant: 'alerting-egress' } })).toContain('OVERLAY_VARIANT_MISMATCH');
    expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { schema: 'x' } })).toEqual(['OVERLAY_SCHEMA_INVALID']); expect(overlayRefusals({ ...cleanOverlay('ops-journey'), overlay: { ...o, shims: [], patches: [] } })).toContain('OVERLAY_EMPTY');
  });
  it('a patch needs an anchor that occurs exactly once in the shipped file, an allow-listed file, and may not patch a shimmed file', () => {
    const o = ovl('alerting-egress'); const p0 = o.patches[0];
    const mk = (patches: unknown[], shims = o.shims) => ({ ...cleanOverlay('alerting-egress'), overlay: { ...o, shims, patches } });
    expect(overlayRefusals(mk([{ ...p0, find: 'THIS TEXT IS NOT IN THE FILE' }]))).toContain('OVERLAY_ANCHOR_NOT_FOUND:src/enterprise/scheduled.ts');
    expect(overlayRefusals(mk([{ ...p0, find: 'import ' }]))).toContain('OVERLAY_ANCHOR_NOT_UNIQUE:src/enterprise/scheduled.ts');
    expect(overlayRefusals(mk([{ ...p0, file: 'src/resolvers/enterprise/registry.ts' }])).join()).toMatch(/OVERLAY_PATCH_TARGET_NOT_ALLOWED/);
    expect(overlayRefusals(mk([{ ...p0, file: 'src/infra/enterprise/deps.ts', find: 'export function createForgeEnterpriseDeps' }])).join()).toMatch(/OVERLAY_PATCH_ON_SHIMMED_TARGET/);
    expect(overlayRefusals(mk([{ ...p0, find: '' }])).join()).toMatch(/OVERLAY_PATCH_MALFORMED/);
    expect(applyPatches('a b c', [{ find: 'b', replace: 'X' }])).toBe('a X c');
  });
  it('the shipped anchors the alerting overlay patches still occur exactly once (a drift in scheduled.ts fails here, not silently in a build)', () => {
    const text = readApp('src/enterprise/scheduled.ts') as string; for (const p of ovl('alerting-egress').patches) expect(text.split(p.find).length - 1).toBe(1);
  });
});

describe('overlay: the shipped source and manifest are byte-unchanged; the staged variant differs from shipped ONLY by the overlay', () => {
  const sha = (r: string) => sha256(readFileSync(join(APP, r)));
  const SHELL = ['src/infra/enterprise/deps.ts', 'src/enterprise/scheduled.ts', 'src/infra/enterprise/forgeRuntime.ts', 'src/gadget-resolver.ts', 'manifest.yml'];
  it.each(WIRED)('%s: a build leaves every shipped shell file and the shipped manifest byte-identical in the checkout', (v) => {
    const before = SHELL.map(sha); const { r } = run(v); expect(r.ok, JSON.stringify(r)).toBe(true); expect(SHELL.map(sha)).toEqual(before);
  });
  it.each(WIRED)('%s: every staged src file is byte-identical to the checkout except the overlay targets, the kept originals and (at most) the dist; extras are variants/** only', (v) => {
    const { out, r } = run(v); const rec = r.record; const targets = new Set<string>(rec.overlay.map((o: any) => o.target)); const kept = new Set<string>(rec.overlay.filter((o: any) => o.keptAs).map((o: any) => o.keptAs));
    const stage = join(out, 'app'); const staged = walk(stage).map((f) => f.slice(stage.length + 1));
    const differing: string[] = []; const extra: string[] = [];
    for (const rel of staged) {
      if (rel === 'manifest.yml' || rel.startsWith('src/gadget-ui/dist/')) continue;
      const orig = join(APP, rel);
      if (!existsSync(orig)) { extra.push(rel); continue; }
      if (sha256(readFileSync(join(stage, rel))) !== sha256(readFileSync(orig))) differing.push(rel);
    }
    const generated = registry.variants[v].generated?.file ? [registry.variants[v].generated.file] : [];   // the variant's GENERATED build configuration is the one extra file that is allowed to differ from its committed stub
    expect(differing.sort()).toEqual([...targets, ...generated].sort());
    expect(extra.filter((f) => !f.startsWith('variants/')).sort()).toEqual([...kept].sort());
    for (const k of kept) expect(readFileSync(join(stage, k), 'utf8')).toBe(readFileSync(join(APP, k.replace('.base.ts', '.ts')), 'utf8'));   // the shipped module, unchanged, kept beside the overlay
    for (const o of rec.overlay) { expect(o.shippedSha256).toBe(sha(o.target)); expect(o.stagedSha256).not.toBe(o.shippedSha256); }
  });
  it('ops-journey: staged deps.ts supplies deps.opsJourney with the trash-schema store, the journey port and the kill switch; the manifest adds delete:field:jira only to the shipped scopes', () => {
    const { out, r } = run('ops-journey'); const rec = r.record; expect(rec).toMatchObject({ adaptersWired: true, wires: ['deps.opsJourney'], variant: 'ops-journey' });
    const deps = readFileSync(join(out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(deps).toMatch(/from '\.\/deps\.base'/); expect(deps).toMatch(/opsJourney:/); expect(deps).toMatch(/createJourneyPort/); expect(deps).toMatch(/ft\.writeChange\.trashField@1/); expect(deps).toMatch(/killSwitchAllows/);
    expect(deps).toMatch(/allowWrites: \(\) => sw\.enabled\(\)/); expect(existsSync(join(out, 'app/variants/ops-journey/jiraJourneyPort.ts'))).toBe(true); expect(existsSync(join(out, 'app/variants/common/kvChangeStore.ts'))).toBe(true);
    const added = rec.manifestAddedLines.join('\n'); expect(added).toMatch(/delete:field:jira/); expect(added).not.toMatch(/write:(?!field)|external/);
  });
  it('ops-restore / ops-access-removal: staged deps.ts supplies exactly their slots, with the schema-bound stores, the kill switch and the default-deny / unavailable-source wiring', () => {
    const r = run('ops-restore'); const d1 = readFileSync(join(r.out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(r.r.record.wires).toEqual(['deps.opsRestore']); expect(d1).toMatch(/opsRestore:/); expect(d1).not.toMatch(/opsAccess|opsRecert|opsJourney/); expect(d1).toMatch(/restoreAccessPolicyProvider/); expect(d1).toMatch(/resolveSnapshotPolicy/); expect(d1).toMatch(/allowWrites: \(\) => sw\.enabled\(\)/); expect(d1).toMatch(/WRITE_CAPABILITY_CONFIG_RESTORE/);
    expect(existsSync(join(r.out, 'app/variants/ops-restore/restoreAccessPolicy.ts'))).toBe(true); expect(r.r.record.manifestAddedLines.join('\n')).toMatch(/write:permission:jira/);
    const a = run('ops-access-removal'); const d2 = readFileSync(join(a.out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(a.r.record.wires).toEqual(['deps.opsAccess', 'deps.opsRecert']); expect(d2).toMatch(/opsAccess:/); expect(d2).toMatch(/opsRecert:/); expect(d2).not.toMatch(/opsRestore|opsJourney/); expect(d2).toMatch(/WRITE_CAPABILITY_ACCESS_REMOVAL/); expect(d2).toMatch(/load: async \(\) => null/); expect(a.r.record.manifestAddedLines.join('\n')).toMatch(/delete:permission:jira/);
  });
  it('write-restore-field: staged deps.ts supplies deps.writeRestore only; alerting-egress: deps.alerting.delivery and exactly two anchored lines of scheduled.ts', () => {
    const wr = run('write-restore-field'); const d1 = readFileSync(join(wr.out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(d1).toMatch(/writeRestore:/); expect(d1).not.toMatch(/opsJourney|delivery/); expect(wr.r.record.wires).toEqual(['deps.writeRestore']);
    const al = run('alerting-egress'); const d2 = readFileSync(join(al.out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(d2).toMatch(/delivery: forgeWebhookPort\(\)/); expect(d2).not.toMatch(/opsJourney|writeRestore/);
    const sched = readFileSync(join(al.out, 'app/src/enterprise/scheduled.ts'), 'utf8').split('\n'); const orig = (readApp('src/enterprise/scheduled.ts') as string).split('\n');
    const origSet = new Set(orig); const changed = sched.filter((l) => !origSet.has(l)); expect(changed.length).toBe(2); expect(sched.length - orig.length).toBe(1); expect(changed.join('\n')).toMatch(/forgeWebhookPort/);
  });
  it('src/ never carries the wiring: no shipped source mentions the variant adapters or the overlay', () => {
    for (const f of ['src/infra/enterprise/deps.ts', 'src/enterprise/scheduled.ts', 'src/infra/enterprise/forgeRuntime.ts', 'src/gadget-resolver.ts']) expect(readApp(f), f).not.toMatch(/variants\/|createJourneyPort|forgeWebhookPort|forgeRestoreFieldWritePort|forgeAsUserTransport|deps\.base/);
  });
  it('the guard still refuses production for every wired variant, before anything is written', () => {
    for (const v of WIRED) { const { out, r } = run(v, { env: 'production' }); expect(r.ok, v).toBe(false); expect(r.refused).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(readdirSync(out), v).toEqual([]); const b = run(v, { appId: `ari:cloud:ecosystem::app/${registry.refuse.appIds[0]}` }); expect(b.r.refused).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED'); expect(readdirSync(b.out)).toEqual([]); }
  });
  it('overlays are deterministic: two builds give identical records (buildId covers the overlay digests)', () => {
    const a = run('ops-journey'); const b = build({ variant: 'ops-journey', env: 'staging', appId: APPID, out: mkdtempSync(join(tmpdir(), 'ft-vb-')), distDir: a.dist, git: (x: string[]) => (x[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {} });
    expect(b.ok).toBe(true); expect(b.record.buildId).toBe(a.r.record.buildId); expect(a.r.record.overlay.length).toBeGreaterThan(0);
  });
});

describe('overlay: the local offline bundler probe (esbuild over every handler entry plus tsc --noEmit on the staged tree)', () => {
  const MARK: Record<string, string[]> = { 's0-scope-probe': ['s0ScopeProbeModule'], 's0-scope-probe-baseline': ['s0ScopeProbeModule'], 'ops-journey': ['createJourneyPort', 'createJiraConfigRestoreAdapter'], 'ops-restore': ['createJiraConfigRestoreAdapter'], 'ops-deploy': ['createJiraConfigRestoreAdapter', 'resolveDeploySource'], 'ops-access-removal': ['createJiraAccessRemovalAdapter', 'createJiraConfigRestoreAdapter'], 'ops-composed': ['createJourneyPort', 'createJiraConfigRestoreAdapter', 'createJiraAccessRemovalAdapter', 'resolveDeploySource', 'forgeTaskWritePort'], 'write-restore-field': ['forgeRestoreFieldWritePort'], 'write-create-task': ['forgeTaskWritePort'], 'write-create-task-min': ['forgeTaskWritePort'], 'alerting-egress': ['forgeWebhookPort'], 'ops-licence': [], 'ops-recert': ['createJiraAccessRemovalAdapter', 'createJiraConfigRestoreAdapter'] };
  const ALLM = ['s0ScopeProbeModule', 'createJourneyPort', 'forgeRestoreFieldWritePort', 'forgeWebhookPort', 'createJiraConfigRestoreAdapter', 'createJiraAccessRemovalAdapter', 'resolveDeploySource', 'forgeTaskWritePort'];
  it('the SHIPPED tree bundles with 0 errors and contains none of the variant wiring', async () => {
    const r = await probe({ stageApp: APP, typecheck: false, markers: ALLM }); if (r.unavailable) return;   // no esbuild installed: nothing to prove, nothing claimed
    expect(r.bundleErrors).toBe(0); for (const e of r.entries) expect(e.markerHits, e.entry).toEqual([]);
  }, 300000);
  it.each(WIRED)('%s: the staged variant tree bundles with 0 errors, type-checks with 0 errors and the bundle contains the wiring', async (v) => {
    const { out, r } = (() => { const o = join(APP, '.variant-probe', `test-${v}`); rmSync(o, { recursive: true, force: true }); const dist = mkDist(); const x = build({ variant: v, env: 'staging', appId: APPID, out: o, distDir: dist, git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {} }); return { out: o, r: x }; })();
    try {
      expect(r.ok, JSON.stringify(r)).toBe(true); const p = await probe({ stageApp: join(out, 'app'), markers: ALLM }); if (p.unavailable) return;
      expect(p.tsc.firstLines ?? [], 'tsc').toBeDefined(); expect(p.bundleErrors).toBe(0); expect(p.tsc.exit).toBe(0); expect(p.tsc.errors).toBe(0); expect(p.ok).toBe(true);
      const hit = new Set<string>(p.entries.flatMap((e: any) => e.markerHits)); expect([...hit].sort()).toEqual([...MARK[v]].sort());   // exactly this variant's adapter, no other variant's
    } finally { rmSync(out, { recursive: true, force: true }); }
  }, 600000);
});
