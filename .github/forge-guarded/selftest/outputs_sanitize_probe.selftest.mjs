// Unit-level hostile tests for restore_outputs, sanitize, inventory_gate and probe_lib (the same modules the workflow steps run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restore, listArchive, ALLOWED, REQUIRED } from '../restore_outputs.mjs';
import { sanitize } from '../sanitize.mjs';
import { evaluate } from '../inventory_gate.mjs';
import { validateProbeRequest, aggregate } from '../probe_lib.mjs';

const W = mkdtempSync(join(tmpdir(), 'ft-ost-')); const G = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const sh = (cwd, c, a) => execFileSync(c, a, { cwd, encoding: 'utf8', env: { ...process.env, ...G }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const all = [...ALLOWED];
function repo(trackedAllowed = null) { // a candidate-like repo (tracked app files) ; optionally one allow-listed path is TRACKED
  const d = mkdtempSync(join(W, 'repo-')); sh(d, 'git', ['init', '-q', '.']); sh(d, 'git', ['config', 'user.email', 'a@b.c']); sh(d, 'git', ['config', 'user.name', 'a']);
  mkdirSync(join(d, 'atlassian/forge-app'), { recursive: true }); writeFileSync(join(d, 'atlassian/forge-app/manifest.yml'), 'app:\n'); writeFileSync(join(d, '.gitignore'), 'atlassian/forge-app/src/build/\natlassian/forge-app/src/gadget-ui/dist/\natlassian/forge-app/src/gadget-ui/src/build/\natlassian/forge-app/src/gadget-ui/src/ui_build_meta.ts\natlassian/forge-app/tools/.build_meta.*\natlassian/forge-app/provenance.log\n');
  if (trackedAllowed) { mkdirSync(join(d, trackedAllowed, '..'), { recursive: true }); writeFileSync(join(d, trackedAllowed), 'tracked'); }
  sh(d, 'git', ['add', '-A', '-f']); sh(d, 'git', ['commit', '-q', '-m', 'c']); return d;
}
function tree(files, mut) { const d = mkdtempSync(join(W, 'src-')); for (const f of files) { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), 'x'); } if (mut) mut(d); return d; }
const pack = (d, names, extra = []) => { const t = join(mkdtempSync(join(W, 'tgz-')), 'o.tgz'); sh(d, 'tar', ['-czf', t, ...names, ...extra]); return t; };
const good = () => { const d = tree(all); return pack(d, all); };
const refuse = (fn, re) => assert.throws(fn, re);

