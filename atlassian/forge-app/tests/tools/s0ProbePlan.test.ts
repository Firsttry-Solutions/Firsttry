import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { refusals, manifestDelta } from '../../tools/variants/variant_guard.mjs';
import { S0_PROBES, sanitiseProbe, verdict } from '../../variants/s0-scope-probe/s0ProbePlan';
describe('S0 probe plan', () => {
  it('is read-only: GET only, no write/manage scope', () => {
    expect(S0_PROBES.every((p) => p.method === 'GET')).toBe(true);
    expect(S0_PROBES.flatMap((p) => p.scopes).filter((s) => /^(write|delete|manage):/.test(s))).toEqual([]);
  });
  it('distinguishes the two JSM organisation scopes', () => {
    const s = (id: string) => S0_PROBES.find((p) => p.id === id)!.scopes;
    expect(s('jsm-org-global')).toEqual(['read:organization:jira-service-management']);
    expect(s('jsm-org-per-desk')).toEqual(['read:servicedesk.organization:jira-service-management']);
  });
  it('sanitiser keeps shape only: no identifier, name or text survives', () => {
    const r = sanitiseProbe('group-member', 200, { startAt: 0, maxResults: 50, total: 2, isLast: true, values: [{ accountId: 'acct-SECRET-1', displayName: 'Secret Name', emailAddress: 'x@y.z' }, { accountId: 'acct-SECRET-2' }] });
    expect(r).toEqual({ id: 'group-member', statusClass: '2xx', classification: 'OK', count: 2, pagingKeys: ['startAt', 'maxResults', 'total', 'isLast'], pageSize: 50, isLastPresent: true });
    expect(JSON.stringify(r)).not.toMatch(/SECRET|x@y\.z/);
    expect(sanitiseProbe('a', 403, { message: 'user acct-SECRET lacks scope' }).classification).toBe('PERMISSION_DENIED');
    expect(JSON.stringify(sanitiseProbe('a', 403, { message: 'user acct-SECRET lacks scope' }))).not.toContain('SECRET');
    expect(sanitiseProbe('a', null, null).classification).toBe('NETWORK');
  });
  it('verdict compares only booleans', () => {
    expect(verdict(sanitiseProbe('a', 200, []), true)).toBe('MATCH'); expect(verdict(sanitiseProbe('a', 403, {}), true)).toBe('MISMATCH');
  });
  describe('isolation', () => {
    const registry = JSON.parse(readFileSync('tools/variants/variants.json', 'utf8'));
    const shipped = readFileSync('manifest.yml', 'utf8'); const variant = readFileSync('variants/s0-scope-probe/manifest.s0-scope-probe.variant.yml', 'utf8');
    const scopesOf = (t: string) => (/^\s{2}scopes:\n((?:\s{4}- .+\n)+)/m.exec(t)?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*- /, '').trim()).filter(Boolean);
    it('the production manifest holds only the three shipped scopes; expanded scopes exist only in the variant, read-only, additively', () => {
      expect(scopesOf(shipped)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
      const extra = scopesOf(variant).filter((x) => !scopesOf(shipped).includes(x));
      expect(extra.length).toBeGreaterThan(5); expect(extra.every((x) => /^read:/.test(x))).toBe(true);
      expect(manifestDelta(shipped, variant).ok).toBe(true);
    });
    it('is inert: no overlay, and no production source imports the variant', () => {
      expect(registry.variants['s0-scope-probe'].overlay).toBeUndefined();
      const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : []; });
      expect(walk('src').filter((f) => /s0-scope-probe|s0ProbePlan/.test(readFileSync(f, 'utf8')))).toEqual([]);
    });
    it('the deployment guard rejects production, the shipped/production app ids, and an unnamed or non-allowed environment for this variant', () => {
      const ok = 'ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555';
      const r = (o: object) => refusals({ registry, variant: 's0-scope-probe', env: 'staging', appId: ok, shippedManifest: shipped, variantManifest: variant, ...o });
      expect(r({})).toEqual([]);
      expect(r({ env: 'production' })).toContain('PRODUCTION_ENVIRONMENT_REFUSED');
      expect(r({ env: undefined })).toContain('ENVIRONMENT_NOT_NAMED');
      for (const id of registry.refuse.appIds) expect(r({ appId: `ari:cloud:ecosystem::app/${id}` })).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
    });
  });
});
