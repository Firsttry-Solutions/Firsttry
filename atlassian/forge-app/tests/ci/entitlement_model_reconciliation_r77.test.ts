/**
 * R77 A12: the legacy plan model (src/entitlements/*: baseline/pro/enterprise cost-driver limits) and the licensed-capability model
 * (src/domain/enterprise/capabilityTiers.ts: FREE/PAID per capability, the only model that gates behaviour) must not drift into two live sources of truth.
 * Structure only: no final tier mapping is decided here (it needs the Atlassian billing answer, B2).
 * Guards: (1) the legacy source cannot raise any tenant above baseline at runtime; (2) the set of non-test importers of the legacy module is an explicit allowlist
 * (a new importer fails here until reviewed); (3) the domain/enterprise and enterprise resolver layers never import it; (4) legacy plan ids and the domain tiers are the known sets.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ENTITLEMENT_SOURCE, getTenantPlan, clearAllTenantPlans } from '../../src/entitlements/entitlement_engine';
import { ALL_PLANS } from '../../src/entitlements/plan_types';
import { CAPABILITY_TIER } from '../../src/domain/enterprise/capabilityTiers';

const SRC = join(__dirname, '../../src');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) ? [p] : []; });
const files = walk(SRC).filter((p) => !p.includes(`${join(SRC, 'entitlements')}/`));
const importers = files.filter((p) => /from\s+['"][^'"]*\/entitlements(\/[^'"]*)?['"]|import\(['"][^'"]*\/entitlements(\/[^'"]*)?['"]\)/.test(readFileSync(p, 'utf8'))).map((p) => relative(SRC, p)).sort();

describe('R77 A12: one entitlement source of truth', () => {
  it('the legacy source is "none" and every tenant resolves to baseline at runtime', () => {
    clearAllTenantPlans();
    expect(ENTITLEMENT_SOURCE).toBe('none');
    expect(getTenantPlan({ tenantKey: 'any-tenant' } as any)).toBe('baseline');
  });
  it('the only src importer of the legacy module is the phase6 snapshot storage (allowlist; a new importer must be reviewed)', () => {
    expect(importers).toEqual(['phase6/snapshot_storage.ts']);
  });
  it('the sole importer is a documented adapter and its behaviour is characterised by existing tests', () => {
    expect(readFileSync(join(SRC, 'phase6/snapshot_storage.ts'), 'utf8')).toContain('LEGACY_ENTITLEMENT_ADAPTER (R77 A12)');
    const t = readFileSync(join(__dirname, '../phase6/retention_reconciliation.test.ts'), 'utf8');
    for (const must of ['RETENTION_EXCEEDS_PLAN', 'FT_RETENTION_ENTITLEMENT_EXCEEDED', 'setPolicy(policy(91))', 'setPolicy(policy(181))']) expect(t, must).toContain(must);
  });
  it('no importer uses the test-only plan setters', () => {
    for (const rel of importers) expect(readFileSync(join(SRC, rel), 'utf8')).not.toMatch(/setTenantPlan|clearAllTenantPlans/);
  });
  it('the capability-gating layers (domain/enterprise, resolvers/enterprise, services/enterprise, infra/enterprise) never read the legacy model', () => {
    const gating = files.filter((p) => /\/(domain|services|infra|resolvers)\/enterprise\//.test(p) || /\/domain\/enterprise\//.test(p));
    expect(gating.length).toBeGreaterThan(20);
    for (const p of gating) expect(readFileSync(p, 'utf8'), relative(SRC, p)).not.toMatch(/['"][^'"]*\/entitlements(\/[^'"]*)?['"]/);
  });
  it('legacy plan ids and domain tiers are the known sets (adding either requires an explicit mapping decision)', () => {
    expect(Object.keys(ALL_PLANS).sort()).toEqual(['baseline', 'enterprise', 'pro']);
    expect([...new Set(Object.values(CAPABILITY_TIER))].sort()).toEqual(['FREE', 'PAID']);
  });
});
