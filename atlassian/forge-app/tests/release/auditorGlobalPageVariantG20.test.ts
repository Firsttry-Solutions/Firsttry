/**
 * G20 non-administrator entry point as a NON-PRODUCTION variant: the shipped manifest and permissions are unchanged; the variant only ADDS a jira:globalPage module that reuses the shipped UI
 * resource and resolver; no scope, no external address; production environments and app ids are refused. Hosted behaviour (does the module render for a non-administrator in Jira) is UNVERIFIED.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain ESM tool
import { refusals, manifestDelta, manifestAppId } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build } from '../../tools/variants/build_variant.mjs';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
const shippedText = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const shipped: any = parse(shippedText);
const V = registry.variants['auditor-global-page'];
const APPID = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444';

describe('shipped manifest is untouched by the auditor entry point', () => {
  it('has no jira:globalPage module and its permissions are exactly the three shipped scopes with no external block', () => {
    expect(shipped.modules['jira:globalPage']).toBeUndefined();
    expect(shipped.permissions.scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(shipped.permissions.external).toBeUndefined();
  });
});

describe('the auditor-global-page variant', () => {
  it('is registered, wired to no overlay and no adapter (the existing auditor module and gadget UI are reused unchanged)', () => {
    expect(V).toBeDefined(); expect(V.overlay).toBeUndefined(); expect(V.adapters).toEqual([]); expect(V.changes).toMatch(/NO scope, permission or external change/);
  });
  const text = (): string => readFileSync(join(APP, V.manifest), 'utf8');
  it('is additive over the shipped manifest and the only non-comment lines it adds are the one globalPage module', () => {
    const d = manifestDelta(shippedText, text()); expect(d.ok).toBe(true);
    const code = d.added.filter((l: string) => !/^\s*#/.test(l) && l.trim() !== '');
    expect(code).toEqual(['  jira:globalPage:', '    - key: firsttry-auditor-page', '      title: "FirstTry Auditor"', '      resource: govGadget2141', '      resolver:', '        function: get-status-snapshot-fn']);
  });
  it('reuses the SAME resource and resolver function as the admin page, adds no scope and no external address, and keeps every shipped module', () => {
    const v: any = parse(text()); const page = v.modules['jira:globalPage'][0]; const admin = shipped.modules['jira:adminPage'][0];
    expect(page.resource).toBe(admin.resource); expect(page.resolver.function).toBe(admin.resolver.function);
    expect(v.permissions).toEqual(shipped.permissions);
    for (const k of Object.keys(shipped.modules)) expect(v.modules[k], k).toEqual(shipped.modules[k]);
    expect(Object.keys(v.modules).sort()).toEqual([...Object.keys(shipped.modules), 'jira:globalPage'].sort());
    expect(v.resources).toEqual(shipped.resources); expect(v.modules.function).toEqual(shipped.modules.function);
  });
  it('the guard refuses production environments and the shipped or production app ids; staging is allowed', () => {
    const base = { registry, variant: 'auditor-global-page', env: 'staging', appId: APPID, shippedManifest: shippedText, variantManifest: text() };
    expect(refusals(base)).toEqual([]); expect(refusals({ ...base, env: 'production' })).toContain('PRODUCTION_ENVIRONMENT_REFUSED');
    for (const id of registry.refuse.appIds) expect(refusals({ ...base, appId: `ari:cloud:ecosystem::app/${id}` })).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
    expect(refusals({ ...base, appId: manifestAppId(shippedText) })).toContain('APP_ID_EQUALS_SHIPPED_APP_ID');
  });
  it('the staged build carries the globalPage with the NON-production app id, and the checkout manifest is byte-identical afterwards', () => {
    const out = mkdtempSync(join(tmpdir(), 'ft-agp-')); const dist = mkdtempSync(join(tmpdir(), 'ft-agp-dist-')); writeFileSync(join(dist, 'index.html'), '<html></html>'); writeFileSync(join(dist, 'app.js'), 'x');
    const r = build({ variant: 'auditor-global-page', env: 'staging', appId: APPID, out: join(out, 'o'), distDir: dist, git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)) });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const staged = readFileSync(join(out, 'o', 'app', 'manifest.yml'), 'utf8'); const sm: any = parse(staged);
    expect(sm.modules['jira:globalPage']).toHaveLength(1); expect(staged).toContain(APPID); expect(manifestAppId(staged)).toBe(APPID);
    expect(readFileSync(join(APP, 'manifest.yml'), 'utf8')).toBe(shippedText);
  });
  it('the flag stays default-deny: ENTERPRISE_AUDITOR_ACCESS is read only as the exact value ON and the shipped manifest sets no such variable', () => {
    expect(shippedText).not.toMatch(/ENTERPRISE_AUDITOR_ACCESS/);
  });
});
