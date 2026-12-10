import { createHmac } from 'node:crypto';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
export class MemKv implements KvStore {
  m = new Map<string, unknown>(); sets: Array<{ key: string; ttl?: unknown }> = [];
  async get(k: string) { return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { ttl?: unknown }) { this.sets.push({ key: k, ttl: o?.ttl }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { this.m.delete(k); }
  async list(p: string) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)), nextCursor: null }; }
}
export const hmac = (secret = 'inst-A') => ({ hmacSha256Hex: (msg: string) => createHmac('sha256', secret).update(msg).digest('hex') });
export const resp = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponseLike =>
  ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => { if (body === '__THROW__') throw new Error('bad json'); return body; } });
/** A scripted read-only port: records every path; answers by the first matching handler. */
export function port(handler: (path: string, n: number) => HttpResponseLike) {
  const calls: string[] = [];
  return { calls, get: async (p: string) => { calls.push(p); return handler(p, calls.length); } };
}
