/**
 * Fake Forge KVS + Custom Entity Store that ENFORCES the documented platform limits (see limits.mts for provenance) and is instrumented:
 *   - value <= 240 KiB, key <= 500 chars, TTL <= 1 year, transaction <= 25 operations / 4 MB / each key once, <= 20 entities, query page size,
 *   - 4,000 reads and 4,000 writes per virtual minute in 10 KB units, 1,000 ops per virtual second,
 *   - expired records stay readable (with their expireTime) until sweepExpired(), as the platform deletes asynchronously,
 *   - FAIL_IF_EXISTS counts an expired-but-unswept record as existing (documented), conditional entity transactions, set(returnValue: PREVIOUS),
 *   - every operation is counted (Meter) and every WRITE is numbered, so a test can inject a failure or a process kill at write N.
 *
 * Atomicity: the check-and-apply part of every operation is one synchronous block, so a concurrent operation never interleaves with it; the response
 * latency (virtual) comes after the effect is applied, which is how a kill during the response leaves the write applied (ASSUMPTION, undocumented).
 *
 * The error shapes (`code`, `status`) are ASSUMPTIONS: the SDK's real error classes are not available offline. The product only inspects `code`/`message`
 * text and `responseDetails.status` (see infra/kvlock.ts isAlreadyExists), which this double provides for the conflict case.
 */
import type { HarnessContext } from './context.mts';
import type { KvsOpKind, KvsOpRecord } from './meter.mts';
import { PlatformKilledError } from './invocation.mts';
import type { KvsWriteOpName } from './faults.mts';
import { validateEntityValue } from '../../__mocks__/kvs-fake';

export class KvsError extends Error {
  readonly responseDetails: { status: number };
  constructor(readonly code: string, message: string, readonly status: number, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'KvsError';
    this.responseDetails = { status };
  }
}

