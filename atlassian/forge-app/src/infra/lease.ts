/**
 * Explicit expiring lease records for the best-effort locks (snapshot window lock, ledger append lock).
 *
 * The legacy storage.set(key, value, { ttl }) ignored its third argument, so a lock record written by a crashed invocation never expired and
 * blocked that key forever. A lease therefore carries its own expiry in the record and every reader evaluates it; the platform TTL (kvs) is
 * only a clean-up on top, never what correctness depends on.
 *
 * Legacy records (written by 3.0.0 and earlier) are read transparently and never rewritten unless the lease is expired:
 *   - snapshot lock value:  "lock:<tenant>:<epochMs>:<random>"   -> expiry = epochMs + legacyTtlSeconds
 *   - ledger lock value:    {"token","acquiredAtUtc"}            -> expiry = acquiredAtUtc + legacyTtlSeconds
 * A record that is neither a lease nor a recognised legacy shape is treated as HELD (fail closed) and logged.
 */
import { kvs } from '@forge/kvs';

export interface LeaseRecord { v: 2; token: string; acquiredAtUtc: string; expiresAtUtc: string }
export type LeaseState = 'free' | 'held' | 'expired';

function msOf(iso: unknown): number {
  return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(iso) ? Date.parse(iso) : NaN;
}

/** Expiry (epoch ms) of whatever is stored, or NaN when the shape is unrecognised. */
export function leaseExpiryMs(raw: unknown, legacyTtlSeconds: number): number {
  if (typeof raw === 'string') {
    const m = /^lock:.*:(\d{12,14}):[^:]+$/.exec(raw);
    if (m) return Number(m[1]) + legacyTtlSeconds * 1000;
    let o: unknown;
    try { o = JSON.parse(raw); } catch { return NaN; }
    return typeof o === 'string' ? NaN : leaseExpiryMs(o, legacyTtlSeconds);
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    if (o.v === 2) return msOf(o.expiresAtUtc);
    const a = msOf(o.acquiredAtUtc);
    if (typeof o.token === 'string' && Number.isFinite(a)) return a + legacyTtlSeconds * 1000;
  }
  return NaN;
}

export function leaseState(raw: unknown, nowMs: number, legacyTtlSeconds: number): LeaseState {
  if (raw === undefined || raw === null) return 'free';
  const exp = leaseExpiryMs(raw, legacyTtlSeconds);
  if (!Number.isFinite(exp)) return 'held';
  return nowMs >= exp ? 'expired' : 'held';
}

export function newLease(token: string, nowMs: number, ttlSeconds: number): LeaseRecord {
  return { v: 2, token, acquiredAtUtc: new Date(nowMs).toISOString(), expiresAtUtc: new Date(nowMs + ttlSeconds * 1000).toISOString() };
}

/** Token of a stored lease. Legacy snapshot-lock strings ARE their own token. */
export function leaseToken(raw: unknown): string | null {
  let o: unknown = raw;
  if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch { return raw; } }
  if (typeof o === 'string') return o;
  return o && typeof o === 'object' && typeof (o as { token?: unknown }).token === 'string' ? (o as { token: string }).token : null;
}

/**
 * Acquire: atomic create (FAIL_IF_EXISTS) when the key is free; when the stored lease has expired (including legacy records that never
 * expired), overwrite it and confirm by re-reading that our token won. Residual: two takers of the same expired lease can still race
 * (no compare-and-swap on a plain key); best effort, as before.
 */
export async function acquireLease(key: string, token: string, ttlSeconds: number, legacyTtlSeconds: number, now: () => number = Date.now): Promise<boolean> {
  const rec = JSON.stringify(newLease(token, now(), ttlSeconds));
  const opts = { ttl: { unit: 'SECONDS' as const, value: ttlSeconds * 2 } };
  const current = await kvs.get(key);
  if (current === undefined || current === null) {
    try { await kvs.set(key, rec, { ...opts, keyPolicy: 'FAIL_IF_EXISTS' }); return true; } catch (e: any) {
      if (e?.code === 'KEY_ALREADY_EXISTS' || e?.responseDetails?.status === 409) return false;
      throw e;
    }
  }
  if (leaseState(current, now(), legacyTtlSeconds) === 'held') {
    if (!Number.isFinite(leaseExpiryMs(current, legacyTtlSeconds))) console.error('[FT_LEASE_UNRECOGNISED_RECORD]', { key, action: 'treated as held' });
    return false;
  }
  await kvs.set(key, rec, opts);
  return leaseToken(await kvs.get(key)) === token;
}

/** Release only our own lease. */
export async function releaseLease(key: string, token: string): Promise<void> {
  const current = await kvs.get(key);
  if (current !== undefined && current !== null && leaseToken(current) === token) await kvs.delete(key);
}
