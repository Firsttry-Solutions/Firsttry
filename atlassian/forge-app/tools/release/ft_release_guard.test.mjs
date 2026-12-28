// Tests for ft_release_guard.mjs. Run: node --test atlassian/forge-app/tools/release/ft_release_guard.test.mjs
// Throwaway git repositories only; the only network use is a loopback stub for the remote-identity check. forge is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readdirSync, existsSync, readFileSync, statSync, chmodSync, symlinkSync, rmSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD_SRC = join(dirname(fileURLToPath(import.meta.url)), 'ft_release_guard.mjs');
const DEV = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc';
const PUB = '21f0bae2-05f4-49ab-96a6-cc4f245bde86';
const STAGING = 'b4f77793-245c-413b-805f-50a3576ecb79';
const ENVID = { development: '82bbb669-8bf7-4677-980d-1097d82b6c4a', staging: STAGING, production: '1cbac178-8cf3-49cc-aa81-74f7401b96c6' };
const SPACE = '42bd890c-aab7-448a-8c65-d4d771e54ad1';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
// v6: the guard trusts constants written in its own source (identity service URL, pinned signers file hash and signer key). The tests run a COPY of the guard whose constants are replaced by those of a throw-away key and a loopback
// stub; the shipped file has no runtime switch for any of them (asserted below).
const KEYDIR = mkdtempSync(join(tmpdir(), 'ftg-key-'));
const mkKey = (name) => { const k = join(KEYDIR, name); execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'owner', '-f', k]); return { key: k, pub: readFileSync(k + '.pub', 'utf8').trim(), fp: execFileSync('ssh-keygen', ['-lf', k + '.pub'], { encoding: 'utf8' }).split(' ')[1] }; };
const OWNER = mkKey('owner'), OTHER = mkKey('other');
const SIGNERS_FILE = join(KEYDIR, 'allowed_signers'); writeFileSync(SIGNERS_FILE, `t@example.invalid namespaces="git" ${OWNER.pub}\n`);
const SIGNERS_SHA = createHash('sha256').update(readFileSync(SIGNERS_FILE)).digest('hex');
const OTHER_SIGNERS_FILE = join(KEYDIR, 'allowed_signers_other'); writeFileSync(OTHER_SIGNERS_FILE, `t@example.invalid namespaces="git" ${OTHER.pub}\n`);
const testGuardSource = () => {
  let t = readFileSync(GUARD_SRC, 'utf8'); const swap = (re, to) => { assert.match(t, re, 'the guard source carries the constant ' + re); t = t.replace(re, to); };
  swap(/const GRAPHQL_URL = '[^']*';/, 'const GRAPHQL_URL = process.env.FTG_STUB_URL;');
  swap(/const PINNED_SIGNERS_SHA256 = '[0-9a-f]{64}';/, `const PINNED_SIGNERS_SHA256 = '${SIGNERS_SHA}';`);
  swap(/const PINNED_SIGNER_FINGERPRINT = '[^']*';/, `const PINNED_SIGNER_FINGERPRINT = '${OWNER.fp}';`);
  return t;
};
const gitSigned = (repo, key, ...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'gpg.format=ssh', '-c', 'gpg.ssh.program=ssh-keygen', '-c', `user.signingkey=${key}`, '-c', 'commit.gpgsign=true', ...a], { encoding: 'utf8' }).trim();
const gitIn = (repo, ...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();

function appFixture({ manifestId = DEV, extraId = false, sha = true, variant = false, variantUntracked = false } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'ftg-app-'));
  const app = join(repo, 'atlassian', 'forge-app');
  mkdirSync(join(app, 'src', 'gadget-ui'), { recursive: true });
  mkdirSync(join(app, 'docs-private'), { recursive: true });
  writeFileSync(join(app, 'manifest.yml'), `app:\n  id: ari:cloud:ecosystem::app/${manifestId}\n` + (extraId ? `  other: ari:cloud:ecosystem::app/${PUB}\n` : ''));
  if (variant) writeFileSync(join(app, 'manifest.nonprod-licence.yml'), `app:\n  id: ari:cloud:ecosystem::app/${manifestId}\n  licensing:\n    enabled: true\n`);
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"node_modules/@forge/api":{"version":"8.5.1"},"node_modules/@forge/bridge":{"version":"5.1.0"}}}\n');
  writeFileSync(join(app, 'src', 'index.js'), 'export const handler = () => 1;\n');
  writeFileSync(join(app, 'docs-private', 'NOTES.md'), 'internal only\n');
  writeFileSync(join(repo, '.gitignore'), 'dist/\nlicenceBuild.gen.ts\nother.gen.ts\n');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'fixture');
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  const dist = join(app, 'src', 'gadget-ui', 'dist'); mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), `<html><!-- build ${sha ? head : 'unknown'} --></html>`);
  writeFileSync(join(dist, 'app.js'), 'console.log(1)');
  return { repo, app, dist, sha: head };
}
// Independent re-implementation of the derivations (so the guard is checked against a second implementation, not against itself).
const genText = (en, label) => `/* GENERATED by tools/gen_licence_build_config.mjs from ${label}: do not edit, do not commit. */\nexport const MANIFEST_LICENSING_ENABLED: boolean = ${en ? 'true' : 'false'};\n`;
const GEN = join('src', 'build', 'licenceBuild.gen.ts');
function derive(f, mf, write = true) {
  if (!existsSync(join(f.app, mf))) mf = 'manifest.yml';
  const man = readFileSync(join(f.app, mf), 'utf8'); const en = /^  licensing:\n    enabled: true$/m.test(man);
  if (write) { mkdirSync(join(f.app, 'src', 'build'), { recursive: true }); writeFileSync(join(f.app, GEN), genText(en, mf)); }
  const files = []; (function w(d) { for (const n of readdirSync(d).sort()) { const p = join(d, n); const rel = relative(f.app, p).split(sep).join('/');
    if (rel.startsWith('src/gadget-ui')) continue; statSync(p).isDirectory() ? w(p) : files.push(rel); } })(join(f.app, 'src'));
  const canon = genText(en, 'candidate-manifest');
  const entries = [...files.filter((x) => x !== 'src/build/licenceBuild.gen.ts'), 'package-lock.json'].map((x) => `${x}\0${sha256(readFileSync(join(f.app, x)))}`).concat(`src/build/licenceBuild.gen.ts\0${sha256(canon)}`);
  return { deployedManifestSha256: sha256(readFileSync(join(f.app, mf))), licensingEnabled: en, generatedLicenceConfigSha256: sha256(canon),
    buildDigest: sha256(entries.sort().join('\n')), packageLockSha256: sha256(readFileSync(join(f.app, 'package-lock.json'))) };
}
// Second, independent implementation of the hv:2 binding digest (recursive sorted-key canonical JSON over the candidate_binding body).
const SCHEME = 'hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only';
const KIND = 'SOURCE_CLOSURE (src excluding gadget-ui, + package-lock + tsconfig; licence config from the manifest)';
const canon = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v) : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
function bindingDigestOf(f, d, env, guardCodeSha) {
  const lock = JSON.parse(readFileSync(join(f.app, 'package-lock.json'), 'utf8')); const forgeSdk = {};
  for (const [k, v] of Object.entries(lock.packages ?? {})) { const m = /^node_modules\/(@forge\/[^/]+)$/.exec(k); if (m) forgeSdk[m[1]] = v.version; }
  return sha256(canon({ schema: 'firsttry.candidate-binding/1', digestScheme: SCHEME, candidate: d.licensingEnabled ? 'LICENSING_ENABLED' : 'FREE', licensingEnabled: d.licensingEnabled, appSha: f.sha, appId: PUB, environment: env,
    guardSha: guardCodeSha, manifestSha256: d.deployedManifestSha256, generatedLicenceConfigSha256: d.generatedLicenceConfigSha256, buildDigest: d.buildDigest, buildDigestKind: KIND, packageLockSha256: d.packageLockSha256, forgeSdk }));
}
const future = () => new Date(Date.now() + 3600e3).toISOString();
function guardFixture(f, over = {}, { approve = true, tamperGuardAfterApproval = false, signWith = OWNER.key } = {}) {
  const g = mkdtempSync(join(tmpdir(), 'ftg-guard-'));
  const dir = join(g, 'tools', 'release'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ft_release_guard.mjs'), testGuardSource());
  writeFileSync(join(g, 'README'), 'x'); gitIn(g, 'init', '-q'); gitIn(g, 'add', '-A'); gitIn(g, 'commit', '-q', '-m', 'guard code');
  const codeSha = gitIn(g, 'rev-parse', 'HEAD');
  const env = over.environment || 'staging';
  const digest = run0(dir, f, env);
  const d = derive(f, over.manifestPath || 'manifest.yml');
  d.digestScheme = SCHEME; d.bindingDigest = bindingDigestOf(f, d, env, codeSha);
  const approval = { applicationSha: f.sha, target: 'public', appId: PUB, environment: env, environmentId: ENVID[env], approvedBy: 'owner', approvedAt: '2026-01-01T00:00:00Z',
    buildTag: 'ft-build-1', expiresAt: future(), approvalId: 'appr-' + randomBytes(8).toString('hex'), guardSha: codeSha, assetsSha256: digest, ...d, ...over };
  if (approve) writeFileSync(join(dir, 'approval.json'), JSON.stringify(approval));
  if (tamperGuardAfterApproval) appendFileSync(join(dir, 'ft_release_guard.mjs'), '\n// edited after approval\n');
  gitIn(g, 'add', '-A'); if (signWith) gitSigned(g, signWith, 'commit', '-q', '--allow-empty', '-m', 'approval'); else gitIn(g, 'commit', '-q', '--allow-empty', '-m', 'approval');
  return { dir, guardSha: gitIn(g, 'rev-parse', 'HEAD'), codeSha, root: g, approval: join(dir, 'approval.json') };
}
function run0(dir, f, env) { // digest helper: the guard computes it itself so tests cannot disagree with it
  const r = execFileSync('node', ['-e', `
    import('node:fs').then(async ({readFileSync,readdirSync,statSync})=>{const {createHash}=await import('node:crypto');const {join,relative,sep}=await import('node:path');
    const d=${JSON.stringify(f.dist)};const files=[];(function w(x){for(const n of readdirSync(x).sort()){const p=join(x,n);statSync(p).isDirectory()?w(p):files.push(p)}})(d);
    console.log(createHash('sha256').update(files.map(p=>relative(d,p).split(sep).join('/')+'\\0'+createHash('sha256').update(readFileSync(p)).digest('hex')+'\\n').join('')).digest('hex'))})`], { encoding: 'utf8' });
  return r.trim();
}
function run(g, f, extra = [], opts = {}) {
  extra = [...extra];
  if ((extra.includes('--execute') || extra.includes('--require-signed-approval')) && !opts.noSigners && !extra.includes('--allowed-signers')) extra.push('--allowed-signers', opts.signersFile || SIGNERS_FILE);
  if (extra.includes('--ledger-dir') && !opts.noProof && !extra.includes('--claim-proof')) {
    const proof = join(mkdtempSync(join(tmpdir(), 'ftg-proof-')), 'claim.json'); const id = JSON.parse(readFileSync(g.approval, 'utf8')).approvalId;
    writeFileSync(proof, JSON.stringify({ deploy_gate: 'PASS', approvalId: id, candidate: opts.sha || f.sha })); extra.push('--claim-proof', proof);
  }
  const args = [join(g.dir, 'ft_release_guard.mjs'), '--target', opts.target || 'public', '--env', opts.env || 'staging', '--expect-sha', opts.sha || f.sha,
    '--expect-guard-sha', opts.guardSha || g.guardSha, '--repo', f.repo, '--approval', g.approval, ...(opts.noTag ? [] : ['--build-tag', opts.buildTag ?? 'ft-build-1']), ...extra];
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
    return await run(g, f, ['--verify-remote'], { env, env2: { FORGE_EMAIL: 'a@example.invalid', FORGE_API_TOKEN: 'x', FTG_STUB_URL: url } });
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

// ---- R77: licence-configuration derivation and approval binding (all negative controls; forge is a mock, nothing is deployed) ----
const genPath = (f) => join(f.app, GEN);
const KEYS = ['deployedManifestSha256', 'licensingEnabled', 'generatedLicenceConfigSha256', 'buildDigest', 'packageLockSha256'];
function mockForge({ vars = '[]', varsFail = false, buildFail = false, pre = false, noRecord = false, dup = false, listRaw = null, listFail = false, at = null } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ftg-forge-')), log = join(d, 'calls.log'), built = join(d, 'built.tag'), builtAt = join(d, 'built.at');
  writeFileSync(join(d, 'vars.txt'), vars);
  if (pre) { writeFileSync(built, 'ft-build-1'); writeFileSync(builtAt, '2020-01-01T00:00:00.000Z'); }
  const stamp = at === 'old' ? 'echo 2020-01-01T00:00:00.000Z' : at === 'bad' ? 'echo not-a-time' : at === 'none' ? 'echo' : 'date -u +%Y-%m-%dT%H:%M:%S.999Z';
  const list = listRaw !== null ? `printf '%s' '${listRaw}'` : `if [ -f "${built}" ]; then t=$(cat "${built}"); a=$(cat "${builtAt}"); e="{\\"createdAt\\":\\"$a\\",\\"tag\\":\\"$t\\",\\"createdBy\\":\\"SECRETPERSON\\"}"; echo "[$e${dup ? ',$e' : ''}]"; else echo '[]'; fi`;
  writeFileSync(join(d, 'forge'), `#!/bin/sh
echo "ARGS $*" >> "${log}"
case "$1 $2" in
  "variables list") ${varsFail ? 'exit 1' : `cat "${join(d, 'vars.txt')}"; exit 0`};;
  "build list") ${listFail ? 'exit 1' : list}; exit 0;;
esac
if [ "$1" = "build" ]; then ${buildFail ? 'exit 1;' : ''} ${noRecord ? '' : `echo "$3" > "${built}"; ${stamp} > "${builtAt}";`} exit 0; fi
echo "GEN $(cat src/build/licenceBuild.gen.ts | tr '\\n' ' ')" >> "${log}"
echo "MANIFEST $(grep -c 'licensing' manifest.yml)" >> "${log}"
`);
  chmodSync(join(d, 'forge'), 0o755);
  return { dir: d, log, calls: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}
async function exec(g, f, mf, { env = 'staging', extra = [], ledger, run: runOpts = {} } = {}) {
  const nodes = [{ id: ENVID[env], key: env === 'development' ? 'default' : env }];
  const s = await stub(nodes);
  try {
    return await run(g, f, ['--verify-remote', '--execute', '--ledger-dir', ledger, ...extra], { env, ...runOpts, env2: { PATH: `${mf.dir}:${process.env.PATH}`, FORGE_EMAIL: 'a@example.invalid', FORGE_API_TOKEN: 'x', FTG_STUB_URL: `http://127.0.0.1:${s.address().port}` } });
  } finally { s.close(); }
}
const ledgerDir = () => mkdtempSync(join(tmpdir(), 'ftg-ledger-'));

test('R77 execute (mock forge): deploys exactly the verified tree; the free manifest yields a false generated config and the licensing variant a true one', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 0, r.out);
  assert.match(m.calls(), /ARGS deploy --environment staging --non-interactive/); assert.match(m.calls(), /MANIFEST_LICENSING_ENABLED: boolean = false/);
  const f2 = appFixture({ variant: true }), g2 = guardFixture(f2, vOver(f2)), m2 = mockForge();
  const r2 = await exec(g2, f2, m2, { ledger: ledgerDir(), extra: ['--manifest', VARIANT] }); assert.equal(r2.code, 0, r2.out);
  assert.match(m2.calls(), /MANIFEST_LICENSING_ENABLED: boolean = true/); assert.match(m2.calls(), /MANIFEST [1-9]/);
});
test('R77 production path stays strict and works with the default manifest only (mock forge)', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f, { environment: 'production', productionReleaseApproved: true }), m = mockForge();
  const r = await exec(g, f, m, { env: 'production', ledger: ledgerDir() }); assert.equal(r.code, 0, r.out); assert.match(m.calls(), /--environment production/);
  const f2 = appFixture({ variant: true }), g2 = guardFixture(f2, { environment: 'production', productionReleaseApproved: true, ...vOver(f2) }), m2 = mockForge();
  const r2 = await exec(g2, f2, m2, { env: 'production', ledger: ledgerDir(), extra: ['--manifest', VARIANT] });
  assert.equal(r2.code, 2); assert.match(r2.out, /production releases accept only the default manifest\.yml/); assert.equal(m2.calls(), '');
});
test('R77 manifest/config mismatch: a licensing-enabled generated file under the free manifest, and a free generated file under the licensing manifest, are refused', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f);
  writeFileSync(genPath(f), genText(true, 'manifest.yml'));                       // free manifest deployed, licensing config built in
  await refused(g, f, /generated licence config differs from the configuration derived from the deployed manifest/);
  const f2 = appFixture({ variant: true }), g2 = guardFixture(f2, vOver(f2));
  writeFileSync(genPath(f2), genText(false, VARIANT));                            // licensing manifest deployed, free config built in
  await refused(g2, f2, /generated licence config differs from the configuration derived/, ['--manifest', VARIANT]);
  const f3 = appFixture({ variant: true }), g3 = guardFixture(f3, vOver(f3));
  writeFileSync(genPath(f3), genText(true, 'manifest.yml'));                      // right value, wrong provenance label (built for another manifest)
  await refused(g3, f3, /generated licence config differs from the configuration derived/, ['--manifest', VARIANT]);
});
test('R77 approval for the free candidate cannot authorise the licensing candidate and vice versa (licensingEnabled and config hashes are bound)', async () => {
  const f = appFixture({ variant: true }), fr = derive(f, 'manifest.yml');
  const g = guardFixture(f, { ...vOver(f), ...fr });                              // variant manifest + free-candidate bindings
  derive(f, VARIANT);                                                              // tree built correctly for the variant
  await refused(g, f, /approval (deployedManifestSha256|licensingEnabled|generatedLicenceConfigSha256) does not equal/, ['--manifest', VARIANT]);
  const f2 = appFixture({ variant: true }), g2 = guardFixture(f2, vOver(f2), {});
  const lic = JSON.parse(readFileSync(g2.approval, 'utf8'));
  assert.equal(lic.licensingEnabled, true);
  const g3 = guardFixture(f2, { licensingEnabled: false });                       // default (free) manifest but approval claims a licensing build is false/true mismatch
  derive(f2, 'manifest.yml');
  await ok(g3, f2);
  const g4 = guardFixture(f2, { licensingEnabled: true }); await refused(g4, f2, /approval licensingEnabled does not equal/);
});
test('R77 missing, symlinked or non-regular derived file is refused (no silent regeneration)', async () => {
  const f = appFixture(), g = guardFixture(f); rmSync(genPath(f));
  await refused(g, f, /generated licence config is missing/);
  const f2 = appFixture(), g2 = guardFixture(f2); rmSync(genPath(f2)); writeFileSync(join(f2.app, 'other.gen.ts'), genText(false, 'manifest.yml')); symlinkSync(join(f2.app, 'other.gen.ts'), genPath(f2));
  await refused(g2, f2, /not a regular file/);
});
test('R77 substitution after approval: changed generated file, changed built asset, or an extra generated source file is refused', async () => {
  const f = appFixture(), g = guardFixture(f); appendFileSync(genPath(f), '// substituted\n');
  await refused(g, f, /generated licence config differs/);
  const f2 = appFixture(), g2 = guardFixture(f2); appendFileSync(join(f2.dist, 'app.js'), '//x');
  await refused(g2, f2, /does not equal the approved assetsSha256/);
  const f3 = appFixture(), g3 = guardFixture(f3); writeFileSync(join(f3.app, 'src', 'other.gen.ts'), 'export const x = 1;\n');   // gitignored, so git status cannot see it
  await refused(g3, f3, /approval buildDigest does not equal/);
  const f4 = appFixture(), g4 = guardFixture(f4); writeFileSync(join(f4.app, 'package-lock.json'), '{"lockfileVersion":3,"x":1}\n');
  await refused(g4, f4, /tracked changes/);                                        // tracked: git catches it first
  const f5 = appFixture(), g5 = guardFixture(f5, { packageLockSha256: sha256('other') }); await refused(g5, f5, /approval packageLockSha256 does not equal/);
});
test('R77 tampered approval fields: every bound field is individually verified', async () => {
  for (const k of KEYS) {
    const f = appFixture(), g = guardFixture(f, { [k]: k === 'licensingEnabled' ? true : '0'.repeat(64) });
    await refused(g, f, new RegExp(`approval ${k} does not equal`));
  }
  const f = appFixture(), g = guardFixture(f, { assetsSha256: '0'.repeat(64) }); await refused(g, f, /assetsSha256/);
  const f2 = appFixture(), g2 = guardFixture(f2, { applicationSha: '2'.repeat(40) }); await refused(g2, f2, /approval field applicationSha/);
  const f3 = appFixture(), g3 = guardFixture(f3, { guardSha: '3'.repeat(40) }); await refused(g3, f3, /approval guardSha is not the pinned guard commit/);
  const f4 = appFixture(), g4 = guardFixture(f4, { guardSha: 'abc' }); await refused(g4, f4, /approval guardSha must be a full 40-hex/);
  const f5 = appFixture(), g5 = guardFixture(f5, { approvalId: 'short' }); await refused(g5, f5, /unique approvalId/);
});
test('R77 guard SHA binding: a guard edited after the approved code commit voids the approval', async () => {
  const f = appFixture(), g = guardFixture(f, {}, { tamperGuardAfterApproval: true });
  await refused(g, f, /approval guardSha is not the pinned guard commit or an ancestor with an identical guard file/);
  const f2 = appFixture(), g2 = guardFixture(f2); await ok(g2, f2);                 // control: unchanged guard + ancestor commit is accepted
});
test('R77 wrong environment: staging approval cannot be used for development or production, nor with another environment UUID; remote UUID must equal the approved one', async () => {
  const f = appFixture(), g = guardFixture(f);
  await refused(g, f, /approval field environment/, [], { env: 'production' });
  await refused(g, f, /approval field environment/, [], { env: 'development' });
  const f2 = appFixture(), g2 = guardFixture(f2, { environmentId: ENVID.production }); await refused(g2, f2, /approval environmentId does not equal the environment UUID/);
  const f3 = appFixture(), g3 = guardFixture(f3, { environmentId: undefined }); await refused(g3, f3, /approval environmentId does not equal/);
  const f4 = appFixture(), g4 = guardFixture(f4, { environment: 'production', environmentId: ENVID.staging, productionReleaseApproved: true });
  await refused(g4, f4, /approval environmentId does not equal/, [], { env: 'production' });
  const f5 = appFixture({ variant: true }), g5 = guardFixture(f5, { environment: 'production', productionReleaseApproved: true }), m = mockForge();
  const r = await exec(g5, f5, m, { env: 'staging', ledger: ledgerDir() }); assert.equal(r.code, 2); assert.equal(m.calls(), '');   // production approval used for staging
});
test('R77 approvals expire: expired, missing or malformed expiresAt is refused', async () => {
  for (const expiresAt of [new Date(Date.now() - 1000).toISOString(), undefined, 'tomorrow', '']) {
    const f = appFixture(), g = guardFixture(f, { expiresAt }); await refused(g, f, /valid future expiresAt/);
  }
});
test('R77 one-time use: the approval is consumed by --execute (before forge runs), a dry run does not consume, and a second execute is refused without calling forge', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge(), ledger = ledgerDir();
  await ok(g, f, ['--ledger-dir', ledger]); await ok(g, f, ['--ledger-dir', ledger]); assert.equal(readdirSync(ledger).length, 0);
  const r = await exec(g, f, m, { ledger }); assert.equal(r.code, 0, r.out); assert.equal(readdirSync(ledger).length, 1);
  const before = m.calls();
  const r2 = await exec(g, f, m, { ledger }); assert.equal(r2.code, 2); assert.match(r2.out, /already consumed/); assert.equal(m.calls(), before);
  await refused(g, f, /already consumed/, ['--ledger-dir', ledger]);               // dry runs are refused too once consumed
  const f2 = appFixture(), g2 = guardFixture(f2, { approvalId: JSON.parse(readFileSync(g.approval, 'utf8')).approvalId });   // same approvalId on a different SHA
  await refused(g2, f2, /already consumed/, ['--ledger-dir', ledger]);
});
test('R77 a forge failure after consumption still burns the approval (fail closed)', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge({ buildFail: true }), ledger = ledgerDir();   // v5: a failing `build list` now refuses BEFORE consumption (tested above); a failing build still burns the approval
  const r = await exec(g, f, m, { ledger }); assert.equal(r.code, 2); assert.equal(readdirSync(ledger).length, 1);
  await refused(g, f, /already consumed/, ['--ledger-dir', ledger]);
});
test('R77 --print-binding prints the derived values an approval must carry (and equal the independent derivation)', async () => {
  const f = appFixture({ variant: true }), g = guardFixture(f, vOver(f)); const r = await ok(g, f, ['--manifest', VARIANT, '--print-binding']);
  const d = JSON.parse(r.out.slice(r.out.indexOf('{'))); const e = derive(f, VARIANT, false);
  for (const k of KEYS) assert.deepEqual(d[k], e[k]); assert.equal(d.licensingEnabled, true); assert.equal(d.guardSha, g.guardSha);
});
test('R77 strict manifest reader fails closed on ambiguous licensing blocks', async () => {
  for (const [name, body, re] of [['flow', '  licensing: {enabled: true}\n', /must be a block mapping/], ['quoted', '  licensing:\n    enabled: "true"\n', /not a plain boolean/],
    ['dup', '  licensing:\n    enabled: true\n  licensing:\n    enabled: false\n', /more than one/], ['str', '  licensing:\n    enabled: yes\n', /not a plain boolean/]]) {
    const f = appFixture(); writeFileSync(join(f.app, 'manifest.yml'), `app:\n  id: ari:cloud:ecosystem::app/${DEV}\n${body}`); gitIn(f.repo, 'add', '-A'); gitIn(f.repo, 'commit', '-q', '-m', name);
    f.sha = gitIn(f.repo, 'rev-parse', 'HEAD'); writeFileSync(join(f.dist, 'index.html'), `<html>${f.sha}</html>`);
    const g = guardFixture(f, {}); await refused(g, f, re);
  }
});

