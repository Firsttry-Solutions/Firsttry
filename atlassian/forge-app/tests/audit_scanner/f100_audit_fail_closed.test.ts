/**
 * F100 R76h: audit-tool defects found while dispositioning the F100 CONDITIONAL_ACCEPT conditions.
 *  1. Phase 2 reported "no secrets in history" over ZERO commits when `git rev-list --all` failed (error coerced to 0).
 *  2. Phase 3 flagged ft_exportAccessPack_v1 as unmapped although gadget-resolver.handler (a manifest entry) imports and dispatches it.
 * Both tests drive the real shell libraries (negative controls included).
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const LIB = path.resolve(__dirname, '../../tools/audit/v3_1/lib');
const HARNESS = `
set -u
source "${LIB}/common.sh"
CURRENT_PHASE=""; phase_start() { :; }
phase_pass() { echo "PASS|$1|$2" >> "$E/events.txt"; }
phase_flag() { echo "FLAG|$1|$2|$3" >> "$E/events.txt"; }
phase_fail() { echo "FAIL|$1|$2" >> "$E/events.txt"; exit 1; }
source "${LIB}/secrets.sh"
source "${LIB}/manifest.sh"
`;

function run(script: string, env: Record<string, string>) {
  return spawnSync('bash', ['-c', HARNESS + script], { env: { ...process.env, ...env }, encoding: 'utf8' });
}
function events(e: string): string[] {
  const f = path.join(e, 'events.txt');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
}
function git(cwd: string, ...a: string[]) {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
function repo(): { dir: string; e: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'f100-repo-'));
  const e = mkdtempSync(path.join(tmpdir(), 'f100-ev-'));
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  git(dir, 'init', '-q');
  return { dir, e };
}

describe('F100 audit Phase 2 history scan is fail-closed', () => {
  it('healthy repository with commits: no vacuous-history flag', () => {
    const { dir, e } = repo();
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'one');
    run('run_secrets', { E: e, REPO_DIR: dir });
    expect(events(e).filter((l) => /VACUOUS/.test(l))).toEqual([]);
  });
  it('NEGATIVE CONTROL: zero commits is a blocking HIGH flag, not a silent PASS', () => {
    const { dir, e } = repo();
    run('run_secrets', { E: e, REPO_DIR: dir });
    const v = events(e).filter((l) => /VACUOUS/.test(l));
    expect(v.length).toBe(1);
    expect(v[0]).toMatch(/^FLAG\|02\|HIGH\|git history has 0 commits/);
  });
  it('NEGATIVE CONTROL: unreadable history (ref to a missing object, the ci-clone5 failure) is flagged HIGH', () => {
    const { dir, e } = repo();
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'one');
    const branch = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
    writeFileSync(path.join(dir, '.git', 'refs', 'heads', branch), '8429eed6cd9e6f4d3f45f0dbc117cb8350e19cc3\n');
    run('run_secrets', { E: e, REPO_DIR: dir });
    const v = events(e).filter((l) => /VACUOUS/.test(l));
    expect(v.length).toBe(1);
    expect(v[0]).toMatch(/^FLAG\|02\|HIGH\|git history unreadable/);
  });
});

describe('F100 audit Phase 3 binds a resolver through its manifest entry module', () => {
  function manifestRepo(importLine: string) {
    const { dir, e } = repo();
    writeFileSync(path.join(dir, 'manifest.yml'), 'modules:\n  function:\n    - key: get-status-snapshot-fn\n      handler: gadget-resolver.handler\npermissions:\n  scopes:\n    - read:jira-work\n');
    mkdirSync(path.join(dir, 'src', 'resolvers'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'resolvers', 'ft_exportAccessPack_v1.ts'), '// export reviewPack packHash\nexport const handler = () => 1;\n');
    writeFileSync(path.join(dir, 'src', 'gadget-resolver.ts'), importLine + '\nexport const handler = () => 1;\n');
    return { dir, e };
  }
  it('manifest entry that imports the export resolver: no MEDIUM mapping flag', () => {
    const { dir, e } = manifestRepo("import { handler as h } from './resolvers/ft_exportAccessPack_v1';");
    run('run_manifest', { E: e, REPO_DIR: dir });
    expect(events(e).filter((l) => /not directly found/.test(l))).toEqual([]);
    expect(events(e).some((l) => l.startsWith('PASS|03'))).toBe(true);
  });
  it('NEGATIVE CONTROL: entry module that does NOT import it is still flagged for manual review', () => {
    const { dir, e } = manifestRepo("import { x } from './other';");
    run('run_manifest', { E: e, REPO_DIR: dir });
    expect(events(e).filter((l) => /not directly found/.test(l)).length).toBe(1);
  });
});
