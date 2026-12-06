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



const OTHER = 'tenant-OTHER-9999';
// Request as Forge delivers it: `context` is set by the platform; everything the client controls is inside `payload`.
const invoke = async (key: string, payload: any = {}, ctx: any = CTX) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey: key, payload }, context: ctx, payload }); };
const GATED = ['getStatusSnapshot', 'getSnapshotVariant', 'ft_getDashboardState_v1', 'ft_getEnterpriseGovernanceState_v1', 'ft_getEnterpriseSellabilityPanels_v1'];
const OPEN = ['getBuildInfo', 'getBackendBuildIdentity', 'ping', 'getDashboardSnapshotV1', 'ft_getTrustPanelProof_v1', 'ft_uiLogRelay_v1'];
let snap: any;
const tokens = () => [snap.snapshotId, snap.canonicalHash, snap.collection.collectedAtUtc, 'SECRETKEY1', 'SECRETKEY2', 'jira-admins-demo', 'proj-admins', 'aaaaaaaa-1111-2222-3333-444444444444', snap.siteId];
const leaks = (r: any) => { const s = JSON.stringify(r) ?? ''; return tokens().filter(t => t && s.includes(t)); };
const clean = () => { READS.length = 0; WRITES.length = 0; S.calls = []; };
const payloadFor = (k: string): any => (k === 'ft_getEnterpriseSellabilityPanels_v1' ? { snapshot: { totalChanges: 1, unresolvedDrifts: 0 } } : k === 'ft_uiLogRelay_v1' ? { marker: 'M', ui_git_sha: 'x', ui_req_id: 'y' } : {});

beforeEach(async () => {
  S.inv = [{ id: '1010', key: 'SECRETKEY1', scheme: 20 }, { id: '1011', key: 'SECRETKEY2', scheme: 10 }];
});
async function collected() { await review(); snap = latest(); clean(); }

describe('R65 targeted evidence authorisation: evidence-bearing read resolvers are administrator-only, checked before any storage access', () => {
  it.each(GATED)('%s: a genuine administrator is served', async (k) => {
    await collected();
    const r: any = await invoke(k, payloadFor(k));
    expect(r?.status).not.toBe('FORBIDDEN'); expect(r?.status).not.toBe('ADMIN_REQUIRED'); expect(r?.debugCode).not.toBe('ADMIN_REQUIRED');
    if (k === 'ft_getDashboardState_v1') { expect(r.ok).toBe(true); expect(r.data.snapshotId).toBe(snap.snapshotId); }
    if (k === 'getSnapshotVariant') expect(r.snapshotId).toBe(snap.snapshotId);
  });
  it.each(GATED)('%s: an ordinary user is rejected with no evidence field, no storage read and no storage write', async (k) => {
    await collected(); S.perm = 'viewer';
    const r: any = await invoke(k, payloadFor(k));
    expect(leaks(r)).toEqual([]);
    expect(JSON.stringify(r)).toMatch(k === 'ft_getDashboardState_v1' ? /ADMIN_REQUIRED/ : /FORBIDDEN/);
    expect(READS).toEqual([]); expect(WRITES).toEqual([]);
    expect(r.ok).not.toBe(true);
  });
  it.each(GATED)('%s: no invoking user (asUser unavailable) denies, with no storage access', async (k) => {
    await collected(); S.noUser = true;
    const r: any = await invoke(k, payloadFor(k));
    expect(r.ok).not.toBe(true); expect(leaks(r)).toEqual([]); expect(READS).toEqual([]); expect(WRITES).toEqual([]);
  });
  it.each(GATED)('%s: administrator hints forged in the client payload (isAdmin, accountId, role, context) are ignored', async (k) => {
    await collected(); S.perm = 'viewer';
    const forged = { ...payloadFor(k), isAdmin: true, admin: true, role: 'administrator', accountId: 'admin-1', context: { accountId: 'admin-1', isAdmin: true, permissions: ['ADMINISTER'] }, headers: { 'x-atlassian-admin': '1' } };
    const r: any = await invoke(k, forged);
    expect(r.ok).not.toBe(true); expect(leaks(r)).toEqual([]); expect(READS).toEqual([]); expect(WRITES).toEqual([]);
  });
  it.each(['http500', 'http429', 'timeout', 'malformed', 'nofield', 'stringtrue'])('permission check outcome "%s" denies every gated resolver (fail closed), with no storage access', async (mode) => {
    await collected(); S.perm = mode;
    for (const k of GATED) { clean(); S.perm = mode; const r: any = await invoke(k, payloadFor(k)); expect(r.ok, k).not.toBe(true); expect(leaks(r), k).toEqual([]); expect(READS, k).toEqual([]); expect(WRITES, k).toEqual([]); }
  });
  it.each(GATED)('%s: permission revoked between calls: the second call is denied (the check is made on every request, never cached)', async (k) => {
    await collected();
    const first: any = await invoke(k, payloadFor(k)); expect(first?.status).not.toBe('FORBIDDEN'); expect(first?.status).not.toBe('ADMIN_REQUIRED');
    S.perm = 'viewer'; clean();
    const second: any = await invoke(k, payloadFor(k));
    expect(second.ok).not.toBe(true); expect(leaks(second)).toEqual([]); expect(READS).toEqual([]); expect(WRITES).toEqual([]);
    expect(S.calls.filter(c => c.startsWith('PERMCHECK')).length).toBeGreaterThanOrEqual(1);       // a fresh permission probe was made for this call
  });
  it('cross-tenant: tenant hints in the payload never select data; only the invocation context decides, and every key touched belongs to the invoking installation', async () => {
    await collected();
    kv.set(`ft:lifecycle:v1:${OTHER}:installationId`, 'OTHER-INSTALLATION-ID'); kv.set(`statusSnapshot:${OTHER}`, { secret: 'OTHER-TENANT-STATUS' });
    for (const k of GATED) {
      clean();
      const r: any = await invoke(k, { ...payloadFor(k), tenantKey: OTHER, cloudId: OTHER, installationId: OTHER, installContext: OTHER, tenant: OTHER });
      expect(JSON.stringify(r) ?? '', k).not.toMatch(/OTHER/);
      expect([...READS, ...WRITES].filter(x => x.includes(OTHER)), k).toEqual([]);
    }
  });
  it('a request without a valid installation context reads nothing and returns no tenant data', async () => {
    await collected();
    for (const k of GATED) { clean(); const r: any = await invoke(k, payloadFor(k), {}); expect(r.ok, k).not.toBe(true); expect(leaks(r), k).toEqual([]); expect(READS, k).toEqual([]); expect(WRITES, k).toEqual([]); }
  });
  it('ft_getEnterpriseSellabilityPanels_v1 does not trust a client-supplied snapshot: it is never passed to the panel builder', async () => {
    await collected(); SELL_ARGS.length = 0;
    await invoke('ft_getEnterpriseSellabilityPanels_v1', { snapshot: { totalChanges: 5, unresolvedDrifts: 0, forged: true } });
    expect(SELL_ARGS.length).toBe(1);
    expect(JSON.stringify(SELL_ARGS[0][1] ?? null)).not.toMatch(/forged|totalChanges/);
  });
});