// ---- R77 binding digest negative controls ----
test('digest: valid hv:2 bindingDigest is accepted; --print-binding exposes it', async () => {
  const f = appFixture(), g = guardFixture(f); await ok(g, f);
  const r = await run(g, f, ['--print-binding']); const d = JSON.parse(r.out.slice(r.out.indexOf('{'))); assert.equal(d.digestScheme, SCHEME); assert.match(d.bindingDigest, /^[0-9a-f]{64}$/);
});
test('digest: legacy hv:1 digest (top-level keys only, no digestScheme) is refused', async () => {
  const f = appFixture(), g = guardFixture(f); const a = JSON.parse(readFileSync(g.approval, 'utf8'));
  const body = { schema: 'x', appSha: f.sha, forgeSdk: { '@forge/api': '8.5.1' } }; // hv:1 = JSON.stringify(body, sorted top-level keys): nested keys dropped
  const legacy = sha256(JSON.stringify(body, Object.keys(body).sort()));
  delete a.digestScheme; a.bindingDigest = legacy; writeFileSync(g.approval, JSON.stringify(a)); gitIn(g.root, 'add', '-A'); gitIn(g.root, 'commit', '-q', '-m', 'legacy');
  await refused({ ...g, guardSha: gitIn(g.root, 'rev-parse', 'HEAD') }, f, /digestScheme is missing or is not the current scheme/);
});
test('digest: wrong bindingDigest and old bindingDigest under the new scheme are refused', async () => {
  for (const bindingDigest of ['f'.repeat(64), sha256('old')]) {
    const f = appFixture(), g = guardFixture(f, { bindingDigest }); await refused(g, f, /bindingDigest does not equal the value recomputed/);
  }
});
test('digest: missing bindingDigest and mismatching digestScheme are refused', async () => {
  const f = appFixture(), g = guardFixture(f, { bindingDigest: undefined }); await refused(g, f, /bindingDigest does not equal/);
  const f2 = appFixture(), g2 = guardFixture(f2, { digestScheme: 'hv:1' }); await refused(g2, f2, /digestScheme is missing/);
});
test('digest: substituted @forge SDK version in package-lock changes the digest (approval for the old lock is refused)', async () => {
  const f = appFixture(), g = guardFixture(f);
  writeFileSync(join(f.app, 'package-lock.json'), readFileSync(join(f.app, 'package-lock.json'), 'utf8').replace('8.5.1', '9.9.9')); gitIn(f.repo, 'add', '-A'); gitIn(f.repo, 'commit', '-q', '-m', 'sdk');
  const sha2 = gitIn(f.repo, 'rev-parse', 'HEAD'); writeFileSync(join(f.dist, 'index.html'), `<html><!-- build ${sha2} --></html>`);
  const a = JSON.parse(readFileSync(g.approval, 'utf8')); a.applicationSha = sha2; a.assetsSha256 = run0(g.dir, f, 'staging'); writeFileSync(g.approval, JSON.stringify(a)); gitIn(g.root, 'add', '-A'); gitIn(g.root, 'commit', '-q', '-m', 'a');
  await refused({ ...g, guardSha: gitIn(g.root, 'rev-parse', 'HEAD') }, { ...f, sha: sha2 }, /approval (packageLockSha256|buildDigest) does not equal/);
});
test('digest: bindingDigest is bound to the environment and the app SHA (staging digest in a production approval is refused)', async () => {
  const f = appFixture(), g = guardFixture(f); const stagingDigest = JSON.parse(readFileSync(g.approval, 'utf8')).bindingDigest;
  const f2 = appFixture(), g2 = guardFixture(f2, { environment: 'production', productionReleaseApproved: true, bindingDigest: stagingDigest }); await refused(g2, f2, /bindingDigest does not equal/, [], { env: 'production' });
});

