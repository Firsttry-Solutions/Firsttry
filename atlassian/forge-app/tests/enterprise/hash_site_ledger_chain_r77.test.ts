/**
 * Backbone ledger (src/backbone/ledger.ts) hash site, driven against a JSON-faithful in-memory kvs: blocks stored before hv:2 must still verify,
 * and a payload edit must be detected. (The suite-wide kvs fake is replaced here so that stored values are real JSON text, as in Forge.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'crypto';

const store = new Map<string, string>();
vi.mock('@forge/kvs', () => ({ kvs: { get: async (k: string) => store.get(k), set: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } } }));

import { appendLedgerBlock_v1, verifyLedgerFull_v1 } from '../../src/backbone/ledger';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const snap = (siteId: string, n: number) => ({ meta: { siteId }, diff: { totalChanges: n }, metrics: { riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 0 } });
beforeEach(() => store.clear());

describe('backbone ledger payload hash (flat payload: hv:2 text == legacy text)', () => {
  it('a block written before hv:2 (payloadHash = sha256 of the literal legacy text) verifies', async () => {
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'h0', totalChanges: 2, riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 0 };
    const literal = '{"riskScore":1,"schemaVersion":"ft-ledger-snapshot@1","shadowAdmins":0,"snapshotHash":"h0","totalChanges":2,"unresolvedDrifts":0}';
    const payloadHash = sha(literal);
    const block = { blockType: 'SNAPSHOT', sequenceId: 1, segmentId: '2025Q1', observedAtUtc: '2025-01-01T00:00:00.000Z', payloadHash, chainHash: sha(payloadHash + '\n'), payload, previousBlockKey: null };
    store.set('ft:ledger:v1:old-site:head', JSON.stringify(block));
    expect((await verifyLedgerFull_v1('old-site')).status).toBe('OK_VERIFIED');
  });
  it('a payload edit is detected (stored block with a changed field)', async () => {
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'h0', totalChanges: 2, riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 0 };
    const literal = '{"riskScore":1,"schemaVersion":"ft-ledger-snapshot@1","shadowAdmins":0,"snapshotHash":"h0","totalChanges":2,"unresolvedDrifts":0}';
    const block = { sequenceId: 1, payloadHash: sha(literal), payload: { ...payload, shadowAdmins: 5 }, previousBlockKey: null };
    store.set('ft:ledger:v1:t-site:head', JSON.stringify(block));
    expect(await verifyLedgerFull_v1('t-site')).toMatchObject({ status: 'FAIL_MISMATCH' });
  });
  it('append stores a block whose payloadHash equals the sha256 of the legacy text for the same flat payload', async () => {
    await appendLedgerBlock_v1({ snapshot: snap('new-site', 2), snapshotHash: 'h1', blockType: 'SNAPSHOT' });
    const keys = [...store.keys()].filter((k) => k.includes(':b:'));
    expect(keys).toHaveLength(1);
    const blk = JSON.parse(store.get(keys[0])!);
    expect(blk.payloadHash).toBe(sha('{"riskScore":1,"schemaVersion":"ft-ledger-snapshot@1","shadowAdmins":0,"snapshotHash":"h1","totalChanges":2,"unresolvedDrifts":0}'));
    // the stored (non-head) block verifies; blocks reachable only from the head are checked by verifyLedgerFull_v1
    const head = JSON.parse(store.get('ft:ledger:v1:new-site:head')!);
    expect(head.payloadHash).toBe(blk.payloadHash);
    // R77-CONV-12: this assertion pinned the DEFECT (v1 head stored without payload, so verification recomputed the hash of {}). Blocks are now
    // blockSchemaVersion 2 and the head keeps the payload; the payload hash text is unchanged (asserted above). See tests/enterprise/conv12_ledger_chain_r77.test.ts.
    expect(head.blockSchemaVersion).toBe(2);
    expect(head.payload).toEqual(blk.payload);
  });
});
