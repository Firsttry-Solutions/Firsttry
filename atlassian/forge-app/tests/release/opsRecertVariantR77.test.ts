/** OPS-RECERT variant (R77, non-production): registered with overlay and doc; the manifest adds exactly ONE scope (delete:permission:jira), a strict subset of the access-removal variant's scopes; the shipped files stay byte-identical; production and the shipped app ids are refused. No hosted claim. */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { sha256, manifestDelta } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build } from '../../tools/variants/build_variant.mjs';

const APP = join(__dirname, '../..');
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8')); const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8');
const APPID = 'ari:cloud:ecosystem::app/bbbbbbbb-1111-2222-3333-444444444444';
const mkDist = () => { const d = mkdtempSync(join(tmpdir(), 'ft-dist-')); writeFileSync(join(d, 'index.html'), '<html></html>'); writeFileSync(join(d, 'app.js'), 'x'); return d; };
const run = (o: Record<string, unknown> = {}) => { const out = mkdtempSync(join(tmpdir(), 'ft-vb-')); return { out, r: build({ variant: 'ops-recert', env: 'staging', appId: APPID, out, distDir: mkDist(), git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {}, ...o }) }; };
const scopesOf = (m: string): string[] => { const s = m.split('\n'); const i = s.findIndex((l) => /^permissions:/.test(l)); const out: string[] = []; for (let k = i + 2; k < s.length && /^\s+- /.test(s[k]); k++) out.push(s[k].trim().slice(2)); return out; };

describe('ops-recert variant', () => {
  it('is registered over the access-removal adapter with its overlay and doc; the manifest only ADDS delete:permission:jira (no module, scope, external host or trigger) and that is a subset of the access-removal variant', () => {
    const v = registry.variants['ops-recert']; expect(v.overlay).toBe('variants/ops-recert/overlay.json'); expect(existsSync(join(APP, v.doc))).toBe(true); for (const a of v.adapters) expect(existsSync(join(APP, a)), a).toBe(true);
    const m = readFileSync(join(APP, v.manifest), 'utf8'); expect(manifestDelta(shipped, m)).toMatchObject({ ok: true });
    expect(scopesOf(m).filter((s) => !scopesOf(shipped).includes(s))).toEqual(['delete:permission:jira']); const added = m.split('\n').filter((l) => !shipped.split('\n').includes(l) && !l.startsWith('#')); expect(added.map((l) => l.trim())).toEqual(['- delete:permission:jira']);
    const acc = scopesOf(readFileSync(join(APP, registry.variants['ops-access-removal'].manifest), 'utf8')); for (const s of scopesOf(m)) expect(acc.includes(s) || scopesOf(shipped).includes(s), s).toBe(true);
    expect(readFileSync(join(APP, v.doc), 'utf8')).toMatch(/delete:permission:jira/);
  });
  it('the build leaves the shipped shell and manifest byte-identical, stages only deps.ts, wires deps.opsRecert only, and is deterministic', () => {
    const SHELL = ['src/infra/enterprise/deps.ts', 'src/enterprise/scheduled.ts', 'src/infra/enterprise/forgeRuntime.ts', 'src/gadget-resolver.ts', 'manifest.yml']; const h = (r: string) => sha256(readFileSync(join(APP, r))); const before = SHELL.map(h);
    const a = run(); expect(a.r.ok, JSON.stringify(a.r)).toBe(true); expect(SHELL.map(h)).toEqual(before); expect(a.r.record).toMatchObject({ variant: 'ops-recert', nonProduction: true, deployed: false, signed: false }); expect(a.r.record.wires).toEqual(['deps.opsRecert']);
    const deps = readFileSync(join(a.out, 'app/src/infra/enterprise/deps.ts'), 'utf8'); expect(deps).toMatch(/composeRecertWiring/); expect(deps.split('\n').filter((l) => !/^\s*(\/\*|\*|\/\/)/.test(l)).join('\n')).not.toMatch(/opsAccess|opsJourney|opsRestore|opsDeploy|alerting/);
    expect(run().r.record.buildId).toBe(a.r.record.buildId);
  });
  it('production and the shipped app ids are refused', () => {
    expect(run({ env: 'production' }).r.ok).toBe(false); for (const id of registry.refuse.appIds) expect(run({ appId: `ari:cloud:ecosystem::app/${id}` }).r.ok).toBe(false);
  });
});
