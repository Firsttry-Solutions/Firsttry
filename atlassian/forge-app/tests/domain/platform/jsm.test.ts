/** WS6 (XP22 rank 1) JSM fixtures + PortalExposure contract tests. FAKE fixtures only; no network; no platform support claimed. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { JsmAdapter, JSM_CAPABILITIES, evaluateDeskExposure } from '../../../src/domain/platform/adapters/jsm';
import { summariseAccess, validatePermissionFact, verifyEvidenceRecord, type CollectionContext } from '../../../src/domain/platform';
import { SCOPE, SENTINELS, fakeJsm, ok } from '../../support/platform/jsmFixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'jsm-test-secret').update(m).digest('hex') };
const ctx = (transport: any, limits?: any): CollectionContext => ({ transport, hmac, scope: SCOPE, nowUtc: '2026-12-10T12:00:00.000Z', limits });
const run = (t = fakeJsm(), o = {}, limits?: any) => new JsmAdapter(o).collectExposure(ctx(t, limits));

describe('JSM adapter + PortalExposure over fake fixtures', () => {
  it('collects desks (two pages), request types and organisations; evidence is hash-verified; coverage is never COMPLETE', async () => {
    const { result, exposure, site } = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC', '2': 'OPEN', '3': 'CLOSED' } });
    expect(exposure.map((e) => e.desk.id)).toEqual(['1', '2', '3']);
    expect(exposure.map((e) => e.requestTypeCount)).toEqual([2, 1, 0]);
    expect(site.organizationCount).toBe(2); expect(site.organizationsScimManaged).toBe(1);
    for (const e of result.evidence) expect(verifyEvidenceRecord(e)).toBe(true);
    for (const f of result.facts) expect(validatePermissionFact(f).ok).toBe(true);
    expect(result.coverage).not.toBe('COMPLETE'); expect(result.diagnostics.some((d) => d.code === 'NOT_COLLECTED_BY_REST')).toBe(true);
    expect(JSM_CAPABILITIES.writeSupported).toBe(false); expect(JSM_CAPABILITIES.maturity).toBe('PROTOTYPE_FAKE_FIXTURES');
  });
  it('policy: PUBLIC -> HIGH (+ exposed request types), OPEN -> MEDIUM, CLOSED -> INFO, missing/invalid setting -> UNKNOWN (never assumed safe)', async () => {
    const { exposure, result } = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC', '2': 'OPEN', '3': 'CLOSED' } });
    const codes = (id: string) => exposure.find((e) => e.desk.id === id)!.findings.map((f) => `${f.severity}:${f.code}`);
    expect(codes('1')).toEqual(['HIGH:PORTAL_PUBLIC_SIGNUP', 'HIGH:PUBLIC_PORTAL_EXPOSES_REQUEST_TYPES']);
    expect(codes('2')).toEqual(['MEDIUM:PORTAL_OPEN_ACCESS']); expect(codes('3')).toEqual(['INFO:PORTAL_CLOSED']);
    const d1 = result.resources.find((r) => r.id === '1')!;
    expect(summariseAccess(result.facts, d1, 'portal.create_request').anyone).toBe(true);
    expect(summariseAccess(result.facts, result.resources.find((r) => r.id === '2')!, 'portal.create_request')).toMatchObject({ anyone: false, anyAuthenticated: true });
    expect(summariseAccess(result.facts, result.resources.find((r) => r.id === '3')!, 'portal.create_request')).toMatchObject({ anyone: false, anyAuthenticated: false });
    const none = await run(fakeJsm(), { readerIsAdmin: true });
    expect(none.exposure.every((e) => e.access === 'UNKNOWN' && e.findings.some((f) => f.code === 'PORTAL_ACCESS_SETTING_UNKNOWN'))).toBe(true); expect(none.result.facts).toEqual([]);
    const weird = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'public', '2': '__proto__', '3': 5 as any } });
    expect(weird.exposure.every((e) => e.access === 'UNKNOWN')).toBe(true); expect(weird.result.diagnostics.filter((d) => d.code === 'ACCESS_SETTING_VALUE_UNRECOGNISED').length).toBe(3);
  });
  it('a non-admin or unknown reader never yields a complete request-type list (hidden types are not returned by the API)', async () => {
    for (const readerIsAdmin of [false, null, undefined]) { const r = await run(fakeJsm(), { readerIsAdmin, accessSettings: { '1': 'CLOSED' } }); expect(r.exposure.every((e) => e.requestTypeCoverage === 'UNKNOWN')).toBe(true); expect(r.exposure[0].findings.some((f) => f.code === 'REQUEST_TYPE_LIST_NOT_COMPLETE')).toBe(true); }
    expect(evaluateDeskExposure('9', 'CLOSED', 3, 'COMPLETE').some((f) => f.code === 'REQUEST_TYPE_LIST_NOT_COMPLETE')).toBe(false);
  });
  it('groupIds are display categories, never an access restriction: request types with and without groups produce identical findings', async () => {
    const t = fakeJsm((q) => (q.dataset === 'requesttypes:1' ? ok({ size: 1, start: 0, limit: 50, isLastPage: true, values: [{ id: '11', name: 'x', groupIds: [] }] }) : undefined));
    const a = await run(t, { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC' } }); const b = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC' } });
    expect(a.exposure[0].findings.map((f) => f.code)).toEqual(b.exposure[0].findings.map((f) => f.code));
  });
  it('organisation exposure: site-wide, sharing setting disclosed as unreadable', async () => {
    const { site } = await run(fakeJsm(), { readerIsAdmin: true });
    expect(site.findings.map((f) => f.code)).toEqual(['ORGANIZATION_SHARING_SETTING_NOT_READABLE', 'ORGANIZATIONS_SITE_WIDE']);
  });
  it('privacy: no customer e-mail, name or free text from descriptions/help text reaches the output; request-type description and helpText are never copied', async () => {
    const { result, exposure, site } = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC' } }); const blob = JSON.stringify({ result, exposure, site });
    for (const s of SENTINELS) expect(blob.includes(s), s).toBe(false);
  });
  it('read-only: only the three documented GET paths are requested; a foreign _links.next is never followed', async () => {
    const t = fakeJsm(); await run(t, { readerIsAdmin: true });
    for (const c of t.calls) expect(/^\/rest\/servicedeskapi\/(servicedesk(\/[A-Za-z0-9_-]+\/requesttype)?|organization)$/.test(c.path), c.path).toBe(true);
    expect(JSON.stringify(t.calls).includes('evil.invalid')).toBe(false);
  });
  it('hostile: malformed records are skipped and disclosed; lying pagination, throttling, denial and floods degrade coverage and never throw', async () => {
    const m = await run(fakeJsm((q) => (q.dataset === 'servicedesks' ? ok({ start: 0, size: 3, limit: 50, isLastPage: true, values: [{ id: '1', projectName: 'ok' }, { id: { $ne: 1 } }, null, 'x', { projectName: 'no id' }] }) : undefined)), { readerIsAdmin: true });
    expect(m.exposure.length).toBe(1); expect(m.result.diagnostics.some((d) => d.code === 'RECORDS_SKIPPED_MALFORMED')).toBe(true); expect(m.result.coverageByDataset.servicedesks).toBe('PARTIAL');
    const lie = await run(fakeJsm((q) => (q.dataset === 'servicedesks' ? ok({ start: 0, size: 1, limit: 1, isLastPage: false, values: [{ id: '1' }] }, {}) : undefined)), { readerIsAdmin: true }); // same continuation forever
    expect(lie.result.diagnostics.some((d) => d.code === 'CONTINUATION_LOOP')).toBe(true);
    const noFlag = await run(fakeJsm((q) => (q.dataset === 'servicedesks' ? ok({ values: [{ id: '1' }] }) : undefined)), { readerIsAdmin: true });
    expect(noFlag.result.diagnostics.some((d) => d.code === 'MALFORMED_CONTINUATION')).toBe(true); expect(noFlag.result.coverageByDataset.servicedesks).not.toBe('COMPLETE');
    const thr = await run(fakeJsm((q) => (q.dataset === 'requesttypes:1' ? { status: 429, body: {}, retryAfterSeconds: 30 } : undefined)), { readerIsAdmin: true });
    expect(thr.result.diagnostics.some((d) => d.code === 'RATE_LIMITED')).toBe(true); expect(thr.exposure.length).toBe(1); expect(thr.result.coverageByDataset.requesttypes).not.toBe('COMPLETE');
    const denied = await run(fakeJsm((q) => (q.dataset === 'organizations' ? { status: 403, body: {} } : undefined)), { readerIsAdmin: true });
    expect(denied.site.organizationCount).toBeNull(); expect(denied.result.coverageByDataset.organizations).toBe('FAILED');
    const boom = await run({ async get() { throw new Error('secret-token-123'); } } as any, {});
    expect(boom.exposure).toEqual([]); expect(JSON.stringify(boom).includes('secret-token-123')).toBe(false); expect(boom.result.coverage).toBe('FAILED');
    const flood = await run(fakeJsm(), { readerIsAdmin: true }, { maxPagesPerDataset: 1, maxRecordsPerDataset: 1, maxBodyBytes: 1_000_000 });
    expect(flood.result.coverage).not.toBe('COMPLETE');
    const cap = await run(fakeJsm(), { readerIsAdmin: true, maxDesks: 1 }); expect(cap.exposure.length).toBe(1); expect(cap.result.diagnostics.some((d) => d.code === 'DESK_LIMIT')).toBe(true);
  });
  it('is deterministic', async () => { const a = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC' } }), b = await run(fakeJsm(), { readerIsAdmin: true, accessSettings: { '1': 'PUBLIC' } }); expect(a.result.evidence.map((e) => e.contentHash)).toEqual(b.result.evidence.map((e) => e.contentHash)); });
});
