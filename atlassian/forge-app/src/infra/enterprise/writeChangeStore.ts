/**
 * WriteChangeStore over the enterprise KvStore (R77 WRITE C2). No Forge import; the KvStore is injected (forgeKvsAdapter in production, a fake in tests).
 * Plain KVS keys have no compare-and-set, so a change is an APPEND-ONLY chain of create-only version slots `<prefix><changeId>:s:<10-digit n>` (family WRITE_CHANGE, audit-period TTL on every slot):
 * `replace(expected)` creates slot expected+1 with `failIfExists`; of any number of concurrent writers exactly one succeeds, the others get null. The latest slot is the highest listed one, then
 * confirmed forward by strict point reads (a stale listing can only make a write fail, never succeed wrongly). Slots are never overwritten or deleted (no silent mutation of a governed record)
 * and every key lives under the family prefix, so the installation enumeration, delete-all and the TTL reach them. The per-day item counter uses the same chain (`day:<date>:s:<n>`).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { LIST_PAGE_SIZE } from '../../domain/enterprise/kvPort';
import type { ChangeRecord } from '../../domain/enterprise/writes/restoreField';
import type { StoredChange, WriteChangeStore } from '../../domain/enterprise/writes/writePort';
import { ttlFor, writeChangePrefix, writeChangeSlotKey, writeDayPrefix, writeDaySlotKey, writeSwitchPrefix, writeSwitchSlotKey } from '../../domain/enterprise/storageKeys';
import { isAlreadyExists } from '../kvlock';

const MAX_LIST_PAGES = 20;
const MAX_FORWARD_PROBES = 500;
const RETRIES = 5;
interface Slot<T> { readonly n: number; readonly value: T }

export function createKvWriteChangeStore(kv: KvStore): WriteChangeStore<ChangeRecord> {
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
  // every governed-write capability's plan schema is accepted (restoreField, trashField, createTask, ...): the journey plans are trashField
  const check = (changeId: string, v: unknown): ChangeRecord => { const r = v as ChangeRecord; if (!r || typeof r !== 'object' || r.changeId !== changeId || typeof r.schema !== 'string' || !/^ft\.writeChange\.[A-Za-z]+@1$/.test(r.schema)) throw new Error('STORED_CHANGE_CORRUPT'); return r; };
  return {
    async get(_scope: string, changeId: string): Promise<StoredChange<ChangeRecord> | null> {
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

/**
 * Installation kill switch of the write capability: an append-only chain of create-only slots `{enabled, atMs}` in the same family. ABSENT = OFF (default OFF per installation: an administrator must switch
 * it on); every later slot is an explicit administrator decision, so turning it off is immediate and leaves a trace. A read that fails or finds a malformed slot is OFF (fail closed).
 */
export interface WriteSwitch { enabled(): Promise<boolean>; set(enabled: boolean, atMs: number): Promise<boolean> }
export function createKvWriteSwitch(kv: KvStore, scope?: string): WriteSwitch {
  writeSwitchPrefix(scope);   // validates the scope before anything is read or written
  const ttl = ttlFor('WRITE_CHANGE');
  async function latest(): Promise<{ n: number; enabled: boolean } | null> {
    const prefix = writeSwitchPrefix(scope); let listedMax = 0; let cursor: string | null = null;
    for (let page = 0; ; page++) { if (page >= MAX_LIST_PAGES) throw new Error('WRITE_STORE_SCAN_BUDGET_EXCEEDED'); const p = await kv.list(prefix, cursor, LIST_PAGE_SIZE); for (const k of p.keys) { const t = k.slice(prefix.length); if (k.startsWith(prefix) && /^\d{10}$/.test(t) && Number(t) > listedMax) listedMax = Number(t); } cursor = p.nextCursor; if (!cursor) break; }
    let best: { n: number; enabled: boolean } | null = null; const read = async (n: number) => { const v = (await kv.get(writeSwitchSlotKey(n, scope))) as { enabled?: unknown } | null | undefined; return v === undefined || v === null ? null : { n, enabled: v.enabled === true }; };
    for (let n = Math.max(listedMax, 1); n >= 1 && best === null; n--) { best = await read(n); if (best === null && listedMax - n > 3) break; }
    if (best === null) return null;
    for (let i = 0; i < MAX_FORWARD_PROBES; i++) { const nx = await read(best.n + 1); if (nx === null) return best; best = nx; }
    throw new Error('WRITE_STORE_CHAIN_TOO_LONG');
  }
  return {
    async enabled() { try { return (await latest())?.enabled === true; } catch (e) { void e; return false; } },
    async set(enabled, atMs) {
      for (let i = 0; i < RETRIES; i++) {
        const cur = await latest(); if ((cur?.enabled ?? false) === enabled) return enabled;
        try { await kv.set(writeSwitchSlotKey((cur?.n ?? 0) + 1, scope), { enabled, atMs }, { ttl, failIfExists: true }); return enabled; } catch (e) { if (!isAlreadyExists(e)) throw e; }
      }
      throw new Error('WRITE_SWITCH_CONTENTION');
    },
  };
}
