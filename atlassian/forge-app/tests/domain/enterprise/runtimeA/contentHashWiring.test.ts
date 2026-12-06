/** Integration A item 5: contentHashV2 is computed at snapshot build for NEW snapshots and stored ALONGSIDE (pointer + history entry); canonicalHash, snapshot bytes and chain entries are untouched. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', async () => (await import('../../../support/scale/product.mts')).resolverMock());

import { createWorld } from '../../../support/scale/index.mts';
import { runReview, latestSnapshot, chainEntries } from '../../../support/scale/product.mts';
import { contentHashV2, storedContentHashV2 } from '../../../../src/domain/enterprise/contentHashV2';
import { canonicalizeToJSON } from '../../../../src/canonicalize';

const FX = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); H.world = createWorld({ tenant: 'small', onTick: (ms) => vi.setSystemTime(ms) }); });

describe('contentHashV2 at snapshot build', () => {
  it('a new snapshot gets the V2 hash in its pointer and history entry; the snapshot object, canonicalHash and chain entry are unchanged in shape and meaning', async () => {
    const r = await runReview(H.world, 'async');
    expect(r.status).toBe('COMPLETED');
    const snap = latestSnapshot(H.world); const { snapshotId, ...payload } = snap;
    const v2 = contentHashV2(payload); expect(v2.status).toBe('OK');
    const last = H.world.kvs.rawGet('ft:snapshot:last:v1'); const idx = H.world.kvs.rawGet('ft:snapshot:index:v1');
    expect(last.contentHashV2).toBe((v2 as any).hash); expect(idx.entries[0].contentHashV2).toBe((v2 as any).hash);
    expect(H.world.kvs.rawGet('ft:snapshot:latest:governance').contentHashV2).toBe((v2 as any).hash);
    expect(storedContentHashV2(payload)).toBeNull();                              // NOT written into the snapshot payload
    expect('contentHashV2' in payload).toBe(false);
    const recomputed = createHash('sha256').update(canonicalizeToJSON({ ...payload, canonicalHash: '' })).digest('hex');
    expect(payload.canonicalHash).toBe(recomputed);                                 // the historical formula still verifies
    expect(last.canonicalHash).toBe(payload.canonicalHash);
    for (const e of chainEntries(H.world)) { expect('kind' in e).toBe(false); expect(typeof e.snapshotKey).toBe('string'); }
  });
  it('two collections of an unchanged tenant: different canonicalHash, identical contentHashV2', async () => {
    await runReview(H.world, 'async'); await H.world.advance(3_600_000); await runReview(H.world, 'async');
    const idx = H.world.kvs.rawGet('ft:snapshot:index:v1').entries;
    expect(idx).toHaveLength(2);
    expect(idx[0].canonicalHash).not.toBe(idx[1].canonicalHash); expect(idx[0].contentHashV2).toBe(idx[1].contentHashV2);
  });
  it('a legacy snapshot is NOT ELIGIBLE and reading it never gives it a V2 hash', () => {
    const legacy = FX['ft:snapshot:governance:1796494736356'];
    expect(contentHashV2(legacy).status).toBe('NOT_ELIGIBLE');
    expect(FX['ft:snapshot:last:v1'].contentHashV2).toBeUndefined();
  });
});
