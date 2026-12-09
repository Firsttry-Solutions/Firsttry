import type { KvStore } from '../../../../src/domain/enterprise/kvPort';
/** In-memory KvStore with create-only semantics (for the pure parts; persistence tests use the scale-harness FakeKvs). */
export function memKv(): KvStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async (k) => (map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : undefined),
    set: async (k, v, o) => { if (o?.failIfExists && map.has(k)) throw Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS' }); map.set(k, JSON.parse(JSON.stringify(v))); },
    delete: async (k) => { map.delete(k); },
    list: async (prefix, cursor, limit) => { const all = [...map.keys()].filter(k => k.startsWith(prefix)).sort(); const start = cursor ? Number(cursor) : 0; const keys = all.slice(start, start + limit); return { keys, nextCursor: start + limit < all.length ? String(start + limit) : null }; },
  };
}
