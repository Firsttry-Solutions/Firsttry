// Tests for ft_release_guard.mjs. Run: node --test atlassian/forge-app/tools/release/ft_release_guard.test.mjs
// They build a throwaway git repository, never contact Atlassian, and never run forge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD = join(dirname(fileURLToPath(import.meta.url)), 'ft_release_guard.mjs');
const DEV = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc';
const PUB = '21f0bae2-05f4-49ab-96a6-cc4f245bde86';

function fixture(manifestId = DEV, extraId = false) {
  const repo = mkdtempSync(join(tmpdir(), 'ftg-'));
  mkdirSync(join(repo, 'atlassian', 'forge-app'), { recursive: true });
  const m = `app:\n  id: ari:cloud:ecosystem::app/${manifestId}\n` + (extraId ? `  other: ari:cloud:ecosystem::app/${PUB}\n` : '');
  writeFileSync(join(repo, 'atlassian', 'forge-app', 'manifest.yml'), m);
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a]).toString().trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'fixture');
  return { repo, sha: git('rev-parse', 'HEAD') };
}
function run(args, env = {}) {
  const r = spawnSync('node', [GUARD, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

test('refuses a wrong SHA', () => {
  const f = fixture(); const r = run(['--target', 'public', '--env', 'staging', '--expect-sha', '0'.repeat(40), '--repo', f.repo]);
  assert.equal(r.code, 2); assert.match(r.out, /not the expected release candidate/);
});
test('refuses without owner approval of the exact SHA', () => {
  const f = fixture(); const r = run(['--target', 'public', '--env', 'staging', '--expect-sha', f.sha, '--repo', f.repo]);
  assert.equal(r.code, 2); assert.match(r.out, /FT_APPROVED_SHA/);
});
test('refuses public production without its own approval token', () => {
  const f = fixture(); const r = run(['--target', 'public', '--env', 'production', '--expect-sha', f.sha, '--repo', f.repo], { FT_APPROVED_SHA: f.sha });
  assert.equal(r.code, 2); assert.match(r.out, /FT_PUBLIC_PRODUCTION_OK/);
});
test('refuses a token approved for a different SHA or app', () => {
  const f = fixture(); const r = run(['--target', 'public', '--env', 'production', '--expect-sha', f.sha, '--repo', f.repo], { FT_APPROVED_SHA: f.sha, FT_PUBLIC_PRODUCTION_OK: `APPROVED:${f.sha}:${DEV}` });
  assert.equal(r.code, 2);
});
test('refuses production of the development application', () => {
  const f = fixture(); const r = run(['--target', 'dev', '--env', 'production', '--expect-sha', f.sha, '--repo', f.repo], { FT_APPROVED_SHA: f.sha });
  assert.equal(r.code, 2); assert.match(r.out, /not an approved release path/);
});
test('refuses an unknown target and a bad environment', () => {
  const f = fixture();
  assert.equal(run(['--target', 'other', '--env', 'staging', '--expect-sha', f.sha, '--repo', f.repo]).code, 2);
  assert.equal(run(['--target', 'public', '--env', 'qa', '--expect-sha', f.sha, '--repo', f.repo]).code, 2);
});
test('refuses a manifest that is not the development application or has two app ids', () => {
  const a = fixture(PUB); const ra = run(['--target', 'public', '--env', 'staging', '--expect-sha', a.sha, '--repo', a.repo], { FT_APPROVED_SHA: a.sha });
  assert.equal(ra.code, 2); assert.match(ra.out, /not the development application/);
  const b = fixture(DEV, true); const rb = run(['--target', 'public', '--env', 'staging', '--expect-sha', b.sha, '--repo', b.repo], { FT_APPROVED_SHA: b.sha });
  assert.equal(rb.code, 2); assert.match(rb.out, /exactly one app id/);
});
test('dry run produces a verified overlay and deploys nothing; execute needs remote verification', () => {
  const f = fixture(); const env = { FT_APPROVED_SHA: f.sha };
  const ok = run(['--target', 'public', '--env', 'staging', '--expect-sha', f.sha, '--repo', f.repo], env);
  assert.equal(ok.code, 0); assert.match(ok.out, /DRY RUN: nothing deployed/);
  const ex = run(['--target', 'public', '--env', 'staging', '--expect-sha', f.sha, '--repo', f.repo, '--execute'], env);
  assert.equal(ex.code, 2); assert.match(ex.out, /--execute requires --verify-remote/);
});
