/**
 * R77 corrected assumptions: each test pins one point where the 2026-12-09 verification against the official docs changed the adapters or fixtures.
 * Fixture status per field: docs/enterprise/XPLAT_VERIFIED_CONTRACTS_R77.md.
 */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AzureDevOpsAdapter, AZDO_CAPABILITIES } from '../../../src/domain/platform/adapters/azureDevOps';
import { ConfluenceAdapter, CONFLUENCE_CAPABILITIES } from '../../../src/domain/platform/adapters/confluence';
import { ORG, P1, GRP, USR, baseRouter, fakeAzdo, ok } from '../../support/platform/azdoFixtures.mts';
import { SITE, fakeConfluence } from '../../support/platform/confluenceFixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'cc-secret').update(m).digest('hex') };
const NOW = '2026-12-09T12:00:00.000Z';
const az = (t = fakeAzdo(), o = {}) => new AzureDevOpsAdapter(o).collect({ transport: t, hmac, scope: ORG, nowUtc: NOW });
const cf = (t = fakeConfluence()) => new ConfluenceAdapter().collect({ transport: t, hmac, scope: SITE, nowUtc: NOW });

describe('Azure DevOps corrections', () => {
  it('C1 services: core for projects/namespaces/ACLs, vssps for graph and identities, auditservice for the audit log', async () => {
    const t = fakeAzdo(); await az(t, { includeAudit: true, auditSinceUtc: '2026-12-01T00:00:00Z' });
    const svc = (re: RegExp) => new Set(t.calls.filter(c => re.test(c.dataset)).map(c => c.service));
    expect(svc(/^(projects|namespaces|acl:)/)).toEqual(new Set(['core'])); expect(svc(/^(groups|users|memberships:|identities:)/)).toEqual(new Set(['vssps'])); expect(svc(/^audit$/)).toEqual(new Set(['auditservice']));
  });
  it('C2 membership request uses direction=Down and depth=1 (the only documented depth)', async () => {
    const t = fakeAzdo(); await az(t); const m = t.calls.find(c => c.dataset.startsWith('memberships:'))!; expect(m.query).toMatchObject({ direction: 'Down', depth: 1 });
  });
  it('C3 audit: envelope is value.decoratedAuditLogEntries; +00:00 7-digit timestamps normalise; hasMore=false with a token present ends paging; skipAggregation requested', async () => {
    const t = fakeAzdo(); const r = await az(t, { includeAudit: true, auditSinceUtc: '2026-12-01T00:00:00Z' });
    const a = r.evidence.find(e => e.kind === 'AUDIT_EVENTS')!; expect(a.count).toBe(3);
    expect((a.payload as any[]).map(p => p.occurredAtUtc)).toEqual(['2026-12-02T09:15:42.146Z', '2026-12-03T10:00:00.000Z', '2026-12-04T10:00:00.000Z']);
    expect(t.calls.filter(c => c.dataset === 'audit').length).toBe(2); expect(t.calls.find(c => c.dataset === 'audit')!.query).toMatchObject({ skipAggregation: 'true' });
  });
  it('C3b audit: an unwrapped envelope and a non-UTC offset (never guessed) are handled', async () => {
    const t = fakeAzdo(q => (q.dataset === 'audit' ? ok({ decoratedAuditLogEntries: [{ id: 'x', actorUserId: 'u', timestamp: '2026-12-04T10:00:00+02:00', actionId: 'A.B' }, { id: 'y', actorUserId: 'u', timestamp: '2026-12-04T10:00:00Z', actionId: 'A.C' }], continuationToken: null, hasMore: false }) : undefined));
    const r = await az(t, { includeAudit: true, auditSinceUtc: '2026-12-01T00:00:00Z' }); expect(r.evidence.find(e => e.kind === 'AUDIT_EVENTS')!.count).toBe(1); expect(r.diagnostics.some(d => d.code === 'RECORDS_SKIPPED_MALFORMED')).toBe(true);
  });
  it('C4 identity kind comes from subjectDescriptor prefix or properties.SchemaClassName, never from a nonexistent isContainer', async () => {
    const t = fakeAzdo(q => { const r = q.dataset.startsWith('identities:') ? baseRouter(q) : undefined; if (!r) return undefined; const v = (r.body as any).value.map((x: any) => ({ ...x, isContainer: !x.isContainer })); return ok({ count: v.length, value: v }); });
    const r = await az(t); expect(new Set(r.facts.filter(f => f.subject.type === 'GROUP').map(f => (f.subject as any).group.id))).toEqual(new Set([GRP.contributors1, GRP.admins1, GRP.readers2]));
    expect(r.facts.filter(f => f.subject.type === 'PRINCIPAL').length).toBeGreaterThan(0);
  });
  it('C5 a Retry-After on an HTTP 200 (documented behaviour) is recorded as advice and the data is kept, coverage unchanged', async () => {
    const r = await az(fakeAzdo(q => (q.dataset === 'projects' ? ok(baseRouter(q)!.body, { retryAfterSeconds: 12 }) : undefined)));
    expect(r.diagnostics.find(d => d.code === 'RETRY_AFTER_ADVISED')!.detail).toBe('retry-after=12s'); expect(r.coverageByDataset.projects).toBe('COMPLETE'); expect(r.facts.length).toBeGreaterThan(0);
  });
  it('C5b the documented 429 body (TF400733) is never echoed', async () => {
    const r = await az(fakeAzdo(q => (q.dataset === 'projects' ? { status: 429, body: { message: 'TF400733: The request has been canceled: Request was blocked due to exceeding usage of resource Fake in namespace X.' }, retryAfterSeconds: 3 } : undefined)));
    expect(JSON.stringify(r).includes('TF400733')).toBe(false); expect(r.coverageByDataset.projects).toBe('FAILED');
  });
  it('C6 nested groups and unmatched member descriptors are detected and disclosed (coverage PARTIAL), not silently dropped', async () => {
    const nested = await az(fakeAzdo(q => (q.dataset === `memberships:${GRP.admins1}` ? ok({ count: 1, value: [{ containerDescriptor: GRP.admins1, memberDescriptor: GRP.contributors1 }] }) : undefined)));
    expect(nested.diagnostics.some(d => d.code === 'NESTED_GROUP_NOT_EXPANDED')).toBe(true); expect(nested.coverageByDataset.memberships).toBe('PARTIAL');
    const un = await az(fakeAzdo(q => (q.dataset === `memberships:${GRP.admins1}` ? ok({ count: 1, value: [{ containerDescriptor: GRP.admins1, memberDescriptor: Buffer.from('Microsoft.TeamFoundation').toString('base64') }] }) : undefined)));
    expect(un.diagnostics.some(d => d.code === 'MEMBER_DESCRIPTOR_UNMATCHED')).toBe(true); expect(un.coverageByDataset.memberships).toBe('PARTIAL');
    expect(USR.u1.length).toBeGreaterThan(0);
  });
  it('C7 the unverified project ACL token is a replaceable option', async () => {
    const t = fakeAzdo(); await az(t, { projectToken: (id: string) => `custom:${id}` }); expect(t.calls.find(c => c.dataset === `acl:Project:${P1}`)!.query).toMatchObject({ token: `custom:${P1}`, includeExtendedInfo: 'true' });
  });
  it('C8 capabilities carry the verified rate-limit and paging basis', () => {
    expect(AZDO_CAPABILITIES.rateLimit.basis).toBe('DOCUMENTED'); expect(AZDO_CAPABILITIES.rateLimit.model).toMatch(/200 TSTUs/); expect(AZDO_CAPABILITIES.pagination.basis).toBe('DOCUMENTED');
  });
});

