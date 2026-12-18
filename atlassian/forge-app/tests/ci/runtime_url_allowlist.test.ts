/**
 * Runtime URL allowlist gate: positive control on the real tree and negative controls proving that
 * unreviewed URLs, stale/invalid entries, wildcards and obsolete firsttry hosts still fail verification.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const APP = path.resolve(__dirname, '..', '..');
const GATE = path.join(APP, 'tools/marketplace/inventory_external_urls.sh');
const ALLOW = path.join(APP, 'tools/marketplace/runtime_url_allowlist.json');

function run(root: string, allow: string) {
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-url-ev-'));
  fs.mkdirSync(path.join(ev, '01_scan'), { recursive: true });
  return spawnSync('bash', [GATE, ev], { encoding: 'utf8', env: { ...process.env, FT_URL_ROOT: root, FT_URL_ALLOWLIST: allow } });
}
function tree(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-url-root-'));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  }
  return root;
}
function allowFile(entries: unknown[]) {
  const base = JSON.parse(fs.readFileSync(ALLOW, 'utf8'));
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-url-al-')), 'a.json');
  fs.writeFileSync(p, JSON.stringify({ ...base, entries }));
  return p;
}
const GOOD = { file: 'src/a.ts', url: 'https://hooks.slack.com/', class: 'validation-pattern', reason: 'prefix compared against admin input; never requested' };

describe('runtime URL allowlist gate', () => {
  it('passes on the real tree with the committed allowlist', () => {
    const r = run(APP, ALLOW);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('reviewed non-network identifiers');
  }, 60_000);   // spawns the scanner over the whole src tree. Measured 4.8-5.2 s alone (3 runs, R76f QA); 13.3 s in the full suite under load (default 10 s budget exceeded, a timeout, not an assertion failure)
  it('passes when the only URL is an exact reviewed entry', () => {
    const r = run(tree({ 'src/a.ts': 'const p = "https://hooks.slack.com/";\n' }), allowFile([GOOD]));
    expect(r.status).toBe(0);
  });
  it('FAILS on a new, unreviewed URL in src (negative control)', () => {
    const r = run(tree({ 'src/a.ts': 'const p = "https://hooks.slack.com/";\nconst x = "https://evil.example.net/collect";\n' }), allowFile([GOOD]));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('UNLISTED runtime URL');
    expect(r.stdout).toContain('evil.example.net');
  });
  it('FAILS on an obsolete firsttry.run reference even if someone lists it', () => {
    const bad = { ...GOOD, url: 'https://firsttry.run/support', file: 'src/b.ts' };
    const r = run(tree({ 'src/b.ts': 'const s = "https://firsttry.run/support";\n' }), allowFile([bad]));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('invalid allowlist entry');
  });
  it('FAILS on a wildcard entry', () => {
    const bad = { ...GOOD, url: 'https://*.slack.com/' };
    const r = run(tree({ 'src/a.ts': 'x\n' }), allowFile([bad]));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('invalid allowlist entry');
  });
  it('FAILS on an unknown class or a missing reason', () => {
    expect(run(tree({ 'src/a.ts': 'const p = "https://hooks.slack.com/";\n' }), allowFile([{ ...GOOD, class: 'trust-me' }])).status).toBe(1);
    expect(run(tree({ 'src/a.ts': 'const p = "https://hooks.slack.com/";\n' }), allowFile([{ ...GOOD, reason: 'ok' }])).status).toBe(1);
  });
  it('FAILS on a stale allowlist entry that no longer exists in source', () => {
    const r = run(tree({ 'src/a.ts': 'const nothing = 1;\n' }), allowFile([GOOD]));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('STALE allowlist entry');
  });
  it('FAILS when the allowlist file is missing', () => {
    const r = run(tree({ 'src/a.ts': 'x\n' }), '/nonexistent/allow.json');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('allowlist missing');
  });
  it('does not treat test files as runtime', () => {
    const r = run(tree({ 'src/a.test.ts': 'const u = "https://example.org/x";\n' }), allowFile([]));
    expect(r.status).toBe(0);
  });
});
