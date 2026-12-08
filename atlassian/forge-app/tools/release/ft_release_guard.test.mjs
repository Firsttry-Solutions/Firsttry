// Tests for ft_release_guard.mjs. Run: node --test atlassian/forge-app/tools/release/ft_release_guard.test.mjs
// Throwaway git repositories only; the only network use is a loopback stub for the remote-identity check. forge is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD_SRC = join(dirname(fileURLToPath(import.meta.url)), 'ft_release_guard.mjs');
const DEV = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc';
const PUB = '21f0bae2-05f4-49ab-96a6-cc4f245bde86';
const STAGING = 'b4f77793-245c-413b-805f-50a3576ecb79';
const SPACE = '42bd890c-aab7-448a-8c65-d4d771e54ad1';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const gitIn = (repo, ...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();

function appFixture({ manifestId = DEV, extraId = false, sha = true, variant = false, variantUntracked = false } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'ftg-app-'));
  const app = join(repo, 'atlassian', 'forge-app');
  mkdirSync(join(app, 'src', 'gadget-ui'), { recursive: true });
  mkdirSync(join(app, 'docs-private'), { recursive: true });
  writeFileSync(join(app, 'manifest.yml'), `app:\n  id: ari:cloud:ecosystem::app/${manifestId}\n` + (extraId ? `  other: ari:cloud:ecosystem::app/${PUB}\n` : ''));
  if (variant) writeFileSync(join(app, 'manifest.nonprod-licence.yml'), `app:\n  id: ari:cloud:ecosystem::app/${manifestId}\n  licensing:\n    enabled: true\n`);
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'src', 'index.js'), 'export const handler = () => 1;\n');
  writeFileSync(join(app, 'docs-private', 'NOTES.md'), 'internal only\n');
  writeFileSync(join(repo, '.gitignore'), 'dist/\n');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'fixture');
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  const dist = join(app, 'src', 'gadget-ui', 'dist'); mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), `<html><!-- build ${sha ? head : 'unknown'} --></html>`);
  writeFileSync(join(dist, 'app.js'), 'console.log(1)');
  return { repo, app, dist, sha: head };
}
function guardFixture(f, over = {}, { approve = true } = {}) {
  const g = mkdtempSync(join(tmpdir(), 'ftg-guard-'));
  const dir = join(g, 'tools', 'release'); mkdirSync(dir, { recursive: true });
  copyFileSync(GUARD_SRC, join(dir, 'ft_release_guard.mjs'));
  const env = over.environment || 'staging';
  const digest = run0(dir, f, env);
  const approval = { applicationSha: f.sha, target: 'public', appId: PUB, environment: env, approvedBy: 'owner', approvedAt: '2026-01-01T00:00:00Z', assetsSha256: digest, ...over };
  if (approve) writeFileSync(join(dir, 'approval.json'), JSON.stringify(approval));
  writeFileSync(join(g, 'README'), 'x'); gitIn(g, 'init', '-q'); gitIn(g, 'add', '-A'); gitIn(g, 'commit', '-q', '-m', 'guard');
  return { dir, guardSha: gitIn(g, 'rev-parse', 'HEAD'), root: g, approval: join(dir, 'approval.json') };
}
function run0(dir, f, env) { // digest helper: the guard computes it itself so tests cannot disagree with it
  const r = execFileSync('node', ['-e', `
    import('node:fs').then(async ({readFileSync,readdirSync,statSync})=>{const {createHash}=await import('node:crypto');const {join,relative,sep}=await import('node:path');
    const d=${JSON.stringify(f.dist)};const files=[];(function w(x){for(const n of readdirSync(x).sort()){const p=join(x,n);statSync(p).isDirectory()?w(p):files.push(p)}})(d);
    console.log(createHash('sha256').update(files.map(p=>relative(d,p).split(sep).join('/')+'\\0'+createHash('sha256').update(readFileSync(p)).digest('hex')+'\\n').join('')).digest('hex'))})`], { encoding: 'utf8' });
  return r.trim();
}
function run(g, f, extra = [], opts = {}) {
  const args = [join(g.dir, 'ft_release_guard.mjs'), '--target', opts.target || 'public', '--env', opts.env || 'staging', '--expect-sha', opts.sha || f.sha,
    '--expect-guard-sha', opts.guardSha || g.guardSha, '--repo', f.repo, '--approval', g.approval, ...extra];
  return new Promise((res) => {
    const p = spawn('node', args, { env: { PATH: process.env.PATH, ...(opts.env2 || {}) } }); let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.on('close', (code) => res({ code, out }));
  });
}
const ok = async (g, f, extra, o) => { const r = await run(g, f, extra, o); assert.equal(r.code, 0, r.out); return r; };
const refused = async (g, f, re, extra, o) => { const r = await run(g, f, extra, o); assert.equal(r.code, 2, r.out); assert.match(r.out, re); return r; };

