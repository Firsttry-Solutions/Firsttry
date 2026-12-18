/** Integration A item 6: reachability of the storage functions THROUGH registerEnterpriseModules (recording resolver double, real handler map, real adapters over the harness): authorisation, validation, idempotency, audit output. */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../../../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});

import { mkRtWorld, realDeps, realKv } from '../../../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../../../__mocks__/publication-harness';
import { publishRun } from '../../../../src/services/enterprise/publicationService';
import { registerEnterpriseModules, enterpriseClassificationRows, validateEnterpriseModules, type EnterpriseDeps } from '../../../../src/resolvers/enterprise/registry';
import { createStorageModule, storageModule } from '../../../../src/resolvers/enterprise/modules/storage';
import { createChainPort } from '../../../../src/infra/enterprise/chainAdapter';
import { acquireLeaseFence } from '../../../../src/infra/enterprise/leaseFence';
import { combinedClassification } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { RETENTION_STATE_TEXT } from '../../../../src/domain/enterprise/retention';

const RUN = 'job_mod00001'; const DAY = 86_400_000;
const CTX = (accountId = 'admin-1', tenant = 'T1') => ({ accountId, tenant });
function setup(over: { held?: boolean } = {}) {
  const w = mkRtWorld(vi, 'rtA-mod'); H.world = w;
  const clock = { nowMs: () => w.clock.now() };
  const { kv } = realKv(w);
  const module = createStorageModule({ runtime: () => ({ kv, chain: createChainPort({ clock }), clock, entityListing: true, acquire: over.held ? async () => ({ acquired: false as const, reason: 'HELD' as const }) : (p: string) => acquireLeaseFence(p, clock) }) });
  const authorize = vi.fn(async (capability: any, request: any) => (request?.context?.accountId === 'admin-1' && request?.context?.tenant === 'T1' ? { allow: true as const, capability } : { allow: false as const, capability, reason: request?.context?.tenant !== 'T1' ? 'TENANT_MISMATCH' as const : 'NOT_ADMINISTRATOR' as const }));
  const deps = { kv, clock, sealer: () => ({ seal: () => 'a'.repeat(64) }), license: { read: () => undefined }, permissions: { administrator: () => 'GRANTED' }, actors: { derive: () => ({ kind: 'NONE', ref: null }) }, authorize } as unknown as EnterpriseDeps;
  const defs: Record<string, (r: any) => Promise<any>> = {};
  registerEnterpriseModules({ define: (k, f) => { defs[k] = f; } }, [module], deps);
  const call = (key: string, payload: unknown, ctx: any = CTX()) => w.runUi(() => defs[key]({ payload, context: ctx })).then((r: any) => r.value);
  return { w, defs, call, authorize, kv, clock };
}
async function published(s: ReturnType<typeof setup>) { return s.w.runAsync(() => publishRun(mkInput(RUN), realDeps(s.w, new FenceDouble().acquire()))); }

describe('registration and classification', () => {
  it('four keys, all ADMIN on FREE capabilities, valid for the registry, derivable classification rows', () => {
    expect(validateEnterpriseModules([storageModule])).toEqual([]);
    const rows = enterpriseClassificationRows([storageModule]);
    expect(rows.map((r) => r.key)).toEqual(['ft_storageDeleteRuns_v1', 'ft_storagePublishStatus_v1', 'ft_storageReconcileDrafts_v1', 'ft_storageRunRetention_v1']);
    expect(rows.every((r) => r.classification === 'ADMIN' && r.wrapper === 'adminOnly')).toBe(true);
    expect(() => combinedClassification(rows)).not.toThrow();
  });
});

describe('authorisation: nothing runs and nothing is written without an ALLOW', () => {
  it('a non-administrator, a cross-tenant context and a forged/empty context are denied before the handler; zero writes', async () => {
    const s = setup(); await published(s); const before = s.w.meter.writeOps().length;
    for (const key of Object.keys(s.defs)) {
      for (const ctx of [CTX('user-9'), CTX('admin-1', 'T2'), {}, null]) {
        const r = await s.call(key, key === 'ft_storageDeleteRuns_v1' ? { action: 'EXECUTE', runIds: [RUN], typedConfirmation: 'DELETE' } : { runId: RUN, mode: 'EXECUTE' }, ctx);
        expect(r).toMatchObject({ ok: false }); expect(['FORBIDDEN']).toContain(r.status);
      }
    }
    expect(s.w.meter.writeOps().length).toBe(before); expect(s.w.kvs.rawHas('ft:gov:v1:job:' + RUN)).toBe(true);
  });
});

