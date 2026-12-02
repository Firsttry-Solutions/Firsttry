/**
 * Backend first-run journey against Jira Cloud's REAL endpoint contract (verified live on the demo site 2026-12-02):
 *   GET /rest/api/3/projects/search            -> 404  (the real endpoint is /project/search)
 *   GET /rest/api/3/user/groups?username=...   -> 400  (accountId is required)
 * The access review used both wrong forms, so the first snapshot could never be created. This test serves only the real contract.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kv = new Map<string, unknown>();
const urls: string[] = [];
let ADMIN = true;
const USERS = Array.from({ length: 23 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `User ${i}`, accountType: 'atlassian', emailAddress: '' }));
function jira(url: string) {
  urls.push(url);
  const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: ADMIN } } });
  if (url.startsWith('/rest/api/3/users/search')) { const q = new URL('http://x' + url); const s = Number(q.searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }, { id: '2', key: 'BBB', name: 'B', style: 'next-gen' }], total: 2 });
  if (url.startsWith('/rest/api/3/user/groups')) {
    const q = new URL('http://x' + url);
    if (!q.searchParams.get('accountId')) return json(400, { detail: "Required parameter 'accountId' is not present." });
    return json(200, q.searchParams.get('accountId') === 'acc-3' ? [{ name: 'jira-administrators' }] : [{ name: 'jira-software-users' }]);
  }
  return json(404, { detail: 'No endpoint ' + url });
}
vi.mock('@forge/api', () => {
  const storage = {
    get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
beforeEach(() => { kv.clear(); urls.length = 0; });

describe('first run to first snapshot (backend)', () => {
  it('new installation -> RUN_ACCESS_REVIEW succeeds against the real Jira contract -> dashboard becomes AVAILABLE with the stored snapshot', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    const call = (payload: any) => (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload }, context: CTX, ...payload });
    const before: any = await call({});
    expect(before.status).toBe('NOT_AVAILABLE');
    expect(before.error.details.firstRun.phase).toBe('INITIALIZING');

    const run: any = await call({ action: 'RUN_ACCESS_REVIEW' });
    expect(run.envelopeKind).toBe('FT_ACTION_RESULT_V1');
    expect(run.error?.message).toBeUndefined();
    expect(run.ok).toBe(true);
    expect(run.phase1Proof?.marker).toBe('[PHASE1_ACCESS_SCAN_OK]');
    expect(run.phase1Proof.totalUsers).toBe(USERS.length);

    expect(urls.some(u => u.startsWith('/rest/api/3/projects/search'))).toBe(false);
    expect(urls.some(u => /user\/groups\?username=/.test(u))).toBe(false);
    expect(urls.filter(u => u.startsWith('/rest/api/3/user/groups?accountId=')).length).toBe(USERS.length);

    const after: any = await call({});
    expect(after.status).toBe('AVAILABLE');
    expect(after.ok).toBe(true);
  });

  it('a Jira API failure fails the scan visibly and leaves the dashboard without a snapshot (no silent empty result)', async () => {
    const mod: any = await import('@forge/api');
    const orig = mod.api.asApp;
    mod.api.asApp = () => ({ requestJira: async (u: string) => (String(u?.value ?? u).startsWith('/rest/api/3/project/search') ? { ok: false, status: 500, json: async () => ({}), text: async () => '' } : jira(String(u?.value ?? u))) });
    try {
      const { handler } = await import('../../src/gadget-resolver');
      const run: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
      expect(run.ok).toBe(false);
      expect(kv.get('ft:snapshot:last:v1')).toBeUndefined();
    } finally { mod.api.asApp = orig; }
  });
});