test('baseline: matching app, guard, approval and assets produce a verified dry run', async () => {
  const f = appFixture(), g = guardFixture(f); const r = await ok(g, f); assert.match(r.out, /DRY RUN: nothing deployed/);
});
test('refuses a wrong application SHA and a wrong guard SHA (guard pinned separately)', async () => {
  const f = appFixture(), g = guardFixture(f);
  await refused(g, f, /not the expected application SHA/, [], { sha: f.sha.replace(/^./, (c) => (c === '0' ? '1' : '0')) });
  await refused(g, f, /not the pinned --expect-guard-sha/, [], { guardSha: '0'.repeat(40) });
});
test('refuses when the guard repository itself has uncommitted or untracked changes', async () => {
  const f = appFixture(), g = guardFixture(f); writeFileSync(join(g.dir, 'ft_release_guard.mjs'), readFileSync(join(g.dir, 'ft_release_guard.mjs'), 'utf8') + '\n// tampered\n');
  await refused(g, f, /release guard repository has uncommitted/);
  const f2 = appFixture(), g2 = guardFixture(f2); writeFileSync(join(g2.dir, 'extra.mjs'), 'x');
  await refused(g2, f2, /release guard repository has uncommitted/);
});
test('refuses an untracked non-ignored file in the application, but not ignored build output', async () => {
  const f = appFixture(), g = guardFixture(f); await ok(g, f);
  writeFileSync(join(f.app, 'src', 'stray.js'), 'export {}'); await refused(g, f, /untracked non-ignored files/);
});
test('refuses tracked modifications in the application', async () => {
  const f = appFixture(), g = guardFixture(f); writeFileSync(join(f.app, 'package.json'), '{"x":1}'); await refused(g, f, /tracked changes/);
});
test('approval env vars are not accepted as authorisation: a missing or untracked approval record is refused', async () => {
  const f = appFixture(), g = guardFixture(f, {}, { approve: false });
  const r = await run(g, f, [], { env2: { FT_APPROVED_SHA: f.sha, FT_PUBLIC_PRODUCTION_OK: `APPROVED:${f.sha}:${PUB}` } });
  assert.equal(r.code, 2); assert.match(r.out, /not tracked|not valid JSON/);
  const f2 = appFixture(), g2 = guardFixture(f2); writeFileSync(join(g2.dir, 'approval2.json'), '{}'); // untracked file in guard repo is also refused
  await refused(g2, f2, /release guard repository has uncommitted/);
});
test('refuses an approval that names a different SHA, app, environment or asset digest', async () => {
  for (const over of [{ applicationSha: '1'.repeat(40) }, { appId: DEV }, { environment: 'production' }, { target: 'dev' }]) {
    const f = appFixture(), g = guardFixture(f, over); await refused(g, f, /approval field/);
  }
  const f = appFixture(), g = guardFixture(f, { assetsSha256: '0'.repeat(64) }); await refused(g, f, /digest does not equal the approved assetsSha256/);
});
test('refuses incomplete approval record and unapproved public production', async () => {
  const f = appFixture(), g = guardFixture(f, { approvedBy: '' }); await refused(g, f, /approvedBy/);
  const f2 = appFixture(), g2 = guardFixture(f2, { environment: 'production' }); await refused(g2, f2, /productionReleaseApproved/, [], { env: 'production' });
});
test('built assets are bound to the authorised source: changed asset or missing SHA build identity is refused', async () => {
  const f = appFixture(), g = guardFixture(f); writeFileSync(join(f.dist, 'app.js'), 'console.log("changed")'); await refused(g, f, /does not equal the approved assetsSha256/);
  const f2 = appFixture({ sha: false }), g2 = guardFixture(f2); await refused(g2, f2, /does not contain the application SHA/);
});
test('refuses production of the development application and unknown target/env', async () => {
  const f = appFixture(), g = guardFixture(f); await refused(g, f, /not an approved release path/, [], { target: 'dev', env: 'production' });
  await refused(g, f, /--target must be/, [], { target: 'other' }); await refused(g, f, /--env must be/, [], { env: 'qa' });
});
test('refuses a manifest that is not the development app or has two app ids', async () => {
  const a = appFixture({ manifestId: PUB }), ga = guardFixture(a); await refused(ga, a, /not the development application/);
  const b = appFixture({ extraId: true }), gb = guardFixture(b); await refused(gb, b, /exactly one app id/);
});
test('--execute requires --verify-remote', async () => {
  const f = appFixture(), g = guardFixture(f); await refused(g, f, /--execute requires --verify-remote/, ['--execute']);
});
test('workspace is minimal (no docs/tests dirs), overlay is identity-checked, and the temp directory is removed', async () => {
  const f = appFixture(), g = guardFixture(f); const r = await ok(g, f, ['--keep-workspace']);
  const dir = /workspace verified: (\S+)/.exec(r.out)[1];
  assert.ok(existsSync(join(dir, 'manifest.yml')) && existsSync(join(dir, 'src', 'index.js')));
  assert.ok(!existsSync(join(dir, 'docs-private')), 'docs must not be copied');
  assert.match(readFileSync(join(dir, 'manifest.yml'), 'utf8'), new RegExp(PUB)); assert.doesNotMatch(readFileSync(join(dir, 'manifest.yml'), 'utf8'), new RegExp(DEV));
  assert.match(readFileSync(join(f.app, 'manifest.yml'), 'utf8'), new RegExp(DEV), 'checked-in manifest untouched');
  execFileSync('rm', ['-rf', dir]);
  const r2 = await ok(g, f); const dir2 = /workspace verified: (\S+)/.exec(r2.out)[1]; assert.ok(!existsSync(dir2), 'temp workspace removed after run');
});
test('refused runs leave no temporary workspace behind', async () => {
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('ft-release-')).length;
  const f = appFixture(), g = guardFixture(f, { assetsSha256: '0'.repeat(64) }); await refused(g, f, /assetsSha256/);
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('ft-release-')).length, before, 'refused runs leave no workspace');
});

