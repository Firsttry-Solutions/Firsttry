import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const calls: { path: string; init: any }[] = []; let handler: (path: string, init: any) => any = () => resp(204);
const pathOf = (r: any): string => (typeof r === 'string' ? r : String(r?.value_ ?? r));
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: any) => { const path = pathOf(r); calls.push({ path, init }); const h = handler(path, init); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp must not be used'); } }, route: (s: TemplateStringsArray) => s.join(''), assumeTrustedRoute: (p: string) => p }));
import { forgeRestoreFieldWritePort, pathAllowed } from '../../../variants/write-restore-field/forgeRestoreFieldPort';
import { EFFECTS_HASH, proposeRestore, approveRestore, executeRestore } from '../../../src/domain/enterprise/writes/restoreField';
import { ctxOf, makeDeps } from '../../support/r77/writeFakes.mts';
/** a realistic COMPLETE page: the adapters require pagination metadata (isLast/total/startAt/maxResults) before they treat a list as read */
const pg = (values: unknown[]) => ({ values, startAt: 0, maxResults: 50, total: values.length, isLast: true });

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
    handler = () => resp(200, pg([{ id: 'customfield_10001', name: 'Cost centre', lastUsed: { by: { accountId: 'x' } } }]) ); expect(await p.readField('customfield_10001')).toEqual({ status: 'OK', value: { state: 'TRASHED', name: 'Cost centre' } });
    calls.length = 0; handler = (path) => (path.includes('/trashed') ? resp(200, pg([]) ) : resp(200, pg([{ id: 'customfield_10001', name: 'Cost centre' }]) )); expect(await p.readField('customfield_10001')).toEqual({ status: 'OK', value: { state: 'ACTIVE', name: 'Cost centre' } });
    expect(calls.map((c) => c.path)).toEqual(['/rest/api/3/field/search/trashed?id=customfield_10001&maxResults=1', '/rest/api/3/field/search?id=customfield_10001&maxResults=1']); expect(calls.every((c) => c.init.method === undefined)).toBe(true);
    handler = () => resp(200, pg([]) ); expect(await p.readField('customfield_10009')).toEqual({ status: 'OK', value: { state: 'ABSENT', name: '' } });
    handler = () => resp(403); expect((await p.readField('customfield_10009')).status).toBe('FORBIDDEN'); handler = () => resp(429, {}, { 'Retry-After': '5' }); expect(await p.readField('customfield_10009')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 5 });
  });
  it('through the real workflow with the adapter: a 204 that changed nothing is a FAILURE (read-back decides); a 204 that restored the field is verified', async () => {
    for (const effective of [false, true]) {
      reset(); const h = makeDeps({ ids: [] }); let trashed = true; const restores: string[] = [];
      handler = (path, init) => { if (init?.method === 'POST') { restores.push(path); if (effective) trashed = false; return resp(204); } return path.includes('/trashed') ? resp(200, pg(trashed ? [{ id: 'customfield_10001', name: 'Cost centre' }] : []) ) : resp(200, pg(trashed ? [] : [{ id: 'customfield_10001', name: 'Cost centre' }]) ); };
      const deps = { ...h.deps, port: forgeRestoreFieldWritePort() };
      const p = await proposeRestore(deps, ctxOf(1), { fieldIds: ['customfield_10001'], acknowledgeEffects: EFFECTS_HASH }); expect(p.ok).toBe(true); if (!p.ok) return;
      await approveRestore(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash });
      const r = await executeRestore(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, effectsHash: EFFECTS_HASH, actions: ['RESTORE_FIELD'], itemCount: 1 } });
      expect(r.ok && (r as any).view.state).toBe(effective ? 'COMPLETED' : 'FAILED'); expect(restores).toEqual(['/rest/api/3/field/customfield_10001/restore']);
    }
  });
  it('source: asUser only, one POST, no PUT/PATCH/DELETE, no body, no network call of its own, no trash call', () => {
    const src = readFileSync(join(root, 'variants/write-restore-field/forgeRestoreFieldPort.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/asApp|PUT|PATCH|DELETE|body\s*:|\bfetch\s*\(|trash\b/); expect((src.match(/method: 'POST'/g) ?? []).length).toBe(1);
  });
});

