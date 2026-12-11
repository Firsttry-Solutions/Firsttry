/**
 * Coverage semantics regression suite (defect class: an unsupported completeness assertion).
 *
 * Shipped behaviour (4628a279): `usersComplete: true` and `projectsComplete: true` are literals; projects are listed as the app user (which Jira
 * filters to the projects it may browse, without error), the dashboard says "read completely (all pages)", the PDF prints "Complete: users true,
 * projects true", and a recheck lists findings as "resolved" when a project merely stopped being visible.
 *
 * These tests assert the REQUIRED CORRECT outcome. They were written and run against the unmodified code first (see the report); the critical ones
 * fail there. No network: Jira is a scenario-driven double that distinguishes the app identity from the invoking administrator.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import { buildPack, buildEvidenceDocument, canonicalJson } from '../../src/export/evidencePack';
import { canonicalizeToJSON } from '../../src/canonicalize';

const kv = new Map<string, unknown>();
type Ident = 'app' | 'user';
type Mode = 'normal' | 'page2_500' | 'page2_429' | 'page2_timeout' | 'repeat_page' | 'empty_page_not_last' | 'last_true_early' | 'first_403';
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ ok: status < 300, status, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });

const INVENTORY = Array.from({ length: 25 }, (_, i) => { const n = String(i + 1).padStart(2, '0'); return { id: String(1000 + i), key: `P${n}`, name: `Proj ${n}`, style: 'classic', projectTypeKey: 'software', isPrivate: false, scheme: i < 10 ? 10 : 20 }; });
const PRIVATE_SCHEME = { id: 10, name: 'Private', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }] };
const OPEN_SCHEME = () => ({ id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] });
const REMEDIATED_SCHEME = { id: 20, name: 'Open', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } }] };
const USERS = Array.from({ length: 12 }, (_, i) => ({ accountId: `acc-${i}`, accountType: i === 0 ? 'atlassian' : 'app', active: true }));

const S: {
  appSees: (p: any) => boolean; adminSees: (p: any) => boolean; mode: Record<Ident, Mode>; openScheme: any;
  schemeFail: string | null; roleFail: string | null; allSchemesFail: boolean; users: 'normal' | 'repeat' | 'page2_timeout'; perm: 'admin' | 'viewer'; calls: string[];
} = { appSees: () => true, adminSees: () => true, mode: { app: 'normal', user: 'normal' }, openScheme: OPEN_SCHEME(), schemeFail: null, roleFail: null, allSchemesFail: false, users: 'normal', perm: 'admin', calls: [] };

function projectPage(ident: Ident, u: string) {
  const sp = new URL('http://x' + u).searchParams; const start = Number(sp.get('startAt'));
  const mode = S.mode[ident]; const vis = INVENTORY.filter(p => (ident === 'app' ? S.appSees(p) : S.adminSees(p)));
  const size = mode === 'normal' ? 50 : 10; const total = vis.length;
  if (mode === 'first_403') return json(403, {});
  if (mode === 'page2_500' && start >= size) return json(500, {});
  if (mode === 'page2_429' && start >= size) return json(429, {}, { 'retry-after': '30' });
  if (mode === 'page2_timeout' && start >= size) throw new Error('ETIMEDOUT');
  if (mode === 'repeat_page') return json(200, { isLast: false, total, startAt: start, values: vis.slice(0, size) });
  if (mode === 'empty_page_not_last' && start >= size) return json(200, { isLast: false, total, startAt: start, values: [] });
  const values = vis.slice(start, start + size);
  if (mode === 'last_true_early') return json(200, { isLast: true, total, startAt: start, values });
  return json(200, { isLast: start + size >= total, total, startAt: start, values });
}
function jira(u: string, ident: Ident) {
  S.calls.push(`${ident}:${u}`);
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: S.perm === 'admin' } } });
  if (u.startsWith('/rest/api/3/users/search')) {
    const s = Number(new URL('http://x' + u).searchParams.get('startAt'));
    if (S.users === 'repeat') return json(200, USERS.slice(0, 3));
    if (S.users === 'page2_timeout' && s >= 3) throw new Error('ETIMEDOUT');
    return json(200, USERS.slice(s, s + 3));
  }
  if (u.startsWith('/rest/api/3/project/search')) return projectPage(ident, u);
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'acc-0' ? [{ name: 'jira-admins-demo' }] : [{ name: 'users' }]);
  if (u.startsWith('/rest/api/3/permissionscheme?')) return S.allSchemesFail ? json(403, {}) : json(200, { permissionSchemes: [PRIVATE_SCHEME, S.openScheme] });
  let m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/permissionscheme$/);
  if (m) { if (S.schemeFail === m[1]) return json(403, {}); const p = INVENTORY.find(x => x.key === m![1])!; return json(200, { id: p.scheme, name: 'x' }); }
  m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/role$/);
  if (m) { if (S.roleFail === m[1]) return json(403, {}); return json(200, { Administrators: `https://x/rest/api/3/project/${m[1]}/role/10002` }); }
  m = u.match(/^\/rest\/api\/3\/project\/([^/]+)\/role\/(\d+)$/);
  if (m) return json(200, { id: 10002, name: 'Administrators', actors: [{ type: 'atlassian-group-role-actor', actorGroup: { displayName: 'proj-admins' } }] });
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
const keysOf = (xs: string[], id: string) => xs.filter(k => k.startsWith(id + ':')).map(k => k.split(':')[1]).sort();
const P = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `P${String(a + i).padStart(2, '0')}`);
const pn = (p: any) => Number(p.key.slice(1));

// Minimal DOM so the real customer-facing renderer (src/gadget-ui/src/evidence_summary.ts) can be exercised and its visible text read back.
function installFakeDom() {
  const mk = (tag: string): any => ({ tag, style: { cssText: '' }, children: [] as any[], _text: '', set textContent(v: string) { this._text = String(v); }, get textContent() { return this._text; }, id: '', className: '', open: false, appendChild(c: any) { this.children.push(c); return c; }, setAttribute() { /* attributes carry no text */ } });
  (globalThis as any).document = { createElement: mk, createTextNode: (t: string) => ({ tag: '#text', children: [], _text: t }) };
}
const textOf = (n: any): string => (n._text ?? '') + '\n' + (n.children ?? []).map(textOf).join('\n');
async function ui(state: any): Promise<string> { installFakeDom(); const m: any = await import('../../src/gadget-ui/src/evidence_summary'); return textOf(m.renderEvidenceSummary(state)); }
async function uiFromDashboard(d: any): Promise<string> { return ui({ evidenceSummary: d.evidenceSummary, comparison: d.comparison, snapshotHistory: d.snapshotHistory, chainVerified: d.chainVerified, createdAtUtc: new Date().toISOString() }); }