// ---------------- v5: build tag and production test-ceiling interlock (forge is a mock; nothing is deployed anywhere) ----------------
const argsOf = (m) => m.calls().split('\n').filter((l) => l.startsWith('ARGS ')).map((l) => l.slice(5));
const VARS = 'variables list --environment production --json', BLIST = 'build list --limit 1000 --json', BUILD = 'build --tag ft-build-1 --non-interactive', DEPLOY = 'deploy --environment staging --non-interactive --tag ft-build-1';
test('v5 tag: a missing, malformed, upper-case, over-long or different --build-tag is refused before any workspace exists', async () => {
  const f = appFixture(), g = guardFixture(f);
  await refused(g, f, /--build-tag is required/, [], { noTag: true });
  for (const bad of ['', 'a b', 'x;y', 'a'.repeat(65), '$(id)', 'Ft-Build-1', '-lead', '.lead', '_x', 'a:b', 'a+b']) await refused(g, f, /--build-tag is required/, [], { buildTag: bad });
  await refused(g, f, /--build-tag does not equal the approved buildTag/, [], { buildTag: 'ft-build-2' });
});
test('v5 tag: 64 characters of the lower-case alphabet are accepted', async () => {
  const t = 'a' + 'b0._-'.repeat(12) + 'abc'; assert.equal(t.length, 64);
  const f = appFixture(); await ok(guardFixture(f, { buildTag: t }), f, [], { buildTag: t });
});
test('v5 tag: an approval without a (valid) buildTag is refused even when --build-tag is given', async () => {
  const f = appFixture(); await refused(guardFixture(f, { buildTag: undefined }), f, /approval must carry a valid buildTag/);
  const f2 = appFixture(); await refused(guardFixture(f2, { buildTag: 'Bad Tag' }), f2, /approval must carry a valid buildTag/, [], { buildTag: 'ft-build-1' });
});
test('v5 tag: execute checks the tag is absent, builds non-interactively with it, checks it is present exactly once, then deploys with the SAME tag; the ledger records it', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge(), ledger = ledgerDir();
  const r = await exec(g, f, m, { ledger }); assert.equal(r.code, 0, r.out);
  assert.deepEqual(argsOf(m), [BLIST, BUILD, BLIST, DEPLOY]);
  const rec = JSON.parse(readFileSync(join(ledger, readdirSync(ledger)[0]), 'utf8')); assert.equal(rec.buildTag, 'ft-build-1');
});
test('v5 tag: a tag that already exists is refused before the approval is consumed (no build, no deploy)', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge({ pre: true }), ledger = ledgerDir();
  const r = await exec(g, f, m, { ledger }); assert.equal(r.code, 2, r.out); assert.match(r.out, /build tag already exists/); assert.deepEqual(argsOf(m), [BLIST]); assert.equal(readdirSync(ledger).length, 0);
});
test('v5 tag: after the build the tag must be present exactly once; absent or duplicated means no deploy', async () => {
  for (const o of [{ noRecord: true }, { dup: true }]) {
    const f = appFixture(), g = guardFixture(f), m = mockForge(o), r = await exec(g, f, m, { ledger: ledgerDir() });
    assert.equal(r.code, 2, r.out); assert.match(r.out, /not present exactly once/); assert.deepEqual(argsOf(m), [BLIST, BUILD, BLIST]);
  }
});
test('v5 tag: a build list that cannot be read (failure, empty, not JSON, not a list, unreadable entry) is a refusal', async () => {
  for (const o of [{ listFail: true }, { listRaw: '' }, { listRaw: 'oops' }, { listRaw: '{}' }, { listRaw: '[1]' }, { listRaw: '[{"tag":5}]' }, { listRaw: '[{"createdAt":"2020-01-01T00:00:00.000Z"}]' }, { listRaw: '[{"createdAt":"2020-01-01T00:00:00.000Z","tag":null}]' }, { listRaw: '[{"createdAt":"2020-01-01T00:00:00.000Z","tag":""}]' }, { listRaw: '[null]' }, { listRaw: '[["ft-build-1"]]' }, { listRaw: `[${Array.from({ length: 1000 }, (_, i) => `{"createdAt":"2020-01-01T00:00:00.000Z","tag":"t${i}"}`).join(',')}]` }]) {
    const f = appFixture(), g = guardFixture(f), m = mockForge(o), ledger = ledgerDir(), r = await exec(g, f, m, { ledger });
    assert.equal(r.code, 2, JSON.stringify(o) + r.out); assert.deepEqual(argsOf(m), [BLIST], JSON.stringify(o)); assert.equal(readdirSync(ledger).length, 0);
  }
});
test('v5 tag: a failed build means no deploy', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge({ buildFail: true });
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 2, r.out); assert.deepEqual(argsOf(m), [BLIST, BUILD]);
});
const prodG = (f) => guardFixture(f, { environment: 'production', productionReleaseApproved: true });
test('v5 interlock: production refuses while either setting is listed by exact name; nothing is built or deployed and the approval is not consumed; values are never printed', async () => {
  for (const vars of ['[{"key":"FT_TEST_POINT_CEILING","value":"x","encrypted":false}]', '[{"key":"FT_TEST_CEILING_SITE","value":"24000","encrypted":false}]', '[{"key":"A","encrypted":true},{"key":"FT_TEST_POINT_CEILING","value":"24000"},{"key":"FT_TEST_CEILING_SITE"}]']) {
    const f = appFixture(), m = mockForge({ vars }), ledger = ledgerDir();
    const r = await exec(prodG(f), f, m, { env: 'production', ledger }); assert.equal(r.code, 2, r.out); assert.match(r.out, /authorised-test setting\(s\) present in production/);
    assert.deepEqual(argsOf(m), [VARS]); assert.equal(readdirSync(ledger).length, 0); assert.doesNotMatch(r.out, /24000/);
  }
});
test('v5 interlock: production needs a real list: failure, empty answer (exit 0), non-JSON, an object, or an entry without a name are all refusals', async () => {
  for (const o of [{ varsFail: true }, { vars: '' }, { vars: 'FT_TEST_POINT_CEILING 24000' }, { vars: '{"a":1}' }, { vars: '[{"value":"x"}]' }, { vars: '[7]' }]) {
    const f = appFixture(), m = mockForge(o), ledger = ledgerDir(), r = await exec(prodG(f), f, m, { env: 'production', ledger });
    assert.equal(r.code, 2, JSON.stringify(o) + r.out); assert.deepEqual(argsOf(m), [VARS], JSON.stringify(o)); assert.equal(readdirSync(ledger).length, 0);
  }
});
test('v5 interlock: names are exact (a similar name is not a match), an empty list passes, and the check runs again right before deploy', async () => {
  const f = appFixture(), m = mockForge({ vars: '[{"key":"FT_TEST_POINT_CEILING_NOTE"},{"key":"xFT_TEST_CEILING_SITE"}]' });
  const r = await exec(prodG(f), f, m, { env: 'production', ledger: ledgerDir() }); assert.equal(r.code, 0, r.out);
  assert.deepEqual(argsOf(m), [VARS, BLIST, 'build --tag ft-build-1 --non-interactive', BLIST, VARS, 'deploy --environment production --non-interactive --tag ft-build-1']);
  const f2 = appFixture(), m2 = mockForge({ vars: '[]' }); assert.equal((await exec(prodG(f2), f2, m2, { env: 'production', ledger: ledgerDir() })).code, 0);
});
test('v5 interlock: staging keeps the test settings (no variables call), and a production dry run makes no forge call at all', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge({ vars: '[{"key":"FT_TEST_POINT_CEILING"}]' });
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 0, r.out); assert.ok(!argsOf(m).some((x) => x.startsWith('variables')));
  const f2 = appFixture(), m2 = mockForge(); const r2 = await run(prodG(f2), f2, [], { env: 'production', env2: { PATH: `${m2.dir}:${process.env.PATH}` } }); assert.equal(r2.code, 0, r2.out); assert.equal(m2.calls(), '');
});

