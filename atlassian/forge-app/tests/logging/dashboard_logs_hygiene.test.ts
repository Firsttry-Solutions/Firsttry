/**
 * Log hygiene through the REAL registered handler: whatever a customer's storage, Jira answers or the request carry (group names, project keys and names, account numbers,
 * e-mail addresses, site numbers, free text), none of it may reach any console level, as administrator or as a normal user, on success and on error.
 * Values are built at run time so no literal in this file looks like a credential.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let perm: 'admin' | 'viewer' = 'admin';
let failWith: Error | null = null;
const kv = new Map<string, unknown>();
const P = { GROUP: 'plantgrp-' + 'Zq81', ADMIN_GROUP: 'plantadm-' + 'Zq82', PROJ: 'PLQZ', PROJNAME: 'Plant Project ' + 'Zq83', ACCT: '5b10ac8d82e05b22' + 'cc7d4ef5', EMAIL: 'plant.person' + '@customer-corp.example', SITE: 'cafef00d-1111-2222-3333-' + '444444444444', FREE: 'free text ' + 'Zq84 secret-ish', FINDING: 'finding-title-' + 'Zq85' };
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });
vi.mock('@forge/api', () => {
  const req = async (u: any) => {
    const p = String(u?.value ?? u);
    if (p.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: perm === 'admin' } } });
    if (p.includes('/users/search') || p.includes('/user/search')) return json(200, [{ accountId: P.ACCT, displayName: P.FREE, emailAddress: P.EMAIL, accountType: 'atlassian' }]);
    if (p.includes('/project/search') || p.includes('/project')) return json(200, { values: [{ id: '10000', key: P.PROJ, name: P.PROJNAME }], isLast: true, total: 1 });
    if (p.includes('/group')) return json(200, { groups: [{ name: P.GROUP }, { name: P.ADMIN_GROUP }], values: [{ name: P.GROUP }], isLast: true });
    return json(200, {});
  };
  const api = { asApp: () => ({ requestJira: req }), asUser: () => ({ requestJira: req }) };
  const storage = { get: vi.fn(async (k: string) => { if (failWith) throw failWith; return kv.get(k); }), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) })) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', () => {
  const kvs = { get: vi.fn(async (k: string) => { if (failWith) throw failWith; return kv.has(k) ? { value: kv.get(k) } : undefined; }), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  return { kvs, default: kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: class {}, FilterConditions: {} };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const lines: string[] = [];
const planted = () => Object.values(P);
const KEY = 'ft:snapshot:governance:1798000000000';
const meta = () => ({ snapshotId: KEY, createdAtUtc: '2026-12-01T00:00:00.000Z', schemaVersion: 'L0', snapshotKind: 'GOVERNANCE', totals: { totalUsers: 1 }, canonicalHash: 'a'.repeat(64), data: {} });
// a complete stored governance snapshot (what a real RUN_ACCESS_REVIEW stores), carrying the planted customer data in every place the reply can draw from
const stored = () => ({
  snapshotId: KEY, siteId: 's', adminGroupNames: [P.ADMIN_GROUP],
  collection: { collectedAtUtc: '2026-12-01T00:00:00.000Z', durationMs: 1, usersPages: 1, projectsPages: 1, usersComplete: true, projectsComplete: true, jiraCalls: 3 },
  userBreakdown: { atlassian: 1, customer: 0, app: 0, other: 0, inactive: 0 }, totals: { totalUsers: 1, activeUsers: 1 },
  projectInventory: [{ key: P.PROJ, name: P.PROJNAME }], evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, exposure: { globalAdminCount: 1 },
  accessGrants: { status: 'EVALUATED', schemesRead: 1, projectsEvaluated: 1, projectsFailed: 0, jiraCalls: 1, projects: [{ key: P.PROJ, name: P.PROJNAME }],
    groupProjectAccess: [{ group: P.GROUP, projectKey: P.PROJ, permission: 'BROWSE_PROJECTS', via: 'scheme' }],
    findings: [{ id: 'F1', severity: 'HIGH', title: P.FINDING, projectKey: P.PROJ, group: P.GROUP, text: P.FINDING }], limitations: [] },
});
const seed = () => { kv.set('ft:snapshot:last:v1', meta()); kv.set('ft:snapshot:latest:governance', meta()); kv.set(KEY, stored()); };
const call = async (functionKey: string, payload: any, cloudId = P.SITE) => {
  const { handler } = await import('../../src/gadget-resolver');
  const context = { cloudId, installContext: `ari:cloud:jira::site/${cloudId}`, accountId: P.ACCT };
  return (handler as any)({ call: { functionKey, payload }, context, payload, ...payload });
};
const evil = (w: string) => `${w} ${P.EMAIL} ${P.ACCT} ${P.SITE}`;
beforeEach(() => {
  kv.clear(); lines.length = 0; failWith = null; perm = 'admin';
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(m + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
  seed();
});
afterEach(() => vi.restoreAllMocks());
const expectClean = (label: string) => {
  const out = lines.join('\n');
  expect(out.length, `${label}: the handler must log something (the test is not vacuous)`).toBeGreaterThan(0);
  for (const v of planted()) expect(out, `${label}: ${v.slice(0, 12)}…`).not.toContain(v);
  expect(out, label).not.toMatch(/plant|Zq8\d/i);
  return out;
};

describe('dashboard resolver and the other registered handlers: no customer data in any log level', () => {
  for (const role of ['admin', 'viewer'] as const) {
    it(`ft_getDashboardState_v1 as ${role}: the RETURNED reply ${role === 'admin' ? 'holds' : 'does not hold'} the planted data, and no log line does`, async () => {
      perm = role; const reply: any = await call('ft_getDashboardState_v1', {});
      const wireText = JSON.stringify(reply);
      if (role === 'admin') { for (const v of [P.GROUP, P.ADMIN_GROUP, P.PROJ, P.FINDING]) expect(wireText, `reply must hold ${v.slice(0, 10)} (otherwise this test proves nothing)`).toContain(v); }
      else { for (const v of [P.GROUP, P.ADMIN_GROUP, P.PROJ, P.FINDING]) expect(wireText, `a normal user must not receive ${v.slice(0, 10)}`).not.toContain(v); }
      const out = expectClean(`dashboard ${role}`);
      expect(out).toContain('FT_DASH_V1_WIRE_PROOF');
      const wire = lines.find((l) => l.includes('FT_DASH_V1_WIRE_PROOF')) as string;
      expect(wire).not.toMatch(/"json"\s*:/); expect(wire).toContain('jsonHasStatus');
    });
    it(`ft_getDashboardState_v1 as ${role} with hostile caller values in every field: nothing is echoed`, async () => {
      perm = role;
      for (const action of ['RUN_ACCESS_REVIEW', 'EXPORT_PHASE1_PACK', evil('NOT_AN_ACTION'), undefined]) {
        lines.length = 0;
        await call('ft_getDashboardState_v1', { action, correlationId: evil('corr'), correlation_id: evil('corr'), uiReqId: evil('ui'), ui_req_id: evil('ui'), dashboardId: evil('dash'), dashboardPath: evil('/path'), snapshotId: evil('snap'), requestSnapshotId: evil('snap'), traceId: evil('trace') });
        expectClean(`dashboard ${role} action=${String(action).slice(0, 14)}`);
      }
    });
    it(`ft_getDashboardState_v1 as ${role} when storage fails with a message carrying customer data: nothing is logged from it`, async () => {
      perm = role; failWith = Object.assign(new Error(`down ${P.EMAIL} ${P.GROUP} ${P.PROJ} ${P.ACCT}`), { code: 'STORE_DOWN' });
      await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW', correlationId: 'c1' });
      expectClean(`dashboard-error ${role}`);
    });
  }
  it.each(['getBuildInfo', 'refreshNow', 'ping', 'probe', 'ft_runAccessIntelligence_v1', 'ft_exportAccessPack_v1', 'getStatusSnapshot', 'ensureFirstSnapshot', 'exportTrustSnapshot'])('%s: hostile ui_req_id, probe nonce, correlation id and snapshot id are not echoed (admin and viewer, success and error)', async (fn) => {
    for (const role of ['admin', 'viewer'] as const) for (const fail of [false, true]) {
      perm = role; failWith = fail ? Object.assign(new Error(`down ${P.EMAIL} ${P.GROUP}`), { code: 'STORE_DOWN' }) : null; lines.length = 0;
      try { await call(fn, { ui_req_id: evil('ui'), uiReqId: evil('ui'), ui_local_probe_nonce: evil('nonce'), probeNonce: evil('nonce'), correlationId: evil('corr'), correlation_id: evil('corr'), snapshotId: evil('snap'), requestSnapshotId: evil('snap') }); } catch { /* an error result is fine; its log lines are what is checked */ }
      const out = lines.join('\n');
      for (const v of planted()) expect(out, `${fn} ${role} fail=${fail}: ${v.slice(0, 12)}`).not.toContain(v);
    }
  });
});
