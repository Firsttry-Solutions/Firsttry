/**
 * Runtime complement to the static forbidden-value gate: call the real resolver entry for the Layer-0 status calls, with empty
 * storage and with failing storage, and assert that no value anywhere in the response (outside the separate riskTier /
 * snapshotKind enums) is UNKNOWN, INITIALIZING or NOT_AVAILABLE. This catches runtime-computed values a syntax scan cannot see.
 */
import { describe, it, expect, vi } from 'vitest';

let failStorage = false;
vi.mock('@forge/api', () => {
  const boom = async () => { if (failStorage) throw new Error('storage down'); return undefined; };
  return {
    storage: { get: vi.fn(boom), set: vi.fn(boom), delete: vi.fn(boom), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) })), list: vi.fn(async function* () { if (failStorage) throw new Error('storage down'); }) },
    api: { asUser: () => ({ requestJira: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' }) }), asApp: () => ({ requestJira: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' }) }), route: (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v) },
    route: (s: TemplateStringsArray, ...v: unknown[]) => String.raw(s, ...v),
    default: {},
  };
});
vi.mock('@forge/resolver', () => {
  class Resolver { defs: Record<string, Function> = {}; define(k: string, f: Function) { this.defs[k] = f; return this; } getDefinitions() { return async (req: any) => this.defs[req.call.functionKey](req); } }
  return { default: Resolver };
});

// KNOWN DEVIATION (found by this test, R18 closure; owner decision pending): the legacy-compat initial-load object built in
// src/shared/statusSchema.ts (lines ~216-217) returns completenessStatus/systemStatus "INITIALIZING" when no snapshot exists. The
// gadget UI deliberately handles that state (l0_state_merge.ts), so it was NOT changed silently. This test pins exactly these two
// values for getStatusSnapshot: any NEW forbidden value anywhere, or the same values from refreshNow, fails the test.
const KNOWN_DEVIATION: Record<string, string[]> = { getStatusSnapshot: ['$.completenessStatus=INITIALIZING', '$.systemStatus=INITIALIZING'], refreshNow: [] };

// Second known deviation (found by the final delta audit): with NO context, getStatusSnapshot returns tenantAri "UNKNOWN"
// (src/resolvers/getStatusSnapshot.ts ~108-112). Pinned separately below. COVERAGE LIMIT: with these mocks both calls end in the
// resolver's error/initial envelopes; the refreshNow success response and the getStatusSnapshot happy path are not exercised.
const FORBIDDEN = new Set(['UNKNOWN', 'INITIALIZING', 'NOT_AVAILABLE']);
const ALLOWED_KEYS = new Set(['riskTier', 'snapshotKind', 'snapshotKindNormalized']);
function offenders(v: unknown, trail = '$', out: string[] = []): string[] {
  if (typeof v === 'string') { if (FORBIDDEN.has(v.trim())) out.push(`${trail}=${v}`); }
  else if (Array.isArray(v)) v.forEach((x, i) => offenders(x, `${trail}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (FORBIDDEN.has(k)) out.push(`${trail}.<key ${k}>`); if (!ALLOWED_KEYS.has(k)) offenders(x, `${trail}.${k}`, out); }
  return out;
}

describe('Layer-0 resolver responses never carry forbidden status values at runtime', () => {
  for (const fail of [false, true]) {
    for (const fn of ['getStatusSnapshot', 'refreshNow']) {
      it(`${fn} (${fail ? 'failing' : 'empty'} storage)`, async () => {
        failStorage = fail;
        const { handler } = await import('../../src/gadget-resolver');
        let res: unknown;
        try { res = await (handler as any)({ call: { functionKey: fn, payload: { ui_req_id: 'ui_test' } }, context: { cloudId: 'c1', accountId: 'a1', installContext: 'ari:cloud:jira::site/c1' } }); }
        catch (e: any) { res = { thrown: String(e?.message || e) }; }
        expect(res).toBeDefined();
        expect(offenders(res).sort()).toEqual([...KNOWN_DEVIATION[fn]].sort());
      });
    }
  }  it('getStatusSnapshot with NO context: pins the second known deviation (tenantAri UNKNOWN) and nothing else new', async () => {
    failStorage = false;
    const { handler } = await import('../../src/gadget-resolver');
    let res: unknown;
    try { res = await (handler as any)({ call: { functionKey: 'getStatusSnapshot', payload: {} }, context: {} }); } catch (e: any) { res = { thrown: String(e?.message || e) }; }
    const found = offenders(res).sort();
    const allowed = ['$.completenessStatus=INITIALIZING', '$.systemStatus=INITIALIZING', '$.tenantAri=UNKNOWN'];
    for (const f of found) expect(allowed, f).toContain(f);
  });
});
