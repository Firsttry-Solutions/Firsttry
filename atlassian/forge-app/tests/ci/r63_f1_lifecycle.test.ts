/**
 * R63 F1 final policy (see below). Mock scaffolding shared with r62_followups. R62 bounded correction of the coverage change (F1-F5). Each test asserts the REQUIRED outcome; they were written and run against e5d62b1a first.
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


// Minimal DOM so the real customer-facing renderer can be exercised and its visible text read back.
function installFakeDom() {
  const mk = (tag: string): any => ({ tag, style: { cssText: '' }, children: [] as any[], _text: '', set textContent(v: string) { this._text = String(v); }, get textContent() { return this._text; }, id: '', className: '', open: false, appendChild(c: any) { this.children.push(c); return c; }, setAttribute() { /* no text */ } });
  (globalThis as any).document = { createElement: mk, createTextNode: (t: string) => ({ tag: '#text', children: [], _text: t }) };
}
const textOf = (n: any): string => (n._text ?? '') + '\n' + (n.children ?? []).map(textOf).join('\n');
async function ui(d: any): Promise<string> { installFakeDom(); const m: any = await import('../../src/gadget-ui/src/evidence_summary'); return textOf(m.renderEvidenceSummary({ evidenceSummary: d.evidenceSummary, comparison: d.comparison, snapshotHistory: d.snapshotHistory, chainVerified: d.chainVerified, createdAtUtc: new Date().toISOString() })); }
const Q = (n: number) => `Q${String(n).padStart(3, '0')}`;

/**
 * F1 FINAL POLICY: no presentation-only exception. When the comparison cannot establish sufficient evidence (earlier list truncated, project identity missing,
 * newer evidence unavailable/insufficient) => resolved = [] and new = [] (verifiable entries are withheld in coverageIncomplete), persistent risks that ARE
 * identified are reported only as a lower bound ("at least N") with the reason code; a complete identity-matched comparison keeps RESOLVED_VERIFIED.
 */
describe('R63 F1: incomplete comparisons never claim resolution, never claim new findings, and disclose why', () => {
  it('A. truncated earlier history, a recorded risk genuinely removed: resolved empty, risk WITHHELD in coverageIncomplete, stillPresent is a lower bound with the reason', async () => {
    S.inv = mkInv(350, 'Q', 20, 2000);                                    // 350 findings; the index keeps 300 (MAX_FINDING_KEYS)
    expect(((await review()) as any).ok).toBe(true); await tick();
    S.inv[0] = { ...S.inv[0], scheme: 10 };                               // Q001: the risky Browse grant is genuinely removed (project moves to a private scheme)
    expect(((await review()) as any).ok).toBe(true);
    const f = (await dash()).comparison.findings;
    expect(f.resolved).toEqual([]);                                       // substantive claim first: no verified-resolution claim from a truncated comparison
    expect(f.new).toEqual([]);
    expect(f.incompleteComparison).toBe(true);
    expect(f.incompleteReasons).toEqual(['EARLIER_HISTORY_TRUNCATED']);
    expect(f.coverageIncomplete).toContain(`PUBLIC_PROJECT_ACCESS:${Q(1)}`);
    expect(f.stillPresent).toBe(299);
    expect(f.stillPresentIsLowerBound).toBe(true);
  });
  it('B. persistent risk displaced beyond the 300 boundary (350 findings, nothing changed): never resolved, incomplete, "at least" count', async () => {
    S.inv = mkInv(350, 'Q', 20, 2000);
    await review(); await tick(); await review();
    const f = (await dash()).comparison.findings;
    expect(f.resolved).toEqual([]); expect(f.new).toEqual([]);
    expect(f.incompleteComparison).toBe(true); expect(f.incompleteReasons).toContain('EARLIER_HISTORY_TRUNCATED');
    expect(f.stillPresent).toBe(300); expect(f.stillPresentIsLowerBound).toBe(true);     // the true number is 350; 300 is only what the kept evidence proves
  });
  it('C. a project that becomes invisible is NOT_VISIBLE, never resolved', async () => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }, { id: '1011', key: 'BBB', scheme: 20 }];
    await review(); await tick();
    S.inv = [S.inv[1]];
    await review();
    const f = (await dash()).comparison.findings;
    expect(f.notVisible).toEqual(['PUBLIC_PROJECT_ACCESS:AAA']); expect(f.resolved).toEqual([]);
    expect(f.stillPresent).toBe(1); expect(f.stillPresentIsLowerBound).toBe(false); expect(f.incompleteComparison).toBe(false);
  });
  it('D. a complete, identity-matched comparison (exactly 300 findings, no truncation) with genuine remediation => RESOLVED_VERIFIED with exact counts', async () => {
    S.inv = [...mkInv(300, 'Q', 20, 2000), ...mkInv(50, 'R', 10, 7000)];   // 350 projects, 300 findings: at the cap, not over it
    await review(); await tick();
    S.inv[0] = { ...S.inv[0], scheme: 10 };
    await review();
    const f = (await dash()).comparison.findings;
    expect(f.incompleteComparison).toBe(false); expect(f.incompleteReasons).toEqual([]);
    expect(f.resolved).toEqual([`PUBLIC_PROJECT_ACCESS:${Q(1)}`]);
    expect(f.stillPresent).toBe(299); expect(f.stillPresentIsLowerBound).toBe(false);
    expect(f.new).toEqual([]); expect(f.notVisible).toEqual([]); expect(f.coverageIncomplete).toEqual([]); expect(f.verificationFailed).toEqual([]);
  });
  it('E. identity is the project ID: a renamed key is the same project (not resolved, not new); the same key on a different ID is a different project', async () => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }, { id: '1011', key: 'BBB', scheme: 10 }];
    await review(); await tick();
    S.inv[0] = { id: '1010', key: 'RENAMED', scheme: 20 };
    await review();
    let f = (await dash()).comparison.findings;
    expect(f).toMatchObject({ resolved: [], new: [], notVisible: [], stillPresent: 1, stillPresentIsLowerBound: false, incompleteComparison: false });
    await tick(); S.inv[0] = { id: '9999', key: 'RENAMED', scheme: 20 };                 // key kept, but another project
    await review();
    f = (await dash()).comparison.findings;
    expect(f.notVisible).toEqual(['PUBLIC_PROJECT_ACCESS:RENAMED']); expect(f.resolved).toEqual([]); expect(f.new).toEqual(['PUBLIC_PROJECT_ACCESS:RENAMED']); expect(f.stillPresent).toBe(0);
  });
  it('F. the dashboard states the incomplete comparison accurately: "at least N", the reason, no resolved/new claim', async () => {
    S.inv = mkInv(350, 'Q', 20, 2000);
    await review(); await tick();
    S.inv[0] = { ...S.inv[0], scheme: 10 };
    await review();
    const text = await ui(await dash());
    expect(text).toMatch(/at least 299 still present/i);
    expect(text).toMatch(/truncated at 300/);
    expect(text).toMatch(/No resolved or new findings are reported from this comparison/);
    expect(text).not.toMatch(/\d+ verified as resolved/);
    expect(text).not.toMatch(/, \d+ new,/);
    expect(text).not.toMatch(/nothing is counted as resolved unless it was verified/);
    expect(text).toMatch(/1 earlier finding\(s\) could not be verified/);
  });
  it('F2. a complete comparison is still worded with exact counts', async () => {
    S.inv = [{ id: '1010', key: 'AAA', scheme: 20 }, { id: '1011', key: 'BBB', scheme: 20 }];
    await review(); await tick();
    S.inv[0] = { ...S.inv[0], scheme: 10 };
    await review();
    const text = await ui(await dash());
    expect(text).toMatch(/Recheck of access findings: 1 verified as resolved, 0 new, 1 still present/);
    expect(text).not.toMatch(/at least/i);
  });
});

