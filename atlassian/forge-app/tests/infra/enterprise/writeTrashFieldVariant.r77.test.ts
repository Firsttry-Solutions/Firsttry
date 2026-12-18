import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const calls: { path: string; init: any }[] = []; let handler: (path: string, init: any) => any = () => resp(200);
const pathOf = (r: any): string => (typeof r === 'string' ? r : String(r?.value_ ?? r));
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: any) => { const path = pathOf(r); calls.push({ path, init }); const h = handler(path, init); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp must not be used'); } }, route: (s: TemplateStringsArray) => s.join(''), assumeTrustedRoute: (p: string) => p }));
import { forgeTrashFieldWritePort } from '../../../variants/write-trash-field/forgeTrashFieldWritePort';
import { EFFECTS_HASH, proposeTrash, approveTrash, executeTrash } from '../../../src/domain/enterprise/writes/trashField';
import { ctxOf, makeTrashDeps } from '../../support/r77/writeFakes.mts';
/** a realistic COMPLETE page: the adapters require pagination metadata (isLast/total/startAt/maxResults) before they treat a list as read */
const pg = (values: unknown[]) => ({ values, startAt: 0, maxResults: 50, total: values.length, isLast: true });

function resp(status: number, body: unknown = {}, headers: Record<string, string> = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => body }; }
const root = join(__dirname, '../../..'); const reset = () => { calls.length = 0; handler = () => resp(200); };

