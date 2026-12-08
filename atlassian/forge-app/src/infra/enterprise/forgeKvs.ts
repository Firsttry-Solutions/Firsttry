/**
 * The Forge KVS adapter of the enterprise KvStore port, complete (R66 Integration A). `forgeKvsAdapter` (R65, domain/enterprise/kvPort.ts) stays exported unchanged.
 * `createForgeKvStore` adds what the production path needs and the thin adapter lacks:
 *   - VALUE GUARD   a value over the platform limit (PLATFORM_LIMITS.kvsValueBytes, 240 KiB) is refused BEFORE the call (KvValueTooLargeError), never truncated.
 *   - TTL CLASSES   a write without an explicit ttl takes the class of its key (storageKeys.ttlOrNull; chain/legacy keys 90 d); an explicit ttl above 365 d is refused;
 *                   a key outside every registered family is refused (KV_KEY_NOT_REGISTERED) so nothing can be stored that deletion and retention do not know.
 *   - CREATE-ONLY   plain keys use keyPolicy FAIL_IF_EXISTS (an expired-but-unswept key counts as existing, platform behaviour); entity records use entityStore.createIfAbsent.
 *   - ERRORS        a platform error with responseDetails.status 429 is annotated code RATE_LIMITED / status 429 so publication's RATE_LIMITED translation fires (the real SDK
 *                   error carries the status only in responseDetails). The original error is kept as `cause`; nothing is swallowed.
 *   - LISTING       beginsWith query with a limit and cursor; expired-but-unswept keys are listed (deletion must reach them). `getWithMeta` exposes EXPIRE_TIME so readers
 *                   treat a past-expiry value as absent.
 *   - ENTITY FAMILIES  `ejob:` and `ectl:` keys are routed to the ftjob entity for get, delete and list (a namespace listing appends them); writing them through this
 *                   store is refused (ENTITY_FAMILY_WRITE_REQUIRES_ENTITY_STORE): their writes are conditional and belong to EntityStore.
 */
import { forgeKvsAdapter } from '../../domain/enterprise/kvPort';
import type { KvPage, KvStore, SetOptions } from '../../domain/enterprise/kvPort';
import { PLATFORM_LIMITS } from '../../domain/enterprise/platformLimits';
import { GOVERNANCE_ENTITY_PREFIXES, KEY_FAMILIES, MAX_KVS_TTL_DAYS, familyForKey, isGovernanceCellKey } from '../../domain/enterprise/storageKeys';
import { ttlAssignment } from '../../domain/enterprise/runKeys';
import { CONTROL_LOGICAL_KEYS, JOB_INDEX, entityKeyOf, entityKeysOf, logicalKeyOfEntityKey, type EntityStore } from './entityStore';

export { forgeKvsAdapter };

export class KvValueTooLargeError extends Error { readonly code = 'VALUE_TOO_LARGE'; constructor(readonly key: string, readonly bytes: number, readonly limit: number) { super(`VALUE_TOO_LARGE:${bytes}>${limit}`); this.name = 'KvValueTooLargeError'; } }
export class KvPolicyError extends Error { constructor(readonly code: 'KV_KEY_NOT_REGISTERED' | 'KV_TTL_ABOVE_CEILING' | 'ENTITY_FAMILY_WRITE_REQUIRES_ENTITY_STORE' | 'KV_VALUE_NOT_SERIALISABLE' | 'ENTITY_LISTING_NOT_CONFIGURED', readonly key: string) { super(`${code}:${key}`); this.name = 'KvPolicyError'; } }

export interface KvStoreWithMeta extends KvStore { getWithMeta(key: string): Promise<{ value: unknown; expireAtMs: number | null } | undefined> }
/** Access to the `ftgov` governance cells for get, delete and listing (R68). Writes belong to the GovernanceStore. */
export interface GovernanceCellPort { get(key: string): Promise<unknown>; delete(key: string): Promise<void>; /** `family` (R76): when given, only the cells of that key family (the `by-family` index narrowed by equality) so a listing of ONE family does not page through every governance cell. */ listPage(cursor: string | null, n: number, family?: string): Promise<{ keys: string[]; nextCursor: string | null }> }
export interface ForgeKvStoreOptions { entities?: EntityStore; governanceCells?: GovernanceCellPort; metadataExpire: unknown; valueLimitBytes?: number; allowKey?: (key: string) => boolean }

