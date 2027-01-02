// Immutable historical build output for the regression job `integration` (the published candidate 89d1026a, the 31 guard integration tests unchanged).
//
// WHY A FIXTURE: that candidate's own lockfile resolves packages that npm's advisory database has since flagged (moderate; the dependency chain @forge/api > @forge/manifest > glob > minimatch). Its recorded build
// `npm run build:gadget` therefore stops at its own audit-policy gate today, after the generated files below already exist. The guard integration tests need only those generated files, not today's advisory data.
// The old application code and lockfile are NOT changed, upgraded or re-audited here, and no advisory is waived anywhere: the job does not build, so no audit gate is bypassed; the enterprise candidate job
// `integration-candidate` keeps the complete build and every gate.
//
// PROVENANCE: the 11 files are the untracked, git-ignored generated output of `npm ci --no-audit --no-fund; node tools/build_meta.mjs; npm run build:gadget` run on a clean checkout of commit
// HISTORICAL_COMMIT (tree HISTORICAL_TREE) with Node 22.23.4 / npm 10.9.9. Two independent clean builds (different days, different Node patch levels) gave byte-identical files. The build's remaining commands that
// follow the audit gate (verify:deps:no-vuln-lodash, verify:build_identity_pack, verify:lockfile:clean, verify:no-tracked-changes) were run on that checkout and passed. The archive is deterministic
// (sorted names, mtime 0, owner 0, gzip -n); every byte is bound by TAR_SHA256 and every file by its own sha256 below.
//
// USE: `node historical_fixture.mjs restore <checkout dir>` in the `integration` job only. It refuses unless the checkout is exactly HISTORICAL_COMMIT with exactly HISTORICAL_TREE, its work tree is clean, the archive is
// byte-identical to the pinned one, lists exactly the 11 pinned regular files (no other path, link, absolute or parent path) and none of them is tracked in that commit; afterwards every extracted file is compared with its pinned hash.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, existsSync, rmSync, cpSync, mkdirSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HISTORICAL_COMMIT = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01';
export const HISTORICAL_TREE = 'a6184dd52d15c4378c39ba69106e4e7183f6a148';
export const TAR_SHA256 = 'ca522fc5bb0903bcb2f4931a1caa5c151dea85412ee72745105ee635c74309ae';
export const TAR_PATH = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'historical_89d1026a_generated.tar.gz');
export const MANIFEST = {
  'atlassian/forge-app/src/build/backend_build.ts': '6d624c796dfbc4a6926086e0cecc5e261277cfa9babdef637f38e89d37a68aa0',
  'atlassian/forge-app/src/build/buildIdentityBackend.gen.ts': '1ac28968847e7fa35d6659beb3327e3a45adc84296ae3fb3c2d3f277837759e2',
  'atlassian/forge-app/src/build/licenceBuild.gen.ts': '896ac8662e9f96f98088a9d37354d69e924a9f76c38b0eb24bde56314b4cafeb',
  'atlassian/forge-app/src/gadget-ui/dist/ENTRY_PROOF.json': '2a352c08fe9d6cae485629684a9ada013ee1f22472f922db0771d7300d7f96ca',
  'atlassian/forge-app/src/gadget-ui/dist/app.js': '3d4c7c4b10933bdbdd0d71e826cf1bc8e2423d73fa347379ed76df93202dc127',
  'atlassian/forge-app/src/gadget-ui/src/build/buildIdentity.gen.ts': '9476954397924c6eb92e3aca50398d8f93449dffd53f4548eda5059809b9d679',
  'atlassian/forge-app/src/gadget-ui/src/build/ui_build_meta.json': '7ca77d6be4896e0640c85444b84d1a181b12513fb31dbbb29f309ee762c08c7a',
  'atlassian/forge-app/src/gadget-ui/src/ui_build_meta.ts': '1057cc4a3ad43eb5267f0648f45d7d9049a1a61fd8ef43202402400067a11a09',
  'atlassian/forge-app/tools/.build_meta.env': '1fb27a9b264fe81ffb28ef3974e56177531c507703eab5107778b9a3413ca1e6',
  'atlassian/forge-app/tools/.build_meta.json': '0989c7a5e74334e375226de29e68d532cf4fbc0404350404fcb07d7a40fab3a9',
  'atlassian/forge-app/tools/.build_meta.sh': '9f97876b628719d10f6a0eab19962e5d88914d18d90c47f0691b1b446a8f91ea',
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const git = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

/** Returns the list of problems (empty = restored and verified). The pinned values can be replaced by a test; the job always uses the pinned ones. */
export function restoreHistoricalFixture(dest, o = {}) {
  const { commit = HISTORICAL_COMMIT, tree = HISTORICAL_TREE, tarSha = TAR_SHA256, tarPath = TAR_PATH, manifest = MANIFEST } = o; const why = [];
  const head = git(dest, ['rev-parse', 'HEAD']); if (head.status !== 0 || head.stdout.trim() !== commit) return [`the checkout is not exactly the historical commit ${commit} (HEAD ${head.stdout.trim() || 'unreadable'}): the fixture is never used for another commit`];
  const t = git(dest, ['rev-parse', 'HEAD^{tree}']); if (t.stdout.trim() !== tree) return [`the checkout tree ${t.stdout.trim()} is not the pinned tree ${tree}`];
  const st = git(dest, ['status', '--porcelain']); if (st.status !== 0 || st.stdout.trim() !== '') return ['the checkout is not clean before the restore'];
  let bytes; try { bytes = readFileSync(tarPath); } catch { return ['the fixture archive is unreadable']; }
  if (sha(bytes) !== tarSha) return [`the fixture archive differs from the pinned bytes (sha256 ${sha(bytes)})`];
  const want = Object.keys(manifest).sort();
  const list = spawnSync('tar', ['-tvzf', tarPath], { encoding: 'utf8' }); if (list.status !== 0) return ['the archive cannot be listed'];
  const rows = list.stdout.split('\n').filter(Boolean).map((l) => { const m = /^(\S)\S+\s+\S+\s+\d+\s+\S+\s+\S+\s(.*)$/.exec(l); return m ? { type: m[1], path: m[2].replace(/^\.\//, '') } : null; });
  if (rows.some((r) => !r)) return ['an archive entry cannot be read'];
  for (const r of rows) { if (r.type !== '-') why.push(`archive entry ${r.path}: type ${r.type} (only regular files are allowed)`); if (r.path.startsWith('/') || r.path.split('/').includes('..')) why.push(`archive entry ${r.path}: absolute or parent path`); }
  const got = rows.map((r) => r.path).sort(); if (JSON.stringify(got) !== JSON.stringify(want)) why.push(`the archive does not list exactly the pinned files (${got.length} listed, ${want.length} pinned)`);
  if (why.length) return why;
  for (const p of want) { if (git(dest, ['ls-files', '--error-unmatch', '--', p]).status === 0) why.push(`${p} is tracked in the historical commit: it would be overwritten`); if (existsSync(join(dest, p))) why.push(`${p} already exists in the checkout`); }
  if (why.length) return why;
  const x = spawnSync('tar', ['-xzf', tarPath, '-C', dest, '--no-same-owner', '--no-same-permissions'], { encoding: 'utf8' }); if (x.status !== 0) return ['extraction failed'];
  for (const p of want) { let h = null; try { const f = join(dest, p); if (lstatSync(f).isFile()) h = sha(readFileSync(f)); } catch { /* missing */ } if (h !== manifest[p]) why.push(`${p}: extracted bytes differ from the pinned hash`); }
  const after = git(dest, ['status', '--porcelain']); if (after.stdout.trim() !== '') why.push('the work tree is not clean after the restore (an extracted file is not git-ignored)');
  return why;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== 'restore' || !process.argv[3]) { console.error('usage: historical_fixture.mjs restore <checkout dir>'); process.exit(2); }
  const why = restoreHistoricalFixture(resolve(process.argv[3]));
  if (why.length) { for (const w of why) console.error('historical fixture: ' + w); console.error('historical_fixture=FAIL'); process.exit(1); }
  console.log(`historical_fixture=PASS commit=${HISTORICAL_COMMIT} tree=${HISTORICAL_TREE} files=${Object.keys(MANIFEST).length} tar_sha256=${TAR_SHA256}`);
}
