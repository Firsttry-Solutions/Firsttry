#!/usr/bin/env node
/**
 * R76 FORGECONTRACT: candidate configuration tooling. Two candidate configurations exist and are NEVER interchangeable:
 *   FREE               : the production manifest.yml as tracked (no app.licensing block) -> generated MANIFEST_LICENSING_ENABLED=false
 *   LICENSING_ENABLED  : a GENERATED variant of the free manifest with exactly `app.licensing.enabled: true` added -> true
 * The licensing-enabled variant is produced here from the free manifest (never edited into manifest.yml, never tracked by this tool) and carries its own manifest sha256.
 * `bind` produces a deterministic JSON "candidate binding" that ties app SHA, manifest sha256, generated licence-config sha256, build digest, package-lock sha256, @forge/* versions,
 * app id, environment and guard SHA together; `verifyBinding` recomputes every field from the actual inputs and fails on any mismatch (so a free binding cannot vouch for a licensing build).
 * Nothing here deploys, installs or calls the network. Usage:
 *   node tools/release/candidate_binding.mjs gen-licensing --out <path>                      (writes the licensing-enabled manifest variant derived from manifest.yml)
 *   node tools/release/candidate_binding.mjs bind --manifest <path> --environment <env> [--app-sha <sha>] [--app-id <uuid>] [--guard-sha <sha>] [--out <path>]
 *   node tools/release/candidate_binding.mjs verify --binding <path> --manifest <path> --environment <env> [--app-sha <sha>]   (appSha defaults to the tree's git HEAD)
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { licensingEnabledOf, render } from '../gen_licence_build_config.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PUBLIC_APP_ID = '21f0bae2-05f4-49ab-96a6-cc4f245bde86';
export const GUARD_SHA = 'a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd';
export const GEN_REL = 'src/build/licenceBuild.gen.ts';
export const BINDING_SCHEMA = 'firsttry.candidate-binding/1';
const ENVIRONMENTS = ['development', 'staging', 'production'];

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Free manifest -> licensing-enabled variant: inserts exactly `licensing:\n    enabled: true` into the app block (before its `runtime:` key). Fails closed on any surprise. */
export function deriveLicensingManifest(freeText) {
  if (licensingEnabledOf(freeText) !== false) throw new Error('SOURCE_MANIFEST_NOT_FREE');
  if (/^\s{2}licensing:/m.test(freeText)) throw new Error('SOURCE_MANIFEST_HAS_LICENSING_KEY');
  const lines = freeText.split('\n');
  const appAt = lines.findIndex((l) => l === 'app:');
  if (appAt < 0) throw new Error('APP_BLOCK_NOT_FOUND');
  let at = -1;
  for (let i = appAt + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && lines[i].trim() !== '') break; // left the app block
    if (lines[i] === '  runtime:') { at = i; break; }
  }
  if (at < 0) throw new Error('APP_RUNTIME_ANCHOR_NOT_FOUND');
  lines.splice(at, 0, '  licensing:', '    enabled: true');
  const out = lines.join('\n');
  if (licensingEnabledOf(out) !== true) throw new Error('DERIVED_MANIFEST_NOT_ENABLED');
  return out;
}

/** Source-closure build digest: sha256 over sorted (path, sha256) of every backend input file (src/**, excluding the gadget UI project and tests), with the licence config replaced by
 * the candidate's rendered content (so the digest depends on the manifest, not on whatever was generated last into the worktree), plus package-lock and tsconfig. */
export function sourceClosureDigest(root, genText) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const rel = relative(root, p).split(sep).join('/');
      if (rel === 'src/gadget-ui' || rel.startsWith('src/gadget-ui/')) continue;
      if (statSync(p).isDirectory()) walk(p); else files.push(rel);
    }
  };
  walk(join(root, 'src'));
  const extra = ['package-lock.json', 'tsconfig.json'].filter((f) => existsSync(join(root, f)));
  const entries = [...files, ...extra].filter((f) => f !== GEN_REL).map((f) => `${f}\0${sha256(readFileSync(join(root, f)))}`);
  entries.push(`${GEN_REL}\0${sha256(genText)}`);
  return sha256(entries.sort().join('\n'));
}

