#!/usr/bin/env node
// Deterministic CycloneDX 1.5 SBOM generated ONLY from a package-lock.json (offline; no network, no node_modules, no clock, no random ids).
//   node tools/procurement/gen_sbom.mjs [--write]      (default: print the drift status; --write regenerates the committed files)
// Scope: the RUNTIME set (npm's `dev !== true`), because that is what the shipped app installs. Development-only packages are counted in metadata, not listed. The serialNumber is derived from the lockfile digest.
// Component counts are facts of the lockfile: components = runtime package INSTANCES (a package installed at two paths counts twice); `distinctNames` counts distinct package names. A figure that does not appear here (for example 140) is not reproducible from the lockfile.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha256, parseLock, purlOf, hashOf, runtimeEntries, closureOfRoot, resolveDep } from './lock_lib.mjs';

const APP = resolve(new URL('../..', import.meta.url).pathname);
export const SBOM_TARGETS = Object.freeze([
  { lock: 'package-lock.json', out: 'docs/trust/generated/sbom_forge_app.cdx.json', note: 'Backend (Forge functions) runtime dependencies.' },
  { lock: 'src/gadget-ui/package-lock.json', out: 'docs/trust/generated/sbom_gadget_ui.cdx.json', note: 'Custom UI package: the lockfile marks only the runtime dependency of the UI package as non-dev; build-time packages that a bundler may embed in dist/app.js are NOT distinguished by a lockfile, so which of them are embedded is UNVERIFIED here.' },
]);

export function buildSbom(lockText, { note = '' } = {}) {
  const parsed = parseLock(lockText); const runtime = runtimeEntries(parsed); const lockSha = sha256(lockText);
  const ref = (e) => `${purlOf(e.name, e.version)}?path=${encodeURIComponent(e.path)}`;   // unique per installed instance
  const components = runtime.map((e) => {
    const h = hashOf(e.integrity);
    return { type: 'library', 'bom-ref': ref(e), name: e.name, version: e.version, purl: purlOf(e.name, e.version), ...(e.license ? { licenses: [{ expression: e.license }] } : {}), ...(h ? { hashes: [{ alg: h.alg, content: h.hex }] } : {}),
      properties: [{ name: 'ft:lockPath', value: e.path }, { name: 'ft:integrity', value: e.integrity ? 'present' : 'absent-in-lockfile' }, { name: 'ft:license', value: e.license ? 'declared-in-lockfile' : 'not-declared-in-lockfile' }] };
  });
  const dependencies = runtime.map((e) => ({ ref: ref(e), dependsOn: [...new Set(Object.keys({ ...e.dependencies, ...e.optionalDependencies, ...e.peerDependencies }).map((n) => resolveDep(runtime, e.path, n)).filter(Boolean))].sort().map((p) => ref(runtime.find((x) => x.path === p))) })).sort((a, b) => (a.ref < b.ref ? -1 : 1));
  const closure = closureOfRoot(parsed);
  const counts = { runtimeComponents: runtime.length, distinctNames: new Set(runtime.map((e) => e.name)).size, distinctNameVersions: new Set(runtime.map((e) => `${e.name}@${e.version}`)).size, developmentOnlyExcluded: parsed.entries.length - runtime.length, lockfileTotal: parsed.entries.length,
    runtimeWithoutIntegrity: runtime.filter((e) => !e.integrity).length, runtimeWithoutLicence: runtime.filter((e) => !e.license).length, runtimeEqualsRootClosure: closure.size === runtime.length && runtime.every((e) => closure.has(e.path)) };
  return { bomFormat: 'CycloneDX', specVersion: '1.5', serialNumber: `urn:uuid:${lockSha.slice(0, 8)}-${lockSha.slice(8, 12)}-4${lockSha.slice(13, 16)}-8${lockSha.slice(17, 20)}-${lockSha.slice(20, 32)}`, version: 1,
    metadata: { component: { type: 'application', 'bom-ref': `app:${parsed.name}@${parsed.version}`, name: parsed.name, version: parsed.version }, properties: [{ name: 'ft:lockfileSha256', value: lockSha }, { name: 'ft:lockfileVersion', value: String(parsed.lockfileVersion) }, { name: 'ft:scope', value: 'runtime (npm dev !== true)' }, { name: 'ft:generator', value: 'tools/procurement/gen_sbom.mjs (offline, lockfile only)' }, { name: 'ft:note', value: note }, ...Object.entries(counts).map(([k, v]) => ({ name: `ft:count:${k}`, value: String(v) }))] },
    components, dependencies };
}
export const renderSbom = (lockText, opts) => JSON.stringify(buildSbom(lockText, opts), null, 2) + '\n';

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  let drift = 0;
  for (const t of SBOM_TARGETS) {
    const want = renderSbom(readFileSync(join(APP, t.lock), 'utf8'), { note: t.note }); let have = ''; try { have = readFileSync(join(APP, t.out), 'utf8'); } catch { /* absent */ }
    if (process.argv.includes('--write')) { writeFileSync(join(APP, t.out), want); console.log(`[SBOM] wrote ${t.out}`); } else if (have !== want) { drift++; console.error(`[SBOM] DRIFT ${t.out} differs from ${t.lock}`); } else console.log(`[SBOM] OK ${t.out}`);
  }
  process.exit(drift ? 1 : 0);
}
