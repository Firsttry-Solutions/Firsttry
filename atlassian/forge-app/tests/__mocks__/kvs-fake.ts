/**
 * Faithful in-memory fake of the parts of @forge/kvs the app uses: get (+ EXPIRE_TIME metadata), set (ttl, FAIL_IF_EXISTS, OVERRIDE with
 * returnValue), delete, batchDelete (with injectable per-key failures), and query (beginsWith, limit, cursor, metadata).
 * It does NOT delete expired records on its own, matching Atlassian's asynchronous expiry: an expired record stays readable (with its
 * expireTime) until a test removes it, so the app's own expiry checks are what is under test.
 */
export type Backing = { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<void>; delete(k: string): Promise<void> };
const UNIT: Record<string, number> = { SECONDS: 1000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 };

export function createFakeKvs(backing: () => Backing) {
  const keys = new Set<string>();
  const expire = new Map<string, string>();
  const failDelete = new Set<string>();
  const calls = { set: [] as Array<{ key: string; options?: any }>, delete: [] as string[], batchDelete: 0 };
  const exists = async (k: string) => { const v = await backing().get(k); return v !== undefined && v !== null; };
  const existsError = () => Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });

  // Real KVS applies each write atomically on the server; serialise writes so FAIL_IF_EXISTS and OVERRIDE are atomic here too.
  let tail: Promise<unknown> = Promise.resolve();
  const atomic = <T>(fn: () => Promise<T>): Promise<T> => { const run = tail.then(fn, fn); tail = run.catch(() => undefined); return run; };

  const kvs: any = {
    get: async (k: string, o?: unknown) => {
      const v = await backing().get(k);
      if (v === undefined || v === null) return undefined;
      return o ? { key: k, value: v, expireTime: expire.get(k) } : v;
    },
    set: (k: string, v: unknown, o?: any) => atomic(async () => {
      calls.set.push({ key: k, options: o });
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && (await exists(k))) throw existsError();
      const prev = await backing().get(k);
      await backing().set(k, v);
      keys.add(k);
      if (o?.ttl) expire.set(k, new Date(Date.now() + o.ttl.value * UNIT[o.ttl.unit]).toISOString()); else expire.delete(k);
      if (o?.returnValue === 'PREVIOUS') return prev === undefined || prev === null ? undefined : { key: k, value: prev };
      if (o?.returnValue === 'LATEST') return { key: k, value: v };
      return undefined;
    }),
    delete: async (k: string) => { calls.delete.push(k); if (failDelete.has(k)) throw new Error('delete failed'); await backing().delete(k); keys.delete(k); expire.delete(k); },
    batchDelete: async (items: Array<{ key: string }>) => {
      calls.batchDelete++;
      const successfulKeys: any[] = []; const failedKeys: any[] = [];
      for (const { key } of items) {
        if (failDelete.has(key)) failedKeys.push({ key, error: { code: 'INTERNAL', message: 'x' } });
        else { await backing().delete(key); keys.delete(key); expire.delete(key); successfulKeys.push({ key }); }
      }
      return { successfulKeys, failedKeys };
    },
    query: (qo?: any) => {
      let prefix = ''; let after: string | undefined; let lim = 50;
      const q: any = {
        where: (_f: string, c: any) => { prefix = typeof c === 'string' ? c : c?.values?.[0] ?? ''; return q; },
        limit: (n: number) => { lim = n; return q; }, cursor: (c: string) => { after = c; return q; },
        getMany: async () => {
          const live: string[] = [];
          for (const k of [...keys].sort()) if (k.startsWith(prefix) && (await exists(k))) live.push(k);
          const start = after ? live.indexOf(after) + 1 : 0;
          const page = live.slice(start, start + lim);
          const results = [];
          for (const key of page) results.push({ key, value: await backing().get(key), ...(qo?.metadataFields ? { expireTime: expire.get(key) } : {}) });
          return { results, nextCursor: start + lim < live.length ? page[page.length - 1] : undefined };
        },
      };
      return q;
    },
  };
  return {
    kvs, calls, failDelete,
    track: (k: string, ttl?: { unit: string; value: number }) => { keys.add(k); if (ttl) expire.set(k, new Date(Date.now() + ttl.value * UNIT[ttl.unit]).toISOString()); },
    setExpireTime: (k: string, iso: string) => { expire.set(k, iso); },
    expireOf: (k: string) => expire.get(k),
    forget: (k: string) => { keys.delete(k); expire.delete(k); },
    reset: () => { keys.clear(); expire.clear(); failDelete.clear(); calls.set.length = 0; calls.delete.length = 0; calls.batchDelete = 0; },
  };
}
