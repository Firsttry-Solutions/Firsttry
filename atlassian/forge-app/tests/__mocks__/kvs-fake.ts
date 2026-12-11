/**
 * Faithful in-memory fake of the parts of @forge/kvs the app uses: get (+ EXPIRE_TIME metadata), set (ttl, FAIL_IF_EXISTS, OVERRIDE with
 * returnValue), delete, batchDelete (with injectable per-key failures), and query (beginsWith, limit, cursor, metadata).
 * It does NOT delete expired records on its own, matching Atlassian's asynchronous expiry: an expired record stays readable (with its
 * expireTime) until a test removes it, so the app's own expiry checks are what is under test.
 */
/**
 * THE DOCUMENTED KEY CONTRACT, enforced by this fake on every operation (get, set, delete, batchDelete, entity operations, transactions and the
 * prefix of a key query). Source: https://developer.atlassian.com/platform/forge/limits-kvs-ce/ ("Key and object size limits", table row "Key format" and
 * the Custom Entity Store "Keys" rule). Quoted from the page fetched 2026-12-11:
 *   Key length | 500 | Maximum length of a key
 *   Key format | /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/ | Keys must match the regex
 *   Value size | 240 KiB | Maximum size of a single persisted value (in RAW)
 *   Object depth | 31 | Maximum object depth permitted
 * A forward slash, `@`, `|`, `[` and every other character outside the class is therefore refused, so a writer that builds such a key fails loudly in tests
 * instead of working only because the test store was lenient. Which of those the hosted platform actually refuses is a hosted observation (not claimed here).
 */
export const DOCUMENTED_KEY_CONTRACT = Object.freeze({
  source: 'https://developer.atlassian.com/platform/forge/limits-kvs-ce/',
  keyRegexSource: '^(?!\\s+$)[a-zA-Z0-9:._\\s-#]+$',
  maxKeyLength: 500,
  maxValueBytes: 240 * 1024,
  maxObjectDepth: 31,
});
const KEY_RE = new RegExp(DOCUMENTED_KEY_CONTRACT.keyRegexSource);
export class KeyContractError extends Error { code = 'INVALID_KEY'; responseDetails = { status: 400 }; constructor(public op: string, public key: unknown, why: string) { super(`[kvs key contract] ${op}: ${why}`); } }
/** Throws KeyContractError unless `key` satisfies the documented format and length. */
export function assertDocumentedKey(op: string, key: unknown): void {
  if (typeof key !== 'string' || key.length === 0) throw new KeyContractError(op, key, 'key must be a non-empty string');
  if (key.length > DOCUMENTED_KEY_CONTRACT.maxKeyLength) throw new KeyContractError(op, key, `key length ${key.length} exceeds ${DOCUMENTED_KEY_CONTRACT.maxKeyLength}`);
  if (!KEY_RE.test(key)) throw new KeyContractError(op, key, `key ${JSON.stringify(key.slice(0, 60))} does not match ${DOCUMENTED_KEY_CONTRACT.keyRegexSource}`);
}
function depthOf(v: unknown, d = 1): number { if (v === null || typeof v !== 'object') return d; let m = d; for (const x of Object.values(v as object)) m = Math.max(m, depthOf(x, d + 1)); return m; }
/** Throws KeyContractError unless `value` is within the documented size and depth limits. */
export function assertDocumentedValue(op: string, key: string, value: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
  if (bytes > DOCUMENTED_KEY_CONTRACT.maxValueBytes) throw new KeyContractError(op, key, `value of ${bytes} bytes exceeds ${DOCUMENTED_KEY_CONTRACT.maxValueBytes}`);
  if (depthOf(value) > DOCUMENTED_KEY_CONTRACT.maxObjectDepth) throw new KeyContractError(op, key, `object depth exceeds ${DOCUMENTED_KEY_CONTRACT.maxObjectDepth}`);
}

export type Backing = { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<void>; delete(k: string): Promise<void> };
const UNIT: Record<string, number> = { SECONDS: 1000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 };

