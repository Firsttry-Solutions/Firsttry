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
const WRITES: string[] = [];                // every key written through the KV double (the write log)
type Ident = 'app' | 'user';
type PMode = 'normal' | 'dup_in_page' | 'overlap_page' | 'no_id' | 'total_changes';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
type Proj = { id: string; key: string; scheme: number };
const mkInv = (n: number, prefix: string, scheme: number, idBase: number): Proj[] => Array.from({ length: n }, (_, i) => ({ id: String(idBase + i), key: `${prefix}${String(i + 1).padStart(3, '0')}`, scheme }));
const PRIVATE_SCHEME = { id: 10, name: 'Private', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }] };
const openScheme = () => ({ id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] });
const USERS = Array.from({ length: 12 }, (_, i) => ({ accountId: `acc-${i}`, accountType: i === 0 ? 'atlassian' : 'app', active: true }));

const S: { inv: Proj[]; remediated: boolean; mode: PMode; users: 'normal' | 'dup_in_page' | 'no_id' | 'not_array'; roleListOmit: Set<string>; roleActors: Record<string, 'missing' | 'string'>; roleBodyOmit: boolean; longNames: boolean; shape: 'ok' | 'perms_missing' | 'grant_malformed' | 'role_holder_no_param'; calls: string[] } =
  { inv: [], remediated: false, mode: 'normal', users: 'normal', roleListOmit: new Set(), roleActors: {}, roleBodyOmit: false, longNames: false, shape: 'ok', calls: [] };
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
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: true } } });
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
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { WRITES.push(k); kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u), 'app') }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u), 'user') }) };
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
beforeEach(() => { kv.clear(); S.inv = [...mkInv(10, 'P', 10, 1000), ...mkInv(15, 'Q', 20, 1100)]; S.remediated = false; S.mode = 'normal'; S.users = 'normal'; S.roleListOmit = new Set(); S.roleActors = {}; S.shape = 'ok'; S.calls = []; S.longNames = false; WRITES.length = 0; });


const durable = () => WRITES.filter(k => !k.startsWith('__entity__'));
const chainEntries = () => [...kv.entries()].filter(([k]) => /^ft:chain:v2:e:/.test(k)).map(([, v]) => v as any);
const orphanEntries = () => chainEntries().filter(e => typeof e.snapshotKey === 'string' && !kv.has(e.snapshotKey));
const seedEntry = (i: number) => {
  const keys = Array.from({ length: 300 }, (_, j) => `PUBLIC_PROJECT_ACCESS:S${String(i).padStart(2, '0')}${String(j).padStart(3, '0')}`);
  const ms = Date.now() - (i + 1) * 60_000;
  return { snapshotId: `ft:snapshot:governance:${ms}`, createdAtUtc: new Date(ms).toISOString(), canonicalHash: 'a'.repeat(64), totalUsers: 12, activeUsers: 12, customerAccounts: 0, appAccounts: 11, projects: 300, projectSetHash: 'b'.repeat(64), coverage: 'COMPLETE', projectsCoverage: 'COMPLETE', globalAdminCount: 1, findingKeys: keys, findingKeysTruncated: false, findingProjectIds: Object.fromEntries(keys.map((k, j) => [k.split(':')[1], String(900000 + i * 1000 + j)])), grantsStatus: 'EVALUATED' };
};
const seedIndex = (n: number, extra: any = {}) => kv.set('ft:snapshot:index:v1', { schemaVersion: 1, entries: Array.from({ length: n }, (_, i) => seedEntry(i)), ...extra });
const idxBytes = () => Buffer.byteLength(JSON.stringify(kv.get('ft:snapshot:index:v1')), 'utf8');

