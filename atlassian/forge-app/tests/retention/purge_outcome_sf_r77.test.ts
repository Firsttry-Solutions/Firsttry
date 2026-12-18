// Silent-failure P1 (R77): purgeExpiredSnapshots must report a structured outcome, not a bare count that hides a failed purge.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = { throwOnQuery: false, deleted: [] as string[], rows: [] as Array<{ key: string }> };
vi.mock('@forge/kvs', () => {
  const WhereConditions = { beginsWith: (p: string) => ({ p }) };
  const kvs = {
    query: () => {
      const q: any = {
        where: () => q, limit: () => q, cursor: () => q,
        getMany: async () => { if (state.throwOnQuery) throw new Error('kvs down'); return { results: state.rows, nextCursor: undefined }; },
      };
      return q;
    },
    delete: async (k: string) => { state.deleted.push(k); },
    get: async () => undefined, set: async () => undefined,
  };
  return { kvs, default: kvs, WhereConditions };
});

import { purgeExpiredSnapshotsOutcome, purgeExpiredSnapshots } from '../../src/infra/retention';

describe('purgeExpiredSnapshotsOutcome (SF-P1)', () => {
  beforeEach(() => { state.throwOnQuery = false; state.deleted = []; state.rows = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('reports FAILED with a code when the listing throws (not a silent zero)', async () => {
    state.throwOnQuery = true;
    const out = await purgeExpiredSnapshotsOutcome(Date.now());
    expect(out.status).toBe('FAILED');
    expect(out.removed).toBe(0);
    expect(out.code).toBeTruthy();
  });

  it('reports OK with the removed count on success', async () => {
    const out = await purgeExpiredSnapshotsOutcome(Date.now());
    expect(out).toEqual({ status: 'OK', removed: 0 });
  });

  it('legacy wrapper still returns the count and never throws', async () => {
    state.throwOnQuery = true;
    await expect(purgeExpiredSnapshots(Date.now())).resolves.toBe(0);
  });
});
