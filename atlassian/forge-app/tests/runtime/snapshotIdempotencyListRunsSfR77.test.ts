// R77: listRuns built its prefix from an empty key segment (rejected), so the "already ran today" check could never see a stored run.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const KV = vi.hoisted(() => ({ m: new Map<string, unknown>(), listThrows: false, captures: 0 }));
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k: string) => (KV.m.has(k) ? KV.m.get(k) : undefined),
    set: async (k: string, v: unknown) => { KV.m.set(k, v); },
    delete: async (k: string) => { KV.m.delete(k); },
  };
  return { kvs, default: kvs };
});
vi.mock('../../src/infra/list_by_prefix', () => ({
  listByPrefix: async (prefix: string) => { if (KV.listThrows) throw new Error('LIST_DOWN'); return [...KV.m.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })); },
}));
vi.mock('../../src/phase6/snapshot_capture', () => ({
  SnapshotCapturer: class {
    constructor(private t: string, private c: string, private type: string) {}
    async capture(startedAt: string) {
      KV.captures++;
      const d = new Date(); d.setHours(0, 0, 0, 0);
      return { snapshot: null, run: { tenant_id: this.t, cloud_id: this.c, run_id: `run-${KV.captures}`, scheduled_for: this.type === 'daily' ? d.toISOString() : startedAt, snapshot_type: this.type, started_at: startedAt, finished_at: startedAt, status: 'SUCCESS', error_code: 'NONE', api_calls_made: 0, rate_limit_hits_count: 0, duration_ms: 0 } };
    }
  },
}));

import { handle as daily } from '../../src/scheduled/snapshot_daily';
import { SnapshotRunStorage } from '../../src/phase6/snapshot_storage';

beforeEach(() => { KV.m.clear(); KV.listThrows = false; KV.captures = 0; });

describe('daily snapshot idempotency (R77)', () => {
  it('a second same-day run is skipped with a recorded reason; the stored run is listed', async () => {
    const first: any = await daily({}, { cloudId: 'cloud-1' });
    expect(first.statusCode).toBe(200); expect(first.skipped).toBeUndefined(); expect(KV.captures).toBe(1);
    const listed = await new SnapshotRunStorage('cloud-1', 'cloud-1').listRuns({ snapshot_type: 'daily' });
    expect(listed.list_error).toBeUndefined(); expect(listed.items.map((r) => r.run_id)).toEqual(['run-1']);
    const second: any = await daily({}, { cloudId: 'cloud-1' });
    expect(second.skipped).toBe('ALREADY_RAN'); expect(KV.captures).toBe(1);
  });
  it('when the listing fails the check is IDEMPOTENCY_CHECK_UNAVAILABLE and the run proceeds', async () => {
    KV.listThrows = true;
    const r: any = await daily({}, { cloudId: 'cloud-1' });
    expect(r.statusCode).toBe(200); expect(r.idempotencyCheck).toBe('IDEMPOTENCY_CHECK_UNAVAILABLE'); expect(r.idempotencyCode).toBeTruthy(); expect(KV.captures).toBe(1);
  });
});