export function forgeSdkVersions(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const out = {};
  for (const [k, v] of Object.entries(lock.packages ?? {})) {
    const m = /^node_modules\/(@forge\/[^/]+)$/.exec(k);
    if (m) out[m[1]] = v.version;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Canonical JSON for the bindingDigest: recursive, RFC 8785 (JCS) profile, identical to src/shared/canonicalV2.ts (parity is tested by tests/release/canonicalParityR77.test.ts).
 * The former `JSON.stringify(o, Object.keys(o).sort())` was an array replacer that dropped every nested key (forgeSdk versions were NOT in the digest).
 * Refuses non-JSON values rather than hashing something else.
 */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export function canonical(v, seen = new Set()) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') { if (LONE.test(v)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(v); }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('CANONICAL_NON_FINITE'); return JSON.stringify(v); }
  if (typeof v !== 'object') throw new Error('CANONICAL_UNSUPPORTED_TYPE');
  if (seen.has(v)) throw new Error('CANONICAL_CYCLE');
  seen.add(v);
  try {
    if (Array.isArray(v)) return '[' + v.map((x) => canonical(x, seen)).join(',') + ']';
    const p = Object.getPrototypeOf(v); if (p !== Object.prototype && p !== null) throw new Error('CANONICAL_UNSUPPORTED_TYPE');
    return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => { if (LONE.test(k)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(k) + ':' + canonical(v[k], seen); }).join(',') + '}';
  } finally { seen.delete(v); }
}
export const DIGEST_SCHEME = 'hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only';

export function bind({ root = ROOT, manifestPath, environment, appSha, appId = PUBLIC_APP_ID, guardSha = GUARD_SHA }) {
  if (!ENVIRONMENTS.includes(environment)) throw new Error('ENVIRONMENT_INVALID');
  if (!/^[0-9a-f]{40}$/.test(guardSha) || guardSha !== GUARD_SHA) throw new Error('GUARD_SHA_MISMATCH'); // full 40-hex equality; a prefix never matches
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(appId)) throw new Error('APP_ID_INVALID');
  const sha = appSha ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('APP_SHA_INVALID');
  const manifestText = readFileSync(manifestPath, 'utf8');
  const enabled = licensingEnabledOf(manifestText);
  const genText = render(enabled, 'candidate-manifest');   // fixed label: the generated text must not depend on the scratch path chosen
  const lockText = readFileSync(join(root, 'package-lock.json'));
  const body = {
    schema: BINDING_SCHEMA,
    digestScheme: DIGEST_SCHEME,
    candidate: enabled ? 'LICENSING_ENABLED' : 'FREE',
    licensingEnabled: enabled,
    appSha: sha,
    appId,
    environment,
    guardSha,
    manifestSha256: sha256(manifestText),
    generatedLicenceConfigSha256: sha256(genText),
    buildDigest: sourceClosureDigest(root, genText),
    buildDigestKind: 'SOURCE_CLOSURE (src excluding gadget-ui, + package-lock + tsconfig; licence config from the manifest)',
    packageLockSha256: sha256(lockText),
    forgeSdk: forgeSdkVersions(root),
  };
  return { ...body, bindingDigest: sha256(canonical(body)) };
}

/** Recompute from the actual inputs; returns the list of mismatching fields (empty = the binding belongs to exactly this manifest/tree/config/environment).
 * The expected environment is REQUIRED (a binding minted for another environment never verifies), and appSha is taken from the tree (git HEAD of `root`, or an explicit expectAppSha),
 * never from the binding: a binding for a different commit is reported as a mismatch even when the source closures are byte-identical. */
export function verifyBinding(binding, { root = ROOT, manifestPath, expectEnvironment, expectAppSha, expectAppId = PUBLIC_APP_ID, expectGuardSha = GUARD_SHA }) {
  if (!ENVIRONMENTS.includes(expectEnvironment)) throw new Error('EXPECT_ENVIRONMENT_REQUIRED');
  const pre = [];
  if (binding.appId !== expectAppId) pre.push('appId');
  if (binding.guardSha !== expectGuardSha) pre.push('guardSha');
  if (binding.environment !== expectEnvironment) pre.push('environment');
  const treeSha = expectAppSha ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (binding.appSha !== treeSha) pre.push('appSha');
  if (pre.length) return pre;
  const fresh = bind({ root, manifestPath, environment: expectEnvironment, appSha: treeSha, appId: binding.appId, guardSha: binding.guardSha });
  return Object.keys(fresh).filter((k) => canonical({ v: fresh[k] }) !== canonical({ v: binding[k] }) && JSON.stringify(fresh[k]) !== JSON.stringify(binding[k]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  if (cmd === 'gen-licensing') {
    const out = arg('out'); if (!out) { console.error('--out required'); process.exit(2); }
    if (resolve(out) === resolve(ROOT, 'manifest.yml')) { console.error('REFUSED: never overwrite manifest.yml'); process.exit(2); }
    writeFileSync(out, deriveLicensingManifest(readFileSync(join(ROOT, 'manifest.yml'), 'utf8')));
    console.log(`wrote ${out}`);
  } else if (cmd === 'bind') {
    const b = bind({ manifestPath: resolve(arg('manifest') ?? 'manifest.yml'), environment: arg('environment'), appSha: arg('app-sha'), appId: arg('app-id'), guardSha: arg('guard-sha') });
    const text = JSON.stringify(b, null, 2) + '\n';
    if (arg('out')) writeFileSync(arg('out'), text); else process.stdout.write(text);
  } else if (cmd === 'verify') {
    const bad = verifyBinding(JSON.parse(readFileSync(arg('binding'), 'utf8')), { manifestPath: resolve(arg('manifest')), expectEnvironment: arg('environment'), expectAppSha: arg('app-sha') });
    if (bad.length) { console.error(`BINDING_MISMATCH: ${bad.join(',')}`); process.exit(1); }
    console.log('BINDING_OK');
  } else { console.error('usage: gen-licensing|bind|verify'); process.exit(2); }
}
