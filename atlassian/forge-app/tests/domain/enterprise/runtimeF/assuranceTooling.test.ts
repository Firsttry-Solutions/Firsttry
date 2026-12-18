/**
 * Runtime builder F / assurance engineering tools: offline dependency inventory (tools/dependency_audit.mjs) and secret scan (tools/secret_scan.mjs).
 * Hostile samples are assembled from fragments so this file itself contains no secret-shaped literal.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-expect-error plain ESM tool without types
import * as dep from '../../../../tools/dependency_audit.mjs';
// @ts-expect-error plain ESM tool without types
import * as scan from '../../../../tools/secret_scan.mjs';

const APP = join(__dirname, '..', '..', '..', '..');
const lock = (pkgs: Record<string, unknown>) => ({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...pkgs } });
const SNAP = { generatedAtUtc: '2026-12-01T00:00:00Z', source: 'test fixture', advisories: [{ id: 'ADV-1', package: 'left-pad', vulnerableRange: '<1.3.0', severity: 'HIGH', title: 't' }, { id: 'ADV-2', package: 'foo', vulnerableRange: '>=2.0.0 <2.4.1 || =3.0.0', severity: 'CRITICAL' }] };

describe('dependency audit: inventory, snapshot check, never claims clean', () => {
  it('versions and ranges are compared correctly (hostile: prerelease, boundary, OR sets, invalid ranges throw)', () => {
    expect(dep.compareVersions('1.2.3', '1.10.0')).toBe(-1); expect(dep.compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1); expect(dep.compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(dep.inRange('1.2.9', '<1.3.0')).toBe(true); expect(dep.inRange('1.3.0', '<1.3.0')).toBe(false);
    expect(dep.inRange('2.4.1', '>=2.0.0 <2.4.1 || =3.0.0')).toBe(false); expect(dep.inRange('2.4.0', '>=2.0.0 <2.4.1 || =3.0.0')).toBe(true); expect(dep.inRange('3.0.0', '>=2.0.0 <2.4.1 || =3.0.0')).toBe(true);
    for (const bad of ['', '^1.2.3', '1.x', '<>1.0.0']) expect(() => dep.inRange('1.0.0', bad), bad).toThrow('RANGE_INVALID');
    expect(() => dep.compareVersions('banana', '1.0.0')).toThrow('VERSION_UNPARSEABLE');
  });
  it('inventory lists name, version, resolved, integrity presence; a registry package without integrity is a problem', () => {
    const r = dep.auditLock(lock({ 'node_modules/a': { version: '1.0.0', resolved: 'https://r/a.tgz', integrity: 'sha512-x' }, 'node_modules/b': { version: '2.0.0', resolved: 'https://r/b.tgz' }, 'node_modules/l': { link: true } }), null);
    expect(r.packages).toBe(3); expect(r.integrityProblems).toEqual(['b@2.0.0']);
    expect(r.inventory[0]).toEqual({ name: 'a', version: '1.0.0', resolved: 'https://r/a.tgz', integrityPresent: true, link: false, dev: false });
  });
  it('WITHOUT a snapshot the status is DEPENDENCY_AUDIT_NOT_PERFORMED and the note says it is not a clean result', () => {
    const r = dep.auditLock(lock({ 'node_modules/left-pad': { version: '1.0.0', resolved: 'u', integrity: 'i' } }), null);
    expect(r.status).toBe('DEPENDENCY_AUDIT_NOT_PERFORMED'); expect(r.note).toMatch(/NOT a clean result/); expect(r.matches).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/"status":"(?:CLEAN|OK|PASS)/);
  });
  it('with a snapshot: matches are reported by id and severity; no match is SNAPSHOT_NO_MATCH, still not a clean claim; a malformed snapshot throws', () => {
    const hit = dep.auditLock(lock({ 'node_modules/left-pad': { version: '1.2.0', resolved: 'u', integrity: 'i' }, 'node_modules/foo': { version: '2.4.1', resolved: 'u', integrity: 'i' } }), SNAP);
    expect(hit.status).toBe('SNAPSHOT_MATCHES'); expect(hit.matches.map((m: any) => m.id)).toEqual(['ADV-1']);
    const none = dep.auditLock(lock({ 'node_modules/left-pad': { version: '1.3.0', resolved: 'u', integrity: 'i' } }), SNAP);
    expect(none.status).toBe('SNAPSHOT_NO_MATCH'); expect(none.note).toMatch(/NOT a vulnerability-free claim/);
    expect(() => dep.auditLock(lock({}), { advisories: 'x' })).toThrow('SNAPSHOT_INVALID');
    expect(() => dep.auditLock({ packages: null }, null)).toThrow('LOCKFILE_UNSUPPORTED');
  });
  it('the real lockfile is inventoried: every registry package carries integrity; the CLI reports NOT_PERFORMED unless a snapshot is committed', () => {
    const r = dep.auditLock(JSON.parse(readFileSync(join(APP, 'package-lock.json'), 'utf8')), null);
    expect(r.packages).toBeGreaterThan(100); expect(r.integrityProblems).toEqual([]);
    const out = execFileSync('node', ['tools/dependency_audit.mjs'], { cwd: APP }).toString();
    expect(out).toContain(existsSync(join(APP, 'tools/advisory_snapshot.json')) ? 'SNAPSHOT_' : 'DEPENDENCY_AUDIT_NOT_PERFORMED');
  });
});

describe('secret scan: patterns, entropy, allow-list with justification, CI-testable', () => {
  const t = (...p: string[]) => p.join('');
  it('detects each pattern family and never prints the secret', () => {
    const samples: Array<[string, string]> = [
      ['AWS_ACCESS_KEY_ID', `k = '${t('AK', 'IA', 'ABCDEFGHIJKLMNOP')}'`], ['PRIVATE_KEY_BLOCK', t('-----BEGIN RSA ', 'PRIVATE KEY-----')], ['GITHUB_TOKEN', t('gh', 'p_', 'a'.repeat(36))],
      ['SLACK_TOKEN', t('xo', 'xb-', '1234567890-abcdefghij')], ['ATLASSIAN_API_TOKEN', t('AT', 'ATT', 'x'.repeat(30))], ['STRIPE_KEY', t('sk', '_live_', 'a1B2c3D4e5F6g7H8i9')],
      ['JWT', t('ey', 'JhbGciOiJIUzI1NiJ9', '.ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.abcdefghijklmnop')], ['BEARER_LITERAL', t('Bea', 'rer ', 'A'.repeat(20), 'b'.repeat(20))],
      ['URL_CREDENTIALS', t('postgres', '://admin:', 'hunter22', '@db.example.com')], ['SECRET_ASSIGNMENT', t('api_', 'key = "', 'Zx9Qw8Er7Ty6Ui5Op4"')],
    ];
    for (const [rule, text] of samples) {
      const f = scan.scanText('x.ts', text); expect(f.map((x: any) => x.rule), rule).toContain(rule);
      for (const x of f) { expect(JSON.stringify(x)).not.toContain(text.slice(-12)); expect(x.fingerprint).toMatch(/^[0-9a-f]{16}$/); }
    }
  });
  it('entropy heuristic: a random-looking quoted token is flagged; words, hex digests, paths and low-entropy strings are not', () => {
    expect(scan.scanText('x.ts', `const v = '${t('q8Zk2', 'Lw9Xr4', 'Tn7Bv3', 'Mc6Jd1', 'Hs5Gf0Pa8Ye')}';`).map((x: any) => x.rule)).toContain('HIGH_ENTROPY_STRING');
    for (const ok of ["'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop'", `'${'a'.repeat(64)}'`, "'src/domain/enterprise/assurance/authorize.ts'", "'0123456789abcdef0123456789abcdef01234567'", "'this-is-just-a-long-identifier-name-value'"]) expect(scan.scanText('x.ts', `const v = ${ok};`), ok).toEqual([]);
  });
  it('shannon entropy is ordered: constant < words < random', () => { expect(scan.shannon('aaaaaaaa')).toBe(0); expect(scan.shannon('q8Zk2Lw9Xr4Tn7Bv3Mc6')).toBeGreaterThan(scan.shannon('abababab')); });
  it('allow-list: a justified entry suppresses exactly its finding; a missing/short justification and a stale entry are errors; an un-listed finding remains', () => {
    const f = scan.scanText('a.ts', t('k = "', 'api_', 'key": "', '"') + `${t('api_', 'key = "', 'Zx9Qw8Er7Ty6Ui5Op4"')}`);
    expect(f.length).toBeGreaterThan(0);
    const good = { entries: f.map((x: any) => ({ fingerprint: x.fingerprint, path: x.path, rule: x.rule, justification: 'fixture used by a redaction test, not a credential' })) };
    expect(scan.applyAllowList(f, good)).toEqual({ remaining: [], errors: [] });
    expect(scan.applyAllowList(f, { entries: [{ ...good.entries[0], justification: 'ok' }] }).errors[0]).toMatch(/ALLOWLIST_ENTRY_INVALID/);
    expect(scan.applyAllowList([], good).errors[0]).toMatch(/ALLOWLIST_ENTRY_STALE/);
    expect(scan.applyAllowList(f, { entries: [] }).remaining.length).toBe(f.length);
    expect(() => scan.applyAllowList(f, null)).toThrow('ALLOWLIST_INVALID');
    expect(scan.applyAllowList(f, { entries: good.entries.map((e: any) => ({ ...e, path: 'other.ts' })) }).remaining.length).toBe(f.length);   // an entry is bound to its path
  });
  it('the tracked tree has NO un-allow-listed finding, every allow-list entry is justified and still matches, and the CLI exits 0', () => {
    const findings = scan.scanTracked(APP);
    const allow = JSON.parse(readFileSync(join(APP, 'tools/secret_scan_allowlist.json'), 'utf8'));
    const r = scan.applyAllowList(findings, allow);
    expect(r.errors).toEqual([]); expect(r.remaining).toEqual([]);
    for (const e of allow.entries) expect(e.justification.length).toBeGreaterThanOrEqual(20);
    expect(execFileSync('node', ['tools/secret_scan.mjs'], { cwd: APP }).toString()).toMatch(/0 not allow-listed, 0 allow-list errors/);
  });
  it('no new enterprise runtime file is allow-listed: the allow-list names only legacy fixtures, docs and test canaries', () => {
    const allow = JSON.parse(readFileSync(join(APP, 'tools/secret_scan_allowlist.json'), 'utf8'));
    for (const e of allow.entries) expect(e.path).not.toMatch(/^src\/(?:infra|resolvers)\/enterprise\//);
  });
});