let verifyNew: (b: Buffer) => { ok: boolean; failures: string[] };
let verifyOld: (b: Buffer) => { ok: boolean; failures: string[] };
beforeAll(async () => {
  verifyNew = ((await import('../../tools/verify_evidence_pack.mjs')) as any).verifyPack;
  verifyOld = ((await import('../fixtures/legacy_compat/verify_evidence_pack_4628a279.mjs')) as any).verifyPack;
});
beforeEach(() => { kv.clear(); S.appSees = () => true; S.adminSees = () => true; S.mode = { app: 'normal', user: 'normal' }; S.openScheme = OPEN_SCHEME(); S.schemeFail = null; S.roleFail = null; S.allSchemesFail = false; S.users = 'normal'; S.perm = 'admin'; S.calls = []; });

describe('restricted project visibility: the app identity sees a subset of what an administrator sees', () => {
  beforeEach(() => { S.appSees = p => pn(p) <= 10; });
  it('records projects coverage PARTIAL by project-ID set, with the count and keys of projects the app cannot read', async () => {
    expect(((await review()) as any).ok).toBe(true);
    const c = latest().collection;
    expect(c.coverage.projects.state).toBe('PARTIAL');
    expect(c.coverage.projects.appCount).toBe(10);
    expect(c.coverage.projects.adminCount).toBe(25);
    expect(c.coverage.projects.notVisibleToAppCount).toBe(15);
    expect(c.coverage.projects.notVisibleToAppKeys).toEqual(P(11, 25));
    expect(c.coverage.overall).not.toBe('COMPLETE');
    expect(c.projectsComplete).not.toBe(true);                 // a computed flag, never the shipped literal
  });
  it('the evidence pack states the coverage instead of "complete", suppresses the all-clear and still verifies', async () => {
    await review();
    const pack = buildPack(latest(), PACKCTX); const ev = JSON.parse(pack.files['evidence.json'].toString());
    expect(ev.collection.coverage.projects.state).toBe('PARTIAL');
    expect(ev.collection.pagination).not.toHaveProperty('projectsComplete');
    expect(ev.collection.pagination).not.toHaveProperty('usersComplete');
    expect(ev.evaluation.publicProjectAccess).not.toBe('EVALUATED');
    expect(ev.observations.map((o: any) => o.id)).toContain('COVERAGE_NOT_COMPLETE');
    expect(ev.scope).not.toMatch(/all projects visible to the app/);
    const pdf = pack.files['report.pdf'].toString('latin1');
    expect(pdf).not.toContain('Complete: users true, projects true');
    expect(pdf).toContain('NOT an all-clear');
    expect(pack.files['coverage.csv'].toString()).toMatch(/projects,PARTIAL/);
    expect(verifyNew(pack.zip).ok).toBe(true);
  });
  it('the dashboard never says "read completely (all pages)" and shows a partial-coverage banner instead of "No findings"', async () => {
    await review();
    const d = await dash();
    expect(d.evidenceSummary.coverage.projects.state).toBe('PARTIAL');
    const text = await uiFromDashboard(d);
    expect(text).not.toContain('read completely');
    expect(text).toMatch(/Coverage is not complete/);
    expect(text).not.toContain('No findings were raised by the checks that were evaluated.');
  });
  it('findings that exist only on the projects the app can see are still reported, and the hidden anonymous-browse projects are listed as not evaluated', async () => {
    S.appSees = p => pn(p) <= 12;                                // P11 and P12 (anonymous) are visible
    await review();
    const f = latest().accessGrants.findings.find((x: any) => x.id === 'PUBLIC_PROJECT_ACCESS');
    expect(f.appliesTo).toEqual(['P11', 'P12']);
    expect(latest().collection.coverage.projects.notVisibleToAppKeys).toEqual(P(13, 25));
  });
});