const CHAIN_PREFIX = 'ft:chain:v2:';
/** Annotate a platform rate-limit error in place of re-wrapping it (keeps the SDK error identity and stack). */
export function normaliseKvError(e: unknown): unknown {
  const status = (e as { responseDetails?: { status?: number } } | null)?.responseDetails?.status;
  if (status === 429 && e && typeof e === 'object') { const o = e as Record<string, unknown>; if (o.code !== 'RATE_LIMITED') o.platformCode = o.code; o.code = 'RATE_LIMITED'; o.status = 429; }
  return e;
}
const guard = async <T = any>(f: () => Promise<T>): Promise<T> => { try { return await f(); } catch (e) { throw normaliseKvError(e); } };

export function createForgeKvStore(kvs: any, beginsWith: (prefix: string) => unknown, opts: ForgeKvStoreOptions): KvStoreWithMeta {
  if (!kvs || typeof beginsWith !== 'function' || !opts) throw new Error('FORGE_KV_STORE_PORTS_INVALID');
  const limit = opts.valueLimitBytes ?? PLATFORM_LIMITS.kvsValueBytes;
  const registered = (key: string) => familyForKey(key) !== null || key.startsWith(CHAIN_PREFIX) || ttlAssignment(key) !== null || (opts.allowKey?.(key) ?? false);
  const entities = opts.entities;
  const jobPrefix = KEY_FAMILIES.JOB_ENTITY.prefix, ctlPrefix = KEY_FAMILIES.CONTROL_RECORD.prefix;

  const plainPage = async (prefix: string, cursor: string | null, n: number): Promise<KvPage> => {
    let q = kvs.query().where('key', beginsWith(prefix)).limit(n);
    if (cursor) q = q.cursor(cursor);
    const res: any = await guard<any>(() => q.getMany());
    return { keys: (res.results as Array<{ key: string }>).map((r) => r.key), nextCursor: res.nextCursor ?? null };
  };
  const entityKeys = async (prefix: string, cursor: string | null, n: number): Promise<KvPage> => {
    const wantsJobs = jobPrefix.startsWith(prefix) || prefix.startsWith(jobPrefix);
    const wantsCtl = ctlPrefix.startsWith(prefix) || prefix.startsWith(ctlPrefix);
    if (!entities) { if (wantsJobs || wantsCtl) throw new KvPolicyError('ENTITY_LISTING_NOT_CONFIGURED', prefix); return { keys: [], nextCursor: null }; }
    const out: string[] = [];
    if (wantsCtl && !cursor) for (const k of CONTROL_LOGICAL_KEYS) if (k.startsWith(prefix)) { for (const ek of entityKeysOf(k)) { if ((await guard(() => entities.get(ek))) !== undefined) { out.push(k); break; } } }
    let next: string | null = null;
    if (wantsJobs) {
      const page = await guard(() => entities.queryByIndex(JOB_INDEX, { limit: n, cursor }));
      for (const r of page.records) { const l = logicalKeyOfEntityKey(r.key); if (l && l.startsWith(prefix) && !out.includes(l)) out.push(l); }
      next = page.nextCursor;
    }
    return { keys: out, nextCursor: next };
  };

  const govCells = opts.governanceCells;
  const govList = async (prefix: string, cursor: string | null, n: number): Promise<KvPage> => {
    if (!govCells) throw new KvPolicyError('ENTITY_LISTING_NOT_CONFIGURED', prefix);
    // R76 ROOT CAUSE FIX: the cell listing used to page the WHOLE governance index and filter by prefix afterwards, so a page of `n` cells could hold no key of the requested family (an empty page WITH a cursor).
    // A caller that probes with limit 1 (the history pump's idle check) then concluded "no ledgers" and never ran. The family is derived from the prefix exactly as the writer derives it (familyForKey).
    const fam = familyForKey(`${prefix}0`) ?? undefined;
    const page = await guard(() => govCells.listPage(cursor, n, fam));
    return { keys: page.keys.filter((k) => k.startsWith(prefix)), nextCursor: page.nextCursor };
  };
  const govTouches = (prefix: string) => GOVERNANCE_ENTITY_PREFIXES.some((g) => g.startsWith(prefix) || prefix.startsWith(g));

  return {
    async get(key) {
      if (isGovernanceCellKey(key) && govCells) { const c: any = await guard(() => govCells.get(key)); if (c !== undefined && c !== null) return typeof c.value === 'string' ? JSON.parse(c.value) : c.value; }   // the cell, else a plain key of the same name
      const e = entityKeyOf(key);
      if (!e) return guard(() => kvs.get(key));
      if (!entities) throw new KvPolicyError('ENTITY_LISTING_NOT_CONFIGURED', key);
      for (const ek of entityKeysOf(key)) { const v = await guard(() => entities.get(ek)); if (v !== undefined) return v; }   // both layouts (see entityStore.entityKeysOf)
      return undefined; },
    async getWithMeta(key) {
      if (entityKeyOf(key)) { const v = await this.get(key); return v === undefined ? undefined : { value: v, expireAtMs: null }; }
      const r: any = await guard<any>(() => kvs.get(key, { metadataFields: [opts.metadataExpire] }));
      if (r === undefined || r === null) return undefined;
      const t = typeof r.expireTime === 'string' ? Date.parse(r.expireTime) : NaN;
      return { value: r.value, expireAtMs: Number.isFinite(t) ? t : null };
    },
    async set(key, value, o?: SetOptions) {
      if (entityKeyOf(key)) throw new KvPolicyError('ENTITY_FAMILY_WRITE_REQUIRES_ENTITY_STORE', key);
      if (!registered(key)) throw new KvPolicyError('KV_KEY_NOT_REGISTERED', key);
      const json = JSON.stringify(value);
      if (json === undefined) throw new KvPolicyError('KV_VALUE_NOT_SERIALISABLE', key);
      const bytes = Buffer.byteLength(json, 'utf8');
      if (bytes > limit) throw new KvValueTooLargeError(key, bytes, limit);
      let ttl = o?.ttl;
      if (ttl && (ttl.unit !== 'DAYS' || !Number.isInteger(ttl.value) || ttl.value < 1 || ttl.value > MAX_KVS_TTL_DAYS)) throw new KvPolicyError('KV_TTL_ABOVE_CEILING', key);
      if (!ttl) { const a = ttlAssignment(key); ttl = a ? a.ttl ?? undefined : undefined; }
      await guard(() => kvs.set(key, value, { ...(ttl ? { ttl } : {}), ...(o?.failIfExists ? { keyPolicy: 'FAIL_IF_EXISTS' } : {}) }));
    },
    async delete(key) {
      if (isGovernanceCellKey(key) && govCells) await guard(() => govCells.delete(key));   // and the plain key of the same name below (idempotent): delete-all must leave neither
      const e = entityKeyOf(key);
      if (e) { if (!entities) throw new KvPolicyError('ENTITY_LISTING_NOT_CONFIGURED', key); for (const ek of entityKeysOf(key)) await guard(() => entities.delete(ek)); return; }
      await guard(() => kvs.delete(key));
    },
    async list(prefix, cursor, n) {
      if (govCells && govTouches(prefix) && !prefix.startsWith(jobPrefix) && !prefix.startsWith(ctlPrefix)) {
        // plain keys first (a family may hold plain keys, e.g. the lineage heads), then the governance cells
        if (cursor && cursor.startsWith('g|')) { const g = await govList(prefix, cursor.slice(2) || null, n); return { keys: g.keys, nextCursor: g.nextCursor ? `g|${g.nextCursor}` : null }; }
        const plain = await plainPage(prefix, cursor && cursor.startsWith('p|') ? cursor.slice(2) : null, n);
        if (plain.nextCursor) return { keys: plain.keys, nextCursor: `p|${plain.nextCursor}` };
        const g = await govList(prefix, null, n);
        return { keys: [...plain.keys, ...g.keys], nextCursor: g.nextCursor ? `g|${g.nextCursor}` : null };
      }
      // Composite cursor: "p|<plain cursor>" while the plain query has pages, then "e|<entity cursor>".
      const touchesEntities = jobPrefix.startsWith(prefix) || ctlPrefix.startsWith(prefix) || prefix.startsWith(jobPrefix) || prefix.startsWith(ctlPrefix);
      const plainOnly = !touchesEntities || prefix.startsWith(jobPrefix) || prefix.startsWith(ctlPrefix);
      if (prefix.startsWith(jobPrefix) || prefix.startsWith(ctlPrefix)) { const p = await entityKeys(prefix, cursor, n); return p; }
      if (plainOnly) return plainPage(prefix, cursor, n);
      if (cursor && cursor.startsWith('e|')) { const p = await entityKeys(prefix, cursor.slice(2) || null, n); return { keys: p.keys, nextCursor: p.nextCursor ? `e|${p.nextCursor}` : null }; }
      const plain = await plainPage(prefix, cursor && cursor.startsWith('p|') ? cursor.slice(2) : null, n);
      if (plain.nextCursor) return { keys: plain.keys, nextCursor: `p|${plain.nextCursor}` };
      const ent = await entityKeys(prefix, null, n);
      return { keys: [...plain.keys, ...ent.keys], nextCursor: ent.nextCursor ? `e|${ent.nextCursor}` : null };
    },
  };
}
