// The immutable historical build output (historical_fixture.mjs): the pinned archive is intact, restoring needs exactly the historical commit and tree, and every way of misusing it is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreHistoricalFixture, HISTORICAL_COMMIT, HISTORICAL_TREE, TAR_SHA256, TAR_PATH, MANIFEST } from './historical_fixture.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const W = mkdtempSync(join(tmpdir(), 'hist-fx-'));
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
function repo() { // a small repository whose commit tracks a.txt and ignores gen/
  const d = mkdtempSync(join(W, 'repo-')); sh(d, 'git', ['init', '-q', '.']); writeFileSync(join(d, 'a.txt'), 'a\n'); writeFileSync(join(d, '.gitignore'), 'gen/\n');
  sh(d, 'git', ['add', '-A']); sh(d, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'c']);
  return { dir: d, commit: sh(d, 'git', ['rev-parse', 'HEAD']), tree: sh(d, 'git', ['rev-parse', 'HEAD^{tree}']) };
}
function archive(files, { extra = [], flags = [] } = {}) { // files: { path: content }
  const s = mkdtempSync(join(W, 'src-')); for (const [p, c] of Object.entries(files)) { mkdirSync(join(s, p, '..'), { recursive: true }); writeFileSync(join(s, p), c); }
  for (const e of extra) e(s);
  const out = join(W, 'fx-' + Math.random().toString(16).slice(2) + '.tar.gz'); const names = [...Object.keys(files), ...extra.map((e) => e.entry)].filter(Boolean).sort();
  execFileSync('bash', ['-c', `tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner ${flags.join(' ')} -cf - -C "${s}" ${names.map((n) => `"${n}"`).join(' ')} | gzip -n -9 > "${out}"`]);
  return { tarPath: out, tarSha: sha(readFileSync(out)), manifest: Object.fromEntries(Object.entries(files).map(([p, c]) => [p, sha(c)])) };
}
const FILES = { 'gen/x.txt': 'x\n', 'gen/dir/y.txt': 'y\n' };
const ok = (r, over = {}, fx = archive(FILES)) => restoreHistoricalFixture(r.dir, { commit: r.commit, tree: r.tree, ...fx, ...over });

test('the pinned archive is byte-identical to the pinned hash and holds exactly the pinned 11 regular files with the pinned hashes', () => {
  assert.equal(sha(readFileSync(TAR_PATH)), TAR_SHA256); assert.equal(Object.keys(MANIFEST).length, 11);
  const d = mkdtempSync(join(W, 'ex-')); execFileSync('tar', ['-xzf', TAR_PATH, '-C', d, '--no-same-owner']);
  for (const [p, h] of Object.entries(MANIFEST)) assert.equal(sha(readFileSync(join(d, p))), h, p);
  assert.match(HISTORICAL_COMMIT, /^[0-9a-f]{40}$/); assert.match(HISTORICAL_TREE, /^[0-9a-f]{40}$/);
});
test('POSITIVE: the exact commit and tree, a clean tree, the pinned archive: restored, hashes verified, tree still clean', () => {
  const r = repo(); assert.deepEqual(ok(r), []); assert.equal(readFileSync(join(r.dir, 'gen/dir/y.txt'), 'utf8'), 'y\n'); assert.equal(sh(r.dir, 'git', ['status', '--porcelain']), '');
});
test('NEGATIVE: another commit or tree is refused, including every real enterprise candidate (the pinned historical commit is the only one that can use the fixture)', () => {
  const r = repo(); const fx = archive(FILES);
  assert.match(restoreHistoricalFixture(r.dir, { commit: HISTORICAL_COMMIT, tree: r.tree, ...fx })[0], /not exactly the historical commit/);
  assert.match(restoreHistoricalFixture(r.dir, { commit: r.commit, tree: HISTORICAL_TREE, ...fx })[0], /not the pinned tree/);
  assert.match(restoreHistoricalFixture(r.dir, { ...fx })[0], /not exactly the historical commit/);   // the pinned constants against any other checkout
  assert.equal(existsSync(join(r.dir, 'gen')), false);                                                    // nothing was written
});
test('NEGATIVE: a dirty work tree, a changed archive byte, a changed pinned hash, an extra file, a missing file', () => {
  const fx = archive(FILES); let r = repo(); writeFileSync(join(r.dir, 'a.txt'), 'changed\n'); assert.match(ok(r, {}, fx)[0], /not clean before/);
  r = repo(); const b = readFileSync(fx.tarPath); b[b.length - 9] ^= 1; const bad = join(W, 'bad.tar.gz'); writeFileSync(bad, b); assert.match(ok(r, { tarPath: bad }, fx)[0], /differs from the pinned bytes/);
  r = repo(); assert.match(ok(r, { manifest: { ...fx.manifest, 'gen/x.txt': sha('other') } }, fx).join('\n'), /differ from the pinned hash/);
  r = repo(); assert.match(ok(r, { manifest: { ...fx.manifest, 'gen/z.txt': sha('z') } }, fx).join('\n'), /does not list exactly the pinned files/);
  r = repo(); const more = archive({ ...FILES, 'gen/extra.txt': 'e\n' }); assert.match(ok(r, { tarPath: more.tarPath, tarSha: more.tarSha, manifest: fx.manifest }, fx).join('\n'), /does not list exactly/);
});
test('NEGATIVE: a link, an absolute path, a parent path, a file the commit tracks, a file that already exists, an extracted file that is not git-ignored', () => {
  let r = repo(); const sym = archive(FILES, { extra: [Object.assign((s) => symlinkSync('/etc/passwd', join(s, 'gen/link')), { entry: 'gen/link' })] });
  assert.match(ok(r, { ...sym, manifest: { ...sym.manifest, 'gen/link': sha('') } }, sym).join('\n'), /only regular files/);
  r = repo(); const abs = archive({ 'gen/x.txt': 'x\n' }, { flags: ['-P', '--transform=\'s,^gen/x.txt,/tmp/ft_abs_probe.txt,\''] }); assert.match(ok(r, { ...abs, manifest: { 'gen/x.txt': sha('x\n') } }, abs).join('\n'), /absolute or parent path/); assert.equal(existsSync('/tmp/ft_abs_probe.txt'), false);
  r = repo(); const par = archive({ 'gen/x.txt': 'x\n' }, { flags: ['--transform=\'s,^gen/x.txt,../escape.txt,\''] }); assert.match(ok(r, { ...par, manifest: { 'gen/x.txt': sha('x\n') } }, par).join('\n'), /absolute or parent path/); assert.equal(existsSync(join(r.dir, '..', 'escape.txt')), false);
  r = repo(); const trk = archive({ 'a.txt': 'evil\n' }); assert.match(ok(r, {}, trk).join('\n'), /tracked in the historical commit/); assert.equal(readFileSync(join(r.dir, 'a.txt'), 'utf8'), 'a\n');
  r = repo(); mkdirSync(join(r.dir, 'gen')); writeFileSync(join(r.dir, 'gen/x.txt'), 'old\n'); assert.match(ok(r).join('\n'), /already exists/);
  r = repo(); const un = archive({ 'visible.txt': 'v\n' }); assert.match(ok(r, {}, un).join('\n'), /not clean after the restore/);
});
test('CLI: usage error exits 2; a non-historical checkout exits 1 and prints historical_fixture=FAIL', () => {
  const me = new URL('./historical_fixture.mjs', import.meta.url).pathname; let r = spawnSync('node', [me], { encoding: 'utf8' }); assert.equal(r.status, 2);
  const rp = repo(); r = spawnSync('node', [me, 'restore', rp.dir], { encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /historical_fixture=FAIL/);
});