describe('a fully visible site is COMPLETE only because the two inventories are the same project-ID set', () => {
  it('COMPLETE when both listings return the same project IDs', async () => {
    await review();
    expect(latest().collection.coverage.projects.state).toBe('COMPLETE');
    expect(latest().collection.coverage.accounts.state).toBe('COMPLETE');
    expect(latest().collection.coverage.overall).toBe('COMPLETE');
    expect(latest().collection.projectsComplete).toBe(true);   // derived from the state, not a literal
  });
  it('equal COUNTS with different project IDs is not COMPLETE (identity, not count)', async () => {
    S.appSees = p => pn(p) <= 10; S.adminSees = p => pn(p) >= 16 || pn(p) <= 5;   // admin sees 5 + 10 = 15 projects; the app sees 10; overlap is 5
    S.adminSees = p => pn(p) >= 6 && pn(p) <= 15;                                 // equal counts (10 / 10), only 5 identifiers shared
    await review();
    const c = latest().collection.coverage.projects;
    expect(c.appCount).toBe(c.adminCount);
    expect(c.state).not.toBe('COMPLETE');
  });
  it('an administrator listing that is not a superset of the app listing is UNKNOWN, not PARTIAL or COMPLETE', async () => {
    S.adminSees = p => pn(p) <= 5;
    await review();
    expect(latest().collection.coverage.projects.state).toBe('UNKNOWN');
  });
});