describe('Confluence corrections', () => {
  it('K1 rate limiting is documented (points-based, Retry-After seconds); capabilities say so', () => {
    expect(CONFLUENCE_CAPABILITIES.rateLimit.basis).toBe('DOCUMENTED'); expect(CONFLUENCE_CAPABILITIES.rateLimit.model).toMatch(/65,000/);
  });
  it('K2 a 429 with Retry-After and a 200 carrying Retry-After advice are both recorded; advice keeps the data', async () => {
    const r = await cf(fakeConfluence(q => (q.dataset === 'groups' ? { status: 200, body: { results: [], start: 0, limit: 200, size: 0, _links: {} }, retryAfterSeconds: 2 } : undefined)));
    expect(r.diagnostics.some(d => d.code === 'RETRY_AFTER_ADVISED')).toBe(true); expect(r.coverageByDataset.groups).toBe('COMPLETE');
  });
  it('K3 verified shapes: space page with owner/alias/description objects and _links.base is accepted; the cursor in _links.next is followed exactly once per page', async () => {
    const t = fakeConfluence(); const r = await cf(t); expect(r.resources.filter(x => x.nativeKind === 'confluence.space').length).toBe(2);
    expect(t.calls.filter(c => c.dataset === 'spaces').map(c => c.continuation)).toEqual([null, '/wiki/api/v2/spaces?cursor=c2&limit=250']);
  });
  it('K4 group objects with usageType/managedBy/totalSize are accepted and labelled by name', async () => {
    const r = await cf(); expect(r.resources.filter(x => x.nativeKind === 'confluence.group').map(x => x.label).sort()).toEqual(['confluence-administrators', 'confluence-users']);
  });
});

describe('verification record', () => {
  const doc = readFileSync(join(__dirname, '../../../docs/enterprise/XPLAT_VERIFIED_CONTRACTS_R77.md'), 'utf8');
  it('records fetch date, URLs and per-claim status; names the scope that authorises space permission assignments', () => {
    expect(doc).toMatch(/2026-12-09/); expect(doc).toMatch(/https:\/\/developer\.atlassian\.com\/cloud\/confluence\/rest\/v2\/api-group-space-permissions\//); expect(doc).toMatch(/https:\/\/learn\.microsoft\.com\/en-us\/rest\/api\/azure\/devops\/audit\/audit-log\/query/);
    expect(doc).toMatch(/VERIFIED/); expect(doc).toMatch(/UNVERIFIED/); expect(doc).toMatch(/GET \/spaces\/\{id\}\/permissions[^\n]*read:space:confluence/);
  });
  it('the manifest variant in the architecture notes no longer lists read:space.permission:confluence as a required scope', () => {
    const notes = readFileSync(join(__dirname, '../../../docs/enterprise/XPLAT_ARCHITECTURE_NOTES_R77.md'), 'utf8'); expect(notes).not.toMatch(/^\+\s+- read:space\.permission:confluence/m); expect(notes).toMatch(/route:/);
  });
});
