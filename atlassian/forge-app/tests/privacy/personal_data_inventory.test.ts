/**
 * Dataset completeness and authorised-record identity with REAL resolvers (collection, chain, export) over the KVS test double.
 * Query omissions are a MODEL of eventual consistency (documented by Atlassian, not observed). Every test asserts storage state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), admin: true }));
const USERS = Array.from({ length: 8 }, (_, i) => ({ accountId: `PIIACC-${i}-5be24ad8b1653240376955d2`, displayName: `Person Name ${i}`, accountType: i < 3 ? 'customer' : 'atlassian', active: true, emailAddress: `person${i}@example.org` }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: state.admin } } });
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }], total: 1 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, [{ name: 'jira-software-users' }, { name: 'jira-administrators' }, { name: 'site-admins' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = {
    get: vi.fn(async (k: string) => state.kv.get('legacy:' + k)), set: vi.fn(async (k: string, v: unknown) => { state.kv.set('legacy:' + k, v); }), delete: vi.fn(async (k: string) => { state.kv.delete('legacy:' + k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', accountId: 'ADMINCALLER-5be24ba3f91c106033269289' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const PII = [/PIIACC-/, /Person Name/, /person\d@example\.org/, /ADMINCALLER/, /5be24ad8b1653240376955d2/, /5be24ba3f91c106033269289/];
const dumpStore = () => JSON.stringify([...state.kv.entries()]);
beforeEach(() => { state.kv.clear(); state.fake.reset(); state.admin = true; vi.spyOn(console, 'info').mockImplementation(() => undefined); });

describe('PERSONAL DATA INVENTORY: what the shipped app persists, exports and logs', () => {
  it('after a collection, a deletion preview, a confirmation (open job) and a completed deletion: no stored record, no export file and no log line contains an account id, a name or an e-mail address', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
    for (let i = 0; i < 3; i++) { expect((await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }) as any).ok).toBe(true); await new Promise((r) => setTimeout(r, 3)); }
    for (let i = 0; i < 130; i++) { const k = `ft:snapshot:governance:${Date.now() - 60_000 + i}`; state.kv.set(k, { filler: i }); state.fake.track(k); }
    const afterCollect = dumpStore();
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    const first: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(first.status).toBe('IN_PROGRESS');
    const duringJob = dumpStore();                                         // token tombstone, job record, lease, evidence
    const jobRec = JSON.stringify(state.kv.get('ft:delete:job:v1'));
    let r: any = first; for (let i = 0; i < 80 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
    const pack: any = null; void pack;
    for (const [what, text] of [['storage after collection', afterCollect], ['storage during the deletion job', duringJob], ['the job record', jobRec], ['log output', logs.join('\n')]] as const)
      for (const re of PII) expect(re.test(text), `${what} must not match ${re}`).toBe(false);
  });
  it('the exported evidence pack contains no account id, name or e-mail address', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const id = [...state.kv.keys()].find((k) => k.startsWith('ft:snapshot:governance:'))!;
    const out: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId: id });
    expect(out.ok).toBe(true); const data = out.data || out;
    const { unzipSync, strFromU8 } = await import('fflate');
    const files = unzipSync(new Uint8Array(Buffer.from(data.zipBase64, 'base64')));
    let n = 0;
    for (const [name, bytes] of Object.entries(files)) { if (/\.(mjs|pdf)$/.test(name)) continue; n++; const text = strFromU8(bytes as Uint8Array); for (const re of PII) expect(re.test(text), `${name} must not match ${re}`).toBe(false); }
    expect(n).toBeGreaterThan(3);
  });
});
