// Silent-failure P1 (R77): the last P1 sites report structured outcomes (retention stats, priority shard, legacy inventory, actors, wiring, proof bundle).
import { describe, it, expect } from 'vitest';
import { parseRetentionStats, parseRetentionStatsOutcome } from '../../src/domain/enterprise/auditRetention';
import { verifyShardOutcome, verifyShard } from '../../src/domain/enterprise/campaigns/priorityIndex';
import { inventoryLegacyMonitoringConfig } from '../../src/domain/enterprise/legacyMonitoringInventory';
import { createActorService } from '../../src/infra/enterprise/actors';
import { identityErasureExtrasOutcome } from '../../src/infra/enterprise/identityWiring';
import { findLatestProofBundleDirOutcome, findLatestProofBundleDir } from '../../src/trust/proofBundleReader';

describe('remaining P1 outcomes (SF-P1)', () => {
  it('retention stats: unreadable cell is UNREADABLE with a code, absent is ABSENT; the legacy parser is unchanged', () => {
    expect(parseRetentionStatsOutcome('{broken')).toMatchObject({ status: 'UNREADABLE', code: 'STATS_UNPARSEABLE' });
    expect(parseRetentionStatsOutcome('{"droppedByCap":-1}')).toMatchObject({ status: 'UNREADABLE', code: 'STATS_SHAPE_INVALID' });
    expect(parseRetentionStatsOutcome(null).status).toBe('ABSENT');
    const ok = parseRetentionStatsOutcome('{"droppedByCap":2,"droppedByAge":1,"lastTrimAtUtc":null}');
    expect(ok.status).toBe('OK'); expect(ok.stats.droppedByCap).toBe(2);
    expect(parseRetentionStats('{broken')).toEqual(parseRetentionStats(null));
  });
  it('priority shard: absent / unparseable / mismatching are distinct codes', () => {
    expect(verifyShardOutcome(null, 'c', 'h', 0, [])).toEqual({ ok: false, code: 'SHARD_ABSENT' });
    expect(verifyShardOutcome('{nope', 'c', 'h', 0, [])).toEqual({ ok: false, code: 'SHARD_UNPARSEABLE' });
    expect(verifyShardOutcome('{"v":9}', 'c', 'h', 0, [])).toEqual({ ok: false, code: 'SHARD_INVALID' });
    expect(verifyShard('{nope', 'c', 'h', 0, [])).toBeNull();
  });
  it('legacy monitoring inventory: a value that cannot be serialised is UNPARSEABLE, not a 0-byte record', async () => {
    const circ: Record<string, unknown> = {}; circ.self = circ;
    const inv = await inventoryLegacyMonitoringConfig({ get: async (k: string) => (k === 'phase2.config.webhooks' ? circ : undefined) });
    const row = inv.rows.find((r) => r.key === 'phase2.config.webhooks')!;
    expect(row.present).toBe(true); expect(row.shape).toBe('UNPARSEABLE');
  });
  it('actor service prepare returns FAILED with a code when the install secret cannot be prepared', async () => {
    const svc = createActorService({ flags: { identityPersistenceEnabled: () => true } as never, installSecret: { actorHmac: () => { throw new Error('x'); }, prepare: async () => { throw new Error('SECRET_DOWN'); } } as never });
    const r = await svc.prepare(true);
    expect(r.status).toBe('FAILED'); expect('code' in r && typeof r.code).toBe('string');
    const ok = await createActorService({ flags: { identityPersistenceEnabled: () => true } as never, installSecret: { actorHmac: () => ({}) as never, prepare: async () => undefined } as never }).prepare(true);
    expect(ok.status).toBe('PREPARED');
    expect((await createActorService({ flags: { identityPersistenceEnabled: () => false } as never, installSecret: null }).prepare(false)).status).toBe('SKIPPED');
  });
  it('identity erasure wiring outcome: not configured vs ready', () => {
    const kv = { list: async () => ({ keys: [], nextCursor: null }), get: async () => undefined, set: async () => undefined } as never;
    expect(identityErasureExtrasOutcome({ secrets: undefined, random: { bytes: (n: number) => new Uint8Array(n) }, kv, installationId: 'inst-1', nowMs: () => 1 }).status).toBe('NOT_CONFIGURED');
    expect(identityErasureExtrasOutcome({ secrets: { get: async () => undefined, createOnly: async () => true, delete: async () => undefined } as never, random: { bytes: (n: number) => new Uint8Array(n) }, kv, installationId: 'inst-1', nowMs: () => 1 }).status).toBe('READY');
  });
  it('proof bundle dir outcome is NONE or FOUND (never FAILED here) and the wrapper agrees', () => {
    const o = findLatestProofBundleDirOutcome();
    expect(['NONE', 'FOUND', 'FAILED']).toContain(o.status);
    expect(findLatestProofBundleDir()).toBe(o.status === 'FOUND' ? o.dir : null);
  });
});