/** Minimal stand-ins for the SDK's Filter builder and FilterConditions (same shape the SDK's transaction builder reads: operator() and filters()). */
export class FakeFilter {
  private op: 'and' | 'or' = 'and'; private list: Array<{ property: string; condition: string; values: unknown[] }> = [];
  and(property: string, c: { condition: string; values: unknown[] }) { this.op = 'and'; this.list.push({ property, ...c }); return this; }
  or(property: string, c: { condition: string; values: unknown[] }) { this.op = 'or'; this.list.push({ property, ...c }); return this; }
  operator() { return this.op; }
  filters() { return this.list; }
}
const cond = (condition: string) => (...values: unknown[]) => ({ condition, values });
export const FakeFilterConditions = {
  equalTo: cond('EQUAL_TO'), notEqualTo: cond('NOT_EQUAL_TO'), lessThan: cond('LESS_THAN'), lessThanEqualTo: cond('LESS_THAN_EQUAL_TO'),
  greaterThan: cond('GREATER_THAN'), greaterThanEqualTo: cond('GREATER_THAN_EQUAL_TO'), exists: () => ({ condition: 'EXISTS', values: [true] }), notExists: () => ({ condition: 'NOT_EXISTS', values: [true] }),
  beginsWith: cond('BEGINS_WITH'),
};
function holds(rec: any, f: any): boolean {
  if (!f) return true;
  const one = (c: { property: string; condition: string; values: unknown[] }) => {
    const v = rec === undefined || rec === null ? undefined : rec[c.property]; const a = c.values[0] as any;
    switch (c.condition) {
      case 'EQUAL_TO': return v === a; case 'NOT_EQUAL_TO': return v !== a; case 'LESS_THAN': return typeof v === 'number' && v < a; case 'LESS_THAN_EQUAL_TO': return typeof v === 'number' && v <= a;
      case 'GREATER_THAN': return typeof v === 'number' && v > a; case 'GREATER_THAN_EQUAL_TO': return typeof v === 'number' && v >= a;
      case 'EXISTS': return v !== undefined; case 'NOT_EXISTS': return v === undefined; case 'BEGINS_WITH': return typeof v === 'string' && v.startsWith(a); default: return false;
    }
  };
  const list = f.filters();
  return f.operator() === 'or' ? list.some(one) : list.every(one);
}