test('v5 build list: asks for the maximum (--limit 1000) and a list that long is refused as possibly truncated; 999 entries are fine', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge({ listRaw: `[${Array.from({ length: 999 }, (_, i) => `{"createdAt":"2020-01-01T00:00:00.000Z","tag":"t${i}"}`).join(',')}]` });
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(argsOf(m)[0], BLIST); assert.equal(r.code, 2); assert.match(r.out, /not present exactly once/);
  const f2 = appFixture(), g2 = guardFixture(f2), m2 = mockForge({ listRaw: `[${Array.from({ length: 1000 }, (_, i) => `{"createdAt":"2020-01-01T00:00:00.000Z","tag":"t${i}"}`).join(',')}]` });
  const r2 = await exec(g2, f2, m2, { ledger: ledgerDir() }); assert.equal(r2.code, 2); assert.match(r2.out, /may be truncated/); assert.deepEqual(argsOf(m2), [BLIST]);
});
test('v5 build list: the new build must carry a createdAt that does not predate this run (old, invalid or missing createdAt: not deployed)', async () => {
  for (const at of ['old', 'bad', 'none']) {
    const f = appFixture(), g = guardFixture(f), m = mockForge({ at }), r = await exec(g, f, m, { ledger: ledgerDir() });
    assert.equal(r.code, 2, at + r.out); assert.match(r.out, /predates this run|no valid createdAt/, at); assert.deepEqual(argsOf(m), [BLIST, BUILD, BLIST], at);
  }
});
test('v5 build list: the list is never printed (names and creators stay out of the output)', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge(); const r = await exec(g, f, m, { ledger: ledgerDir() });
  assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /SECRETPERSON|createdBy|createdAt/);
  const f2 = appFixture(), g2 = guardFixture(f2), m2 = mockForge({ dup: true }); const r2 = await exec(g2, f2, m2, { ledger: ledgerDir() });
  assert.equal(r2.code, 2); assert.doesNotMatch(r2.out, /SECRETPERSON|createdBy/);
});
test('v5 variables: only an object with a non-empty string `key` is read (a plain string or a `name` field is refused, not guessed)', async () => {
  for (const vars of ['["A"]', '[{"name":"A"}]', '[{"key":"A"},"B"]']) {
    const f = appFixture(), m = mockForge({ vars }), r = await exec(prodG(f), f, m, { env: 'production', ledger: ledgerDir() });
    assert.equal(r.code, 2, vars + r.out); assert.match(r.out, /no readable key/); assert.deepEqual(argsOf(m), [VARS]);
  }
  const f = appFixture(), m = mockForge({ vars: '[{"key":"A","encrypted":true,"value":"x"}]' }); assert.equal((await exec(prodG(f), f, m, { env: 'production', ledger: ledgerDir() })).code, 0);
});


