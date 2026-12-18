/**
 * R77 provenance: a real export carries the collector build identity (appVersion, buildSha) in evidence.json collection.collector, taken from the GENERATED build identity module
 * (src/build/buildIdentityBackend.gen.ts, fail-closed generator). It is never null, never empty and never the literal 'unknown' when the module is generated. manifest.json has no
 * appVersion/buildSha fields at all (a reader of the manifest alone sees no build identity; the identity is in evidence.json, which the manifest hashes).
 * The only unknown value the product can emit is the explicit string 'unknown' (reporting.ts, when a generated constant is empty); it is never fabricated.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { BACKEND_APP_VERSION, BACKEND_GIT_SHA_SHORT } from '../../src/build/buildIdentityBackend.gen';

process.env.FT_VERIFY_NO_MAIN = '1';
const ROOT = join(__dirname, '../..');
let readZip: (b: Buffer) => { entries: Map<string, Buffer> }; let zip: Buffer;
beforeAll(async () => {
  readZip = ((await import('../../tools/verify_evidence_pack.mjs')) as any).readZip;
  const w = await seedExportWorld('bid', 'installation-build-identity'); const r = await exportBytes(w); expect(r.zip).not.toBeNull(); zip = r.zip!;
}, 600_000);

describe('export build identity provenance', () => {
  it('the generated identity module has real values (not empty, not unknown)', () => {
    expect(BACKEND_APP_VERSION).toMatch(/^\d+\.\d+\.\d+/); expect(BACKEND_GIT_SHA_SHORT).toMatch(/^[0-9a-f]{7}$/);
  });
  it('evidence.json collector carries exactly the generated identity; manifest.json has no appVersion/buildSha fields', () => {
    const e = readZip(zip).entries; const ev = JSON.parse(e.get('evidence.json')!.toString()); const man = JSON.parse(e.get('manifest.json')!.toString());
    expect(ev.collection.collector).toEqual({ appVersion: BACKEND_APP_VERSION, buildSha: BACKEND_GIT_SHA_SHORT });
    for (const v of Object.values(ev.collection.collector)) expect(v).not.toMatch(/^(null|undefined|unknown|)$/i);
    expect(Object.keys(man)).not.toContain('appVersion'); expect(Object.keys(man)).not.toContain('buildSha');
  });
  it('the production wiring uses the generated constants and falls back only to the explicit string unknown; the generator is fail-closed and runs before test and build', () => {
    expect(readFileSync(join(ROOT, 'src/resolvers/enterprise/modules/reporting.ts'), 'utf8')).toContain("build: { appVersion: BACKEND_APP_VERSION || 'unknown', buildSha: BACKEND_GIT_SHA_SHORT || 'unknown' }");
    const gen = readFileSync(join(ROOT, 'tools/gen_backend_build_identity.mjs'), 'utf8'); expect(gen).toMatch(/FAIL-CLOSED/); expect(gen).toContain('process.exit(1)');
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')); for (const k of ['pretest', 'prebuild:ts']) expect(pkg.scripts[k], k).toContain('gen_build_artifacts.mjs');
  });
});