describe('F01 / F07: an oversized snapshot is refused BEFORE anything is written', () => {
  it('a snapshot above the limit: ok=false, named reason SNAPSHOT_TOO_LARGE with sizes, no chain entry, no head, no pointer, no snapshot, previous evidence untouched', async () => {
    S.inv = mkInv(5, 'Q', 20, 2000); expect(((await review()) as any).ok).toBe(true);             // a normal first collection
    const before = JSON.stringify([...kv.entries()].sort()); const chainBefore = chainEntries().length;
    WRITES.length = 0; S.longNames = true; S.inv = mkInv(100, 'Z', 20, 3000);                      // ~600 KB of project names
    const r: any = await review();
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe('SNAPSHOT_TOO_LARGE');
    expect(r.data.reasonCode).toBe('SNAPSHOT_TOO_LARGE');
    expect(r.data.details).toMatchObject({ value: 'snapshot' });
    expect(r.data.details.bytes).toBeGreaterThan(r.data.details.limitBytes);
    expect(r.reason).toMatch(/snapshot/); expect(r.reason).toMatch(/KiB/); expect(r.reason).toMatch(/no data was lost/i); expect(r.reason).toMatch(/fewer projects/i);
    expect(durable()).toEqual([]);                                                                 // the write log holds no snapshot, chain entry, head, pointer or index write
    expect(chainEntries().length).toBe(chainBefore); expect(orphanEntries()).toEqual([]);
    expect(JSON.stringify([...kv.entries()].sort())).toBe(before);                                 // every stored record is exactly as before
  });
  it('a refusal releases the lock so the next (smaller) collection succeeds', async () => {
    S.longNames = true; S.inv = mkInv(100, 'Z', 20, 3000); expect(((await review()) as any).ok).toBe(false);
    S.longNames = false; S.inv = mkInv(5, 'Q', 20, 2000); expect(((await review()) as any).ok).toBe(true);
    expect(orphanEntries()).toEqual([]);
  });
});

describe('F02: the history index can never make collection fail permanently', () => {
  it('23 stored entries of 300 finding keys put the next index above 240 KiB: collection N+1 succeeds, index stays within 200 KiB, flagged truncated, no orphan chain entry', async () => {
    seedIndex(23); expect(idxBytes()).toBeGreaterThan(200 * 1024);
    S.inv = mkInv(350, 'Q', 20, 2000);                                                             // 300 finding keys in the new entry
    const r: any = await review();
    expect(r.ok).toBe(true);
    const idx: any = kv.get('ft:snapshot:index:v1');
    expect(idxBytes()).toBeLessThanOrEqual(200 * 1024);
    expect(idx.historyTruncated).toBe(true); expect(idx.entriesDropped).toBeGreaterThan(0);
    expect(idx.entries[0].snapshotId).toBe(latest().snapshotId);                                    // newest entry retained
    expect(idx.entries[idx.entries.length - 1].predecessorTrimmed).toBe(true);                      // the oldest retained entry records that its predecessors were trimmed
    expect(orphanEntries()).toEqual([]);
    expect(snapKeys().length).toBe(1);                                                              // only the index SUMMARY was bounded; snapshots are never deleted
  });
  it('after trimming, a comparison against the oldest retained entry is incomplete, never verified remediation', async () => {
    seedIndex(23); S.inv = mkInv(350, 'Q', 20, 2000); await review(); await tick();
    const idx: any = kv.get('ft:snapshot:index:v1');
    // genuine remediation seen against an entry whose predecessor was trimmed
    const trimmedOldest = idx.entries[idx.entries.length - 1];
    const { compareFindings } = await import('../../src/resolvers/findingLifecycle');
    const payload = latest();
    const r: any = compareFindings({ ...trimmedOldest, findingKeys: ['X:A'], findingProjectIds: { A: '1' }, findingKeysTruncated: false, grantsStatus: 'EVALUATED' }, { snapshotId: payload.snapshotId, findingKeys: [] }, { ...payload, projectInventory: [{ key: 'A', id: '1' }], accessGrants: { status: 'EVALUATED', findings: [], projects: [{ key: 'A' }] }, collection: { coverage: { version: 1, permissionSchemes: { state: 'COMPLETE' } } } });
    expect(r.resolved).toEqual([]); expect(r.incompleteComparison).toBe(true); expect(r.incompleteReasons).toContain('HISTORY_TRIMMED'); expect(r.coverageIncomplete).toEqual(['X:A']);
  });
  it('a previously stored index that fits is left exactly as written (no flags added, no entries dropped)', async () => {
    seedIndex(3); const before = JSON.parse(JSON.stringify((kv.get('ft:snapshot:index:v1') as any).entries));
    S.inv = mkInv(5, 'Q', 20, 2000); await review();
    const idx: any = kv.get('ft:snapshot:index:v1');
    expect(idx.historyTruncated).toBeUndefined(); expect(idx.entriesDropped).toBeUndefined();
    expect(idx.entries.slice(1)).toEqual(before);
  });
});