const scopesOf = (t: string): string[] => { const m = t.match(/permissions:\n {2}scopes:\n((?: {4}- .+\n)+)/); return m ? m[1].trim().split('\n').map((l) => l.trim().slice(2)) : []; };
const MAIN = readFileSync(join(root, 'manifest.yml'), 'utf8');
const READS = ['read:custom-field-contextual-configuration:jira', 'read:field-configuration:jira', 'read:field:jira', 'read:project-category:jira', 'read:project:jira', 'read:screen-tab:jira', 'read:screen:jira', 'read:user:jira', 'read:avatar:jira'];
describe('manifest variants (separate files, never the mainline)', () => {
  const restoreV = readFileSync(join(root, 'variants/write-restore-field/manifest.write-restore-field.variant.yml'), 'utf8'), rollbackV = readFileSync(join(root, 'variants/write-restore-field-rollback/manifest.write-restore-field-rollback.variant.yml'), 'utf8');
  const strip = (t: string) => t.replace(/ {4}- (?:read|write|delete):[a-z.-]+:jira\n/g, (m) => (/read:jira-/.test(m) ? m : ''));
  it('the mainline still has exactly three scopes; the restore variant adds write:field:jira plus nine granular association-read scopes and nothing else', () => {
    expect(scopesOf(MAIN)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(scopesOf(restoreV)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app', ...READS, 'write:field:jira']); expect(strip(restoreV)).toBe(strip(MAIN)); expect(restoreV).not.toMatch(/delete:|manage:|write:jira-work|external:/);
  });
  it('the rollback variant is the restore variant plus delete:field:jira (the scope for POST field/{id}/trash) and nothing else; no classic manage scope', () => {
    expect(scopesOf(rollbackV)).toEqual([...scopesOf(restoreV), 'delete:field:jira']); expect(strip(rollbackV)).toBe(strip(MAIN)); expect(rollbackV).not.toMatch(/manage:|write:jira-work|external:/);
  });
});

describe('rollback adapter (variant): trash only, as the invoking administrator', () => {
  it('allowlist is exactly POST .../trash for a custom field id; maps statuses; never DELETE, never restore', async () => {
    const { forgeTrashFieldPort, trashPathAllowed } = await import('../../../variants/write-restore-field-rollback/forgeTrashFieldPort');
    for (const p of ['/rest/api/3/field/customfield_10001', '/rest/api/3/field/customfield_10001/restore', '/rest/api/3/field/summary/trash', '/rest/api/3/field/customfield_1/trash/../x', '/rest/api/3/field/customfield_1/trash?x=1']) expect(trashPathAllowed(p), p).toBe(false);
    reset(); const p = forgeTrashFieldPort(() => 0); expect(await p.trashField('customfield_10001')).toEqual({ status: 'OK', value: null }); expect(calls[0]).toEqual({ path: '/rest/api/3/field/customfield_10001/trash', init: { method: 'POST', headers: { Accept: 'application/json' } } });
    for (const [st, want] of [[403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [400, 'CONFLICT'], [500, 'ERROR']] as const) { handler = () => resp(st); expect((await p.trashField('customfield_10001')).status).toBe(want); }
    handler = () => resp(429, {}, { 'Retry-After': '7' }); expect(await p.trashField('customfield_10001')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 7 });
    await expect(p.trashField('customfield_1/../../x')).rejects.toThrow('ROLLBACK_PATH_NOT_ALLOWED');
    const src = readFileSync(join(root, 'variants/write-restore-field-rollback/forgeTrashFieldPort.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(src).not.toMatch(/asApp|PUT|PATCH|DELETE|restore|body\s*:|\bfetch\s*\(/);
  });
});

describe('variant adapter: association reads (GET only, three documented endpoints)', () => {
  it('reads contexts, project associations and screens; a list that cannot be read is UNKNOWN (null), a 429 aborts the read', async () => {
    reset(); const p = forgeRestoreFieldWritePort();
    handler = (path) => (path.includes('/context?') ? resp(200, pg([{ id: '10001' }, { id: '10002' }]) ) : path.includes('/association/project?') ? resp(200, pg([{ projectId: '10000' }]) ) : resp(403));
    expect(await p.readAssociations('customfield_10001')).toEqual({ status: 'OK', value: { contextIds: ['10001', '10002'], projectIds: ['10000'], screenIds: null } });
    expect(calls.map((c) => c.path)).toEqual(['/rest/api/3/field/customfield_10001/context?maxResults=101', '/rest/api/3/field/customfield_10001/association/project?maxResults=101', '/rest/api/3/field/customfield_10001/screens?maxResults=101']); expect(calls.every((c) => c.init.method === undefined)).toBe(true);
    handler = (path) => (path.includes('/screens') ? resp(429, {}, { 'Retry-After': '9' }) : resp(200, pg([]) )); expect((await p.readAssociations('customfield_10001')).status).toBe('RATE_LIMITED');
    handler = () => resp(200, { values: 'x' }); expect(await p.readAssociations('customfield_10001')).toEqual({ status: 'OK', value: { contextIds: null, projectIds: null, screenIds: null } });
    for (const bad of ['/rest/api/3/field/customfield_1/context', '/rest/api/3/field/customfield_1/screens?maxResults=1&x=1', '/rest/api/3/field/customfield_1/context/defaultValue?maxResults=1']) expect(pathAllowed('GET', bad), bad).toBe(false);
  });
});