/**
 * The Custom Entity Store strictly enforces attribute types declared in manifest.yml (documented, entities-manifest page): an `integer` must be a
 * 32-bit signed integer, a `float` a finite number, and so on. The hosted platform refused the first lease record with
 * 'Data type for property "acquiredMs" is defined as "integer"' because epoch milliseconds exceed 32 bits; the fake now enforces the same rules from
 * the real manifest so that class of defect fails in unit tests.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
let ENTITY_SCHEMA: Record<string, Record<string, string>> | null = null;
export function validateEntityValue(entityName: string | undefined, value: any): void {
  if (!entityName) return;
  if (!ENTITY_SCHEMA) {
    const m: any = parseYaml(fs.readFileSync(path.resolve(__dirname, '../../manifest.yml'), 'utf8'));
    ENTITY_SCHEMA = {};
    for (const e of m?.app?.storage?.entities ?? []) ENTITY_SCHEMA[e.name] = Object.fromEntries(Object.entries(e.attributes ?? {}).map(([k, v]: any) => [k, v.type]));
  }
  const attrs = ENTITY_SCHEMA[entityName];
  if (!attrs) throw new Error(`Entity "${entityName}" is not declared in manifest.yml`);
  for (const [k, v] of Object.entries(value ?? {})) {
    const t = attrs[k];
    if (!t) throw new Error(`Property "${k}" is not defined on entity "${entityName}"`);
    const bad = (t === 'integer' && !(Number.isInteger(v) && (v as number) >= -2147483648 && (v as number) <= 2147483647))
      || (t === 'float' && !(typeof v === 'number' && Number.isFinite(v)))
      || (t === 'string' && (typeof v !== 'string' || v.length === 0))
      || (t === 'boolean' && typeof v !== 'boolean');
    if (bad) throw new Error(`Data type for property "${k}" is defined as "${t}"`);
  }
}

export function createFakeKvs(backing: () => Backing) {
  const keys = new Set<string>();
  const expire = new Map<string, string>();
  // Key contract enforcement is ON by default, for every write. `historicalSlashReads` models how the platform answers a READ or DELETE of a key under the
  // historical `t/` root (the only slash keys shipped code touches, and only inside the guarded probe of resolvers/ft_deleteSnapshots_v1.ts): true = answered
  // (absent unless a record was seeded into the backing store), false = refused like any other invalid key. The hosted behaviour is UNKNOWN until staging
  // observation S7; tests of both outcomes set it explicitly (tests/hotfix_r77/storage_keys_r77.test.ts). Writes of such keys are refused in both modes.
  const rules = { enforce: true, historicalSlashReads: true, violations: [] as Array<{ op: string; key: string }> };
  const chk = (op: string, key: unknown, kind: 'read' | 'write' = 'write') => {
    if (!rules.enforce) return;
    if (rules.historicalSlashReads && kind === 'read' && typeof key === 'string' && key.startsWith('t/')) return;
    try { assertDocumentedKey(op, key); } catch (e) { rules.violations.push({ op, key: String(key) }); throw e; }
  };
  const chkVal = (op: string, key: string, value: unknown) => { if (rules.enforce) assertDocumentedValue(op, key, value); };
  const failDelete = new Set<string>();
  let transactHook: ((req: { sets: any[]; deletes: any[]; checks: any[] }) => void) | null = null;
  // Query-only inconsistency models (kvs.get stays strict): keys a query omits, and keys a query reports that do not exist.
  let queryHides: (k: string) => boolean = () => false;
  const queryGhosts = new Set<string>();
  // Optional staleness model (NOT a claim about Forge): plain get/query return each key as it was `lag` ms ago. Atomic operations (FAIL_IF_EXISTS,
  // set with returnValue PREVIOUS) always see the authoritative state, as a server-side atomic operation must.
  let lag = 0;
  let lagFor: (k: string) => boolean = () => true;
  const hist = new Map<string, Array<{ t: number; exists: boolean; value: unknown }>>();
  const record = async (k: string) => { const v = await backing().get(k); const a = hist.get(k) ?? []; a.push({ t: Date.now(), exists: v !== undefined && v !== null, value: v }); hist.set(k, a); };
  const visible = async (k: string) => {
    const a = hist.get(k);
    if (lag <= 0 || !a || !lagFor(k)) return backing().get(k);
    const cutoff = Date.now() - lag;
    let seen: { exists: boolean; value: unknown } | undefined;
    for (const e of a) if (e.t <= cutoff) seen = e;
    return seen ? (seen.exists ? seen.value : undefined) : undefined;
  };
  const calls = { set: [] as Array<{ key: string; options?: any }>, delete: [] as string[], batchDelete: 0 };
  const exists = async (k: string) => { const v = await backing().get(k); return v !== undefined && v !== null; };
  const existsError = () => Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });

  // Real KVS applies each write atomically on the server; serialise writes so FAIL_IF_EXISTS and OVERRIDE are atomic here too.
  let tail: Promise<unknown> = Promise.resolve();
  const atomic = <T>(fn: () => Promise<T>): Promise<T> => { const run = tail.then(fn, fn); tail = run.catch(() => undefined); return run; };

  const kvs: any = {
    get: async (k: string, o?: unknown) => {
      chk('get', k, 'read');
      const v = await visible(k);
      if (v === undefined || v === null) return undefined;
      return o ? { key: k, value: v, expireTime: expire.get(k) } : v;
    },
    set: (k: string, v: unknown, o?: any) => atomic(async () => {
      chk('set', k); chkVal('set', k, v);
      calls.set.push({ key: k, options: o });
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && (await exists(k))) throw existsError();
      const prev = await backing().get(k);
      const prevExpire = expire.get(k);
      await backing().set(k, v);
      await record(k);
      keys.add(k);
      if (o?.ttl) expire.set(k, new Date(Date.now() + o.ttl.value * UNIT[o.ttl.unit]).toISOString()); else expire.delete(k);
      if (o?.returnValue === 'PREVIOUS') return prev === undefined || prev === null ? undefined : { key: k, value: prev, ...(o.returnMetadataFields ? { expireTime: prevExpire } : {}) };
      if (o?.returnValue === 'LATEST') return { key: k, value: v };
      return undefined;
    }),
    delete: async (k: string) => { chk('delete', k, 'read'); calls.delete.push(k); if (failDelete.has(k)) throw new Error('delete failed'); await backing().delete(k); await record(k); keys.delete(k); expire.delete(k); },
    batchDelete: async (items: Array<{ key: string }>) => {
      calls.batchDelete++;
      for (const { key } of items) chk('batchDelete', key, 'read');
      const successfulKeys: any[] = []; const failedKeys: any[] = [];
      for (const { key } of items) {
        if (failDelete.has(key)) failedKeys.push({ key, error: { code: 'INTERNAL', message: 'x' } });
        else { await backing().delete(key); await record(key); keys.delete(key); expire.delete(key); successfulKeys.push({ key }); }
      }
      return { successfulKeys, failedKeys };
    },
    entity: (name: string) => {
      const k = (key: string) => `__entity__:${name}:${key}`;
      return {
        get: async (key: string) => { chk('entity.get', key, 'read'); const v = await backing().get(k(key)); return v === undefined || v === null ? undefined : v; },
        set: (key: string, value: unknown, o?: any) => atomic(async () => {
          chk('entity.set', key); chkVal('entity.set', key, value);
          validateEntityValue(name, value);
          calls.set.push({ key: k(key), options: o });
          if (o?.keyPolicy === 'FAIL_IF_EXISTS' && (await exists(k(key)))) throw existsError();
          await backing().set(k(key), value); await record(k(key));
        }),
        delete: (key: string) => atomic(async () => { chk('entity.delete', key, 'read'); await backing().delete(k(key)); await record(k(key)); }),
      };
    },
    transact: () => {
      const sets: any[] = []; const deletes: any[] = []; const checks: any[] = [];
      const b: any = {
        set: (key: string, value: unknown, entity?: any, options?: any) => { chk('transact.set', key); chkVal('transact.set', key, value); sets.push({ key, value, entity, options }); return b; },
        delete: (key: string, entity?: any) => { chk('transact.delete', key, 'read'); deletes.push({ key, entity }); return b; },
        check: (key: string, entity: any) => { checks.push({ key, entity }); return b; },
        execute: () => atomic(async () => {
          if (transactHook) transactHook({ sets, deletes, checks });
          const name = (e: any, key: string) => (e?.entityName ? `__entity__:${e.entityName}:${key}` : key);
          const fail = () => Object.assign(new Error('Transaction failed: a condition was not met'), { code: 'TRANSACTION_CONDITION_FAILED', responseDetails: { status: 400 } });
          for (const c of checks) { const cur = await backing().get(name(c.entity, c.key)); if (cur === undefined || cur === null || !holds(cur, c.entity.conditions)) throw fail(); }
          for (const x of [...sets, ...deletes]) { if (x.entity?.conditions) { const cur = await backing().get(name(x.entity, x.key)); if (!holds(cur, x.entity.conditions)) throw fail(); } }
          if (sets.length + deletes.length + checks.length > 25) throw Object.assign(new Error('Too many operations'), { code: 'TOO_MANY_OPERATIONS' });
          for (const x of sets) { validateEntityValue(x.entity?.entityName, x.value); const n = name(x.entity, x.key); calls.set.push({ key: n, options: x.options }); await backing().set(n, x.value); await record(n); if (!x.entity) { keys.add(n); if (x.options?.ttl) expire.set(n, new Date(Date.now() + x.options.ttl.value * UNIT[x.options.ttl.unit]).toISOString()); else expire.delete(n); } }
          for (const x of deletes) { const n = name(x.entity, x.key); calls.delete.push(n); await backing().delete(n); await record(n); keys.delete(n); expire.delete(n); }
        }),
      };
      return b;
    },
    query: (qo?: any) => {
      let prefix = ''; let after: string | undefined; let lim = 50;
      const q: any = {
        where: (_f: string, c: any) => { prefix = typeof c === 'string' ? c : c?.values?.[0] ?? ''; if (rules.enforce && prefix !== '' && !(rules.historicalSlashReads && prefix.startsWith('t/'))) { try { assertDocumentedKey('query.beginsWith', prefix); } catch (e) { rules.violations.push({ op: 'query.beginsWith', key: prefix }); throw e; } } return q; },
        limit: (n: number) => { lim = n; return q; }, cursor: (c: string) => { after = c; return q; },
        getMany: async () => {
          const live: string[] = [];
          for (const k of [...keys].sort()) { const v = await visible(k); if (k.startsWith(prefix) && v !== undefined && v !== null && !queryHides(k)) live.push(k); }
          for (const g of queryGhosts) if (g.startsWith(prefix) && !live.includes(g)) live.push(g);
          live.sort();
          const start = after ? live.indexOf(after) + 1 : 0;
          const page = live.slice(start, start + lim);
          const results = [];
          for (const key of page) results.push({ key, value: await visible(key).catch(() => undefined), ...(qo?.metadataFields ? { expireTime: expire.get(key) } : {}) });
          return { results, nextCursor: start + lim < live.length ? page[page.length - 1] : undefined };
        },
      };
      return q;
    },
  };
  return {
    kvs, Filter: FakeFilter, FilterConditions: FakeFilterConditions, setTransactHook: (h: typeof transactHook) => { transactHook = h; },
    calls, failDelete, rules, keyContractViolations: () => rules.violations.slice(),
    setKeyContract: (o: { enforce?: boolean; historicalSlashReads?: boolean }) => { if (o.enforce !== undefined) rules.enforce = o.enforce; if (o.historicalSlashReads !== undefined) rules.historicalSlashReads = o.historicalSlashReads; }, hideFromQuery: (f: (k: string) => boolean) => { queryHides = f; }, addQueryGhost: (k: string) => { queryGhosts.add(k); },
    setLag: (ms: number, only?: (k: string) => boolean) => { lag = ms; lagFor = only ?? (() => true); },
    track: (k: string, ttl?: { unit: string; value: number }) => { keys.add(k); if (ttl) expire.set(k, new Date(Date.now() + ttl.value * UNIT[ttl.unit]).toISOString()); },
    setExpireTime: (k: string, iso: string) => { expire.set(k, iso); },
    expireOf: (k: string) => expire.get(k),
    forget: (k: string) => { keys.delete(k); expire.delete(k); },
    reset: () => { rules.enforce = true; rules.historicalSlashReads = true; rules.violations.length = 0; transactHook = null; queryHides = () => false; queryGhosts.clear(); lag = 0; lagFor = () => true; hist.clear(); keys.clear(); expire.clear(); failDelete.clear(); calls.set.length = 0; calls.delete.length = 0; calls.batchDelete = 0; },
  };
}
