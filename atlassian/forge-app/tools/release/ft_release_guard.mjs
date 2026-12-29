#!/usr/bin/env node
// FirstTry Forge release guard v5 (fail-closed). See README.md. v5 = v4 + (1) a named, owner-approved BUILD TAG (forge build --tag T, then forge deploy --tag T) and
// (2) a production interlock that refuses to deploy while an authorised-test point-ceiling setting exists in the production environment.
// The checked-in manifest keeps the DEVELOPMENT app id and is never edited. The target app id is injected only into a
// minimal temporary workspace that is deleted afterwards. Default mode is a dry run.
//
//   node ft_release_guard.mjs --target dev|public --env development|staging|production
//        --expect-sha <application 40-hex> --expect-guard-sha <guard 40-hex> --repo <candidate checkout>
//        --approval <approval JSON tracked in the guard repository> [--verify-remote] [--print-assets-digest]
//        [--require-signed-approval] [--approve-rule MAJOR_VERSION_RULE] [--execute] [--keep-workspace]
//        [--manifest <path relative to atlassian/forge-app>]   non-production only; the approval must bind manifestPath + manifestSha256
//        --build-tag <tag>   REQUIRED: the approval must carry the same buildTag; the guard builds with it and deploys exactly that build
//        [--ledger-dir <dir> --claim-proof <file>] [--allowed-signers <file>] [--print-binding]   (R77) one-time-use ledger location; print the derived binding fields an approval must carry
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, lstatSync, existsSync, mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { tmpdir, homedir } from 'node:os';
import { join, resolve, dirname, relative, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGETS = {
  dev: { appId: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', developerSpaceId: '6d2abb3d-da15-44b9-b94d-61236ac2099c', marketplaceApp: null, envIds: {} },
  public: {
    appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86', developerSpaceId: '42bd890c-aab7-448a-8c65-d4d771e54ad1', marketplaceApp: 'com.firsttry.audit-evidence-jira',
    envIds: { development: '82bbb669-8bf7-4677-980d-1097d82b6c4a', staging: 'b4f77793-245c-413b-805f-50a3576ecb79', production: '1cbac178-8cf3-49cc-aa81-74f7401b96c6' },
  },
};
const REMOTE_ENV_KEY = { development: 'default', staging: 'staging', production: 'production' };
const MANIFEST_DEV_ID = TARGETS.dev.appId;
const ENVS = ['development', 'staging', 'production'];
// Only what a Forge deploy needs is copied into the workspace; docs, tests and anything else stay behind.
const COPY_FILES = ['manifest.yml', 'package.json', 'package-lock.json', '.npmrc', '.nvmrc'];
const COPY_DIRS = ['src', 'node_modules'];
const EXCLUDE_RE = /(^|\/)(\.git|__tests__|\.cache)(\/|$)|(^|\/)src\/gadget-ui\/node_modules(\/|$)/;

// v5: a deployment is identified by a tag chosen in the approval. `forge deploy list` then shows it as buildTag, which the install workflow compares with the approval.
// Lower case only (the Forge CLI treats tags case-insensitively, so two spellings must never name two builds): first character alphanumeric, then [a-z0-9._-], at most 64.
const BUILD_TAG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// v5: authorised-test settings that must never exist in production (they raise the per-hour point cap above the approved baseline, for one named test site only).
const TEST_CEILING_KEYS = ['FT_TEST_POINT_CEILING', 'FT_TEST_CEILING_SITE'];
// v6: what this guard trusts is written HERE, as constants, and nowhere else. There is no environment variable, option or file that changes the identity service or the signer:
//  - the remote identity lookup always goes to GRAPHQL_URL (the former FT_GUARD_TEST_GRAPHQL_URL override is REFUSED when set, so a test endpoint can never answer for a real release);
//  - a release (--execute) needs the approval commit to be signed by the pinned owner key: the allowed-signers file given with --allowed-signers must hash to PINNED_SIGNERS_SHA256 and the verified signature must be
//    made by PINNED_SIGNER_FINGERPRINT. Tests exercise the real code by running a COPY of this file whose constants are replaced (see ft_release_guard.test.mjs), never through a runtime switch.
const GRAPHQL_URL = 'https://api.atlassian.com/graphql';
const PINNED_SIGNERS_SHA256 = '7b66d06a84449b8037771615f362e5bf95939f4324b02eed38b955fe41d0970d';
const PINNED_SIGNER_FINGERPRINT = 'SHA256:nGAjhLmESjDMqo+7lvXX/DsWlgGSVUXVgeiZFmCrAWo';
const fail = (msg) => { console.error('REFUSED: ' + msg); process.exit(2); };
if (process.env.FT_GUARD_TEST_GRAPHQL_URL !== undefined) fail('FT_GUARD_TEST_GRAPHQL_URL is set: the release guard has no test endpoint (v6); unset it');
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (n) => process.argv.includes('--' + n);
const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function assetsDigest(distDir) {
  const files = [];
  (function walk(d) { for (const n of readdirSync(d).sort()) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(distDir);
  return sha256(files.map((f) => `${relative(distDir, f).split(sep).join('/')}\0${sha256(readFileSync(f))}\n`).join(''));
}


// ---- R77 licence-configuration binding -------------------------------------------------------------------------------------------------------------------------------------
// The generated, gitignored src/build/licenceBuild.gen.ts is a pure function of the manifest being deployed (tools/gen_licence_build_config.mjs: app.licensing.enabled, absent => false).
// The guard DERIVES the expected file from the exact manifest bytes and compares the file in the deploy tree byte-for-byte; nothing about it is trusted from the approval or the tree.
const GEN_REL = 'src/build/licenceBuild.gen.ts';
const renderGen = (enabled, label) => `/* GENERATED by tools/gen_licence_build_config.mjs from ${label}: do not edit, do not commit. */\nexport const MANIFEST_LICENSING_ENABLED: boolean = ${enabled ? 'true' : 'false'};\n`;
// Strict, dependency-free reader for app.licensing.enabled with the same semantics as licensingEnabledOf(): absent/null block or absent key => false; non-boolean or malformed => refuse.
// Anything it cannot read unambiguously (tabs, flow style, duplicate keys, quoted booleans) is refused rather than guessed.
function licensingEnabledOfManifest(text, appDir) {
  if (/\t/.test(text)) throw new Error('manifest contains tab characters: licensing block cannot be read unambiguously');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const appAt = lines.findIndex((l) => /^app:\s*(#.*)?$/.test(l));
  if (appAt < 0) throw new Error('manifest has no app: block');
  const block = [];
  for (let i = appAt + 1; i < lines.length; i++) { if (/^\S/.test(lines[i]) && !lines[i].startsWith('#')) break; block.push(lines[i]); }
  const lic = block.map((l, i) => [l, i]).filter(([l]) => /^ {2}licensing\s*:/.test(l));
  let enabled = false;
  if (lic.length > 1) throw new Error('manifest has more than one app.licensing key');
  if (lic.length === 1) {
    const [line, at] = lic[0];
    const rest = line.replace(/^ {2}licensing\s*:/, '').replace(/\s+#.*$/, '').trim();
    if (rest !== '') { if (rest === 'null' || rest === '~') enabled = false; else throw new Error('app.licensing must be a block mapping'); }
    else {
      const keys = [];
      for (let i = at + 1; i < block.length; i++) { const l = block[i]; if (l.trim() === '' || l.trim().startsWith('#')) continue; if (!/^ {3,}/.test(l)) break; keys.push(l); }
      const en = keys.filter((l) => /^ {4}enabled\s*:/.test(l));
      if (en.length > 1) throw new Error('app.licensing.enabled is duplicated');
      if (en.length === 1) {
        const v = en[0].replace(/^ {4}enabled\s*:/, '').replace(/\s+#.*$/, '').trim();
        if (v !== 'true' && v !== 'false') throw new Error('app.licensing.enabled is not a plain boolean');
        enabled = v === 'true';
      }
    }
  }
  try { // defence in depth: when the candidate ships the YAML parser the build uses, it must agree with the strict reader
    const { parse } = createRequire(join(appDir, 'package.json'))('yaml');
    const m = parse(text); const l = m?.app?.licensing; const y = l && typeof l === 'object' && !Array.isArray(l) && typeof l.enabled === 'boolean' ? l.enabled : false;
    if (y !== enabled) throw new Error('strict manifest reader and the yaml parser disagree on app.licensing.enabled');
  } catch (e) { if (/disagree/.test(e.message)) throw e; }
  return enabled;
}
// Source-closure digest, byte-compatible with tools/release/candidate_binding.mjs sourceClosureDigest(): src excluding the gadget UI project, + package-lock + tsconfig.json,
// the licence config taken from genText (the candidate's derived rendering). deploy=true additionally drops what the workspace copy excludes, so both sides can be compared.
function closureDigest(root, genText, deploy = false) {
  const files = [];
  (function walk(dir) {
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n), rel = relative(root, p).split(sep).join('/');
      if (rel === 'src/gadget-ui' || rel.startsWith('src/gadget-ui/')) continue;
      if (deploy && EXCLUDE_RE.test(rel)) continue;
      statSync(p).isDirectory() ? walk(p) : files.push(rel);
    }
  })(join(root, 'src'));
  const extra = ['package-lock.json', 'tsconfig.json'].filter((f) => existsSync(join(root, f)));
  const entries = [...files, ...extra].filter((f) => f !== GEN_REL).map((f) => `${f}\0${sha256(readFileSync(join(root, f)))}`);
  entries.push(`${GEN_REL}\0${sha256(genText ?? readFileSync(join(root, GEN_REL)))}`);
  return sha256(entries.sort().join('\n'));
}
// ---- R77 binding digest (hv:2) ----------------------------------------------------------------------------------------------------------------------------------------------
// Independent re-implementation of tools/release/candidate_binding.mjs canonical() / bind() body. The approval must carry digestScheme and bindingDigest and the guard recomputes both
// from the tree: a legacy (hv:1, top-level-only) or otherwise different digest is refused. Constants below must equal candidate_binding.mjs; any change there needs a new guard commit.
const BINDING_SCHEMA = 'firsttry.candidate-binding/1';
const DIGEST_SCHEME = 'hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only';
const BUILD_DIGEST_KIND = 'SOURCE_CLOSURE (src excluding gadget-ui, + package-lock + tsconfig; licence config from the manifest)';
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function canonical(v, seen = new Set()) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') { if (LONE.test(v)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(v); }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('CANONICAL_NON_FINITE'); return JSON.stringify(v); }
  if (typeof v !== 'object') throw new Error('CANONICAL_UNSUPPORTED_TYPE');
  if (seen.has(v)) throw new Error('CANONICAL_CYCLE');
  seen.add(v);
  try {
    if (Array.isArray(v)) return '[' + v.map((x) => canonical(x, seen)).join(',') + ']';
    const pr = Object.getPrototypeOf(v); if (pr !== Object.prototype && pr !== null) throw new Error('CANONICAL_UNSUPPORTED_TYPE');
    return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => { if (LONE.test(k)) throw new Error('CANONICAL_LONE_SURROGATE'); return JSON.stringify(k) + ':' + canonical(v[k], seen); }).join(',') + '}';
  } finally { seen.delete(v); }
}
function forgeSdkOf(lockBytes) {
  const out = {};
  for (const [k, v] of Object.entries(JSON.parse(lockBytes.toString('utf8')).packages ?? {})) { const m = /^node_modules\/(@forge\/[^/]+)$/.exec(k); if (m) out[m[1]] = v.version; }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
function readGen(root) {
  const p = join(root, GEN_REL);
  if (!existsSync(p)) throw new Error(`generated licence config is missing: ${GEN_REL} (run tools/gen_licence_build_config.mjs --manifest <manifest> before building)`);
  if (lstatSync(p).isSymbolicLink() || !lstatSync(p).isFile()) throw new Error('generated licence config is not a regular file');
  return readFileSync(p);
}
function checkGen(root, expectedText) {
  if (!readGen(root).equals(Buffer.from(expectedText, 'utf8'))) throw new Error('generated licence config differs from the configuration derived from the deployed manifest');
}

const target = arg('target'), env = arg('env'), sha = arg('expect-sha'), guardSha = arg('expect-guard-sha');
if (!target || !TARGETS[target]) fail('--target must be dev or public');
if (!ENVS.includes(env || '')) fail('--env must be development, staging or production');
if (!/^[0-9a-f]{40}$/.test(sha || '')) fail('--expect-sha must be a full 40-hex application commit SHA');
if (!/^[0-9a-f]{40}$/.test(guardSha || '')) fail('--expect-guard-sha must be a full 40-hex release guard commit SHA');
const buildTag = arg('build-tag');
if (typeof buildTag !== 'string' || !BUILD_TAG_RE.test(buildTag)) fail('--build-tag is required and must match ^[a-z0-9][a-z0-9._-]{0,63}$ (lower case)');
const t = TARGETS[target];
if (target === 'dev' && env === 'production') fail('production of the development application is not an approved release path');

// 1. The guard is pinned separately from the application.
const guardDir = dirname(fileURLToPath(import.meta.url));
const guardRepo = git(guardDir, 'rev-parse', '--show-toplevel');
if (git(guardRepo, 'rev-parse', 'HEAD') !== guardSha) fail('release guard HEAD is not the pinned --expect-guard-sha');
if (git(guardRepo, 'status', '--porcelain')) fail('release guard repository has uncommitted or untracked changes');

// 2. Application candidate: exact SHA, no tracked changes and no untracked non-ignored files.
const repo = resolve(arg('repo') || process.cwd());
const appDir = join(repo, 'atlassian', 'forge-app');
if (git(repo, 'rev-parse', 'HEAD') !== sha) fail('candidate HEAD is not the expected application SHA');
if (git(repo, 'status', '--porcelain', '--untracked-files=all', '--', 'atlassian/forge-app')) fail('atlassian/forge-app has tracked changes or untracked non-ignored files');

// 3. Owner approval record: a file committed in the guard repository, naming this exact release.
const approvalPath = arg('approval');
if (!approvalPath) fail('--approval <file tracked in the release guard repository> is required');
const approvalAbs = resolve(approvalPath);
const approvalRel = relative(guardRepo, approvalAbs);
if (approvalRel.startsWith('..')) fail('approval file must live inside the release guard repository');
try { git(guardRepo, 'ls-files', '--error-unmatch', '--', approvalRel); } catch { fail('approval file is not tracked in the release guard repository'); }
// v6: a release (--execute) ALWAYS needs the pinned-key signature, whether or not --require-signed-approval was also given; the dry run keeps the older optional check.
if (flag('execute') || flag('require-signed-approval')) {
  const signersArg = arg('allowed-signers');
  if (!signersArg || signersArg.startsWith('--')) fail('--allowed-signers <file> is required with --execute or --require-signed-approval (the pinned owner signers file)');
  let signersBytes; try { signersBytes = readFileSync(resolve(signersArg)); } catch { fail('--allowed-signers file is not readable'); }
  if (sha256(signersBytes) !== PINNED_SIGNERS_SHA256) fail('--allowed-signers file does not hash to the pinned SHA-256');
  const approvalCommitSha = git(guardRepo, 'log', '-1', '--format=%H', '--', approvalRel);
  const v = spawnSync('git', ['-C', guardRepo, '-c', 'gpg.format=ssh', '-c', 'gpg.ssh.program=ssh-keygen', '-c', `gpg.ssh.allowedSignersFile=${resolve(signersArg)}`, 'verify-commit', '--raw', approvalCommitSha], { encoding: 'utf8' });
  const said = `${v.stderr || ''}${v.stdout || ''}`;
  if (v.status !== 0 || !/Good "git" signature/.test(said)) fail('approval commit is not signature-verified against the pinned signers file');
  if (!said.includes(`key ${PINNED_SIGNER_FINGERPRINT}`)) fail('approval commit is not signed by the pinned owner key (fingerprint differs)');
}
let approval; try { approval = JSON.parse(readFileSync(approvalAbs, 'utf8')); } catch { fail('approval file is not valid JSON'); }
for (const [k, v] of Object.entries({ applicationSha: sha, target, appId: t.appId, environment: env })) if (approval[k] !== v) fail(`approval field ${k} does not equal the requested release`);
if (!approval.approvedBy || !approval.approvedAt) fail('approval must record approvedBy and approvedAt');
if (typeof approval.buildTag !== 'string' || !BUILD_TAG_RE.test(approval.buildTag)) fail('approval must carry a valid buildTag (v5): an untagged release cannot be identified afterwards');
if (approval.buildTag !== buildTag) fail('--build-tag does not equal the approved buildTag');
// The approval file is itself committed in the guard repository, so it cannot name the commit that contains it. It names the guard CODE commit it was approved against: that commit must be
// HEAD or an ancestor of the pinned HEAD and this guard file must be byte-identical to that commit's version (anything else, including a later edit of the guard, voids the approval).
if (!/^[0-9a-f]{40}$/.test(approval.guardSha || '')) fail('approval guardSha must be a full 40-hex guard commit SHA');
{
  const guardRel = relative(guardRepo, fileURLToPath(import.meta.url)).split(sep).join('/');
  try {
    execFileSync('git', ['-C', guardRepo, 'merge-base', '--is-ancestor', approval.guardSha, guardSha], { stdio: 'ignore' });
    execFileSync('git', ['-C', guardRepo, 'diff', '--quiet', approval.guardSha, guardSha, '--', guardRel], { stdio: 'ignore' });
  } catch { fail('approval guardSha is not the pinned guard commit or an ancestor with an identical guard file'); }
}
if (typeof approval.approvalId !== 'string' || !/^[A-Za-z0-9._-]{16,128}$/.test(approval.approvalId)) fail('approval needs a unique approvalId (16-128 chars of [A-Za-z0-9._-])');
if (!(Date.parse(approval.expiresAt) > Date.now())) fail('approval has no valid future expiresAt (expired or missing)');
if (t.envIds[env] ? approval.environmentId !== t.envIds[env] : !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(approval.environmentId || '')) fail('approval environmentId does not equal the environment UUID of the requested release');
// v6: a custom ledger directory (the CI runner's temp directory does not survive the run) is accepted ONLY together with a checked durable claim: --claim-proof is the record the workflow's claim gate wrote after it
// found the one-time claim in the repository (deploy_gate PASS) for exactly this approval and candidate. Without it the default per-user ledger is used.
const ledgerArg = arg('ledger-dir');
if (ledgerArg !== undefined) {
  const proofArg = arg('claim-proof');
  if (!proofArg || proofArg.startsWith('--')) fail('--ledger-dir needs --claim-proof <file> from the durable claim gate');
  let proof; try { proof = JSON.parse(readFileSync(resolve(proofArg), 'utf8')); } catch { fail('--claim-proof is not readable JSON'); }
  if (!proof || proof.deploy_gate !== 'PASS' || proof.approvalId !== approval.approvalId || proof.candidate !== sha) fail('--claim-proof does not show a passed durable claim for this approval and candidate');
}
const ledgerDir = resolve(ledgerArg || join(homedir(), '.ft-release-guard', 'consumed'));
const ledgerFile = join(ledgerDir, sha256(approval.approvalId) + '.json');
if (existsSync(ledgerFile)) fail('approval was already consumed by an earlier execute: a new approval record is required');
if (target === 'public' && env === 'production' && approval.productionReleaseApproved !== true) fail('public production needs productionReleaseApproved true in the approval record');

// 4. Manifest selection, identity and built assets bound to the approved digests and to the application SHA.
// Default manifest is manifest.yml and the approval must then carry NO manifest fields (backwards compatible). A non-default manifest is allowed ONLY for a
// non-production environment, only when explicitly requested with --manifest, and only when the approval names exactly that path and its SHA-256. The guard
// itself reads the bytes once, hashes them against the approval, and later writes that same text into the workspace: there is no manual substitution path.
const DEFAULT_MANIFEST = 'manifest.yml';
const manifestArg = arg('manifest');
const wantsVariant = manifestArg !== undefined && manifestArg !== DEFAULT_MANIFEST;
if (process.argv.includes('--manifest') && (manifestArg === undefined || manifestArg.startsWith('--'))) fail('--manifest needs a path');
const hasManifestFields = approval.manifestPath !== undefined || approval.manifestSha256 !== undefined;
if (env === 'production' && (manifestArg !== undefined || hasManifestFields)) fail('production releases accept only the default manifest.yml: --manifest and approval manifest fields are refused');
let manifestFile = DEFAULT_MANIFEST;
if (wantsVariant) {
  if (isAbsolute(manifestArg) || manifestArg.split(/[\\/]/).includes('..') || !/^manifest[A-Za-z0-9._-]*\.yml$/.test(manifestArg)) fail('--manifest must be a manifest*.yml file name inside atlassian/forge-app (no path separators, no ..)');
  manifestFile = manifestArg;
  const abs = join(appDir, manifestFile);
  if (!existsSync(abs) || lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isFile()) fail('--manifest file is missing or is a symbolic link');
  try { git(repo, 'ls-files', '--error-unmatch', '--', `atlassian/forge-app/${manifestFile}`); } catch { fail('--manifest file is not tracked in the candidate repository'); }
}
const manifestBytes = readFileSync(join(appDir, manifestFile));
const manifestSha = sha256(manifestBytes);
if (wantsVariant) {
  if (approval.manifestPath !== manifestFile) fail('approval manifestPath does not equal the requested --manifest');
  if (approval.manifestSha256 !== manifestSha) fail('manifest SHA-256 does not equal the approved manifestSha256');
} else if (hasManifestFields) fail('approval names a manifest but --manifest was not given (default manifest.yml needs an approval without manifest fields)');
const manifest = manifestBytes.toString('utf8');
const ids = [...manifest.matchAll(/ari:cloud:ecosystem::app\/([0-9a-f-]{36})/g)].map((m) => m[1]);
if (ids.length !== 1) fail(`manifest must contain exactly one app id, found ${ids.length}`);
if (ids[0] !== MANIFEST_DEV_ID) fail(`checked-in manifest app id ${ids[0]} is not the development application`);
const dist = join(appDir, 'src', 'gadget-ui', 'dist');
if (!existsSync(join(dist, 'index.html'))) fail('built UI missing: src/gadget-ui/dist/index.html');
const digest = assetsDigest(dist);
if (flag('print-assets-digest')) { console.log('ASSETS_SHA256=' + digest); process.exit(0); }
let enabled, genExpected, genCanon, lockBytes;
try {
  enabled = licensingEnabledOfManifest(manifest, appDir);
  genExpected = renderGen(enabled, manifestFile);
  genCanon = renderGen(enabled, 'candidate-manifest');   // fixed label, identical to candidate_binding.mjs
  checkGen(appDir, genExpected);
  if (!existsSync(join(appDir, 'package-lock.json'))) throw new Error('package-lock.json is missing');
  lockBytes = readFileSync(join(appDir, 'package-lock.json'));
} catch (e) { fail(e.message); }
const derived = { applicationSha: sha, guardSha, appId: t.appId, environmentId: approval.environmentId, deployedManifestSha256: manifestSha, licensingEnabled: enabled,
  generatedLicenceConfigSha256: sha256(genCanon), buildDigest: closureDigest(appDir, genCanon), packageLockSha256: sha256(lockBytes), assetsSha256: digest };
const bindingBody = { schema: BINDING_SCHEMA, digestScheme: DIGEST_SCHEME, candidate: enabled ? 'LICENSING_ENABLED' : 'FREE', licensingEnabled: enabled, appSha: sha, appId: t.appId, environment: env,
  guardSha: approval.guardSha, manifestSha256: manifestSha, generatedLicenceConfigSha256: derived.generatedLicenceConfigSha256, buildDigest: derived.buildDigest, buildDigestKind: BUILD_DIGEST_KIND,
  packageLockSha256: derived.packageLockSha256, forgeSdk: forgeSdkOf(lockBytes) };
derived.digestScheme = DIGEST_SCHEME; derived.bindingDigest = sha256(canonical(bindingBody));
if (flag('print-binding')) { console.log(JSON.stringify(derived, null, 2)); process.exit(0); }
if (approval.assetsSha256 !== digest) fail('built UI assets digest does not equal the approved assetsSha256');
for (const k of ['deployedManifestSha256', 'licensingEnabled', 'generatedLicenceConfigSha256', 'buildDigest', 'packageLockSha256'])
  if (approval[k] !== derived[k]) fail(`approval ${k} does not equal the value derived from the deployed manifest and tree`);
if (approval.digestScheme !== DIGEST_SCHEME) fail('approval digestScheme is missing or is not the current scheme (legacy hv:1 bindings are refused)');
if (typeof approval.bindingDigest !== 'string' || approval.bindingDigest !== derived.bindingDigest) fail('approval bindingDigest does not equal the value recomputed from the tree (digest scheme hv:2)');
const hay = readdirSync(dist).filter((f) => /\.(html|js)$/.test(f)).map((f) => readFileSync(join(dist, f), 'utf8')).join('\n');
if (!hay.includes(sha)) fail('built UI does not contain the application SHA as its build identity');

// 5. Remote identity, including the exact environment UUID.
async function verifyRemote() {
  const email = process.env.FORGE_EMAIL, token = process.env.FORGE_API_TOKEN;
  if (!email || !token) fail('--verify-remote needs FORGE_EMAIL and FORGE_API_TOKEN');
  const url = GRAPHQL_URL;
  const q = 'query G($id:ID!){ app(id:$id){ id developerSpaceId marketplaceApp{appKey} environmentsPage(first:10){nodes{id key}} } }';
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64') },
    body: JSON.stringify({ operationName: 'G', query: q, variables: { id: `ari:cloud:ecosystem::app/${t.appId}` } }) });
  const a = (await res.json())?.data?.app;
  if (!a) fail('remote identity lookup returned no app');
  if (a.id !== `ari:cloud:ecosystem::app/${t.appId}`) fail('remote app id differs from the expected target');
  if (a.developerSpaceId !== t.developerSpaceId) fail('remote developer space differs from the expected one');
  if ((a.marketplaceApp?.appKey ?? null) !== t.marketplaceApp) fail('remote Marketplace association differs from the expected target');
  const node = (a.environmentsPage?.nodes ?? []).find((n) => n.key === REMOTE_ENV_KEY[env]);
  if (!node) fail(`remote app has no ${env} environment`);
  if (t.envIds[env] && node.id !== t.envIds[env]) fail(`remote ${env} environment id is not the expected UUID`);
  if (node.id !== approval.environmentId) fail(`remote ${env} environment id does not equal the approved environmentId`);
  console.log(`remote identity verified (environment ${node.id})`);
}

console.log(`PLAN buildTag=${buildTag} target=${target} app=${t.appId} environment=${env} sha=${sha} guard=${guardSha} assets=${digest} manifest=${manifestFile} manifestSha256=${manifestSha}`);
if (flag('verify-remote')) await verifyRemote();
if (flag('execute') && !flag('verify-remote')) fail('--execute requires --verify-remote');

// 5b. Read-only interlocks (v5), run with the forge CLI (16.2.0 documents `build --tag`, `deploy --tag`, `build list --json`, `variables list --json`). Every check fails closed: an empty answer, a non-zero exit,
// output that is not the expected JSON list, or an entry it cannot read is a refusal, never a pass. Values of variables are never read or printed; only exact key names.
function forgeJson(cwd, args, what) {
  let out; try { out = execFileSync('forge', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { throw new Error(`${what}: the forge command failed`); }
  if (typeof out !== 'string' || out.trim() === '') throw new Error(`${what}: empty answer`);
  let v; try { v = JSON.parse(out); } catch { throw new Error(`${what}: the answer is not JSON`); }
  if (!Array.isArray(v)) throw new Error(`${what}: the answer is not a list`);
  return v;
}
/** Exact names in a `forge variables list --json` answer (CLI 16.2.0: [{encrypted,key,value}]): ONLY an object with a non-empty string `key` is accepted; a string entry, a `name` field or anything else is unreadable (refusal). Values are never read. */
function variableNames(list) {
  return list.map((e) => { if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.key !== 'string' || e.key === '') throw new Error('production variables: an entry has no readable key'); return e.key; });
}
function assertNoTestCeilingInProduction(cwd) {
  if (env !== 'production') return;
  const names = variableNames(forgeJson(cwd, ['variables', 'list', '--environment', 'production', '--json'], 'production variables'));
  const present = TEST_CEILING_KEYS.filter((k) => names.includes(k));
  if (present.length > 0) throw new Error(`production deploy refused: authorised-test setting(s) present in production: ${present.join(', ')}`);
}
/** `forge build list` shows 25 entries by default; ask for the maximum and refuse a list that long (it may be cut off, so absence of a tag could not be proven). */
const BUILD_LIST_LIMIT = 1000;
/** Builds with exactly this tag (case-insensitive) from `forge build list --limit 1000 --json` (CLI 16.2.0: [{createdAt,tag,createdBy}]). Every entry must be an object with a non-empty string tag, else refusal. The list itself is never printed. */
function tagEntries(cwd, tag) {
  const list = forgeJson(cwd, ['build', 'list', '--limit', String(BUILD_LIST_LIMIT), '--json'], 'build list');
  if (list.length >= BUILD_LIST_LIMIT) throw new Error(`build list: ${BUILD_LIST_LIMIT} or more entries, the list may be truncated`);
  return list.filter((e) => { if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.tag !== 'string' || e.tag === '') throw new Error('build list: an entry has no non-empty string tag'); return e.tag.toLowerCase() === tag; });
}
const runStartedMs = Date.now();
/** The new build: exactly one entry with the tag, and its createdAt is a valid time that does not predate this run (an old build carrying the tag cannot be mistaken for this run's). */
function assertBuiltInThisRun(cwd, tag) {
  const m = tagEntries(cwd, tag);
  if (m.length !== 1) throw new Error('after the build the tag is not present exactly once: not deploying');
  const t = typeof m[0].createdAt === 'string' ? Date.parse(m[0].createdAt) : NaN;
  if (!Number.isFinite(t)) throw new Error('after the build the tag entry has no valid createdAt: not deploying');
  if (t < runStartedMs) throw new Error('after the build the tag entry predates this run: not deploying');
}

// 6. Minimal workspace with the target id, always removed afterwards.
const tmp = mkdtempSync(join(tmpdir(), 'ft-release-'));
let code = 0;
try {
  for (const f of COPY_FILES) if (existsSync(join(appDir, f))) cpSync(join(appDir, f), join(tmp, f));
  for (const n of readdirSync(appDir)) if (n.startsWith('tsconfig') && n.endsWith('.json')) cpSync(join(appDir, n), join(tmp, n));
  for (const d of COPY_DIRS) if (existsSync(join(appDir, d))) cpSync(join(appDir, d), join(tmp, d), { recursive: true, filter: (s) => !EXCLUDE_RE.test(s.split(sep).join('/')) });
  const overlaid = manifest.replace(MANIFEST_DEV_ID, t.appId);
  const after = [...overlaid.matchAll(/ari:cloud:ecosystem::app\/([0-9a-f-]{36})/g)].map((m) => m[1]);
  if (after.length !== 1 || after[0] !== t.appId) throw new Error('overlay failed its own identity check');
  if (overlaid.replace(t.appId, MANIFEST_DEV_ID) !== manifest || sha256(Buffer.from(manifest, 'utf8')) !== manifestSha) throw new Error('workspace manifest differs from the approved manifest');
  writeFileSync(join(tmp, 'manifest.yml'), overlaid);
  // Everything that will actually be deployed is re-verified in the workspace, and again immediately before forge runs.
  const verifyWorkspace = () => {
    if (assetsDigest(join(tmp, 'src', 'gadget-ui', 'dist')) !== digest) throw new Error('copied assets differ from the approved digest');
    checkGen(tmp, genExpected);
    if (sha256(readFileSync(join(tmp, 'package-lock.json'))) !== derived.packageLockSha256) throw new Error('workspace package-lock.json differs from the approved packageLockSha256');
    if (closureDigest(tmp, null, true) !== closureDigest(appDir, readGen(appDir), true)) throw new Error('workspace source closure differs from the verified candidate tree');
    if (sha256(readFileSync(join(tmp, 'manifest.yml'))) !== sha256(Buffer.from(overlaid, 'utf8'))) throw new Error('workspace manifest changed after verification');
  };
  verifyWorkspace();
  console.log(`workspace verified: ${tmp}`);
  if (!flag('execute')) console.log('DRY RUN: nothing deployed');
  else {
    // A production deploy that Forge classifies as a major version needs an explicit approval of exactly that rule; nothing else is ever approved.
    const approveRule = arg('approve-rule');
    if (approveRule !== undefined && approveRule !== 'MAJOR_VERSION_RULE') throw new Error('--approve-rule may only be MAJOR_VERSION_RULE');
    verifyWorkspace();
    assertNoTestCeilingInProduction(tmp);   // before the approval is consumed: a configuration problem must not burn a one-time approval
    if (tagEntries(tmp, buildTag).length !== 0) throw new Error('the build tag already exists: a tag names exactly one build, a new approval with a new tag is required');
    // One-time use: the approval is consumed (exclusive create) BEFORE forge runs; a failed deploy still needs a fresh approval.
    mkdirSync(ledgerDir, { recursive: true });
    try { writeFileSync(ledgerFile, JSON.stringify({ approvalId: approval.approvalId, buildTag, applicationSha: sha, environment: env, environmentId: approval.environmentId, consumedAt: new Date().toISOString() }) + '\n', { flag: 'wx' }); }
    catch { throw new Error('approval was already consumed by an earlier execute: a new approval record is required'); }
    execFileSync('forge', ['build', '--tag', buildTag, '--non-interactive'], { cwd: tmp, stdio: 'inherit' });
    assertBuiltInThisRun(tmp, buildTag);   // absent before and present once after: the build was made in this run
    assertNoTestCeilingInProduction(tmp);   // again immediately before deploying: a setting added since the first check still stops the deploy
    const args = ['deploy', '--environment', env, '--non-interactive', '--tag', buildTag];
    if (approveRule) args.push('--approve', approveRule);
    execFileSync('forge', args, { cwd: tmp, stdio: 'inherit' });
  }
} catch (e) {
  console.error('REFUSED: ' + e.message); code = 2;
} finally {
  if (!flag('keep-workspace')) rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
