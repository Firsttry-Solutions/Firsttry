/**
 * Evidence Pack: built from a snapshot produced by the real collector, verified by the standalone offline verifier (tools/verify_evidence_pack.mjs),
 * with negative tests for every documented failure. SIMULATED collection (Jira double); the verifier is the real artifact.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { makeDeterministicZip } from '../../src/zip/deterministicZip';
import { buildPack, canonicalJson, sha256 } from '../../src/export/evidencePack';
import { VERIFIER_SOURCE } from '../../src/export/verifierSource.generated';

const kv = new Map<string, unknown>();
const USERS = [
  ...Array.from({ length: 5 }, (_, i) => ({ accountId: `app-${i}`, accountType: 'app', displayName: `Bot ${i}`, active: true })),
  ...Array.from({ length: 2 }, (_, i) => ({ accountId: `cust-${i}`, accountType: 'customer', displayName: `Customer ${i}`, emailAddress: `c${i}@example.org`, active: i === 0 })),
  { accountId: 'adm-1', accountType: 'atlassian', displayName: 'Admin Person', emailAddress: 'admin.person@corp.example', active: true },
  { accountId: 'usr-1', accountType: 'atlassian', displayName: 'Plain User', emailAddress: 'plain.user@corp.example', active: true },
];
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
let grantsMode: 'ok' | 'forbidden' = 'ok';
const SCHEME = { id: 10, name: 'Test scheme', permissions: [
  { permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } },
  { permission: 'BROWSE_PROJECTS', holder: { type: 'applicationRole' } },
  { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'devs' } },
  { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: '=HYPERLINK("http://x")' } },
  { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } },
  { permission: 'ADMINISTER_PROJECTS', holder: { type: 'user', parameter: 'acc-secret-1' } },
  { permission: 'CREATE_ISSUES', holder: { type: 'group', parameter: 'not-tracked' } },
] };
function jira(u: string) {
  if (u.startsWith('/rest/api/3/permissionscheme') || u.includes('/permissionscheme') || (u.includes('/role') && u.startsWith('/rest/api/3/project/'))) {
    if (grantsMode === 'forbidden') return json(403, {});
    if (u.startsWith('/rest/api/3/permissionscheme')) return json(200, { permissionSchemes: [SCHEME] });
    if (u.endsWith('/permissionscheme')) return json(200, { id: 10, name: 'Test scheme' });
    if (/\/role$/.test(u)) return json(200, { Administrators: 'https://x/rest/api/3/project/AAA/role/10002' });
    return json(200, { id: 10002, name: 'Administrators', actors: [{ type: 'atlassian-group-role-actor', actorGroup: { displayName: 'jira-admins-demo' } }, { type: 'atlassian-user-role-actor', actorUser: { accountId: 'acc-secret-2' } }] });
  }
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: true } } });
  if (u.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + u).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 3)); } // 3 per page: exercises pagination
  if (u.startsWith('/rest/api/3/project/search')) return json(200, { isLast: true, values: [{ id: '1', key: 'AAA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }, { id: '2', key: 'BBB', name: 'Beta', projectTypeKey: 'business', style: 'next-gen', isPrivate: true }] });
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'adm-1' ? [{ name: 'jira-admins-demo' }] : [{ name: 'users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

process.env.FT_VERIFY_NO_MAIN = '1';
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
let pack: ReturnType<typeof buildPack>;
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
let readZip: (b: Buffer) => { entries: Map<string, Buffer>; failures: string[] };
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: Buffer.from(files[path] as any) }))));
const entriesOf = (zip: Buffer) => { const m = readZip(zip).entries; const o: Record<string, Buffer> = {}; m.forEach((v, k) => { o[k] = v; }); return o; };
const withManifest = (files: Record<string, Buffer>, fix: (m: any) => void) => { const m = JSON.parse(files['manifest.json'].toString()); fix(m); return { ...files, 'manifest.json': Buffer.from(JSON.stringify(m)) }; };
const codes = (z: Buffer) => verify(z).failures.map(f => f.split(':')[0]);

beforeAll(async () => {
  const mod: any = await import('../../tools/verify_evidence_pack.mjs');
  verify = mod.verifyPack; readZip = mod.readZip;
  const { handler } = await import('../../src/gadget-resolver');
  const run: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
  expect(run.ok).toBe(true);
  const key = [...kv.keys()].find(k => /^ft:snapshot:governance:\d+$/.test(k))!;
  const snap: any = { ...(kv.get(key) as any), snapshotId: key };
  pack = buildPack(snap, { generatedAtUtc: '2026-12-03T10:00:00.000Z', appVersion: '2.14.0', buildSha: 'abcdef1' });
});

describe('evidence content and privacy', () => {
  it('has no account identifiers, names or e-mail addresses anywhere in the pack', () => {
    const all = Object.values(pack.files).map(b => b.toString('latin1')).join('\n');
    for (const needle of ['acc-secret-1', 'acc-secret-2', 'adm-1', 'usr-1', 'app-0', 'cust-0', 'Admin Person', 'Plain User', 'admin.person@corp.example', 'c0@example.org', '@corp.example']) expect(all, needle).not.toContain(needle);
  });
  it('reports correct aggregates and the real limitations; public access and affiliation are NOT_EVALUATED', () => {
    const ev = JSON.parse(pack.files['evidence.json'].toString());
    expect(ev.accounts).toMatchObject({ total: 9, active: 8, inactive: 1, byType: { atlassian: 2, customer: 2, app: 5, other: 0 } });
    expect(ev.administrators).toMatchObject({ status: 'EVALUATED_BY_GROUP_NAME', memberCount: 1 });
    expect(ev.projects.total).toBe(2);
    expect(ev.evaluation.publicProjectAccess).toBe('EVALUATED');
    expect(ev.evaluation.permissionSchemes).toBe('EVALUATED');
    expect(ev.evaluation.customerAccountOrganisationalAffiliation).toBe('NOT_EVALUATED');
    expect(ev.collection.pagination).toMatchObject({ usersPages: 4, projectsPages: 1, adminProjectsPages: 1 });
    expect(ev.collection.pagination).not.toHaveProperty('projectsComplete');   // format 4 states coverage per dataset instead of an asserted flag
    expect(ev.collection.coverage).toMatchObject({ overall: 'COMPLETE', projects: { state: 'COMPLETE', appCount: 2, adminCount: 2 }, accounts: { state: 'COMPLETE' } });
    expect(ev.collection.siteRef).not.toMatch(/aaaaaaaa/);
    expect(ev.limitations.join(' ')).toMatch(/unsigned/);
  });
  it('the report is a real PDF stating the evidence hash and figures', () => {
    const pdf = pack.files['report.pdf'].toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain(pack.evidenceHash.slice(0, 32));
    expect(pdf).toContain('9 accounts');
    expect(pdf).toContain('Limitations');
    expect(pdf).toContain('%%EOF');
  });
  it('manifest lists the exact inventory with per-file hashes and sizes', () => {
    expect(pack.manifest.files.map((f: any) => f.path)).toEqual(['README.txt', 'coverage.csv', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'project_access.csv', 'report.pdf', 'verify.mjs']);
    for (const f of pack.manifest.files) { expect(f.sha256).toBe(sha256(pack.files[f.path])); expect(f.bytes).toBe(pack.files[f.path].length); }
    expect(pack.manifest.evidenceCanonicalSha256).toBe(sha256(canonicalJson(JSON.parse(pack.files['evidence.json'].toString()))));
  });
  it('the embedded verifier is exactly the audited tool', () => expect(VERIFIER_SOURCE).toBe(readFileSync(join(__dirname, '../../tools/verify_evidence_pack.mjs'), 'utf8')));
});

describe('access grants: findings, group-to-project table, CSV', () => {
  const ev = () => JSON.parse(pack.files['evidence.json'].toString());
  it('raises evidenced findings with where / why / evidence / limits / investigation', () => {
    const f = ev().accessGrants.findings;
    const pub = f.find((x: any) => x.id === 'PUBLIC_PROJECT_ACCESS');
    expect(pub).toMatchObject({ severity: 'HIGH', appliesTo: ['AAA', 'BBB'] });
    for (const k of ['detected', 'why', 'evidence', 'limitations', 'investigate']) expect(pub[k], k).toBeTruthy();
    expect(f.find((x: any) => x.id === 'ANY_LOGGED_IN_BROWSE').appliesTo).toEqual(['AAA', 'BBB']);
    expect(f.find((x: any) => x.id === 'DIRECT_USER_GRANTS').detected).toMatch(/individual users/);
  });
  it('maps groups to projects, including access through a project role, and ignores untracked permissions', () => {
    const rows = ev().accessGrants.groupProjectAccess;
    expect(rows).toContainEqual({ group: 'devs', projectKey: 'AAA', permission: 'BROWSE_PROJECTS', via: 'direct', schemeName: 'Test scheme' });
    expect(rows).toContainEqual({ group: 'jira-admins-demo', projectKey: 'BBB', permission: 'ADMINISTER_PROJECTS', via: 'role:Administrators', schemeName: 'Test scheme' });
    expect(JSON.stringify(rows)).not.toContain('not-tracked');
  });
  it('CSV files match the evidence and neutralise spreadsheet formulas', () => {
    const g = pack.files['group_project_access.csv'].toString();
    expect(g.split('\r\n')[0]).toBe('group,project_key,permission,granted_via,permission_scheme');
    expect(g).toContain("'=HYPERLINK");
    expect(g).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(pack.files['findings.csv'].toString().split('\r\n').filter(Boolean).length).toBe(ev().accessGrants.findings.length + 1);
  });
  it('a CSV that disagrees with the evidence is rejected even when the manifest is re-hashed', () => {
    let f = entriesOf(pack.zip); f['group_project_access.csv'] = Buffer.from(f['group_project_access.csv'].toString().split('\r\n').slice(0, 3).join('\r\n') + '\r\n');
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'group_project_access.csv'); e.sha256 = sha256(f['group_project_access.csv']); e.bytes = f['group_project_access.csv'].length; });
    expect(codes(rezip(f))).toContain('CSV_EVIDENCE_MISMATCH');
  });
  it('a CSV whose VALUES were edited and re-hashed (row counts unchanged) is rejected (hostile test on a real downloaded pack)', () => {
    let f = entriesOf(pack.zip);
    const edited = f['findings.csv'].toString().replace(/AAA; BBB/, '99');
    expect(edited).not.toBe(f['findings.csv'].toString());
    f['findings.csv'] = Buffer.from(edited);
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'findings.csv'); e.sha256 = sha256(f['findings.csv']); e.bytes = f['findings.csv'].length; });
    expect(codes(rezip(f))).toContain('CSV_EVIDENCE_MISMATCH');
    // same for the other two tables
    for (const name of ['project_access.csv', 'group_project_access.csv']) {
      let g = entriesOf(pack.zip); const lines = g[name].toString().split('\r\n'); lines[1] = lines[1].replace(/^[^,]+/, 'EDITED'); g[name] = Buffer.from(lines.join('\r\n'));
      g = withManifest(g, m => { const e = m.files.find((x: any) => x.path === name); e.sha256 = sha256(g[name]); e.bytes = g[name].length; });
      expect(codes(rezip(g)), name).toContain('CSV_EVIDENCE_MISMATCH');
    }
  });
  it('the verifier regenerates exactly the CSV the producer wrote (parity, including formula-safe cells)', async () => {
    const { expectedCsv } = await import('../../tools/verify_evidence_pack.mjs') as any;
    const ev = JSON.parse(pack.files['evidence.json'].toString());
    const exp = expectedCsv(ev.accessGrants);
    for (const n of Object.keys(exp)) expect(pack.files[n].toString(), n).toBe(exp[n]);
  });
  it('NOT_EVALUATED grants carry no findings, and a lie about it is rejected', async () => {
    grantsMode = 'forbidden';
    const { handler } = await import('../../src/gadget-resolver');
    kv.clear();
    await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
    grantsMode = 'ok';
    const key = [...kv.keys()].find(k => /^ft:snapshot:governance:\d+$/.test(k))!;
    const p2 = buildPack({ ...(kv.get(key) as any), snapshotId: key }, { generatedAtUtc: '2026-12-03T10:00:00.000Z', appVersion: '2.14.0', buildSha: 'abcdef1' });
    const e2 = JSON.parse(p2.files['evidence.json'].toString());
    expect(e2.accessGrants).toMatchObject({ status: 'NOT_EVALUATED', findings: [] });
    expect(e2.accessGrants.reason).toMatch(/HTTP_403/);
    expect(e2.evaluation.publicProjectAccess).toBe('NOT_EVALUATED');
    expect(verify(p2.zip).ok).toBe(true);
    expect(p2.files['report.pdf'].toString('latin1')).toContain('NOT mean absence of risk');
    let f = entriesOf(p2.zip); const ev3 = JSON.parse(f['evidence.json'].toString()); ev3.accessGrants.findings = [{ id: 'X' }]; f['evidence.json'] = Buffer.from(JSON.stringify(ev3));
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha256(f['evidence.json']); e.bytes = f['evidence.json'].length; m.evidenceCanonicalSha256 = sha256(canonicalJson(ev3)); });
    expect(codes(rezip(f))).toContain('INVALID_EVIDENCE');
  });
});

describe('time budget for permission analysis', () => {
  it('reports projects not read within the budget as PARTIAL (never complete) instead of running past the Forge limit', async () => {
    const { fetchAccessGrants } = await import('../../src/resolvers/accessGrants');
    const r = await fetchAccessGrants([{ key: 'AAA', name: 'Alpha', style: 'classic' }, { key: 'BBB', name: 'Beta', style: 'classic' }], { jiraCalls: 0 }, Date.now() - 1);
    expect(r.status).toBe('NOT_EVALUATED');                       // nothing could be read: unknown, not clear
    expect(r.reason).toMatch(/TIME_BUDGET_EXCEEDED/);
    expect(r.findings).toEqual([]);
  });
});

describe('duplicate scan guard', () => {
  it('refuses a second collection while one is running and releases the lock afterwards', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    kv.clear();
    kv.set('ft:scan:lock:v2', { owner: 'someone', acquiredMs: Date.now(), purpose: 'collect' });
    const r: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
    expect(JSON.stringify(r)).toMatch(/SCAN_IN_PROGRESS|already running/);
    expect([...kv.keys()].some(k => /^ft:snapshot:governance:/.test(k))).toBe(false);
    kv.delete('ft:scan:lock:v2');                                              // released (or cleared by the platform): collection runs
    const ok: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
    expect(JSON.stringify(ok)).toMatch(/SUCCESS/);
    expect(kv.has('ft:scan:lock:v2')).toBe(false);
  });
});

describe('recheck after remediation', () => {
  it('the next assessment reports which findings were resolved', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    kv.clear();
    const run = () => (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
    await run();
    await new Promise(r => setTimeout(r, 15));
    const removed = SCHEME.permissions.shift()!;            // the administrator removes the anonymous Browse grant
    try { await run(); } finally { SCHEME.permissions.unshift(removed); }
    const state: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: {} }, context: CTX });
    const cmp = (state.data ?? state).comparison;
    expect(cmp.findings.resolved.sort()).toEqual(['PUBLIC_PROJECT_ACCESS:AAA', 'PUBLIC_PROJECT_ACCESS:BBB']);
    expect(cmp.findings.new).toEqual([]);
    expect(cmp.findings.stillPresent).toBeGreaterThan(0);
  });
});

describe('offline verifier: positive', () => {
  it('verifies the unmodified pack', () => expect(verify(pack.zip)).toMatchObject({ ok: true, failures: [], evidenceSha256: pack.evidenceHash, formatVersion: 4 }));
  it('the command line tool exits 0 and states the integrity-only limit; exits 1 on a damaged pack', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftpack-'));
    const good = join(dir, 'good.zip'); writeFileSync(good, pack.zip);
    const r = spawnSync('node', [join(__dirname, '../../tools/verify_evidence_pack.mjs'), good], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
    expect(r.status).toBe(0); expect(r.stdout).toMatch(/INTEGRITY_VERIFIED/); expect(r.stdout).toMatch(/does not prove who created/);
    const bad = join(dir, 'bad.zip'); const f = entriesOf(pack.zip); f['report.pdf'] = Buffer.from('%PDF-tampered'); writeFileSync(bad, rezip(f));
    const r2 = spawnSync('node', [join(__dirname, '../../tools/verify_evidence_pack.mjs'), bad], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
    expect(r2.status).toBe(1); expect(r2.stdout).toMatch(/VERIFICATION_FAILED/);
    expect(spawnSync('node', [join(__dirname, '../../tools/verify_evidence_pack.mjs')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } }).status).toBe(2);
  });
  it('the verifier shipped INSIDE the pack verifies the same pack', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftpack-')); writeFileSync(join(dir, 'p.zip'), pack.zip); writeFileSync(join(dir, 'verify.mjs'), pack.files['verify.mjs']);
    expect(spawnSync('node', [join(dir, 'verify.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } }).status).toBe(0);
  });
});

describe('offline verifier: negative', () => {
  it('modified nested evidence data (manifest untouched)', () => {
    const f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.projects.inventory[0].name = 'Tampered'; f['evidence.json'] = Buffer.from(JSON.stringify(ev, null, 2) + '\n');
    expect(codes(rezip(f))).toEqual(expect.arrayContaining(['HASH_MISMATCH', 'EVIDENCE_HASH_MISMATCH']));
  });
  it('modified nested evidence data with the file hash in the manifest also rewritten: still caught by the canonical evidence hash', () => {
    let f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.accounts.byType.app = 0; ev.accounts.total = 4; f['evidence.json'] = Buffer.from(JSON.stringify(ev, null, 2) + '\n');
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha256(f['evidence.json']); e.bytes = f['evidence.json'].length; });
    expect(codes(rezip(f))).toContain('EVIDENCE_HASH_MISMATCH');
  });
  it('modified report', () => { const f = entriesOf(pack.zip); f['report.pdf'] = Buffer.concat([f['report.pdf'], Buffer.from('\n% edit')]); expect(codes(rezip(f))).toContain('HASH_MISMATCH'); });
  it('modified report with its manifest hash rewritten: the report no longer states the evidence hash/figures', () => {
    let f = entriesOf(pack.zip); f['report.pdf'] = Buffer.from('%PDF-1.4\n(forged)\n%%EOF');
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'report.pdf'); e.sha256 = sha256(f['report.pdf']); e.bytes = f['report.pdf'].length; });
    expect(codes(rezip(f))).toContain('REPORT_EVIDENCE_MISMATCH');
  });
  it('modified README or verifier', () => { const f = entriesOf(pack.zip); f['verify.mjs'] = Buffer.from('process.exit(0)'); expect(codes(rezip(f))).toContain('HASH_MISMATCH'); });
  it('missing required file', () => { const f = entriesOf(pack.zip); delete f['evidence.json']; expect(codes(rezip(f))).toContain('MISSING_FILE'); });
  it('incorrect file hash in the manifest', () => expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.files[1].sha256 = 'f'.repeat(64); })))).toContain('HASH_MISMATCH'));
  it('incorrect size in the manifest', () => expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.files[1].bytes += 1; })))).toContain('SIZE_MISMATCH'));
  it('manifest omits a file / lists an unexpected one', () => {
    expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.files = m.files.slice(1); })))).toContain('MANIFEST_OMITS_FILE');
    expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.files.push({ path: 'extra.txt', bytes: 1, sha256: 'a'.repeat(64) }); })))).toContain('MANIFEST_LISTS_UNEXPECTED_FILE');
  });
  it('malformed manifest (not JSON, wrong shape, bad hash field)', () => {
    const f = entriesOf(pack.zip);
    expect(codes(rezip({ ...f, 'manifest.json': Buffer.from('{not json') }))).toContain('MALFORMED_MANIFEST');
    expect(codes(rezip({ ...f, 'manifest.json': Buffer.from('[]') }))).toContain('MALFORMED_MANIFEST');
    expect(codes(rezip(withManifest(f, m => { m.evidenceCanonicalSha256 = 'zz'; })))).toContain('MALFORMED_MANIFEST');
    expect(codes(rezip(withManifest(f, m => { m.files = 'nope'; })))).toContain('MALFORMED_MANIFEST');
  });
  it('unsupported format version or evidence schema', () => {
    expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.formatVersion = 99; })))).toContain('UNSUPPORTED_FORMAT');
    let f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.schema = 'firsttry-evidence/99'; f['evidence.json'] = Buffer.from(JSON.stringify(ev));
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha256(f['evidence.json']); e.bytes = f['evidence.json'].length; m.evidenceCanonicalSha256 = sha256(canonicalJson(ev)); });
    expect(codes(rezip(f))).toContain('UNSUPPORTED_SCHEMA');
  });
  it('invalid or incomplete evidence is rejected even when the manifest is consistent', () => {
    let f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.collection.coverage.accounts.state = 'FAILED'; f['evidence.json'] = Buffer.from(JSON.stringify(ev));
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha256(f['evidence.json']); e.bytes = f['evidence.json'].length; m.evidenceCanonicalSha256 = sha256(canonicalJson(ev)); });
    expect(codes(rezip(f))).toContain('INVALID_EVIDENCE');
  });
  it('unexpected package contents: extra file, path traversal, duplicate entry, not a zip, truncated zip', () => {
    const f = entriesOf(pack.zip);
    expect(codes(rezip({ ...f, 'notes.txt': Buffer.from('x') }))).toContain('UNEXPECTED_FILE');
    expect(codes(rezip({ ...f, '../evil.txt': Buffer.from('x') }))).toContain('UNSAFE_PATH');
    expect(codes(rezip({ ...f, 'dir/': Buffer.from('') }))).toContain('UNSAFE_PATH');
    expect(codes(Buffer.from('this is not a zip'))).toContain('NOT_A_ZIP');
    expect(verify(pack.zip.slice(0, Math.floor(pack.zip.length / 2))).ok).toBe(false);
  });
  it('a corrupted byte inside a stored file is caught (CRC and hash)', () => { const z = Buffer.from(pack.zip); const i = z.indexOf(Buffer.from('"schema"')); z[i + 2] = 0x58; expect(verify(z).ok).toBe(false); });
  it('an old-format snapshot (no collection metadata) cannot be exported as evidence', () => { expect(() => buildPack({ totals: { totalUsers: 1 }, canonicalHash: 'x' }, { generatedAtUtc: 'x', appVersion: 'x', buildSha: 'x' })).toThrow(/INCOMPLETE/); });
});
