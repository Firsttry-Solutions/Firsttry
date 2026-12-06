/** Server-side authorisation: dashboard visibility must not authorise privileged operations (collect, export, schedule). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let perm: 'admin' | 'viewer' | 'error' = 'viewer';
const kv = new Map<string, unknown>();
const writes: string[] = [];
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { writes.push(k); kv.set(k, v); }), delete: vi.fn(), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const req = async (u: any) => {
    const p = String(u?.value ?? u);
    if (p.startsWith('/rest/api/3/mypermissions')) {
      if (perm === 'error') throw new Error('network');
      return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: perm === 'admin' } } }) };
    }
    return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
  };
  const api = { asUser: () => ({ requestJira: req }), asApp: () => ({ requestJira: req }) };
  return { storage, startsWith: (x: string) => x, WhereConditions: { beginsWith: (x: string) => x }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
beforeEach(() => { kv.clear(); writes.length = 0; perm = 'viewer'; });

const PRIVILEGED: Array<[string, any]> = [
  ['refreshNow', {}], ['exportTrustSnapshot', {}], ['ensureFirstSnapshot', {}], ['ft_deleteSnapshots_v1', { action: 'PREVIEW' }], ['ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: '0'.repeat(32), typedConfirmation: 'DELETE' }],
  ['ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }], ['ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId: 'x' }],
];

describe('privileged resolvers deny a non-administrator and do not write', () => {
  for (const mode of ['viewer', 'error'] as const) {
    for (const [key, payload] of PRIVILEGED) {
      it(`${key}${payload.action ? ':' + payload.action : ''} (${mode})`, async () => {
        perm = mode;
        const r: any = await call(key, payload);
        expect(r.ok).toBe(false);
        expect(JSON.stringify(r)).toMatch(mode === 'viewer' ? /administrator permission is required/i : /could not be verified/i);      // a thrown permission check is 'could not be verified' (R65 F06G)
        expect(writes.filter(k => !k.startsWith('ft:firstrun'))).toEqual([]);
      });
    }
  }
  it('an administrator is allowed to collect', async () => {
    perm = 'admin';
    const r: any = await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    expect(JSON.stringify(r)).not.toMatch(/administrator permission is required/i);
  });
  it('the dashboard state is administrator-only: a viewer receives the minimal ADMIN_REQUIRED envelope (R65)', async () => {
    perm = 'viewer';
    const r: any = await call('ft_getDashboardState_v1', {});
    expect(r.envelopeKind).toBe('FT_DASH_ENVELOPE_V1');
    expect(r).toMatchObject({ ok: false, status: 'ADMIN_REQUIRED', data: null });
    expect(writes).toEqual([]);
  });
});
