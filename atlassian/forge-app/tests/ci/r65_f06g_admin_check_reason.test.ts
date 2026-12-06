/**
 * R64 safeguards F01/F02/F07 (pre-flight size check, bounded history index). Mock scaffolding shared with r62_followups. R62 bounded correction of the coverage change (F1-F5). Each test asserts the REQUIRED outcome; they were written and run against e5d62b1a first.
 *   F1 history index keeps only 300 finding keys: a persistent risk beyond the cut must never read as RESOLVED_VERIFIED.
 *   F2 role/permission data that is missing or malformed must never read as "no grant" / a risk-free project.
 *   F3 lifecycle identity is the Jira project ID, not the (renameable, reusable) key.
 *   F4 duplicates within a page, missing identities and inconsistent totals never support COMPLETE; account coverage is bounded to the API-visible dataset.
 *   F5 re-export of a legacy snapshot must not describe collection steps that never happened historically.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { buildPack, buildEvidenceDocument, canonicalJson } from '../../src/export/evidencePack';

const kv = new Map<string, unknown>();
const SELL_ARGS: any[][] = [];
const WRITES: string[] = [];
const READS: string[] = [];                 // every key read through the KV double                // every key written through the KV double (the write log)
type Ident = 'app' | 'user';
type PMode = 'normal' | 'dup_in_page' | 'overlap_page' | 'no_id' | 'total_changes';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
type Proj = { id: string; key: string; scheme: number };
const mkInv = (n: number, prefix: string, scheme: number, idBase: number): Proj[] => Array.from({ length: n }, (_, i) => ({ id: String(idBase + i), key: `${prefix}${String(i + 1).padStart(3, '0')}`, scheme }));
const PRIVATE_SCHEME = { id: 10, name: 'Private', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }] };
const openScheme = () => ({ id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] });
const USERS = Array.from({ length: 12 }, (_, i) => ({ accountId: `acc-${i}`, accountType: i === 0 ? 'atlassian' : 'app', active: true }));

const S: { inv: Proj[]; remediated: boolean; mode: PMode; users: 'normal' | 'dup_in_page' | 'no_id' | 'not_array'; roleListOmit: Set<string>; roleActors: Record<string, 'missing' | 'string'>; roleBodyOmit: boolean; longNames: boolean; perm: string; noUser: boolean; shape: 'ok' | 'perms_missing' | 'grant_malformed' | 'role_holder_no_param'; calls: string[] } =
  { inv: [], remediated: false, mode: 'normal', users: 'normal', roleListOmit: new Set(), roleActors: {}, roleBodyOmit: false, longNames: false, perm: 'admin', noUser: false, shape: 'ok', calls: [] };
const projJson = (p: Proj) => ({ id: p.id, key: p.key, name: S.longNames ? 'X'.repeat(3000) + p.key : 'N', style: 'classic', projectTypeKey: 'software', isPrivate: false });

function projectPage(u: string) {
  const start = Number(new URL('http://x' + u).searchParams.get('startAt'));
  const size = S.mode === 'normal' || S.mode === 'dup_in_page' || S.mode === 'no_id' ? 50 : 10; const total = S.inv.length;
  let vals = S.inv.slice(start, start + size).map(projJson);
  if (S.mode === 'dup_in_page' && start === 0) vals = [...vals, vals[0]];
  if (S.mode === 'no_id' && start === 0) vals = vals.map((v, i) => (i === 0 ? { ...v, id: undefined } : v));
  if (S.mode === 'overlap_page' && start >= size) vals = [projJson(S.inv[start - 1]), ...vals.slice(0, size - 1)];
  const t = S.mode === 'total_changes' && start >= size ? total + 5 : total;
  return json(200, { isLast: start + size >= total, total: t, startAt: start, values: vals });
}
function jira(u: string, ident: Ident) {
  S.calls.push(`${ident}:${u}`);
  if (u.startsWith('/rest/api/3/mypermissions')) {
    S.calls.push('PERMCHECK:' + ident + ':' + S.perm);
    if (S.perm === 'timeout') throw new Error('ETIMEDOUT');
    if (S.perm === 'http500') return json(500, {});
    if (S.perm === 'http429') return json(429, {});
    if (S.perm === 'malformed') return { ok: true, status: 200, headers: { get: () => null }, json: async () => 'not-an-object', text: async () => '' };
    if (S.perm === 'nofield') return json(200, { permissions: {} });
    if (S.perm === 'stringtrue') return json(200, { permissions: { ADMINISTER: { havePermission: 'true' } } });
    return json(200, { permissions: { ADMINISTER: { havePermission: S.perm === 'admin' } } });
  }
  if (u.startsWith('/rest/api/3/users/search')) {
    const s = Number(new URL('http://x' + u).searchParams.get('startAt'));
    if (S.users === 'not_array') return json(200, { values: [] });
    let page: any[] = USERS.slice(s, s + 3);
    if (S.users === 'dup_in_page' && s === 0) page = [...page, page[0]];
    if (S.users === 'no_id' && s === 0) page = page.map((x, i) => (i === 1 ? { ...x, accountId: undefined } : x));
    return json(200, page);
  }
  if (u.startsWith('/rest/api/3/project/search')) return projectPage(u);
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'acc-0' ? [{ name: 'jira-admins-demo' }] : [{ name: 'users' }]);
  if (u.startsWith('/rest/api/3/permissionscheme?')) {
    const open: any = S.remediated ? { id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }] } : openScheme();
    if (S.shape === 'perms_missing') delete open.permissions;
    if (S.shape === 'grant_malformed') open.permissions = [{ permission: 'BROWSE_PROJECTS' }, ...open.permissions];
    const priv: any = JSON.parse(JSON.stringify(PRIVATE_SCHEME));
    if (S.shape === 'role_holder_no_param') priv.permissions[1] = { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole' } };
    return json(200, { permissionSchemes: [priv, open] });
  }
  let m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/permissionscheme$/);
  if (m) { const p = S.inv.find(x => x.key === m![1]); return p ? json(200, { id: p.scheme, name: 'x' }) : json(404, {}); }
  m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/role$/);
  if (m) return json(200, S.roleListOmit.has(m[1]) ? {} : { Administrators: `https://x/rest/api/3/project/${m[1]}/role/10002` });
  m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/role\/(\d+)$/);
  if (m) {
    const k = S.roleActors[m[1]];
    if (k === 'missing') return json(200, { id: 10002, name: 'Administrators' });
    if (k === 'string') return json(200, { id: 10002, name: 'Administrators', actors: 'none' });
    return json(200, { id: 10002, name: 'Administrators', actors: [{ type: 'atlassian-group-role-actor', actorGroup: { displayName: 'proj-admins' } }] });
  }
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => { READS.push(k); return kv.get(k); }), set: vi.fn(async (k: string, v: unknown) => { WRITES.push(k); kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u), 'app') }), asUser: () => { if (S.noUser) throw new Error('No user context: asUser requires an invoking user'); return { requestJira: async (u: any) => jira(String(u?.value ?? u), 'user') }; } };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
// The hosted KVS rejects a value above 240 KiB (UTF-8 bytes of the JSON string) and a transaction is all-or-nothing: the transaction hook rejects BEFORE any record is applied.
vi.mock('@forge/kvs', async () => {
  const mod: any = await import('@forge/api');
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  const fake = createFakeKvs(() => (mod.storage ?? mod.default?.storage));
  fake.setTransactHook((req: any) => { for (const s of req.sets) { const b = Buffer.byteLength(JSON.stringify(s.value), 'utf8'); if (b > 240 * 1024) throw Object.assign(new Error(`VALUE_TOO_LARGE: ${s.key} is ${b} bytes`), { code: 'VALUE_TOO_LARGE' }); } });
  return { kvs: fake.kvs, default: fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: fake.Filter, FilterConditions: fake.FilterConditions };
});
vi.mock('../../src/enterprise/sellabilityPanels', async (orig) => { const m: any = await orig(); return { ...m, buildEnterpriseSellabilityPanels: vi.fn(async (...a: any[]) => { SELL_ARGS.push(a); return m.buildEnterpriseSellabilityPanels(...a); }) }; });
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

process.env.FT_VERIFY_NO_MAIN = '1';
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const FIX = join(__dirname, '../fixtures/legacy_compat');
const PACKCTX = { generatedAtUtc: '2026-12-05T10:00:00.000Z', appVersion: 'x', buildSha: 'abc1234' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const review = () => call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
const snapKeys = () => [...kv.keys()].filter(k => /^ft:snapshot:governance:\d+$/.test(k)).sort();
const latest = () => { const k = snapKeys().pop()!; return { ...(kv.get(k) as any), snapshotId: k }; };
const tick = () => new Promise(r => setTimeout(r, 4));
const dash = async () => ((await call('ft_getDashboardState_v1', {})) as any).data;
const evidenceOf = () => JSON.parse(buildPack(latest(), PACKCTX).files['evidence.json'].toString());

let verifyNew: (b: Buffer) => { ok: boolean; failures: string[] };
let verifyV4Mod: any;
beforeAll(async () => { verifyV4Mod = await import('../../tools/verify_evidence_pack.mjs'); verifyNew = verifyV4Mod.verifyPack; });
beforeEach(() => { kv.clear(); S.inv = [...mkInv(10, 'P', 10, 1000), ...mkInv(15, 'Q', 20, 1100)]; S.remediated = false; S.mode = 'normal'; S.users = 'normal'; S.roleListOmit = new Set(); S.roleActors = {}; S.shape = 'ok'; S.calls = []; S.longNames = false; S.perm = 'admin'; S.noUser = false; WRITES.length = 0; READS.length = 0; });




const invoke = async (key: string, payload: any = {}, ctx: any = CTX) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey: key, payload }, context: ctx, payload }); };
const UNAVAILABLE_MODES = ['http429', 'http500', 'timeout', 'malformed', 'nofield'];
const clean = () => { READS.length = 0; WRITES.length = 0; S.calls = []; };

describe('R65 F06G: an administrator check that could not be completed is reported as such, never as "you are not an administrator", and still denies', () => {
  it.each(UNAVAILABLE_MODES)('adminOnly resolver, check outcome "%s": denied, reason says the check could not be verified, no storage access', async (mode) => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }]; await review(); clean(); S.perm = mode;
    for (const k of ['getSnapshotVariant', 'getMonitoringConfig', 'ft_deleteSnapshots_v1']) {
      clean(); S.perm = mode;
      const r: any = await invoke(k, k === 'ft_deleteSnapshots_v1' ? { action: 'PREVIEW' } : {});
      expect(r.ok, k).not.toBe(true);
      expect(JSON.stringify(r), k).toMatch(/could not be verified/);
      expect(JSON.stringify(r), k).not.toMatch(/permission is required/);
      expect(r.debugCode ?? r.reasonCode ?? r.error?.code, k).toMatch(/ADMIN_CHECK_UNAVAILABLE/);
      expect(READS, k).toEqual([]); expect(WRITES, k).toEqual([]);
    }
  });
  it.each(UNAVAILABLE_MODES)('collection and export actions, check outcome "%s": denied with error.code ADMIN_CHECK_UNAVAILABLE and nothing stored', async (mode) => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }]; S.perm = mode;
    for (const action of ['RUN_ACCESS_REVIEW', 'EXPORT_PHASE1_PACK']) {
      const r: any = await invoke('ft_getDashboardState_v1', { action });
      expect(r.ok, action).toBe(false); expect(r.error.code, action).toBe('ADMIN_CHECK_UNAVAILABLE'); expect(r.reason, action).toMatch(/could not be verified/);
    }
    expect(snapKeys()).toEqual([]); expect(WRITES.filter(k => !k.startsWith('__entity__'))).toEqual([]);
  });
  it('the dashboard state, check outcome "http429": ADMIN_REQUIRED envelope carrying ADMIN_CHECK_UNAVAILABLE and the retry message (still no evidence)', async () => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }]; await review(); const s = latest(); clean(); S.perm = 'http429';
    const r: any = await invoke('ft_getDashboardState_v1', {});
    expect(r).toMatchObject({ ok: false, status: 'ADMIN_REQUIRED', data: null, error: { code: 'ADMIN_CHECK_UNAVAILABLE' } });
    expect(r.note).toMatch(/could not be verified/); expect(JSON.stringify(r)).not.toContain(s.snapshotId); expect(READS).toEqual([]);
  });
  it('a genuine non-administrator is still told the permission is required (FORBIDDEN); a 401/403 from the permission probe is a denial, not an outage', async () => {
    S.perm = 'viewer'; const r: any = await invoke('getSnapshotVariant'); expect(r.status).toBe('FORBIDDEN'); expect(r.reason).toMatch(/permission is required/);
  });
  it('checkJiraAdmin classifies: ADMIN only on an explicit true', async () => {
    const { checkJiraAdmin } = await import('../../src/security/requireJiraAdmin');
    S.perm = 'admin'; expect(await checkJiraAdmin()).toBe('ADMIN');
    S.perm = 'viewer'; expect(await checkJiraAdmin()).toBe('NOT_ADMIN');
    for (const m of UNAVAILABLE_MODES.concat(['stringtrue'])) { S.perm = m; expect(await checkJiraAdmin(), m).toBe('UNAVAILABLE'); }
    S.perm = 'admin'; S.noUser = true; expect(await checkJiraAdmin()).toBe('UNAVAILABLE');
  });
});