import { compareFindings } from '../../src/resolvers/findingLifecycle';
describe('R63 F1: reason codes for every way a comparison becomes incomplete (pure)', () => {
  const payload = (over: any = {}) => ({ snapshotId: 's2', collection: { coverage: { version: 1, permissionSchemes: { state: 'COMPLETE' } } }, projectInventory: [{ key: 'A', id: '1' }, { key: 'B', id: '2' }], accessGrants: { status: 'EVALUATED', findings: [], projects: [{ key: 'A' }, { key: 'B' }] }, ...over });
  const older = (over: any = {}) => ({ findingKeys: ['X:A'], findingProjectIds: { A: '1' }, findingKeysTruncated: false, grantsStatus: 'EVALUATED', ...over });
  const newer = { snapshotId: 's2', findingKeys: [] };
  it('complete evidence => resolved, exact', () => expect(compareFindings(older(), newer, payload())).toMatchObject({ resolved: ['X:A'], incompleteComparison: false, incompleteReasons: [], stillPresentIsLowerBound: false }));
  it.each([
    ['EARLIER_HISTORY_TRUNCATED', older({ findingKeysTruncated: true }), newer, payload()],
    ['MISSING_PROJECT_IDENTITY', older({ findingProjectIds: {} }), newer, payload()],
    ['NEWER_EVIDENCE_UNAVAILABLE', older(), newer, null],
    ['NEWER_EVIDENCE_INSUFFICIENT', older(), newer, payload({ collection: {} })],
    ['NEWER_EVIDENCE_INSUFFICIENT', older(), newer, payload({ collection: { coverage: { version: 1, permissionSchemes: { state: 'FAILED' } } } })],
  ] as any[])('%s => resolved and new empty, lower bound, entry withheld', (code, o, n, p) => {
    const r: any = compareFindings(o, n, p);
    expect(r.incompleteReasons).toContain(code); expect(r.resolved).toEqual([]); expect(r.new).toEqual([]); expect(r.stillPresentIsLowerBound).toBe(true);
    expect(r.coverageIncomplete).toEqual(['X:A']);
  });
});