describe('recheck and finding lifecycle', () => {
  it('lost visibility after an earlier finding is NOT_VISIBLE, never "resolved"', async () => {
    await review(); await tick();
    S.appSees = p => pn(p) <= 10;
    await review();
    const cmp = (await dash()).comparison.findings;
    expect(cmp.resolved).toEqual([]);
    expect(keysOf(cmp.notVisible, 'PUBLIC_PROJECT_ACCESS')).toEqual(P(11, 25));
    const text = await uiFromDashboard(await dash());
    expect(text).not.toMatch(/Recheck of access findings: 1[0-9] resolved/);
    expect(text).toMatch(/not visible/i);
  });
  it('a project that is deleted or hidden from everyone is NOT_VISIBLE as well', async () => {
    await review(); await tick();
    S.appSees = p => pn(p) <= 10; S.adminSees = p => pn(p) <= 10;
    await review();
    const cmp = (await dash()).comparison.findings;
    expect(cmp.resolved).toEqual([]);
    expect(cmp.notVisible.length).toBe(15);
  });
  it('equal counts with different project identifiers: the findings of the projects that disappeared are not resolved, and the change of project set is reported', async () => {
    S.appSees = p => pn(p) >= 11 && pn(p) <= 20;
    await review(); await tick();
    S.appSees = p => pn(p) >= 21 || pn(p) <= 5;                  // also 10 projects, different identifiers
    await review();
    const d = await dash();
    expect(d.comparison.deltas.projects).toBe(0);
    expect(d.comparison.projectSetChanged).toBe(true);
    expect(d.comparison.findings.resolved).toEqual([]);
    expect(keysOf(d.comparison.findings.notVisible, 'PUBLIC_PROJECT_ACCESS')).toEqual(P(11, 20));
  });
  it('genuine remediation: the project is still visible, the risky grant is removed, fresh evidence exists => RESOLVED_VERIFIED', async () => {
    await review(); await tick();
    S.openScheme = REMEDIATED_SCHEME;
    await review();
    const cmp = (await dash()).comparison.findings;
    expect(keysOf(cmp.resolved, 'PUBLIC_PROJECT_ACCESS')).toEqual(P(11, 25));
    expect(cmp.notVisible).toEqual([]);
    expect(cmp.verificationFailed).toEqual([]);
  });
  it('remediation of a project whose permission scheme could not be read this time is VERIFICATION_FAILED, not resolved', async () => {
    await review(); await tick();
    S.openScheme = REMEDIATED_SCHEME; S.schemeFail = 'P11';
    await review();
    const cmp = (await dash()).comparison.findings;
    expect(cmp.resolved).not.toContain('PUBLIC_PROJECT_ACCESS:P11');
    expect(cmp.verificationFailed).toContain('PUBLIC_PROJECT_ACCESS:P11');
    expect(keysOf(cmp.resolved, 'PUBLIC_PROJECT_ACCESS')).toEqual(P(12, 25));
  });
  it('a risk that remains is RISK_REMAINS (counted as still present)', async () => {
    await review(); await tick(); await review();
    const cmp = (await dash()).comparison.findings;
    expect(cmp.stillPresent).toBeGreaterThan(0);
    expect(cmp.resolved).toEqual([]);
  });
});

