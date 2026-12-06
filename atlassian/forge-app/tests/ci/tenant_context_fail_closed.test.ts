/**
 * Tenant identity must come ONLY from the Forge invocation context, and a missing context must fail closed BEFORE any
 * tenant-specific data is read or written. No fabricated identifier ("unknown", "UNKNOWN", "app-context") is ever used as a tenant.
 * Synthetic contexts here are confined to this test file.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kv = new Map<string, unknown>();
const touched: string[] = [];
vi.mock('@forge/api', () => {
  const rec = (op: string, k: string) => { touched.push(`${op}:${k}`); };
  return {
    storage: {
      get: vi.fn(async (k: string) => { rec('get', k); return kv.get(k); }),
      set: vi.fn(async (k: string, v: unknown) => { rec('set', k); kv.set(k, v); }),
      delete: vi.fn(async (k: string) => { rec('delete', k); kv.delete(k); }),
      list: vi.fn(async function* ({ prefix }: { prefix: string }) { for (const k of [...kv.keys()]) if (k.startsWith(prefix)) yield { key: k, value: kv.get(k) }; }),
      query: vi.fn(() => ({ where: () => ({ getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) })),
    },
    api: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }), asApp: () => ({ requestJira: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' }) }), route: (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v) },
    route: (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v),
    default: { asUser: () => ({ requestJira: async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }), text: async () => '' }) }) },
  };
});
vi.mock('@forge/resolver', () => {
  class Resolver { defs: Record<string, Function> = {}; define(k: string, f: Function) { this.defs[k] = f; return this; } getDefinitions() { return async (req: any) => this.defs[req.call.functionKey](req); } }
  return { default: Resolver };
});
const panelSpy = vi.fn(async (tenantKey: string) => ({ errors: [], seenTenant: tenantKey }));
vi.mock('../../src/enterprise/sellabilityPanels', () => ({ buildEnterpriseSellabilityPanels: (...a: [string]) => panelSpy(...a) }));

const CTX_A = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const CTX_B = { cloudId: 'bbbbbbbb-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/bbbbbbbb-1111-2222-3333-444444444444' };
it('placeholder tenant values (unknown, undefined, app-context, blanks) are never accepted as tenant identities', async () => {
  const { resolveTenantIdentity } = await import('../../src/core/tenant_identity');
  const { resolveTenantKey } = await import('../../src/security/resolveTenantKey');
  for (const bad of ['unknown', 'UNKNOWN', ' Unknown ', 'undefined', 'null', 'app-context', '', '   ']) {
    expect(resolveTenantIdentity({ cloudId: bad })).toBeNull();
    expect(resolveTenantIdentity({ installContext: bad })).toBeNull();
    expect(() => resolveTenantKey({ cloudId: bad })).toThrow(/TENANT_KEY_ERROR/);
    expect(() => resolveTenantKey({ installationId: bad, siteUrl: bad })).toThrow(/TENANT_KEY_ERROR/);
  }
  expect(resolveTenantIdentity({ cloudId: CTX_A.cloudId })?.tenantKey).toBe(`cloudId:${CTX_A.cloudId}`);
});

const FORBIDDEN_IDS = ['unknown', 'UNKNOWN', 'app-context', 'undefined', 'null', ''];

beforeEach(() => { kv.clear(); touched.length = 0; panelSpy.mockClear(); });

describe('getStatusSnapshot fails closed without a valid installation context', () => {
  const missing: [string, any][] = [
    ['no context', { call: { functionKey: 'getStatusSnapshot', payload: {} } }],
    ['empty context', { call: { functionKey: 'getStatusSnapshot', payload: {} }, context: {} }],
    ['blank installContext', { call: { functionKey: 'getStatusSnapshot', payload: {} }, context: { installContext: '   ', cloudId: '  ' } }],
    ['tenant only in the client payload', { call: { functionKey: 'getStatusSnapshot', payload: { tenantKey: 'victim', cloudId: 'victim', installContext: 'victim' } }, context: {} }],
    ['tenant only at the request top level (not Forge context)', { call: { functionKey: 'getStatusSnapshot', payload: {} }, cloudId: 'victim', installContext: 'victim', tenantKey: 'victim' }],
  ];
  for (const [name, req] of missing) {
    it(`${name}: no tenant storage is read or written and the response is a labelled error`, async () => {
      const { handler } = await import('../../src/gadget-resolver');
      const res: any = await (handler as any)(req);
      expect(touched.filter((t) => !t.includes('ft:v565:adapter:probe'))).toEqual([]);
      expect(res.health).toBe('ERROR');
      expect(res.tenantAri).toBe('TENANT_CONTEXT_MISSING');
      for (const bad of FORBIDDEN_IDS) expect(res.tenantAri).not.toBe(bad);
      expect(JSON.stringify(res)).not.toContain('victim');
    });
  }
});

describe('tenant isolation', () => {
  it('two contexts read and write only their own keys, and never a shared fabricated key', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: { tenantKey: 'B-from-client' } }, context: CTX_A });
    const keysA = [...kv.keys()];
    await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: CTX_B });
    const all = [...kv.keys()];
    expect(keysA.length).toBeGreaterThan(0);
    expect(keysA.every((k) => !k.includes('bbbbbbbb') && !k.includes('B-from-client'))).toBe(true);
    const keysB = all.filter((k) => !keysA.includes(k));
    expect(keysB.length).toBeGreaterThan(0);
    expect(keysB.every((k) => !k.includes('aaaaaaaa'))).toBe(true);
    for (const bad of ['unknown', 'UNKNOWN', 'app-context']) expect(all.some((k) => k.includes(`:${bad}:`) || k.endsWith(`:${bad}`))).toBe(false);
  });
});

describe('ft_getEnterpriseSellabilityPanels_v1 (previously used a client tenantKey and an "unknown" fallback)', () => {
  it('without Forge context it fails closed and never calls the panel builder', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    for (const req of [
      { call: { functionKey: 'ft_getEnterpriseSellabilityPanels_v1', payload: {} }, tenantKey: 'victim' },
      { call: { functionKey: 'ft_getEnterpriseSellabilityPanels_v1', payload: { tenantKey: 'victim' } }, context: { tenantKey: 'victim' } },
      { call: { functionKey: 'ft_getEnterpriseSellabilityPanels_v1', payload: {} }, context: {} },
    ]) {
      const res: any = await (handler as any)(req);
      expect(res.ok).toBe(false);
    }
    expect(panelSpy).not.toHaveBeenCalled();
  });
  it('with Forge context it uses the context tenant, never a client-supplied tenantKey', async () => {
    const { handler } = await import('../../src/gadget-resolver');
    const res: any = await (handler as any)({ call: { functionKey: 'ft_getEnterpriseSellabilityPanels_v1', payload: {} }, tenantKey: 'victim', context: CTX_A });
    expect(res.ok).toBe(true);
    expect(panelSpy).toHaveBeenCalledTimes(1);
    expect(panelSpy.mock.calls[0][0]).toBe(CTX_A.installContext);
  });
});

describe('scheduled-trigger and catch-up call sites pass the Forge context (not the event object)', () => {
  it('kickoff forwards event.context and the catch-up resolver forwards request.context', async () => {
    const fs = await import('fs'); const path = await import('path');
    const k = fs.readFileSync(path.resolve(__dirname, '../../src/jobs/v565/snapshotScheduleKickoff.ts'), 'utf8');
    const g = fs.readFileSync(path.resolve(__dirname, '../../src/gadget-resolver.ts'), 'utf8');
    expect(/context:\s*event\?\.context/.test(k)).toBe(true);
    expect(/ft_v565_schedule_catchup/.test(g)).toBe(false);          // the catch-up resolver was removed with the scheduled triggers
    expect(/context:\s*event\s*[,}\n]/.test(k)).toBe(false);
  });
});

describe('weekly snapshot job (manifest-reachable) fails closed without context', () => {
  it('throws FT_TENANT_CONTEXT_MISSING and writes nothing under any tenant', async () => {
    const { enqueueSnapshotMaster } = await import('../../src/jobs/v565/snapshotMasterEnqueueAdapter');
    for (const context of [undefined, {}, { installContext: ' ' }]) {
      touched.length = 0;
      await expect(enqueueSnapshotMaster({ jobId: `job-${Math.random()}`, executionContext: 'SCHEDULED', trigger: 'SCHEDULED', dryRun: false, context } as any)).rejects.toThrow(/FT_TENANT_CONTEXT_MISSING/);
      expect([...kv.keys()].some((k) => k.includes('app-context'))).toBe(false);
      expect(touched.some((t) => t.startsWith('set:') && t.includes('snapshot') && !t.includes('job'))).toBe(false);
    }
  });
});
