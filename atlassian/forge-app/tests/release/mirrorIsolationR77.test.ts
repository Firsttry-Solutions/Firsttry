// @ts-nocheck
/**
 * R77-CONV-11 guard: the legacy mirror tree FirstTry---Audit-Evidence-for-Jira/ is frozen historical evidence (known array-replacer
 * integrity hash at src/gadget-resolver.ts lines 287 and 443; deliberately not fixed there). No supported build, manifest or workflow may
 * reference it. Positive control on the real tree; negative controls mutate throw-away git repositories only.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const APP = join(__dirname, '..', '..');
const ROOT = join(APP, '..', '..');
const M = await import(join(APP, 'tools/release/mirror_isolation_check.mjs'));
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** A minimal consistent git repo: mirror dir with a pinned-digest file and a notice; one workflow; one package.json. */
function fixture(extra: Record<string, string> = {}, { omit = [] as string[], resolverText = null as string | null } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ft-mirror-')); dirs.push(d);
  const real = readFileSync(join(ROOT, M.FROZEN_FILE), 'utf8');
  const put = (rel, txt) => { mkdirSync(dirname(join(d, rel)), { recursive: true }); writeFileSync(join(d, rel), txt); };
  put(M.FROZEN_FILE, resolverText ?? real);
  if (!omit.includes('notice')) put(M.NOTICE_FILE, readFileSync(join(ROOT, M.NOTICE_FILE), 'utf8'));
  put(M.AUTH_FILE, readFileSync(join(ROOT, M.AUTH_FILE), 'utf8'));
  put(M.SUPERSEDED_SIBLING, readFileSync(join(ROOT, M.SUPERSEDED_SIBLING), 'utf8'));
  put(`${M.MIRROR_DIR}/manifest.yml`, 'app:\n  id: x\n');
  put('.github/workflows/ci.yml', 'name: ci\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci --prefix atlassian/forge-app\n');
  put('atlassian/forge-app/package.json', '{"name":"app","scripts":{"build":"tsc"}}\n');
  put('README.md', `The tree ${M.MIRROR_DIR}/ is historical.\n`);
  for (const a of M.ALLOWLIST) put(a.path, `# mentions ${M.MIRROR_DIR}\n`);
  for (const [k, v] of Object.entries(extra)) put(k, v);
  const g = (...a) => execFileSync('git', a, { cwd: d, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, stdio: 'pipe' });
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'f');
  return d;
}
const rules = (r) => r.violations.map((v) => v.rule);

describe('R77-CONV-11 mirror isolation: real tree', () => {
  it('the frozen mirror contains the known defect sites (the reason it must never ship)', () => {
    const lines = readFileSync(join(ROOT, M.FROZEN_FILE), 'utf8').split('\n');
    const hits = lines.map((l, i) => [i + 1, l]).filter(([, l]) => l.includes('Object.keys(canonicalInput).sort()')).map(([n]) => n);
    expect(hits).toEqual([287, 443]);
  });
  it('the preserved evidence file has the pinned digest (unchanged)', () => {
    expect(createHash('sha256').update(readFileSync(join(ROOT, M.FROZEN_FILE))).digest('hex')).toBe(M.FROZEN_SHA256);
  });
  it('no supported build, manifest, workflow or tooling file references the mirror; notice intact', () => {
    const r = M.checkMirrorIsolation(ROOT);
    expect(r.violations, JSON.stringify(r.violations, null, 1)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.scanned).toBeGreaterThan(50);
  });
  it('the CLI exits 0 on the real tree', () => {
    execFileSync('node', [join(APP, 'tools/release/mirror_isolation_check.mjs'), '--repo', ROOT], { stdio: 'pipe' });
  });
  it('is part of the release consistency gate and its impact map', async () => {
    const R = await import(join(APP, 'tools/release/release_consistency_check.mjs'));
    expect(R.CHECKS.map((c) => c.id)).toContain('mirror_isolation');
    expect(R.changedFilesImpact(['.github/workflows/ci-core.yml']).flatMap((x) => x.checks)).toContain('mirror_isolation');
    expect(R.changedFilesImpact([`${M.MIRROR_DIR}/src/gadget-resolver.ts`]).flatMap((x) => x.checks)).toContain('mirror_isolation');
  });
  it('the notice is in the mirror and states frozen, historical, not built or deployed, and names the defect id', () => {
    const t = readFileSync(join(ROOT, M.NOTICE_FILE), 'utf8');
    for (const re of M.NOTICE_REQUIRED) expect(t).toMatch(re);
  });
});