describe('pagination, failures, rate limits and timeouts', () => {
  const snapshotCount = () => snapKeys().length;
  it('app listing page 2 fails (HTTP 500): the scan fails closed and nothing is stored as complete', async () => {
    S.mode.app = 'page2_500';
    const r: any = await review();
    expect(r.ok).not.toBe(true);
    expect(snapshotCount()).toBe(0);
  });
  it('administrator listing page 2 fails: the snapshot is kept and projects coverage is FAILED (never COMPLETE)', async () => {
    S.mode.user = 'page2_500';
    expect(((await review()) as any).ok).toBe(true);
    const c = latest().collection.coverage;
    expect(c.projects.state).toBe('FAILED');
    expect(c.projects.reason).toMatch(/HTTP_500/);
    expect(c.overall).not.toBe('COMPLETE');
  });
  it.each([
    ['the same page returned twice', 'repeat_page'],
    ['an empty page while isLast is false and total is larger', 'empty_page_not_last'],
    ['isLast=true while total is larger than what was returned', 'last_true_early'],
  ] as Array<[string, Mode]>)('inconsistent pagination (%s) in the app listing is never COMPLETE', async (_n, mode) => {
    S.mode.app = mode; S.appSees = p => pn(p) <= 25;
    const r: any = await review();
    if (r.ok) { const c = latest().collection.coverage.projects; expect(['UNKNOWN', 'PARTIAL', 'FAILED']).toContain(c.state); expect(c.reason).toBeTruthy(); expect(latest().collection.coverage.overall).not.toBe('COMPLETE'); }
    else expect(snapshotCount()).toBe(0);
  });
  it.each([
    ['the same page returned twice', 'repeat_page'],
    ['an empty page while isLast is false', 'empty_page_not_last'],
    ['isLast=true while total is larger', 'last_true_early'],
  ] as Array<[string, Mode]>)('inconsistent pagination (%s) in the administrator listing is never COMPLETE', async (_n, mode) => {
    S.mode.user = mode;
    expect(((await review()) as any).ok).toBe(true);
    const c = latest().collection.coverage.projects;
    expect(['UNKNOWN', 'PARTIAL', 'FAILED']).toContain(c.state);
  });
  it('administrator listing 403 => FAILED with the reason; 429 with Retry-After => FAILED/RATE_LIMITED carrying the delay; a timeout => FAILED/REQUEST_ERROR', async () => {
    S.mode.user = 'first_403'; await review();
    expect(latest().collection.coverage.projects).toMatchObject({ state: 'FAILED' });
    expect(latest().collection.coverage.projects.reason).toMatch(/HTTP_403/);
    await tick(); S.mode.user = 'page2_429'; await review();
    expect(latest().collection.coverage.projects).toMatchObject({ state: 'FAILED', retryAfterSeconds: 30 });
    expect(latest().collection.coverage.projects.reason).toMatch(/RATE_LIMITED/);
    await tick(); S.mode.user = 'page2_timeout'; await review();
    expect(latest().collection.coverage.projects.state).toBe('FAILED');
    expect(latest().collection.coverage.projects.reason).toMatch(/REQUEST_ERROR/);
  });
  it('app listing 429 / timeout: the scan fails closed, nothing is stored, the failure is a rate-limit failure', async () => {
    S.mode.app = 'page2_429'; S.appSees = () => true;
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r: any = await review();
    expect(r.ok).not.toBe(true);
    expect(err.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/FT_ACCESS_ERROR/);   // raw error messages are no longer logged (LMR-01): only the error class is
    err.mockRestore();
    S.mode.app = 'page2_timeout';
    expect(((await review()) as any).ok).not.toBe(true);
    expect(snapshotCount()).toBe(0);
  });
  it('incomplete account collection: a repeated user page is accounts UNKNOWN and the overall coverage is not COMPLETE', async () => {
    S.users = 'repeat';
    const r: any = await review();
    expect(r.ok).toBe(true);
    const c = latest().collection.coverage;
    expect(c.accounts.state).toBe('UNKNOWN');
    expect(c.accounts.reason).toMatch(/REPEATED|DUPLICATE/);
    expect(c.overall).not.toBe('COMPLETE');
    expect(latest().totals.totalUsers).toBeLessThanOrEqual(3);   // duplicates are not counted as accounts
  });
  it('account page timeout: the scan fails closed with nothing stored', async () => {
    S.users = 'page2_timeout';
    expect(((await review()) as any).ok).not.toBe(true);
    expect(snapshotCount()).toBe(0);
  });
  it('403 on one project permission-scheme call => project-to-scheme mapping PARTIAL; 403 on a role call => project roles PARTIAL; neither is COMPLETE', async () => {
    S.schemeFail = 'P11'; await review();
    expect(latest().collection.coverage.projectSchemeMapping.state).toBe('PARTIAL');
    expect(latest().collection.coverage.overall).not.toBe('COMPLETE');
    await tick(); S.schemeFail = null; S.roleFail = 'P01'; await review();
    expect(latest().collection.coverage.projectRoles.state).toBe('PARTIAL');
    expect(latest().collection.coverage.overall).not.toBe('COMPLETE');
  });
  it('403 on the permission-scheme list => permission schemes FAILED, access findings unknown (not "none")', async () => {
    S.allSchemesFail = true; await review();
    const c = latest().collection.coverage;
    expect(c.permissionSchemes.state).toBe('FAILED');
    expect(c.overall).not.toBe('COMPLETE');
    const ev = JSON.parse(buildPack(latest(), PACKCTX).files['evidence.json'].toString());
    expect(ev.accessGrants.status).toBe('NOT_EVALUATED');
    expect(ev.observations.map((o: any) => o.id)).toContain('COVERAGE_NOT_COMPLETE');
  });
});

