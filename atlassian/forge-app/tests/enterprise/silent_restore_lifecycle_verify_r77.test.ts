/** restore detection, certification precheck, lifecycle panel and verify-audit record must not read an unreadable ledger as 'nothing wrong' (R77 SILENT class C1). Registry: docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
const failGet = new Set<string>();   // keys whose read rejects ('*' = every key)
let failSet = false; let failList = false;
const setSpy = vi.fn();
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => { if (failGet.has('*') || failGet.has(k)) throw new Error('KVS_DOWN'); return store.get(k); },
    set: async (k: string, v: unknown) => { setSpy(k, v); if (failSet) throw new Error('KVS_SET_DOWN'); store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  },
}));
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => { if (failList) throw new Error('LIST_DOWN'); return []; } }));

import { detectPossibleRestore } from '../../src/enterprise/restoreHeuristic';
import { runCertificationPrecheck } from '../../src/enterprise/certPrecheck';
import { buildLifecyclePanelState } from '../../src/enterprise/lifecyclePanel';
import { recordWindowVerify } from '../../src/enterprise/verifyAudit';

beforeEach(() => { store.clear(); failGet.clear(); failSet = false; failList = false; setSpy.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
describe('restore detection and certification fail closed', () => {
  it('a corrupt ledger head is indeterminate, not "no restore"', async () => {
    store.set('ft:ledger:v1:t1:head', '{not json');
    const r = await detectPossibleRestore('t1');
    expect(r.indeterminate).toBe(true); expect(r.suspected).toBe(false);
  });
  it('an unreadable ledger is indeterminate', async () => {
    failGet.add('ft:ledger:v1:t1:head');
    expect((await detectPossibleRestore('t1')).indeterminate).toBe(true);
  });
  it('certification is blocked when restore detection could not run, even with OK_VERIFIED audit', async () => {
    await recordWindowVerify('t1', '2026-01-01T00:00:00Z', 'OK_VERIFIED');
    store.set('ft:ledger:v1:t1:head', '{not json');
    const r = await runCertificationPrecheck('t1');
    expect(r.allowed).toBe(false); expect(r.blockedReason).toMatch(/could not be completed/);
  });
  it('a healthy absent head is still "not suspected" and not indeterminate', async () => {
    const r = await detectPossibleRestore('t1'); expect(r.suspected).toBe(false); expect(r.indeterminate).toBeUndefined();
  });
});

describe('lifecycle panel', () => {
  it('reports the reset check as incomplete (not "No") when ledger storage is unreadable', async () => {
    failGet.add('*');
    const s = await buildLifecyclePanelState('t1', {});
    expect(s.resetDetected).toBe(false); expect(s.resetCheckIncomplete).toBe(true); expect(s.resetMessage).toMatch(/could not be completed/);
  });
});

describe('verify audit record', () => {
  it('surfaces a failed write so a stale OK_VERIFIED status is not silently kept', async () => {
    failSet = true;
    await expect(recordWindowVerify('t1', '2026-01-01T00:00:00Z', 'FAIL_MISMATCH' as any)).rejects.toThrow('KVS_SET_DOWN');
  });
});

