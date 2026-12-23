import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain ESM tool
import { inVulnerableRange, resolvedVersions, watch, safe } from '../../tools/advisory_watch.mjs';

describe('advisory watch (upstream advisories the npm database may lag)', () => {
  it('range matching: the undici 7.30.4 advisories', () => {
    expect(inVulnerableRange('7.30.2', '>= 7.29.1, < 7.30.4')).toBe(true);
    expect(inVulnerableRange('7.30.4', '>= 7.29.1, < 7.30.4')).toBe(false);
    expect(inVulnerableRange('7.30.5', '>= 7.17.0, < 7.30.4')).toBe(false);
    expect(inVulnerableRange('7.29.0', '>= 7.29.1, < 7.30.4')).toBe(false);
    expect(inVulnerableRange('1.2.3', '= 1.2.3')).toBe(true);
  });
  it('fails closed on unparseable input', () => { expect(inVulnerableRange('weird', '< 1.0.0')).toBe(true); expect(inVulnerableRange('1.0.0', 'garbage')).toBe(true); expect(inVulnerableRange('1.0.0', '')).toBe(true); });
  it('resolves every instance of a watched package and keeps the dev flag', () => {
    const lock = { packages: { '': {}, 'node_modules/undici': { version: '7.30.2', dev: true }, 'node_modules/a/node_modules/undici': { version: '6.1.0' }, 'node_modules/other': { version: '1.0.0' } } };
    expect(resolvedVersions(lock, ['undici'])).toEqual([{ name: 'undici', version: '7.30.2', dev: true }, { name: 'undici', version: '6.1.0', dev: false }]);
  });
  it('reports an affected resolved version and nothing for a patched one', async () => {
    const adv = [{ ghsa_id: 'GHSA-pj2v-wx4q-45vc', severity: 'moderate', vulnerabilities: [{ package: { name: 'undici' }, vulnerable_version_range: '>= 7.29.1, < 7.30.4', first_patched_version: '7.30.4' }] }];
    const mk = (version: string) => ({ packages: { 'node_modules/undici': { version, dev: true } } });
    const f = await watch({ lock: mk('7.30.2'), watched: ['undici'], fetchAdvisories: async () => adv });
    expect(f).toEqual([{ package: 'undici', version: '7.30.2', dev: true, ghsa: 'GHSA-pj2v-wx4q-45vc', severity: 'moderate', range: '>= 7.29.1, < 7.30.4', patched: '7.30.4' }]);
    expect(await watch({ lock: mk('7.30.5'), watched: ['undici'], fetchAdvisories: async () => adv })).toEqual([]);
  });
  it('no false green: a lockfile without a packages map is refused', () => {
    expect(() => resolvedVersions({ lockfileVersion: 1, dependencies: {} }, ['undici'])).toThrow(/packages/);
    expect(() => resolvedVersions(null, ['undici'])).toThrow();
  });
  it('a withdrawn advisory is ignored; an API failure propagates (never reads as clean)', async () => {
    const lock = { packages: { 'node_modules/undici': { version: '7.30.2', dev: true } } };
    const adv = [{ ghsa_id: 'GHSA-x', severity: 'high', withdrawn_at: '2026-01-01T00:00:00Z', vulnerabilities: [{ package: { name: 'undici' }, vulnerable_version_range: '< 9.0.0' }] }];
    expect(await watch({ lock, watched: ['undici'], fetchAdvisories: async () => adv })).toEqual([]);
    await expect(watch({ lock, watched: ['undici'], fetchAdvisories: async () => { throw new Error('advisory API 503'); } })).rejects.toThrow(/503/);
  });
  it('untrusted advisory text cannot carry a workflow command or control characters', () => {
    expect(safe('::error::pwn\n::add-mask::x')).not.toMatch(/::|\n/);
    expect(safe('GHSA-pj2v-wx4q-45vc')).toBe('GHSA-pj2v-wx4q-45vc');
    expect(safe('>= 7.29.1, < 7.30.4')).toBe('>= 7.29.1, < 7.30.4');
  });
  it('the production provenance placeholder stays explicitly UNVERIFIED while deployedSha is null', () => {
    const r = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../release/production.json'), 'utf8'));
    if (r.deployedSha === null) expect(r.deployedSource).toBe('UNVERIFIED');
  });
});