describe('false all-clear prevention', () => {
  it('no findings + coverage not COMPLETE is never presented as "no risk" (dashboard, PDF, JSON)', async () => {
    S.openScheme = REMEDIATED_SCHEME; S.appSees = p => pn(p) <= 10;          // nothing risky is visible; 15 projects are not
    await review();
    expect(latest().accessGrants.findings.filter((f: any) => f.severity !== 'INFO')).toEqual([]);
    const d = await dash();
    const text = await uiFromDashboard(d);
    expect(text).not.toContain('No findings were raised by the checks that were evaluated.');
    expect(text).toMatch(/not an all-clear|not a clear result|NOT an all-clear/i);
    const pack = buildPack(latest(), PACKCTX);
    expect(pack.files['report.pdf'].toString('latin1')).toContain('NOT an all-clear');
    expect(JSON.parse(pack.files['evidence.json'].toString()).observations.map((o: any) => o.id)).toContain('COVERAGE_NOT_COMPLETE');
  });
  it('with COMPLETE coverage the ordinary wording is kept', async () => {
    S.openScheme = REMEDIATED_SCHEME; await review();
    const text = await uiFromDashboard(await dash());
    expect(text).toContain('No findings were raised by the checks that were evaluated.');
    expect(text).not.toContain('read completely (all pages)');
    expect(text).toMatch(/Coverage: complete/);
  });
});

describe('legacy snapshots (collected by 4628a279 with the literal flags) are shown as legacy and never silently upgraded', () => {
  const load = () => { kv.clear(); const st = JSON.parse(readFileSync(join(FIX, 'legacy_kv_state_4628a279.json'), 'utf8')); for (const [k, v] of Object.entries(st)) kv.set(k, v); return st; };
  it('fixture integrity: the stored canonical hash recomputes (so any later change would be visible)', () => {
    const st: any = load(); const key = Object.keys(st).find(k => /^ft:snapshot:governance:\d+$/.test(k))!; const snap = JSON.parse(JSON.stringify(st[key]));
    const stored = snap.canonicalHash; snap.canonicalHash = '';
    expect(crypto.createHash('sha256').update(canonicalizeToJSON(snap)).digest('hex')).toBe(stored);
    expect(snap.collection).toMatchObject({ usersComplete: true, projectsComplete: true });
  });
  it('the evidence document marks the snapshot legacy: asserted by the earlier version, not verified; coverage UNKNOWN; observation present', () => {
    const st: any = load(); const key = Object.keys(st).find(k => /^ft:snapshot:governance:\d+$/.test(k))!;
    const ev = buildEvidenceDocument({ ...st[key], snapshotId: key }, { generatedAtUtc: 'x', appVersion: 'x', buildSha: 'x' });
    expect(ev.collection.coverage.legacy).toBe(true);
    expect(ev.collection.coverage.statement).toBe('legacy: completeness asserted by the earlier version, not verified');
    expect(ev.collection.coverage.overall).toBe('UNKNOWN');
    expect(ev.observations.map((o: any) => o.id)).toContain('COVERAGE_LEGACY_ASSERTED');
    expect(ev.evaluation.publicProjectAccess).not.toBe('EVALUATED');
  });
  it('reading the dashboard and exporting a pack from a legacy snapshot write NOTHING (snapshot, chain and indexes byte-identical)', async () => {
    const st: any = load(); const before = JSON.stringify([...kv.entries()].sort());
    const d = await dash();
    expect(d.evidenceSummary.coverage.legacy).toBe(true);
    const text = await uiFromDashboard(d);
    expect(text).toContain('legacy: completeness asserted by the earlier version, not verified');
    expect(text).not.toContain('read completely');
    const key = Object.keys(st).find(k => /^ft:snapshot:governance:\d+$/.test(k))!;
    const pack = buildPack({ ...(kv.get(key) as any), snapshotId: key }, PACKCTX);
    expect(verifyNew(pack.zip).ok).toBe(true);
    expect(JSON.stringify([...kv.entries()].sort())).toBe(before);
    const ex: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK' });
    expect(JSON.stringify(ex)).toBeTruthy();
    expect(JSON.stringify([...kv.entries()].sort())).toBe(before);
  });
  it('the first recheck after upgrade compares a legacy older snapshot with a new one without inventing "resolved"', async () => {
    load(); S.appSees = p => pn(p) <= 2;
    await tick(); await review();
    const cmp = (await dash()).comparison;
    expect(cmp.findings?.resolved ?? []).toEqual([]);
  });
});