describe('C3 variant adapter: reads plus the single trash call, as the invoking administrator', () => {
  it('exposes exactly readField, readAssociations and trashField: no restore, no delete', () => {
    expect(Object.keys(forgeTrashFieldWritePort()).sort()).toEqual(['readAssociations', 'readField', 'trashField']);
  });
  it('trash: POST .../trash as the user with no body; status mapping 200/403/401/404/400/409/429/5xx and thrown errors (ambiguous); injection-shaped ids throw before any request', async () => {
    reset(); const p = forgeTrashFieldWritePort(() => Date.parse('2026-12-09T10:00:00Z'));
    expect(await p.trashField('customfield_10001', 'ik_1')).toEqual({ status: 'OK', value: null }); expect(calls).toEqual([{ path: '/rest/api/3/field/customfield_10001/trash', init: { method: 'POST', headers: { Accept: 'application/json' } } }]);
    for (const [st, want] of [[403, 'FORBIDDEN'], [401, 'FORBIDDEN'], [404, 'NOT_FOUND'], [400, 'CONFLICT'], [409, 'CONFLICT'], [500, 'ERROR'], [503, 'ERROR']] as const) { handler = () => resp(st); expect((await p.trashField('customfield_10001', 'ik_1')).status, String(st)).toBe(want); }
    handler = () => resp(429, {}, { 'Retry-After': '17' }); expect(await p.trashField('customfield_10001', 'ik_1')).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 17 });
    handler = () => new Error('socket hang up'); expect(await p.trashField('customfield_10001', 'ik_1')).toEqual({ status: 'ERROR', transient: true });
    reset(); for (const bad of ['customfield_1/../../issue', 'summary', 'customfield_1?x=1', '', 'customfield_10001/restore', 'customfield_10001\nDELETE']) await expect(p.trashField(bad, 'ik_1'), bad).rejects.toThrow('ROLLBACK_PATH_NOT_ALLOWED'); expect(calls).toHaveLength(0);
  });
  it('no verb other than GET (reads) and one POST (trash) is ever sent, whatever the workflow does', async () => {
    reset(); const h = makeTrashDeps({ ids: [] }); let active = true;
    handler = (path, init) => { if (init?.method === 'POST') { active = false; return resp(200); } return path.includes('/trashed') ? resp(200, pg(active ? [] : [{ id: 'customfield_10001', name: 'Cost centre' }]) ) : path.includes('/field/search') ? resp(200, pg(active ? [{ id: 'customfield_10001', name: 'Cost centre' }] : []) ) : resp(200, pg([{ id: '1' }]) ); };
    const deps = { ...h.deps, port: forgeTrashFieldWritePort() };
    const p = await proposeTrash(deps, ctxOf(1), { fieldIds: ['customfield_10001'], acknowledgeEffects: EFFECTS_HASH }); expect(p.ok).toBe(true); if (!p.ok) return;
    await approveTrash(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash });
    const r = await executeTrash(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10001'] } });
    expect(r.ok && (r as any).view.state).toBe('COMPLETED');
    const posts = calls.filter((c) => c.init?.method === 'POST'); expect(posts.map((c) => c.path)).toEqual(['/rest/api/3/field/customfield_10001/trash']); expect(calls.filter((c) => c.init?.method !== undefined && c.init.method !== 'POST')).toHaveLength(0);
  });
  it('through the real workflow with the adapter: a 200 that changed nothing is a FAILURE (read-back decides)', async () => {
    reset(); const h = makeTrashDeps({ ids: [] });
    handler = (path, init) => { if (init?.method === 'POST') return resp(200); return path.includes('/trashed') ? resp(200, pg([]) ) : path.includes('/field/search') ? resp(200, pg([{ id: 'customfield_10001', name: 'Cost centre' }]) ) : resp(200, pg([]) ); };
    const deps = { ...h.deps, port: forgeTrashFieldWritePort() };
    const p = await proposeTrash(deps, ctxOf(1), { fieldIds: ['customfield_10001'], acknowledgeEffects: EFFECTS_HASH }); if (!p.ok) throw new Error(p.code);
    await approveTrash(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash });
    const r = await executeTrash(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10001'] } });
    expect(r.ok && (r as any).view.state).toBe('FAILED'); expect((r as any).view.items[0].detail).toBe('VERIFY_FAILED');
  });
  it('source: asUser only, no PUT/PATCH/DELETE/body/fetch/asApp in the composing adapter or the trash adapter; the composing adapter names no restore call', () => {
    const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const comp = strip(readFileSync(join(root, 'variants/write-trash-field/forgeTrashFieldWritePort.ts'), 'utf8')); expect(comp).not.toMatch(/asApp|PUT|PATCH|DELETE|body\s*:|\bfetch\s*\(|requestJira|restoreField\(/);
    const tr = strip(readFileSync(join(root, 'variants/write-restore-field-rollback/forgeTrashFieldPort.ts'), 'utf8')); expect(tr).not.toMatch(/asApp|PUT|PATCH|DELETE|restore|body\s*:|\bfetch\s*\(/); expect((tr.match(/method: 'POST'/g) ?? []).length).toBe(1);
  });
});

const scopesOf = (t: string): string[] => { const m = t.match(/permissions:\n {2}scopes:\n((?: {4}- .+\n)+)/); return m ? m[1].trim().split('\n').map((l) => l.trim().slice(2)) : []; };
describe('C3 manifest variant (separate file, never the mainline)', () => {
  const MAIN = readFileSync(join(root, 'manifest.yml'), 'utf8'), restoreV = readFileSync(join(root, 'variants/write-restore-field/manifest.write-restore-field.variant.yml'), 'utf8'), trashV = readFileSync(join(root, 'variants/write-trash-field/manifest.write-trash-field.variant.yml'), 'utf8');
  it('the mainline keeps exactly three scopes; the C3 variant is the C2 variant with delete:field:jira in place of write:field:jira and nothing else (no classic manage scope, no write:field)', () => {
    expect(scopesOf(MAIN)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(scopesOf(trashV)).toEqual(scopesOf(restoreV).map((s) => (s === 'write:field:jira' ? 'delete:field:jira' : s))); expect(trashV.replace('delete:field:jira', 'write:field:jira')).toBe(restoreV);
    expect(trashV).not.toMatch(/write:field:jira|manage:|write:jira-work|external:/); expect((trashV.match(/delete:/g) ?? []).length).toBe(1); expect(MAIN).not.toMatch(/delete:|write:|manage:/);
  });
});
