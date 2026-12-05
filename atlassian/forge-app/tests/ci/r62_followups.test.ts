/**
 * R62 bounded correction of the coverage change (F1-F5). Each test asserts the REQUIRED outcome; they were written and run against e5d62b1a first.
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
type Ident = 'app' | 'user';
type PMode = 'normal' | 'dup_in_page' | 'overlap_page' | 'no_id' | 'total_changes';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
type Proj = { id: string; key: string; scheme: number };
const mkInv = (n: number, prefix: string, scheme: number, idBase: number): Proj[] => Array.from({ length: n }, (_, i) => ({ id: String(idBase + i), key: `${prefix}${String(i + 1).padStart(3, '0')}`, scheme }));
const PRIVATE_SCHEME = { id: 10, name: 'Private', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }] };
const openScheme = () => ({ id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] });
const USERS = Array.from({ length: 12 }, (_, i) => ({ accountId: `acc-${i}`, accountType: i === 0 ? 'atlassian' : 'app', active: true }));

const S: { inv: Proj[]; remediated: boolean; mode: PMode; users: 'normal' | 'dup_in_page' | 'no_id' | 'not_array'; roleListOmit: Set<string>; roleActors: Record<string, 'missing' | 'string'>; roleBodyOmit: boolean; shape: 'ok' | 'perms_missing' | 'grant_malformed' | 'role_holder_no_param'; calls: string[] } =
  { inv: [], remediated: false, mode: 'normal', users: 'normal', roleListOmit: new Set(), roleActors: {}, roleBodyOmit: false, shape: 'ok', calls: [] };
const projJson = (p: Proj) => ({ id: p.id, key: p.key, name: 'N', style: 'classic', projectTypeKey: 'software', isPrivate: false });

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
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u), 'app') }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u), 'user') }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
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
beforeEach(() => { kv.clear(); S.inv = [...mkInv(10, 'P', 10, 1000), ...mkInv(15, 'Q', 20, 1100)]; S.remediated = false; S.mode = 'normal'; S.users = 'normal'; S.roleListOmit = new Set(); S.roleActors = {}; S.shape = 'ok'; S.calls = []; });

describe('F1: the 300-key history cut can never prove remediation', () => {
  it('a persistent risk displaced past the newer 300-key boundary is RISK_REMAINS, never RESOLVED_VERIFIED', async () => {
    S.inv = mkInv(300, 'Q', 20, 2000);
    expect(((await review()) as any).ok).toBe(true); await tick();
    S.inv = [...mkInv(50, 'A', 20, 5000), ...mkInv(300, 'Q', 20, 2000)];      // 50 new keys sort BEFORE the old ones and push Q251..Q300 past the cut
    expect(((await review()) as any).ok).toBe(true);
    const f = (await dash()).comparison.findings;
    expect(f.resolved).toEqual([]);
    expect(f.stillPresent).toBe(300);
    expect(f.new.length).toBe(50);
    expect(f.incompleteComparison).toBe(false);
  });
  it('an older entry that was itself truncated makes the comparison explicitly incomplete: nothing resolved, no "new" claim', async () => {
    S.inv = mkInv(320, 'Q', 20, 2000);
    await review(); await tick(); await review();
    const f = (await dash()).comparison.findings;
    expect(f.incompleteComparison).toBe(true);
    expect(f.resolved).toEqual([]);
    expect(f.new).toEqual([]);
    const idx: any = kv.get('ft:snapshot:index:v1');
    expect(idx.entries[0].findingKeys.length).toBe(300);
    expect(idx.entries[0].findingKeysTruncated).toBe(true);
  });
});

describe('F2: missing or malformed role / permission data is never an empty grant', () => {
  const projectsFailed = () => latest().accessGrants.projectsFailed as number;
  it('a scheme that references a role the role list omits: the project is not evaluated, roles coverage is not COMPLETE', async () => {
    S.roleListOmit = new Set(['P001']);
    await review();
    expect(latest().accessGrants.projects.map((p: any) => p.key)).not.toContain('P001');
    expect(projectsFailed()).toBeGreaterThan(0);
    expect(latest().collection.coverage.projectRoles.state).not.toBe('COMPLETE');
    expect(latest().collection.coverage.overall).not.toBe('COMPLETE');
  });
  it('a successful role response without a usable actors list is malformed, not "no actors"', async () => {
    for (const kind of ['missing', 'string'] as const) {
      kv.clear(); S.roleActors = { P001: kind };
      await review();
      expect(latest().accessGrants.projects.map((p: any) => p.key), kind).not.toContain('P001');
      expect(latest().collection.coverage.projectRoles.state, kind).not.toBe('COMPLETE');
    }
  });
  it('a permission scheme without a permissions list is malformed: its projects are not evaluated and cannot read as having no public access', async () => {
    S.shape = 'perms_missing';
    await review();
    const g = latest().accessGrants;
    expect(g.projects.map((p: any) => p.key).filter((k: string) => k.startsWith('Q'))).toEqual([]);
    expect(g.status).not.toBe('EVALUATED');
    expect(latest().collection.coverage.overall).not.toBe('COMPLETE');
    expect(evidenceOf().evaluation.publicProjectAccess).not.toBe('EVALUATED');
  });
  it('a grant entry without a holder, and a role holder without a role id, are malformed', async () => {
    S.shape = 'grant_malformed'; await review();
    expect(latest().accessGrants.projects.map((p: any) => p.key).filter((k: string) => k.startsWith('Q'))).toEqual([]);
    expect(latest().collection.coverage.overall).not.toBe('COMPLETE');
    kv.clear(); S.shape = 'role_holder_no_param'; await review();
    expect(latest().accessGrants.projects.map((p: any) => p.key).filter((k: string) => k.startsWith('P'))).toEqual([]);
    expect(latest().collection.coverage.projectRoles.state).not.toBe('COMPLETE');
  });
  it('the verifier rejects a pack whose coverage notice row was removed from findings.csv (even with the manifest re-hashed)', async () => {
    S.roleListOmit = new Set(['P001']); await review();
    const pack = buildPack(latest(), PACKCTX);
    const { makeDeterministicZip } = await import('../../src/zip/deterministicZip'); const crypto = await import('crypto');
    const f: Record<string, Buffer> = {}; verifyV4Mod.readZip(pack.zip).entries.forEach((v: Buffer, k: string) => { f[k] = v; });
    f['findings.csv'] = Buffer.from(f['findings.csv'].toString().split('\r\n').filter(l => !l.startsWith('COVERAGE_NOT_COMPLETE')).join('\r\n') + (f['findings.csv'].toString().startsWith('finding_id') ? '' : ''));
    const m = JSON.parse(f['manifest.json'].toString()); const e = m.files.find((x: any) => x.path === 'findings.csv'); e.sha256 = crypto.createHash('sha256').update(f['findings.csv']).digest('hex'); e.bytes = f['findings.csv'].length; f['manifest.json'] = Buffer.from(JSON.stringify(m));
    const r = verifyNew(Buffer.from(makeDeterministicZip(Object.keys(f).map(path => ({ path, bytes: f[path] })))));
    expect(r.ok).toBe(false); expect(r.failures.join(' ')).toMatch(/CSV_EVIDENCE_MISMATCH/);
  });
  it('the findings file carries a coverage notice row when coverage is not COMPLETE (an empty findings.csv is not an all-clear)', async () => {
    S.roleListOmit = new Set(['P001']); await review();
    const pack = buildPack(latest(), PACKCTX);
    const lines = pack.files['findings.csv'].toString().split('\r\n').filter(Boolean);
    expect(lines.some(l => l.startsWith('COVERAGE_NOT_COMPLETE,'))).toBe(true);
    expect(verifyNew(pack.zip).ok).toBe(true);
  });
});

describe('F3: lifecycle identity is the project ID', () => {
  const keysOf = (xs: string[]) => xs.sort();
  beforeEach(() => { S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }, { id: '1011', key: 'BBB', scheme: 10 }]; });
  it('a renamed project that still carries the risk is RISK_REMAINS (not NOT_VISIBLE, not new)', async () => {
    await review(); await tick();
    S.inv[0] = { id: '1010', key: 'RENAMED', scheme: 20 };
    await review();
    const f = (await dash()).comparison.findings;
    expect(f.stillPresent).toBe(1); expect(f.notVisible).toEqual([]); expect(f.resolved).toEqual([]); expect(f.new).toEqual([]);
  });
  it('a renamed project whose risky grant was removed is RESOLVED_VERIFIED (matched by ID)', async () => {
    await review(); await tick();
    S.inv[0] = { id: '1010', key: 'RENAMED', scheme: 20 }; S.remediated = true;
    await review();
    const f = (await dash()).comparison.findings;
    expect(keysOf(f.resolved)).toEqual(['PUBLIC_PROJECT_ACCESS:AAA']); expect(f.notVisible).toEqual([]);
  });
  it('the same key on a DIFFERENT project (key reuse after delete) is not the same project: old finding NOT_VISIBLE, new project finding is new', async () => {
    await review(); await tick();
    S.inv[0] = { id: '9999', key: 'AAA', scheme: 20 };
    await review();
    const f = (await dash()).comparison.findings;
    expect(f.notVisible).toEqual(['PUBLIC_PROJECT_ACCESS:AAA']); expect(f.stillPresent).toBe(0); expect(f.resolved).toEqual([]);
    expect(f.new).toEqual(['PUBLIC_PROJECT_ACCESS:AAA']);
  });
  it('an earlier history entry without identity evidence (legacy or pre-identity) is unverified: COVERAGE_INCOMPLETE, never resolved or not-visible', async () => {
    await review(); await tick();
    const idx: any = kv.get('ft:snapshot:index:v1'); for (const e of idx.entries) delete e.findingProjectIds; kv.set('ft:snapshot:index:v1', idx);
    S.remediated = true; await review();
    const f = (await dash()).comparison.findings;
    expect(f.resolved).toEqual([]); expect(f.notVisible).toEqual([]);
    expect(f.coverageIncomplete).toEqual(['PUBLIC_PROJECT_ACCESS:AAA']);
  });
  it('the stored project inventory carries the project ID and no extra personal data', async () => {
    await review();
    expect(latest().projectInventory.map((p: any) => p.id)).toEqual(['1010', '1011']);
    expect(JSON.stringify(latest())).not.toMatch(/acc-\d/);
  });
});

describe('F4: malformed or inconsistent pagination never supports COMPLETE', () => {
  it.each(['dup_in_page', 'no_id'] as PMode[])('project listing %s => projects not COMPLETE with a reason, duplicates not double counted', async (mode) => {
    S.mode = mode; S.inv = mkInv(8, 'P', 10, 1000);
    const r: any = await review();
    if (r.ok) { const c = latest().collection.coverage.projects; expect(c.state).not.toBe('COMPLETE'); expect(c.reason).toBeTruthy(); expect(latest().projectInventory.length).toBeLessThanOrEqual(8); }
    else expect(snapKeys().length).toBe(0);
  });
  it.each(['overlap_page', 'total_changes'] as PMode[])('project listing %s => projects not COMPLETE', async (mode) => {
    S.mode = mode; S.inv = mkInv(25, 'P', 10, 1000);
    const r: any = await review();
    if (r.ok) { expect(latest().collection.coverage.projects.state).not.toBe('COMPLETE'); } else expect(snapKeys().length).toBe(0);
  });
  it('a user page with a duplicate inside the page: accounts UNKNOWN and the duplicate is not counted', async () => {
    S.users = 'dup_in_page';
    expect(((await review()) as any).ok).toBe(true);
    expect(latest().collection.coverage.accounts.state).toBe('UNKNOWN');
    expect(latest().totals.totalUsers).toBe(3);          // the duplicate is not counted; the listing stops at the anomaly
  });
  it('a user record without an identity, or a user page that is not a list, never yields COMPLETE accounts (scan fails closed or is flagged)', async () => {
    for (const u of ['no_id', 'not_array'] as const) {
      kv.clear(); S.users = u;
      const r: any = await review();
      if (r.ok) expect(latest().collection.coverage.accounts.state, u).not.toBe('COMPLETE'); else expect(snapKeys().length, u).toBe(0);
    }
  });
  it('account coverage is worded as the API-visible dataset, never as every account on the site', async () => {
    await review();
    const ev = evidenceOf();
    expect(ev.collection.coverage.accounts.summary).toMatch(/returned to the app/);
    expect(ev.collection.coverage.limitations.join(' ')).toMatch(/not a count of every account/);
    const text = JSON.stringify([ev.collection.coverage, ev.scope, ev.limitations]).replace(/not a count of every account on the site/g, '');
    expect(text).not.toMatch(/every account|all accounts/i);
    const pdf = buildPack(latest(), PACKCTX).files['report.pdf'].toString('latin1');
    expect(pdf.replace(/not a count of every account/g, '')).not.toMatch(/every account|all accounts/i);
  });
});

describe('F5: a legacy snapshot re-exported today does not describe steps that never happened', () => {
  const legacySnap = () => { const st = JSON.parse(readFileSync(join(FIX, 'legacy_kv_state_4628a279.json'), 'utf8')); const k = Object.keys(st).find(x => /^ft:snapshot:governance:\d+$/.test(x))!; return { ...st[k], snapshotId: k }; };
  it('method, sources, scope, limitations and coverage of a legacy evidence document never mention an administrator project listing or a comparison', () => {
    const ev = buildEvidenceDocument(legacySnap(), { generatedAtUtc: 'x', appVersion: 'x', buildSha: 'x' });
    const all = JSON.stringify([ev.collection.method, ev.collection.sources, ev.scope, ev.limitations, ev.collection.coverage]);
    expect(all).not.toMatch(/second project listing|as the invoking administrator\)|compares two listings|compared with the project listing|administrator listing/i);
    expect(ev.collection.pagination.adminProjectsPages).toBeNull();
    expect(ev.collection.method).toMatch(/permission grants as the invoking Jira administrator/);
  });
  it('the legacy report states that no administrator listing was recorded; re-export leaves the stored snapshot untouched and verifies', () => {
    const snap = legacySnap(); const before = JSON.stringify(snap);
    const pack = buildPack(snap, PACKCTX);
    expect(JSON.stringify(snap)).toBe(before);
    const pdf = pack.files['report.pdf'].toString('latin1');
    expect(pdf).not.toContain('projects (administrator) 0');
    expect(pdf).toContain('not recorded by the collecting version');
    expect(verifyNew(pack.zip).ok).toBe(true);
    expect(pack.files['findings.csv'].toString()).toMatch(/^COVERAGE_LEGACY_ASSERTED,|\r\nCOVERAGE_LEGACY_ASSERTED,/);
  });
});

describe('historical compatibility with real fixtures (format 2, format 3, format 4)', () => {
  const fx = (n: string) => readFileSync(join(FIX, n));
  it('format 2 (e6136424) and format 3 (4628a279) packs verify with the verifiers of their own era and with the current verifier', async () => {
    const v2old: any = await import('../fixtures/legacy_compat/verify_evidence_pack_e6136424.mjs');
    const v3old: any = await import('../fixtures/legacy_compat/verify_evidence_pack_4628a279.mjs');
    expect(v2old.verifyPack(fx('legacy_pack_v2_e6136424.zip')).ok).toBe(true);
    expect(v3old.verifyPack(fx('legacy_pack_v3_4628a279.zip')).ok).toBe(true);
    expect(v3old.verifyPack(fx('legacy_pack_v2_e6136424.zip')).ok).toBe(true);
    expect(verifyNew(fx('legacy_pack_v2_e6136424.zip'))).toMatchObject({ ok: true, failures: [] });
    expect(verifyNew(fx('legacy_pack_v3_4628a279.zip'))).toMatchObject({ ok: true, failures: [] });
  });
  it('a new format 4 pack is bundled with the current verifier, verifies, and is rejected (fail closed) by the older verifiers', async () => {
    await review(); const pack = buildPack(latest(), PACKCTX);
    expect(pack.manifest.formatVersion).toBe(4);
    expect(verifyNew(pack.zip).ok).toBe(true);
    expect(pack.files['verify.mjs'].toString()).toBe(readFileSync(join(__dirname, '../../tools/verify_evidence_pack.mjs'), 'utf8'));
    for (const n of ['verify_evidence_pack_e6136424.mjs', 'verify_evidence_pack_4628a279.mjs']) {
      const old: any = await import('../fixtures/legacy_compat/' + n);
      expect(old.verifyPack(pack.zip).failures.join(' '), n).toMatch(/UNSUPPORTED_FORMAT/);
    }
    const dir = mkdtempSync(join(tmpdir(), 'ftr62-')); writeFileSync(join(dir, 'p.zip'), pack.zip); writeFileSync(join(dir, 'verify.mjs'), pack.files['verify.mjs']);
    expect(spawnSync('node', [join(dir, 'verify.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } }).stdout).toMatch(/INTEGRITY_VERIFIED/);
  });
});