describe('historical export verification', () => {
  const legacyZip = () => readFileSync(join(FIX, 'legacy_pack_v3_4628a279.zip'));
  it('a pack exported by 4628a279 (format 3) is INTEGRITY_VERIFIED by the verifier of 4628a279 and by the current verifier', () => {
    expect(verifyOld(legacyZip()).ok).toBe(true);
    expect(verifyNew(legacyZip())).toMatchObject({ ok: true, failures: [] });
  });
  it('the command line of the current verifier prints INTEGRITY_VERIFIED for the old pack and for a new pack', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftcov-')); writeFileSync(join(dir, 'old.zip'), legacyZip());
    await review(); const pack = buildPack(latest(), PACKCTX); writeFileSync(join(dir, 'new.zip'), pack.zip); writeFileSync(join(dir, 'verify.mjs'), pack.files['verify.mjs']);
    for (const z of ['old.zip', 'new.zip']) {
      const r = spawnSync('node', [join(dir, 'verify.mjs'), join(dir, z)], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
      expect(r.stdout, z).toMatch(/INTEGRITY_VERIFIED/); expect(r.status).toBe(0);
    }
  });
  it('a new pack declares format 4 / evidence schema 4 and the old verifier fails it CLOSED as an unsupported format (it asserted completeness that no longer exists)', async () => {
    await review(); const pack = buildPack(latest(), PACKCTX);
    expect(pack.manifest.formatVersion).toBe(4);
    expect(pack.manifest.evidenceSchema).toBe('firsttry-evidence/4');
    expect(pack.manifest.coverageOverall).toBeTruthy();
    const old = verifyOld(pack.zip);
    expect(old.ok).toBe(false);
    expect(old.failures.join(' ')).toMatch(/UNSUPPORTED_FORMAT/);
  });
  it('the current verifier rejects tampered coverage: a coverage downgraded to hide PARTIAL, a manifest that disagrees, a missing banner observation', async () => {
    S.appSees = p => pn(p) <= 10; await review(); const pack = buildPack(latest(), PACKCTX);
    const { makeDeterministicZip } = await import('../../src/zip/deterministicZip');
    const { readZip } = (await import('../../tools/verify_evidence_pack.mjs')) as any;
    const entries = () => { const o: Record<string, Buffer> = {}; readZip(pack.zip).entries.forEach((v: Buffer, k: string) => { o[k] = v; }); return o; };
    const rezip = (f: Record<string, Buffer>) => Buffer.from(makeDeterministicZip(Object.keys(f).map(path => ({ path, bytes: f[path] }))));
    const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
    const tamper = (fix: (ev: any) => void) => {
      const f = entries(); const ev = JSON.parse(f['evidence.json'].toString()); fix(ev); f['evidence.json'] = Buffer.from(JSON.stringify(ev, null, 2) + '\n');
      const m = JSON.parse(f['manifest.json'].toString()); const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha(f['evidence.json']); e.bytes = f['evidence.json'].length; m.evidenceCanonicalSha256 = sha(canonicalJson(ev)); f['manifest.json'] = Buffer.from(JSON.stringify(m));
      return verifyNew(rezip(f)).failures.join(' ');
    };
    expect(tamper(ev => { ev.collection.coverage.projects.state = 'COMPLETE'; })).toMatch(/INVALID_EVIDENCE|CSV_EVIDENCE_MISMATCH|REPORT_EVIDENCE_MISMATCH/);
    expect(tamper(ev => { ev.observations = ev.observations.filter((o: any) => o.id !== 'COVERAGE_NOT_COMPLETE'); })).toMatch(/INVALID_EVIDENCE/);
  });
});