test('restore: the exact approved set restores, lands only on ignored paths and leaves HEAD, tree and tracked files unchanged', () => {
  const r = repo(); const head = sh(r, 'git', ['rev-parse', 'HEAD']); assert.equal(restore(good(), r), all.length); assert.equal(sh(r, 'git', ['rev-parse', 'HEAD']), head); assert.equal(sh(r, 'git', ['status', '--porcelain', '--untracked-files=no']), '');
  for (const f of all) assert.ok(existsSync(join(r, f)));
});
test('restore: unexpected path, tracked-file replacement, traversal, absolute path, other directories are refused', () => {
  const r = repo();
  refuse(() => restore(pack(tree([...all, 'atlassian/forge-app/manifest.yml']), [...all, 'atlassian/forge-app/manifest.yml']), r), /approved generated outputs/);
  refuse(() => restore(pack(tree([...all, 'atlassian/forge-app/src/handler.ts']), [...all, 'atlassian/forge-app/src/handler.ts']), r), /approved generated outputs/);
  refuse(() => restore(pack(tree([...all, 'atlassian/forge-app/node_modules/x/index.js']), [...all, 'atlassian/forge-app/node_modules/x/index.js']), r), /approved/);
  const d = tree(all); const t = join(mkdtempSync(join(W, 't-')), 'o.tgz'); sh(d, 'tar', ['-czf', t, '--transform', 's#^atlassian#../atlassian#', ...all]); refuse(() => restore(t, r), /approved|unparseable|not readable/);
  const t2 = join(mkdtempSync(join(W, 't-')), 'o.tgz'); sh(d, 'tar', ['-czf', t2, '-P', '--transform', 's#^#/tmp/#', ...all]); refuse(() => restore(t2, r), /approved|unparseable/);
  const tracked = REQUIRED[0]; const r2 = repo(tracked); refuse(() => restore(good(), r2), /would replace a tracked file/);
});
test('restore: duplicate entries, symlinks, hard links, special files and executable or setuid files are refused', () => {
  const r = repo(); const d = tree(all); const t = join(mkdtempSync(join(W, 't-')), 'o.tar'); sh(d, 'tar', ['-cf', t, ...all]); sh(d, 'tar', ['-rf', t, all[0]]); sh(W, 'gzip', ['-k', t]); refuse(() => restore(t + '.gz', r), /duplicate/);
  const s = tree(all, (x) => { rmReplace(x, all[1], (p) => symlinkSync('/etc/passwd', p)); }); refuse(() => restore(pack(s, all), r), /only regular files/);
  const h = tree(all, (x) => { rmReplace(x, all[2], (p) => linkSync(join(x, all[3]), p)); }); refuse(() => restore(pack(h, all), r), /only regular files|link/);
  const f = tree(all, (x) => { rmReplace(x, all[4], (p) => execFileSync('mkfifo', [p])); }); refuse(() => restore(pack(f, all), r), /only regular files/);
  const e = tree(all, (x) => chmodSync(join(x, all[5]), 0o755)); refuse(() => restore(pack(e, all), r), /executable/);
  const u = tree(all, (x) => chmodSync(join(x, all[6]), 0o4644)); refuse(() => restore(pack(u, all), r), /executable|special/);
  const miss = tree(all.filter((x) => x !== REQUIRED[0])); refuse(() => restore(pack(miss, all.filter((x) => x !== REQUIRED[0])), r), /required generated output missing/);
});
function rmReplace(root, rel, make) { const p = join(root, rel); execFileSync('rm', ['-f', p]); make(p); }
test('restore: nothing is extracted when validation fails, and a pre-existing unexpected generated file is detected afterwards', () => {
  const r = repo(); try { restore(pack(tree([...all, 'atlassian/forge-app/extra.js']), [...all, 'atlassian/forge-app/extra.js']), r); } catch { /* expected */ } for (const f of all) assert.ok(!existsSync(join(r, f)), 'validated before extraction');
  mkdirSync(join(r, 'atlassian/forge-app/src/build'), { recursive: true }); writeFileSync(join(r, 'atlassian/forge-app/src/build/sneaky.ts'), 'x'); refuse(() => restore(good(), r), /unexpected generated files present/);
});
test('sanitise: only fixed codes and independently validated fields are published; no CLI text, email, token, URL or long string ever passes', () => {
  const email = 'owner.secret@example.test', tok = 'ATATT3xFfGF0SECRETSECRETSECRETSECRET1234567890', long = 'Zm9yZ2UtY3JlZGVudGlhbC1sb29raW5nLXN0cmluZy0xMjM0NTY3ODkw', DEV = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', STG = '84a4fd46-1d6f-4df2-8e15-7fb9529974a0', h = (n, c) => c.repeat(n);
  const exp = { DEV_APP_ID: DEV, STAGING_ENV_ID: STG };
  const out = sanitize(`REFUSED: approval expired for ${email} ${tok}\n✔ Deployed ${tok} ${long} https://x.test/p?t=${long}\nrandom debug line with ${email}\nAuthorization: Bearer ${tok}\nError: [LINT_FAILED] The linter found 1 approval requested ${email}.\nremote identity verified (environment ${STG})\nPLAN buildTag=bt-0001 target=dev app=${DEV} environment=staging sha=${h(40, 'a')} guard=${h(40, 'b')} assets=${h(64, 'c')} manifest=manifest.yml manifestSha256=${h(64, 'd')} extra=${tok} more=${email}\nDeploying ${tok}\nDRY RUN: nothing deployed\n`, exp).join('\n');
  for (const s of [email, tok, long, 'Authorization', 'random debug', 'https://', 'extra=', 'more=', 'linter found', 'approval expired']) assert.ok(!out.includes(s), s);
  assert.match(out, /^REFUSED: code=EXPIRED$/m); assert.match(out, /^FORGE_ERROR code=LINT_FAILED$/m); assert.match(out, /^STEP_OK$/m); assert.match(out, /^PROGRESS verb=Deploying$/m); assert.match(out, /environment 84a4fd46-1d6f-4df2-8e15-7fb9529974a0/); assert.match(out, /manifestSha256=d{64}$/m); assert.match(out, /DRY RUN: nothing deployed/);
  for (const line of out.split('\n')) assert.ok(/^(REFUSED: code=[A-Z_]+|remote identity verified \(environment [0-9a-f-]{36}\)|PLAN buildTag=bt-0001 target=dev app=\S+ environment=staging sha=\S+ guard=\S+ assets=\S+ manifest=\S+ manifestSha256=\S+|DRY RUN: nothing deployed|FORGE_ERROR code=[A-Z_]+|STEP_OK|STEP_FAILED|PROGRESS verb=[A-Za-z]+|WORKSPACE_VERIFIED)$/.test(line), line);
  assert.equal(sanitize(`remote identity verified (environment ${DEV})`, exp)[0], 'REMOTE_IDENTITY_UNEXPECTED'); assert.equal(sanitize(`PLAN buildTag=bt-0001 target=dev app=${STG} environment=staging sha=${h(40, 'a')} guard=${h(40, 'b')} assets=${h(64, 'c')} manifest=m.yml manifestSha256=${h(64, 'd')}`, exp)[0], 'PLAN_UNEXPECTED_TARGET');
});
test('isolation gate: pass only for a successful, recognised, empty listing', () => {
  assert.equal(evaluate('[]', 0).ok, true); assert.equal(evaluate('{"installations":[]}', 0).ok, true);
  for (const [j, rc] of [['[]', 1], ['[]', ''], ['{"installations":[{"id":"a"}]}', 0], ['[{"a":1}]', 0], ['{"x":[]}', 0], ['"str"', 0], ['null', 0], ['', 0], ['not json', 0]]) assert.equal(evaluate(j, rc).ok, false, j + rc);
});
test('probe request and phase aggregation: initial = 1 winner + 9 duplicates; persistence = 0 winners + 10 duplicates; anything else fails', () => {
  assert.equal(validateProbeRequest('{"probe_id":"probe-20261224-aaaa1","phase":"initial"}').ok, true); assert.equal(validateProbeRequest('{"probe_id":"probe-20261224-aaaa1","phase":"persistence"}').ok, true);
  for (const bad of ['{"probe_id":"real-approval-id-0001","phase":"initial"}', '{"probe_id":"probe-20261224-aaaa1","phase":"x"}', '{"probe_id":"probe-20261224-aaaa1","phase":"initial","extra":1}', '{"probe_id":"probe-short","phase":"initial"}', 'x']) assert.equal(validateProbeRequest(bad).ok, false, bad);
  const mk = (w, d, o = 0) => [...Array(w).fill('CLAIMED'), ...Array(d).fill('ALREADY_CLAIMED'), ...Array(o).fill('GITHUB_ERROR_500')];
  assert.equal(aggregate('initial', mk(1, 9)).ok, true); assert.equal(aggregate('persistence', mk(0, 10)).ok, true);
  for (const [ph, r] of [['initial', mk(0, 10)], ['initial', mk(2, 8)], ['initial', mk(1, 8, 1)], ['persistence', mk(1, 9)], ['persistence', mk(0, 9, 1)], ['persistence', mk(0, 9)], ['bogus', mk(1, 9)]]) assert.equal(aggregate(ph, r).ok, false, ph + JSON.stringify(r));
});
