/** HOTFIX r77-prod-3-0-0, D2 at the shipped resolver: the dashboard integrity value is hv:2, tagged, and moves when a nested stored field changes. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@forge/kvs';
const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>() }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: true } } });
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, s === 0 ? [{ accountId: 'a1', displayName: 'U', accountType: 'atlassian', emailAddress: '' }] : []); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }], total: 1 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, [{ name: 'jira-software-users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => state.kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.kv.set(k, v); }), delete: vi.fn(async (k: string) => { state.kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });
const CTX = { cloudId: 'cloud-hash-1', installContext: 'ari:cloud:jira::site/cloud-hash-1', accountId: 'admin-1' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
beforeEach(() => { state.kv.clear(); state.fake.reset(); });

describe('dashboard integrity value (production resolver)', () => {
  it('is tagged hv:2 and changes when a nested stored field changes', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const key = 'ft:snapshot:latest:governance';   // the record the dashboard hashes (governanceSnapshot)
    const find = (o: any): any => { if (!o || typeof o !== 'object') return undefined; if (o.integrity && typeof o.integrity === 'object' && 'algorithm' in o.integrity) return o.integrity; for (const k of Object.keys(o)) { const r = find(o[k]); if (r) return r; } return undefined; };
    const read = async () => find(await call('ft_getDashboardState_v1', {}));
    const before: any = await read();
    expect(before, JSON.stringify(before)).toMatchObject({ algorithm: 'sha256', hashVersion: 'hv:2' });
    expect(before.value).toMatch(/^[0-9a-f]{64}$/);
    const snap: any = JSON.parse(JSON.stringify(state.kv.get(key)));
    const data = snap.data ?? snap;
    const leaf = (o: any): boolean => { for (const k of Object.keys(o ?? {})) { if (typeof o[k] === 'number') { o[k] = o[k] + 1234; return true; } if (o[k] && typeof o[k] === 'object' && leaf(o[k])) return true; } return false; };
    expect(leaf(data), 'a nested numeric field exists to alter').toBe(true);
    state.kv.set(key, snap);
    const after: any = await read();
    expect(after.value).not.toBe(before.value);
  }, 60_000);
});