describe('administrator permission enforcement and tenant isolation', () => {
  it('a non-administrator cannot collect or export: no Jira inventory call is made and nothing is stored', async () => {
    S.perm = 'viewer';
    const r: any = await review();
    expect(r.ok).toBe(false); expect(r.error?.code).toBe('FORBIDDEN');
    const x: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK' });
    expect(x.ok).toBe(false); expect(x.error?.code).toBe('FORBIDDEN');
    expect(S.calls.filter(c => /project\/search|users\/search/.test(c))).toEqual([]);
    expect(kv.size).toBe(0);
  });
  it('an administrator listing is requested only after the invoker is confirmed to hold Administer Jira, and only on the read-only search endpoint', async () => {
    await review();
    const adminCalls = S.calls.filter(c => c.startsWith('user:') && /project\/search/.test(c));
    expect(adminCalls.length).toBeGreaterThan(0);
    for (const c of S.calls) expect(c).not.toMatch(/\b(POST|PUT|DELETE)\b/);
    expect(S.calls.findIndex(c => c.startsWith('user:/rest/api/3/mypermissions'))).toBeLessThan(S.calls.findIndex(c => c.startsWith('user:/rest/api/3/project/search')));
  });
  it('a viewer receives no coverage detail (project keys the app cannot see stay administrator-only)', async () => {
    S.appSees = p => pn(p) <= 10; await review();
    S.perm = 'viewer';
    const d = await dash();
    expect(d.evidenceSummary).toEqual({ restricted: true, reason: 'Jira administrator permission is required for this action.' });
    expect(JSON.stringify(d)).not.toMatch(/notVisibleToApp|P11|P25/);
  });
  it('storage keys are unchanged: the same key families as 4628a279, nothing tenant-derived added', async () => {
    S.appSees = p => pn(p) <= 10; await review(); await tick(); await review();
    for (const k of kv.keys()) expect(k).toMatch(/^ft:(chain:v2:(e:\d{10}|head)|snapshot:(governance:\d+|index:v1|last:v1|latest:governance))$/);
    expect(JSON.stringify([...kv.entries()])).not.toContain('aaaaaaaa-1111-2222-3333-444444444444');
  });
  it('the stored snapshot stays free of account identifiers and issue content (no new personal data)', async () => {
    await review();
    const s = JSON.stringify(latest());
    expect(s).not.toMatch(/acc-\d/);
  });
});

describe('static: no hard-coded completeness assertion is reachable', () => {
  const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { const p = join(d, n); if (n === 'node_modules' || n === 'dist') continue; if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|mjs|js)$/.test(n)) out.push(p); } return out; };
  it('no source file assigns usersComplete/projectsComplete the literal true, and no UI/export text says "read completely"', () => {
    const files = [...walk(join(__dirname, '../../src')), join(__dirname, '../../tools/verify_evidence_pack.mjs')].filter(f => !/verifierSource\.generated|\.gen\.ts$/.test(f));
    const hits: string[] = [];
    for (const f of files) { const t = readFileSync(f, 'utf8'); if (/\b(users|projects)Complete\s*:\s*true\b/.test(t)) hits.push(f + ' literal'); if (/read completely|Complete: users/.test(t)) hits.push(f + ' text'); }
    expect(hits).toEqual([]);
  });
});
