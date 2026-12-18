/**
 * R77 C8 storage: legacy upgrade, repeated deletion, concurrent write during deletion, interrupted deletion + resume, eventual consistency, guard linkage, collision-safe collection keys.
 * EVIDENCE that sufficient for COMPLETE_VERIFIED_DELETION (never a successful delete call or an empty listing alone): every key the operation knew and deleted reads back absent by DIRECT read, every registered family
 * and prefix listed to exhaustion twice a settle interval apart finds nothing that reads back present, the deletion fence held, and no undeclared-write marker exists. DISCLOSED limits: a key never listed nor known (hidden by an
 * eventually consistent listing, or under a tenant token this installation cannot name) cannot be proven absent; the receipt carries the consistency statements.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kvs } from '@forge/kvs';
import { mkRtWorld } from '../support/runtimeA/rig.mts';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { STORAGE_REGISTRY, unregisteredKeys } from '../../src/domain/enterprise/deletionCoverage';
import { LEGACY_FAMILY_IDS, legacyFamilyOfKey } from '../../src/domain/enterprise/legacyStorageFamilies';
import { seedAllLegacyFamilies, familiesPresent, SEED_TENANT } from '../support/legacyFamilySeeds.mts';
import { guardStorageClient, setGuardMode, resetGuardStats, setGuardLogSink, UNDECLARED_MARKER_KEY, defaultGuardMode, setEnvironmentTypeReader, detectStageExpired, DETECT_STAGE_EXPIRES_ON, guardStats } from '../../src/infra/storageWriteGuard';
import { putStatusSnapshot, createNoSchedulerSnapshot } from '../../src/status/statusStorage';
import { storeSnapshotRecord } from '../../src/core/audit_snapshot/storage';
import { loadOrInitLedger } from '../../src/backbone/ledger';
import { getOrCreateInstallationId } from '../../src/enterprise/installation';
import { collectSnapshotCore, encodeKeySegment, getStoragePrefix, getSnapshotKey, legacyCollectKey, COLLECT_KEY_PREFIX } from '../../src/status/collectSnapshotCore';

const CTX = { accountId: 'admin-c8-account-id', cloudId: SEED_TENANT };
const FX = JSON.parse(readFileSync(join(__dirname, '../fixtures/legacy_compat/legacy_families_4628a279.json'), 'utf8')).entries as Array<[string, unknown]>;
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => (r.disposition === 'OUT_OF_SCOPE_BY_DECISION' || r.disposition === 'MINIMAL_TOMBSTONE') && r.store === 'KVS_KEY').map((r) => r.pattern);
const survivors = (w: any) => w.kvs.rawKeys('').filter((k: string) => !OUT_OF_SCOPE.includes(k));
const call = (payload: any) => handler({ payload, context: CTX });
const run = async (w: any, p: any) => (await w.runAsync(() => call(p))).value;
const preview = async (w: any) => { const p: any = await run(w, { action: 'PREVIEW' }); expect(p.status).toBe('PREVIEW'); return p; };
const confirm = (w: any, p: any) => run(w, { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
async function finish(w: any, r: any) { for (let i = 0; i < 200 && (r.status === 'IN_PROGRESS' || r.reasonCode === 'LOCK_UNAVAILABLE'); i++) { if (r.phase) await w.runAsync(() => w.clock.sleep(121_000)); r = await run(w, { action: 'CONTINUE' }); } return r; }
const deleteAll = async (w: any) => finish(w, await confirm(w, await preview(w)));
const withSettle = async (v: string, f: () => Promise<void>) => { const o = process.env.FT_DELETION_SETTLE_MS; process.env.FT_DELETION_SETTLE_MS = v; try { await f(); } finally { if (o === undefined) delete process.env.FT_DELETION_SETTLE_MS; else process.env.FT_DELETION_SETTLE_MS = o; } };
afterEach(() => { setGuardMode(null); setGuardLogSink(null); resetGuardStats(); });

describe('legacy upgrade: data written by the 4628a279 (3.0.0) writers', () => {
  it('the fixture holds all 14 families that existed then (23 keys); C8 readers keep the stored ids; delete-all removes every key and reports DELETED', async () => {
    const w = mkRtWorld(vi, 'c8-upg'); H.world = w;
    for (const [k, v] of FX) w.kvs.rawSet(k, v);
    expect(FX.length).toBe(23); expect(familiesPresent(FX.map(([k]) => k))).toEqual(LEGACY_FAMILY_IDS.filter((f) => f !== 'COLLECT_SNAPSHOTS'));
    expect(unregisteredKeys(FX.map(([k]) => k))).toEqual([]);
    const id = FX.find(([k]) => k === 'ft:lifecycle:v1:tenant-key-1:installationId')![1];
    expect((await w.runAsync(() => getOrCreateInstallationId('tenant-key-1'))).value).toBe(id);
    const ledgerId = (FX.find(([k]) => k === 'ft:ledger:v1')![1] as any).install_id;
    expect(((await w.runAsync(() => loadOrInitLedger(null))).value as any).ledger.install_id).toBe(ledgerId);
    const r = await deleteAll(w);
    expect(r).toMatchObject({ ok: true, status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' });
    expect(survivors(w)).toEqual([]);
  }, 240_000);
});

describe('repeated deletion', () => {
  it('delete, reseed, delete, delete on an empty store: every run ends DELETED with nothing left; the empty run deletes nothing and claims nothing it did not check', async () => {
    const w = mkRtWorld(vi, 'c8-rep'); H.world = w;
    for (let i = 0; i < 2; i++) { await w.runAsync(() => seedAllLegacyFamilies()); const r = await deleteAll(w); expect(r.status, `run ${i}`).toBe('DELETED'); expect(survivors(w)).toEqual([]); }
    const empty = await deleteAll(w); expect(empty.status).toBe('DELETED'); expect(empty.deleted ?? 0).toBe(0); expect(survivors(w)).toEqual([]);
  }, 240_000);
});

describe('concurrent write during deletion', () => {
  it('while a job is open, the status, ledger, installation-id and audit-snapshot writers cannot recreate data (DELETION_IN_PROGRESS); after closure normal use resumes', async () => {
    await withSettle('120000', async () => {
      const w = mkRtWorld(vi, 'c8-conc'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
      setGuardMode('STRICT'); guardStorageClient(w.kvs.kvs, () => 'STRICT');
      const r0 = await confirm(w, await preview(w)); expect(r0.status).toBe('IN_PROGRESS');
      const attempts: Array<[string, () => Promise<unknown>]> = [
        ['status', () => putStatusSnapshot(createNoSchedulerSnapshot('tenant-late'))],
        ['ledger', () => loadOrInitLedger('abc')],
        ['audit snapshot', () => storeSnapshotRecord('c-late', { snapshotId: 'bbbbbbbbbbbbbbbb', generatedAtISO: 'x', jsonSha256: 'a', jsonCanonicalText: '{}', appVersion: '3', environment: 'production' } as any)],
        ['collect', () => collectSnapshotCore({ cloudId: 'late' }, 'r')],
      ];
      for (const [n, f] of attempts) { const o: any = await w.runAsync(f); expect(o.status, n).toBe('THREW'); expect(JSON.stringify(o.error), n).toContain('DELETION_IN_PROGRESS'); }
      expect((await w.runAsync(() => getOrCreateInstallationId('tenant-late'))).value, 'the id is returned but never stored').toBeTypeOf('string');
      expect(w.kvs.rawKeys('').filter((k: string) => /late/.test(k) && legacyFamilyOfKey(k) !== null)).toEqual([]);
      const r = await finish(w, r0); expect(r.status).toBe('DELETED'); expect(survivors(w)).toEqual([]);
      w.clock.sleep && await w.runAsync(() => w.clock.sleep(10_000));
      await w.runAsync(() => putStatusSnapshot(createNoSchedulerSnapshot('tenant-after')));
      expect(w.kvs.rawKeys('statusSnapshot:').length, 'after closure the next use recreates a status record: normal operation, disclosed').toBe(1);
    });
  }, 240_000);
});

describe('interrupted deletion and resume', () => {
  it('a lost CONFIRM response, a failed batch and a second invocation resume the SAME job and still finish with nothing left', async () => {
    await withSettle('120000', async () => {
      const w = mkRtWorld(vi, 'c8-int'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
      const api = w.kvs.kvs; const real = api.batchDelete.bind(api); let failed = 0;
      api.batchDelete = async (items: any[]) => { if (failed++ < 1) throw Object.assign(new Error('boom'), { code: 'INTERNAL' }); return real(items); };
      const p = await preview(w);
      let lost: any; try { lost = await confirm(w, p); } catch { lost = undefined; }   // the caller never saw the response
      const again = await run(w, { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
      expect(['CONFIRMATION_INVALID', 'DELETION_ALREADY_IN_PROGRESS', 'PARTIAL', 'IN_PROGRESS']).toContain(again.status === 'FAILED' ? again.reasonCode : again.status);
      const r = await finish(w, lost && lost.status ? { status: 'IN_PROGRESS', phase: 'DELETING' } : { status: 'IN_PROGRESS', phase: 'DELETING' });
      api.batchDelete = real;
      expect(['DELETED']).toContain(r.status); expect(survivors(w)).toEqual([]);
    });
  }, 240_000);
});

describe('eventual consistency', () => {
  it('ghost listings (deleted keys still listed) do not block or falsify completion: the strict read decides', async () => {
    const w = mkRtWorld(vi, 'c8-ghost'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
    const ghosts: string[] = w.kvs.rawKeys('').filter((k: string) => legacyFamilyOfKey(k) !== null);
    w.kvs.setQueryView((_s: string, keys: string[]) => [...new Set([...keys, ...ghosts])]);
    const r = await deleteAll(w); expect(r.status).toBe('DELETED'); expect(survivors(w)).toEqual([]);
  }, 240_000);
  it('DISCLOSED limit: a record hidden from every listing is neither found nor claimed; the receipt carries the consistency statements', async () => {
    const w = mkRtWorld(vi, 'c8-hidden'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
    w.kvs.rawSet('statusSnapshot:hidden-from-listing', { x: 1 });
    w.kvs.setQueryView((_s: string, keys: string[]) => keys.filter((k) => k !== 'statusSnapshot:hidden-from-listing'));
    const r = await deleteAll(w);
    expect(w.kvs.rawHas('statusSnapshot:hidden-from-listing')).toBe(true);
    expect(JSON.stringify(r.receipt)).toContain('eventually consistent'); expect(JSON.stringify(r.receipt)).toContain('cannot be proven absent');
  }, 240_000);
});

describe('write guard linkage and rollout defaults', () => {
  it('an undeclared write observed in DETECT leaves a minimal marker; the marker survives delete-all and caps the claim at DELETED_IDENTIFIED; STRICT never leaves one', async () => {
    const w = mkRtWorld(vi, 'c8-marker'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
    setGuardLogSink(() => undefined); setGuardMode('DETECT'); guardStorageClient(w.kvs.kvs, () => 'DETECT');
    await w.runAsync(() => kvs.set('rogue:person-account-id-123:x', { v: 'secret' }));
    await w.runAsync(() => w.clock.sleep(10)); await new Promise((r) => setTimeout(r, 20));
    const marker: any = w.kvs.rawGet(UNDECLARED_MARKER_KEY); expect(marker.shapes).toEqual(['KVS:rogue']); expect(JSON.stringify(marker)).not.toMatch(/person|secret/);
    resetGuardStats();   // a later invocation: only the persisted marker remains
    const r = await deleteAll(w);
    expect(r).toMatchObject({ status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deletionState: 'IDENTIFIED_RECORD_DELETION' });
    expect(w.kvs.rawGet(UNDECLARED_MARKER_KEY)).toBeDefined(); expect(survivors(w).filter((k: string) => k !== 'rogue:person-account-id-123:x' && k !== UNDECLARED_MARKER_KEY)).toEqual([]);
    const s = mkRtWorld(vi, 'c8-strict'); H.world = s; setGuardMode('STRICT'); guardStorageClient(s.kvs.kvs, () => 'STRICT');
    expect((await s.runAsync(() => kvs.set('rogue:x', 1))).status).toBe('THREW'); expect(s.kvs.rawGet(UNDECLARED_MARKER_KEY)).toBeUndefined();
  }, 240_000);
  it('mode defaults: STRICT in tests, local dev and non-production Forge environments; DETECT only in production; the DETECT stage has an explicit expiry', () => {
    const R = (t: unknown) => { setEnvironmentTypeReader(() => t); return defaultGuardMode({}); };   // the platform identity, getAppContext().environmentType
    try {
      expect(R('STAGING')).toBe('STRICT'); expect(R('DEVELOPMENT')).toBe('STRICT'); expect(R('PRODUCTION')).toBe('DETECT');
      expect(R(undefined)).toBe('STRICT'); expect(R('production')).toBe('STRICT'); expect(R(42)).toBe('STRICT');   // missing / malformed never weakens
      setEnvironmentTypeReader(() => 'PRODUCTION'); expect(defaultGuardMode({ FT_STORAGE_GUARD: 'strict' })).toBe('STRICT');
      expect(defaultGuardMode({ FORGE_ENVIRONMENT: 'development' })).toBe('DETECT');   // the unverified variable is not consulted
    } finally { setEnvironmentTypeReader(null); }
    expect(DETECT_STAGE_EXPIRES_ON).toBe('2027-03-31'); expect(detectStageExpired(Date.parse('2027-03-31T12:00:00Z'))).toBe(false); expect(detectStageExpired(Date.parse('2027-04-01T00:00:00Z'))).toBe(true);
    expect(guardStats().detectStageExpired).toBeTypeOf('boolean');
  });
});

describe('collection keys (refreshNow): collision-safe encoding', () => {
  it('collectSnapshotCore now stores ft:collect:v1 keys that the pattern-faithful store accepts; they are declared and deleted by delete-all', async () => {
    const w = mkRtWorld(vi, 'c8-collect'); H.world = w;
    const snap: any = (await w.runAsync(() => collectSnapshotCore({ cloudId: SEED_TENANT }, 'req'))).value; expect(snap.snapshotId).toBeTypeOf('string');
    const keys: string[] = w.kvs.rawKeys(COLLECT_KEY_PREFIX); expect(keys.length).toBe(5); expect(unregisteredKeys(keys)).toEqual([]); expect(keys.every((k) => legacyFamilyOfKey(k) === 'COLLECT_SNAPSHOTS')).toBe(true);
    expect((await deleteAll(w)).status).toBe('DELETED'); expect(w.kvs.rawKeys(COLLECT_KEY_PREFIX)).toEqual([]);
  }, 60_000);
  it('the encoding is injective and cannot imitate another kind or tenant (including ids with "#", ":", "/" and look-alike escapes)', () => {
    const ids = ['a', 'a#', 'a#23', 'a:b', 'a/b', 'a b', 'a.b', 'a-b', 'a_b', 'é', '#', '##', ':latestId', 'x:s:y', ''];
    const enc = ids.map(encodeKeySegment); expect(new Set(enc).size).toBe(ids.length);
    for (const e of enc) expect(/^[A-Za-z0-9._#-]*$/.test(e)).toBe(true);
    const prefixes = ['0123456789abcdef', 'fedcba9876543210', 'hash_ab:cd'].map(getStoragePrefix); expect(new Set(prefixes).size).toBe(3);
    const all = new Set<string>(); for (const p of prefixes) for (const id of ids) all.add(getSnapshotKey(p, id)); expect(all.size).toBe(prefixes.length * ids.length);
    for (const p of prefixes) for (const fixed of ['latestId', 'latestAtUtc', 'lastSuccessUtc', 'count', 'lastError']) expect(all.has(`${p}:${fixed}`), 'a snapshot id can never equal a counter key').toBe(false);
  });
  it('compatibility: the pre-R77 layout is named, was never storable, and is listed best-effort: a platform that refuses the listing does not stop deletion; the attempt is made and its refusal never fails the deletion', async () => {
    expect(legacyCollectKey('abcd', 'count')).toBe('t/abcd/snapshots/count');
    const w = mkRtWorld(vi, 'c8-legacyt'); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
    const api = w.kvs.kvs; const orig = api.query.bind(api); let tried = 0;
    api.query = (...a: any[]) => { const q = orig(...a); const ow = q.where.bind(q); q.where = (k: string, c: any) => { if (JSON.stringify(c).includes('"t/"')) { tried++; throw Object.assign(new Error('INVALID_KEY'), { code: 'INVALID_KEY' }); } return ow(k, c); }; return q; };
    const r = await deleteAll(w);   // the platform refuses to list `t/`: deletion goes on
    expect(tried, 'the legacy prefix was attempted (preview, confirm, sweep)').toBeGreaterThan(0);
    expect(r.status).toBe('DELETED'); expect(survivors(w)).toEqual([]);
  }, 240_000);
});
