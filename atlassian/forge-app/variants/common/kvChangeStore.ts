/**
 * VARIANT-ONLY (never imported from src/): the same append-only create-only version-slot change store as src/infra/enterprise/writeChangeStore.ts, with the record schema as a parameter
 * so the governed trash-field workflow can persist its own record type. Staged next to src/ by the variant build; imports resolve because variants/ is a sibling of src/.
 */
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import { LIST_PAGE_SIZE } from '../../src/domain/enterprise/kvPort';
import type { StoredChange, WriteChangeStore } from '../../src/domain/enterprise/writes/writePort';
import { ttlFor, writeChangePrefix, writeChangeSlotKey, writeDayPrefix, writeDaySlotKey } from '../../src/domain/enterprise/storageKeys';
import { isAlreadyExists } from '../../src/infra/kvlock';

const MAX_LIST_PAGES = 20;
const MAX_FORWARD_PROBES = 500;
const RETRIES = 5;
interface Slot<T> { readonly n: number; readonly value: T }

export function createKvSchemaChangeStore<R extends { readonly changeId: string; readonly schema: string }>(kv: KvStore, schema: R['schema']): WriteChangeStore<R> {
  const ttl = ttlFor('WRITE_CHANGE');
  async function createOnly(key: string, value: unknown): Promise<boolean> {
    try { await kv.set(key, value, { ttl, failIfExists: true }); return true; } catch (e) { if (isAlreadyExists(e)) return false; throw e; }
  }
  async function latest<T>(prefix: string, keyOf: (n: number) => string): Promise<Slot<T> | null> {
    let listedMax = 0; let cursor: string | null = null;
    for (let page = 0; ; page++) {
      if (page >= MAX_LIST_PAGES) throw new Error('WRITE_STORE_SCAN_BUDGET_EXCEEDED');
      const p = await kv.list(prefix, cursor, LIST_PAGE_SIZE);
      for (const k of p.keys) { const t = k.slice(prefix.length); if (k.startsWith(prefix) && /^\d{10}$/.test(t) && Number(t) > listedMax) listedMax = Number(t); }
      cursor = p.nextCursor; if (!cursor) break;
    }
    let best: Slot<T> | null = null;
    for (let n = Math.max(listedMax, 1); n >= 1 && best === null; n--) { const v = await kv.get(keyOf(n)); if (v !== undefined && v !== null) best = { n, value: v as T }; else if (listedMax - n > 3) break; }
    if (best === null) return null;
    for (let i = 0; i < MAX_FORWARD_PROBES; i++) { const v = await kv.get(keyOf(best.n + 1)); if (v === undefined || v === null) return best; best = { n: best.n + 1, value: v as T }; }
    throw new Error('WRITE_STORE_CHAIN_TOO_LONG');
  }
  const check = (changeId: string, v: unknown): R => { const r = v as R; if (!r || typeof r !== 'object' || r.changeId !== changeId || r.schema !== schema) throw new Error('STORED_CHANGE_CORRUPT'); return r; };
  return {
    async get(_scope: string, changeId: string): Promise<StoredChange<R> | null> {
      const l = await latest<unknown>(writeChangePrefix(changeId), (n) => writeChangeSlotKey(changeId, n)); return l === null ? null : { record: check(changeId, l.value), version: l.n };
    },
    async create(_scope, changeId, record) { check(changeId, record); return createOnly(writeChangeSlotKey(changeId, 1), record); },
    async replace(_scope, changeId, record, expectedVersion) {
      check(changeId, record); if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error('WRITE_STORE_VERSION_INVALID');
      const cur = await latest<unknown>(writeChangePrefix(changeId), (n) => writeChangeSlotKey(changeId, n)); if (cur === null || cur.n !== expectedVersion) return null;
      return (await createOnly(writeChangeSlotKey(changeId, expectedVersion + 1), record)) ? expectedVersion + 1 : null;
    },
    async reserveDaily(_scope, day, n, cap) {
      if (!Number.isInteger(n) || n < 1 || !Number.isInteger(cap)) throw new Error('WRITE_STORE_COUNT_INVALID');
      for (let i = 0; i < RETRIES; i++) {
        const cur = await latest<{ total: number }>(writeDayPrefix(day), (k) => writeDaySlotKey(day, k)); const total = cur && Number.isInteger(cur.value.total) ? cur.value.total : 0;
        if (total + n > cap) return false;
        if (await createOnly(writeDaySlotKey(day, (cur?.n ?? 0) + 1), { total: total + n })) return true;
      }
      return false;   // sustained contention: fail closed (no reservation, no write)
    },
  };
}

