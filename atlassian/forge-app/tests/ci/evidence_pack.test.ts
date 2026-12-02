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
function jira(u: string) {
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: true } } });
  if (u.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + u).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 3)); } // 3 per page: exercises pagination
  if (u.startsWith('/rest/api/3/project/search')) return json(200, { isLast: true, values: [{ id: '1', key: 'AAA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }, { id: '2', key: 'BBB', name: 'Beta', projectTypeKey: 'business', style: 'next-gen', isPrivate: true }] });
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'adm-1' ? [{ name: 'jira-admins-demo' }] : [{ name: 'users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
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
    for (const needle of ['adm-1', 'usr-1', 'app-0', 'cust-0', 'Admin Person', 'Plain User', 'admin.person@corp.example', 'c0@example.org', '@corp.example']) expect(all, needle).not.toContain(needle);
  });
  it('reports correct aggregates and the real limitations; public access and affiliation are NOT_EVALUATED', () => {
    const ev = JSON.parse(pack.files['evidence.json'].toString());
    expect(ev.accounts).toMatchObject({ total: 9, active: 8, inactive: 1, byType: { atlassian: 2, customer: 2, app: 5, other: 0 } });
    expect(ev.administrators).toMatchObject({ status: 'EVALUATED_BY_GROUP_NAME', memberCount: 1 });
    expect(ev.projects.total).toBe(2);
    expect(ev.evaluation.publicProjectAccess).toBe('NOT_EVALUATED');
    expect(ev.evaluation.customerAccountOrganisationalAffiliation).toBe('NOT_EVALUATED');
    expect(ev.collection.pagination).toMatchObject({ usersPages: 4, usersComplete: true, projectsComplete: true });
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
    expect(pack.manifest.files.map((f: any) => f.path)).toEqual(['README.txt', 'evidence.json', 'report.pdf', 'verify.mjs']);
    for (const f of pack.manifest.files) { expect(f.sha256).toBe(sha256(pack.files[f.path])); expect(f.bytes).toBe(pack.files[f.path].length); }
    expect(pack.manifest.evidenceCanonicalSha256).toBe(sha256(canonicalJson(JSON.parse(pack.files['evidence.json'].toString()))));
  });
  it('the embedded verifier is exactly the audited tool', () => expect(VERIFIER_SOURCE).toBe(readFileSync(join(__dirname, '../../tools/verify_evidence_pack.mjs'), 'utf8')));
});

describe('offline verifier: positive', () => {
  it('verifies the unmodified pack', () => expect(verify(pack.zip)).toEqual({ ok: true, failures: [], evidenceSha256: pack.evidenceHash }));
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
    expect(codes(rezip(withManifest(entriesOf(pack.zip), m => { m.formatVersion = 3; })))).toContain('UNSUPPORTED_FORMAT');
    let f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.schema = 'firsttry-evidence/99'; f['evidence.json'] = Buffer.from(JSON.stringify(ev));
    f = withManifest(f, m => { const e = m.files.find((x: any) => x.path === 'evidence.json'); e.sha256 = sha256(f['evidence.json']); e.bytes = f['evidence.json'].length; m.evidenceCanonicalSha256 = sha256(canonicalJson(ev)); });
    expect(codes(rezip(f))).toContain('UNSUPPORTED_SCHEMA');
  });
  it('invalid or incomplete evidence is rejected even when the manifest is consistent', () => {
    let f = entriesOf(pack.zip); const ev = JSON.parse(f['evidence.json'].toString()); ev.collection.pagination.usersComplete = false; f['evidence.json'] = Buffer.from(JSON.stringify(ev));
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
