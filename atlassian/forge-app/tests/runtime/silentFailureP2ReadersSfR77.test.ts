// Silent-failure P2 (R77): an unreadable remediation ledger is a fault (UNAVAILABLE); the collection core reports an unpersisted error and an uncleared one.
import { describe, it, expect, vi } from 'vitest';

const KV = vi.hoisted(() => ({ m: new Map<string, unknown>(), failSet: null as RegExp | null, failDelete: false }));
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k: string) => (KV.m.has(k) ? JSON.parse(JSON.stringify(KV.m.get(k))) : undefined),
    set: async (k: string, v: unknown) => { if (KV.failSet && KV.failSet.test(k)) throw new Error('KVS_SET_DOWN'); KV.m.set(k, JSON.parse(JSON.stringify(v))); },
    delete: async (k: string) => { if (KV.failDelete) throw new Error('KVS_DELETE_DOWN'); KV.m.delete(k); },
  };
  return { kvs, default: kvs };
});
vi.mock('../../src/infra/enterprise/decisionPorts', async (orig) => ({ ...(await orig<any>()), nextItemIds: async () => ({ ids: ['rvw_' + 'a'.repeat(32)], next: null }) }));

import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { ledgerKey } from '../../src/domain/enterprise/remediationDiscovery';
import { createRemediationHistoryReader } from '../../src/infra/enterprise/remediationHistoryReader';
import { collectSnapshotCore } from '../../src/status/collectSnapshotCore';

const ID = 'rvw_' + 'a'.repeat(32);
describe('remediation history reader: ledger cell (SF-P2)', () => {
  it('a ledger cell that does not parse reads as UNAVAILABLE, not as an item without a ledger', async () => {
    const s = new InMemoryGovernanceStore();
    (s as unknown as { cells: Map<string, { value: string; version: number }> }).cells.set(ledgerKey(ID), { value: '{broken', version: 1 });
    const r: any = await createRemediationHistoryReader({ governance: s, campaigns: {} as any, nowMs: () => 0 }).load(100);
    expect(r.status).toBe('OK'); expect(r.items).toHaveLength(1); expect(r.items[0]).toMatchObject({ reviewItemId: ID, state: 'UNAVAILABLE', events: [] });
  });
});

describe('collectSnapshotCore: error record handling (SF-P2)', () => {
  const ctx = { cloudId: 'cloud-sf-p2', accountId: 'acc' } as never;
  it('a successful run whose previous error could not be cleared says so', async () => {
    KV.m.clear(); KV.failSet = null; KV.failDelete = true;
    const snap: any = await collectSnapshotCore(ctx, 'req-1'); KV.failDelete = false;
    expect(snap.snapshotId).toBeTypeOf('string'); expect(snap.lastErrorClearFailed).toBe(true);
    KV.m.clear(); const ok: any = await collectSnapshotCore(ctx, 'req-2'); expect(ok.lastErrorClearFailed).toBeUndefined();
  });
  it('a failed run whose error record could not be stored is flagged on the thrown error', async () => {
    KV.m.clear(); KV.failDelete = false; KV.failSet = /./;   // every write fails: the collection fails and so does the error record
    const e: any = await collectSnapshotCore(ctx, 'req-3').catch((x) => x); KV.failSet = null;
    expect(e).toBeInstanceOf(Error); expect(e.errorPersisted).toBe(false);
  });
});
