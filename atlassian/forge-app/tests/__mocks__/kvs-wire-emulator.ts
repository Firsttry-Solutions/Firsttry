/**
 * Wire-level emulator of the Forge KVS HTTP API, for tests that drive the REAL @forge/kvs SDK (not a fake of it).
 *
 * The SDK calls globalThis.__forge_fetch__({ type: 'kvs', ... }, path, { method, body, headers }). This installs a stand-in that implements
 * the endpoints the SDK uses (get, set, delete, query, secret/*) with the platform's documented semantics: a missing key on get/delete is a
 * KEY_NOT_FOUND error (which the SDK turns into undefined / a no-op), FAIL_IF_EXISTS conflicts, ttl becomes an expireTime, and query is
 * BEGINS_WITH on the key with a limit and an opaque cursor. It is NOT a Forge call and makes no network request.
 * Records are held as parsed JSON values exactly as the SDK sent them, so a record "written by the legacy storage API" is seeded with the
 * same value the legacy API stored: a string stays a string (callers that JSON.stringify store a string), an object stays an object.
 */
import { assertDocumentedKey } from './kvs-fake';
export interface WireRecord { value: unknown; expireTime?: string }
export interface WireRequest { path: string; body: any }

const UNIT_MS: Record<string, number> = { SECONDS: 1000, MINUTES: 60_000, HOURS: 3_600_000, DAYS: 86_400_000 };

export function installKvsWire(options: { defaultPageSize?: number } = {}) {
  const store = new Map<string, WireRecord>();
  const secrets = new Map<string, WireRecord>();
  const requests: WireRequest[] = [];
  const g = globalThis as any;
  const previous = g.__forge_fetch__;
  const pageSize = options.defaultPageSize ?? 10;

  const respond = (status: number, body?: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: (_: string) => null as string | null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  });
  const notFound = () => respond(404, { code: 'KEY_NOT_FOUND', message: 'The requested key does not exist' });

  g.__forge_fetch__ = async (_target: unknown, path: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    requests.push({ path, body });
    // The documented key contract (tests/__mocks__/kvs-fake.ts DOCUMENTED_KEY_CONTRACT): an invalid key is a 400, never stored or answered.
    const badKey = (k: unknown) => { try { assertDocumentedKey('wire', k); return false; } catch { return true; } };
    if (typeof body.key === 'string' && badKey(body.key)) return respond(400, { code: 'INVALID_KEY', message: 'key does not match the documented format' });
    const wherePrefix = body.where?.[0]?.values?.[0];
    if (typeof wherePrefix === 'string' && wherePrefix !== '' && badKey(wherePrefix)) return respond(400, { code: 'INVALID_KEY', message: 'key prefix does not match the documented format' });
    const isSecret = path.startsWith('/api/v1/secret/');
    const bucket = isSecret ? secrets : store;
    const op = path.replace('/api/v1/secret/', '/api/v1/');
    switch (op) {
      case '/api/v1/get': {
        const r = bucket.get(body.key);
        if (!r) return notFound();
        return respond(200, { key: body.key, value: r.value, ...(r.expireTime ? { expireTime: r.expireTime } : {}) });
      }
      case '/api/v1/set': {
        if (body.options?.keyPolicy === 'FAIL_IF_EXISTS' && bucket.has(body.key)) return respond(409, { code: 'KEY_ALREADY_EXISTS', message: 'exists' });
        const ttl = body.options?.ttl;
        bucket.set(body.key, { value: body.value, ...(ttl ? { expireTime: new Date(Date.now() + ttl.value * UNIT_MS[ttl.unit]).toISOString() } : {}) });
        return respond(200);
      }
      case '/api/v1/delete': {
        if (!bucket.has(body.key)) return notFound();
        bucket.delete(body.key);
        return respond(200);
      }
      case '/api/v1/query': {
        const clause = body.where?.[0];
        const prefix: string = clause?.property === 'key' && clause?.condition === 'BEGINS_WITH' ? String(clause.values?.[0] ?? '') : '';
        if (body.where && !(clause?.property === 'key' && clause?.condition === 'BEGINS_WITH' && Array.isArray(clause.values) && clause.values.length === 1)) {
          return respond(400, { code: 'INVALID_QUERY', message: 'unsupported where clause' });
        }
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = body.after === undefined ? 0 : keys.findIndex((k) => k > body.after);
        const from = start === -1 ? keys.length : start;
        const limit = body.limit ?? pageSize;
        const page = keys.slice(from, from + limit);
        const more = from + limit < keys.length;
        return respond(200, {
          data: page.map((key) => ({ key, value: (store.get(key) as WireRecord).value })),
          ...(more ? { cursor: page[page.length - 1] } : {}),
        });
      }
      default:
        return respond(400, { code: 'UNSUPPORTED', message: `unsupported path ${path}` });
    }
  };

  return {
    store, secrets, requests,
    /** Seed a record exactly as the legacy storage API would have left it (no expiry: the legacy API never applied a ttl). */
    seedLegacy: (key: string, value: unknown) => { store.set(key, { value }); },
    restore: () => { if (previous === undefined) delete g.__forge_fetch__; else g.__forge_fetch__ = previous; },
  };
}
