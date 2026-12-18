/** R71 viewer issue adapter: read-only calls, markers, 404 mapping, quota mapping, malformed bodies throw. */
import { describe, it, expect } from 'vitest';
import { viewerIssueReader, toIssueView } from '../../../../src/infra/enterprise/remediationIssueReader';

const raw = (over: Record<string, unknown> = {}) => ({ id: '1', key: 'SEC-1', properties: { 'firsttry.finding': { findingId: 'F1', evidenceHash: 'c'.repeat(64) } },
  fields: { summary: 's', status: { statusCategory: { key: 'done' } }, resolution: { name: 'Done' }, labels: ['ft-finding-F2', 'x'], project: { id: '10001' } }, ...over });
const resp = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
const harness = (handler: (path: string, init: any) => any, outcome?: (path: string) => any) => {
  const calls: Array<{ path: string; method: string }> = [];
  const request = async (path: string, init: any) => { calls.push({ path, method: init.method }); return handler(path, init); };
  const gov = { execute: async (spec: any) => { const r = await spec.call(); return outcome?.(spec.endpoint) ?? (r.ok ? { kind: 'OK', status: r.status, body: await r.json(), points: 1 } : { kind: 'HTTP_FAILURE', status: r.status, code: 'X' }); } };
  return { calls, reader: viewerIssueReader(request as any, gov as any) };
};

describe('viewerIssueReader', () => {
  it('maps property, label and remote-link markers, status category and resolution; stamps VIEWER', () => {
    const v = toIssueView(raw(), [{ globalId: 'firsttry:finding:F3' }, { globalId: 'other' }]);
    expect(v).toMatchObject({ authority: 'VIEWER', statusCategory: 'DONE', resolved: true });
    expect(v.markers.map(m => `${m.source}:${m.findingId}`).sort()).toEqual(['LABEL:F2', 'PROPERTY:F1', 'REMOTE_LINK:F3']);
  });
  it('only GET and the read-only search POST are ever issued', async () => {
    const h = harness((p) => (p.includes('search/jql') ? resp(200, { issues: [raw()], nextPageToken: 'n1' }) : p.includes('remotelink') ? resp(200, []) : resp(200, raw())));
    const r = await h.reader.search({ findingId: 'F1', projectId: '10001', terms: [], cursor: null, limit: 50 });
    expect(r).toMatchObject({ outcome: 'OK', nextCursor: 'n1' });
    await h.reader.getIssue('1');
    expect(h.calls.every(c => c.method === 'GET' || (c.method === 'POST' && c.path === '/rest/api/3/search/jql'))).toBe(true);
  });
  it('404 and 403 on read mean NOT_VISIBLE_OR_GONE (deleted and invisible are not distinguished)', async () => {
    for (const s of [404, 403]) expect(await harness(() => resp(s, {})).reader.getIssue('1')).toEqual({ outcome: 'NOT_VISIBLE_OR_GONE' });
  });
  it('quota waits and 5xx are UNAVAILABLE, never a verdict; other 4xx and malformed bodies throw', async () => {
    expect(await harness(() => resp(200, {}), () => ({ kind: 'WAIT_QUOTA', reason: 'TENANT_QUOTA', resumeAfterMs: 1 })).reader.getIssue('1')).toMatchObject({ outcome: 'UNAVAILABLE' });
    expect(await harness(() => resp(503, {})).reader.getIssue('1')).toMatchObject({ outcome: 'UNAVAILABLE', code: 'HTTP_503' });
    await expect(harness(() => resp(400, {})).reader.getIssue('1')).rejects.toThrow('ISSUE_HTTP_400');
    await expect(harness(() => resp(200, { nope: 1 })).reader.search({ findingId: 'F1', projectId: '1', terms: [], cursor: null, limit: 5 })).rejects.toThrow('SEARCH_BODY_MALFORMED');
  });
  it('JQL escapes the finding id', async () => {
    const h = harness(() => resp(200, { issues: [] })); let body = '';
    const reader = viewerIssueReader(async (p: string, i: any) => { body = i.body ?? body; return resp(200, { issues: [] }) as any; }, { execute: async (s: any) => ({ kind: 'OK', status: 200, body: await (await s.call()).json(), points: 1 }) } as any);
    await reader.search({ findingId: 'a"b\\c', projectId: '1', terms: [], cursor: null, limit: 5 }); void h;
    expect(JSON.parse(body).jql).toContain('a\\"b\\\\c');
  });
});
