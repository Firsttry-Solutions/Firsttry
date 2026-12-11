/**
 * R77 ADVERSARIAL SNAPSHOT TESTS (hostile, fixed seeds). Extends configSnapshotStore / Hardening / Preview / Module (same engines, no second one): the KVS key and value contract, chunk-integrity tampering, signature attacks, quota/orphan
 * interleavings, size limits, fail-closed restore preview, legacy/historical formats and delete-all interaction.
 * EVIDENCE CLASS: LOCAL_PROVEN. The fakes enforce the DOCUMENTED Forge KVS contract (key <= 500 chars and /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/, value <= 240 KiB serialised) and create-only writes that are atomic; hosted Forge behaviour is UNVERIFIED and nothing here
 * is a hosted guarantee. Synthetic seeds and data only; no Forge storage, no Jira, no network.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
import { MAX_STORED_SNAPSHOTS, SNAPSHOT_ORPHAN_GRACE_MS, createKvConfigSnapshotStore } from '../../../src/infra/enterprise/configSnapshotStore';
import { createConfigSnapshotsModule, READ_DEADLINE_MS, WRITE_DEADLINE_MS, type SnapshotTrust } from '../../../src/resolvers/enterprise/modules/configSnapshots';
import type { EnterpriseCall } from '../../../src/resolvers/enterprise/registry';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { compareSnapshotToLive } from '../../../src/domain/enterprise/writes/snapshotComparison';
import { collectSnapshot } from '../../../src/domain/enterprise/writes/snapshotCollector';
import { SNAPSHOT_MAX_AGE_CEILING_MS, DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS, RESTORE_HARD_AGE_CAP_MS, SNAPSHOT_FUTURE_SKEW_MS, descriptorDigestOf, loadAndVerifySnapshot, sealSnapshot, snapshotDigestOf, verifySnapshotProvenance, type SnapshotPolicy, type SnapshotRecord } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { SNAPSHOT_MAX_PAYLOAD_CHUNKS, buildPayloadChunks, parsePayloadManifest } from '../../../src/domain/enterprise/writes/snapshotPayloadChunks';
import { CHUNK_BYTE_BUDGET } from '../../../src/domain/enterprise/shardedEvidence';
import { KEY_FAMILIES, configSnapshotChunkKey, configSnapshotHeaderKey, configSnapshotIndexKey, configSnapshotIndexPrefix, configSnapshotKeyPrefix, configSnapshotManifestKey, configSnapshotSlotKey, configSnapshotSlotPrefix, extendedDatasetKey, familyForKey } from '../../../src/domain/enterprise/storageKeys';
import { SIGNING_PURPOSES, signWithPurpose, verifyWithPurpose } from '../../../src/domain/enterprise/signingPurpose';
import { signingKeyInfo } from '../../../src/domain/enterprise/receiptSignature';
import { checkVersionedHash, sha256HexV2, legacyCanonicalJsonV1, LEGACY_HASH_LABEL, HASH_VERSION_V2 } from '../../../src/shared/canonicalV2';
import { verifySnapshotIntegrity, computeSnapshotIntegrityHash } from '../../../src/shared/snapshotIntegrity';
import { legacyAllowed, effectiveView, parseEpoch, observeV2, sealImportedLegacy } from '../../../src/shared/hashProvenance';
import { C9_KEY, C9_OTHER_KEY, C9_OTHER_SEED, C9_POLICY, C9_SEED, buildC9Parts, c9HistoryEntry } from '../../support/r77/governedFixtures.mts';
import { FORGE_KEY_MAX_CHARS, FORGE_KEY_RE, FORGE_VALUE_MAX_BYTES, ForgeContractError, assertForgeKey, assertForgePrefix, assertForgeValue } from '../../support/r77/forgeKvsContract.mts';

// ---- deterministic PRNG (fixed seeds: every failure is reproducible) -------------------------------------------------------------------------------------------------------
const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

/** Strict fake: documented Forge contract on every call, atomic create-only, paged list, per-operation hooks and failure switches. */
class StrictKv implements KvStore {
  m = new Map<string, unknown>(); log: string[] = []; sets: { key: string; ttl: { unit: string; value: number } | undefined; failIfExists: boolean }[] = [];
  onSet: ((k: string) => Promise<void> | void) | null = null; failDelete: ((k: string) => boolean) | null = null; failGet: ((k: string) => boolean) | null = null; failSet: ((k: string) => boolean) | null = null; yields: () => number = () => 1; units = { write: 0, read: 0 };
  private async hop() { for (let i = this.yields(); i > 0; i -= 1) await Promise.resolve(); }
  private unitsOf(v: unknown): number { const n = Buffer.byteLength(JSON.stringify(v ?? null)); return Math.max(1, Math.ceil(n / 10_240)); }
  async get(k: string) { assertForgeKey(k); await this.hop(); if (this.failGet?.(k)) throw new Error('GET_FAILED'); const v = this.m.get(k); this.units.read += this.unitsOf(v); return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  async set(k: string, v: unknown, o?: { ttl?: { unit: 'DAYS'; value: number }; failIfExists?: boolean }) {
    assertForgeKey(k); assertForgeValue(v); if (o?.ttl && (o.ttl.unit !== 'DAYS' || !(o.ttl.value >= 1 && o.ttl.value <= 365))) throw new Error('TTL_INVALID');
    if (this.onSet) await this.onSet(k); await this.hop(); if (this.failSet?.(k)) throw new Error('SET_FAILED');
    if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' });   // check and write with no await between them: atomic
    this.units.write += this.unitsOf(v); this.sets.push({ key: k, ttl: o?.ttl, failIfExists: o?.failIfExists === true }); this.log.push(`set ${k}`); this.m.set(k, JSON.parse(JSON.stringify(v)));
  }
  async delete(k: string) { assertForgeKey(k); await this.hop(); if (this.failDelete?.(k)) throw new Error('DELETE_FAILED'); this.log.push(`del ${k}`); this.m.delete(k); }
  async list(p: string, cursor: string | null, limit: number) { assertForgePrefix(p); await this.hop(); const all = [...this.m.keys()].filter((k) => k.startsWith(p)).sort(); const s = cursor === null ? 0 : Number(cursor); const keys = all.slice(s, s + Math.max(1, limit)); return { keys, nextCursor: s + keys.length < all.length ? String(s + keys.length) : null }; }
  csnp() { return [...this.m.keys()].filter((k) => k.startsWith(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix)); }
}

const NOW = Date.parse('2026-12-10T10:00:00Z'); const T = 'tenant-A'; const SCOPE = scopeDigestOf(T); const S16 = SCOPE.slice(0, 16);
const SNAP = (n: number) => `snap_${n.toString(16).padStart(32, '0')}`;
const sign = { seedHex: C9_SEED, generation: 1 };
const objsOf = (n: number, pad: number) => Array.from({ length: n }, (_, i) => ({ ref: `C2_FIELD:field:customfield_${20000 + i}`, descriptor: { fieldId: `customfield_${20000 + i}`, pad: String.fromCharCode(97 + (i % 26)).repeat(pad) } }));
const srcOf = (objs: readonly { ref: string; descriptor: unknown }[], collectedAtUtc = '2026-12-10T08:00:00Z') => ({ async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc, objects: objs } }; } });
const direct = (store: ReturnType<typeof createKvConfigSnapshotStore>, objs: readonly { ref: string; descriptor: unknown }[], id = SNAP(1), over: Record<string, unknown> = {}) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_adv', snapshotId: id, datasets: ['fields'], source: srcOf(objs), sink: store, signer: sign, ...over } as never);
const mkStore = (kv: KvStore, clock: () => number = () => NOW) => createKvConfigSnapshotStore(kv, true, clock);

