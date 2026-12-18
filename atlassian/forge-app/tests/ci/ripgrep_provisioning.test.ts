/** R77 CI: ripgrep is provisioned from a pinned, SHA-256-verified archive and FAILS CLOSED. No apt dependency, no waiver, no unverified binary. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = join(__dirname, '../../../..');
const script = join(root, 'scripts/ci/provision_ripgrep.sh');
const workflows = join(root, '.github/workflows');
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

let tmp: string; let good: string; let noBinary: string; let wrongVersion: string;
// Test fixtures only: tiny archives whose `rg` reports a version. They exercise the script's verification logic offline; production uses the real pinned upstream archive.
function makeArchive(name: string, files: Record<string, string>): string {
  const dir = join(tmp, `src-${name}`); mkdirSync(dir, { recursive: true });
  for (const [f, body] of Object.entries(files)) { writeFileSync(join(dir, f), body); chmodSync(join(dir, f), 0o755); }
  const out = join(tmp, `${name}.tar.gz`);
  const r = spawnSync('tar', ['-czf', out, '-C', dir, '.'], { encoding: 'utf8' }); expect(r.status).toBe(0);
  return out;
}
function run(env: Record<string, string>) {
  const dir = join(tmp, `inst-${Math.random().toString(36).slice(2)}`);
  const r = spawnSync('bash', [script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, RG_SKIP_PREINSTALLED: '1', RG_INSTALL_DIR: dir, ...env } });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
}

describe('pinned ripgrep provisioning (fail closed)', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'ft-rg-'));
    good = makeArchive('good', { rg: '#!/bin/sh\necho "ripgrep 14.1.1 (fixture)"\n' });
    noBinary = makeArchive('nobin', { 'README': 'no executable here\n' });
    wrongVersion = makeArchive('wrongver', { rg: '#!/bin/sh\necho "ripgrep 0.0.1 (fixture)"\n' });
  });
  afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

  it('installs when the archive matches the pinned SHA-256 and reports the pinned version', () => {
    const r = run({ RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: sha(good) });
    expect(r.status).toBe(0); expect(r.out).toMatch(/SHA-256 verified/); expect(existsSync(join(r.dir, 'rg'))).toBe(true);
  });
  it('exports the install directory through GITHUB_PATH so later workflow steps can run rg (a child process cannot change the calling shell PATH)', () => {
    const gp = join(tmp, 'github_path'); writeFileSync(gp, '');
    const r = run({ RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: sha(good), GITHUB_PATH: gp });
    expect(r.status).toBe(0); expect(readFileSync(gp, 'utf8').trim()).toBe(r.dir);
  });
  it('FAILS (non-zero, nothing installed) on a checksum mismatch', () => {
    const r = run({ RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: '0'.repeat(64) });
    expect(r.status).not.toBe(0); expect(r.out).toMatch(/SHA-256 mismatch/); expect(existsSync(join(r.dir, 'rg'))).toBe(false);
  });
  it('FAILS when the verified archive contains no executable rg (missing binary)', () => {
    const r = run({ RG_PIN_URL: `file://${noBinary}`, RG_PIN_SHA256: sha(noBinary) });
    expect(r.status).not.toBe(0); expect(r.out).toMatch(/no executable 'rg'/);
  });
  it('FAILS when the installed binary is not the pinned version', () => {
    const r = run({ RG_PIN_URL: `file://${wrongVersion}`, RG_PIN_SHA256: sha(wrongVersion) });
    expect(r.status).not.toBe(0); expect(r.out).toMatch(/not the pinned 14\.1\.1/);
  });
  it('FAILS when the download is unavailable, and when the pinned digest is malformed', () => {
    expect(run({ RG_PIN_URL: `file://${join(tmp, 'absent.tar.gz')}`, RG_PIN_SHA256: sha(good) }).status).not.toBe(0);
    expect(run({ RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: 'nothex' }).status).not.toBe(0);
  });
  it('uses a preinstalled rg without downloading, and fails closed when none exists and the archive is bad', () => {
    const bin = join(tmp, 'pbin'); mkdirSync(bin); writeFileSync(join(bin, 'rg'), '#!/bin/sh\necho "ripgrep 14.1.1 (preinstalled)"\n'); chmodSync(join(bin, 'rg'), 0o755);
    const ok = run({ RG_SKIP_PREINSTALLED: '0', PATH: `${bin}:${process.env.PATH}`, RG_PIN_URL: `file://${join(tmp, 'absent.tar.gz')}` });
    expect(ok.status).toBe(0); expect(ok.out).toMatch(/RG_ROUTE=PREINSTALLED RG_VERSION=14\.1\.1 CHECKSUM_VERIFIED=no/);
    const noRg = run({ RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: '1'.repeat(64) });
    expect(noRg.status).not.toBe(0);
  });
  describe('preinstalled compatibility policy (minimum version, parseable)', () => {
    const pre = (name: string, banner: string) => { const d = join(tmp, `pre-${name}`); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'rg'), `#!/bin/sh\necho "${banner}"\n`); chmodSync(join(d, 'rg'), 0o755); return d; };
    const withPre = (d: string, extra: Record<string, string> = {}) => run({ RG_SKIP_PREINSTALLED: '0', PATH: `${d}:${process.env.PATH}`, RG_PIN_URL: `file://${good}`, RG_PIN_SHA256: sha(good), ...extra });
    it('accepts a preinstalled rg at or above the minimum (12.0.0) and records route PREINSTALLED, not checksum-verified', () => {
      for (const v of ['12.0.0', '13.0.0', '14.1.0 (rev 4649aa9700)']) { const r = withPre(pre(`ok${v.length}`, `ripgrep ${v}`)); expect(r.status, v).toBe(0); expect(r.out).toMatch(/RG_ROUTE=PREINSTALLED/); expect(r.out).toMatch(/CHECKSUM_VERIFIED=no/); expect(r.out).not.toMatch(/SHA-256 verified/); }
    });
    it('a too-old preinstalled rg is NOT accepted: falls through to the pinned download (route PINNED_DOWNLOAD, checksum verified)', () => {
      const r = withPre(pre('old', 'ripgrep 11.0.2')); expect(r.status).toBe(0);
      expect(r.out).toMatch(/older than the required minimum 12\.0\.0/); expect(r.out).toMatch(/RG_ROUTE=PINNED_DOWNLOAD RG_VERSION=14\.1\.1 CHECKSUM_VERIFIED=yes/); expect(existsSync(join(r.dir, 'rg'))).toBe(true);
    });
    it('a too-old preinstalled rg plus a bad pinned archive FAILS closed', () => {
      const r = withPre(pre('old2', 'ripgrep 0.10.0'), { RG_PIN_SHA256: '2'.repeat(64) }); expect(r.status).not.toBe(0); expect(r.out).toMatch(/SHA-256 mismatch/);
    });
    it('an unparseable preinstalled version is NOT accepted (falls through; fails closed if the pinned path fails)', () => {
      for (const banner of ['grep (GNU grep) 3.11', 'ripgrep', 'ripgrep dev-build', 'ripgrep 14.1']) {
        const d = pre(`bad${banner.length}`, banner);
        const r = withPre(d); expect(r.status, banner).toBe(0); expect(r.out, banner).toMatch(/unparseable version/); expect(r.out).toMatch(/RG_ROUTE=PINNED_DOWNLOAD/);
        const f = withPre(d, { RG_PIN_SHA256: '3'.repeat(64) }); expect(f.status, banner).not.toBe(0);
      }
    });
    it('the minimum can be raised (RG_MIN_VERSION) and a preinstalled rg below it is rejected', () => {
      const r = withPre(pre('min', 'ripgrep 13.0.0'), { RG_MIN_VERSION: '14.0.0' }); expect(r.out).toMatch(/older than the required minimum 14\.0\.0/); expect(r.out).toMatch(/PINNED_DOWNLOAD/);
    });
  });
  it('the committed pin is a 64-hex SHA-256 of a versioned upstream release URL', () => {
    const s = readFileSync(script, 'utf8');
    expect(s).toMatch(/RG_PIN_SHA256="\$\{RG_PIN_SHA256:-[0-9a-f]{64}\}"/);
    expect(s).toMatch(/github\.com\/BurntSushi\/ripgrep\/releases\/download\/\$\{RG_PIN_VERSION\}\//);
    expect(s).toMatch(/set -euo pipefail/);
  });
  it('every workflow that needs ripgrep provisions it through the pinned script, never apt, with no failure waiver', () => {
    for (const f of readdirSync(workflows).filter((n) => n.endsWith('.yml'))) {
      const t = readFileSync(join(workflows, f), 'utf8');
      expect(t, f).not.toMatch(/apt(-get)?\s+install[^\n]*ripgrep/);
      if (/Install ripgrep/.test(t)) {
        expect(t, f).toMatch(/bash scripts\/ci\/provision_ripgrep\.sh/);
        const step = t.slice(t.indexOf('Install ripgrep')).split(/\n\s*- /)[0];
        expect(step, f).not.toMatch(/continue-on-error|\|\|\s*true/);
        // The provisioned rg is only on PATH for LATER steps (GITHUB_PATH); a bare rg call in the same step fails with 127 (seen in run 48613699810).
        expect(step.split('\n').filter((l) => /^\s*rg(\s|$)/.test(l)), f).toEqual([]);
      }
    }
  });
});
