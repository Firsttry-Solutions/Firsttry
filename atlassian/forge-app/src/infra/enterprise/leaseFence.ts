/**
 * A Fence (kvPort.ts) backed by the existing `ftlock` lease (infra/kvlock.ts): the SAME lease collection and the deletion tool take, so a publication, a deletion step and
 * a collection exclude each other. token = the acquisition time in ms (strictly increasing across acquisitions, which a lock generation is not: the record is deleted on
 * release and restarts at 1). check() reads the lease record: true only while it still carries this owner and has not expired. Plain-key writes still cannot be
 * fenced by the storage layer: the check-to-write window is the stated limitation of kvPort.ts.
 */
import { kvs } from '@forge/kvs';
import { acquireLock, releaseLock, SCAN_LOCK_ENTITY, SCAN_LOCK_ID, type LockRecord } from '../kvlock';
import type { Fence } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';

export type LeaseResult = { acquired: true; fence: Fence; release: () => Promise<boolean> } | { acquired: false; reason: 'HELD' | 'UNAVAILABLE' };

export async function acquireLeaseFence(purpose: string, clock: Clock): Promise<LeaseResult> {
  const nowMs = clock.nowMs();
  const lock = await acquireLock(purpose, nowMs);
  if (lock.acquired === false) return { acquired: false, reason: lock.reason };
  const token = Math.max(1, Math.floor(nowMs));
  const fence: Fence = {
    token,
    async check() {
      const cur = (await kvs.entity<LockRecord>(SCAN_LOCK_ENTITY).get(SCAN_LOCK_ID)) as LockRecord | undefined;
      return !!cur && cur.owner === lock.owner && typeof cur.expiresAt === 'number' && cur.expiresAt > clock.nowMs();
    },
  };
  return { acquired: true, fence, release: () => releaseLock(lock.owner) };
}
