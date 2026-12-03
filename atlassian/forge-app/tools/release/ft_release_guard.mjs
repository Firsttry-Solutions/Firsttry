#!/usr/bin/env node
// FirstTry Forge release guard (PREPARED, NOT EXECUTED, NOT COMMITTED).
// Purpose: make it impossible to deploy to the wrong Forge application or environment.
//  - The checked-in manifest keeps the DEVELOPMENT app id. It is never edited in place.
//  - For the public Marketplace app a temporary copy of the app directory gets its own app.id.
//  - Default mode is a dry run. Deploying needs --execute AND every approval below.
// Usage:
//   node ft_release_guard.mjs --target dev|public --env development|staging|production --expect-sha <40-hex> [--verify-remote] [--execute]
// Approvals (environment variables, never stored in the repository):
//   FT_APPROVED_SHA            exact 40-hex release candidate approved by the owner
//   FT_PUBLIC_PRODUCTION_OK    must equal "APPROVED:<sha>:21f0bae2-05f4-49ab-96a6-cc4f245bde86" for public + production
// Remote identity check (only with --verify-remote): FORGE_EMAIL and FORGE_API_TOKEN are read from the environment.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TARGETS = {
  dev:    { appId: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', developerSpaceId: '6d2abb3d-da15-44b9-b94d-61236ac2099c', marketplaceApp: null,                                 envs: ['development', 'staging', 'production'] },
  public: { appId: '21f0bae2-05f4-49ab-96a6-cc4f245bde86', developerSpaceId: '42bd890c-aab7-448a-8c65-d4d771e54ad1', marketplaceApp: 'com.firsttry.audit-evidence-jira', envs: ['development', 'staging', 'production'] },
};
const MANIFEST_DEV_ID = TARGETS.dev.appId;

function fail(msg) { console.error('REFUSED: ' + msg); process.exit(2); }
function arg(name) { const i = process.argv.indexOf('--' + name); return i > -1 ? process.argv[i + 1] : undefined; }
const flag = (n) => process.argv.includes('--' + n);

const target = arg('target'), env = arg('env'), sha = arg('expect-sha');
if (!target || !TARGETS[target]) fail('--target must be dev or public');
if (!env || !TARGETS[target].envs.includes(env)) fail('--env must be development, staging or production');
if (!/^[0-9a-f]{40}$/.test(sha || '')) fail('--expect-sha must be a full 40-hex commit SHA');

const repo = resolve(arg('repo') || process.cwd());
const appDir = join(repo, 'atlassian', 'forge-app');
const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD']).toString().trim();
if (head !== sha) fail(`HEAD ${head} is not the expected release candidate ${sha}`);
if (execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=no', '--', 'atlassian/forge-app']).toString().trim()) fail('working tree of atlassian/forge-app is not clean');
if (process.env.FT_APPROVED_SHA !== sha) fail('FT_APPROVED_SHA does not equal the expected SHA (no owner approval for this exact candidate)');

const manifest = readFileSync(join(appDir, 'manifest.yml'), 'utf8');
const ids = [...manifest.matchAll(/ari:cloud:ecosystem::app\/([0-9a-f-]{36})/g)].map((m) => m[1]);
if (ids.length !== 1) fail(`manifest must contain exactly one app id, found ${ids.length}`);
if (ids[0] !== MANIFEST_DEV_ID) fail(`checked-in manifest app id ${ids[0]} is not the development application`);

const t = TARGETS[target];
if (target === 'public' && env === 'production') {
  if (process.env.FT_PUBLIC_PRODUCTION_OK !== `APPROVED:${sha}:${t.appId}`) fail('public production release needs FT_PUBLIC_PRODUCTION_OK=APPROVED:<sha>:<public app id>');
}
if (target === 'dev' && env === 'production') fail('production of the development application is not an approved release path');

async function verifyRemote() {
  const email = process.env.FORGE_EMAIL, token = process.env.FORGE_API_TOKEN;
  if (!email || !token) fail('--verify-remote needs FORGE_EMAIL and FORGE_API_TOKEN');
  const q = 'query G($id:ID!) { app(id:$id) { id developerSpaceId distributionStatus marketplaceApp { appKey } } }';
  const res = await fetch('https://api.atlassian.com/graphql', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64') },
    body: JSON.stringify({ query: q, variables: { id: `ari:cloud:ecosystem::app/${t.appId}` } }) });
  const j = await res.json(); const a = j?.data?.app;
  if (!a) fail('remote identity lookup returned no app');
  if (a.developerSpaceId !== t.developerSpaceId) fail(`remote developer space ${a.developerSpaceId} differs from expected ${t.developerSpaceId}`);
  if ((a.marketplaceApp?.appKey ?? null) !== t.marketplaceApp) fail('remote Marketplace association differs from the expected target');
  console.log('remote identity verified');
}

const plan = [`target=${target}`, `app=${t.appId}`, `environment=${env}`, `sha=${sha}`];
console.log('PLAN ' + plan.join(' '));
if (flag('verify-remote')) await verifyRemote();

// Overlay: copy, replace the single app id, re-check, then (only with --execute) deploy from the copy.
const tmp = mkdtempSync(join(tmpdir(), 'ft-release-'));
cpSync(appDir, tmp, { recursive: true, filter: (s) => !/(^|\/)\.git(\/|$)/.test(s) });
const overlaid = manifest.replace(MANIFEST_DEV_ID, t.appId);
const after = [...overlaid.matchAll(/ari:cloud:ecosystem::app\/([0-9a-f-]{36})/g)].map((m) => m[1]);
if (after.length !== 1 || after[0] !== t.appId) fail('overlay failed its own identity check');
writeFileSync(join(tmp, 'manifest.yml'), overlaid);
console.log(`overlay manifest verified in ${tmp}`);
if (flag('print-overlay')) console.log('OVERLAY_DIR=' + tmp);
if (!flag('execute')) { console.log('DRY RUN: nothing deployed'); process.exit(0); }
if (!flag('verify-remote')) fail('--execute requires --verify-remote');
execFileSync('forge', ['deploy', '--environment', env, '--non-interactive'], { cwd: tmp, stdio: 'inherit' });
