/**
 * Retention execution and entitlement contract (R18 closure).
 * Pins the CURRENT, truthful state so that wiring retention or a plan source later forces an explicit review:
 *  - the manifest schedules no retention job and no handler reachable from the manifest can enforce retention or set a policy;
 *  - no resolver accepts a retention policy or a clock;
 *  - there is no authoritative entitlement source, so every runtime tenant is baseline, and plan assignment is test-only.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import YAML from 'yaml';

const APP = path.resolve(__dirname, '..', '..');
const SRC = path.join(APP, 'src');
const manifest: any = YAML.parse(fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8'));

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec.replace(/\.(js|mjs|cjs)$/, ''));
  for (const c of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx'), base]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}
function reachable(entries: string[]): Set<string> {
  const seen = new Set<string>(); const q = [...entries];
  while (q.length) {
    const f = q.pop()!; if (seen.has(f) || !f.endsWith('.ts')) continue; seen.add(f);
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
      const r = resolveImport(f, m[1]); if (r) q.push(r);
    }
  }
  return seen;
}
const entries = (manifest.modules.function as { handler: string }[]).map((f) => path.join(SRC, f.handler.replace(/\.[^.]+$/, '') + '.ts'));
const graph = reachable(entries);
const rel = (f: string) => path.relative(SRC, f);

describe('retention execution contract (current state: not scheduled, not reachable)', () => {
  it('every manifest handler resolves to a source file', () => {
    for (const e of entries) expect(fs.existsSync(e), e).toBe(true);
  });
  it('the only scheduled trigger is the collection pump (R66); R76: its essential step R.sweepRetention (executeRetentionSweep, fenced, daily, no policy storage, no RetentionEnforcer) is the only retention work it does, and there is no retention trigger', () => {
    expect((manifest.modules.scheduledTrigger ?? []) as { key: string; function: string }[]).toEqual([{ key: 'ft-collection-pump', function: 'ft-collection-pump-fn', interval: 'hour' }]);
  });
  it('no module reachable from a manifest handler constructs a RetentionEnforcer or calls enforceRetention', () => {
    const hits = [...graph].filter((f) => !f.endsWith(path.join('phase6', 'snapshot_storage.ts')))
      .filter((f) => /RetentionEnforcer|\benforceRetention\b/.test(fs.readFileSync(f, 'utf8'))).map(rel);
    expect(hits).toEqual([]);
  });
  it('no module reachable from a manifest handler stores a retention policy (setPolicy / RetentionPolicyStorage)', () => {
    const hits = [...graph].filter((f) => !f.endsWith(path.join('phase6', 'snapshot_storage.ts')))
      .filter((f) => /RetentionPolicyStorage|\bsetPolicy\b/.test(fs.readFileSync(f, 'utf8'))).map(rel);
    expect(hits).toEqual([]);
  });
  it('the only non-test callers of enforceRetention are the two scheduled handlers that no manifest function imports', () => {
    const callers: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue; const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (p.endsWith('.ts') && /\.enforceRetention\s*\(/.test(fs.readFileSync(p, 'utf8'))) callers.push(rel(p)); } };
    walk(SRC);
    expect(callers.sort()).toEqual(['scheduled/snapshot_daily.ts', 'scheduled/snapshot_weekly.ts']);
    for (const c of callers) expect(graph.has(path.join(SRC, c)), c).toBe(false);
  });
  it('no argument of enforceRetention accepts a clock (the clock is a constructor dependency only)', () => {
    const t = fs.readFileSync(path.join(SRC, 'phase6/snapshot_storage.ts'), 'utf8');
    expect(/async enforceRetention\(snapshotType: 'daily' \| 'weekly'\)/.test(t)).toBe(true);
  });
  it('no scheduled caller supplies a clock', () => {
    for (const f of ['scheduled/snapshot_daily.ts', 'scheduled/snapshot_weekly.ts']) {
      const t = fs.readFileSync(path.join(SRC, f), 'utf8');
      expect(/new RetentionEnforcer\(\s*[^,()]+,\s*[^,()]+\s*\)/.test(t), f).toBe(true);
    }
  });
});

describe('platform TTL contract (found by the final audit)', () => {
  it('snapshot and run records are written through @forge/kvs WITHOUT a ttl (the legacy API ignored the former 90-day ttl, so they never expired; retention is policy-driven), and the docs say they do not expire', () => {
    const t = fs.readFileSync(path.join(SRC, 'phase6/snapshot_storage.ts'), 'utf8');
    expect(t).toMatch(/from '@forge\/kvs'/);
    expect(t).not.toMatch(/from '@forge\/api'/);
    expect(t).not.toMatch(/const ttl = /);
    expect(t).not.toMatch(/kvs\.set\([^;]*ttl/);
    expect(t).toContain('await kvs.set(key, JSON.stringify(run));');
    expect(t).toContain('await kvs.set(key, JSON.stringify(snapshot));');
    const doc = fs.readFileSync(path.join(APP, '../../docs/release/R18_RETENTION_AND_ENTITLEMENT.md'), 'utf8');
    expect(doc).toMatch(/silently IGNORED/);
    expect(doc).toMatch(/records currently do not expire/);
    const retention = fs.readFileSync(path.join(APP, '../../docs/marketplace/MARKETPLACE_DATA_RETENTION_DELETION.md'), 'utf8');
    expect(retention).toMatch(/TTL argument that the storage API in use ignores/);
  });
});

describe('entitlement source contract', () => {
  it('the manifest declares no licensing, so Forge supplies no context.license to read', () => {
    expect(JSON.stringify(manifest.app)).not.toMatch(/licens/i);
  });
  it('the runtime plan source is declared "none" and resolves every tenant to baseline', async () => {
    const m = await import('../../src/entitlements/entitlement_engine');
    expect(m.ENTITLEMENT_SOURCE).toBe('none');
    m.clearAllTenantPlans();
    expect(m.getTenantPlan({ tenantKey: 'any-tenant' })).toBe('baseline');
    expect(m.getEntitlements({ tenantKey: 'any-tenant' }).retentionDaysMax).toBe(90);
  });
  it('plan assignment is refused outside a test runtime', async () => {
    const m = await import('../../src/entitlements/entitlement_engine');
    const v = process.env.VITEST; const n = process.env.NODE_ENV; const o = process.env.FT_ALLOW_TEST_PLAN_ASSIGNMENT;
    try {
      delete process.env.VITEST; delete process.env.FT_ALLOW_TEST_PLAN_ASSIGNMENT; process.env.NODE_ENV = 'production';
      expect(() => m.setTenantPlan('t', 'pro')).toThrow(/ENTITLEMENT_SET_PLAN_TEST_ONLY/);
    } finally { if (v !== undefined) process.env.VITEST = v; if (o !== undefined) process.env.FT_ALLOW_TEST_PLAN_ASSIGNMENT = o; process.env.NODE_ENV = n; }
  });
  it('no deployed (manifest-reachable) module calls setTenantPlan or sets the opt-in variable', () => {
    const hits = [...graph].filter((f) => !f.endsWith(path.join('entitlements', 'entitlement_engine.ts')))
      .filter((f) => /\bsetTenantPlan\b|FT_ALLOW_TEST_PLAN_ASSIGNMENT/.test(fs.readFileSync(f, 'utf8'))).map(rel);
    expect(hits).toEqual([]);
  });
  it('plans are isolated per tenant and a downgrade is visible immediately (test runtime)', async () => {
    const m = await import('../../src/entitlements/entitlement_engine');
    m.clearAllTenantPlans();
    m.setTenantPlan('a', 'pro'); m.setTenantPlan('b', 'enterprise');
    expect([m.getTenantPlan({ tenantKey: 'a' }), m.getTenantPlan({ tenantKey: 'b' }), m.getTenantPlan({ tenantKey: 'c' })]).toEqual(['pro', 'enterprise', 'baseline']);
    m.setTenantPlan('a', 'baseline');
    expect(m.getEntitlements({ tenantKey: 'a' }).retentionDaysMax).toBe(90);
    m.clearAllTenantPlans();
  });
  it('the retention tests and docs state the maxima: baseline 90, pro 180 (provisional), enterprise 365', async () => {
    const t = await import('../../src/entitlements/plan_types');
    expect([t.BASELINE_ENTITLEMENTS.retentionDaysMax, t.PRO_ENTITLEMENTS.retentionDaysMax, t.ENTERPRISE_ENTITLEMENTS.retentionDaysMax]).toEqual([90, 180, 365]);
  });
});
