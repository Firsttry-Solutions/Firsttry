import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const calls: { path: string; init: any }[] = []; let handler: (path: string, init: any) => any = () => resp(201, { key: 'OPS-5' });
const pathOf = (r: any): string => (typeof r === 'string' ? r : String(r?.value_ ?? r));
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: any) => { const path = pathOf(r); calls.push({ path, init }); const h = handler(path, init); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp must not be used'); } }, route: (s: TemplateStringsArray) => s.join(''), assumeTrustedRoute: (p: string) => p }));
import { forgeTaskWritePort, pathAllowed } from '../../../variants/write-create-task/forgeTaskPort';
import { TASK_SCOPES, approveTask, executeTask, proposeTask } from '../../../src/domain/enterprise/writes/createTask';
import { ctxOf, makeTaskDeps } from '../../support/r77/writeFakes.mts';

function resp(status: number, body: unknown = {}, headers: Record<string, string> = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => { if (body === '__THROW__') throw new Error('bad json'); return body; } }; }
const root = join(__dirname, '../../..'); const reset = () => { calls.length = 0; handler = () => resp(201, { key: 'OPS-5' }); };
const SPEC = { projectKey: 'OPS', issueTypeId: '10002', summary: 'Fix field', description: 'text', labels: ['firsttry', 'ft-aaaaaaaaaaaaaaaaaaaaaaaa'], findingRef: 'item:review:0001' };