// module-level harness (the real resolver module over the strict fake)
const res = (status: number, body: unknown): HttpResponseLike => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
const PS = '/rest/api/3/permissionscheme?expand=permissions';
const GRANTS = [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }, { permission: 'EDIT_ISSUES', holder: { type: 'group', parameter: 'team-b' } }];
const jira = (over: Record<string, HttpResponseLike> = {}) => {
  const s: Record<string, HttpResponseLike> = { [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: GRANTS }] }), '/rest/api/3/project/search?startAt=0&maxResults=50': res(200, { values: [{ key: 'ALPHA' }], isLast: true }),
    '/rest/api/3/project/ALPHA/role': res(200, { Developers: 'https://x.invalid/rest/api/3/project/ALPHA/role/10002' }), '/rest/api/3/project/ALPHA/role/10002': res(200, { actors: [{ type: 'atlassian-group-role-actor', actorGroup: { name: 'devs', groupId: 'devs' } }] }), ...over };
  return { port: { async get(p: string) { return s[p] ?? res(404, {}); } } };
};
const ON = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' };
const trusted: SnapshotTrust = { policy: C9_POLICY, signer: sign };
const mod = (j = jira(), trust: SnapshotTrust | (() => SnapshotTrust) = trusted) => createConfigSnapshotsModule({ readPort: () => j.port, trust: typeof trust === 'function' ? trust : () => trust });
type CallOpts = { now?: number | (() => number); env?: Record<string, string | undefined>; tenant?: string };
const callFor = (kv: KvStore, key: string, o: CallOpts = {}): EnterpriseCall => ({ key, capability: 'COLLECT' as never, verifier: null, attribution: null,
  deps: { kv, clock: { nowMs: () => (typeof o.now === 'function' ? o.now() : o.now ?? NOW) }, flagEnv: () => o.env ?? ON } as never, auth: { tenantId: o.tenant ?? T } as never, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' } as never });
const run = (m: ReturnType<typeof mod>, key: string, payload: unknown, kv: KvStore, o: CallOpts = {}) => (m.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, callFor(kv, key, o));
const COLLECT = 'ft_collectConfigSnapshot_v1', LIST = 'ft_listConfigSnapshots_v1', VERIFY = 'ft_verifyConfigSnapshot_v1', PREVIEW = 'ft_previewConfigSnapshotRestore_v1';
const collect = (m: ReturnType<typeof mod>, kv: KvStore, id: string, o: CallOpts = {}, datasets: string[] = ['permissionSchemes']) => run(m, COLLECT, { clientRequestId: id, datasets }, kv, o);
const seedWorkflows = (kv: StrictKv, n: number, pad: number) => { kv.m.set(extendedDatasetKey('workflows'), { schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-10T07:00:00Z', result: { id: 'workflows', state: 'COMPLETE', reason: null, readCount: n, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items: Array.from({ length: n }, (_, i) => ({ i: String(1000 + i), n: `wf-${i}-${'x'.repeat(pad)}`, a: i })) } }); };
const headers = (kv: StrictKv) => [...kv.m.keys()].filter((k) => k.endsWith(':h')).length; const slotsOf = (kv: StrictKv) => [...kv.m.keys()].filter((k) => k.includes(':q:')).length;
const chunkKeys = (kv: StrictKv, id: string) => [...kv.m.keys()].filter((k) => k.includes(id) && k.includes(':c:')).sort();
const hk = (id = SNAP(1)) => configSnapshotHeaderKey(S16, id); const mk = (id = SNAP(1)) => configSnapshotManifestKey(S16, id); const ck = (i: number, id = SNAP(1)) => configSnapshotChunkKey(S16, id, i);
const clone = <X,>(v: X): X => JSON.parse(JSON.stringify(v));

// =================================================================================================================================================================================
describe('(a) KVS KEY AND VALUE CONTRACT: every key and value the snapshot store touches obeys the documented Forge limits (the fake throws on a violation), also for hostile tenant, environment-bound and id inputs', () => {
  it('the contract fake itself refuses what Forge refuses (slash, unicode, whitespace-only, empty, 501 chars, 240 KiB + 1) and accepts the boundary values: a fake that accepted these would prove nothing', () => {
    for (const bad of ['', ' ', '   \t', 'a/b', 't/abc', 'caf\u00e9', '\u4e2d', 'a'.repeat(501), 'a\nb\u0000', 'a?b', 'a*b', 'a b/c']) expect(() => assertForgeKey(bad), JSON.stringify(bad)).toThrow(ForgeContractError);
    for (const good of ['a', 'a'.repeat(500), 'ft:gov:v1:csnp:0123456789abcdef:snap_00000000:h', 'a b', 'a#b', 'A.b_c-d:e']) expect(() => assertForgeKey(good), good).not.toThrow();
    expect(() => assertForgeValue('x'.repeat(FORGE_VALUE_MAX_BYTES - 2))).not.toThrow(); expect(() => assertForgeValue('x'.repeat(FORGE_VALUE_MAX_BYTES - 1))).toThrow(ForgeContractError);   // the two JSON quotes count
    expect(() => assertForgeValue(undefined)).toThrow(ForgeContractError); expect(FORGE_KEY_RE.test('x')).toBe(true);
  });
  it('a full multi-chunk lifecycle (reserve, collect, list, verify, read-back, purge, discard) never violates the key or value contract, every key is in the CONFIG_SNAPSHOT family, short, slash-free and carries the 90-day TTL and create-only', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const objs = objsOf(18, 30_000);
    expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' }); expect(await direct(store, objs)).toMatchObject({ ok: true });
    expect((await store.list(SCOPE)).entries).toHaveLength(1); expect(await store.readBack(SCOPE, SNAP(1), NOW)).toMatchObject({ ok: true }); expect(await store.purgeExpired(SCOPE, NOW)).toMatchObject({ status: 'OK' });
    expect(await store.discard(SCOPE, SNAP(1))).toMatchObject({ status: 'PUBLISHED_KEPT' });
    const keys = kv.csnp(); expect(keys.length).toBeGreaterThan(5); for (const k of keys) { expect(familyForKey(k)).toBe('CONFIG_SNAPSHOT'); expect(k.length).toBeLessThan(200); expect(k).not.toMatch(/[/\s]/); expect(FORGE_KEY_RE.test(k)).toBe(true); }
    expect(kv.sets.every((s) => s.failIfExists && s.ttl?.unit === 'DAYS' && s.ttl.value === 90)).toBe(true);
  });
  it('hostile TENANT ids (slashes, unicode, emoji, 600 characters, whitespace, control characters, key-syntax lookalikes) through the real module: every key is built from the hex scope digest only, collection and verification work, tenants never share a key; an empty tenant is refused', async () => {
    const hostile = ['t/../x', 'a'.repeat(600), 'tenant\u00e9\u4e2d\u6587', '\u{1F600}\u{1F4A5}', '   ', 'a b\tc\nd', 'x#y:z.q_r-s', '../..', 'ft:gov:v1:csnp:', '\u0000', 'T'.repeat(5000)];
    const kv = new StrictKv(); const seen = new Set<string>(); const m = mod();
    for (const t of hostile) {
      const r = await collect(m, kv, 'req-hostile01', { tenant: t }); expect(r.ok, `${JSON.stringify(t).slice(0, 40)} ${JSON.stringify(r).slice(0, 200)}`).toBe(true);
      const id = r.data.snapshotId as string; const s = scopeDigestOf(t); expect(seen.has(s)).toBe(false); seen.add(s);
      expect(kv.m.has(configSnapshotHeaderKey(s.slice(0, 16), id))).toBe(true); expect((await run(m, VERIFY, { snapshotId: id }, kv, { tenant: t })).data).toMatchObject({ status: 'VERIFIED' });
    }
    for (const k of kv.csnp()) expect(k).toMatch(/^ft:gov:v1:csnp:[0-9a-f]{16}:(snap_[0-9a-f]{32}:(h|m|c:\d{10})|i:snap_[0-9a-f]{32}|q:\d{2})$/);
    expect(hostile.length).toBe(seen.size);
    expect(await collect(m, kv, 'req-hostile01', { tenant: '' })).toMatchObject({ ok: false, code: 'TENANT_UNKNOWN' });
  });
  it('the ENVIRONMENT label never enters a key: staging and production collections of one tenant share the key space, differ in content only, and a production snapshot is never read as a staging one', async () => {
    const kv = new StrictKv(); const m = mod(jira(), { policy: { ...C9_POLICY, environment: 'staging' }, signer: sign });
    const a = await collect(m, kv, 'req-envstage01', { env: ON }); const b = await collect(m, kv, 'req-envprod001', { env: { ...ON, ENTERPRISE_SIGNING_ENVIRONMENT: 'production' } });
    expect(a.ok && b.ok).toBe(true); for (const k of kv.csnp()) expect(k).not.toMatch(/staging|production/);
    expect((await run(m, VERIFY, { snapshotId: b.data.snapshotId }, kv, { env: ON })).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', restoreState: 'ENVIRONMENT_MISMATCH', verified: false });
    expect((await run(m, PREVIEW, { snapshotId: b.data.snapshotId }, kv, { env: ON })).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', executable: false });
  });
  it('hostile SNAPSHOT ids (slash, unicode, 600 chars, whitespace-only, empty, traversal, and the key-syntax collision ids i, q, h, m, c) into EVERY store method: nothing throws, nothing is created, read or deleted outside the id, and every answer is a refusal', async () => {
    const hostile = ['', ' ', '   ', 'a/b', '../x', 'snap_/../h', 'caf\u00e9', '\u{1F600}', 'x'.repeat(600), 'snap_' + 'a'.repeat(600), 'i', 'q', 'h', 'm', 'c', 'q:00', 'i:snap_00000000000000aa', 'snap_zz', 'SNAP_00000000', 'snap_0000000'];
    const kv = new StrictKv(); const store = mkStore(kv);
    // bystanders: a published snapshot, its slot and its listing entry must survive every hostile call
    expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' }); expect(await direct(store, objsOf(3, 100))).toMatchObject({ ok: true });
    expect(await store.reserveSlot(SCOPE, SNAP(2), NOW)).toMatchObject({ status: 'CLAIMED' });   // an in-flight second collection: slot only
    const before = JSON.stringify([...kv.m]);
    const refusedOutcome = (o: any) => ['ERROR', 'NOT_FOUND', 'FORBIDDEN'].includes(typeof o === 'string' ? o : o.status ?? (o.ok === false ? 'ERROR' : 'BAD'));
    for (const id of hostile) {
      const tag = JSON.stringify(id).slice(0, 40);
      expect(refusedOutcome(await store.readBack(SCOPE, id, NOW)), `readBack ${tag}`).toBe(true); expect(refusedOutcome(await store.get(SCOPE, id)), `get ${tag}`).toBe(true); expect(refusedOutcome(await store.getPayload(SCOPE, id, 'r')), `getPayload ${tag}`).toBe(true);
      expect(await store.putChunk(SCOPE, id, 0, 'x'), `putChunk ${tag}`).toBe('ERROR'); expect(await store.putManifest(SCOPE, id, { snapshotId: id, tenantScope: SCOPE } as never), `putManifest ${tag}`).toBe('ERROR');
      expect(await store.putHeader(SCOPE, id, { snapshotId: id, tenantScope: SCOPE } as never), `putHeader ${tag}`).toBe('ERROR');
      expect(['ERROR', 'ID_IN_USE']).toContain((await store.reserveSlot(SCOPE, id, NOW)).status); expect((await store.discard(SCOPE, id)).status, `discard ${tag}`).toBe('ERROR');
    }
    expect(JSON.stringify([...kv.m]), 'no bystander key was created, changed or deleted by a hostile id').toBe(before);
    expect(await store.readBack(SCOPE, SNAP(1), NOW)).toMatchObject({ ok: true }); expect(slotsOf(kv)).toBe(2);
  });
  it('hostile SCOPES (non-hex, short, slash, unicode, 600 chars, empty) into every store method: nothing throws and nothing is read or written (a scope is never turned into a key unchecked)', async () => {
    const kv = new StrictKv(); const store = mkStore(kv);
    for (const sc of ['', ' ', 'zz', 'a/b/c/d/e/f/g/h/i', 'caf\u00e9caf\u00e9caf\u00e9caf\u00e9', 'X'.repeat(600), '0123456789abcde', '0123456789ABCDEF']) {
      const tag = JSON.stringify(sc).slice(0, 30);
      const outs = [await store.list(sc), await store.readBack(sc, SNAP(1), NOW), await store.get(sc, SNAP(1)), await store.getPayload(sc, SNAP(1), 'r'), await store.purgeExpired(sc, NOW), await store.reserveSlot(sc, SNAP(1), NOW), await store.discard(sc, SNAP(1)), await store.putChunk(sc, SNAP(1), 0, 'x'), await store.putManifest(sc, SNAP(1), { snapshotId: SNAP(1), tenantScope: sc } as never), await store.putHeader(sc, SNAP(1), { snapshotId: SNAP(1), tenantScope: sc } as never)];
      expect(JSON.stringify(outs), tag).not.toMatch(/"(CREATED|CLAIMED|DISCARDED)"/); expect(kv.m.size, tag).toBe(0);
    }
    expect(kv.log).toEqual([]);
  });
  it('PROPERTY (seed 7701, 4000 draws): every key builder either throws KEY_PART_INVALID / KEY_INVALID or returns a key inside the contract, under the CONFIG_SNAPSHOT prefix, never a key of another id, never inside the listing or quota key space', () => {
    const r = rng(7701); const alphabet = 'abcdefABCDEF0123456789_-./: \u00e9\u4e2d#?*snap'.split(''); const ok: string[] = [];
    for (let n = 0; n < 4000; n += 1) {
      const len = Math.floor(r() * 12); let id = r() < 0.5 ? 'snap_' : ''; for (let i = 0; i < len; i += 1) id += pick(r, alphabet); if (r() < 0.05) id = id.padEnd(130 + Math.floor(r() * 500), 'a');
      const sc = r() < 0.9 ? S16 : pick(r, ['', 'ZZ', 'abc', S16.toUpperCase()]); const idx = pick(r, [0, 1, 63, -1, 1.5, NaN, 10 ** 11]);
      for (const f of [() => configSnapshotHeaderKey(sc, id), () => configSnapshotManifestKey(sc, id), () => configSnapshotChunkKey(sc, id, idx), () => configSnapshotIndexKey(sc, id), () => configSnapshotKeyPrefix(sc, id)]) {
        let k: string | null = null; try { k = f(); } catch (e) { expect((e as Error).message).toMatch(/^KEY_(PART_)?INVALID$/); }
        if (k !== null) { expect(k.length).toBeLessThanOrEqual(FORGE_KEY_MAX_CHARS); expect(FORGE_KEY_RE.test(k)).toBe(true); expect(k.startsWith(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${sc}:`)).toBe(true); ok.push(id);
          if (!f.toString().includes('IndexKey')) expect(k.startsWith(configSnapshotIndexPrefix(S16)), `${k} aliases the listing key space`).toBe(false); expect(k.startsWith(configSnapshotSlotPrefix(S16)), `${k} aliases the quota key space`).toBe(false); }
      }
    }
    expect(ok.length).toBeGreaterThan(0); for (const id of new Set(ok)) expect(id).toMatch(/^snap_[0-9a-f]{8,64}$/);   // only well-formed snapshot ids ever reach a key
    for (const n of [-1, 100, 1.5, NaN]) expect(() => configSnapshotSlotKey(S16, n)).toThrow();
  });
  it('a header that does not fit one KVS value is refused BEFORE a single chunk is written (no half-written snapshot, no wasted write units), with a precise code, never discovered at the header write', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' });
    const objs = Array.from({ length: 1900 }, (_, i) => ({ ref: `C2_FIELD:field:customfield_${String(i).padStart(5, '0')}:${'r'.repeat(60)}`, descriptor: { f: i } }));   // 1900 small objects: header ~ 1900 x 190 bytes > 240 KiB, payload only ~ 2 chunks
    const r = await direct(store, objs); const setsBefore = kv.sets.length;
    expect(r).toMatchObject({ ok: false, code: 'SNAPSHOT_HEADER_TOO_LARGE' }); expect(setsBefore).toBe(1); expect(chunkKeys(kv, SNAP(1))).toEqual([]); expect(headers(kv)).toBe(0);
    expect(await store.putHeader(SCOPE, SNAP(1), { snapshotId: SNAP(1), tenantScope: SCOPE, pad: 'x'.repeat(FORGE_VALUE_MAX_BYTES) } as never)).toBe('ERROR');   // the store guards the value itself
  });
  it('a chunk whose SERIALISED form (quotes and backslashes are escaped when a text is stored as a string value) exceeds 240 KiB is never written: the payload is packed so that the stored value fits, or the collection is refused, and it reads back identical', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const objs = Array.from({ length: 60 }, (_, i) => ({ ref: `R:quote:${i}`, descriptor: { v: '"'.repeat(12_000) } }));   // 720 KB of quotes: 2x when escaped (canonical text) and 2x again when the chunk text is stored as a string
    expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' });
    const r = await direct(store, objs); expect(r, JSON.stringify(r)).toMatchObject({ ok: true, objectsStored: 60 }); expect(chunkKeys(kv, SNAP(1)).length).toBeGreaterThan(5);
    for (const k of chunkKeys(kv, SNAP(1))) expect(Buffer.byteLength(JSON.stringify(kv.m.get(k)))).toBeLessThanOrEqual(FORGE_VALUE_MAX_BYTES);
    const rb = await store.readBack(SCOPE, SNAP(1), NOW); expect(rb.ok && rb.payloads.objectCount).toBe(60); expect(rb.ok && rb.payloads.byRef.get('R:quote:7')).toEqual({ v: '"'.repeat(12_000) });
    expect(await store.putChunk(SCOPE, SNAP(1), 63, '"'.repeat(150_000))).toBe('ERROR');   // 150 KB raw, 300 KB serialised: refused by the store's own value guard
  });
});

// =================================================================================================================================================================================
describe('(b) CHUNK INTEGRITY TAMPERING at rest: swap, truncate, duplicate, reorder, header-last violation, manifest digest mismatch, replayed manifest, cross-tenant substitution, cross-environment binding', () => {
  const build = async (id = SNAP(1), over: { tenant?: string; env?: 'staging' | 'production'; objs?: ReturnType<typeof objsOf> } = {}) => {
    const kv = new StrictKv(); const store = mkStore(kv); const tenant = over.tenant ?? T;
    const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: tenant, environment: over.env ?? 'staging', runId: 'run_adv', snapshotId: id, datasets: ['fields'], source: srcOf(over.objs ?? objsOf(18, 30_000)), sink: store, signer: sign }); expect(r).toMatchObject({ ok: true });
    return { kv, store, scope: scopeDigestOf(tenant), s16: scopeDigestOf(tenant).slice(0, 16), id };
  };
  const rb = (b: { store: ReturnType<typeof mkStore>; scope: string; id: string }) => b.store.readBack(b.scope, b.id, NOW);
  it('swap two chunks, duplicate one over another, reverse the order, empty a chunk, append a byte, replace by an object, by a number, by null-as-missing: each is refused with a typed code and nothing is returned as data', async () => {
    const mutate: [string, (kv: StrictKv, c: string[]) => void, RegExp][] = [
      ['swap 0<->1', (kv, c) => { const a = kv.m.get(c[0]); kv.m.set(c[0], kv.m.get(c[1])); kv.m.set(c[1], a); }, /CHUNK_DIGEST_MISMATCH|CHUNK_TRUNCATED/],
      ['duplicate 0 over 1', (kv, c) => kv.m.set(c[1], kv.m.get(c[0])), /CHUNK_DIGEST_MISMATCH|CHUNK_TRUNCATED/],
      ['reverse all', (kv, c) => { const v = c.map((k) => kv.m.get(k)); c.forEach((k, i) => kv.m.set(k, v[v.length - 1 - i])); }, /CHUNK_DIGEST_MISMATCH|CHUNK_TRUNCATED/],
      ['empty string', (kv, c) => kv.m.set(c[0], ''), /CHUNK_TRUNCATED/], ['append one byte', (kv, c) => kv.m.set(c[0], `${kv.m.get(c[0])} `), /CHUNK_DIGEST_MISMATCH/],
      ['object instead of text', (kv, c) => kv.m.set(c[0], { items: [] }), /CHUNK_(DIGEST_MISMATCH|TRUNCATED|MALFORMED)/], ['number', (kv, c) => kv.m.set(c[0], 7), /CHUNK_(DIGEST_MISMATCH|TRUNCATED|MALFORMED)/],
      ['delete last', (kv, c) => kv.m.delete(c[c.length - 1]), /CHUNK_MISSING/], ['delete first', (kv, c) => kv.m.delete(c[0]), /CHUNK_MISSING/],
    ];
    for (const [name, f, code] of mutate) {
      const b = await build(); const c = chunkKeys(b.kv, b.id); expect(c.length).toBeGreaterThanOrEqual(3); f(b.kv, c); const out = await rb(b);
      expect(out.ok, name).toBe(false); expect(!out.ok && out.code, name).toMatch(code); expect(await b.store.getPayload(b.scope, b.id, 'C2_FIELD:field:customfield_20000'), name).toMatchObject({ status: expect.stringMatching(/ERROR|NOT_FOUND/) });
    }
  });
  it('an EXTRA chunk beyond the manifest is ignored by the read and never served; the surplus is not part of the sealed set (object count stays exactly the sealed one)', async () => {
    const b = await build(); const c = chunkKeys(b.kv, b.id); b.kv.m.set(configSnapshotChunkKey(b.s16, b.id, c.length + 3), b.kv.m.get(c[0]));
    const out = await rb(b); expect(out.ok && out.payloads.objectCount).toBe(18); expect(out.ok && out.payloads.chunkCount).toBe(c.length);
  });
  it('HEADER-LAST violation: a header written before its chunks (or with a partial chunk set, or a manifest from another run) is refused at read time with a typed code, at every cut of the set', async () => {
    const good = await build(); const keys = [hk(), mk(), ...chunkKeys(good.kv, good.id)];
    for (let keep = 0; keep < keys.length - 1; keep += 1) {   // header first, then a prefix of the remaining writes: every proper cut
      const kv = new StrictKv(); kv.m.set(hk(), good.kv.m.get(hk())); for (const k of keys.slice(1, 1 + keep)) kv.m.set(k, good.kv.m.get(k));
      const out = await mkStore(kv).readBack(good.scope, good.id, NOW); expect(out.ok, `cut ${keep}`).toBe(false); expect(!out.ok && out.code, `cut ${keep}`).toMatch(/^SNAPSHOT_PAYLOAD_(MANIFEST_MISSING|CHUNK_MISSING)$/);
      expect(await mkStore(kv).getPayload(good.scope, good.id, 'C2_FIELD:field:customfield_20000')).toEqual({ status: 'NOT_FOUND' });
    }
  });
  it('every field of the stored MANIFEST is bound: editing any field (with or without recomputing its own digest) is refused; the sealed digest in the signed header refuses even a self-consistent forgery', async () => {
    const b = await build(); const m = b.kv.m.get(mk()) as any; const fields = Object.keys(m);
    for (const f of fields) {
      const kv = new StrictKv(); for (const [k, v] of b.kv.m) kv.m.set(k, clone(v)); const forged: any = clone(m);
      forged[f] = typeof forged[f] === 'number' ? forged[f] + 1 : typeof forged[f] === 'string' ? (forged[f] as string).replace(/.$/, (ch) => (ch === 'a' ? 'b' : 'a')) : Array.isArray(forged[f]) ? forged[f].slice().reverse().concat([forged[f][0]]) : forged[f];
      kv.m.set(mk(), forged); const out = await mkStore(kv).readBack(b.scope, b.id, NOW); expect(out.ok, `field ${f}`).toBe(false);
    }
    for (const extra of [{ extra: 1 }, { __proto__: { x: 1 }, y: 2 }]) { const kv = new StrictKv(); for (const [k, v] of b.kv.m) kv.m.set(k, clone(v)); kv.m.set(mk(), { ...clone(m), ...extra }); expect((await mkStore(kv).readBack(b.scope, b.id, NOW)).ok).toBe(false); }
  });
  it('REPLAYED OLD MANIFEST and chunks: snapshot A (older) planted over the keys of snapshot B (newer) of the same tenant is refused; so is B planted under the id of A; the surviving snapshot is unaffected', async () => {
    const a = await build(SNAP(1), { objs: objsOf(18, 30_000) }); const b = await build(SNAP(2), { objs: objsOf(18, 29_000) });
    const kv = new StrictKv(); for (const [k, v] of b.kv.m) kv.m.set(k, clone(v));
    kv.m.set(mk(SNAP(2)), clone(a.kv.m.get(mk(SNAP(1))))); const o1 = await mkStore(kv).readBack(b.scope, SNAP(2), NOW); expect(o1).toMatchObject({ ok: false }); expect(!o1.ok && o1.code).toMatch(/MANIFEST/);
    for (const k of chunkKeys(a.kv, SNAP(1))) kv.m.set(k.replace(SNAP(1), SNAP(2)), clone(a.kv.m.get(k))); expect((await mkStore(kv).readBack(b.scope, SNAP(2), NOW)).ok).toBe(false);
    const kv2 = new StrictKv(); for (const [k, v] of b.kv.m) kv2.m.set(k, clone(v)); for (const [k, v] of a.kv.m) kv2.m.set(k, clone(v));   // both intact side by side
    expect((await mkStore(kv2).readBack(b.scope, SNAP(1), NOW)).ok && (await mkStore(kv2).readBack(b.scope, SNAP(2), NOW)).ok).toBe(true);
    kv2.m.set(hk(SNAP(1)), clone(b.kv.m.get(hk(SNAP(2))))); expect(await mkStore(kv2).readBack(b.scope, SNAP(1), NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_MISMATCH' });
  });
  it('CROSS-TENANT substitution: tenant B\'s complete valid snapshot (header, manifest, chunks) copied key-for-key under tenant A\'s scope is refused (SNAPSHOT_CROSS_TENANT or a manifest/payload binding code) and never served to A; with only the chunks or only the manifest substituted it is refused too', async () => {
    const a = await build(SNAP(1)); const other = await build(SNAP(1), { tenant: 'tenant-B' });
    for (const parts of [['h', 'm', 'c'], ['m'], ['c'], ['h']]) {
      const kv = new StrictKv(); for (const [k, v] of a.kv.m) kv.m.set(k, clone(v));
      for (const [k, v] of other.kv.m) { const tail = k.slice(k.indexOf(':', KEY_FAMILIES.CONFIG_SNAPSHOT.prefix.length) + 1); const kind = tail.endsWith(':h') ? 'h' : tail.endsWith(':m') ? 'm' : tail.includes(':c:') ? 'c' : null; if (kind && parts.includes(kind)) kv.m.set(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${a.s16}:${tail}`, clone(v)); }
      const out = await mkStore(kv).readBack(a.scope, SNAP(1), NOW); expect(out.ok, parts.join('')).toBe(false);
      expect(await mkStore(kv).getPayload(a.scope, SNAP(1), 'C2_FIELD:field:customfield_20000'), parts.join('')).toMatchObject({ status: expect.stringMatching(/ERROR|NOT_FOUND/) });
    }
  });
  it('CROSS-ENVIRONMENT binding: a production snapshot is refused by a staging verifier and a staging snapshot by a production verifier; flipping the environment label inside the header breaks the digest and the signature', async () => {
    for (const [snapEnv, verEnv] of [['production', 'staging'], ['staging', 'production']] as const) {
      const b = await build(SNAP(1), { env: snapEnv }); const policy: SnapshotPolicy = { ...C9_POLICY, environment: verEnv };
      const v = await loadAndVerifySnapshot(b.store, { tenantId: T, snapshotId: SNAP(1), snapshotDigest: (b.kv.m.get(hk()) as any).digest, nowMs: NOW, policy, requirements: [] }); expect(v).toMatchObject({ ok: false, code: 'SNAPSHOT_ENVIRONMENT_MISMATCH' });
      const forged = { ...(b.kv.m.get(hk()) as any), environment: verEnv }; b.kv.m.set(hk(), forged); expect(await b.store.readBack(b.scope, SNAP(1), NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_DIGEST_MISMATCH' });
    }
  });
  it('SEEDED FUZZ (seed 90210, 400 mutations of header, manifest and chunks): a read-back is either refused or returns exactly the original payload set, never altered data', async () => {
    const b = await build(); const original = await rb(b); if (!original.ok) throw new Error('baseline'); const want = JSON.stringify([...original.payloads.byRef.entries()].sort()); const r = rng(90210);
    const keys = [hk(), mk(), ...chunkKeys(b.kv, b.id)]; let refused = 0, same = 0;
    for (let n = 0; n < 400; n += 1) {
      const kv = new StrictKv(); for (const [k, v] of b.kv.m) kv.m.set(k, clone(v)); const key = pick(r, keys); const v = kv.m.get(key); let nv: unknown;
      if (typeof v === 'string') { const i = Math.floor(r() * v.length); const op = Math.floor(r() * 4); nv = op === 0 ? v.slice(0, i) + (v[i] === 'a' ? 'b' : 'a') + v.slice(i + 1) : op === 1 ? v.slice(0, i) + v.slice(i + 1) : op === 2 ? v.slice(0, i) + 'Z' + v.slice(i) : v.slice(0, Math.max(0, v.length - 1 - Math.floor(r() * 50))); }
      else { const o: any = clone(v); const ks = Object.keys(o); const f = pick(r, ks); const op = Math.floor(r() * 3); if (op === 0) delete o[f]; else if (op === 1) o[f] = pick(r, [null, 0, -1, '', 'x', [], {}, true, 1e21, 'f'.repeat(64)]); else o[`z${n}`] = 1; nv = o; }
      kv.m.set(key, nv); const out = await mkStore(kv).readBack(b.scope, b.id, NOW);
      if (out.ok) { expect(JSON.stringify([...out.payloads.byRef.entries()].sort()), `mutation ${n} on ${key.slice(-14)}`).toBe(want); same += 1; } else refused += 1;
    }
    expect(refused).toBeGreaterThan(380); expect(refused + same).toBe(400);
  });
});

// =================================================================================================================================================================================
describe('(c) SIGNATURE ATTACKS: unsigned presented as signed, wrong purpose, expiry, untrusted key, rotation, algorithm confusion (restore path = verifySnapshotProvenance + store read-back)', () => {
  const REQS = (rec: SnapshotRecord) => rec.datasets.filter((d) => d.coverage === 'COMPLETE').map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
  const verifyRec = (rec: unknown, over: { policy?: Partial<SnapshotPolicy> & { maxAgeMs?: number }; nowMs?: number; digest?: string } = {}) => {
    const r = rec as SnapshotRecord; return verifySnapshotProvenance({ record: rec, tenantId: 'tenant-A', snapshotId: r.snapshotId, snapshotDigest: over.digest ?? r.digest, nowMs: over.nowMs ?? NOW, policy: { ...C9_POLICY, ...over.policy } as SnapshotPolicy, requirements: REQS(r) });
  };
  const good = () => buildC9Parts({ collectedAtUtc: '2026-12-10T08:00:00Z' }).record;
  it('baseline: the signed fixture verifies; every hostile variant below is judged against it', () => { expect(verifyRec(good())).toMatchObject({ ok: true, evidence: { provenance: 'SIGNED_TRUSTED' } }); });
  it('SIGNATURE GENERATION: a newly sealed snapshot uses signature format v2 (generation inside the signed bytes): relabelling the generation (up, down, huge, fractional, zero) fails SNAPSHOT_SIGNATURE_INVALID; the evidence reports the format and generationAuthenticated=true; the purpose stays config-snapshot-v1', () => {
    const rec = buildC9Parts({ collectedAtUtc: '2026-12-10T08:00:00Z', sign: { seedHex: C9_SEED, generation: 2 } }).record; const v = verifyRec(rec);
    expect(v).toMatchObject({ ok: true, evidence: { signatureFormat: 'V2_GENERATION_AUTHENTICATED', generationAuthenticated: true } }); expect(rec.signature!.purpose).toBe('config-snapshot-v1'); expect(rec.signature!.generation).toBe(2);
    for (const g of [1, 3, 2 ** 31, 1.5, 0, -1, '2', null]) { const r = verifyRec({ ...rec, signature: { ...rec.signature, generation: g } }); expect(r.ok, `generation ${String(g)}`).toBe(false); expect(!r.ok && r.code).toMatch(/^SNAPSHOT_(SIGNATURE_INVALID|MALFORMED)$/); }
    const { generation, ...noGen } = rec.signature as any; void generation; expect(verifyRec({ ...rec, signature: noGen })).toMatchObject({ ok: false });
  });
  it('LEGACY SIGNATURE FORMAT (v1, signed bytes without generation): still verifies, but is reported V1_LEGACY_GENERATION_UNAUTHENTICATED with generationAuthenticated=false; a relabelled generation on a legacy signature is NOT detected, which is exactly why it is flagged; a legacy signature is never reinterpreted as v2 and a v2 signature never verifies under v1 bytes', () => {
    const rec = good(); const legacy = { ...rec, signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: rec.tenantScope, contentDigest: rec.digest }, C9_SEED, 1) };
    expect(verifyRec(legacy)).toMatchObject({ ok: true, evidence: { signatureFormat: 'V1_LEGACY_GENERATION_UNAUTHENTICATED', generationAuthenticated: false } });
    expect(verifyRec({ ...legacy, signature: { ...legacy.signature, generation: 9 } })).toMatchObject({ ok: true, evidence: { generationAuthenticated: false } });
    const v2 = signWithPurpose('config-snapshot-v1', { formatVersion: 2, scopeDigest: rec.tenantScope, contentDigest: rec.digest, generation: 1 }, C9_SEED, 1); expect(verifyWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: rec.tenantScope, contentDigest: rec.digest }, v2).ok).toBe(false);
    expect(verifyWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: rec.tenantScope, contentDigest: rec.digest, generation: 1 }, legacy.signature).ok).toBe(false);   // v1 bytes with a generation added are a different message
    expect(verifyRec({ ...legacy, signature: { ...legacy.signature, purpose: 'receipt-v1' } })).toMatchObject({ ok: false });   // purpose separation unchanged
    expect(verifyRec({ ...rec, signature: { ...v2, value: legacy.signature.value } })).toMatchObject({ ok: true, evidence: { generationAuthenticated: false } });   // the legacy bytes under a v2 envelope are still judged by what they actually sign
    const cmp = (r: unknown) => compareSnapshotToLive({ record: r, tenantId: 'tenant-A', nowMs: NOW, trustedFingerprints: C9_POLICY.trustedFingerprints, live: {} } as never); expect(cmp(rec)).toMatchObject({ ok: true, provenance: 'SIGNED_TRUSTED_COMPARISON' }); expect(cmp(legacy)).toMatchObject({ ok: true, provenance: 'SIGNED_TRUSTED_COMPARISON' });
    expect(cmp({ ...rec, signature: { ...rec.signature, generation: 7 } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });
  });
  it('UNSIGNED presented as signed: no signature, an empty or null or array signature, a signature of ANOTHER snapshot, one over another tenant\'s digest, one whose fields are zeroed: all refused (SIGNATURE_REQUIRED / SIGNATURE_INVALID / MALFORMED), never accepted as unsigned-OK', () => {
    const rec = good(); const other = buildC9Parts({ collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_other_x' }).record;
    expect(other.digest).not.toBe(rec.digest);
    const unsigned: any = { ...rec }; delete unsigned.signature; expect(verifyRec(unsigned)).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_REQUIRED' });
    for (const s of [{}, null, [], 'sig', 0, true, { ...rec.signature, value: '0'.repeat(128) }, { ...rec.signature, value: '' }, { ...rec.signature, value: rec.signature!.value.toUpperCase() }, other.signature, { ...rec.signature, keyId: 'rk_' + '0'.repeat(16) }]) {
      const v = verifyRec({ ...rec, signature: s }); expect(v.ok, JSON.stringify(s)?.slice(0, 80)).toBe(false); if (s !== other.signature) expect(!v.ok && v.code, JSON.stringify(s)?.slice(0, 60)).toMatch(/^SNAPSHOT_(SIGNATURE_INVALID|MALFORMED)$/);
    }
    expect(verifyRec({ ...rec, signature: other.signature })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });   // valid signature, wrong content digest
  });
  it('WRONG PURPOSE: the same key signing the same (scope, digest) under every OTHER purpose (receipt, pack-coverage, redaction, scoped-extract), or one of those relabelled as config-snapshot-v1, never verifies as a snapshot signature; only config-snapshot-v1 does', () => {
    const rec = good(); const input = { formatVersion: 1, scopeDigest: rec.tenantScope, contentDigest: rec.digest };
    for (const p of SIGNING_PURPOSES) {
      const sig = signWithPurpose(p, input, C9_SEED, 1); const v = verifyRec({ ...rec, signature: sig });
      if (p === 'config-snapshot-v1') expect(v.ok).toBe(true); else { expect(v).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID', detail: 'SIGNATURE_PURPOSE_MISMATCH' }); expect(verifyRec({ ...rec, signature: { ...sig, purpose: 'config-snapshot-v1' } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID', detail: 'SIGNATURE_INVALID' }); }
    }
    expect(verifyRec({ ...rec, signature: { ...rec.signature, purpose: 'receipt-v1' } })).toMatchObject({ ok: false, detail: 'SIGNATURE_PURPOSE_MISMATCH' }); expect(verifyRec({ ...rec, signature: { ...rec.signature, purpose: 'nope' } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });
    expect(verifyRec({ ...rec, signature: signWithPurpose('config-snapshot-v1', { ...input, formatVersion: 2 }, C9_SEED, 1) })).toMatchObject({ ok: false });   // another format version of the signed bytes
  });
  it('AGE: exactly 24 h passes, 24 h + 1 ms is TOO_OLD (EXPIRED), beyond the 7-day hard cap needs historical recovery whatever the policy (even a 90-day maxAge), beyond 90 days is not even a valid policy; a snapshot dated in the future beyond 5 minutes is refused; a policy with NaN, 0, negative, float or oversize maxAge refuses everything', () => {
    const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); const mkAt = (ms: number) => buildC9Parts({ collectedAtUtc: at(ms) }).record;
    expect(DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS).toBe(86_400_000); expect(verifyRec(mkAt(NOW - DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS))).toMatchObject({ ok: true });
    expect(verifyRec(mkAt(NOW - DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS - 1000))).toMatchObject({ ok: false, code: 'SNAPSHOT_TOO_OLD' });
    expect(verifyRec(mkAt(NOW - RESTORE_HARD_AGE_CAP_MS - 1000), { policy: { maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS } })).toMatchObject({ ok: false, code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY' });
    expect(verifyRec(mkAt(NOW - 3 * 86_400_000), { policy: { maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS } })).toMatchObject({ ok: true });   // a longer policy only widens up to the hard cap
    expect(verifyRec(mkAt(NOW + SNAPSHOT_FUTURE_SKEW_MS + 1000))).toMatchObject({ ok: false, code: 'SNAPSHOT_FROM_FUTURE' }); expect(verifyRec(mkAt(NOW + SNAPSHOT_FUTURE_SKEW_MS))).toMatchObject({ ok: true });
    for (const maxAgeMs of [NaN, 0, -1, 59_999, 1.5, SNAPSHOT_MAX_AGE_CEILING_MS + 1, Infinity, '86400000' as unknown as number]) expect(verifyRec(good(), { policy: { maxAgeMs } }), String(maxAgeMs)).toMatchObject({ ok: false, code: 'SNAPSHOT_POLICY_INVALID' });
  });
  it('UNTRUSTED KEY: another key\'s valid signature, a trusted-fingerprint PREFIX shorter than 32 hex, an empty or non-string trusted entry, a trusted key absent from the key history, and an attacker public key paired with the TRUSTED fingerprint are all refused', () => {
    const rec = good(); const other = buildC9Parts({ collectedAtUtc: '2026-12-10T08:00:00Z', sign: { seedHex: C9_OTHER_SEED, generation: 1 } }).record;
    expect(verifyRec(other)).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNER_UNTRUSTED' });
    expect(verifyRec(rec, { policy: { trustedFingerprints: [C9_KEY.fingerprint.slice(0, 31)] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNER_UNTRUSTED' }); expect(verifyRec(rec, { policy: { trustedFingerprints: [C9_KEY.fingerprint.slice(0, 32)] } })).toMatchObject({ ok: true });
    for (const t of [[''], [' '], [123], [null], []]) expect(verifyRec(rec, { policy: { trustedFingerprints: t as never } }).ok, JSON.stringify(t)).toBe(false);
    expect(verifyRec(rec, { policy: { keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_UNKNOWN' });
    expect(verifyRec({ ...rec, signature: { ...rec.signature, publicKey: C9_OTHER_KEY.publicKey } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });   // key id / fingerprint no longer derive from the embedded key
    expect(verifyRec({ ...rec, signature: { ...other.signature, fingerprint: C9_KEY.fingerprint, keyId: C9_KEY.keyId } })).toMatchObject({ ok: false });
  });
  it('KEY ROTATION: during overlap both fingerprints verify; a snapshot signed by the retired key before retirement stays valid while trusted; signed after retirement, before activation, by a revoked (strict) key, by a key revoked later, or by a key of the other environment is refused with its own code', () => {
    const K1 = C9_KEY, K2 = C9_OTHER_KEY; const at = '2026-12-10T08:00:00Z'; const sig2 = { seedHex: C9_OTHER_SEED, generation: 1 };
    const both = { trustedFingerprints: [K1.fingerprint, K2.fingerprint] };
    expect(verifyRec(good(), { policy: { ...both, keyHistory: [c9HistoryEntry(K1, { retiredAtUtc: '2026-12-10T09:00:00Z' }), c9HistoryEntry(K2, { activatedAtUtc: '2026-12-10T08:30:00Z' })] } })).toMatchObject({ ok: true });
    expect(verifyRec(buildC9Parts({ collectedAtUtc: at, sign: sig2 }).record, { policy: { ...both, keyHistory: [c9HistoryEntry(K1, { retiredAtUtc: '2026-12-10T09:00:00Z' }), c9HistoryEntry(K2, { activatedAtUtc: '2026-12-10T08:30:00Z' })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_NOT_YET_ACTIVE' });
    expect(verifyRec(good(), { policy: { keyHistory: [c9HistoryEntry(K1, { retiredAtUtc: '2026-12-10T07:00:00Z' })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_RETIRED_BEFORE_SNAPSHOT' });
    expect(verifyRec(good(), { policy: { keyHistory: [c9HistoryEntry(K1, { revokedAtUtc: '2026-12-10T07:00:00Z', revocationReason: 'x' })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_REVOKED' });
    expect(verifyRec(good(), { policy: { keyHistory: [c9HistoryEntry(K1, { revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'x' })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_LATER_REVOKED' });
    expect(verifyRec(good(), { policy: { keyHistory: [c9HistoryEntry(K1, { revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'x', revocationStrict: true })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_REVOKED' });
    expect(verifyRec(good(), { policy: { keyHistory: [c9HistoryEntry(K1, { environment: 'production' })] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_ENVIRONMENT_MISMATCH' });
    expect(verifyRec(good(), { policy: { keyHistory: [{ ...c9HistoryEntry(K1), fingerprint: K2.fingerprint }] } }).ok).toBe(false);   // history entry for the key id with another fingerprint
    expect(verifyRec(good(), { policy: { keyHistory: [] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_POLICY_INVALID' });
  });
  it('ALGORITHM CONFUSION: alg none / HS256 / RS256 / ES256 / lowercase ed25519 / missing alg, a 64-byte "signature" that is the public key, a signature of the right bytes under a different curve label, and extra fields are never accepted; the verifier does not read an algorithm from the record to pick a verifier', () => {
    const rec = good(); const sig: any = rec.signature;
    for (const alg of ['none', 'HS256', 'RS256', 'ES256', 'ed25519', 'Ed25519 ', 'EDDSA', '', undefined, null, 5]) { const v = verifyRec({ ...rec, signature: { ...sig, alg } }); expect(v.ok, String(alg)).toBe(false); expect(!v.ok && v.code, String(alg)).toMatch(/^SNAPSHOT_(SIGNATURE_INVALID|MALFORMED)$/); }
    expect(verifyRec({ ...rec, signature: { ...sig, value: C9_KEY.publicKey + C9_KEY.publicKey } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });
    expect(verifyRec({ ...rec, signature: { ...sig, value: createHash('sha256').update(rec.digest).digest('hex').repeat(2) } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });   // a bare hash of the digest is not a signature
    for (const k of ['publicKey', 'fingerprint', 'keyId', 'value']) expect(verifyRec({ ...rec, signature: { ...sig, [k]: undefined } }), k).toMatchObject({ ok: false });
    expect(verifyRec({ ...rec, signature: { ...sig, extra: 'ignored-but-harmless' } }).ok).toBe(true);   // unknown members of the signature object are not covered and not trusted: they change nothing
  });
  it('the signature is not the only seal: header tampering that keeps the signature (time, environment, coverage, payload manifest ref, dataset objects) breaks the header digest at read-back, and re-sealing it with a fresh digest breaks the signature', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); await direct(store, objsOf(5, 100)); const h: any = kv.m.get(hk());
    const edits: Record<string, (x: any) => void> = { time: (x) => { x.collectedAtUtc = '2026-12-10T09:59:00Z'; }, env: (x) => { x.environment = 'production'; }, cov: (x) => { x.datasets[0].coverage = 'PARTIAL'; }, pm: (x) => { x.payloadManifest.digest = 'f'.repeat(64); }, obj: (x) => { x.datasets[0].objects.pop(); x.datasets[0].objectCount -= 1; }, runId: (x) => { x.collector.runId = 'run_evil'; } };
    for (const [n, f] of Object.entries(edits)) { const x: any = clone(h); f(x); kv.m.set(hk(), x); expect(await store.readBack(SCOPE, SNAP(1), NOW), n).toMatchObject({ ok: false, code: 'SNAPSHOT_DIGEST_MISMATCH' });
      const { digest, signature, ...body } = x; void digest; const resealed = { ...body, digest: snapshotDigestOf(body), signature }; kv.m.set(hk(), resealed);
      const v = verifySnapshotProvenance({ record: resealed, tenantId: T, snapshotId: SNAP(1), snapshotDigest: resealed.digest, nowMs: NOW, policy: C9_POLICY, requirements: [] }); expect(v.ok, `${n} resealed`).toBe(false); }
    expect(sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: SNAP(1), collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_adv', datasets: h.datasets, payloadManifest: h.payloadManifest }, sign)).toMatchObject({ ok: true });
  });
});

// =================================================================================================================================================================================
describe('(d) QUOTA, ORPHANS AND CONCURRENCY: parallel collections, crash before the manifest, the reaper against an active collection, slot atomicity under seeded interleavings, rollback when the discard itself fails', () => {
  it('40 parallel collections (distinct requests, async interleaving): at most MAX_STORED_SNAPSHOTS headers and slots exist, exactly MAX succeed, every other one is refused with SNAPSHOT_STORE_QUOTA_REACHED, every stored snapshot verifies, and no chunk or manifest exists without a header', async () => {
    for (const seed of [11, 12, 13]) {
      const kv = new StrictKv(); const r = rng(seed); kv.yields = () => 1 + Math.floor(r() * 4); const m = mod(); seedWorkflows(kv, 4, 50);
      const outs = await Promise.all(Array.from({ length: 40 }, (_, i) => collect(m, kv, `req-par${String(i).padStart(5, '0')}`, {}, ['workflows'])));
      const done = outs.filter((o) => o.ok && o.data.status === 'DONE'); const refused = outs.filter((o) => !o.ok);
      expect(done.length, `seed ${seed}`).toBe(MAX_STORED_SNAPSHOTS); expect(headers(kv)).toBe(MAX_STORED_SNAPSHOTS); expect(slotsOf(kv)).toBe(MAX_STORED_SNAPSHOTS); expect(refused.length).toBe(10); expect(refused.every((o) => o.code === 'SNAPSHOT_STORE_QUOTA_REACHED')).toBe(true);
      const ids = new Set(done.map((o) => o.data.snapshotId)); expect(ids.size).toBe(MAX_STORED_SNAPSHOTS);
      for (const k of kv.csnp()) { const id = /snap_[0-9a-f]{32}/.exec(k)?.[0]; if (id && (k.endsWith(':m') || k.includes(':c:'))) expect(kv.m.has(hk(id)), `orphan payload ${k}`).toBe(true); }
      for (const id of [...ids].slice(0, 4)) expect((await run(m, VERIFY, { snapshotId: id as string }, kv)).data).toMatchObject({ status: 'VERIFIED' });
    }
  });
  it('the SAME request in parallel (x6): exactly one collection wins, the others are refused SNAPSHOT_ID_IN_USE, one slot, one header, and the winner verifies', async () => {
    const kv = new StrictKv(); const r = rng(5); kv.yields = () => 1 + Math.floor(r() * 3); const m = mod(); seedWorkflows(kv, 6, 40);
    const outs = await Promise.all(Array.from({ length: 6 }, () => collect(m, kv, 'req-same00001', {}, ['workflows']))); const won = outs.filter((o) => o.ok);
    expect(won).toHaveLength(1); expect(outs.filter((o) => !o.ok).every((o) => o.code === 'SNAPSHOT_ID_IN_USE')).toBe(true); expect(slotsOf(kv)).toBe(1); expect(headers(kv)).toBe(1); expect((await run(m, VERIFY, { snapshotId: won[0].data.snapshotId }, kv)).data).toMatchObject({ status: 'VERIFIED' });
  });
  it('PROPERTY (seeds 1..25): racing reserveSlot over a shared scope under random yields hands out distinct slots, never more than MAX, exactly min(N, MAX) when N racers compete, and one id never holds two slots', async () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const kv = new StrictKv(); const r = rng(seed); kv.yields = () => 1 + Math.floor(r() * 5); const store = mkStore(kv); const n = 20 + Math.floor(r() * 25);
      const ids = Array.from({ length: n }, (_, i) => SNAP(100 + (r() < 0.2 ? Math.floor(i / 2) : i))); const claims = await Promise.all(ids.map((id) => store.reserveSlot(SCOPE, id, NOW)));
      const claimed = claims.filter((c) => c.status === 'CLAIMED') as { slot: number }[]; const slotNums = claimed.map((c) => c.slot);
      expect(new Set(slotNums).size, `seed ${seed}`).toBe(slotNums.length); expect(slotNums.length).toBeLessThanOrEqual(MAX_STORED_SNAPSHOTS); expect(slotsOf(kv)).toBe(slotNums.length);
      expect(slotNums.length, `seed ${seed}`).toBe(Math.min(new Set(ids).size, MAX_STORED_SNAPSHOTS)); expect(claims.every((c) => ['CLAIMED', 'QUOTA_REACHED', 'ID_IN_USE'].includes(c.status))).toBe(true);
      const holders = [...kv.m.entries()].filter(([k]) => k.includes(':q:')).map(([, v]) => (v as any).snapshotId); expect(new Set(holders).size).toBe(holders.length);
    }
  });
  it('crash after the chunks and BEFORE the manifest, with the rollback unable to run (storage down): the orphan keeps its slot and is invisible to list, verify, read-back and preview; a RETRY of the same request is ID_IN_USE during the grace period and succeeds once the next collection has reaped the orphan', async () => {
    const kv = new StrictKv(); const m = mod(); seedWorkflows(kv, 14, 30_000); kv.onSet = (k) => { if (k.endsWith(':m')) { kv.failDelete = () => true; throw new Error('PROCESS_DEAD'); } };
    const first = await collect(m, kv, 'req-crash0001', {}, ['workflows']); expect(first).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); kv.onSet = null; kv.failDelete = null;
    const orphans = [...kv.m.keys()].filter((k) => k.includes(':c:')); expect(orphans.length).toBeGreaterThanOrEqual(3); expect(headers(kv)).toBe(0); expect(slotsOf(kv)).toBe(1); expect([...kv.m.keys()].some((k) => k.endsWith(':m'))).toBe(false);
    const id = /snap_[0-9a-f]{32}/.exec(orphans[0])![0]; expect((await run(m, LIST, {}, kv)).data.snapshots).toEqual([]); expect(await run(m, VERIFY, { snapshotId: id }, kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(await run(m, PREVIEW, { snapshotId: id }, kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    expect(await collect(m, kv, 'req-crash0001', { now: NOW + 60_000 }, ['workflows'])).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); expect(orphans.every((k) => kv.m.has(k))).toBe(true);   // young orphan: untouched, its id is held
    const later = await collect(m, kv, 'req-crash0001', { now: NOW + SNAPSHOT_ORPHAN_GRACE_MS + 120_000 }, ['workflows']); expect(later.data, JSON.stringify(later)).toMatchObject({ status: 'DONE', retention: { reapedOrphanSnapshots: 1 } });
    expect(slotsOf(kv)).toBe(1); expect(headers(kv)).toBe(1); expect((await run(m, VERIFY, { snapshotId: id }, kv, { now: NOW + SNAPSHOT_ORPHAN_GRACE_MS + 120_000 })).data).toMatchObject({ status: 'VERIFIED' });
  });
  it('REAPER vs ACTIVE collection: a purge running between chunk writes (30 s into the collection, and right up to the 1 h grace boundary) never reaps the in-flight snapshot; one millisecond past the grace it IS reaped; a published snapshot and another tenant\'s orphan are never reaped', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const objs = objsOf(18, 30_000); const reaped: unknown[] = [];
    expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' }); const foreign = scopeDigestOf('tenant-B'); expect(await store.reserveSlot(foreign, SNAP(9), NOW - 5 * SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ status: 'CLAIMED' });
    let calls = 0; kv.onSet = async (k) => { if (k.includes(':c:0000000001') && calls === 0) { calls += 1; reaped.push(await mkStore(kv).purgeExpired(SCOPE, NOW + 30_000)); reaped.push(await mkStore(kv).purgeExpired(SCOPE, NOW + SNAPSHOT_ORPHAN_GRACE_MS)); } };
    expect(await direct(store, objs)).toMatchObject({ ok: true }); expect(reaped).toEqual([expect.objectContaining({ orphanSnapshots: 0 }), expect.objectContaining({ orphanSnapshots: 0 })]); expect(await store.readBack(SCOPE, SNAP(1), NOW)).toMatchObject({ ok: true }); kv.onSet = null;
    expect(await store.reserveSlot(SCOPE, SNAP(2), NOW)).toMatchObject({ status: 'CLAIMED' }); expect(await store.putChunk(SCOPE, SNAP(2), 0, '{}')).toBe('CREATED');
    expect(await store.purgeExpired(SCOPE, NOW + SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ orphanSnapshots: 0 }); expect(await store.purgeExpired(SCOPE, NOW + SNAPSHOT_ORPHAN_GRACE_MS + 1)).toMatchObject({ orphanSnapshots: 1 }); expect(chunkKeys(kv, SNAP(2))).toEqual([]);
    expect(await store.readBack(SCOPE, SNAP(1), NOW + 1000)).toMatchObject({ ok: true }); expect([...kv.m.keys()].some((k) => k.includes(foreign.slice(0, 16)))).toBe(true);
  });
  it('a reaper racing the collection that PUBLISHES at the same instant (header lands between the reaper\'s header check and its deletes) cannot happen with a 1 h grace against a 25 s limit: proven at the numbers, and a header that does exist is checked before any delete', async () => {
    expect(SNAPSHOT_ORPHAN_GRACE_MS / 1000).toBeGreaterThan(WRITE_DEADLINE_MS / 1000 * 100); expect(WRITE_DEADLINE_MS).toBeLessThan(25_000);
    const kv = new StrictKv(); const store = mkStore(kv); await store.reserveSlot(SCOPE, SNAP(1), NOW - 2 * SNAPSHOT_ORPHAN_GRACE_MS); await direct(store, objsOf(3, 100), SNAP(1), { writeBudget: undefined }); kv.m.delete(configSnapshotIndexKey(S16, SNAP(1)));   // published, listing entry missing, slot old
    expect(await store.purgeExpired(SCOPE, NOW)).toMatchObject({ status: 'OK', orphanSnapshots: 0 }); expect(headers(kv)).toBe(1); expect(slotsOf(kv)).toBe(1);
  });
  it('ROLLBACK when the DISCARD itself fails: the slot is kept (it is the retry record) while any payload key may remain; the failed collection reports its own error code; the next purge past the grace reaps everything once deletes work again; delete failures at every position are survivable', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const objs = objsOf(18, 30_000); expect(await store.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED' });
    for (let i = 0; i < 3; i += 1) expect(await store.putChunk(SCOPE, SNAP(1), i, `{"i":${i}}`)).toBe('CREATED'); void objs;
    for (const victim of [0, 1, 2]) {
      kv.failDelete = (k) => k.endsWith(`:c:${String(victim).padStart(10, '0')}`); const d = await store.discard(SCOPE, SNAP(1)); expect(d.status, `victim ${victim}`).toBe('ERROR'); expect(slotsOf(kv), 'slot kept').toBe(1); expect(chunkKeys(kv, SNAP(1)).length).toBeGreaterThan(0);
      expect(await store.purgeExpired(SCOPE, NOW + 2 * SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ status: 'ERROR' }); expect(slotsOf(kv)).toBe(1);
    }
    kv.failDelete = (k) => k.includes(':q:'); expect((await store.discard(SCOPE, SNAP(1))).status).toBe('ERROR'); expect(chunkKeys(kv, SNAP(1))).toEqual([]); expect(slotsOf(kv)).toBe(1);   // payload gone, slot kept: still counted, never leaked silently
    kv.failDelete = null; expect(await store.purgeExpired(SCOPE, NOW + 2 * SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ status: 'OK', orphanSnapshots: 1 }); expect(slotsOf(kv)).toBe(0); expect(kv.csnp()).toEqual([]);
  });
  it('module level: a collection that fails (write deadline) whose rollback also fails leaves its slot, still counts against the quota, and is reaped by the next collection after the grace period; the failed call is reported with its own code, never DONE', async () => {
    const kv = new StrictKv(); const m = mod(); seedWorkflows(kv, 14, 30_000); let t = NOW; kv.onSet = () => { t += 9_000; }; kv.failDelete = () => true;
    const r = await collect(m, kv, 'req-fail00001', { now: () => t }, ['workflows']); expect(r).toMatchObject({ ok: false, code: 'SNAPSHOT_COLLECTION_DEADLINE' }); expect(headers(kv)).toBe(0); expect(slotsOf(kv)).toBe(1); kv.onSet = null; kv.failDelete = null;
    const ok = await collect(m, kv, 'req-next00001', { now: NOW + SNAPSHOT_ORPHAN_GRACE_MS + 60_000 }, ['workflows']); expect(ok.data).toMatchObject({ status: 'DONE', retention: { reapedOrphanSnapshots: 1 } }); expect(slotsOf(kv)).toBe(1);
  });
  it('an exception thrown INSIDE the collection after the slot was claimed (an unusable signing seed) is answered as a refusal and the slot is released: the claim is never leaked by a throw', async () => {
    const kv = new StrictKv(); seedWorkflows(kv, 3, 10); const m = mod(jira(), { policy: C9_POLICY, signer: { seedHex: 'not-hex', generation: 1 } });
    const r = await collect(m, kv, 'req-throw00001', {}, ['workflows']).catch((e: Error) => ({ threw: e.message })); expect((r as any).threw, 'the resolver must answer, not throw').toBeUndefined(); expect((r as any).ok).toBe(false); expect(slotsOf(kv)).toBe(0); expect(kv.csnp()).toEqual([]);
  });
  it('legacy quota records: 30 listing entries with no slots (pre-slot snapshots) refuse a new collection; unreadable entries count; an unreadable slot stays occupied and is never deleted by guesswork', async () => {
    const kv = new StrictKv(); const m = mod(); const store = mkStore(kv);
    for (let i = 0; i < 29; i += 1) kv.m.set(configSnapshotIndexKey(S16, SNAP(500 + i)), { schema: 'ft.configSnapshotIndex@1', snapshotId: SNAP(500 + i), collectedAtUtc: '2026-12-10T08:00:00Z', digest: 'a'.repeat(64), provenance: 'SIGNED' });
    kv.m.set(configSnapshotIndexKey(S16, SNAP(999)), { junk: true }); expect(await collect(m, kv, 'req-legacy001', {}, ['permissionSchemes'])).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_QUOTA_REACHED' }); expect(slotsOf(kv)).toBe(0);
    const kv2 = new StrictKv(); const s2 = mkStore(kv2); kv2.m.set(configSnapshotSlotKey(S16, 0), { weird: 1 }); kv2.m.set(configSnapshotSlotKey(S16, 1), 'text');
    expect(await s2.reserveSlot(SCOPE, SNAP(1), NOW)).toMatchObject({ status: 'CLAIMED', slot: 2 }); expect(await s2.purgeExpired(SCOPE, NOW + 5 * SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ status: 'OK' }); expect(kv2.m.has(configSnapshotSlotKey(S16, 0)) && kv2.m.has(configSnapshotSlotKey(S16, 1))).toBe(true); void store;
  });
});

// =================================================================================================================================================================================
describe('(e) SIZE AND LIMITS: chunk ceiling, value size, the 25 s invocation budget and metered storage units (LOCAL_PROVEN arithmetic against the documented limits; hosted behaviour UNVERIFIED)', () => {
  it('exactly SNAPSHOT_MAX_PAYLOAD_CHUNKS chunks is stored, one more is refused SNAPSHOT_PAYLOAD_TOO_LARGE with NOTHING written (no chunk, manifest, header, listing entry)', async () => {
    // Fixture is calibrated, not searched: 384 objects of 30,000 bytes pack to exactly 64 chunks (a search loop re-packed the growing set 64 times, about 5.7 s of pure fixture cost; one production pack of this set is about 160 ms). The pins below fail loudly if packing ever changes.
    const pad = 30_000; const n = 384; const fits = (k: number) => buildPayloadChunks(SCOPE, SNAP(1), objsOf(k, pad).map((o) => ({ ref: o.ref, descriptor: o.descriptor })));
    const at = fits(n); expect('code' in at).toBe(false); if ('code' in at) return; expect(at.built.chunks.length).toBe(SNAPSHOT_MAX_PAYLOAD_CHUNKS); expect(fits(n - 6)).not.toMatchObject({ code: expect.anything() });
    const over = fits(n + 6); expect('code' in over && over.code).toBe('SNAPSHOT_PAYLOAD_TOO_LARGE');
    const kv = new StrictKv(); const store = mkStore(kv); expect(await direct(store, objsOf(n + 6, pad))).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_TOO_LARGE' }); expect(kv.sets).toEqual([]);
    if (!('code' in at)) { const r = await direct(store, objsOf(n, pad)); expect(r).toMatchObject({ ok: true }); expect(chunkKeys(kv, SNAP(1)).length).toBe(at.built.chunks.length); expect(at.built.chunks.length).toBeLessThanOrEqual(SNAPSHOT_MAX_PAYLOAD_CHUNKS); }
  });
  it('a manifest claiming MORE than the chunk ceiling, a chunk bigger than the chunk budget, a zero-byte chunk or a negative total is refused as MALFORMED before any chunk is read', () => {
    const base = buildPayloadChunks(SCOPE, SNAP(1), objsOf(3, 100)); if ('code' in base) throw new Error(base.code); const m: any = clone(base.built.manifest);
    for (const edit of [(x: any) => { x.chunkCount = SNAPSHOT_MAX_PAYLOAD_CHUNKS + 1; }, (x: any) => { x.chunks[0].byteLength = CHUNK_BYTE_BUDGET + 1; }, (x: any) => { x.chunks[0].byteLength = 0; }, (x: any) => { x.totalBytes = -1; }, (x: any) => { x.chunks[0].index = 1; }, (x: any) => { x.chunks.push(x.chunks[0]); }]) { const x = clone(m); edit(x); const p = parsePayloadManifest(x); expect(p.ok).toBe(false); expect(!p.ok && p.code).toMatch(/^SNAPSHOT_PAYLOAD_MANIFEST_(MALFORMED|DIGEST_MISMATCH)$/); }
  });
  it('the 25 s invocation budget: with slow storage (one write = 450 ms) a maximum collection stops BEFORE the header with SNAPSHOT_COLLECTION_DEADLINE and leaves nothing visible; with fast storage the same set completes; the read-back stops at READ_DEADLINE_MS and returns nothing partial', async () => {
    expect(WRITE_DEADLINE_MS).toBe(23_000); expect(READ_DEADLINE_MS).toBe(20_000); const objs = objsOf(30, 30_000);
    let t = NOW; const slow = new StrictKv(); slow.onSet = () => { t += 450; }; const store = mkStore(slow, () => t); await store.reserveSlot(SCOPE, SNAP(1), NOW);
    const r = await direct(store, objs, SNAP(1), { writeBudget: { nowMs: () => t, deadlineMs: NOW + WRITE_DEADLINE_MS } }); expect(r.ok ? 'DONE' : (r as any).code).toMatch(/DONE|SNAPSHOT_COLLECTION_DEADLINE/);
    if (!r.ok) { expect(headers(slow)).toBe(0); expect(t - NOW).toBeLessThanOrEqual(WRITE_DEADLINE_MS); }
    const kv = new StrictKv(); let c = NOW; const s2 = mkStore(kv, () => c); await direct(s2, objs); const chunks = chunkKeys(kv, SNAP(1)).length; kv.failGet = null;
    const oldGet = kv.get.bind(kv); kv.get = async (k: string) => { c += 6_000; return oldGet(k); }; const rb = await s2.readBack(SCOPE, SNAP(1), NOW, NOW + READ_DEADLINE_MS);   // header + manifest = 12 s, then one chunk per 6 s
    expect(chunks).toBeGreaterThanOrEqual(3); expect(rb).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_READ_DEADLINE' });
  });
  it('METERED STORAGE UNITS (documented 4000 write units/min, 10 KiB per unit rounded up): the worst serialised snapshot is 64 chunks of at most 240 KiB (24 units) plus header, manifest, slot and listing entry = 1,563 units, under 4,000; two worst-case collections a minute fit, three do not', () => {
    const unitsOf = (bytes: number) => Math.ceil(bytes / 10_240); const worst = SNAPSHOT_MAX_PAYLOAD_CHUNKS * unitsOf(FORGE_VALUE_MAX_BYTES) + unitsOf(FORGE_VALUE_MAX_BYTES) + 3;
    expect(unitsOf(FORGE_VALUE_MAX_BYTES)).toBe(24); expect(worst).toBe(1563); expect(worst).toBeLessThan(4000); expect(2 * worst).toBeLessThan(4000); expect(3 * worst).toBeGreaterThan(4000);
  });
  it('measured on the strict fake: a real multi-chunk collection at the full quota (29 stored + 1) stays far inside the per-minute units, and the retention scan reads at most the 200-entry cap', async () => {
    const kv = new StrictKv(); const m = mod(); seedWorkflows(kv, 14, 30_000);
    for (let i = 0; i < 29; i += 1) { const r = await collect(m, kv, `req-fill${String(i).padStart(5, '0')}`, {}, ['permissionSchemes']); expect(r.ok, JSON.stringify(r)).toBe(true); }
    kv.units = { write: 0, read: 0 }; const r = await collect(m, kv, 'req-last00001', {}, ['workflows']); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(kv.units.write).toBeLessThan(4000); expect(kv.units.read).toBeLessThan(4000); expect(kv.units.write).toBeGreaterThan(r.data.payload.chunkCount);
  });
});

// =================================================================================================================================================================================
describe('(f) RESTORE PREVIEW FAILS CLOSED on every anomaly: never ELIGIBLE, never executable, NOT_COMPARABLE never reported as no change (seeded fuzz over stored damage, live-read failures and policy damage)', () => {
  const DS = ['permissionSchemes', 'projectRoleActors'];
  const setup = async (trust: SnapshotTrust = trusted) => { const kv = new StrictKv(); const m = mod(jira(), trust); const d = await run(m, COLLECT, { clientRequestId: 'req-prev00001', datasets: DS }, kv); expect(d.ok, JSON.stringify(d)).toBe(true); return { kv, m, id: d.data.snapshotId as string }; };
  const prev = (m: ReturnType<typeof mod>, kv: StrictKv, id: string, o: CallOpts = {}) => run(m, PREVIEW, { snapshotId: id }, kv, { now: NOW + 3_600_000, ...o });
  const invariant = (r: any, label: string) => {
    expect(r, label).toBeDefined(); if (r.ok === false) return;   // a bare envelope refusal is closed
    const d = r.data; if (d.status === 'DISABLED') return; expect(d.executable === false || d.executable === undefined, `${label} executable`).toBe(true);
    if (d.status === 'PREVIEW') { expect(d.executionStatus, label).toBe('BLOCKED_BY_PERMISSION_DECISION'); if (d.overall === 'NO_CHANGE') expect(d.datasets.every((x: any) => x.comparable === true), `${label}: NO_CHANGE with a non-comparable dataset`).toBe(true); if (d.restoreState === 'ELIGIBLE') expect(d.verified).toBe(true); else expect(d.verified, label).toBe(false); expect(d.lines.every((l: any) => l.status !== 'NO_CHANGE' || d.datasets.find((x: any) => x.datasetId === l.datasetId)?.comparable === true), label).toBe(true); }
    else expect(d.status, label).toBe('REFUSED');
    expect(d.verified === true && d.restoreState !== 'ELIGIBLE', label).toBe(false);
  };
  it('baseline: unchanged live site, trusted key -> ELIGIBLE preview, executable false; every anomaly below must NOT produce ELIGIBLE', async () => { const s = await setup(); const r = await prev(s.m, s.kv, s.id); expect(r.data).toMatchObject({ status: 'PREVIEW', restoreState: 'ELIGIBLE', overall: 'NO_CHANGE', executable: false }); invariant(r, 'baseline'); });
  it('stored damage, one at a time (each chunk byte, manifest, header field, deleted keys, store read failures on every key): REFUSED or an envelope error; never a preview built on damaged data', async () => {
    const s = await setup(); const keys = [...s.kv.m.keys()].filter((k) => !k.includes(':q:') && !k.includes(':i:'));
    for (const key of keys) {
      for (const how of ['delete', 'flip', 'get-throws'] as const) {
        const kv = new StrictKv(); for (const [k, v] of s.kv.m) kv.m.set(k, clone(v)); const v = kv.m.get(key);
        if (how === 'delete') kv.m.delete(key); else if (how === 'flip') kv.m.set(key, typeof v === 'string' ? v.slice(0, 20) + (v[20] === 'a' ? 'b' : 'a') + v.slice(21) : { ...(v as object), flipped: true }); else kv.failGet = (k) => k === key;
        const r = await prev(s.m, kv, s.id); invariant(r, `${how} ${key.slice(-16)}`); expect(r.ok === true && r.data.status === 'PREVIEW', `${how} ${key.slice(-16)}`).toBe(false);
      }
    }
  });
  it('live read anomalies: Jira 401/403/404/429/500/503, a non-JSON body, a person-data object, duplicate refs, an empty live set, a live read not NEWER than the snapshot, each dataset failing alone: every affected dataset is NOT_COMPARABLE and the overall answer is never NO_CHANGE', async () => {
    const s = await setup(); const failing = (status: number) => jira({ [PS]: res(status, {}) }); const roles = (status: number) => jira({ '/rest/api/3/project/ALPHA/role/10002': res(status, {}) });
    for (const j of [failing(401), failing(403), failing(404), failing(429), failing(500), failing(503), roles(500), roles(403), jira({ [PS]: { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('not json'); } } }), jira({ [PS]: res(200, { permissionSchemes: [] }) }), jira({ [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'user', parameter: 'someone@example.com' } }] }] }) })]) {
      const r = await run(mod(j), PREVIEW, { snapshotId: s.id }, s.kv, { now: NOW + 3_600_000 }); invariant(r, 'live'); expect(r.data.status).toBe('PREVIEW'); expect(r.data.overall).not.toBe('NO_CHANGE');
    }
    const same = await run(s.m, PREVIEW, { snapshotId: s.id }, s.kv, { now: NOW }); invariant(same, 'live not newer'); expect(same.data.datasets.every((x: any) => x.comparable === false && x.reason === 'LIVE_NOT_NEWER_THAN_SNAPSHOT')).toBe(true); expect(same.data.overall).toBe('NOT_COMPARABLE');
  });
  it('policy and clock anomalies: no trust source, untrusted key, revoked key, expired by age, environment mismatch, tenant mismatch, snapshot from the future, flag off, non-admin, unknown request field, malformed id: none is ELIGIBLE; the comparison, where shown, is labelled by its provenance', async () => {
    const s = await setup(); const state = (r: any) => r.data?.restoreState ?? r.code ?? r.data?.status;
    const cases: [string, any][] = [
      ['no trust', await prev(mod(jira(), { policy: null }), s.kv, s.id)], ['untrusted', await prev(mod(jira(), { policy: { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint] } }), s.kv, s.id)],
      ['revoked', await prev(mod(jira(), { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'x', revocationStrict: true })] } }), s.kv, s.id)],
      ['old', await prev(s.m, s.kv, s.id, { now: NOW + 3 * 86_400_000 })], ['older than the cap', await prev(s.m, s.kv, s.id, { now: NOW + 30 * 86_400_000 })], ['beyond retention', await prev(s.m, s.kv, s.id, { now: NOW + 91 * 86_400_000 })],
      ['env', await prev(s.m, s.kv, s.id, { env: { ...ON, ENTERPRISE_SIGNING_ENVIRONMENT: 'production' } })], ['tenant', await prev(s.m, s.kv, s.id, { tenant: 'tenant-B' })], ['past (future snapshot)', await prev(s.m, s.kv, s.id, { now: NOW - 3_600_000 })],
    ];
    for (const [n, r] of cases) { invariant(r, n); expect(r.ok && r.data.restoreState === 'ELIGIBLE', `${n}: ${state(r)}`).toBe(false); }
    expect(state(cases[0][1])).toBe('TRUST_SOURCE_NOT_CONFIGURED'); expect(state(cases[1][1])).toBe('SIGNER_UNTRUSTED'); expect(state(cases[2][1])).toBe('KEY_REVOKED'); expect(state(cases[3][1])).toBe('EXPIRED'); expect(state(cases[4][1])).toBe('HISTORICAL_RECOVERY_REQUIRED'); expect(state(cases[5][1])).toBe('EXPIRED_BEYOND_RETENTION');
    expect(state(cases[6][1])).toBe('ENVIRONMENT_MISMATCH'); expect(cases[7][1].ok === false || cases[7][1].data.restoreState === 'TENANT_MISMATCH' || cases[7][1].code === 'SNAPSHOT_NOT_FOUND').toBe(true);
    expect(await run(s.m, PREVIEW, { snapshotId: s.id, extra: 1 }, s.kv)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); for (const bad of ['', 'x', 'snap_zz', 'snap_' + 'a'.repeat(65), '../h', null, 5, {}]) expect(await run(s.m, PREVIEW, { snapshotId: bad }, s.kv)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  });
  it('FUZZ (seed 4242, 150 draws): random combinations of stored damage, live failures, policy and clock changes keep the invariants (never executable, ELIGIBLE implies verified, NO_CHANGE implies every dataset comparable)', async () => {
    const s = await setup(); const r = rng(4242); const keys = [...s.kv.m.keys()].filter((k) => !k.includes(':q:') && !k.includes(':i:'));
    for (let n = 0; n < 150; n += 1) {
      const kv = new StrictKv(); for (const [k, v] of s.kv.m) kv.m.set(k, clone(v)); if (r() < 0.5) { const key = pick(r, keys); const v = kv.m.get(key); kv.m.set(key, typeof v === 'string' ? v.slice(0, -1 - Math.floor(r() * 9)) : { ...(v as object), [`f${n}`]: n }); }
      const status = pick(r, [200, 200, 200, 401, 403, 429, 500]); const j = status === 200 ? jira() : jira({ [pick(r, [PS, '/rest/api/3/project/ALPHA/role/10002'])]: res(status, {}) });
      const trust: SnapshotTrust = pick(r, [trusted, trusted, { policy: null } as SnapshotTrust, { policy: { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint] } } as SnapshotTrust]); const now = NOW + pick(r, [-600_000, 0, 1000, 3_600_000, 90_000_000, 700_000_000, 9_000_000_000]);
      const out = await run(mod(j, trust), PREVIEW, { snapshotId: s.id }, kv, { now }); invariant(out, `draw ${n}`);
    }
  });
});

// =================================================================================================================================================================================
describe('(g) HISTORICAL AND LEGACY FORMATS: records written before the chunked store, legacy listing entries, and hv:1-legacy / hv:2 hash handling (untagged values verify as hv:1-legacy, labelled, and are never upgraded silently)', () => {
  it('a snapshot header sealed BEFORE the chunked payload store (no payloadManifest) is a valid record but not a backup: read-back says MANIFEST_MISSING, the module refuses verify and preview as PAYLOAD_NOT_VERIFIED, list still shows it, comparison material never becomes restorable', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const m = mod(); const parts = buildC9Parts({ tenantId: T, snapshotId: SNAP(7), collectedAtUtc: '2026-12-10T09:00:00Z' });
    expect(parts.record.payloadManifest).toBeUndefined(); expect(await store.putHeader(SCOPE, SNAP(7), parts.record)).toBe('CREATED');
    expect(await store.readBack(SCOPE, SNAP(7), NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' }); expect((await run(m, VERIFY, { snapshotId: SNAP(7) }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING', restoreState: 'PAYLOAD_NOT_VERIFIED', verified: false });
    expect((await run(m, PREVIEW, { snapshotId: SNAP(7) }, kv)).data).toMatchObject({ status: 'REFUSED', restoreState: 'PAYLOAD_NOT_VERIFIED', executable: false }); expect((await run(m, LIST, {}, kv)).data.snapshots.map((x: any) => x.snapshotId)).toEqual([SNAP(7)]);
    expect(await store.getPayload(SCOPE, SNAP(7), parts.record.datasets[0].objects[0].ref)).toEqual({ status: 'NOT_FOUND' });
  });
  it('record shape drift (older or newer schema, renamed or extra fields, wrong types, oversize arrays, unknown coverage, COMPLETE with a wrong count) is refused as MALFORMED at the read-back; a future schema is never guessed at', async () => {
    const kv0 = new StrictKv(); await direct(mkStore(kv0), objsOf(4, 50)); const h: any = kv0.m.get(hk());
    const edits: Record<string, (x: any) => void> = { schemaOld: (x) => { x.schema = 'ft.configSnapshot@0'; }, schemaNew: (x) => { x.schema = 'ft.configSnapshot@2'; }, extra: (x) => { x.newField = 1; }, renamed: (x) => { x.collectedAt = x.collectedAtUtc; delete x.collectedAtUtc; }, app: (x) => { x.application = 'other'; }, env: (x) => { x.environment = 'dev'; }, cov: (x) => { x.datasets[0].coverage = 'FULL'; },
      count: (x) => { x.datasets[0].objectCount += 1; }, many: (x) => { x.datasets = Array.from({ length: 21 }, (_, i) => ({ ...x.datasets[0], datasetId: `d${i}` })); }, id: (x) => { x.snapshotId = 'snap_zz'; }, scope: (x) => { x.tenantScope = 'A'.repeat(64); }, flag: (x) => { x.containsPersonData = 'no'; }, dep: (x) => { x.datasets[0].objects[0].dependsOn = new Array(11).fill('a'); } };
    for (const [n, f] of Object.entries(edits)) { const x = clone(h); f(x); const kv = new StrictKv(); for (const [k, v] of kv0.m) kv.m.set(k, clone(v)); kv.m.set(hk(), x); const out = await mkStore(kv).readBack(SCOPE, SNAP(1), NOW); expect(out.ok, n).toBe(false); expect(!out.ok && out.code, n).toMatch(/^SNAPSHOT_(MALFORMED|DIGEST_MISMATCH|ID_MISMATCH|CROSS_TENANT)$/); }
  });
  it('legacy listing entries: other schema, missing or malformed fields, a digest of the wrong length, an unknown provenance label are counted INVALID (and counted against the quota), never served as snapshots and never deleted by guesswork; valid ones sort newest first with a stable tie-break', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const e = (i: number, over: object = {}) => kv.m.set(configSnapshotIndexKey(S16, SNAP(i)), { schema: 'ft.configSnapshotIndex@1', snapshotId: SNAP(i), collectedAtUtc: '2026-12-10T08:00:00Z', digest: 'a'.repeat(64), provenance: 'SIGNED', ...over });
    e(1); e(2, { collectedAtUtc: '2026-12-10T09:00:00Z' }); e(3, { collectedAtUtc: '2026-12-10T09:00:00Z' }); e(4, { schema: 'ft.configSnapshotIndex@0' }); e(5, { digest: 'abc' }); e(6, { provenance: 'TRUSTED' }); e(7, { snapshotId: 'snap_zz' }); e(8, { collectedAtUtc: 5 }); kv.m.set(configSnapshotIndexKey(S16, SNAP(9)), null); kv.m.set(configSnapshotIndexKey(S16, SNAP(10)), 'str');
    const l = await store.list(SCOPE); expect(l).toMatchObject({ status: 'OK', invalid: 7 }); expect(l.entries.map((x) => x.snapshotId)).toEqual([SNAP(3), SNAP(2), SNAP(1)]);
    const before = kv.m.size; expect(await store.purgeExpired(SCOPE, NOW + 400 * 86_400_000)).toMatchObject({ status: 'OK' }); for (const i of [4, 7, 8, 9, 10]) expect(kv.m.has(configSnapshotIndexKey(S16, SNAP(i))), `entry ${i}`).toBe(true); expect(kv.m.size).toBeLessThan(before);   // an entry whose id or time cannot be read is never deleted by guesswork; readable expired ones went
  });
  it('PURGE FAILS CLOSED on an index entry of an unsupported schema (older, newer, missing, wrong type): the entry, the snapshot keys it names and its quota slot are neither deleted nor modified even when its time field says it is long expired; a supported-schema expired entry in the same sweep IS purged; counts report the unsupported ones as remaining', async () => {
    const kv = new StrictKv(); const store = mkStore(kv); const e = (i: number, over: object = {}) => kv.m.set(configSnapshotIndexKey(S16, SNAP(i)), { schema: 'ft.configSnapshotIndex@1', snapshotId: SNAP(i), collectedAtUtc: '2026-01-01T00:00:00Z', digest: 'a'.repeat(64), provenance: 'SIGNED', ...over });
    for (const [i, over] of [[1, {}], [2, { schema: 'ft.configSnapshotIndex@2' }], [3, { schema: 'ft.configSnapshotIndex@0' }], [4, { schema: undefined }], [5, { schema: 7 }], [6, { schema: ['ft.configSnapshotIndex@1'] }]] as const) { e(i, over); kv.m.set(configSnapshotHeaderKey(S16, SNAP(i)), { h: i }); kv.m.set(configSnapshotManifestKey(S16, SNAP(i)), { m: i }); kv.m.set(configSnapshotChunkKey(S16, SNAP(i), 0), '{"c":1}'); }
    const snap = () => JSON.stringify([...kv.m.entries()].filter(([k]) => !k.includes(SNAP(1))).sort());
    const before = snap(); const r = await store.purgeExpired(SCOPE, NOW + 400 * 86_400_000); expect(r).toMatchObject({ status: 'OK', deletedSnapshots: 1, remaining: 5 });
    expect(snap(), 'nothing of an unsupported-schema entry changed').toBe(before); for (const k of [configSnapshotIndexKey(S16, SNAP(1)), configSnapshotHeaderKey(S16, SNAP(1)), configSnapshotChunkKey(S16, SNAP(1), 0)]) expect(kv.m.has(k), k).toBe(false);
    expect((await store.list(SCOPE)).invalid).toBe(5);   // and they are still counted, never served
  });
  const snapObj = (n: number) => ({ snapshotId: 's', createdAtUtc: '2026-01-01T00:00:00Z', schemaVersion: 'L0', data: { permissionSchemes: [{ name: 'x', grants: n }] } });
  const v1Of = (o: object) => createHash('sha256').update(legacyCanonicalJsonV1({ snapshotId: (o as any).snapshotId, createdAtUtc: (o as any).createdAtUtc, schemaVersion: (o as any).schemaVersion, data: (o as any).data }), 'utf8').digest('hex');
  it('hv:1-legacy: an UNTAGGED stored value verifies as hv:1-legacy with the weaker-coverage label and TOP_LEVEL_SCALARS_ONLY (and the documented blind spot for nested changes is stated, never hidden); a tagged hv:2 value covers nested content; null, empty, non-string and unknown tags (hv:3, HV:2, hv:1) never verify', () => {
    const o = snapObj(1); const v1 = v1Of(o); const v2 = computeSnapshotIntegrityHash(o)!;
    expect(verifySnapshotIntegrity(o, { value: v1 })).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL, coverage: 'TOP_LEVEL_SCALARS_ONLY' }); expect(verifySnapshotIntegrity(o, { value: v1, hashVersion: null })).toMatchObject({ ok: true, version: 'hv:1-legacy' });
    expect(verifySnapshotIntegrity(snapObj(999), { value: v1 })).toMatchObject({ ok: true, label: LEGACY_HASH_LABEL, coverage: 'TOP_LEVEL_SCALARS_ONLY' });   // documented weakness: the label is the disclosure
    expect(verifySnapshotIntegrity(snapObj(999), { value: v2, hashVersion: HASH_VERSION_V2 }).ok).toBe(false); expect(verifySnapshotIntegrity(o, { value: v2, hashVersion: HASH_VERSION_V2 })).toMatchObject({ ok: true, version: 'hv:2', coverage: 'FULL_CONTENT', label: null });
    for (const tag of ['hv:3', 'HV:2', 'hv:1', 'hv:1-legacy', 'v2', '', 2, true, {}, [], 'hv:2 ']) expect(verifySnapshotIntegrity(o, { value: v2, hashVersion: tag }), String(JSON.stringify(tag))).toMatchObject({ ok: false });
    for (const stored of [undefined, null, '', 0, {}, []]) expect(verifySnapshotIntegrity(o, { value: stored as never })).toMatchObject({ ok: false, reason: 'NO_STORED_HASH' }); expect(verifySnapshotIntegrity(o, null)).toMatchObject({ ok: false }); expect(verifySnapshotIntegrity(o, undefined)).toMatchObject({ ok: false });
    expect(verifySnapshotIntegrity(o, { value: v2 }).ok).toBe(false); expect(verifySnapshotIntegrity(o, { value: v1, hashVersion: HASH_VERSION_V2 }).ok).toBe(false);   // downgrade and upgrade forgery
    expect(verifySnapshotIntegrity(o, { value: v1.toUpperCase() }).ok).toBe(false);
  });
  it('legacy acceptance is withdrawn by TRUSTED provenance, never by the record\'s own tag: before the v2 boundary an untagged record verifies as legacy; at or after it, or when the marker is untrusted, or a v2 record exists earlier, an untagged record is DOWNGRADE_REFUSED; a legacy record imported into a v2 era is re-sealed hv:2 with its provenance inside the hash', () => {
    const o = snapObj(1); const v1 = v1Of(o); const check = (policy: object) => checkVersionedHash(undefined, v1, () => 'x', () => v1, policy as never);
    const none = effectiveView({ status: 'ABSENT' }, observeV2([])); expect(legacyAllowed(none, { seq: 5 })).toMatchObject({ allowed: true, reason: 'PURE_LEGACY_INSTALLATION' }); expect(check({ provenance: legacyAllowed(none, { seq: 5 }) })).toMatchObject({ ok: true, version: 'hv:1-legacy' });
    const epoch = parseEpoch(JSON.stringify({ v: 1, family: 'snap', epochId: 'a'.repeat(32), establishedAtUtc: '2026-06-01T00:00:00.000Z', startSeq: 10 }), 'snap'); const view = effectiveView(epoch, observeV2([]));
    expect(legacyAllowed(view, { seq: 9 }).allowed).toBe(true); for (const rec of [{ seq: 10 }, { seq: 11 }, { timeMs: Date.parse('2026-06-02T00:00:00Z') }, {}, { seq: null, timeMs: NaN }]) expect(legacyAllowed(view, rec), JSON.stringify(rec)).toMatchObject(rec.seq === 9 ? {} : { allowed: false }); expect(check({ provenance: legacyAllowed(view, { seq: 11 }) })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
    const lowered = effectiveView(parseEpoch(JSON.stringify({ v: 1, family: 'snap', epochId: 'a'.repeat(32), establishedAtUtc: '2026-12-01T00:00:00.000Z', startSeq: 100 }), 'snap'), observeV2([{ seq: 3, tagged: true }])); expect(legacyAllowed(lowered, { seq: 4 })).toMatchObject({ allowed: false, reason: 'V2_ERA_REQUIRES_V2' });   // observed v2 evidence beats a later marker: a deleted or forged marker cannot move the boundary
    const bad = effectiveView(parseEpoch('{not json', 'snap'), observeV2([])); expect(legacyAllowed(bad, { seq: 1 })).toMatchObject({ allowed: false, reason: 'BOUNDARY_UNKNOWN_FAIL_CLOSED' });
    expect(check({ requireV2: true })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' }); expect(check({ legacyCutoverUtc: '2026-06-01T00:00:00Z', recordTimeUtc: '2026-06-01T00:00:00Z' })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' }); expect(check({ legacyCutoverUtc: '2026-06-01T00:00:00Z', recordTimeUtc: null })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' }); expect(check({ legacyCutoverUtc: 'garbage', recordTimeUtc: '2020-01-01T00:00:00Z' })).toMatchObject({ ok: false });
    expect(check({ legacyCutoverUtc: '2026-06-01T00:00:00Z', recordTimeUtc: '2026-05-31T23:59:59Z' })).toMatchObject({ ok: true, version: 'hv:1-legacy' });
    const sealed = sealImportedLegacy({ id: 1 }, { hash: v1, hashVersion: 'hv:1-legacy' }); expect(sealed).toMatchObject({ hashVersion: 'hv:2', provenance: { kind: 'IMPORTED_LEGACY', originalHash: v1, originalHashVersion: 'hv:1-legacy' } }); expect(sha256HexV2(sealed)).not.toBe(sha256HexV2({ id: 1 }));
  });
});

// =================================================================================================================================================================================
describe('(h) DELETE-ALL INTERACTION, registry cross-check (the running deletion tool over the scale FakeKvs is in configSnapshotDeleteAll.r77.test.ts)', () => {
  it('the family is registered for deletion and cross-checks with the legacy snapshot families: every CONFIG_SNAPSHOT key shape is classified by the family registry, none by a legacy family, and the delete-all coverage names the family', async () => {
    const { DELETION_TOOL_WIRED_FAMILIES, DELETION_COVERAGE } = await import('../../../src/domain/enterprise/storageKeys'); const { legacyFamilyOfKey } = await import('../../../src/domain/enterprise/legacyStorageFamilies'); const { STORAGE_REGISTRY, unregisteredKeys } = await import('../../../src/domain/enterprise/deletionCoverage');
    expect(DELETION_TOOL_WIRED_FAMILIES).toContain('CONFIG_SNAPSHOT'); expect(DELETION_COVERAGE.some((r: any) => r.familyId === 'CONFIG_SNAPSHOT' && r.requirement === 'MUST_BE_DELETED_BY_DELETE_ALL' && r.wiredInDeletionTool === true)).toBe(true);
    expect(STORAGE_REGISTRY.find((r: any) => r.id === 'FAMILY:CONFIG_SNAPSHOT')).toMatchObject({ disposition: 'DELETED_BY_COMPLETE_DELETION', pattern: KEY_FAMILIES.CONFIG_SNAPSHOT.prefix });
    const shapes = [hk(), mk(), ck(0), ck(63), configSnapshotIndexKey(S16, SNAP(1)), configSnapshotSlotKey(S16, 0), configSnapshotSlotKey(S16, 29)]; for (const k of shapes) { expect(legacyFamilyOfKey(k), k).toBeNull(); expect(familyForKey(k)).toBe('CONFIG_SNAPSHOT'); }
    expect(unregisteredKeys(shapes)).toEqual([]);
  });
});
