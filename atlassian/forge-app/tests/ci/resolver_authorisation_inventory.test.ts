/**
 * Finite inventory of every registered resolver key and its required permission. A new resolver cannot be added without being classified here,
 * and every ADMIN resolver must deny a non-administrator server-side (dashboard visibility is not authorisation).
 * Forge-hosted storage is installation-scoped by the platform, so these resolvers read only the invoking installation's storage; the tenant
 * checks below confirm they fail closed without an installation context.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

type Perm = 'ADMIN' | 'VIEWER_READ';
const INVENTORY: Record<string, Perm> = {
  // privileged: collect / export / configure / schedule / diagnostics that expose internals or write
  refreshNow: 'ADMIN', exportTrustSnapshot: 'ADMIN', ensureFirstSnapshot: 'ADMIN', saveMonitoringConfig: 'ADMIN', getMonitoringConfig: 'ADMIN',
  ft_getRuntimeProof_v1: 'ADMIN',
  debugSnapshotState: 'ADMIN', getSnapshotDebug: 'ADMIN', probe: 'ADMIN', ft_smokeIdentity_v1: 'ADMIN',
  ft_contractProof_dashEnvelope_v1: 'ADMIN', ft_getInstallMarker_v1: 'ADMIN', ft_getSnapshotAnchor_v1: 'ADMIN', ft_deleteSnapshots_v1: 'ADMIN', ft_setUiBuildSha_v1: 'ADMIN',
  // read-only views for any user who can open the gadget (actions inside ft_getDashboardState_v1 are admin-gated separately)
  // R65: evidence-bearing reads (administrator-collected tenant evidence) are administrator-only; the dashboard state returns a minimal ADMIN_REQUIRED envelope
  getStatusSnapshot: 'ADMIN', getSnapshotVariant: 'ADMIN', ft_getDashboardState_v1: 'ADMIN', ft_getEnterpriseGovernanceState_v1: 'ADMIN', ft_getEnterpriseSellabilityPanels_v1: 'ADMIN',
  // approved non-sensitive viewer set: build identity, health/ping, static proof markers, UI log relay (tests/ci/r65_read_resolver_authz.test.ts)
  getBuildInfo: 'VIEWER_READ', getBackendBuildIdentity: 'VIEWER_READ', ping: 'VIEWER_READ', getDashboardSnapshotV1: 'VIEWER_READ', ft_getTrustPanelProof_v1: 'VIEWER_READ', ft_uiLogRelay_v1: 'VIEWER_READ',
};

let perm: 'admin' | 'viewer' = 'viewer';
const kv = new Map<string, unknown>(); const reads: string[] = []; const writes: string[] = [];
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => { reads.push(k); return kv.get(k); }), set: vi.fn(async (k: string, v: unknown) => { writes.push(k); kv.set(k, v); }), delete: vi.fn(), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const req = async (u: any) => { const p = String(u?.value ?? u); if (p.startsWith('/rest/api/3/mypermissions')) return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: perm === 'admin' } } }) }; return { ok: false, status: 503, json: async () => ({}), text: async () => '' }; };
  const api = { asUser: () => ({ requestJira: req }), asApp: () => ({ requestJira: req }) };
  return { storage, startsWith: (x: string) => x, WhereConditions: { beginsWith: (x: string) => x }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const call = async (k: string, context: any = CTX, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); try { return await (handler as any)({ call: { functionKey: k, payload }, context, ...payload }); } catch (e: any) { return { thrown: String(e?.message || e) }; } };
beforeEach(() => { kv.clear(); reads.length = 0; writes.length = 0; perm = 'viewer'; });

describe('resolver authorisation inventory', () => {
  it('every registered resolver key is classified, and nothing is classified that is not registered', () => {
    const src = readFileSync(join(__dirname, '../../src/gadget-resolver.ts'), 'utf8');
    const registered = [...src.matchAll(/resolver\.define\('([A-Za-z0-9_]+)'/g)].map(m => m[1]).filter(k => k !== 'key').sort();
    expect(registered).toEqual(Object.keys(INVENTORY).sort());
  });
  for (const [key, p] of Object.entries(INVENTORY).filter(([, v]) => v === 'ADMIN')) {
    it(`${key} denies a non-administrator and writes nothing`, async () => {
      const r: any = await call(key, CTX, key === 'saveMonitoringConfig' ? { config: {} } : {});
      expect(JSON.stringify(r), key).toMatch(/administrator permission is required|"error":"forbidden"/i);
      expect(writes.filter(w => !w.startsWith('ft:firstrun'))).toEqual([]);
    });
  }
  it('viewer resolvers are not blocked for a viewer by the admin gate (they may still return their own data/errors)', async () => {
    for (const [key] of Object.entries(INVENTORY).filter(([, v]) => v === 'VIEWER_READ')) {
      const r = await call(key);
      expect(JSON.stringify(r), key).not.toMatch(/administrator permission is required/i);
    }
  });
  it('viewer data resolvers fail closed without an installation context: no snapshot is read', async () => {
    for (const key of ['getStatusSnapshot', 'getSnapshotVariant', 'ft_getDashboardState_v1']) {
      reads.length = 0;
      const r = await call(key, {}, { cloudId: 'someone-elses-site' });          // a payload-supplied tenant must be ignored
      expect(reads.filter(k => /^ft:snapshot|^t\//.test(k)), key).toEqual([]);
      expect(JSON.stringify(r), key).not.toMatch(/"totalUsers"/);
    }
  });
  it('a malformed request never throws to the caller', async () => {
    for (const key of Object.keys(INVENTORY)) {
      const { handler } = await import('../../src/gadget-resolver');
      await expect((handler as any)({ call: { functionKey: key, payload: null }, context: null })).resolves.toBeDefined();
    }
  });
});
