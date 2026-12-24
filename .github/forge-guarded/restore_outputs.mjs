// Validate-then-restore the generated build outputs into the candidate checkout. Node only; no shell parsing of archive contents.
// usage: node restore_outputs.mjs <build-outputs.tgz> <candidate-checkout>
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, lstatSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const P = 'atlassian/forge-app/';
export const ALLOWED = new Set(['provenance.log', 'src/build/backend_build.ts', 'src/build/buildIdentityBackend.gen.ts', 'src/build/licenceBuild.gen.ts', 'src/gadget-ui/dist/ENTRY_PROOF.json', 'src/gadget-ui/dist/app.js',
  'src/gadget-ui/src/build/buildIdentity.gen.ts', 'src/gadget-ui/src/build/ui_build_meta.json', 'src/gadget-ui/src/ui_build_meta.ts', 'tools/.build_meta.env', 'tools/.build_meta.json', 'tools/.build_meta.sh'].map((f) => P + f));
export const REQUIRED = ['src/build/buildIdentityBackend.gen.ts', 'src/build/licenceBuild.gen.ts', 'src/gadget-ui/dist/app.js', 'src/gadget-ui/src/build/buildIdentity.gen.ts'].map((f) => P + f);
const MAX_FILE = 4 * 1024 * 1024, MAX_TOTAL = 6 * 1024 * 1024;
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opt });
const git = (dir, ...a) => { const r = run('git', ['-C', dir, ...a]); if (r.status !== 0) throw new Error('git ' + a[0] + ' failed'); return r.stdout.trim(); };

export function listArchive(tgz) {
  const r = run('tar', ['--list', '--verbose', '--gzip', '--numeric-owner', '--quoting-style=escape', '-f', tgz]);
  if (r.status !== 0) throw new Error('archive is not readable');
  const rows = [], seen = new Set(); let total = 0;
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const m = /^(\S{10}) (\S+) +(\d+) (\d{4}-\d\d-\d\d \d\d:\d\d) (.+)$/.exec(line); if (!m) throw new Error('unparseable archive entry');
    const [, mode, , size, , name] = m;
    if (mode[0] !== '-') throw new Error('only regular files are allowed (type ' + mode[0] + ')');
    if (/[xsStT]/.test(mode.slice(1))) throw new Error('executable or special-mode file in archive');
    if (name.includes(' -> ') || name.includes(' link to ') || /[\\"']/.test(name)) throw new Error('link or unexpected name');
    if (!ALLOWED.has(name)) throw new Error('path is not one of the approved generated outputs');
    if (seen.has(name)) throw new Error('duplicate entry'); seen.add(name);
    if (+size > MAX_FILE) throw new Error('file too large'); total += +size; rows.push(name);
  }
  if (total > MAX_TOTAL) throw new Error('archive too large');
  for (const f of REQUIRED) if (!seen.has(f)) throw new Error('required generated output missing: ' + f);
  return rows;
}

export function restore(tgz, cand) {
  const names = listArchive(tgz); // validated BEFORE anything is extracted
  const head = git(cand, 'rev-parse', 'HEAD'), tree = git(cand, 'rev-parse', 'HEAD^{tree}');
  if (git(cand, 'status', '--porcelain', '--untracked-files=no')) throw new Error('candidate has tracked changes before restore');
  for (const n of names) if (run('git', ['-C', cand, 'ls-files', '--error-unmatch', '--', n], { stdio: 'ignore' }).status === 0) throw new Error('archive entry would replace a tracked file: ' + n);
  const stage = mkdtempSync(join(tmpdir(), 'ft-stage-'));
  try {
    const x = run('tar', ['--extract', '--gzip', '--no-same-owner', '--no-same-permissions', '--no-overwrite-dir', '-f', tgz, '-C', stage]); if (x.status !== 0) throw new Error('extraction failed');
    const found = [];
    const walk = (d, rel) => { for (const e of readdirSync(d)) { const p = join(d, e), r = rel ? rel + '/' + e : e, st = lstatSync(p); if (st.isDirectory()) walk(p, r); else if (st.isFile()) found.push(r); else throw new Error('special file or link after extraction'); } };
    walk(stage, '');
    if (found.length !== names.length || found.some((f) => !ALLOWED.has(f)) || new Set(found).size !== names.length) throw new Error('extracted set differs from the validated listing');
    for (const f of found) { const to = join(cand, f); mkdirSync(dirname(to), { recursive: true }); copyFileSync(join(stage, f), to); }
  } finally { rmSync(stage, { recursive: true, force: true }); }
  // integrity recheck after restore
  if (git(cand, 'rev-parse', 'HEAD') !== head || git(cand, 'rev-parse', 'HEAD^{tree}') !== tree) throw new Error('candidate HEAD or tree changed');
  if (git(cand, 'status', '--porcelain', '--untracked-files=no')) throw new Error('tracked files changed by the restore');
  if (git(cand, 'status', '--porcelain', '--untracked-files=all', '--', 'atlassian/forge-app')) throw new Error('untracked non-ignored files appeared');
  const ignored = git(cand, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', 'atlassian/forge-app').split('\n').filter((f) => f && !/\/node_modules\//.test(f));
  const extra = ignored.filter((f) => !ALLOWED.has(f)); if (extra.length) throw new Error('unexpected generated files present: ' + extra.length);
  return names.length;
}

if (import.meta.url === 'file://' + process.argv[1]) {
  try { console.log('restored_files=' + restore(process.argv[2], process.argv[3])); } catch (e) { console.error('RESTORE REFUSED: ' + e.message); process.exit(1); }
}
