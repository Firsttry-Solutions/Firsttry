/** R77 Azure DevOps prototype adapter against FAKE fixtures: facts, evidence, privacy, coverage honesty and hostile responses. No network. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { AzureDevOpsAdapter, AZDO_CAPABILITIES } from '../../../src/domain/platform/adapters/azureDevOps';
import { summariseAccess, validatePermissionFact, verifyEvidenceRecord, type CollectionContext, type TransportResponse } from '../../../src/domain/platform';
import { ORG, P1, P2, SENTINELS, GRP, USR, fakeAzdo, ok } from '../../support/platform/azdoFixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'azdo-test-secret').update(m).digest('hex') };
const NOW = '2026-12-09T12:00:00.000Z';
const ctxOf = (transport: any, limits?: any): CollectionContext => ({ transport, hmac, scope: ORG, nowUtc: NOW, limits });
const run = (t = fakeAzdo(), opts = {}, limits?: any) => new AzureDevOpsAdapter(opts).collect(ctxOf(t, limits));

describe('Azure DevOps adapter: normal collection over fake fixtures', () => {
  it('produces validated, hash-verified facts and evidence with COMPLETE coverage', async () => {
    const r = await run();
    expect(r.coverage).toBe('COMPLETE'); expect(r.diagnostics).toEqual([]);
    expect(r.facts.length).toBeGreaterThan(10);
    for (const f of r.facts) expect(validatePermissionFact(f).ok).toBe(true);
    for (const e of r.evidence) expect(verifyEvidenceRecord(e)).toBe(true);
    expect(r.evidence.map(e => e.kind).sort()).toEqual(['MEMBERSHIPS', 'PERMISSION_FACTS', 'PRINCIPALS', 'RESOURCES']);
  });
  it('decodes bitmasks: group allow, user deny and inherited bits become separate facts', async () => {
    const r = await run(); const a = r.resources.find(x => x.nativeKind === 'azdo.project' && x.id === P1)!;
    const f = r.facts.filter(x => x.resource.id === P1);
    expect(f.some(x => x.subject.type === 'GROUP' && x.permission === 'Project.GENERIC_WRITE' && x.effect === 'ALLOW' && x.grantKind === 'GROUP')).toBe(true);
    expect(f.some(x => x.subject.type === 'PRINCIPAL' && x.permission === 'Project.DELETE' && x.effect === 'DENY' && x.grantKind === 'DIRECT')).toBe(true);
    expect(f.some(x => x.subject.type === 'PRINCIPAL' && x.permission === 'Project.GENERIC_WRITE' && x.grantKind === 'INHERITED')).toBe(true);
    const s = summariseAccess(r.facts, a, 'Project.GENERIC_READ');
    expect(s.groups).toEqual(['[Alpha]\\Contributors', '[Alpha]\\Project Administrators']); expect(s.directPrincipals).toBe(1); expect(s.anyone).toBe(false);
    expect(summariseAccess(r.facts, r.resources.find(x => x.id === P2)!, 'Project.DELETE').directPrincipals).toBe(1);
  });
  it('never emits names, e-mail addresses or raw descriptors; actors are platform-qualified pseudonyms', async () => {
    const r = await run(fakeAzdo(), { includeAudit: true, auditSinceUtc: '2026-12-01T00:00:00Z' }); const blob = JSON.stringify(r);
    for (const s of SENTINELS) expect(blob.includes(s), s).toBe(false);
    expect(blob.includes(USR.u1)).toBe(false); expect(blob.includes('00000000-0000-0000-0000-0000000000c1')).toBe(false);
    expect(r.principals.every(p => p.actor.platform === 'AZURE_DEVOPS' && p.actor.actor.kind === 'PSEUDONYM')).toBe(true);
    expect(r.principals.find(p => p.memberOf.length === 2)).toBeTruthy();
  });
  it('is deterministic: equal inputs give equal evidence hashes', async () => { expect((await run()).evidence.map(e => e.contentHash)).toEqual((await run()).evidence.map(e => e.contentHash)); });
  it('audit: paged by continuation, 7-digit timestamps normalised, malformed rows skipped and disclosed, 90-day window honoured', async () => {
    const r = await run(fakeAzdo(), { includeAudit: true, auditSinceUtc: '2026-12-01T00:00:00Z' }); const a = r.evidence.find(e => e.kind === 'AUDIT_EVENTS')!;
    expect(a.count).toBe(3); expect((a.payload as any[])[0].occurredAtUtc).toBe('2026-12-02T09:15:42.123Z'); expect((a.payload as any[]).every(p => p.detailsOmitted)).toBe(true);
    expect(a.coverage).toBe('PARTIAL'); expect(r.diagnostics.some(d => d.code === 'RECORDS_SKIPPED_MALFORMED')).toBe(true);
    const old = await run(fakeAzdo(), { includeAudit: true, auditSinceUtc: '2026-01-01T00:00:00Z' });
    expect(old.evidence.find(e => e.kind === 'AUDIT_EVENTS')!.coverageReason).toBe('AUDIT_RETENTION_WINDOW_90_DAYS');
    expect(AZDO_CAPABILITIES.auditLogRetentionDays).toBe(90); expect(AZDO_CAPABILITIES.writeSupported).toBe(false); expect(AZDO_CAPABILITIES.maturity).toBe('PROTOTYPE_FAKE_FIXTURES');
  });
  it('read-only: every request is a GET-style read of a documented read path (no write path exists in the port)', async () => {
    const t = fakeAzdo(); await run(t, { includeAudit: true }); expect(t.calls.length).toBeGreaterThan(8);
    for (const c of t.calls) expect(c.path.startsWith('/_apis/')).toBe(true);
  });
});

describe('Azure DevOps adapter: hostile and degraded responses never throw and never claim COMPLETE', () => {
  const faulty = (pred: (d: string) => TransportResponse | 'throw' | undefined) => fakeAzdo(req => { const x = pred(req.dataset); if (x === 'throw') throw new Error('boom'); return x; });
  it('projects 429: FAILED coverage, nothing else collected from them, retry-after recorded', async () => {
    const r = await run(faulty(d => (d === 'projects' ? { status: 429, body: {}, retryAfterSeconds: 30 } : undefined)));
    expect(r.coverageByDataset.projects).toBe('FAILED'); expect(r.coverage).not.toBe('COMPLETE'); expect(r.facts).toEqual([]);
    expect(r.diagnostics.find(d => d.code === 'RATE_LIMITED')!.detail).toBe('retry-after=30s');
  });
  it('rate limit midway through ACLs: PARTIAL, collection stops, facts so far kept', async () => {
    const r = await run(faulty(d => (d === `acl:Project:${P2}` ? { status: 429, body: {} } : undefined)));
    expect(r.coverageByDataset.acl).toBe('PARTIAL'); expect(r.facts.some(f => f.resource.id === P1)).toBe(true); expect(r.facts.some(f => f.resource.id === P2)).toBe(false);
  });
  it('403 on audit, thrown transport error on groups, 500 on users: each is FAILED for that dataset only', async () => {
    const r = await run(faulty(d => (d === 'audit' ? { status: 403, body: {} } : d === 'groups' ? 'throw' : d === 'users' ? { status: 500, body: {} } : undefined)), { includeAudit: true });
    expect(r.coverageByDataset.audit).toBe('FAILED'); expect(r.coverageByDataset.groups).toBe('FAILED'); expect(r.coverageByDataset.users).toBe('FAILED'); expect(r.coverageByDataset.projects).toBe('COMPLETE');
    expect(r.evidence.every(verifyEvidenceRecord)).toBe(true);
  });
  it('malformed pages (wrong shapes, null body, string body, array body) are FAILED not COMPLETE', async () => {
    for (const body of [null, 'x', [], { value: 'nope' }, { value: [null, 1, 'x'] }]) {
      const r = await run(faulty(d => (d === 'projects' ? { status: 200, body } : undefined)));
      expect(r.coverage, JSON.stringify(body)).not.toBe('COMPLETE');
    }
  });
  it('oversized page: stopped at the byte cap, PARTIAL or FAILED, never COMPLETE', async () => {
    const big = { value: Array.from({ length: 3000 }, (_, i) => ({ id: `${i}`.padStart(8, '0') + '-1111-4111-8111-111111111111', name: 'x'.repeat(40) })) };
    const r = await run(faulty(d => (d === 'projects' ? { status: 200, body: big } : undefined)), {}, { maxPagesPerDataset: 5, maxRecordsPerDataset: 100, maxBodyBytes: 50_000 });
    expect(r.coverageByDataset.projects).not.toBe('COMPLETE'); expect(r.diagnostics.some(d => d.code === 'PAGE_TOO_LARGE')).toBe(true);
  });
  it('record flood is truncated at the cap and disclosed', async () => {
    const flood = { value: Array.from({ length: 500 }, (_, i) => ({ id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, name: `p${i}` })) };
    const r = await run(faulty(d => (d === 'projects' ? { status: 200, body: flood } : d.startsWith('acl:') ? { status: 200, body: { value: [] } } : undefined)), {}, { maxPagesPerDataset: 5, maxRecordsPerDataset: 100, maxBodyBytes: 1_000_000 });
    expect(r.resources.filter(x => x.nativeKind === 'azdo.project').length).toBe(100); expect(r.diagnostics.some(d => d.code === 'RECORD_LIMIT_REACHED')).toBe(true);
  });
  it('endless continuation tokens end at the loop guard (PARTIAL)', async () => {
    const r = await run(faulty(d => (d === 'projects' ? { status: 200, body: { value: [{ id: P1, name: 'Alpha' }] }, next: 'same' } : undefined)));
    expect(r.diagnostics.some(d => d.code === 'CONTINUATION_LOOP')).toBe(true); expect(r.coverageByDataset.projects).toBe('PARTIAL');
  });
  it('partial permissions: identities endpoint denied -> principals still pseudonymised from the identity descriptor, coverage PARTIAL, groups NOT guessed', async () => {
    const r = await run(faulty(d => (d.startsWith('identities:') ? { status: 403, body: {} } : undefined)));
    expect(r.coverageByDataset.identities).toBe('PARTIAL'); expect(r.facts.length).toBeGreaterThan(0);
    expect(r.facts.every(f => f.subject.type === 'PRINCIPAL')).toBe(true); expect(r.diagnostics.some(d => d.code === 'IDENTITY_UNRESOLVED')).toBe(true);
    expect(JSON.stringify(r).includes('S-1-9-1000000001')).toBe(false);
  });
  it('hostile ACE values (negative, fractional, > 32 bit, string masks, prototype keys) are skipped and disclosed', async () => {
    const poisoned = { status: 200, body: { value: [{ token: 't', inheritPermissions: true, acesDictionary: JSON.parse('{"__proto__": {"allow": 1, "deny": 0}, "a": {"descriptor":"a","allow": -1, "deny": 0}, "b": {"descriptor":"b","allow": 1.5, "deny": 0}, "c": {"descriptor":"c","allow": 4294967296, "deny": 0}, "d": {"descriptor":"d","allow": "1", "deny": 0}}') }] } };
    const r = await run(faulty(d => (d === `acl:Project:${P1}` ? poisoned : undefined)));
    expect(r.diagnostics.filter(d => d.code === 'ACE_MALFORMED').length).toBeGreaterThanOrEqual(4); expect(r.coverageByDataset.acl).toBe('PARTIAL');
    expect(r.facts.every(f => f.resource.id !== P1)).toBe(true);
  });
  it('membership lookups are bounded and the cut is disclosed', async () => {
    const r = await run(fakeAzdo(), { maxMembershipLookups: 1 }); expect(r.coverageByDataset.memberships).toBe('PARTIAL'); expect(r.diagnostics.some(d => d.code === 'MEMBERSHIP_LOOKUP_LIMIT')).toBe(true);
  });
  it('unknown namespace requested: disclosed, not silently ignored', async () => {
    const r = await run(fakeAzdo(), { namespaces: ['Project', 'Does Not Exist'] }); expect(r.diagnostics.some(d => d.code === 'NAMESPACE_NOT_FOUND')).toBe(true); expect(r.coverageByDataset.namespaces).toBe('PARTIAL');
  });
  it('group subject ids come from graph descriptors (identity resolution), users never become groups', async () => {
    const r = await run(); const g = r.facts.filter(f => f.subject.type === 'GROUP').map(f => (f.subject as any).group.id);
    expect(new Set(g)).toEqual(new Set([GRP.contributors1, GRP.admins1, GRP.readers2]));
  });
  void ok;
});
