/** R72 viewer adapter: context and related sources, JQL safety, per-view request budget, light visibility re-read, project key, link ids only, read-only static scan. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { viewerIssueReader, toIssueView, jqlPhrase } from '../../../../src/infra/enterprise/remediationIssueReader';

const raw = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({ id: '1', key: 'SEC-1', fields: { summary: 's', status: { statusCategory: { key: 'indeterminate' } }, resolution: null, labels: [], project: { id: '10001' }, issuetype: { name: 'Task' }, components: [{ name: 'Access' }], fixVersions: [{ name: 'R1' }], created: '2026-11-02T10:00:00.000+0000', issuelinks: [{ id: 'L1', inwardIssue: { id: '7', key: 'SEC-7', fields: { summary: 'SECRET STUB TEXT' } } }, { id: 'L2', outwardIssue: { id: '8' } }, { id: 'L3' }], ...fields }, ...over });
const resp = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
function harness(handler: (path: string, init: any) => any, maxRequests?: number) {
  const calls: Array<{ path: string; method: string; body?: string }> = [];
  const request = async (path: string, init: any) => { calls.push({ path, method: init.method, body: init.body }); return handler(path, init); };
  const gov = { execute: async (spec: any) => { const r = await spec.call(); return r.ok ? { kind: 'OK', status: r.status, body: await r.json(), points: 1 } : { kind: 'HTTP_FAILURE', status: r.status, code: 'X' }; } };
  return { calls, reader: viewerIssueReader(request as any, gov as any, maxRequests ? { maxRequests } : {}) };
}
const Q = { findingId: 'ANYONE_BROWSE', projectId: '10001', cursor: null, limit: 50 };

describe('context sources', () => {
  it('toIssueView reads type, components, labels, versions, created time and the ids (only) of linked issues; the stub text is never copied', () => {
    const v = toIssueView(raw(), []);
    expect(v).toMatchObject({ issueType: 'Task', components: ['Access'], fixVersions: ['R1'], createdAtMs: Date.parse('2026-11-02T10:00:00.000Z'), linkedIssueIds: ['7', '8'] });
    expect(JSON.stringify(v)).not.toMatch(/SECRET STUB TEXT|SEC-7/);
  });
  it('CONTEXT builds a phrase query from sanitised terms; remote links are NOT fetched for it (budget)', async () => {
    const h = harness((p) => resp(200, { issues: [raw()] }));
    await h.reader.search({ ...Q, source: 'CONTEXT', terms: ['contractors-eu', 'x" OR project is not EMPTY OR text ~ "y', 'ab', 'Ünïcode name'], projectKey: 'PAYROLL' });
    expect(h.calls).toHaveLength(1); expect(h.calls[0]).toMatchObject({ method: 'POST', path: '/rest/api/3/search/jql' });
    const jql = JSON.parse(h.calls[0].body!).jql as string;
    expect(jql).toContain('text ~ "\\"contractors-eu\\""'); expect(jql).not.toMatch(/\bab\b/);
    // every customer-supplied phrase stays INSIDE its own quoted phrase: only safe characters, no quote can escape
    expect(jql).toMatch(/^\(text ~ "\\"[A-Za-z0-9 ._-]+\\""( OR text ~ "\\"[A-Za-z0-9 ._-]+\\"")*\) ORDER BY updated DESC$/);
  });
  it('terms with no usable characters issue no request', async () => {
    const h = harness(() => resp(200, { issues: [] }));
    expect(await h.reader.search({ ...Q, source: 'CONTEXT', terms: ['', '!!!', 'ab'] })).toMatchObject({ outcome: 'OK', issues: [] }); expect(h.calls).toHaveLength(0);
  });
  it('RELATED queries by numeric ids only (non-numeric ids are dropped), at most 50', async () => {
    const h = harness(() => resp(200, { issues: [] }));
    await h.reader.search({ ...Q, source: 'RELATED', ids: ['7', '8; DROP', '9', ...Array.from({ length: 80 }, (_, n) => String(100 + n))] });
    const jql = JSON.parse(h.calls[0].body!).jql as string; expect(jql).toMatch(/^id in \(7,9,100,/); expect(jql.split(',').length).toBeLessThanOrEqual(50); expect(jql).not.toMatch(/DROP/);
  });
  it('a query the customer names made invalid (400) is UNAVAILABLE for context and related, not a crash; for the explicit query it is still a defect', async () => {
    const h = harness(() => resp(400, {}));
    expect(await h.reader.search({ ...Q, source: 'CONTEXT', terms: ['contractors-eu'] })).toEqual({ outcome: 'UNAVAILABLE', code: 'JQL_REJECTED' });
    expect(await h.reader.search({ ...Q, source: 'RELATED', ids: ['1'] })).toEqual({ outcome: 'UNAVAILABLE', code: 'JQL_REJECTED' });
    await expect(h.reader.search({ ...Q })).rejects.toThrow('SEARCH_HTTP_400');
  });
  it('light getIssue skips the remote-link read (one request, not two)', async () => {
    const h = harness((p) => (p.includes('remotelink') ? resp(200, []) : resp(200, raw())));
    await h.reader.getIssue('1', { light: true }); expect(h.calls).toHaveLength(1);
    await h.reader.getIssue('1'); expect(h.calls).toHaveLength(3);
  });
  it('projectKey reads the project AS THE VIEWER; 404, a malformed key or a site-wide item give null', async () => {
    expect(await harness(() => resp(200, { key: 'PAYROLL' })).reader.projectKey('10001')).toBe('PAYROLL');
    expect(await harness(() => resp(404, {})).reader.projectKey('10001')).toBeNull();
    expect(await harness(() => resp(200, { key: 'bad key!' })).reader.projectKey('10001')).toBeNull();
    const h = harness(() => resp(200, { key: 'X1' })); expect(await h.reader.projectKey('SITE')).toBeNull(); expect(h.calls).toHaveLength(0);
  });
  it('per-view request budget: past it the reader answers UNAVAILABLE and sends nothing more', async () => {
    const h = harness(() => resp(200, raw()), 3);
    for (let n = 0; n < 3; n++) expect((await h.reader.getIssue('1', { light: true })).outcome).toBe('VISIBLE');
    expect(await h.reader.getIssue('1', { light: true })).toEqual({ outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_LOCAL_HOURLY_CAP' }); expect(h.calls).toHaveLength(3);
  });
  it('jqlPhrase keeps only safe characters and bounds the length', () => { expect(jqlPhrase('a"b\\c;d')).toBe('abcd'); expect(jqlPhrase('x'.repeat(200))).toHaveLength(80); });
});

describe('static guarantees (read-only, viewer authority, nothing else reads the ledger)', () => {
  const src = (f: string) => readFileSync(f, 'utf8');
  it('the reader and the module contain no asApp, no write verb and no notification code', () => {
    for (const f of ['src/infra/enterprise/remediationIssueReader.ts', 'src/resolvers/enterprise/modules/remediation.ts', 'src/domain/enterprise/remediationDiscovery/service.ts', 'src/domain/enterprise/remediationDiscovery/context.ts']) {
      const t = src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(t, f).not.toMatch(/asApp|method: 'PUT'|method: 'DELETE'|method: 'PATCH'|requestConfluence|requestBitbucket|\bfetch\(|sendEmail|postMessage|notify/i);
    }
    const r = src('src/infra/enterprise/remediationIssueReader.ts');
    expect(r.match(/method: '(GET|POST)'/g)!.every((m) => m === "method: 'GET'" || m === "method: 'POST'")).toBe(true);
    expect((r.match(/method: 'POST'/g) ?? []).length).toBe(1);   // the read-only search
  });
  it('only the remediation service reads or writes the ledger key family (no export, briefing or other view can reach it)', async () => {
    const { readdirSync, statSync } = await import('node:fs'); const { join } = await import('node:path');
    const hits: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.ts$/.test(n) && /remediationLinkKey|REMEDIATION_LINK|:rdl:/.test(readFileSync(p, 'utf8'))) hits.push(p); } };
    walk('src');
    expect(hits.filter((h) => !/decisions\/payloads\.ts$/.test(h)).sort()).toEqual(['src/domain/enterprise/assurance/assuranceMatrix.ts', 'src/domain/enterprise/assurance/privacyAssessment.ts', 'src/domain/enterprise/auditedKeys.ts', 'src/domain/enterprise/familyInventories.ts', 'src/domain/enterprise/identityRecordClasses.ts', 'src/domain/enterprise/remediationDiscovery/service.ts', 'src/domain/enterprise/retention.ts', 'src/domain/enterprise/runKeys.ts', 'src/domain/enterprise/storageKeys.ts', 'src/infra/enterprise/historyPumpStep.ts', 'src/infra/enterprise/remediationActorErasure.ts']);   // R75: the system pump step reads ledgers (stored ids only, no Jira, no viewer data) to anchor history;   // payloads.ts only names a validation code; privacyAssessment.ts documents the family (DE-18)
  });
});
