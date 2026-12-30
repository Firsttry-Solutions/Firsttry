/** Soft-failure and thrown-exception paths of the RUN_ACCESS_REVIEW and EXPORT_PHASE1_PACK actions: the handler's free text and error message never reach a log line. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const PLANT = { REASON: 'reason-text-' + 'Zq91', MSG: 'msg ' + 'plant.person' + '@customer-corp.example', GROUP: 'plantgrp-' + 'Zq92' };
let mode: 'soft' | 'throw' = 'soft';
const lines: string[] = [];
vi.mock('../../src/resolvers/ft_runAccessIntelligence_v1', () => ({ handler: async () => { if (mode === 'throw') throw Object.assign(new Error(`${PLANT.MSG} ${PLANT.GROUP}`), { code: 'BOOM' }); return { ok: false, status: 'FAILED', reason: PLANT.REASON, error: { code: 'SOME_CODE', message: PLANT.MSG } }; } }));
vi.mock('../../src/resolvers/ft_exportAccessPack_v1', () => ({ handler: async () => { if (mode === 'throw') throw Object.assign(new Error(`${PLANT.MSG} ${PLANT.GROUP}`), { code: 'BOOM' }); return { ok: false, status: 'FAILED', reason: PLANT.REASON, reasonCode: 'SOME_REASON', error: { code: 'SOME_CODE', message: PLANT.MSG } }; } }));
vi.mock('@forge/api', () => {
  const json = (b: unknown) => ({ ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b), headers: { get: () => null } });
  const req = async (u: any) => (String(u?.value ?? u).startsWith('/rest/api/3/mypermissions') ? json({ permissions: { ADMINISTER: { havePermission: true } } }) : json({}));
  const api = { asApp: () => ({ requestJira: req }), asUser: () => ({ requestJira: req }) };
  const storage = { get: async () => undefined, set: async () => undefined, delete: async () => undefined, query: () => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) }), getMany: async () => ({ results: [] }) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
const SNAP = { snapshotId: 'ft:snapshot:snap-1', createdAtUtc: '2026-12-01T00:00:00.000Z', schemaVersion: 'L0', snapshotKind: 'GOVERNANCE', totals: { totalUsers: 1 }, canonicalHash: 'a'.repeat(64), data: {} };
vi.mock('@forge/kvs', () => { const kvs = { get: async (k: string) => (k.startsWith('ft:snapshot:') ? { value: SNAP } : undefined), set: async () => undefined, delete: async () => undefined, query: () => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) }) }; return { kvs, default: kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: class {}, FilterConditions: {} }; });
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

beforeEach(() => { lines.length = 0; for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }); });
afterEach(() => vi.restoreAllMocks());

describe('action failure logs carry codes only', () => {
  for (const m of ['soft', 'throw'] as const) for (const action of ['RUN_ACCESS_REVIEW', 'EXPORT_PHASE1_PACK']) {
    it(`${action} ${m} failure`, async () => {
      mode = m;
      const { handler } = await import('../../src/gadget-resolver');
      const payload = { action, snapshotId: 'ft:snapshot:snap-1', requestSnapshotId: 'ft:snapshot:snap-1' };
      await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload }, context: { cloudId: 'c', accountId: 'a' }, payload, ...payload });
      const out = lines.join('\n');
      expect(out).toMatch(/FT_PROOF_PHASE1_FAIL|FT_DASH_ACTION_ERROR|FT_PROOF_ACTION_ENVELOPE/);
      for (const v of Object.values(PLANT)) expect(out).not.toContain(v);
    });
  }
});
