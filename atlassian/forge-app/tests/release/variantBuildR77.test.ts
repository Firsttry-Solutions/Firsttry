/**
 * Variant build (non-production, deterministic, never deploys). Proves: production environments / production env vars / shipped and production app ids are refused; a variant manifest may only ADD lines to the shipped
 * manifest; the build is deterministic and records digests; the approval file is an UNSIGNED draft; the shipped manifest and bundle are byte-identical before and after; adapters are inert in the staged tree; the tool
 * contains no deploy / network / forge call. A hosted deployment of a variant is NOT proven by these tests.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { refusals, manifestDelta, withAppId, manifestAppId, sha256 } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build, assetsDigest } from '../../tools/variants/build_variant.mjs';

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
  it('refuses an unknown variant (ops-journey is not defined) and a non-empty or source-tree output', () => {
    expect(refusals({ ...base, variant: 'ops-journey' })).toContain('UNKNOWN_VARIANT'); expect(refusals({ ...base, outDirState: 'NOT_EMPTY' })).toContain('OUTPUT_DIR_NOT_EMPTY'); expect(refusals({ ...base, outDirState: 'INSIDE_SOURCE_TREE' })).toContain('OUTPUT_DIR_INSIDE_SOURCE_TREE');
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
    expect(rec).toMatchObject({ nonProduction: true, deployed: false, signed: false, adaptersWired: false, environment: 'staging', outputAppId: APPID, sourceSha: 'c'.repeat(40) }); expect(rec.shippedManifestSha256).toBe(beforeManifest); expect(rec.assetsSha256).toBe(assetsDigest(dist)); expect(rec.assetsSha256).toMatch(/^[0-9a-f]{64}$/);
    const staged = readFileSync(join(a.out, 'app/manifest.yml'), 'utf8'); expect(manifestAppId(staged)).toBe(APPID); expect(manifestDelta(shipped, staged).ok).toBe(true); expect(rec.outputManifestSha256).toBe(sha256(staged));
    const draft = JSON.parse(readFileSync(join(a.out, 'approval.draft.UNSIGNED.json'), 'utf8')); expect(draft).toMatchObject({ DRAFT_UNSIGNED: true, productionReleaseApproved: false, approvedBy: '[FILL: owner]' }); expect(JSON.stringify(draft)).not.toMatch(/signature|signedBy/i);
    expect(sha256(readFileSync(join(APP, 'manifest.yml')))).toBe(beforeManifest);   // the shipped manifest is untouched
  });
  it('a different input gives a different build id (the id is a hash of the recorded inputs, no timestamps)', () => {
    const a = JSON.parse(readFileSync(join(run('alerting-egress').out, 'VARIANT_BUILD.json'), 'utf8')); const b = JSON.parse(readFileSync(join(run('write-trash-field').out, 'VARIANT_BUILD.json'), 'utf8')); expect(a.buildId).not.toBe(b.buildId); expect(JSON.stringify(a)).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
  it('adapters are staged as inert files: nothing in the staged src imports them', () => {
    const { out } = run('alerting-egress'); const files = walk(join(out, 'app/src')); expect(files.some((f) => f.includes('variant-adapters/alerting-egress/forgeWebhookPort.ts'))).toBe(true);
    for (const f of files.filter((x) => /\.(ts|mts)$/.test(x) && !x.includes('variant-adapters'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/variant-adapters/);
  });
  it('the staged tree carries the built bundle byte-for-byte and no node_modules or gadget source', () => {
    const { out, dist } = run('alerting-egress'); expect(readFileSync(join(out, 'app/src/gadget-ui/dist/app.js'), 'utf8')).toBe(readFileSync(join(dist, 'app.js'), 'utf8')); expect(existsSync(join(out, 'app/src/gadget-ui/src'))).toBe(false); expect(walk(join(out, 'app')).some((f) => f.includes('node_modules'))).toBe(false);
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
  it('the registry names only variants whose manifest and adapter files exist, and never lists ops-journey', () => {
    for (const [n, v] of Object.entries<any>(registry.variants)) { expect(existsSync(join(APP, v.manifest)), n).toBe(true); for (const a of v.adapters) expect(existsSync(join(APP, a)), a).toBe(true); expect(existsSync(join(APP, v.doc)), v.doc).toBe(true); }
    expect(Object.keys(registry.variants)).not.toContain('ops-journey'); expect(registry.allowedEnvironments).not.toContain('production');
  });
});
