/** R77 second-platform read adapter: Jira Data Center PROTOTYPE over FAKE fixtures. Proves the SAME neutral pipeline (paging, facts, access summary, evidence, pack bridge, existing builder and offline verifier) runs against it with no change to any engine; nothing is shipped, wired or claimed. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { JiraDataCenterAdapter, JIRA_DC_CAPABILITIES } from '../../../src/domain/platform/adapters/jiraDataCenter';
import { ConfluenceAdapter } from '../../../src/domain/platform/adapters/confluence';
import { derivePlatformActor, summariseAccess, validatePermissionFact, verifyEvidenceRecord, resourceKey, type CollectionAdapter, type CollectionResult } from '../../../src/domain/platform';
import { DSENTINELS, GRP, SITE, U, fakeJiraDc } from '../../support/platform/jiraDcFixtures.mts';
import { SITE as CSITE, fakeConfluence } from '../../support/platform/confluenceFixtures.mts';
import { CONFLUENCE_BRIDGE_OPTS, JIRA_DC_BRIDGE_OPTS, packFromResult } from '../../support/platform/packFromBridge.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'dc-test-secret').update(m).digest('hex') };
const NOW = '2026-12-09T12:00:00.000Z'; const root = join(__dirname, '../../..');
const run = (t = fakeJiraDc(), opts = {}, limits?: any) => new JiraDataCenterAdapter(opts).collect({ transport: t, hmac, scope: SITE, nowUtc: NOW, limits });
const refOf = (r: CollectionResult, id: string) => r.resources.find(x => x.id === id)!;

describe('Jira Data Center adapter (fake fixtures)', () => {
  it('maps projects, schemes, groups and members; the offset-paged member list is followed to its last page; facts validate and evidence verifies', async () => {
    const t = fakeJiraDc(); const r = await run(t);
    expect(r.resources.filter(x => x.nativeKind === 'jiradc.project').map(x => x.label)).toEqual(['Engineering', 'People Ops']);
    for (const f of r.facts) expect(validatePermissionFact(f).ok).toBe(true); for (const e of r.evidence) expect(verifyEvidenceRecord(e)).toBe(true);
    expect(t.calls.filter(c => c.dataset === `members:${GRP.users}`).map(c => c.continuation ?? null)).toEqual([null, '1']);
    const eng = refOf(r, '10000'); const hr = refOf(r, '10001');
    expect(summariseAccess(r.facts, eng, 'BROWSE_PROJECTS').groups).toEqual([GRP.users]); expect(summariseAccess(r.facts, eng, 'ADMINISTER_PROJECTS').groups).toEqual([GRP.admins]);
    expect(summariseAccess(r.facts, hr, 'BROWSE_PROJECTS').anyone).toBe(true); expect(summariseAccess(r.facts, hr, 'CREATE_ISSUES').anyAuthenticated).toBe(true); expect(summariseAccess(r.facts, hr, 'ADMINISTER_PROJECTS').directPrincipals).toBe(1);
    expect(r.facts.some(f => f.subject.type === 'ROLE' && f.permission === 'CREATE_ISSUES')).toBe(true); expect(r.facts.some(f => f.subject.type === 'DYNAMIC' && f.subject.holder === 'reporter')).toBe(true);
    expect(r.principals).toHaveLength(2);
  });
  it('a direct holder named by username resolves to the member identified by KEY (one person, one pseudonym); an unknown holder stays separate and principals are PARTIAL', async () => {
    const r = await run(); const direct = r.facts.find(f => f.subject.type === 'PRINCIPAL')!; const keyActor = derivePlatformActor('JIRA_DATA_CENTER', SITE, U.casey.key, hmac);
    expect(JSON.stringify((direct.subject as any).actor)).toBe(JSON.stringify(keyActor)); expect(r.coverageByDataset.principals).toBe('COMPLETE');
    const g = await run(fakeJiraDc(q => (q.dataset === 'permissionSchemes' ? { status: 200, body: { permissionSchemes: [{ id: 10001, permissions: [{ holder: { type: 'user', parameter: U.ghost.name }, permission: 'ADMINISTER_PROJECTS' }] }, { id: 10000, permissions: [] }] } } : undefined)));
    expect(g.coverageByDataset.principals).toBe('PARTIAL'); expect(g.diagnostics.some(d => d.code === 'DIRECT_HOLDER_UNRESOLVED')).toBe(true);
  });
  it('is honest about what it does not read: overall coverage is never COMPLETE (role actors, audit log) and says why; read-only', async () => {
    const r = await run(); expect(r.coverage).toBe('UNKNOWN'); expect(r.coverageByDataset.permissions).toBe('COMPLETE'); expect(r.diagnostics.some(d => d.dataset === 'roleActors' && d.code === 'NOT_EVALUATED')).toBe(true);
    expect(r.evidence[0].coverageReason).toBe('PROJECT_ROLE_ACTORS_NOT_EVALUATED'); expect(JIRA_DC_CAPABILITIES.writeSupported).toBe(false); expect(JIRA_DC_CAPABILITIES.maturity).toBe('PROTOTYPE_FAKE_FIXTURES');
    expect(JIRA_DC_CAPABILITIES.evidence.every(e => e.basis !== 'DOCUMENTED')).toBe(true);
  });
  it('no names, e-mail addresses, usernames, user keys or avatar links in the output; pseudonyms are platform-qualified and differ from the cloud platform for the same string', async () => {
    const blob = JSON.stringify(await run()); for (const s of [...DSENTINELS, U.casey.name, U.casey.key, U.drew.key, 'avatar', 'fake-dc.invalid']) expect(blob.includes(s), s).toBe(false);
    expect(derivePlatformActor('JIRA_DATA_CENTER', SITE, U.casey.key, hmac).actor).not.toEqual(derivePlatformActor('JIRA_CLOUD', SITE, U.casey.key, hmac).actor);
  });
  it('hostile paging: a missing isLast, a non-advancing page, an empty non-last page and a loop never produce COMPLETE', async () => {
    for (const body of [{ values: [{ key: 'K1', name: 'a' }] }, { startAt: 0, isLast: false, values: [] }, { startAt: 'x', isLast: false, values: [{ key: 'K1' }] }]) {
      const r = await run(fakeJiraDc(q => (q.dataset === `members:${GRP.users}` ? { status: 200, body } : undefined))); expect(r.coverageByDataset.memberships, JSON.stringify(body)).not.toBe('COMPLETE'); expect(r.diagnostics.some(d => d.code === 'MALFORMED_CONTINUATION' || d.code === 'MALFORMED_PAGE'), JSON.stringify(body)).toBe(true);
    }
    const loop = fakeJiraDc(q => (q.dataset === `members:${GRP.users}` ? { status: 200, body: { startAt: 0, isLast: false, values: [{ key: 'K1', name: 'a' }] } } : undefined)); const r = await run(loop);
    expect(r.diagnostics.some(d => d.code === 'CONTINUATION_LOOP')).toBe(true); expect(r.coverageByDataset.memberships).toBe('PARTIAL');
  });
  it('denied, throttled, failing and malformed reads are contained and disclosed; facts already read are kept', async () => {
    const a = await run(fakeJiraDc(q => (q.dataset === 'scheme-of:10001' ? { status: 403, body: {} } : undefined))); expect(a.coverageByDataset.permissions).toBe('PARTIAL'); expect(a.facts.some(f => f.resource.id === '10000')).toBe(true); expect(a.facts.some(f => f.resource.id === '10001')).toBe(false);
    const b = await run(fakeJiraDc(q => (q.dataset === 'scheme-of:10000' ? { status: 429, body: {}, retryAfterSeconds: 5 } : undefined))); expect(b.diagnostics.some(d => d.code === 'RATE_LIMITED')).toBe(true); expect(b.coverageByDataset.permissions).not.toBe('COMPLETE'); expect(b.coverageByDataset.memberships).toBe('PARTIAL');
    const c = await run(fakeJiraDc(q => { if (q.dataset === 'groups') throw new Error('net'); return undefined; })); expect(c.coverageByDataset.groups).toBe('FAILED'); expect(c.facts.length).toBeGreaterThan(0); expect(c.coverageByDataset.memberships).not.toBe('COMPLETE');
    const d = await run(fakeJiraDc(q => (q.dataset === 'permissionSchemes' ? { status: 200, body: { permissionSchemes: [null, 1, { id: 10000, permissions: [{ holder: { type: 'alien', parameter: 'x' }, permission: 'BROWSE_PROJECTS' }, { holder: { type: 'group', parameter: 'g' }, permission: '../../etc' }, { holder: { type: 'group', parameter: 'g' }, permission: 'BROWSE_PROJECTS' }] }] } } : undefined)));
    expect(d.diagnostics.some(x => x.code === 'RECORDS_SKIPPED_MALFORMED')).toBe(true); expect(d.coverageByDataset.permissions).toBe('PARTIAL');
    const big = fakeJiraDc(q => (q.dataset === 'projects' ? { status: 200, body: Array.from({ length: 4000 }, (_, i) => ({ id: String(i), key: `K${i}`, name: 'x'.repeat(60) })) } : undefined)); expect((await run(big, {}, { maxPagesPerDataset: 3, maxRecordsPerDataset: 50, maxBodyBytes: 40_000 })).coverageByDataset.projects).not.toBe('COMPLETE');
    const lim = await run(fakeJiraDc(), { maxProjects: 1, maxGroups: 1 }); expect(lim.diagnostics.map(x => x.code)).toEqual(expect.arrayContaining(['PROJECT_LIMIT', 'MEMBERSHIP_LOOKUP_LIMIT']));
    const nf = await run(fakeJiraDc(q => (q.dataset === 'projects' ? { status: 404, body: {} } : undefined))); expect(nf.coverageByDataset.projects).toBe('FAILED'); expect(nf.coverageByDataset.projectSchemeMapping).not.toBe('COMPLETE');
  });
  it('requests are GET-only reads of fixed, encoded paths: a hostile project key or group name cannot change the path', async () => {
    const t = fakeJiraDc(q => (q.dataset === 'projects' ? { status: 200, body: [{ id: '1', key: '../admin', name: 'x' }, { id: '2', key: 'OK', name: 'ok' }] } : undefined)); await run(t);
    for (const c of t.calls) { expect(c.path.startsWith('/rest/api/2/')).toBe(true); expect(c.path).not.toMatch(/\.\.|\/\/|\?|#/); }
    expect((t as any).post).toBeUndefined();
  });
});

describe('the same neutral pipeline runs over two platforms with no engine change', () => {
  const pipeline = async (adapter: CollectionAdapter, t: any, scope: string, opts: any, job: string) => {
    const r = await adapter.collect({ transport: t, hmac, scope, nowUtc: NOW }); for (const f of r.facts) expect(validatePermissionFact(f).ok).toBe(true);
    const b = packFromResult(r, job, opts); if (!b.pack.ok) throw new Error(b.pack.errors.join()); process.env.FT_VERIFY_NO_MAIN = '1';
    const v = ((await import('../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; return { r, b, verdict: v(b.pack.value.zip) };
  };
  it('Jira Data Center and Confluence both flow collect -> facts -> access summary -> findings -> existing pack builder -> unchanged offline verifier', async () => {
    const dc = await pipeline(new JiraDataCenterAdapter(), fakeJiraDc(), SITE, JIRA_DC_BRIDGE_OPTS(SITE), 'job_dc_0001'); const cf = await pipeline(new ConfluenceAdapter(), fakeConfluence(), CSITE, CONFLUENCE_BRIDGE_OPTS(CSITE), 'job_cf_0002');
    for (const x of [dc, cf]) expect(x.verdict).toMatchObject({ ok: true, failures: [] });
    expect(dc.b.bridge.snapshotCore.accessGrants.findings.map((f: any) => f.id)).toContain('DIRECT_USER_GRANTS'); expect(dc.b.bridge.snapshotCore.accessGrants.projects.find((p: any) => p.name === 'People Ops').browse.anyone).toBe(true);
    expect(dc.b.bridge.coverage.permissionSchemes).toBe('UNKNOWN'); expect(dc.b.bridge.limitations.join(' ')).toMatch(/Jira-shaped/); expect(new Set(dc.r.facts.map(f => resourceKey(f.resource).split('|')[0]))).toEqual(new Set(['JIRA_DATA_CENTER']));
  });
  it('a tampered pack is rejected by the same verifier (negative control)', async () => {
    const dc = await pipeline(new JiraDataCenterAdapter(), fakeJiraDc(), SITE, JIRA_DC_BRIDGE_OPTS(SITE), 'job_dc_0003'); const z = Buffer.from(dc.b.pack.ok ? (dc.b.pack.value.zip as Uint8Array) : []); z[Math.floor(z.length / 2)] ^= 0xff;
    const v = ((await import('../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; let bad = false; try { bad = v(z).ok !== true; } catch { bad = true; } expect(bad).toBe(true);
  });
});

describe('boundary: nothing shipped changes', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('the Forge manifest holds no Data Center text and exactly the three read-only scopes; no scheduled trigger is added', () => {
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n'); expect(m).not.toMatch(/data.?center|jiraDc|jira-dc|datacenter/i);
    expect(m.slice(m.indexOf('scopes:')).split('\n').filter(l => /^\s+- (read|write|storage|manage|delete)/.test(l)).map(l => l.trim())).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
  it('no file outside src/domain/platform and tests imports the adapter; the adapter imports nothing but the neutral layer and carries no network, clock or random source', () => {
    const offenders = walk(join(root, 'src')).filter(p => /\.(ts|tsx|js|mjs)$/.test(p) && !p.includes('/src/domain/platform/') && /jiraDataCenter/i.test(readFileSync(p, 'utf8'))); expect(offenders).toEqual([]);
    const src = readFileSync(join(root, 'src/domain/platform/adapters/jiraDataCenter.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect([...src.matchAll(/from\s+'([^']+)'/g)].map(m => m[1]).sort()).toEqual(['../collect', '../contracts']); expect(src).not.toMatch(/fetch\(|XMLHttpRequest|Date\.now|new Date|Math\.random|process\.|require\(|@forge/);
  });
});
