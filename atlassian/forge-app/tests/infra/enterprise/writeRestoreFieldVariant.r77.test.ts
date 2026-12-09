import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const calls: { path: string; init: any }[] = []; let handler: (path: string, init: any) => any = () => resp(204);
const pathOf = (r: any): string => (typeof r === 'string' ? r : String(r?.value_ ?? r));
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: any) => { const path = pathOf(r); calls.push({ path, init }); const h = handler(path, init); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp must not be used'); } }, route: (s: TemplateStringsArray) => s.join(''), assumeTrustedRoute: (p: string) => p }));
import { forgeRestoreFieldWritePort, pathAllowed } from '../../../variants/write-restore-field/forgeRestoreFieldPort';
import { proposeRestore, approveRestore, executeRestore } from '../../../src/domain/enterprise/writes/restoreField';
import { ctxOf, makeDeps } from '../../support/r77/writeFakes';

function resp(status: number, body: unknown = {}, headers: Record<string, string> = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => body }; }
const root = join(__dirname, '../../..'); const reset = () => { calls.length = 0; handler = () => resp(204); };

describe('variant Forge adapter: the only write it can express is the documented restore, as the invoking administrator', () => {
  it('allowlist: exactly one POST path and two GET shapes; everything else is refused before any request', async () => {
    reset(); expect(pathAllowed('POST', '/rest/api/3/field/customfield_10001/restore')).toBe(true);
    for (const p of ['/rest/api/3/field/customfield_10001/trash', '/rest/api/3/field/customfield_10001', '/rest/api/3/field/customfield_1/restore/../trash', '/rest/api/3/field/summary/restore', '/rest/api/3/issue', '/rest/api/3/group/user', '/rest/api/3/permissionscheme/1/permission', '/rest/api/3/field/customfield_1/restore?x=1']) expect(pathAllowed('POST', p), p).toBe(false);
    expect(pathAllowed('GET', '/rest/api/3/field/search/trashed?id=customfield_10001&maxResults=1')).toBe(true); expect(pathAllowed('GET', '/rest/api/3/field/search?id=customfield_10001&maxResults=1')).toBe(true);
    expect(pathAllowed('GET', '/rest/api/3/field/search?query=x')).toBe(false); expect(pathAllowed('GET', '/rest/api/3/field/customfield_10001/restore')).toBe(false);
    await expect(forgeRestoreFieldWritePort().restoreField('customfield_1/../../issue', 'ik_x')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); await expect(forgeRestoreFieldWritePort().readField('x')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); expect(calls).toHaveLength(0);
  });
  it('restore: POST as the user with no body; status mapping 204/403/401/404/409/429/5xx and thrown errors (ambiguous)', async () => {
    reset(); const p = forgeRestoreFieldWritePort(() => Date.parse('2026-12-09T10:00:00Z'));
    expect(await p.restoreField('customfield_10001', 'ik_1')).toEqual({ status: 'OK', value: null }); expect(calls[0].path).toBe('/rest/api/3/field/customfield_10001/restore'); expect(calls[0].init).toEqual({ method: 'POST', headers: { Accept: 'application/json' } });
    for (const [st, want] of [[403, 'FORBIDDEN'], [401, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'CONFLICT'], [500, 'ERROR'], [503, 'ERROR']] as const) { handler = () => resp(st); expect((await p.restoreField('customfield_10001', 'ik_1')).status, String(st)).toBe(want); }
    handler = () => resp(429, {}, { 'Retry-After': '17' }); expect(await p.restoreField('customfield_10001', 'ik_1')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 17 });
    handler = () => resp(429, {}, { 'Retry-After': '0x10' }); expect(await p.restoreField('customfield_10001', 'ik_1')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: null });
    handler = () => new Error('socket hang up'); expect(await p.restoreField('customfield_10001', 'ik_1')).toEqual({ status: 'ERROR', transient: true });
  });
  it('read: trashed list first, then the active list; only the id and name are used; absent when neither lists it; errors classified', async () => {
    reset(); const p = forgeRestoreFieldWritePort();
    handler = () => resp(200, { values: [{ id: 'customfield_10001', name: 'Cost centre', lastUsed: { by: { accountId: 'x' } } }] }); expect(await p.readField('customfield_10001')).toEqual({ status: 'OK', value: { state: 'TRASHED', name: 'Cost centre' } });
    calls.length = 0; handler = (path) => (path.includes('/trashed') ? resp(200, { values: [] }) : resp(200, { values: [{ id: 'customfield_10001', name: 'Cost centre' }] })); expect(await p.readField('customfield_10001')).toEqual({ status: 'OK', value: { state: 'ACTIVE', name: 'Cost centre' } });
    expect(calls.map((c) => c.path)).toEqual(['/rest/api/3/field/search/trashed?id=customfield_10001&maxResults=1', '/rest/api/3/field/search?id=customfield_10001&maxResults=1']); expect(calls.every((c) => c.init.method === undefined)).toBe(true);
    handler = () => resp(200, { values: [] }); expect(await p.readField('customfield_10009')).toEqual({ status: 'OK', value: { state: 'ABSENT', name: '' } });
    handler = () => resp(403); expect((await p.readField('customfield_10009')).status).toBe('FORBIDDEN'); handler = () => resp(429, {}, { 'Retry-After': '5' }); expect(await p.readField('customfield_10009')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 5 });
  });
  it('through the real workflow with the adapter: a 204 that changed nothing is a FAILURE (read-back decides); a 204 that restored the field is verified', async () => {
    for (const effective of [false, true]) {
      reset(); const h = makeDeps({ ids: [] }); let trashed = true; const restores: string[] = [];
      handler = (path, init) => { if (init?.method === 'POST') { restores.push(path); if (effective) trashed = false; return resp(204); } return path.includes('/trashed') ? resp(200, { values: trashed ? [{ id: 'customfield_10001', name: 'Cost centre' }] : [] }) : resp(200, { values: trashed ? [] : [{ id: 'customfield_10001', name: 'Cost centre' }] }); };
      const deps = { ...h.deps, port: forgeRestoreFieldWritePort() };
      const p = await proposeRestore(deps, ctxOf(1), { fieldIds: ['customfield_10001'] }); expect(p.ok).toBe(true); if (!p.ok) return;
      await approveRestore(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash });
      const r = await executeRestore(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, actions: ['RESTORE_FIELD'], itemCount: 1 } });
      expect(r.ok && (r as any).view.state).toBe(effective ? 'COMPLETED' : 'FAILED'); expect(restores).toEqual(['/rest/api/3/field/customfield_10001/restore']);
    }
  });
  it('source: asUser only, one POST, no PUT/PATCH/DELETE, no body, no network call of its own, no trash call', () => {
    const src = readFileSync(join(root, 'variants/write-restore-field/forgeRestoreFieldPort.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/asApp|PUT|PATCH|DELETE|body\s*:|\bfetch\s*\(|trash\b/); expect((src.match(/method: 'POST'/g) ?? []).length).toBe(1);
  });
});

describe('manifest variant (separate file, never the mainline)', () => {
  it('differs from the mainline manifest by exactly one added line, the scope write:field:jira (no function, module, egress or other scope)', () => {
    const b = readFileSync(join(root, 'manifest.yml'), 'utf8').split('\n'), variant = readFileSync(join(root, 'variants/write-restore-field/manifest.write-restore-field.variant.yml'), 'utf8'), v = variant.split('\n');
    expect(v.length).toBe(b.length + 1); const idx = v.indexOf('    - write:field:jira'); expect(idx).toBeGreaterThan(0); expect([...v.slice(0, idx), ...v.slice(idx + 1)]).toEqual(b);
    expect(v.slice(idx - 3, idx + 1)).toEqual(['    - read:jira-user', '    - read:jira-work', '    - storage:app', '    - write:field:jira']); expect(variant).not.toMatch(/delete:|manage:|write:jira-work|external:/);
  });
});
