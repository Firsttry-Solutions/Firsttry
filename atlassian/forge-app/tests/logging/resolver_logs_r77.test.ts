/**
 * LMR-01: getStatusSnapshot and ensureFirstSnapshot (the production findings: raw tenantKey, a tenantKey prefix labelled as a hash) log only a keyed fixed-length tenantRef,
 * never the tenant key / a prefix of it / an exception message, also when storage fails with a message carrying a secret and an e-mail address, and the refs of two tenants differ.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let perm: 'admin' | 'viewer' = 'admin';
let failWith: Error | null = null;
const kv = new Map<string, unknown>();
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => { if (failWith) throw failWith; return kv.get(k); }), set: vi.fn(async (k: string, v: unknown) => { if (failWith) throw failWith; kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const req = async (u: any) => { const p = String(u?.value ?? u); if (p.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: perm === 'admin' } } }); return json(404, {}); };
  const api = { asApp: () => ({ requestJira: req }), asUser: () => ({ requestJira: req }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', () => {
  const kvs = { get: vi.fn(async (k: string) => { if (failWith) throw failWith; return kv.get(k); }), set: vi.fn(async (k: string, v: unknown) => { if (failWith) throw failWith; kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) })) };
  return { kvs, default: kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: class {}, FilterConditions: {} };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const T1 = 'aaaaaaaa-1111-2222-3333-444444444444', T2 = 'bbbbbbbb-1111-2222-3333-444444444444';
const SECRET = ['xo', 'xb-1234567890-', 'SECRET', 'SECRET'].join(''), EMAIL = 'jane.doe@customer-corp.example';
const lines: string[] = [];
const call = async (functionKey: string, cloudId: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); const context = { cloudId, installContext: `ari:cloud:jira::site/${cloudId}`, accountId: 'acct-1' }; return (handler as any)({ call: { functionKey, payload }, context, payload }); };
beforeEach(() => { kv.clear(); lines.length = 0; failWith = null; perm = 'admin'; for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }); });
afterEach(() => vi.restoreAllMocks());
const compact = (t: string) => t.replace(/-/g, '');

describe('status / first-snapshot resolver logs', () => {
  it.each(['getStatusSnapshot', 'ensureFirstSnapshot'])('%s: no raw tenant key, no prefix of it, and a keyed tenantRef that differs between tenants', async (fn) => {
    await call(fn, T1, {}); const out1 = lines.join('\n'); lines.length = 0;
    await call(fn, T2, {}); const out2 = lines.join('\n');
    for (const [out, t] of [[out1, T1], [out2, T2]] as const) {
      expect(out, fn).not.toContain(t); expect(out, fn).not.toContain(compact(t)); expect(out, fn).not.toContain(t.substring(0, 12)); expect(out, fn).not.toContain(t.substring(0, 8));
    }
    const refs = (o: string) => [...o.matchAll(/"tenantRef":"([0-9a-f]{12})"/g)].map((m) => m[1]);
    if (refs(out1).length && refs(out2).length) { expect(refs(out1)[0]).not.toBe(refs(out2)[0]); expect(new Set(refs(out1)).size).toBe(1); }
    expect(out1, fn).not.toMatch(/tenantKeyHash/);
    expect(out1.length, `${fn} must log something (the test is not vacuous)`).toBeGreaterThan(0);
    if (fn === 'getStatusSnapshot') { expect(refs(out1).length).toBeGreaterThan(0); expect(refs(out2).length).toBeGreaterThan(0); }
  });
  it.each(['getStatusSnapshot', 'ensureFirstSnapshot'])('%s with a failing store (error message carries a secret, an e-mail and the tenant key): none of it is logged', async (fn) => {
    failWith = Object.assign(new Error(`store down for ${EMAIL} token ${SECRET} tenant ${T1}`), { code: 'STORE_DOWN' });
    await call(fn, T1, {});
    const out = lines.join('\n');
    expect(out.length).toBeGreaterThan(0);
    for (const bad of [EMAIL, SECRET, T1, compact(T1), 'store down', 'at ']) expect(out, `${fn}: ${bad}`).not.toContain(bad);
  });
  it('getStatusSnapshot as a viewer with a hostile ui_req_id: the id is not echoed raw (e-mail / secret / newline injection)', async () => {
    perm = 'viewer';
    for (const evil of [EMAIL, SECRET, 'ui_1\n{"event":"FORGED"}', 'x'.repeat(5000)]) { lines.length = 0; await call('getStatusSnapshot', T1, { ui_req_id: evil }); const out = lines.join('\n'); expect(out).not.toContain(evil); expect(out).not.toContain('FORGED'); expect(out.length).toBeLessThan(20000); }
  });
});
