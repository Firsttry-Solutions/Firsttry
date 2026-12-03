/**
 * Mutual exclusion between evidence collection and stored-evidence deletion, built only on documented KVS primitives.
 *
 * Forge KVS has no compare-and-set on plain keys, so the lock uses the two atomic operations it does have:
 *  1. create-if-absent: kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' }) succeeds for exactly one of any number of simultaneous callers;
 *  2. override-and-return-previous: kvs.set(..., { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' }) atomically replaces a record and
 *     tells the caller what it replaced. It is used only to take over a lock whose absolute expiry (stored in the record) has passed,
 *     because the physical TTL deletion is asynchronous and cannot be relied on to clear a stale lock. A taker that finds it replaced a
 *     lock that was still live restores that record and reports the lock as held.
 * Release is ownership-safe: a holder deletes the record only while it still carries that holder's owner token.
 * The lock fails closed: if the lock cannot be established the operation is refused rather than run unprotected.
 */
import { kvs } from '@forge/kvs';

export const SCAN_LOCK_KEY = 'ft:scan:lock:v1';
export const LOCK_MS = 90_000;
const LOCK_TTL = { unit: 'SECONDS' as const, value: 180 };

export interface LockRecord { owner: string; acquiredMs: number; expiresAtMs: number; purpose: string }
export type AcquireResult = { acquired: true; owner: string } | { acquired: false; reason: 'HELD' | 'UNAVAILABLE' };

function newOwner(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Understands both this record format and the earlier { startedMs } format written by previous versions. */
export function readRecord(v: unknown): LockRecord | null {
  const r = v as any;
  if (!r || typeof r !== 'object') return null;
  if (typeof r.owner === 'string' && typeof r.expiresAtMs === 'number') return r as LockRecord;
  if (typeof r.startedMs === 'number') return { owner: 'legacy', acquiredMs: r.startedMs, expiresAtMs: r.startedMs + LOCK_MS, purpose: 'legacy' };
  return null;
}

function isAlreadyExists(e: any): boolean {
  const status = e?.responseDetails?.status;
  const text = `${e?.code ?? ''} ${e?.message ?? ''}`;
  return /exist|conflict|already/i.test(text) || status === 409 || status === 412;
}

export async function acquireLock(purpose: string, nowMs: number = Date.now()): Promise<AcquireResult> {
  const owner = newOwner();
  const mine: LockRecord = { owner, acquiredMs: nowMs, expiresAtMs: nowMs + LOCK_MS, purpose };
  try {
    await kvs.set(SCAN_LOCK_KEY, mine, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return { acquired: true, owner };
  } catch (e: any) {
    if (!isAlreadyExists(e)) return { acquired: false, reason: 'UNAVAILABLE' };
  }
  try {
    const current = readRecord(await kvs.get(SCAN_LOCK_KEY));
    if (current && current.expiresAtMs > nowMs) return { acquired: false, reason: 'HELD' };
    // Absent (physically expired meanwhile) or past its absolute expiry: take over atomically and inspect what was replaced.
    const prev: any = await kvs.set(SCAN_LOCK_KEY, mine, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', ttl: LOCK_TTL });
    const replaced = readRecord(prev?.value ?? prev);
    if (replaced && replaced.expiresAtMs > nowMs && replaced.owner !== (current?.owner ?? replaced.owner)) {
      // Lost a takeover race: put the other taker's live record back and report the lock as held.
      await kvs.set(SCAN_LOCK_KEY, replaced, { keyPolicy: 'OVERRIDE', ttl: LOCK_TTL });
      return { acquired: false, reason: 'HELD' };
    }
    if (replaced && replaced.expiresAtMs > nowMs && !current) {
      await kvs.set(SCAN_LOCK_KEY, replaced, { keyPolicy: 'OVERRIDE', ttl: LOCK_TTL });
      return { acquired: false, reason: 'HELD' };
    }
    return { acquired: true, owner };
  } catch {
    return { acquired: false, reason: 'UNAVAILABLE' };
  }
}

/** Deletes the lock only while it still belongs to `owner`. Never throws; an unreleased lock expires on its own. */
export async function releaseLock(owner: string): Promise<boolean> {
  try {
    const current = readRecord(await kvs.get(SCAN_LOCK_KEY));
    if (!current || current.owner !== owner) return false;
    await kvs.delete(SCAN_LOCK_KEY);
    return true;
  } catch {
    return false;
  }
}
