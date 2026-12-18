/**
 * R77 WS4 L16: reconcile the legacy plan model (src/entitlements/*) with the live licence model. DECISION: RECONCILE, NOT DELETE. The legacy module is referenced (phase6/snapshot_storage.ts for the per-plan
 * retention maximum, tests/p7_entitlements.test.ts, tests/phase6/retention_reconciliation.test.ts, tests/ci/entitlement_model_reconciliation_r77.test.ts), so it stays as ONE documented adapter whose source is
 * 'none' (every tenant is baseline). The live model that gates behaviour is the licence read (entitlement.ts classifyEntitlement / paidFeaturesAllowed) plus capabilityTiers.ts FREE/PAID.
 * This test proves, on the import GRAPH (not only on direct importers), that no second entitlement model is REACHABLE from any gating path, and that the legacy model cannot change a gating decision at runtime:
 *  (1) transitive closure of every licence/gating module and of the enterprise registry never reaches src/entitlements/*;
 *  (2) the set of modules that can reach the legacy module is exactly the retention adapter and its own importers, none of them a gating module;
 *  (3) the adapter takes one named import and reads only the per-plan retention maximum and the plan id (a log label);
 *  (4) the legacy exports that could mint, change or consume a plan or a usage allowance are named nowhere in src outside the legacy module;
 *  (5) at runtime, forcing any legacy plan for a tenant changes no licence assessment, no capability tier and no feature policy;
 *  (6) a plan id is never read from storage or the licence: no kv/forge/storage call in the legacy plan source.
 * Structure only. The final mapping of Atlassian licence data to tiers needs the Atlassian billing answer (B2); nothing here decides it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { classifyEntitlement, paidFeaturesAllowed, readLicenseSnapshot } from '../../src/domain/enterprise/entitlement';
import { CAPABILITY_TIER, FEATURE_POLICY } from '../../src/domain/enterprise/capabilityTiers';
import { setTenantPlan, clearAllTenantPlans, getEntitlements, ENTITLEMENT_SOURCE } from '../../src/entitlements/entitlement_engine';
import { BASELINE_ENTITLEMENTS } from '../../src/entitlements/plan_types';

const SRC = join(__dirname, '../../src');
const LEGACY = join(SRC, 'entitlements');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' || n === 'build' ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) && !/\.d\.ts$/.test(n) ? [p] : []; });
const ALL = walk(SRC).filter((p) => !p.includes('/gadget-ui/'));   // the gadget bundle is a separate program; it imports nothing from the resolver tree
const SPEC = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]*)['"]/g;
const resolveSpec = (from: string, spec: string): string | null => {
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, join(base, 'index.ts')]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
};
const code = (p: string): string => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const edges = new Map<string, string[]>(); for (const p of ALL) { const out: string[] = []; for (const m of code(p).matchAll(SPEC)) { const r = resolveSpec(p, m[1]); if (r) out.push(r); } edges.set(p, out); }
const closure = (roots: string[]): Set<string> => { const seen = new Set<string>(); const st = [...roots]; while (st.length) { const n = st.pop()!; if (seen.has(n)) continue; seen.add(n); for (const e of edges.get(n) ?? []) st.push(e); } return seen; };
const rev = new Map<string, string[]>(); for (const [a, bs] of edges) for (const b of bs) rev.set(b, [...(rev.get(b) ?? []), a]);
const ancestors = (roots: string[]): Set<string> => { const seen = new Set<string>(); const st = [...roots]; while (st.length) { const n = st.pop()!; if (seen.has(n)) continue; seen.add(n); for (const e of rev.get(n) ?? []) st.push(e); } return seen; };
const rel = (p: string) => relative(SRC, p);
const inLegacy = (p: string) => p.startsWith(`${LEGACY}/`);

const GATING = ['domain/enterprise/capabilityTiers.ts', 'domain/enterprise/entitlement.ts', 'domain/enterprise/licenceFallback.ts', 'domain/enterprise/licenceFreshness.ts', 'domain/enterprise/licenceLapsePolicy.ts',
  'resolvers/enterprise/registry.ts', 'resolvers/enterprise/authority.ts', 'resolvers/enterprise/licensedAdminOnly.ts', 'infra/enterprise/licenseApiAdapter.ts'].map((r) => join(SRC, r));

describe('L16: no second entitlement model is reachable', () => {
  it('the gating modules exist (a rename cannot silently empty the proof) and the graph is non-trivial', () => {
    for (const g of GATING) expect(existsSync(g), rel(g)).toBe(true);
    expect(ALL.length).toBeGreaterThan(500); expect([...edges.values()].reduce((n, e) => n + e.length, 0)).toBeGreaterThan(2000);
    expect(readdirSync(LEGACY).sort()).toEqual(['audit_integration.ts', 'entitlement_engine.ts', 'index.ts', 'plan_types.ts', 'safe_degradation.ts', 'usage_meter.ts']);
  });
  it('(1) the transitive closure of every gating module (and the whole enterprise resolver tree) never reaches src/entitlements', () => {
    const enterprise = ALL.filter((p) => /\/(domain|services|infra|resolvers)\/enterprise\//.test(p) || /\/domain\/enterprise\//.test(p));
    expect(enterprise.length).toBeGreaterThan(200);
    const reach = closure([...GATING, ...enterprise]);
    expect([...reach].filter(inLegacy).map(rel)).toEqual([]);
    expect([...reach].some((p) => p.endsWith('phase6/snapshot_storage.ts'))).toBe(false);
  });
  it('(2) the only modules that can reach the legacy model are the retention adapter and what imports it; none is a gating module', () => {
    const direct = ALL.filter((p) => !inLegacy(p) && (edges.get(p) ?? []).some(inLegacy)).map(rel).sort();
    expect(direct).toEqual(['phase6/snapshot_storage.ts']);
    const anc = ancestors(readdirSync(LEGACY).map((n) => join(LEGACY, n)));
    for (const g of GATING) expect(anc.has(g), `gating module ${rel(g)} can reach the legacy model`).toBe(false);
    for (const p of ALL) if (/\/(domain|infra|services|resolvers)\/enterprise\//.test(p)) expect(anc.has(p), rel(p)).toBe(false);
  });
  it('(3) the adapter takes one named import and reads only the retention maximum and the plan id (a log label)', () => {
    const t = code(join(SRC, 'phase6/snapshot_storage.ts'));
    expect([...t.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*entitlements[^'"]*['"]/g)].map((m) => m[1].trim())).toEqual(['getEntitlements']);
    const props = new Set([...t.matchAll(/\bent\.([A-Za-z_]+)/g)].map((m) => m[1])); expect([...props].sort()).toEqual(['planId', 'retentionDaysMax']);
    expect(t).not.toMatch(/ent\.(exportFormats|maxEvidencePackExportsPerDay|maxOutputExportsPerDay|maxProcurementBundleExportsPerDay|evidencePackHistoryDays|shadowEvalRetentionDays)/);
  });
  it('(4) the legacy plan/usage/enforcement functions are named nowhere else in src (generic names that other modules define independently, getAvailableFormats and ExportBlockedError, are excluded) (no caller can mint, change or consume a plan)', () => {
    const names = ['getTenantPlan', 'setTenantPlan', 'clearAllTenantPlans', 'enforceExportAllowance', 'enforceExport', 'enforceRetentionExtension', 'handleExportBlocked', 'recordUsage', 'getTodayCount', 'getTodayUsage', 'getUsageWindow', 'resetUsageIfNewDay', 'isFormatAvailable', 'getMaxExportsPerDay', 'validatePlanEntitlements', 'emitExportBlockedEvents', 'emitRetentionTruncatedEvents', 'PRO_ENTITLEMENTS', 'ENTERPRISE_ENTITLEMENTS'];
    for (const p of ALL.filter((x) => !inLegacy(x))) { const t = code(p); for (const n of names) expect(new RegExp(`\\b${n}\\b`).test(t), `${rel(p)} names ${n}`).toBe(false); }
    // the same names are not reachable through a re-export from a barrel outside the legacy tree
    for (const p of ALL.filter((x) => !inLegacy(x))) expect(/export\s*\*\s*from\s*['"][^'"]*entitlements/.test(code(p)), rel(p)).toBe(false);
  });
  it('(6) the legacy plan source reads nothing: no storage, kv, Forge or licence access in the plan engine', () => {
    for (const f of ['entitlement_engine.ts', 'plan_types.ts']) { const t = code(join(LEGACY, f)); expect(t, f).not.toMatch(/@forge\/|\bkvs?\b\.(get|set|query)|storage\.|\.license\b|licen[sc]e(Snapshot|Evidence)|fetch\(/); }
    expect(ENTITLEMENT_SOURCE).toBe('none');
  });
});

describe('L16: the legacy model cannot change a gating decision at runtime', () => {
  afterEach(() => clearAllTenantPlans());
  const NOW = Date.parse('2026-12-10T00:00:00.000Z');
  const reads = [undefined, { active: true, isEvaluation: false }, { active: true, isEvaluation: true }, { active: false }, { active: 'yes' }, 'garbage', null].map((x) => readLicenseSnapshot(x as never));
  const decide = () => ({
    assess: reads.flatMap((r) => (['FRESH', 'STALE', 'MISSING', 'UNAVAILABLE'] as const).map((f) => { const a = classifyEntitlement(r, NOW, f); return { a, paid: paidFeaturesAllowed(a) }; })),
    tiers: { ...CAPABILITY_TIER }, features: JSON.parse(JSON.stringify(FEATURE_POLICY)),
  });
  it('(5) forcing any plan for any tenant leaves every licence assessment, capability tier and feature policy identical', () => {
    clearAllTenantPlans(); const before = decide();
    for (const plan of ['pro', 'enterprise', 'baseline'] as const) { setTenantPlan('tenant-x' as never, plan as never, 'test' as never); expect(decide()).toEqual(before); }
    // and an unlicensed read is never made paid by a legacy plan
    setTenantPlan('tenant-x' as never, 'enterprise' as never, 'test' as never); const un = classifyEntitlement(readLicenseSnapshot(undefined), NOW, 'FRESH'); expect(un.state).toBe('UNLICENSED'); expect(paidFeaturesAllowed(un)).toBe(false);
  });
  it('with no source configured every tenant resolves to the baseline entitlements; the runtime reader never returns a raised plan', () => {
    clearAllTenantPlans(); for (const t of ['a', 'tenant-with-pro', 'enterprise', '', '__proto__']) expect(getEntitlements({ tenantKey: t } as never)).toEqual(BASELINE_ENTITLEMENTS);
    expect(BASELINE_ENTITLEMENTS.retentionDaysMax).toBe(90);
  });
});
