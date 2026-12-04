/**
 * Mutual exclusion between evidence collection and stored-evidence deletion, built on ONE documented atomic KVS primitive:
 * kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' }) succeeds for exactly one of any number of callers.
 *
 * Deliberately simple and fail-closed:
 *  - There is NO takeover. A lock that is still present is HELD, whatever its age. Forge KVS has no compare-and-set on plain keys, so any
 *    overwrite-based takeover could not be made atomic (conditional transactions exist only for Custom Entity Store records, which would
 *    need new manifest storage definitions; that is not used here).
 *  - Availability limit (accepted for controlled staging only; not an unconditional production acceptance): the lock TTL is 120 seconds, but a TTL does
 *    NOT guarantee physical removal after 120 seconds. Atlassian documents that an expired KVS record can remain present, and can keep blocking
 *    create-if-absent, until it is physically removed, with an asynchronous deletion window of up to 48 hours after expiry. While the record
 *    exists, collection and deletion are refused. See docs/operations/LOCK_RECOVERY.md for the support and recovery procedure.
 *  - The record carries a TTL (LOCK_TTL_SECONDS). Atlassian deletes expired records asynchronously, so a lock left behind by an
 *    invocation that was killed is cleared by the platform some time after that TTL, not exactly at it. Until then collection and deletion
 *    are refused (safe), never run unprotected.
 *  - The TTL is far longer than any invocation, so a holder always releases before its own record can expire. Release therefore cannot
 *    delete another holder's lock; it still checks the owner token and does nothing if it does not match.
 *  - If the lock cannot be established for any reason other than "already exists", the operation is refused.
 */
import { kvs } from '@forge/kvs';

// v2: a key that no earlier version ever wrote. Earlier versions used ft:scan:lock:v1 with a read-then-write guard and no TTL; that record is
// simply ignored, which removes the need for any orphan recovery (a separate read and delete cannot be made safe against a second caller).
export const SCAN_LOCK_KEY = 'ft:scan:lock:v2';
export const LOCK_TTL_SECONDS = 120;
/** The deletion job record. Defined here so evidence code can refuse to create or migrate records while a deletion is open without importing the deletion resolver. */
export const DELETE_JOB_KEY = 'ft:delete:job:v1';
const LOCK_TTL = { unit: 'SECONDS' as const, value: LOCK_TTL_SECONDS };

export interface LockRecord { owner: string; acquiredMs: number; purpose: string }
export type AcquireResult = { acquired: true; owner: string } | { acquired: false; reason: 'HELD' | 'UNAVAILABLE' };

function newOwner(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** True only for a confirmed "key already exists" conflict; network, quota, permission and other failures are not conflicts. */
export function isAlreadyExists(e: any): boolean {
  const status = e?.responseDetails?.status;
  const text = `${e?.code ?? ''} ${e?.message ?? ''}`;
  return /already.?exist|key.?exist|conflict/i.test(text) || status === 409 || status === 412;
}

async function tryCreate(purpose: string, nowMs: number): Promise<AcquireResult> {
  const owner = newOwner();
  try {
    await kvs.set(SCAN_LOCK_KEY, { owner, acquiredMs: nowMs, purpose } satisfies LockRecord, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return { acquired: true, owner };
  } catch (e: any) {
    return { acquired: false, reason: isAlreadyExists(e) ? 'HELD' : 'UNAVAILABLE' };
  }
}

export async function acquireLock(purpose: string, nowMs: number = Date.now()): Promise<AcquireResult> {
  return tryCreate(purpose, nowMs);
}

/** Deletes the lock only while it still carries `owner`. Never throws; an unreleased lock is cleared by its TTL. */
export async function releaseLock(owner: string): Promise<boolean> {
  try {
    const cur: any = await kvs.get(SCAN_LOCK_KEY);
    if (!cur || cur.owner !== owner) return false;
    await kvs.delete(SCAN_LOCK_KEY);
    return true;
  } catch {
    return false;
  }
}
