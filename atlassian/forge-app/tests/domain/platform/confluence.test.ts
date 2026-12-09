/** R77 Confluence prototype adapter over FAKE fixtures: same contracts, same hostile handling, same pack path. No network, manifest untouched. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfluenceAdapter, CONFLUENCE_CAPABILITIES } from '../../../src/domain/platform/adapters/confluence';
import { summariseAccess, validatePermissionFact, verifyEvidenceRecord } from '../../../src/domain/platform';
import { ACC, CSENTINELS, G, SITE, fakeConfluence } from '../../support/platform/confluenceFixtures.mts';
import { CONFLUENCE_BRIDGE_OPTS, packFromResult } from '../../support/platform/packFromBridge.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'cf-test-secret').update(m).digest('hex') };
const NOW = '2026-12-09T12:00:00.000Z';
const run = (t = fakeConfluence(), opts = {}, limits?: any) => new ConfluenceAdapter(opts).collect({ transport: t, hmac, scope: SITE, nowUtc: NOW, limits });

describe('Confluence adapter (fake fixtures)', () => {
  it('maps spaces, groups, roles and users; follows the cursor to the second space; facts validate; evidence verifies', async () => {
    const r = await run(); expect(r.resources.filter(x => x.nativeKind === 'confluence.space').map(x => x.label)).toEqual(['Engineering', 'People Ops']);
    for (const f of r.facts) expect(validatePermissionFact(f).ok).toBe(true);
    for (const e of r.evidence) expect(verifyEvidenceRecord(e)).toBe(true);
    const eng = r.resources.find(x => x.id === '196611')!;
    const s = summariseAccess(r.facts, eng, 'space.read'); expect(s.groups).toEqual(['confluence-users']); expect(s.roles).toEqual(['role-viewer']);
    expect(r.facts.some(f => f.subject.type === 'ROLE' && f.permission === 'space.read')).toBe(true);
    expect(r.facts.some(f => f.subject.type === 'PRINCIPAL' && f.permission === 'page.delete' && f.grantKind === 'DIRECT')).toBe(true);
  });
  it('is honest about what it does not read: overall coverage is never COMPLETE and says why', async () => {
    const r = await run(); expect(r.coverage).toBe('UNKNOWN'); expect(r.diagnostics.some(d => d.code === 'NOT_EVALUATED')).toBe(true);
    expect(r.evidence[0].coverageReason).toBe('PUBLIC_ACCESS_AND_PAGE_RESTRICTIONS_NOT_EVALUATED'); expect(CONFLUENCE_CAPABILITIES.writeSupported).toBe(false);
  });
  it('no names, e-mail addresses or raw account ids in the output; pseudonyms are platform-qualified', async () => {
    const blob = JSON.stringify(await run()); for (const s of [...CSENTINELS, ACC.casey, ACC.drew]) expect(blob.includes(s), s).toBe(false);
  });
  it('the same Atlassian account on Confluence and on Jira yields DIFFERENT pseudonyms (unlinkable by default; linking would need a privacy decision)', async () => {
    const { derivePlatformActor } = await import('../../../src/domain/platform');
    expect(derivePlatformActor('CONFLUENCE_CLOUD', SITE, ACC.casey, hmac).actor).not.toEqual(derivePlatformActor('JIRA_CLOUD', SITE, ACC.casey, hmac).actor);
  });
  it('a foreign or absolute next link is never followed (SSRF guard): PARTIAL with MALFORMED_CONTINUATION', async () => {
    for (const next of ['https://evil.example/wiki/api/v2/spaces?cursor=x', '//evil.example/x', '/not-wiki/x', 42]) {
      const t = fakeConfluence(q => (q.dataset === 'spaces' ? { status: 200, body: { results: [{ id: '1', name: 'S' }], _links: { next } } } : undefined));
      const r = await run(t); expect(r.diagnostics.some(d => d.code === 'MALFORMED_CONTINUATION'), String(next)).toBe(true); expect(r.coverageByDataset.spaces).toBe('PARTIAL');
      expect(t.calls.every(c => (c.continuation ?? '').startsWith('/wiki/') || c.continuation == null)).toBe(true);
    }
  });
  it('partial permissions: 403 on one space leaves PARTIAL, others kept; 429 stops and discloses; thrown transport error is contained', async () => {
    const a = await run(fakeConfluence(q => (q.dataset === 'perms:196612' ? { status: 403, body: {} } : undefined)));
    expect(a.coverageByDataset.permissions).toBe('PARTIAL'); expect(a.facts.some(f => f.resource.id === '196611')).toBe(true); expect(a.facts.some(f => f.resource.id === '196612')).toBe(false);
    const b = await run(fakeConfluence(q => (q.dataset === 'perms:196611' ? { status: 429, body: {}, retryAfterSeconds: 5 } : undefined)));
    expect(b.coverageByDataset.permissions).toBe('FAILED'); expect(b.diagnostics.some(d => d.code === 'RATE_LIMITED')).toBe(true);
    const c = await run(fakeConfluence(q => { if (q.dataset === 'groups') throw new Error('net'); return undefined; })); expect(c.coverageByDataset.groups).toBe('FAILED'); expect(c.facts.length).toBeGreaterThan(0);
  });
  it('malformed and oversized pages, bad principal types, hostile keys: skipped and disclosed, never COMPLETE', async () => {
    const bad = fakeConfluence(q => (q.dataset === 'perms:196611' ? { status: 200, body: { results: [null, 1, { principal: { type: 'alien', id: 'x' }, operation: { key: 'read', targetType: 'space' } }, { principal: { type: 'user', id: 'u' }, operation: { key: '../../etc', targetType: 'space' } }, { principal: { type: 'group' }, operation: {} }], _links: {} } } : undefined));
    const r = await run(bad); expect(r.diagnostics.some(d => d.code === 'RECORDS_SKIPPED_MALFORMED')).toBe(true); expect(r.coverageByDataset.permissions).toBe('PARTIAL');
    const big = fakeConfluence(q => (q.dataset === 'spaces' ? { status: 200, body: { results: Array.from({ length: 4000 }, (_, i) => ({ id: String(i), name: 'x'.repeat(60) })), _links: {} } } : undefined));
    const r2 = await run(big, {}, { maxPagesPerDataset: 3, maxRecordsPerDataset: 50, maxBodyBytes: 40_000 }); expect(r2.coverageByDataset.spaces).not.toBe('COMPLETE');
  });
  it('limits on spaces and membership lookups are disclosed', async () => {
    const r = await run(fakeConfluence(), { maxSpaces: 1, maxMembershipLookups: 1 }); expect(r.diagnostics.map(d => d.code)).toEqual(expect.arrayContaining(['SPACE_LIMIT', 'MEMBERSHIP_LOOKUP_LIMIT']));
  });
  it('flows through the pack bridge into the existing builder and verifier unchanged', async () => {
    const r = await run(); const b = packFromResult(r, 'job_cf_0001', CONFLUENCE_BRIDGE_OPTS(SITE)); if (!b.pack.ok) throw new Error(b.pack.errors.join());
    process.env.FT_VERIFY_NO_MAIN = '1'; const v = ((await import('../../../tools/verify_evidence_pack.mjs')) as any).verifyPack;
    expect(v(b.pack.value.zip)).toMatchObject({ ok: true, failures: [] }); expect(b.bridge.coverage.permissionSchemes).toBe('UNKNOWN');
  });
  it('the Forge manifest is untouched by this work (no Confluence scope or module present)', () => {
    const m = readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8'); expect(m).not.toMatch(/confluence/i);
  });
  void G;
});