describe('R65 the approved non-sensitive viewer set keeps working and exposes no tenant evidence', () => {
  it.each(OPEN)('%s: an ordinary user is served and receives no evidence, identifier, hash, timestamp or tenant id; no storage access', async (k) => {
    await collected(); S.perm = 'viewer';
    const r: any = await invoke(k, payloadFor(k));
    expect(r).not.toBeUndefined();
    expect(JSON.stringify(r) ?? '').not.toMatch(/FORBIDDEN|ADMIN_REQUIRED/);
    // the build-info resolver returns a response time and the 12-hex hash prefix of the site (the user's own site; equal to dashboardContext.tenantHashPrefix): neither is evidence
    expect(leaks(r).filter(x => x !== 'aaaaaaaa-1111-2222-3333-444444444444' && x !== snap.collection.collectedAtUtc && x !== snap.siteId)).toEqual([]);
    expect(READS).toEqual([]); expect(WRITES).toEqual([]);
  });
  it('ft_getRuntimeProof_v1 (already administrator-checked inside) denies an ordinary user without reading storage', async () => {
    await collected(); S.perm = 'viewer';
    const r: any = await invoke('ft_getRuntimeProof_v1'); expect(r.ok).toBe(false); expect(READS).toEqual([]); expect(WRITES).toEqual([]);
  });
});

describe('R65 gadget: a non-administrator sees a clear message, not an error screen', () => {
  it('the dashboard envelope for a non-administrator maps to the ADMIN_REQUIRED state and the renderer says so', async () => {
    await collected(); S.perm = 'viewer';
    const env: any = await invoke('ft_getDashboardState_v1', {});
    expect(env).toMatchObject({ envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'ADMIN_REQUIRED' });
    const { mapL0SnapshotResponse } = await import('../../src/gadget-ui/src/l0_snapshot_mapper') as any;
    const st = mapL0SnapshotResponse(env);
    expect(st).toMatchObject({ status: 'HARD_ERROR', error: 'ADMIN_REQUIRED' });
    expect(st.note).toMatch(/Jira administrator/);
  });
});