export const MetadataField = { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' } as const;
export const WhereConditions = { beginsWith: (prefix: string) => ({ condition: 'BEGINS_WITH', values: [prefix] }) };

type Cond = { condition: string; values: unknown[] };
const cond = (condition: string) => (...values: unknown[]): Cond => ({ condition, values });
export const FilterConditions = {
  equalTo: cond('EQUAL_TO'), notEqualTo: cond('NOT_EQUAL_TO'), lessThan: cond('LESS_THAN'), lessThanEqualTo: cond('LESS_THAN_EQUAL_TO'),
  greaterThan: cond('GREATER_THAN'), greaterThanEqualTo: cond('GREATER_THAN_EQUAL_TO'), exists: (): Cond => ({ condition: 'EXISTS', values: [true] }),
  notExists: (): Cond => ({ condition: 'NOT_EXISTS', values: [true] }), beginsWith: cond('BEGINS_WITH'),
};
export class Filter<_T = unknown> {
  private op: 'and' | 'or' = 'and';
  private list: Array<{ property: string } & Cond> = [];
  and(property: string, c: Cond): this { this.op = 'and'; this.list.push({ property, ...c }); return this; }
  or(property: string, c: Cond): this { this.op = 'or'; this.list.push({ property, ...c }); return this; }
  operator(): 'and' | 'or' { return this.op; }
  filters(): Array<{ property: string } & Cond> { return this.list; }
}

function holds(rec: any, f: any): boolean {
  if (!f) return true;
  const one = (c: { property: string; condition: string; values: unknown[] }) => {
    const v = rec === undefined || rec === null ? undefined : rec[c.property];
    const a = c.values[0] as any;
    switch (c.condition) {
      case 'EQUAL_TO': return v === a;
      case 'NOT_EQUAL_TO': return v !== a;
      case 'LESS_THAN': return typeof v === 'number' && v < a;
      case 'LESS_THAN_EQUAL_TO': return typeof v === 'number' && v <= a;
      case 'GREATER_THAN': return typeof v === 'number' && v > a;
      case 'GREATER_THAN_EQUAL_TO': return typeof v === 'number' && v >= a;
      case 'EXISTS': return v !== undefined;
      case 'NOT_EXISTS': return v === undefined;
      case 'BEGINS_WITH': return typeof v === 'string' && v.startsWith(a);
      default: return false;
    }
  };
  const list = f.filters();
  return f.operator() === 'or' ? list.some(one) : list.every(one);
}

interface Rec { json: string; bytes: number; expireAtMs: number | null; ttlSetAtMs: number }
const TTL_UNIT_MS: Record<string, number> = { SECONDS: 1_000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 };
/** ASSUMPTION: the documented key grammar (letters, digits and : . _ - # and spaces, not only spaces). */
const KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
const utf8 = (s: string) => Buffer.byteLength(s, 'utf8');

export class FakeKvs {
  private readonly store = new Map<string, Rec>();
  private readonly entities = new Map<string, Map<string, Rec>>();
  private seq = 0;
  private writeSeq = 0;
  private readSeq = 0;
  private readonly minute = new Map<number, { reads: number; writes: number }>();
  private readonly second = new Map<number, number>();
  private readonly failDeleteKeys = new Set<string>();
  /** Secret storage (`getSecret`/`setSecret`/`deleteSecret`): a separate key space that no query lists, as on the platform. */
  private readonly secretStore = new Map<string, unknown>();
  private readonly failDeleteSecrets = new Set<string>();
  /**
   * EVENTUAL-CONSISTENCY fault injection for QUERIES only (a point `get` stays strongly consistent, as documented for the platform). `fn(scope, trueKeys)` returns the keys the query LISTS: scope is
   * 'kvs' (plain keys) or `entity:<name>`. Examples: `() => []` (stale-empty listing right after deletes), `(_s, ks) => ks.filter(k => !k.includes('late'))` (late-visible writes / keys missing from a
   * listing), `(_s, ks) => [...ks, 'ft:gov:v1:policy:ghost']` (a deleted key still listed). A listed key that does not exist comes back with a null value. Reset with `setQueryView(null)`.
   */
  queryView: ((scope: string, keys: string[]) => string[]) | null = null;
  setQueryView(fn: ((scope: string, keys: string[]) => string[]) | null): void { this.queryView = fn; }
  rawSecretKeys(prefix = ''): string[] { return [...this.secretStore.keys()].filter((k) => k.startsWith(prefix)).sort(); }
  rawSecretSet(key: string, value: unknown): void { this.secretStore.set(key, value); }
  failDeleteOfSecrets(keys: string[]): void { keys.forEach((k) => this.failDeleteSecrets.add(k)); }
  clearSecretFaults(): void { this.failDeleteSecrets.clear(); }
  rawSecretGet(key: string): unknown { return this.secretStore.get(key); }
  /** The API object the product code receives as `kvs` from '@forge/kvs'. */
  readonly kvs: any;

  constructor(private readonly ctx: HarnessContext) {
    this.kvs = this.buildApi();
  }

  // ---- inspection and seeding: no limits, no counting, no faults ----------------------------------------------------------------------------------
  rawHas(key: string): boolean { return this.store.has(key); }
  rawGet<T = any>(key: string): T | undefined { const r = this.store.get(key); return r ? (JSON.parse(r.json) as T) : undefined; }
  rawBytes(key: string): number | null { return this.store.get(key)?.bytes ?? null; }
  rawKeys(prefix = ''): string[] { return [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort(); }
  rawExpire(key: string): number | null { return this.store.get(key)?.expireAtMs ?? null; }
  entityRaw<T = any>(name: string, key: string): T | undefined { const r = this.entities.get(name)?.get(key); return r ? (JSON.parse(r.json) as T) : undefined; }
  /** Seeds an entity record directly (no limits, no counting). */
  entityRawSet(name: string, key: string, value: unknown): void { const json = JSON.stringify(value); this.entity(name).set(key, { json, bytes: utf8(json), expireAtMs: null, ttlSetAtMs: this.ctx.clock.now() }); }
  entityRawKeys(name: string): string[] { return [...(this.entities.get(name)?.keys() ?? [])].sort(); }
  /** Seeds a record directly (for example a legacy record written by an earlier version). */
  rawSet(key: string, value: unknown, opts: { ttlMs?: number } = {}): void {
    const json = JSON.stringify(value);
    this.store.set(key, { json, bytes: utf8(json), expireAtMs: opts.ttlMs === undefined ? null : this.ctx.clock.now() + opts.ttlMs, ttlSetAtMs: this.ctx.clock.now() });
  }
  rawDelete(key: string): void { this.store.delete(key); }
  failDeleteOf(keys: string[]): void { keys.forEach((k) => this.failDeleteKeys.add(k)); }
  /** Physically removes records whose expiry passed (the platform does this asynchronously, up to 48 h later). */
  sweepExpired(): number {
    const now = this.ctx.clock.now();
    let n = 0;
    for (const [k, r] of this.store) if (r.expireAtMs !== null && r.expireAtMs <= now) { this.store.delete(k); n++; }
    return n;
  }
  totalBytes(prefix = ''): number { let n = 0; for (const [k, r] of this.store) if (k.startsWith(prefix)) n += r.bytes; return n; }
  /** key -> stored bytes, for reports. */
  sizes(prefix = ''): Record<string, number> { return Object.fromEntries(this.rawKeys(prefix).map((k) => [k, this.store.get(k)!.bytes])); }

  // ---- limits -------------------------------------------------------------------------------------------------------------------------------------
  private checkKey(key: unknown): asserts key is string {
    if (typeof key !== 'string' || key.length === 0 || key.length > this.ctx.limits.kvsKeyChars || !KEY_RE.test(key)) throw new KvsError('INVALID_KEY', `Invalid key (length ${typeof key === 'string' ? key.length : 'n/a'}, limit ${this.ctx.limits.kvsKeyChars})`, 400);
  }
  private encode(key: string, value: unknown): Rec {
    const json = JSON.stringify(value);
    if (json === undefined) throw new KvsError('INVALID_VALUE', `Value for ${key} is not serialisable`, 400);
    const bytes = utf8(json);
    if (bytes > this.ctx.limits.kvsValueBytes) throw new KvsError('VALUE_TOO_LARGE', `Value of ${bytes} bytes exceeds the ${this.ctx.limits.kvsValueBytes} byte limit`, 413, { key, bytes });
    return { json, bytes, expireAtMs: null, ttlSetAtMs: this.ctx.clock.now() };
  }
  private ttlMs(ttl: any): number | null {
    if (!ttl) return null;
    const unit = TTL_UNIT_MS[String(ttl.unit)];
    if (!unit || !Number.isFinite(ttl.value) || ttl.value <= 0) throw new KvsError('INVALID_TTL', 'Invalid ttl', 400);
    const ms = unit * ttl.value;
    if (ms > this.ctx.limits.kvsTtlMaxMs) throw new KvsError('TTL_TOO_LONG', `ttl of ${ms} ms exceeds ${this.ctx.limits.kvsTtlMaxMs} ms`, 400);
    return ms;
  }
  /** Serialised size of a value (0 when it cannot be serialised: the write is then rejected by encode()). */
  bytesOf(value: unknown): number { const j = JSON.stringify(value); return j === undefined ? 0 : utf8(j); }
  private units(bytes: number): number { return Math.max(1, Math.ceil(bytes / this.ctx.limits.kvsUnitBytes)); }
  private rate(kind: 'reads' | 'writes', units: number): void {
    const now = this.ctx.clock.now();
    const m = Math.floor(now / 60_000), s = Math.floor(now / 1_000);
    const w = this.minute.get(m) ?? { reads: 0, writes: 0 };
    const perMin = kind === 'reads' ? this.ctx.limits.kvsReadsPerMinute : this.ctx.limits.kvsWritesPerMinute;
    if (w[kind] + units > perMin) { this.ctx.meter.kvs.rejected++; if (kind === 'reads') this.ctx.meter.kvs.refusedReads++; else this.ctx.meter.kvs.refusedWrites++; throw new KvsError('RATE_LIMITED', `KVS ${kind} per minute limit (${perMin}) exceeded`, 429, { retryAfterSec: Math.ceil(((m + 1) * 60_000 - now) / 1000) }); }
    const ops = this.second.get(s) ?? 0;
    if (ops + 1 > this.ctx.limits.kvsOpsPerSecond) { this.ctx.meter.kvs.rejected++; if (kind === 'reads') this.ctx.meter.kvs.refusedReads++; else this.ctx.meter.kvs.refusedWrites++; throw new KvsError('RATE_LIMITED', `KVS requests per second limit (${this.ctx.limits.kvsOpsPerSecond}) exceeded`, 429, { retryAfterSec: 1 }); }
    w[kind] += units; if (kind === 'reads' && w.reads > this.ctx.meter.kvs.peakReadUnitsPerMinute) this.ctx.meter.kvs.peakReadUnitsPerMinute = w.reads; this.minute.set(m, w); this.second.set(s, ops + 1);
  }
  private expireIso(r: Rec | undefined): string | undefined { return r && r.expireAtMs !== null ? new Date(r.expireAtMs).toISOString() : undefined; }

  // ---- operation pipelines ------------------------------------------------------------------------------------------------------------------------
  private record(op: KvsOpKind, keys: string[], bytes: number, isWrite: boolean): KvsOpRecord {
    const rec: KvsOpRecord = { writeSeq: isWrite ? ++this.writeSeq : 0, seq: ++this.seq, op, keys, bytes, atMs: this.ctx.clock.now(), outcome: 'APPLIED' };
    this.ctx.meter.kvs.ops.push(rec);
    return rec;
  }

  private async read<T>(op: KvsOpKind, keys: string[], compute: () => { value: T; bytes: number }): Promise<T> {
    this.ctx.runner.assertAlive();
    const readSeq = ++this.readSeq;
    const rec = this.record(op, keys, 0, false);
    const f = this.ctx.faults.kvs.find((r) => r.target === 'read' && (!r.readOps || r.readOps.includes(op)) && (r.times === undefined || r.fired < r.times) && (r.nth === readSeq || (r.persistent === true && readSeq >= r.nth)));
    if (f?.kind === 'hang') { f.fired++; rec.outcome = 'FAILED_BEFORE_APPLY'; rec.error = 'INJECTED_HANG'; await this.ctx.clock.sleep(3_600_000); this.ctx.runner.assertAlive(); }
    if (f && f.kind !== 'hang') { f.fired++; rec.outcome = 'FAILED_BEFORE_APPLY'; rec.error = 'INJECTED_READ_FAILURE'; throw f.error ?? new KvsError('INJECTED_READ_FAILURE', `Injected read failure at read #${readSeq}`, 500); }
    const { value, bytes } = compute();
    rec.bytes = bytes;
    this.rate('reads', this.units(bytes));
    this.ctx.meter.kvs.reads++; this.ctx.meter.kvs.readUnits += this.units(bytes); this.ctx.meter.kvs.bytesRead += bytes;
    await this.ctx.clock.sleep(this.ctx.limits.kvsLatencyMs);
    this.ctx.runner.assertAlive();
    return value;
  }

  /** `validate` runs before the effect and may throw (limits); `apply` is the single synchronous check-and-apply block. */
  private async write<T>(op: KvsOpKind, kind: KvsWriteOpName, keys: string[], bytes: number, validate: () => void, apply: () => T): Promise<T> {
    this.ctx.runner.assertAlive();
    const rec = this.record(op, keys, bytes, true);
    const fault = this.ctx.faults.kvs.find((r) => r.target === 'write' && (r.nth === rec.writeSeq || (r.persistent === true && rec.writeSeq >= r.nth)) && (!r.ops || r.ops.includes(kind)));
    if (fault && fault.when === 'before') {
      fault.fired++;
      if (fault.kind === 'kill') { rec.outcome = 'KILLED_BEFORE_APPLY'; throw this.ctx.runner.killCurrent(`${fault.name}`); }
      rec.outcome = 'FAILED_BEFORE_APPLY'; rec.error = fault.name;
      throw fault.error ?? new KvsError('INJECTED_WRITE_FAILURE', `Injected write failure at write #${rec.writeSeq} (${op})`, 500);
    }
    let result: T;
    try {
      validate();
      this.rate('writes', this.units(bytes));
      result = apply();
    } catch (e) {
      rec.outcome = 'REJECTED'; rec.error = e instanceof KvsError ? e.code : String(e);
      this.ctx.meter.kvs.rejected++;
      throw e;
    }
    this.ctx.meter.kvs.writes++; this.ctx.meter.kvs.writeUnits += this.units(bytes); this.ctx.meter.kvs.bytesWritten += bytes;
    try {
      await this.ctx.clock.sleep(this.ctx.limits.kvsLatencyMs);
      this.ctx.runner.assertAlive();
    } catch (e) {
      if (e instanceof PlatformKilledError) rec.outcome = 'APPLIED_THEN_KILLED';
      throw e;
    }
    if (fault && fault.when === 'after') {
      fault.fired++;
      if (fault.kind === 'kill') { rec.outcome = 'APPLIED_THEN_KILLED'; throw this.ctx.runner.killCurrent(`${fault.name}`); }
      rec.outcome = 'APPLIED_THEN_FAILED'; rec.error = fault.name;
      throw fault.error ?? new KvsError('INJECTED_WRITE_FAILURE', `Injected write failure after apply at write #${rec.writeSeq} (${op})`, 500);
    }
    return result;
  }

  private exists(map: Map<string, Rec>, key: string): boolean { return map.has(key); }
  private entity(name: string): Map<string, Rec> {
    let m = this.entities.get(name);
    if (!m) {
      if (this.entities.size >= this.ctx.limits.kvsEntitiesPerApp) throw new KvsError('TOO_MANY_ENTITIES', `More than ${this.ctx.limits.kvsEntitiesPerApp} entities`, 400);
      m = new Map(); this.entities.set(name, m);
    }
    return m;
  }

  // ---- the API surface ----------------------------------------------------------------------------------------------------------------------------
  private buildApi(): any {
    const self = this;
    const setRecord = (map: Map<string, Rec>, key: string, value: unknown, o: any, entityName?: string): { prev: Rec | undefined; next: Rec } => {
      if (entityName) validateEntityValue(entityName, value);
      const next = self.encode(key, value);
      const ttl = self.ttlMs(o?.ttl);
      if (ttl !== null) next.expireAtMs = self.ctx.clock.now() + ttl;
      const prev = map.get(key);
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && prev) throw new KvsError('KEY_ALREADY_EXISTS', 'Key already exists', 409);
      return { prev, next };
    };
    const api: any = {
      get: async (key: string, o?: any) => {
        self.checkKey(key);
        return self.read('get', [key], () => {
          const r = self.store.get(key);
          if (!r) return { value: undefined, bytes: 0 };
          const value = JSON.parse(r.json);
          return { value: o?.metadataFields ? { key, value, expireTime: self.expireIso(r) } : value, bytes: r.bytes };
        });
      },
      set: async (key: string, value: unknown, o?: any) => {
        self.checkKey(key);
        let pre: { prev: Rec | undefined; next: Rec } | null = null;
        return self.write('set', 'set', [key], self.bytesOf(value), () => { pre = setRecord(self.store, key, value, o); }, () => {
          const { prev, next } = pre!;
          self.store.set(key, next);
          self.ctx.meter.kvsValue(key, next.bytes);
          if (o?.returnValue === 'PREVIOUS') return prev ? { key, value: JSON.parse(prev.json), ...(o.returnMetadataFields ? { expireTime: self.expireIso(prev) } : {}) } : undefined;
          if (o?.returnValue === 'LATEST') return { key, value };
          return undefined;
        });
      },
      delete: async (key: string) => {
        self.checkKey(key);
        return self.write('delete', 'delete', [key], 0, () => { if (self.failDeleteKeys.has(key)) throw new KvsError('DELETE_FAILED', 'delete failed', 500); }, () => { self.store.delete(key); });
      },
      batchDelete: async (items: Array<{ key: string }>) => {
        items.forEach((i) => self.checkKey(i.key));
        return self.write('batchDelete', 'batchDelete', items.map((i) => i.key), 0, () => undefined, () => {
          const successfulKeys: Array<{ key: string }> = [], failedKeys: Array<{ key: string; error: { code: string; message: string } }> = [];
          for (const { key } of items) {
            if (self.failDeleteKeys.has(key)) failedKeys.push({ key, error: { code: 'INTERNAL', message: 'delete failed' } });
            else { self.store.delete(key); successfulKeys.push({ key }); }
          }
          return { successfulKeys, failedKeys };
        });
      },
      query: (qo?: any) => {
        let prefix = ''; let after: string | undefined; let lim: number | undefined;
        const q: any = {
          where: (_f: string, c: Cond) => { prefix = String(c?.values?.[0] ?? ''); return q; },
          limit: (n: number) => { lim = n; return q; },
          cursor: (c: string) => { after = c; return q; },
          getMany: async () => {
            const size = lim ?? self.ctx.limits.kvsQueryDefaultPageSize;
            if (!(size >= 1) || size > self.ctx.limits.kvsQueryMaxPageSize) throw new KvsError('QUERY_PAGE_SIZE', `Query page size ${size} outside 1..${self.ctx.limits.kvsQueryMaxPageSize}`, 400);
            return self.read('query', [prefix], () => {
              const trueKeys = [...self.store.keys()].filter((k) => k.startsWith(prefix)).sort();
              const keys = self.queryView ? self.queryView('kvs', trueKeys).filter((k) => k.startsWith(prefix)).sort() : trueKeys;
              const start = after === undefined ? 0 : keys.findIndex((k) => k > after!) === -1 ? keys.length : keys.findIndex((k) => k > after!);
              const page = keys.slice(start, start + size);
              let bytes = 0;
              const results = page.map((key) => { const r = self.store.get(key); if (!r) return { key, value: null }; bytes += r.bytes; return { key, value: JSON.parse(r.json), ...(qo?.metadataFields ? { expireTime: self.expireIso(r) } : {}) }; });
              return { value: { results, nextCursor: start + size < keys.length ? page[page.length - 1] : undefined }, bytes };
            });
          },
        };
        return q;
      },
      getSecret: async (key: string) => self.secretStore.get(key),
      setSecret: async (key: string, value: unknown, o?: any) => { if (o?.keyPolicy === 'FAIL_IF_EXISTS' && self.secretStore.has(key)) throw new KvsError('KEY_ALREADY_EXISTS', 'Key already exists', 409); self.secretStore.set(key, value); },
      deleteSecret: async (key: string) => { if (self.failDeleteSecrets.has(key)) throw new KvsError('DELETE_FAILED', 'secret delete failed', 500); self.secretStore.delete(key); },
      entity: (name: string) => ({
        get: (key: string) => self.read('entityGet', [`entity:${name}:${key}`], () => {
          const r = self.entity(name).get(key);
          return r ? { value: JSON.parse(r.json), bytes: r.bytes } : { value: undefined, bytes: 0 };
        }),
        set: async (key: string, value: unknown, o?: any) => {
          let pre: { prev: Rec | undefined; next: Rec } | null = null;
          return self.write('entitySet', 'entitySet', [`entity:${name}:${key}`], self.bytesOf(value), () => { pre = setRecord(self.entity(name), key, value, o, name); }, () => { self.entity(name).set(key, pre!.next); });
        },
        delete: (key: string) => self.write('entityDelete', 'entityDelete', [`entity:${name}:${key}`], 0, () => undefined, () => { self.entity(name).delete(key); }),
        // R76: entity listing (like the real @forge/kvs entity query). The index/where clauses are accepted and ignored (all keys of the entity, key-ordered, paged by cursor): the
        // product adapter filters by prefix afterwards. Lets the deletion tool enumerate and verify entity families, as it can on a real installation.
        query: () => {
          let lim = 10; let after: string | undefined;
          const q: any = {
            index: () => q, where: () => q, sort: () => q,
            limit: (n: number) => { lim = n; return q; }, cursor: (c: string) => { after = c; return q; },
            getMany: async () => self.read('query', [`entity:${name}:`], () => {
              const keys = [...self.entity(name).keys()].sort(); const rows = after === undefined ? keys : keys.filter((k) => k > after!); const page = rows.slice(0, lim);
              const results = page.map((key) => ({ key, value: JSON.parse(self.entity(name).get(key)!.json) }));
              return { value: { results, nextCursor: rows.length > lim ? page[page.length - 1] : undefined }, bytes: 0 };
            }),
          };
          return q;
        },
      }),
      transact: () => {
        const sets: Array<{ key: string; value: unknown; entity?: any; options?: any }> = [];
        const deletes: Array<{ key: string; entity?: any }> = [];
        const checks: Array<{ key: string; entity?: any }> = [];
        const b: any = {
          set: (key: string, value: unknown, entity?: any, options?: any) => { sets.push({ key, value, entity, options }); return b; },
          delete: (key: string, entity?: any) => { deletes.push({ key, entity }); return b; },
          check: (key: string, entity?: any) => { checks.push({ key, entity }); return b; },
          execute: async () => {
            const ns = (e: any, key: string) => (e?.entityName ? `entity:${e.entityName}:${key}` : key);
            const keys = [...sets.map((x) => ns(x.entity, x.key)), ...deletes.map((x) => ns(x.entity, x.key))];
            let encoded: Array<{ x: (typeof sets)[number]; next: Rec }> = [];
            let totalBytes = 0;
            const preBytes = sets.reduce((n, x) => n + self.bytesOf(x.value), 0);
            return self.write('transact', 'transact', keys, preBytes, () => {
              if (sets.length + deletes.length + checks.length > self.ctx.limits.kvsTxMaxOps) throw new KvsError('TOO_MANY_OPERATIONS', `Transaction has more than ${self.ctx.limits.kvsTxMaxOps} operations`, 400);
              const all = [...keys, ...checks.map((x) => ns(x.entity, x.key))];
              if (new Set(all).size !== all.length) throw new KvsError('DUPLICATE_KEY_IN_TRANSACTION', 'A key appears more than once in the transaction', 400);
              for (const k of all) if (!k.startsWith('entity:')) self.checkKey(k);
              encoded = sets.map((x) => {
                if (x.entity?.entityName) validateEntityValue(x.entity.entityName, x.value);
                const next = self.encode(ns(x.entity, x.key), x.value);
                const ttl = self.ttlMs(x.options?.ttl);
                if (ttl !== null) next.expireAtMs = self.ctx.clock.now() + ttl;
                return { x, next };
              });
              totalBytes = encoded.reduce((n, e) => n + e.next.bytes, 0);
              if (totalBytes > self.ctx.limits.kvsTxMaxBytes) throw new KvsError('TRANSACTION_TOO_LARGE', `Transaction of ${totalBytes} bytes exceeds ${self.ctx.limits.kvsTxMaxBytes}`, 413);
              const mapOf = (e: any) => (e?.entityName ? self.entity(e.entityName) : self.store);
              for (const c of checks) { const cur = mapOf(c.entity).get(c.key); if (!cur || !holds(JSON.parse(cur.json), c.entity?.conditions)) throw new KvsError('TRANSACTION_CONDITION_FAILED', 'Transaction failed: a condition was not met', 400); }
              for (const x of [...sets, ...deletes]) if (x.entity?.conditions) { const cur = mapOf(x.entity).get(x.key); if (!holds(cur ? JSON.parse(cur.json) : undefined, x.entity.conditions)) throw new KvsError('TRANSACTION_CONDITION_FAILED', 'Transaction failed: a condition was not met', 400); }
            }, () => {
              const mapOf = (e: any) => (e?.entityName ? self.entity(e.entityName) : self.store);
              for (const { x, next } of encoded) { mapOf(x.entity).set(x.key, next); self.ctx.meter.kvsValue(ns(x.entity, x.key), next.bytes); }
              for (const d of deletes) mapOf(d.entity).delete(d.key);
            });
          },
        };
        return b;
      },
    };
    return api;
  }
}

/** The shape vi.mock('@forge/kvs') must return. */
export function kvsModuleOf(getKvs: () => FakeKvs) {
  const kvs = new Proxy({}, { get: (_t, prop) => (getKvs().kvs as any)[prop] });
  return { kvs, default: kvs, Filter, FilterConditions, MetadataField, WhereConditions };
}