describe('create-task variant adapter', () => {
  it('allowlist: exactly one POST path (create) and three GET shapes; every other path, verb target, key shape or query is refused before any request', async () => {
    reset(); expect(pathAllowed('POST', '/rest/api/3/issue')).toBe(true);
    for (const p of ['/rest/api/3/issue/OPS-1', '/rest/api/3/issue/OPS-1/transitions', '/rest/api/3/issue/OPS-1/remotelink', '/rest/api/3/issue/bulk', '/rest/api/3/issue?x=1', '/rest/api/3/project', '/rest/api/3/issue/OPS-1/comment']) expect(pathAllowed('POST', p), p).toBe(false);
    for (const p of ['/rest/api/3/issue/createmeta/OPS/issuetypes?maxResults=100', '/rest/api/3/search/jql?jql=labels%20%3D%20%22ft-0123456789abcdef01234567%22&maxResults=3&fields=summary', '/rest/api/3/issue/OPS-12?fields=summary,labels,project']) expect(pathAllowed('GET', p), p).toBe(true);
    for (const p of ['/rest/api/3/issue/OPS-12?fields=*all', '/rest/api/3/search/jql?jql=project%20%3D%20OPS&maxResults=3&fields=summary', '/rest/api/3/issue/ops-1?fields=summary,labels,project', '/rest/api/3/issue/OPS-1/../../x', '/rest/api/3/issue/createmeta/OPS/issuetypes?maxResults=1000']) expect(pathAllowed('GET', p), p).toBe(false);
    await expect(forgeTaskWritePort().readIssue('OPS-1/../x')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); await expect(forgeTaskWritePort().findByMarker('ft-x" OR project = SEC')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); expect(calls).toHaveLength(0);
  });
  it('create: POST as the user with exactly the approved fields; 201 + key OK; 403/404/400/409/422/429/5xx and a 201 without a key map as documented (unknown outcome stays an ERROR)', async () => {
    reset(); const p = forgeTaskWritePort(() => 0); expect(await p.createIssue(SPEC, 'ft-aaaaaaaaaaaaaaaaaaaaaaaa')).toEqual({ status: 'OK', value: { key: 'OPS-5' } });
    expect(calls[0].path).toBe('/rest/api/3/issue'); expect(calls[0].init.method).toBe('POST'); const body = JSON.parse(calls[0].init.body); expect(Object.keys(body)).toEqual(['fields']); expect(Object.keys(body.fields).sort()).toEqual(['description', 'issuetype', 'labels', 'project', 'summary']); expect(body.fields.labels).toEqual(SPEC.labels); expect(body.fields.description.type).toBe('doc');
    for (const [st, want] of [[403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [400, 'CONFLICT'], [409, 'CONFLICT'], [422, 'CONFLICT'], [500, 'ERROR']] as const) { handler = () => resp(st); expect((await p.createIssue(SPEC, 'm')).status, String(st)).toBe(want); }
    handler = () => resp(429, {}, { 'Retry-After': '12' }); expect(await p.createIssue(SPEC, 'm')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 12 }); handler = () => resp(201, '__THROW__'); expect(await p.createIssue(SPEC, 'm')).toEqual({ status: 'ERROR', transient: true });
    handler = () => new Error('socket hang up'); expect(await p.createIssue(SPEC, 'm')).toEqual({ status: 'ERROR', transient: true });
  });
  it('reads: target check from the project issue types, marker search keys, issue read-back; 404 on an issue read is "absent"', async () => {
    reset(); const p = forgeTaskWritePort(); handler = () => resp(200, { issueTypes: [{ id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Sub-task', subtask: true }] });
    expect(await p.checkTarget('OPS', '10002')).toEqual({ status: 'OK', value: { projectKey: 'OPS', issueTypeId: '10002', issueTypeName: 'Task', createAllowed: true } }); expect((await p.checkTarget('OPS', '10003') as any).value.createAllowed).toBe(false); expect((await p.checkTarget('OPS', '99999') as any).value.createAllowed).toBe(false);
    handler = () => resp(200, { issues: [{ key: 'OPS-9' }], isLast: true }); expect(await p.findByMarker('ft-0123456789abcdef01234567')).toEqual({ status: 'OK', value: ['OPS-9'] }); handler = () => resp(200, { issues: [{ key: 'OPS-9' }, { key: 'bad key' }], isLast: true }); expect(await p.findByMarker('ft-0123456789abcdef01234567')).toEqual({ status: 'ERROR', transient: true });
    handler = () => resp(200, { key: 'OPS-9', fields: { summary: 'S', labels: ['a'], project: { key: 'OPS' } } }); expect(await p.readIssue('OPS-9')).toEqual({ status: 'OK', value: { key: 'OPS-9', projectKey: 'OPS', summary: 'S', labels: ['a'] } }); handler = () => resp(404); expect(await p.readIssue('OPS-9')).toEqual({ status: 'OK', value: null });
  });
  it('through the real workflow with the adapter: a created issue is verified by the read-back; one POST only', async () => {
    reset(); const h = makeTaskDeps(); const issues = new Map<string, any>(); let n = 0;
    handler = (path, init) => { if (init?.method === 'POST') { const b = JSON.parse(init.body); const key = `OPS-${++n + 40}`; issues.set(key, { key, fields: { summary: b.fields.summary, labels: b.fields.labels, project: { key: b.fields.project.key } } }); return resp(201, { key }); }
      if (path.includes('/createmeta/')) return resp(200, { issueTypes: [{ id: '10002', name: 'Task' }] }); if (path.includes('/search/jql')) { const m = /ft-[0-9a-f]{24}/.exec(path)![0]; return resp(200, { issues: [...issues.values()].filter((i) => i.fields.labels.includes(m)).map((i) => ({ key: i.key })), isLast: true }); }
      const k = /issue\/([A-Z]+-\d+)/.exec(path)![1]; return issues.has(k) ? resp(200, issues.get(k)) : resp(404); };
    const deps = { ...h.deps, port: forgeTaskWritePort() }; const p = await proposeTask(deps, ctxOf(1), { projectKey: 'OPS', issueTypeId: '10002', summary: 'Fix field Cost centre', findingRef: 'item:review:0001' }); if (!p.ok) throw new Error(p.code);
    await approveTask(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash }); const r = await executeTask(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, actions: ['CREATE_TASK'], itemCount: 1 } });
    expect(r.ok && (r as any).view).toMatchObject({ state: 'COMPLETED', createdKey: 'OPS-41' }); expect(calls.filter((c) => c.init?.method === 'POST')).toHaveLength(1);
  });
  it('source: asUser only, exactly one POST, no PUT/PATCH/DELETE/asApp/fetch; lives outside src/', () => {
    const src = readFileSync(join(root, 'variants/write-create-task/forgeTaskPort.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(src).not.toMatch(/asApp|PUT|PATCH|DELETE|\bfetch\s*\(/); expect((src.match(/method: 'POST'/g) ?? []).length).toBe(1);
  });
  it('manifest variant: mainline plus exactly the scopes of TASK_SCOPES (write set and documented read set), no classic scope, mainline unchanged', () => {
    const scopesOf = (t: string): string[] => (t.match(/permissions:\n {2}scopes:\n((?: {4}- .+\n)+)/)?.[1].trim().split('\n').map((l) => l.trim().slice(2)) ?? []); const main = readFileSync(join(root, 'manifest.yml'), 'utf8'); const v = readFileSync(join(root, 'variants/write-create-task/manifest.write-create-task.variant.yml'), 'utf8');
    expect(scopesOf(main)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(scopesOf(v)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app', ...TASK_SCOPES.write, ...TASK_SCOPES.readForVerification]); expect(v).not.toMatch(/write:jira-work|manage:|delete:|external:/);
    expect(v.replace(/ {4}- (?:read|write):[a-z.-]+:jira\n/g, (m) => (/read:jira-/.test(m) ? m : ''))).toBe(main.replace(/ {4}- (?:read|write):[a-z.-]+:jira\n/g, (m) => (/read:jira-/.test(m) ? m : '')));
  });
});