// ---- v6: the guard has no test hooks and a release needs the pinned signer -------------------------------------------------------------------------------------------------------
test('v6: the shipped guard has no runtime switch for the identity service, the signer or the ledger: only FORGE_EMAIL, FORGE_API_TOKEN and the refused FT_GUARD_TEST_GRAPHQL_URL are read from the environment', () => {
  const src = readFileSync(GUARD_SRC, 'utf8');
  const used = [...src.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(used)], ['FORGE_API_TOKEN', 'FORGE_EMAIL', 'FT_GUARD_TEST_GRAPHQL_URL']);
  assert.match(src, /const GRAPHQL_URL = 'https:\/\/api\.atlassian\.com\/graphql';/);
  assert.match(src, /const PINNED_SIGNERS_SHA256 = '7b66d06a84449b8037771615f362e5bf95939f4324b02eed38b955fe41d0970d';/);
  assert.match(src, /const PINNED_SIGNER_FINGERPRINT = 'SHA256:nGAjhLmESjDMqo\+7lvXX\/DsWlgGSVUXVgeiZFmCrAWo';/);
});
test('v6 negative: FT_GUARD_TEST_GRAPHQL_URL is refused, even for a dry run', async () => {
  const f = appFixture(), g = guardFixture(f); await refused(g, f, /FT_GUARD_TEST_GRAPHQL_URL/, [], { env2: { FT_GUARD_TEST_GRAPHQL_URL: 'http://127.0.0.1:9' } });
});
test('v6 negative: --execute without --allowed-signers is refused, whether or not --require-signed-approval is given; nothing is built or deployed', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir(), run: { noSigners: true } }); assert.equal(r.code, 2, r.out); assert.match(r.out, /--allowed-signers/); assert.equal(m.calls(), '');
});
test('v6 negative: --execute with an UNSIGNED approval commit is refused (no --require-signed-approval needed to trigger it)', async () => {
  const f = appFixture(), g = guardFixture(f, {}, { signWith: null }), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 2, r.out); assert.match(r.out, /not signature-verified/); assert.equal(m.calls(), '');
});
test('v6 negative: --execute with an approval signed by ANOTHER key is refused (the allowed-signers file lists only the pinned owner)', async () => {
  const f = appFixture(), g = guardFixture(f, {}, { signWith: OTHER.key }), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 2, r.out); assert.match(r.out, /not signature-verified/); assert.equal(m.calls(), '');
});
test('v6 negative: an allowed-signers file that does not hash to the pinned value is refused (a file that trusts another key cannot be substituted)', async () => {
  const f = appFixture(), g = guardFixture(f, {}, { signWith: OTHER.key }), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir(), run: { signersFile: OTHER_SIGNERS_FILE } }); assert.equal(r.code, 2, r.out); assert.match(r.out, /pinned SHA-256/); assert.equal(m.calls(), '');
});
test('v6 negative: --ledger-dir without --claim-proof, or with a proof that is not a passed durable claim for this approval and candidate, is refused', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge();
  let r = await exec(g, f, m, { ledger: ledgerDir(), run: { noProof: true } }); assert.equal(r.code, 2, r.out); assert.match(r.out, /--claim-proof/);
  const bad = (obj) => { const p = join(mkdtempSync(join(tmpdir(), 'ftg-proof-')), 'c.json'); writeFileSync(p, JSON.stringify(obj)); return p; };
  const id = JSON.parse(readFileSync(g.approval, 'utf8')).approvalId;
  for (const proof of [{ deploy_gate: 'FAIL', approvalId: id, candidate: f.sha }, { deploy_gate: 'PASS', approvalId: 'other-approval-0000', candidate: f.sha }, { deploy_gate: 'PASS', approvalId: id, candidate: 'f'.repeat(40) }, {}]) {
    r = await exec(g, f, m, { ledger: ledgerDir(), extra: ['--claim-proof', bad(proof)] }); assert.equal(r.code, 2, r.out); assert.match(r.out, /claim-proof/);
  }
  r = await exec(g, f, m, { ledger: ledgerDir(), extra: ['--claim-proof', join(tmpdir(), 'no-such-proof.json')] }); assert.equal(r.code, 2, r.out); assert.match(r.out, /claim-proof/);
  assert.equal(m.calls(), '', 'nothing was built or deployed by any refused run');
});
test('v6 positive: --execute with the pinned signature and a passed claim proof still deploys exactly as before', async () => {
  const f = appFixture(), g = guardFixture(f), m = mockForge();
  const r = await exec(g, f, m, { ledger: ledgerDir() }); assert.equal(r.code, 0, r.out); assert.match(m.calls(), /deploy/);
});