describe('R77-CONV-11 superseded deployment instructions (owner decision: mirror prohibited as deployment source)', () => {
  it('AUTHORITATIVE_SOURCE.md starts with the SUPERSEDED banner and the original text below it is byte-identical to the pinned original', () => {
    const txt = readFileSync(join(ROOT, M.AUTH_FILE), 'utf8');
    expect(txt.startsWith('<!-- BEGIN SUPERSEDED BANNER')).toBe(true);
    const i = txt.indexOf(M.BANNER_END);
    expect(i).toBeGreaterThan(0);
    expect(txt.slice(0, i)).toMatch(/SUPERSEDED - DO NOT DEPLOY/);
    expect(txt.slice(0, i)).toMatch(/prohibited as a future authorised deployment source/);
    const orig = txt.slice(i + M.BANNER_END.length);
    expect(createHash('sha256').update(orig).digest('hex')).toBe(M.AUTH_ORIGINAL_SHA256);
    expect(orig).toMatch(/AUTHORITATIVE MARKETPLACE RELEASE SOURCE/);
  });
  it('the sibling file records evidence and unknowns and does not claim the mirror was never deployed', () => {
    const t = readFileSync(join(ROOT, M.SUPERSEDED_SIBLING), 'utf8');
    expect(t).toMatch(/does not record which directory/i);
    expect(t).toMatch(/Unknown/);
    expect(t).toMatch(/Nothing here asserts that this tree was never deployed/);
  });
  it('removing the banner, editing the preserved original, or deleting the sibling fails the guard', () => {
    const real = readFileSync(join(ROOT, M.AUTH_FILE), 'utf8');
    const orig = real.slice(real.indexOf(M.BANNER_END) + M.BANNER_END.length);
    expect(rules(M.checkMirrorIsolation(fixture({ [M.AUTH_FILE]: orig })))).toContain('superseded-banner-missing');
    expect(rules(M.checkMirrorIsolation(fixture({ [M.AUTH_FILE]: real.replace('Freeze lock generation', 'Freeze lock generation (edited)') })))).toContain('superseded-original-modified');
    expect(rules(M.checkMirrorIsolation(fixture({ [M.AUTH_FILE]: real.replace('SUPERSEDED - DO NOT DEPLOY', 'note') })))).toContain('superseded-banner-missing');
    const d = fixture(); rmSync(join(d, M.SUPERSEDED_SIBLING));
    expect(rules(M.checkMirrorIsolation(d))).toContain('superseded-sibling-missing');
  });
});

describe('R77-CONV-11 mirror isolation: negative controls (scratch repos)', () => {
  it('baseline fixture passes', () => { expect(M.checkMirrorIsolation(fixture()).ok).toBe(true); });
  it('a workflow that builds or deploys from the mirror fails', () => {
    const r = M.checkMirrorIsolation(fixture({ '.github/workflows/deploy.yml': `name: d\non: push\njobs:\n  d:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cd ${M.MIRROR_DIR} && forge deploy\n` }));
    expect(r.ok).toBe(false); expect(rules(r)).toContain('supported-build-surface-references-mirror');
    expect(r.violations.find((v) => v.file === '.github/workflows/deploy.yml')).toBeTruthy();
  });
  it('a package.json script, a Makefile target, a Dockerfile COPY and a manifest reference each fail', () => {
    for (const [f, t] of [
      ['atlassian/forge-app/package.json', `{"scripts":{"build:legacy":"npm --prefix ../../${M.MIRROR_DIR} run build"}}\n`],
      ['Makefile', `legacy:\n\tcd ${M.MIRROR_DIR} && forge deploy\n`],
      ['Dockerfile', `COPY ${M.MIRROR_DIR}/ /app/\n`],
      ['atlassian/forge-app/manifest.yml', `# include ${M.MIRROR_DIR}\napp:\n  id: x\n`],
    ]) {
      const r = M.checkMirrorIsolation(fixture({ [f]: t }));
      expect(r.ok, f).toBe(false);
      expect(r.violations.some((v) => v.file === f && v.rule === 'supported-build-surface-references-mirror'), f).toBe(true);
    }
  });
  it('a build/deploy script under tools/ or scripts/ fails; an allowlisted retired script does not', () => {
    const r = M.checkMirrorIsolation(fixture({ 'tools/ship.sh': `#!/usr/bin/env bash\ncd ${M.MIRROR_DIR} && npm run build\n` }));
    expect(r.violations.map((v) => v.file)).toContain('tools/ship.sh');
    expect(r.violations.map((v) => v.file)).not.toContain(M.ALLOWLIST[0].path);
  });
  it('documentation mentions are not build paths and do not fail', () => {
    expect(M.checkMirrorIsolation(fixture({ 'docs/note.md': `see ${M.MIRROR_DIR}/README.md\n` })).ok).toBe(true);
  });
  it('removing the frozen notice fails', () => {
    const d = fixture({}, { omit: ['notice'] });
    expect(rules(M.checkMirrorIsolation(d))).toContain('frozen-notice-missing');
  });
  it('a notice that no longer says not-to-be-deployed fails', () => {
    const r = M.checkMirrorIsolation(fixture({ [M.NOTICE_FILE]: '# Notice\nThis folder is old.\n' }));
    expect(rules(r)).toContain('frozen-notice-incomplete');
  });
  it('editing the preserved evidence file (fixing the defect in the mirror) fails until an owner decision updates the pin', () => {
    const real = readFileSync(join(ROOT, M.FROZEN_FILE), 'utf8');
    const r = M.checkMirrorIsolation(fixture({}, { resolverText: real.replace('Object.keys(canonicalInput).sort()', 'undefined') }));
    expect(rules(r)).toContain('frozen-file-modified');
  });
  it('a stale allowlist entry (script no longer mentions the mirror) fails', () => {
    const r = M.checkMirrorIsolation(fixture({ [M.ALLOWLIST[0].path]: '# nothing here\n' }));
    expect(rules(r)).toContain('stale-allowlist-entry');
  });
});