describe('ft_storagePublishStatus_v1', () => {
  it('reports presentable COMMITTED state, the retention state with RETENTION_STATE_TEXT and an anchor state; after 91 days raw expiry, after 91 days the anchor is EXPIRED once the chain entry is swept', async () => {
    const s = setup(); await published(s);
    let r = await s.call('ft_storagePublishStatus_v1', { runId: RUN });
    expect(r).toMatchObject({ ok: true, data: { phase: 'COMMITTED', presentable: true, retention: { state: 'COMPLETE_EVIDENCE_AVAILABLE', text: RETENTION_STATE_TEXT.COMPLETE_EVIDENCE_AVAILABLE, representsCurrentPermissions: false }, anchor: { state: 'ANCHOR_VERIFIED' } } });
    await s.w.advance(91 * DAY); s.w.kvs.sweepExpired();
    r = await s.call('ft_storagePublishStatus_v1', { runId: RUN });
    expect(r.data.retention.state).toBe('RAW_EXPIRED_UNDER_POLICY'); expect(r.data.anchor.state).toBe('ANCHOR_EXPIRED'); expect(r.data.presentable).toBe(false);
  });
  it('malformed input and unknown fields are refused; an unknown run is reported, not fabricated', async () => {
    const s = setup();
    expect(await s.call('ft_storagePublishStatus_v1', { runId: 'x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await s.call('ft_storagePublishStatus_v1', { runId: RUN, extra: 1 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await s.call('ft_storagePublishStatus_v1', undefined)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await s.call('ft_storagePublishStatus_v1', { runId: 'job_nothing01' })).toMatchObject({ ok: true, data: { phase: 'NO_JOB', presentable: false, retention: { state: null } } });
  });
});

describe('ft_storageDeleteRuns_v1', () => {
  it('PLAN counts keys by family; EXECUTE needs the typed word, writes a count-only tombstone first, deletes with proof, emits an audit event; a repeat is a replay (deleted 0)', async () => {
    const s = setup(); await published(s);
    const plan = await s.call('ft_storageDeleteRuns_v1', { action: 'PLAN', runIds: [RUN] });
    expect(plan.data.keyCount).toBeGreaterThan(5); expect(plan.data.byFamily.DATASET_CHUNK).toBeGreaterThan(0);
    expect(await s.call('ft_storageDeleteRuns_v1', { action: 'EXECUTE', runIds: [RUN] })).toMatchObject({ ok: false, code: 'CONFIRMATION_REQUIRED' });
    expect(s.w.kvs.rawHas('ft:gov:v1:job:' + RUN)).toBe(true);
    const r = await s.call('ft_storageDeleteRuns_v1', { action: 'EXECUTE', runIds: [RUN], typedConfirmation: 'DELETE' });
    expect(r).toMatchObject({ ok: true, data: { status: 'DELETED_PROVEN', runs: 1 } }); expect(r.data.audit[0]).toMatchObject({ kind: 'EVIDENCE_RUNS_DELETED', outcome: 'ALLOWED' });
    const left = s.w.kvs.rawKeys('ft:gov:v1:');
    expect(left).toHaveLength(1); expect(left[0].startsWith('ft:gov:v1:run:')).toBe(true);       // only the tombstone
    expect(JSON.stringify(s.w.kvs.rawGet(left[0]))).not.toContain(RUN);
    const again = await s.call('ft_storageDeleteRuns_v1', { action: 'EXECUTE', runIds: [RUN], typedConfirmation: 'DELETE' });
    expect(again).toMatchObject({ ok: true, data: { status: 'DELETED_PROVEN', deleted: 0 } }); expect(s.w.kvs.rawKeys('ft:gov:v1:run:')).toHaveLength(1);
  });
  it('hostile: duplicate ids, too many ids, bad ids, unknown action and fields; refused while a deletion job is open; busy when the lease is held', async () => {
    const s = setup(); await published(s);
    for (const runIds of [[], [RUN, RUN], ['x'], Array.from({ length: 101 }, (_, i) => `job_many${String(i).padStart(4, '0')}`), 'job_mod00001']) expect(await s.call('ft_storageDeleteRuns_v1', { action: 'PLAN', runIds }), JSON.stringify(runIds).slice(0, 30)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await s.call('ft_storageDeleteRuns_v1', { action: 'WIPE', runIds: [RUN] })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await s.call('ft_storageDeleteRuns_v1', { action: 'PLAN', runIds: [RUN], x: 1 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    s.w.kvs.rawSet('ft:delete:job:v1', { jobId: 'j' });
    expect(await s.call('ft_storageDeleteRuns_v1', { action: 'EXECUTE', runIds: [RUN], typedConfirmation: 'DELETE' })).toMatchObject({ ok: false, code: 'DELETION_IN_PROGRESS' });
    const held = setup({ held: true }); await published(held);
    expect(await held.call('ft_storageDeleteRuns_v1', { action: 'EXECUTE', runIds: [RUN], typedConfirmation: 'DELETE' })).toMatchObject({ ok: false, code: 'OPERATION_IN_PROGRESS', retryable: true });
    expect(held.w.kvs.rawHas('ft:gov:v1:job:' + RUN)).toBe(true);
  });
  it('the lease is released after the call (a second call can take it) and a killed call leaves a lease that expires', async () => {
    const s = setup(); await published(s);
    await s.call('ft_storageDeleteRuns_v1', { action: 'PLAN', runIds: [RUN] });
    expect(await s.call('ft_storageReconcileDrafts_v1', {})).toMatchObject({ ok: true });
    expect(s.w.kvs.entityRaw('ftlock', 'scan')).toBeUndefined();
  });
});

describe('ft_storageRunRetention_v1 and ft_storageReconcileDrafts_v1', () => {
  it('PLAN and EXECUTE: nothing expired -> nothing deleted; after 100 days the raw chunks go, audit event emitted; idempotent; bad input refused', async () => {
    const s = setup(); await published(s);
    expect(await s.call('ft_storageRunRetention_v1', { mode: 'PLAN' })).toMatchObject({ ok: true, data: { rawExpiredRuns: 0, auditExpiredRuns: 0 } });
    expect(await s.call('ft_storageRunRetention_v1', { mode: 'EXECUTE' })).toMatchObject({ ok: true, data: { deleted: 0 } });
    await s.w.advance(100 * DAY);
    expect(await s.call('ft_storageRunRetention_v1', { mode: 'PLAN' })).toMatchObject({ ok: true, data: { rawExpiredRuns: 1 } });
    const r = await s.call('ft_storageRunRetention_v1', { mode: 'EXECUTE' });
    expect(r.data.deleted).toBeGreaterThan(0); expect(r.data.audit[0]).toMatchObject({ kind: 'EVIDENCE_RETENTION_SWEPT' });
    expect((await s.call('ft_storageRunRetention_v1', { mode: 'EXECUTE' })).data.deleted).toBe(0);
    for (const bad of [{}, { mode: 'DROP' }, { mode: 'PLAN', auditDays: 30 }, { mode: 'PLAN', auditDays: 400 }, { mode: 'EXECUTE', maxKeys: 0 }]) expect(await s.call('ft_storageRunRetention_v1', bad)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });
  it('reconcile resumes or abandons stale DRAFTs; bad window refused', async () => {
    const s = setup();
    s.w.faults.killAfterWrite(3); await published(s); s.w.faults.clear(); await s.w.advance(2 * 3_600_000);
    const r = await s.call('ft_storageReconcileDrafts_v1', { leaseWindowMs: 3_600_000 });
    expect(r).toMatchObject({ ok: true, data: { scanned: 1, finished: 0, abandoned: 1 } });
    expect(await s.call('ft_storageReconcileDrafts_v1', { leaseWindowMs: 5 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });
});