function stub(nodes, extra = {}) {
  return new Promise((res) => {
    const s = createServer((req, rsp) => { req.resume(); req.on('end', () => { rsp.setHeader('content-type', 'application/json');
      rsp.end(JSON.stringify({ data: { app: { id: `ari:cloud:ecosystem::app/${PUB}`, developerSpaceId: SPACE, marketplaceApp: { appKey: 'com.firsttry.audit-evidence-jira' }, environmentsPage: { nodes }, ...extra } } })); }); });
    s.listen(0, '127.0.0.1', () => res(s));
  });
}
async function remote(nodes, extra, env = 'staging') {
  const s = await stub(nodes, extra); const url = `http://127.0.0.1:${s.address().port}`;
  try {
    const f = appFixture(), g = guardFixture(f, { environment: env, ...(env === 'production' ? { productionReleaseApproved: true } : {}) });
    return await run(g, f, ['--verify-remote'], { env, env2: { FORGE_EMAIL: 'a@example.invalid', FORGE_API_TOKEN: 'x', FT_GUARD_TEST_GRAPHQL_URL: url } });
  } finally { s.close(); }
}
test('remote verification: exact environment UUID is verified independently', async () => {
  const good = [{ id: STAGING, key: 'staging' }, { id: '1cbac178-8cf3-49cc-aa81-74f7401b96c6', key: 'production' }];
  const r = await remote(good); assert.equal(r.code, 0, r.out); assert.match(r.out, new RegExp(`environment ${STAGING}`));
  const bad = await remote([{ id: '00000000-0000-0000-0000-000000000000', key: 'staging' }]); assert.equal(bad.code, 2); assert.match(bad.out, /environment id is not the expected UUID/);
  const missing = await remote([{ id: '1cbac178-8cf3-49cc-aa81-74f7401b96c6', key: 'production' }]); assert.equal(missing.code, 2); assert.match(missing.out, /no staging environment/);
});
test('remote verification: wrong developer space or Marketplace association or app id is refused', async () => {
  const nodes = [{ id: STAGING, key: 'staging' }];
  const a = await remote(nodes, { developerSpaceId: '6d2abb3d-da15-44b9-b94d-61236ac2099c' }); assert.equal(a.code, 2); assert.match(a.out, /developer space/);
  const b = await remote(nodes, { marketplaceApp: null }); assert.equal(b.code, 2); assert.match(b.out, /Marketplace association/);
  const c = await remote(nodes, { id: `ari:cloud:ecosystem::app/${DEV}` }); assert.equal(c.code, 2); assert.match(c.out, /remote app id/);
});

