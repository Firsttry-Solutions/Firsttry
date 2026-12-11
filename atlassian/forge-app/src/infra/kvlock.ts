/**
 * Mutual exclusion between evidence collection and stored-evidence deletion: a lease held in a Custom Entity Store record, changed ONLY by
 * conditional transactions (Atlassian: "for strict mutual exclusion, the current recommendation is the custom entity transaction approach";
 * Forge Storage team, 2026-08-17).
 *
 *  - The lease is LOGICAL: the record carries its own expiry time (expiresAt, a float: a 32-bit integer attribute cannot hold epoch milliseconds) and has no storage TTL. A storage TTL cannot be used: Atlassian
 *    confirms an expired but not yet swept key still counts as existing for FAIL_IF_EXISTS, so a TTL lock can refuse for up to the documented
 *    48 hours after expiry. A logical expiry is honoured immediately.
 *  - Acquire: create-if-absent; if a record exists and its lease is still live the lock is HELD; if the lease has expired it is taken over by
 *    ONE conditional transaction that succeeds only while the record still has the generation that was read AND is still expired. Of any
 *    number of concurrent recoverers exactly one succeeds; the generation increases with every takeover.
 *  - Release: a conditional transaction that deletes the record only while it still carries this holder's owner token. A delayed release by an
 *    old holder cannot remove a successor's record (the read-then-delete race of the previous design no longer exists).
 *  - What this does NOT do: it does not fence plain-key evidence writes. Conditional transactions are documented for Custom Entity Store records
 *    only, and the evidence lives in plain keys. Evidence writes are protected by their own protocol instead (create-only chain claims, unique
 *    snapshot ids, one atomic commit of snapshot plus pointers, authorised-content deletion) and by the time limits: a UI-invoked function is
 *    stopped after 25 seconds (documented) while a lease is 120 seconds, so a holder cannot still be running when its lease can be taken over.
 *    A storage request already in flight when an invocation is stopped has no documented bound (platform limitation, stated in the ledger).
 *  - Previous generation: the earlier version held ft:scan:lock:v2 (a TTL key). While that key is present and its own recorded lease
 *    (acquiredMs + 120 s) has not passed the lock is HELD; once it has passed, the key is ignored whether or not the platform has swept it.
 */
import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { attempt as outcomeOf } from '../shared/outcome';

/** Entity declared in manifest.yml (app.storage.entities). */
export const SCAN_LOCK_ENTITY = 'ftlock';
export const SCAN_LOCK_ID = 'scan';
/** The previous generation's key (TTL lock). Read-only here. */
export const LEGACY_SCAN_LOCK_KEY = 'ft:scan:lock:v2';
export const LOCK_LEASE_MS = 120_000;
/** The deletion job record. Defined here so evidence code can refuse to create or migrate records while a deletion is open without importing the deletion resolver. */
export const DELETE_JOB_KEY = 'ft:delete:job:v1';

export interface LockRecord { owner: string; generation: number; acquiredAt: number; expiresAt: number; purpose: string }
export type AcquireResult = { acquired: true; owner: string; generation: number } | { acquired: false; reason: 'HELD' | 'UNAVAILABLE' };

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

const entity = () => kvs.entity<LockRecord>(SCAN_LOCK_ENTITY);

/** Previous-generation lock still within its own recorded lease? Anything unreadable is treated as held (fail closed). */
async function legacyLockLive(nowMs: number): Promise<boolean> {
  const legacy: any = await kvs.get(LEGACY_SCAN_LOCK_KEY);
  if (legacy === undefined || legacy === null) return false;
  const at = Number(legacy?.acquiredMs);
  return !Number.isFinite(at) || nowMs < at + LOCK_LEASE_MS;
}

/** R76: a SECOND logical lease in the same entity (same conditional-transaction protocol, own record id and length), used by the licence refresh reservation. The default is the scan lease, unchanged. */
export interface LeaseOptions { readonly id?: string; readonly leaseMs?: number }
export async function acquireLock(purpose: string, nowMs: number = Date.now(), opts: LeaseOptions = {}): Promise<AcquireResult> {
  const id = opts.id ?? SCAN_LOCK_ID, leaseMs = opts.leaseMs ?? LOCK_LEASE_MS;
  try {
    if (id === SCAN_LOCK_ID && await legacyLockLive(nowMs)) return { acquired: false, reason: 'HELD' };
    const owner = newOwner();
    const mine = (generation: number): LockRecord => ({ owner, generation, acquiredAt: nowMs, expiresAt: nowMs + leaseMs, purpose });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await entity().set(id, mine(1), { keyPolicy: 'FAIL_IF_EXISTS' });
        return { acquired: true, owner, generation: 1 };
      } catch (e: any) {
        if (!isAlreadyExists(e)) return { acquired: false, reason: 'UNAVAILABLE' };
      }
      const cur = await entity().get(id);
      if (!cur) continue;                                         // released between the create and the read: try to create again
      if (typeof cur.expiresAt !== 'number' || typeof cur.generation !== 'number' || cur.expiresAt > nowMs) return { acquired: false, reason: 'HELD' };
      // The lease has expired: take it over with one conditional transaction (same generation, still expired).
      const next = mine(cur.generation + 1);
      try {
        await kvs.transact()
          .set(id, next, { entityName: SCAN_LOCK_ENTITY, conditions: new Filter<LockRecord>().and('generation', FilterConditions.equalTo(cur.generation)).and('expiresAt', FilterConditions.lessThan(nowMs)) })
          .execute();
        return { acquired: true, owner, generation: next.generation };
      } catch {
        // Lost the race (or the response was lost): the record tells which. If the record cannot be read back, nobody knows who holds the lock: that is UNAVAILABLE, never HELD
        // (HELD tells the administrator that another collection is running, which was not observed).
        const after = await outcomeOf('LOCK_READBACK', async () => entity().get(id));
        if (after.ok === false) return { acquired: false, reason: 'UNAVAILABLE' };
        if (after.value && after.value.owner === owner) return { acquired: true, owner, generation: after.value.generation };
        return { acquired: false, reason: 'HELD' };
      }
    }
    return { acquired: false, reason: 'HELD' };
  } catch {
    return { acquired: false, reason: 'UNAVAILABLE' };
  }
}

/** Removes the lock only while it still carries `owner`, in one conditional transaction. Never throws; an unreleased lease simply expires. */
export async function releaseLock(owner: string): Promise<boolean> {
  try {
    await kvs.transact().delete(SCAN_LOCK_ID, { entityName: SCAN_LOCK_ENTITY, conditions: new Filter<LockRecord>().and('owner', FilterConditions.equalTo(owner)) }).execute();
    return true;
  } catch {
    return false;
  }
}

/** R76: moves the expiry of a lease this `owner` still holds to `untilMs` (a shared cooldown: the lease is deliberately NOT released). One conditional transaction (same owner and generation); never throws. */
export async function extendLock(owner: string, untilMs: number, opts: LeaseOptions = {}): Promise<boolean> {
  const id = opts.id ?? SCAN_LOCK_ID;
  try {
    const cur = await entity().get(id);
    if (!cur || cur.owner !== owner || typeof cur.generation !== 'number' || untilMs <= cur.expiresAt) return !!cur && cur.owner === owner;
    await kvs.transact().set(id, { ...cur, expiresAt: untilMs }, { entityName: SCAN_LOCK_ENTITY, conditions: new Filter<LockRecord>().and('owner', FilterConditions.equalTo(owner)).and('generation', FilterConditions.equalTo(cur.generation)) }).execute();
    return true;
  } catch {
    return false;
  }
}
