/**
 * PHASE 6 v2: DISTRIBUTED LOCK UTILITY
 * 
 * Provides tenant-scoped distributed locking using Forge KVS (@forge/kvs).
 * Used to prevent concurrent execution of snapshot creation for the same tenant/window.
 * 
 * Principles:
 * - Atomic lock acquisition (kvs.set FAIL_IF_EXISTS for a free key; expired leases are taken over)
 * - Lock expiry by an explicit lease in the record (see infra/lease)
 * - Tenant-scoped locks (no global contention)
 * - Safe failure (lock release in finally blocks)
 */

import { acquireLease, releaseLease } from '../infra/lease';
import type { SnapshotType } from './constants';

const LOCK_TTL_SECONDS = 90;

/**
 * Distributed lock for snapshot creation
 */
export class DistributedLock {
  private lockKey: string;
  private lockTTL: number = LOCK_TTL_SECONDS; // lease length, seconds
  private lockValue: string;

  /**
   * Create a new distributed lock
   * 
   * @param tenantId - Tenant identifier
   * @param snapshotType - Snapshot type (daily or weekly)
   * @param windowStartISO - Window start date in ISO format (YYYY-MM-DD)
   */
  constructor(
    tenantId: string,
    snapshotType: SnapshotType,
    windowStartISO: string,
  ) {
    // Lock key format: snapshot_lock:{tenant_id}:{snapshot_type}:{window_start}
    this.lockKey = `snapshot_lock:${tenantId}:${snapshotType}:${windowStartISO}`;
    
    // Lock value includes timestamp to make each acquisition unique
    this.lockValue = `lock:${tenantId}:${Date.now()}:${Math.random()}`;
  }

  /**
   * Attempt to acquire the lock
   * Returns true if lock acquired, false if already held
   * 
   * Create is atomic (FAIL_IF_EXISTS); takeover of an expired lease is not.
   * In a higher-consistency environment, would use conditional write.
   * This implementation provides best-effort mutual exclusion for same-tenant jobs.
   */
  async acquire(): Promise<boolean> {
    try {
      // Lease with an explicit expiry in the record (the legacy TTL option was ignored by the platform, so legacy lock records never expired).
      // Legacy "lock:<tenant>:<ms>:<rand>" records are read as a lease of LOCK_TTL_SECONDS from <ms>.
      return await acquireLease(this.lockKey, this.lockValue, this.lockTTL, LOCK_TTL_SECONDS);
    } catch (error) {
      console.error(`[DistributedLock] Failed to acquire lock: ${error}`);
      return false;
    }
  }

  /**
   * Release the lock
   * Safe to call even if lock was not held
   */
  async release(): Promise<void> {
    try {
      await releaseLease(this.lockKey, this.lockValue); // only our own token
    } catch (error) {
      console.error(`[DistributedLock] Failed to release lock: ${error}`);
    }
  }

  /**
   * Execute a function with automatic lock management
   * 
   * @param fn - Function to execute while holding the lock
   * @returns Result of fn, or null if lock could not be acquired
   */
  async execute<T>(fn: () => Promise<T>): Promise<T | null> {
    const acquired = await this.acquire();

    if (!acquired) {
      return null;
    }

    try {
      return await fn();
    } finally {
      await this.release();
    }
  }
}

/**
 * Helper to create a lock for snapshot creation
 */
export function createSnapshotLock(
  tenantId: string,
  snapshotType: SnapshotType,
  windowStartISO: string,
): DistributedLock {
  return new DistributedLock(tenantId, snapshotType, windowStartISO);
}
