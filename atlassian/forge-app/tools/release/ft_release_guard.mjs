#!/usr/bin/env node
// FirstTry Forge release guard v2 (fail-closed). See README.md.
// The checked-in manifest keeps the DEVELOPMENT app id and is never edited. The target app id is injected only into a
// minimal temporary workspace that is deleted afterwards. Default mode is a dry run.
//
//   node ft_release_guard.mjs --target dev|public --env development|staging|production
//        --expect-sha <application 40-hex> --expect-guard-sha <guard 40-hex> --repo <candidate checkout>
//        --approval <approval JSON tracked in the guard repository> [--verify-remote] [--print-assets-digest]
//        [--require-signed-approval] [--approve-rule MAJOR_VERSION_RULE] [--execute] [--keep-workspace]
//        [--manifest <path relative to atlassian/forge-app>]   non-production only; the approval must bind manifestPath + manifestSha256
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync, existsSync, mkdtempSync, cpSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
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

const fail = (msg) => { console.error('REFUSED: ' + msg); process.exit(2); };
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (n) => process.argv.includes('--' + n);
const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function assetsDigest(distDir) {
  const files = [];
  (function walk(d) { for (const n of readdirSync(d).sort()) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(distDir);
  return sha256(files.map((f) => `${relative(distDir, f).split(sep).join('/')}\0${sha256(readFileSync(f))}\n`).join(''));
}

const target = arg('target'), env = arg('env'), sha = arg('expect-sha'), guardSha = arg('expect-guard-sha');
if (!target || !TARGETS[target]) fail('--target must be dev or public');
if (!ENVS.includes(env || '')) fail('--env must be development, staging or production');
if (!/^[0-9a-f]{40}$/.test(sha || '')) fail('--expect-sha must be a full 40-hex application commit SHA');
if (!/^[0-9a-f]{40}$/.test(guardSha || '')) fail('--expect-guard-sha must be a full 40-hex release guard commit SHA');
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
if (flag('require-signed-approval')) {
  try { execFileSync('git', ['-C', guardRepo, 'verify-commit', git(guardRepo, 'log', '-1', '--format=%H', '--', approvalRel)], { stdio: 'ignore' }); }
  catch { fail('approval commit is not signature-verified'); }
}
let approval; try { approval = JSON.parse(readFileSync(approvalAbs, 'utf8')); } catch { fail('approval file is not valid JSON'); }
for (const [k, v] of Object.entries({ applicationSha: sha, target, appId: t.appId, environment: env })) if (approval[k] !== v) fail(`approval field ${k} does not equal the requested release`);
if (!approval.approvedBy || !approval.approvedAt) fail('approval must record approvedBy and approvedAt');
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
if (approval.assetsSha256 !== digest) fail('built UI assets digest does not equal the approved assetsSha256');
const hay = readdirSync(dist).filter((f) => /\.(html|js)$/.test(f)).map((f) => readFileSync(join(dist, f), 'utf8')).join('\n');
if (!hay.includes(sha)) fail('built UI does not contain the application SHA as its build identity');

// 5. Remote identity, including the exact environment UUID.
async function verifyRemote() {
  const email = process.env.FORGE_EMAIL, token = process.env.FORGE_API_TOKEN;
  if (!email || !token) fail('--verify-remote needs FORGE_EMAIL and FORGE_API_TOKEN');
  const url = process.env.FT_GUARD_TEST_GRAPHQL_URL || 'https://api.atlassian.com/graphql';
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
  console.log(`remote identity verified (environment ${node.id})`);
}

console.log(`PLAN target=${target} app=${t.appId} environment=${env} sha=${sha} guard=${guardSha} assets=${digest} manifest=${manifestFile} manifestSha256=${manifestSha}`);
if (flag('verify-remote')) await verifyRemote();
if (flag('execute') && !flag('verify-remote')) fail('--execute requires --verify-remote');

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
  if (assetsDigest(join(tmp, 'src', 'gadget-ui', 'dist')) !== digest) throw new Error('copied assets differ from the approved digest');
  console.log(`workspace verified: ${tmp}`);
  if (!flag('execute')) console.log('DRY RUN: nothing deployed');
  else {
    // A production deploy that Forge classifies as a major version needs an explicit approval of exactly that rule; nothing else is ever approved.
    const approveRule = arg('approve-rule');
    if (approveRule !== undefined && approveRule !== 'MAJOR_VERSION_RULE') throw new Error('--approve-rule may only be MAJOR_VERSION_RULE');
    const args = ['deploy', '--environment', env, '--non-interactive'];
    if (approveRule) args.push('--approve', approveRule);
    execFileSync('forge', args, { cwd: tmp, stdio: 'inherit' });
  }
} catch (e) {
  console.error('REFUSED: ' + e.message); code = 2;
} finally {
  if (!flag('keep-workspace')) rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
