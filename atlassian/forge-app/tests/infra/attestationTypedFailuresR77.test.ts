/**
 * R77 waiver review (WS1 attestation service): the three formerly AUDIT-ALLOW catches are typed, fail-closed and privacy-safe.
 *   1. an unreadable chain anchor is recorded as ANCHOR_UNVERIFIABLE (never ANCHOR_VERIFIED) with an ANCHOR_READ_FAILED diagnostic;
 *   2. unreadable run evidence is reported as NOT readable (never as matching), and a decision on it is refused;
 *   3. an unreadable policy (thrown read OR resolver fallback to the default) is reported as NOT readable, never as a proven changed policy and never as matching;
 *      sealing or deciding against it is refused with POLICY_NOT_READABLE (never POLICY_CHANGED_SINCE_SEAL, never APPLIED);
 *   4. diagnostics carry fixed codes and an Error CLASS NAME only: never an error message, stack, key, run content or user value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { KvStore } from '../../src/domain/enterprise/kvPort';

const h = vi.hoisted(() => ({
  runs: [] as string[],
  snapshot: (_runId: string): unknown => ({ status: 'OK', contentHash: 'a'.repeat(64) }),
  policy: (): unknown => ({ policy: { policyId: 'firsttry-default-risk', version: 1, contentHash: 'b'.repeat(64) }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: null }),
}));
vi.mock('../../src/infra/enterprise/reportingReaders', () => ({ newestCommittedRuns: async () => ({ probes: h.runs.map((runId) => ({ rec: { runId } })), truncated: false }) }));
vi.mock('../../src/infra/enterprise/shardedSnapshot', () => ({ materializeShardedSnapshot: async (_kv: unknown, runId: string) => h.snapshot(runId) }));
vi.mock('../../src/infra/enterprise/evaluationPolicy', () => ({ resolveEvaluationPolicy: async () => h.policy() }));

import { bindingFor, bindingNowOf, sealReview, decideSeal } from '../../src/infra/enterprise/attestationService';
import { attestationDisplay } from '../../src/domain/enterprise/attestation/display';

const RUN = 'job_0001', HASH = 'a'.repeat(64), POLICY_HASH = 'b'.repeat(64);
const SECRET = 'SECRET_USER_PAYLOAD_jane.doe@example.com_ap1_pseudonym';
class StorageTimeoutError extends Error { constructor() { super(`timeout reading ${SECRET}`); this.name = 'StorageTimeoutError'; } }

function memoryKv(): KvStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => { data.set(k, JSON.parse(JSON.stringify(v))); },
    delete: async (k) => { data.delete(k); },
    list: async (prefix) => ({ keys: [...data.keys()].filter((k) => k.startsWith(prefix)).sort(), nextCursor: null }),
  };
}
const okPorts = { anchorOf: async () => 'ANCHOR_VERIFIED' as const };
const noSensitive = (v: unknown) => { const t = JSON.stringify(v); expect(t).not.toContain('SECRET'); expect(t).not.toContain('jane.doe'); expect(t).not.toContain('ap1_'); expect(t).not.toContain('timeout reading'); };

beforeEach(() => {
  h.runs = [RUN];
  h.snapshot = () => ({ status: 'OK', contentHash: HASH });
  h.policy = () => ({ policy: { policyId: 'firsttry-default-risk', version: 1, contentHash: POLICY_HASH }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: null });
});

describe('catch 1: unreadable chain anchor -> ANCHOR_UNVERIFIABLE (never verified), with a typed, privacy-safe diagnostic', () => {
  it('bindingFor: a throwing anchor port records ANCHOR_UNVERIFIABLE + ANCHOR_READ_FAILED and carries only the Error class name', async () => {
    const r = await bindingFor(memoryKv(), RUN, { anchorOf: async () => { throw new StorageTimeoutError(); } });
    expect(r.status).toBe('OK'); if (r.status !== 'OK') return;
    expect(r.binding.runAnchorState).toBe('ANCHOR_UNVERIFIABLE'); expect(r.binding.runAnchorState).not.toBe('ANCHOR_VERIFIED');
    expect(r.diagnostics).toEqual([{ code: 'ANCHOR_READ_FAILED', cause: 'READ_THREW', detail: 'StorageTimeoutError' }]);
    noSensitive(r);
  });
  it('a readable anchor is passed through unchanged and carries no diagnostic (control)', async () => {
    const r = await bindingFor(memoryKv(), RUN, okPorts);
    expect(r.status === 'OK' && r.binding.runAnchorState).toBe('ANCHOR_VERIFIED'); expect(r.status === 'OK' && r.diagnostics).toEqual([]);
  });
  it('a non-Error throw (string with user data) yields the generic class name, never the thrown value', async () => {
    const r = await bindingFor(memoryKv(), RUN, { anchorOf: async () => { throw SECRET; } });
    expect(r.status === 'OK' && r.diagnostics).toEqual([{ code: 'ANCHOR_READ_FAILED', cause: 'READ_THREW', detail: 'UnknownError' }]); noSensitive(r);
  });
  it('an Error whose name is not a plain identifier (carries data) is reduced to the generic class name', async () => {
    const e = new Error('x'); e.name = SECRET;
    const r = await bindingFor(memoryKv(), RUN, { anchorOf: async () => { throw e; } });
    expect(r.status === 'OK' && r.diagnostics).toEqual([{ code: 'ANCHOR_READ_FAILED', cause: 'READ_THREW', detail: 'UnknownError' }]); noSensitive(r);
  });
  it('sealReview with an unreadable anchor stores ANCHOR_UNVERIFIABLE in the ledger entry (never VERIFIED) and reports the diagnostic', async () => {
    const kv = memoryKv();
    const r = await sealReview(kv, '2026-12-01T00:00:00.000Z', 'ap1_sealer', { runId: RUN, expectedSeq: 0 }, { anchorOf: async () => { throw new StorageTimeoutError(); } });
    expect(r.status).toBe('APPLIED'); if (r.status === 'REFUSED') return;
    expect(r.entry.runAnchorState).toBe('ANCHOR_UNVERIFIABLE');
    expect([...kv.data.values()].every((v: any) => v.runAnchorState === 'ANCHOR_UNVERIFIABLE')).toBe(true);
    expect(r.diagnostics).toEqual([{ code: 'ANCHOR_READ_FAILED', cause: 'READ_THREW', detail: 'StorageTimeoutError' }]);
    noSensitive(r.diagnostics); expect(JSON.stringify([...kv.data.values()])).not.toContain('SECRET');
  });
  it('decideSeal with an unreadable anchor REFUSES ATTEST (ANCHOR_NOT_VERIFIED, nothing written) but a REJECT is recorded as ANCHOR_UNVERIFIABLE (never VERIFIED)', async () => {
    const kv = memoryKv(); const t = '2026-12-01T00:00:00.000Z';
    expect((await sealReview(kv, t, 'ap1_sealer', { runId: RUN, expectedSeq: 0 }, okPorts)).status).toBe('APPLIED'); const before = kv.data.size;
    const bad = { anchorOf: async () => { throw new StorageTimeoutError(); } };
    expect(await decideSeal(kv, t, 'ap1_other', { sealSeq: 1, outcome: 'ATTEST', expectedSeq: 1 }, bad)).toMatchObject({ status: 'REFUSED', code: 'ANCHOR_NOT_VERIFIED' }); expect(kv.data.size).toBe(before);
    const d = await decideSeal(kv, t, 'ap1_other', { sealSeq: 1, outcome: 'REJECT', expectedSeq: 1 }, bad);
    expect(d.status).toBe('APPLIED'); if (d.status === 'REFUSED') return;
    expect(d.entry.runAnchorState).toBe('ANCHOR_UNVERIFIABLE'); expect(d.diagnostics?.[0]?.code).toBe('ANCHOR_READ_FAILED');
  });
});

describe('catch 2: unreadable run evidence -> NOT readable (never matching), decisions refused', () => {
  it('bindingNowOf: a throwing snapshot read is runReadable=false and runHashMatches=false with a typed diagnostic', async () => {
    h.snapshot = () => { throw new StorageTimeoutError(); };
    const b = await bindingNowOf(memoryKv(), { runId: RUN, runContentHash: HASH, policy: { policyContentHash: POLICY_HASH } });
    expect(b).toMatchObject({ runReadable: false, runHashMatches: false, policyReadable: true, policyHashMatches: true });
    expect(b.diagnostics).toEqual([{ code: 'RUN_EVIDENCE_NOT_READABLE', cause: 'READ_THREW', detail: 'StorageTimeoutError' }]); noSensitive(b);
  });
  it('bindingNowOf: a non-OK snapshot status is runReadable=false with STATUS_NOT_OK and no detail', async () => {
    h.snapshot = () => ({ status: 'NOT_AVAILABLE', reason: SECRET });
    const b = await bindingNowOf(memoryKv(), { runId: RUN, runContentHash: HASH, policy: { policyContentHash: POLICY_HASH } });
    expect(b).toMatchObject({ runReadable: false, runHashMatches: false });
    expect(b.diagnostics).toEqual([{ code: 'RUN_EVIDENCE_NOT_READABLE', cause: 'STATUS_NOT_OK', detail: null }]); noSensitive(b);
  });
  it('a readable, unchanged run and policy report matching and no diagnostics (control)', async () => {
    expect(await bindingNowOf(memoryKv(), { runId: RUN, runContentHash: HASH, policy: { policyContentHash: POLICY_HASH } })).toEqual({ runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: true, diagnostics: [] });
  });
  it('a changed run hash is runReadable=true and runHashMatches=false (changed is distinguishable from unreadable)', async () => {
    h.snapshot = () => ({ status: 'OK', contentHash: 'c'.repeat(64) });
    expect(await bindingNowOf(memoryKv(), { runId: RUN, runContentHash: HASH, policy: { policyContentHash: POLICY_HASH } })).toMatchObject({ runReadable: true, runHashMatches: false });
  });
  it('decideSeal refuses (RUN_NOT_READABLE, nothing written) when the run evidence is no longer readable', async () => {
    const kv = memoryKv(); const t = '2026-12-01T00:00:00.000Z';
    await sealReview(kv, t, 'ap1_sealer', { runId: RUN, expectedSeq: 0 }, okPorts); const before = kv.data.size;
    h.snapshot = () => ({ status: 'NOT_AVAILABLE' });
    const d = await decideSeal(kv, t, 'ap1_other', { sealSeq: 1, outcome: 'ATTEST', expectedSeq: 1 }, okPorts);
    expect(d).toMatchObject({ status: 'REFUSED', code: 'RUN_NOT_READABLE' }); expect(kv.data.size).toBe(before);
  });
});

describe('catch 3: unreadable policy -> NOT readable; never a proven changed policy, never matching, never an attestation', () => {
  const sealed = { runId: RUN, runContentHash: HASH, policy: { policyContentHash: POLICY_HASH } };
  it('a throwing policy read is policyReadable=false (policyHashMatches=false) with a typed diagnostic', async () => {
    h.policy = () => { throw new StorageTimeoutError(); };
    const b = await bindingNowOf(memoryKv(), sealed);
    expect(b).toMatchObject({ runReadable: true, runHashMatches: true, policyReadable: false, policyHashMatches: false });
    expect(b.diagnostics).toEqual([{ code: 'POLICY_NOT_READABLE', cause: 'READ_THREW', detail: 'StorageTimeoutError' }]); noSensitive(b);
  });
  it('a resolver FALLBACK to the default (selection unreadable or invalid) is NOT the policy in force: policyReadable=false, not "changed"', async () => {
    h.policy = () => ({ policy: { policyId: 'firsttry-default-risk', version: 1, contentHash: 'd'.repeat(64) }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: 'SELECTED_POLICY_UNREADABLE' });
    const b = await bindingNowOf(memoryKv(), sealed);
    expect(b).toMatchObject({ policyReadable: false, policyHashMatches: false });
    expect(b.diagnostics).toEqual([{ code: 'POLICY_NOT_READABLE', cause: 'SELECTION_FALLBACK', detail: 'SELECTED_POLICY_UNREADABLE' }]);
  });
  it('a free-text fallback reason is not copied into the diagnostic', async () => {
    h.policy = () => ({ policy: { policyId: 'p', version: 1, contentHash: 'd'.repeat(64) }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: `bad ${SECRET}` });
    const b = await bindingNowOf(memoryKv(), sealed); expect(b.diagnostics[0].detail).toBe('UNRECOGNISED_REASON'); noSensitive(b);
  });
  it('a genuinely CHANGED policy stays distinguishable: policyReadable=true, policyHashMatches=false', async () => {
    h.policy = () => ({ policy: { policyId: 'cust', version: 1, contentHash: 'e'.repeat(64) }, source: 'AUTHORED', selectionSeq: 1, selectionHash: 'f'.repeat(64), fallbackReason: null });
    expect(await bindingNowOf(memoryKv(), sealed)).toMatchObject({ policyReadable: true, policyHashMatches: false, diagnostics: [] });
  });
  it('display: an unreadable policy says NOT READABLE and never CHANGED; a changed policy still says CHANGED', () => {
    const seal = { sealSeq: 1, runId: RUN, runContentHash: HASH, policy: { policyId: 'p', policyVersion: 1, policyContentHash: POLICY_HASH, source: 'DEFAULT' as const }, sealedAtUtc: 't', runAnchorStateAtSeal: 'ANCHOR_UNVERIFIABLE' as const, state: 'OPEN' as const, decisionSeq: null, decidedAtUtc: null, separation: 'NOT_DECIDED' as const };
    const view = (b: { runReadable: boolean; runHashMatches: boolean; policyReadable: boolean; policyHashMatches: boolean }) => JSON.stringify(attestationDisplay({ ledgerOk: true, reasons: [], headSeq: 1, total: 1, seals: [{ ...seal, bindingNow: b }] }));
    const unreadable = view({ runReadable: true, runHashMatches: true, policyReadable: false, policyHashMatches: false });
    expect(unreadable).toMatch(/policy NOT READABLE/); expect(unreadable).not.toMatch(/policy CHANGED/); expect(unreadable).toMatch(/Open, no longer matches/); expect(unreadable).toMatch(/attestation of this seal is refused/);
    expect(view({ runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: false })).toMatch(/policy CHANGED/);
    expect(view({ runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: true })).toMatch(/Open, waiting for a different person/);
  });
  it('sealReview refuses POLICY_NOT_READABLE (nothing written) when the policy read fails or falls back; it never binds the fallback default as the policy in force', async () => {
    for (const mode of ['throw', 'fallback']) {
      h.policy = mode === 'throw' ? () => { throw new StorageTimeoutError(); } : () => ({ policy: { policyId: 'firsttry-default-risk', version: 1, contentHash: POLICY_HASH }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: 'SELECTION_UNREADABLE' });
      const kv = memoryKv();
      const r = await sealReview(kv, '2026-12-01T00:00:00.000Z', 'ap1_sealer', { runId: RUN, expectedSeq: 0 }, okPorts);
      expect(r, mode).toMatchObject({ status: 'REFUSED', code: 'POLICY_NOT_READABLE' }); expect(kv.data.size).toBe(0); noSensitive(r);
    }
  });
  it('decideSeal refuses POLICY_NOT_READABLE (not POLICY_CHANGED_SINCE_SEAL, not APPLIED) when the policy became unreadable after the seal', async () => {
    const kv = memoryKv(); const t = '2026-12-01T00:00:00.000Z';
    expect((await sealReview(kv, t, 'ap1_sealer', { runId: RUN, expectedSeq: 0 }, okPorts)).status).toBe('APPLIED'); const before = kv.data.size;
    h.policy = () => ({ policy: { policyId: 'firsttry-default-risk', version: 1, contentHash: 'd'.repeat(64) }, source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: 'SELECTED_POLICY_UNREADABLE' });
    for (const outcome of ['ATTEST', 'REJECT'] as const) {
      const d = await decideSeal(kv, t, 'ap1_other', { sealSeq: 1, outcome, expectedSeq: 1 }, okPorts);
      expect(d, outcome).toMatchObject({ status: 'REFUSED', code: 'POLICY_NOT_READABLE' });
    }
    h.policy = () => { throw new StorageTimeoutError(); };
    expect(await decideSeal(kv, t, 'ap1_other', { sealSeq: 1, outcome: 'ATTEST', expectedSeq: 1 }, okPorts)).toMatchObject({ status: 'REFUSED', code: 'POLICY_NOT_READABLE' });
    expect(kv.data.size).toBe(before);
  });
});