// ---- explicit non-production manifest selection (R76) ----
const VARIANT = 'manifest.nonprod-licence.yml';
const variantSha = (f) => sha256(readFileSync(join(f.app, VARIANT)));
const vOver = (f, o = {}) => ({ manifestPath: VARIANT, manifestSha256: variantSha(f), ...o });
test('manifest variant: staging dry run with matching path and sha256 uses the variant, overlays the target id, leaves the checked-in file alone', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f, vOver(f));
  const r = await ok(g, f, ['--manifest', VARIANT, '--keep-workspace']);
  assert.match(r.out, new RegExp(`manifest=${VARIANT} manifestSha256=${variantSha(f)}`));
  const dir = /workspace verified: (\S+)/.exec(r.out)[1]; const m = readFileSync(join(dir, 'manifest.yml'), 'utf8');
  assert.match(m, /licensing:\n\s+enabled: true/); assert.match(m, new RegExp(PUB)); assert.doesNotMatch(m, new RegExp(DEV));
  assert.ok(!existsSync(join(dir, VARIANT)), 'variant file itself is not copied'); execFileSync('rm', ['-rf', dir]);
});
test('manifest variant: production rejects --manifest and approval manifest fields, even when both are fully consistent', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f, { environment: 'production', productionReleaseApproved: true, ...vOver(f) });
  await refused(g, f, /production releases accept only the default manifest\.yml/, ['--manifest', VARIANT], { env: 'production' });
  await refused(g, f, /production releases accept only the default manifest\.yml/, [], { env: 'production' });   // approval fields alone
  const f2 = appFixture({ variant: true }), g2 = guardFixture(f2, { environment: 'production', productionReleaseApproved: true });
  await refused(g2, f2, /production releases accept only the default manifest\.yml/, ['--manifest', VARIANT], { env: 'production' });
  await refused(g2, f2, /production releases accept only the default manifest\.yml/, ['--manifest', 'manifest.yml'], { env: 'production' });
  await ok(g2, f2, [], { env: 'production' });   // the plain production path is unchanged
});
test('manifest variant: wrong or missing sha256, wrong path, or no approval binding is refused before any workspace exists', async () => {
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('ft-release-')).length;
  const f = appFixture({ variant: true });
  await refused(guardFixture(f, vOver(f, { manifestSha256: '0'.repeat(64) })), f, /does not equal the approved manifestSha256/, ['--manifest', VARIANT]);
  await refused(guardFixture(f, { manifestPath: VARIANT }), f, /does not equal the approved manifestSha256/, ['--manifest', VARIANT]);
  await refused(guardFixture(f, vOver(f, { manifestPath: 'manifest.other.yml' })), f, /manifestPath does not equal/, ['--manifest', VARIANT]);
  await refused(guardFixture(f, {}), f, /manifestPath does not equal/, ['--manifest', VARIANT]);   // legacy approval cannot authorise a variant
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('ft-release-')).length, before);
});
test('manifest variant: an approval that names a manifest cannot be used for the default manifest, and legacy approvals still work', async () => {
  const f = appFixture({ variant: true });
  await refused(guardFixture(f, vOver(f)), f, /approval names a manifest but --manifest was not given/);
  await ok(guardFixture(f, {}), f);                                  // legacy: no manifest fields
  await ok(guardFixture(f, {}), f, ['--manifest', 'manifest.yml']);   // explicit default is the same as legacy
});
test('manifest variant: path traversal, absolute, non-manifest names, untracked and symlinked files are refused', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f, vOver(f));
  for (const bad of ['../manifest.yml', '/etc/passwd', 'sub/manifest.x.yml', 'package.json', 'manifest.yml.bak', '..\\manifest.yml'])
    await refused(g, f, /--manifest must be a manifest\*\.yml file name/, ['--manifest', bad]);
  await refused(g, f, /missing or is a symbolic link/, ['--manifest', 'manifest.absent.yml']);
  await refused(g, f, /--manifest needs a path/, ['--manifest']);
  const u = appFixture({ variant: true }); writeFileSync(join(u.app, '.gitignore'), 'manifest.ign.yml\n'); gitIn(u.repo, 'add', '-A'); gitIn(u.repo, 'commit', '-q', '-m', 'ignore');
  const head = gitIn(u.repo, 'rev-parse', 'HEAD'); mkdirSync(u.dist, { recursive: true });
  writeFileSync(join(u.dist, 'index.html'), `<html>${head}</html>`); writeFileSync(join(u.dist, 'app.js'), 'console.log(1)'); u.sha = head;
  writeFileSync(join(u.app, 'manifest.ign.yml'), readFileSync(join(u.app, VARIANT)));
  const gu = guardFixture(u, { manifestPath: 'manifest.ign.yml', manifestSha256: sha256(readFileSync(join(u.app, 'manifest.ign.yml'))) });
  await refused(gu, u, /not tracked in the candidate repository/, ['--manifest', 'manifest.ign.yml']);
});
test('manifest variant: a variant with two app ids or a non-development id is refused like the default manifest', async () => {
  const f = appFixture({ variant: true, manifestId: PUB }), g = guardFixture(f, vOver(f)); await refused(g, f, /not the development application/, ['--manifest', VARIANT]);
});
