/**
 * PHASE 6 v2: SNAPSHOT STORAGE LAYER
 * 
 * CRUD operations for snapshots using @forge/kvs.
 * 
 * Principles:
 * - Tenant isolation (all keys prefixed by tenant_id)
 * - Immutable snapshots (no updates after creation)
 * - Append-only ledger (new runs/snapshots appended)
 * - FIFO auto-deletion on max_records exceeded
 * - TTL-based auto-purge on max_days exceeded
 */

import { kvs } from '@forge/kvs';
import { listByPrefix } from '../infra/list_by_prefix';
import { makeStorageKey } from '../shared/storageKey';
// LEGACY_ENTITLEMENT_ADAPTER (R77 A12): the ONLY runtime reader of the legacy plan model (src/entitlements). It supplies the per-plan retention MAXIMUM (baseline 90 / pro 180 / enterprise 365 days)
// used by setPolicy and the non-destructive downgrade warning. With ENTITLEMENT_SOURCE 'none' every tenant resolves to baseline (90). Behaviour is characterised by tests/phase6/retention_reconciliation.test.ts
// and tests/ci/retention_execution_contract.test.ts; the capability gating model (capabilityTiers.ts) does not read it. Re-routing this read to the licence model needs the B2 billing answer; do not change without those tests.
import { getEntitlements } from '../entitlements/entitlement_engine';
import {
  Snapshot,
  SnapshotRun,
  RetentionPolicy,
  SnapshotPageResult,
  SnapshotRunFilters,
  SnapshotFilters,
} from './snapshot_model';
import {
  getSnapshotRunKey,
  getSnapshotRunKeyPrefix,
  getSnapshotKey,
  getSnapshotKeyPrefix,
  getRetentionPolicyKey,
  getSnapshotIndexKey,
  DEFAULT_RETENTION_POLICY,
  type SnapshotType,
} from './constants';
import { ImmutabilityViolationError } from '../shared/snapshotStatus';
import { computeCanonicalHash } from './canonicalization';
import { createSnapshotLock } from './distributed_lock';
import { appendLedgerBlock_v1 } from '../backbone/ledger';
import { compareISOStrings } from './iso_utils';
import { tenantRef, errorFields, safeToken } from '../shared/safeLog';

/**
 * Helper: Fetch all keys matching a prefix (kvs.query with a BEGINS_WITH clause, see infra/list_by_prefix)
 * Returns all results for a given prefix.
 * 
 * @param prefix - Key prefix to list
 * @returns Promise with array of { key, value } results
 */
async function storageListByPrefixOutcome(
  prefix: string,
): Promise<{ ok: true; items: Array<{ key: string; value: unknown }> } | { ok: false; code: string }> {
  try {
    return { ok: true, items: await listByPrefix(prefix) };
  } catch (error: any) {
    console.error('[FT_STORAGE_LIST_FAILED]', { errorClass: errorFields(error).errorClass, errorCode: errorFields(error).errorCode });
    return { ok: false, code: errorFields(error).errorCode || 'LIST_FAILED' };
  }
}

/** Legacy form: an empty list on error. Callers that must not mistake an error for "nothing stored" use the outcome form. */
async function storageListByPrefix(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
  const o = await storageListByPrefixOutcome(prefix);
  return 'items' in o ? o.items : [];
}

/**
 * Strict variant for DELETION decisions: any listing, read or parse failure throws. An empty list that is really an error must
 * never be mistaken for "no evidence" (that would classify a historical tenant as "default" and later delete its evidence).
 */
async function storageListByPrefixStrict(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
  try {
    return await listByPrefix(prefix);
  } catch (error: any) {
    throw new Error(`RETENTION_LIST_FAILED: ${error?.message || String(error)}; nothing deleted`);
  }
}

/**
 * Snapshot Run Storage
 */
export class SnapshotRunStorage {
  constructor(
    private tenantId: string,
    private cloudId: string,
  ) {}

  /**
   * Create a new snapshot run record
   */
  async createRun(run: SnapshotRun): Promise<SnapshotRun> {
    if (run.tenant_id !== this.tenantId || run.cloud_id !== this.cloudId) {
      throw new Error('Tenant/cloud mismatch');
    }

    const key = getSnapshotRunKey(this.tenantId, run.run_id);
    // The legacy storage API ignored the former { ttl } option, so these records have never expired. Written without a TTL on purpose:
    // adding one now would start deleting customer evidence that the legacy store kept (retention here is governed by the retention policy).
    await kvs.set(key, JSON.stringify(run));
    return run;
  }

  /**
   * Get a snapshot run by ID
   */
  async getRunById(runId: string): Promise<SnapshotRun | null> {
    const key = getSnapshotRunKey(this.tenantId, runId);
    const data = await kvs.get(key);
    return data ? JSON.parse(data as string) : null;
  }

  /**
   * List snapshot runs with optional filters
   * Returns paginated results
   */
  async listRuns(
    filters?: SnapshotRunFilters,
    page: number = 0,
    pageSize: number = 20,
  ): Promise<SnapshotPageResult<SnapshotRun>> {
    try {
      // Note: In production, this would use a proper index key.
      // For MVP, we list by prefix (requires async iteration).
      
      const prefix = getSnapshotRunKeyPrefix(this.tenantId);
      const listed = await storageListByPrefixOutcome(prefix);
      if ('code' in listed) return { items: [], total_count: 0, page, page_size: pageSize, has_more: false, list_error: listed.code };
      const kvResults = (listed as { items: Array<{ key: string; value: unknown }> }).items;
      let unreadable = 0;
      let runs: SnapshotRun[] = [];
      for (const item of kvResults) {
        try {
          const data = await kvs.get(item.key);
          if (data) {
            runs.push(JSON.parse(data as string));
          }
        } catch (itemErr: any) {
          console.error('[FT_STORAGE_ITEM_PARSE_FAILED]', { errorClass: errorFields(itemErr).errorClass, errorCode: errorFields(itemErr).errorCode });
          unreadable++;   // counted in the result; the other items are still returned
        }
      }

      // Apply filters
      if (filters?.snapshot_type) {
        runs = runs.filter(r => r.snapshot_type === filters.snapshot_type);
      }
      if (filters?.status) {
        runs = runs.filter(r => r.status === filters.status);
      }
      if (filters?.error_code) {
        runs = runs.filter(r => r.error_code === filters.error_code);
      }

      // Sort by scheduled_for descending (most recent first)
      runs.sort((a, b) => compareISOStrings(b.scheduled_for, a.scheduled_for));

      // Paginate
      const total = runs.length;
      const start = page * pageSize;
      const end = start + pageSize;
      const items = runs.slice(start, end);

      return {
        items,
        total_count: total,
        page,
        page_size: pageSize,
        has_more: end < total,
        ...(unreadable > 0 ? { unreadable_items: unreadable } : {}),
      };
    } catch (error: any) {
      console.error('[FT_STORAGE_LIST_RUNS_FAILED]', {
        tenantRef: tenantRef(this.tenantId),
        error: errorFields(error).errorClass || errorFields(error).errorClass,
      });
      // Fail-closed: empty results, with the failure named (an empty list here is NOT proof that nothing is stored)
      return {
        items: [],
        total_count: 0,
        page,
        page_size: pageSize,
        has_more: false,
        list_error: errorFields(error).errorCode || 'LIST_FAILED',
      };
    }
  }
}

/**
 * Snapshot Storage
 */
export class SnapshotStorage {
  constructor(
    private tenantId: string,
    private cloudId: string,
  ) {}

  /**
   * Create a new snapshot (immutable)
   */
  async createSnapshot(snapshot: Snapshot): Promise<Snapshot> {
    if (snapshot.tenant_id !== this.tenantId || snapshot.cloud_id !== this.cloudId) {
      throw new Error('Tenant/cloud mismatch');
    }

    const key = getSnapshotKey(this.tenantId, snapshot.snapshot_id);
    
    // Immutability enforcement: check if snapshot already exists
    const existing = await kvs.get(key);
    if (existing) {
      throw new ImmutabilityViolationError(snapshot.snapshot_id);
    }
    
    // No TTL, as for run records above: the legacy store ignored the former { ttl } option and these snapshots have never expired.
    await kvs.set(key, JSON.stringify(snapshot));
    
    // Also add to index for pagination
    await this.addToIndex(snapshot);
    
    // FT_PROOF_LEDGER_APPEND_WIRED_FROM_SNAPSHOT_STORAGE_v1
    // FT_PROOF_LEDGER_APPEND_FAIL_CLOSED_v1
    // Adapt snapshot to ledger format (add meta.siteId if not present)
    const snapshotForLedger = {
      ...snapshot,
      meta: {
        ...snapshot.payload?.meta,
        siteId: this.tenantId,
      },
    };
    await appendLedgerBlock_v1({
      snapshot: snapshotForLedger,
      snapshotHash: snapshot.canonical_hash,
      blockType: 'SNAPSHOT',
    });
    
    return snapshot;
  }

  /**
   * Create a new snapshot with distributed lock protection
   * 
   * Prevents concurrent snapshot creation for the same tenant and time window.
   * If lock cannot be acquired, returns null (caller should mark run as SKIPPED).
   * 
   * @param snapshot - Snapshot to create
   * @param snapshotType - Snapshot type (daily or weekly)
   * @param windowStartISO - Window start date (YYYY-MM-DD)
   * @returns Created snapshot, or null if lock could not be acquired
   */
  async createSnapshotWithLock(
    snapshot: Snapshot,
    snapshotType: SnapshotType,
    windowStartISO: string,
  ): Promise<Snapshot | null> {
    if (snapshot.tenant_id !== this.tenantId || snapshot.cloud_id !== this.cloudId) {
      throw new Error('Tenant/cloud mismatch');
    }

    const lock = createSnapshotLock(this.tenantId, snapshotType, windowStartISO);
    
    return await lock.execute(async () => {
      return await this.createSnapshot(snapshot);
    });
  }

  /**
   * Get a snapshot by ID
   */
  async getSnapshotById(snapshotId: string): Promise<Snapshot | null> {
    const key = getSnapshotKey(this.tenantId, snapshotId);
    const data = await kvs.get(key);
    return data ? JSON.parse(data as string) : null;
  }

  /**
   * Every snapshot of the tenant (all types), for retention decisions. Throws on ANY listing, read or parse failure.
   */
  async listAllSnapshotsStrict(): Promise<Snapshot[]> {
    const kv = await storageListByPrefixStrict(getSnapshotKeyPrefix(this.tenantId));
    const out: Snapshot[] = [];
    for (const item of kv) {
      let data: unknown;
      try { data = await kvs.get(item.key); } catch (e: any) { throw new Error(`RETENTION_READ_FAILED: ${item.key}: ${e?.message || String(e)}; nothing deleted`); }
      if (data === undefined || data === null) continue; // expired or removed between list and read
      try { out.push(JSON.parse(data as string) as Snapshot); } catch { throw new Error(`RETENTION_PARSE_FAILED: ${item.key}; nothing deleted`); }
    }
    out.sort((a, b) => compareISOStrings(b.captured_at, a.captured_at));
    return out;
  }

  /**
   * List snapshots with optional filters
   * Returns paginated results
   */
  async listSnapshots(
    filters?: SnapshotFilters,
    page: number = 0,
    pageSize: number = 20,
  ): Promise<SnapshotPageResult<Snapshot>> {
    try {
      const prefix = getSnapshotKeyPrefix(this.tenantId);
      const listed = await storageListByPrefixOutcome(prefix);
      if ('code' in listed) return { items: [], total_count: 0, page, page_size: pageSize, has_more: false, list_error: listed.code };
      const kvResults = (listed as { items: Array<{ key: string; value: unknown }> }).items;
      let unreadable = 0;
      let snapshots: Snapshot[] = [];
      for (const item of kvResults) {
        try {
          const data = await kvs.get(item.key);
          if (data) {
            snapshots.push(JSON.parse(data as string));
          }
        } catch (itemErr: any) {
          console.error('[FT_STORAGE_SNAPSHOT_PARSE_FAILED]', { errorClass: errorFields(itemErr).errorClass, errorCode: errorFields(itemErr).errorCode });
          unreadable++;
        }
      }

      // Apply filters
      if (filters?.snapshot_type) {
        snapshots = snapshots.filter(s => s.snapshot_type === filters.snapshot_type);
      }

      // Sort by captured_at descending (most recent first)
      snapshots.sort((a, b) => compareISOStrings(b.captured_at, a.captured_at));

      // Paginate
      const total = snapshots.length;
      const start = page * pageSize;
      const end = start + pageSize;
      const items = snapshots.slice(start, end);

      return {
        items,
        total_count: total,
        page,
        page_size: pageSize,
        has_more: end < total,
        ...(unreadable > 0 ? { unreadable_items: unreadable } : {}),
      };
    } catch (error: any) {
      console.error('[FT_STORAGE_LIST_SNAPSHOTS_FAILED]', {
        tenantRef: tenantRef(this.tenantId),
        error: errorFields(error).errorClass || errorFields(error).errorClass,
      });
      // Fail-closed: empty results, with the failure named (an empty list here is NOT proof that nothing is stored)
      return {
        items: [],
        total_count: 0,
        page,
        page_size: pageSize,
        has_more: false,
        list_error: errorFields(error).errorCode || 'LIST_FAILED',
      };
    }
  }

  /**
   * Delete snapshot by ID (used by retention policy)
   */
  async deleteSnapshot(snapshotId: string): Promise<boolean> {
    const key = getSnapshotKey(this.tenantId, snapshotId);
    const exists = await kvs.get(key);
    if (exists) {
      await kvs.delete(key);
      return true;
    }
    return false;
  }

  /**
   * Add snapshot to index for pagination
   * (Internal use only)
   */
  private async addToIndex(snapshot: Snapshot): Promise<void> {
    // Index key format: prefix:tenantId:type:page
    // For MVP, we just track the latest page
    const indexKey = getSnapshotIndexKey(this.tenantId, snapshot.snapshot_type, 0);
    
    const existingData = await kvs.get(indexKey);
    const ids: string[] = existingData ? JSON.parse(existingData as string) : [];
    
    ids.push(snapshot.snapshot_id);
    await kvs.set(indexKey, JSON.stringify(ids));
  }
}

/**
 * Retention Policy Storage
 */
export class RetentionPolicyStorage {
  constructor(
    private tenantId: string,
  ) {}

  /**
   * Create or update retention policy
   */
  async setPolicy(policy: RetentionPolicy): Promise<RetentionPolicy> {
    if (policy.tenant_id !== this.tenantId) {
      throw new Error('Tenant mismatch');
    }
    if (!Number.isInteger(policy.max_days) || policy.max_days < 1) {
      throw new Error('INVALID_RETENTION_POLICY: max_days must be a positive integer');
    }
    // Plan limits: a policy may not exceed the tenant's plan maximum. (Defaults are not maxima: the default is 90 for everyone.)
    const ent = getEntitlements({ tenantKey: this.tenantId });
    // A tenant classified historical_unknown holds evidence older than the default window. Its explicit choice must not be
    // worse than doing nothing (which ends at the legacy ceiling), so it may choose up to max(plan maximum, ceiling).
    const origin = await getRetentionReconciliation(this.tenantId);
    const allowedMax = origin?.state === 'historical_unknown'
      ? Math.max(ent.retentionDaysMax, LEGACY_RETENTION_CEILING_DAYS)
      : ent.retentionDaysMax;
    if (policy.max_days > allowedMax) {
      throw new Error(`RETENTION_EXCEEDS_PLAN: ${policy.max_days} days > ${allowedMax} (${ent.planId})`);
    }

    const key = getRetentionPolicyKey(this.tenantId);
    await kvs.set(key, JSON.stringify(policy));
    return policy;
  }

  /**
   * The explicitly stored policy, or null when the tenant never stored one.
   * (getPolicy() hides that difference by returning the default.)
   */
  async getStoredPolicy(): Promise<RetentionPolicy | null> {
    const data = await kvs.get(getRetentionPolicyKey(this.tenantId));
    return data ? (JSON.parse(data as string) as RetentionPolicy) : null;
  }

  /**
   * Get current retention policy (or default)
   */
  async getPolicy(): Promise<RetentionPolicy> {
    const key = getRetentionPolicyKey(this.tenantId);
    const data = await kvs.get(key);
    
    if (data) {
      return JSON.parse(data as string);
    }

    // Return default policy with timestamps
    const nowIso = new Date().toISOString();
    return {
      tenant_id: this.tenantId,
      ...DEFAULT_RETENTION_POLICY,
      created_at: nowIso,
      updated_at: nowIso,
    };
  }
}

/**
 * Retention reconciliation for tenants that never stored a policy.
 *
 * The default window is 90 days (P1.2). A tenant with no stored policy whose evidence ALREADY spans more than the default
 * predates that default (or ran under a longer historical window whose deployment state is unknown). Silently applying 90
 * days would delete evidence nobody decided to delete, so such a tenant is classified ONCE as "historical_unknown":
 *   - it is not deleted at the default window;
 *   - it is bounded by LEGACY_RETENTION_CEILING_DAYS, a fixed ceiling of 180 days (the Pro plan maximum; Enterprise allows 365 by explicit policy only) - never indefinite;
 *   - [FT_RETENTION_RECONCILE_REQUIRED] is logged so an explicit policy can be stored, which then governs exclusively.
 * A tenant whose evidence is all inside the default window is classified "default" and gets exactly the default.
 * The classification is persisted, so retries and overlapping jobs reach the same decision.
 */
export const LEGACY_RETENTION_CEILING_DAYS = 180;

/**
 * Grace period for a historical_unknown tenant. During it NOTHING is deleted by age or by record count: the tenant (or an
 * administrator) can store an explicit policy, which then governs. After review_by (decided_at + grace) the bounded ceiling
 * applies. The marker is the audit record and is readable through getRetentionReconciliation().
 */
export const RETENTION_RECONCILIATION_GRACE_DAYS = 30;

/** Strict UTC ISO-8601 parse; NaN for anything else (the repo's lenient parser accepts malformed text). */
function strictIsoMs(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)) return NaN;
  return Date.parse(value);
}

export interface RetentionOriginMarker {
  state: RetentionOriginState;
  decided_at: string;
  review_by?: string;
}

export type RetentionOriginState = 'default' | 'historical_unknown';

export function getRetentionOriginKey(tenantId: string): string {
  return makeStorageKey(tenantId, 'phase6_retention_origin');
}

/** Tenant/administrator visibility into reconciliation state (null when never classified). */
export async function getRetentionReconciliation(tenantId: string): Promise<RetentionOriginMarker | null> {
  const raw = await kvs.get(getRetentionOriginKey(tenantId));
  return raw ? (JSON.parse(raw as string) as RetentionOriginMarker) : null;
}

/**
 * Enforce retention policy
 * Deletes old snapshots based on max_days and max_records
 */
export class RetentionEnforcer {
  /**
   * @param clock Injected time source (dependency injection for deterministic tests). It is a constructor dependency, never a
   *   per-call or request-derived value: no resolver, route or manifest handler can supply one. Defaults to the real clock.
   */
  constructor(
    private tenantId: string,
    private cloudId: string,
    private clock: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * Enforce retention limits for a snapshot type
   */
  async enforceRetention(snapshotType: 'daily' | 'weekly'): Promise<{
    deleted_count: number;
    reason: string;
  }> {
    const nowISO = this.clock();
    const policyStorage = new RetentionPolicyStorage(this.tenantId);
    const snapshotStorage = new SnapshotStorage(this.tenantId, this.cloudId);
    
    const policy = await policyStorage.getPolicy();
    
    // Read EVERY snapshot of the tenant (all types) with a STRICT read: a storage error aborts the run instead of looking like
    // "no evidence" (cross-type race, pagination window and list-failure fail-open all closed here).
    const allSnapshots: Snapshot[] = await snapshotStorage.listAllSnapshotsStrict();
    // A record whose captured_at cannot be parsed would be read as 1970 (the lenient parser returns 0) and aged out: abort instead.
    for (const sn of allSnapshots) {
      if (!Number.isFinite(strictIsoMs(sn.captured_at))) {
        throw new Error(`RETENTION_TIMESTAMP_INVALID: snapshot ${String(sn.snapshot_id)} has an unparseable captured_at; nothing deleted`);
      }
    }
    const snapshots = allSnapshots.filter((sn) => sn.snapshot_type === snapshotType);

    const nowMs = strictIsoMs(nowISO);
    if (!Number.isFinite(nowMs)) {
      throw new Error('INVALID_RETENTION_CLOCK: nowISO is not a valid ISO timestamp');
    }
    const dayMs = 24 * 60 * 60 * 1000;

    // Effective age limit: an explicitly stored policy always governs. Otherwise reconcile (see header comment).
    let effectiveMaxDays = policy.max_days;
    const stored = await policyStorage.getStoredPolicy();
    if (!stored) {
      const originKey = getRetentionOriginKey(this.tenantId);
      const rawOrigin = await kvs.get(originKey);
      let marker: RetentionOriginMarker | undefined;
      if (rawOrigin) {
        try {
          marker = JSON.parse(rawOrigin as string) as RetentionOriginMarker;
        } catch {
          throw new Error('RETENTION_MARKER_INVALID: reconciliation marker is not valid JSON; nothing deleted');
        }
        if (!marker || (marker.state !== 'default' && marker.state !== 'historical_unknown')) {
          // Unknown state: never fall through to the 90-day default (that would delete unreviewed historical evidence).
          throw new Error('RETENTION_MARKER_INVALID: unrecognised reconciliation state; nothing deleted');
        }
      }
      if (!marker) {
        const spansDefault = allSnapshots.some(
          (sn) => nowMs - strictIsoMs(sn.captured_at) > policy.max_days * dayMs,
        );
        marker = spansDefault
          ? { state: 'historical_unknown', decided_at: nowISO, review_by: new Date(nowMs + RETENTION_RECONCILIATION_GRACE_DAYS * dayMs).toISOString() }
          : { state: 'default', decided_at: nowISO };
        // Persist BEFORE any deletion: if this write fails the job aborts having deleted nothing (fail closed), and an
        // interrupted run re-reads the same marker on retry.
        await kvs.set(originKey, JSON.stringify(marker));
      }
      if (marker.state === 'historical_unknown') {
        let reviewByMs = strictIsoMs(marker.review_by);
        if (!Number.isFinite(reviewByMs)) {
          // Legacy or corrupt marker: never treat it as an expired grace period. Repair it with a fresh, bounded grace period
          // (non-destructive) and delete nothing in this run.
          marker = { ...marker, review_by: new Date(nowMs + RETENTION_RECONCILIATION_GRACE_DAYS * dayMs).toISOString() };
          await kvs.set(originKey, JSON.stringify(marker));
          reviewByMs = strictIsoMs(marker.review_by);
          console.warn('[FT_RETENTION_MARKER_REPAIRED]', { tenantRef: tenantRef(this.tenantId), review_by: safeToken(marker.review_by, 'none') });
        }
        if (nowMs <= reviewByMs) {
          // Grace period: delete nothing (neither by age nor by record count).
          console.warn('[FT_RETENTION_RECONCILE_REQUIRED]', { tenantRef: tenantRef(this.tenantId), state: safeToken(marker.state, 'none'), review_by: safeToken(marker.review_by, 'none'), action: 'no deletion during grace' });
          return { deleted_count: 0, reason: `Retention reconciliation grace period until ${marker.review_by}; no snapshots deleted` };
        }
        effectiveMaxDays = Math.max(policy.max_days, LEGACY_RETENTION_CEILING_DAYS);
        console.warn('[FT_RETENTION_RECONCILE_OVERDUE]', {
          tenantRef: tenantRef(this.tenantId), state: safeToken(marker.state, 'none'), review_by: safeToken(marker.review_by, 'none'), default_days: policy.max_days, effective_days: effectiveMaxDays,
        });
      }
    } else {
      // Plan downgrade or a policy that exceeds the current entitlement: NON-destructive. The stored policy is kept and
      // flagged; shortening is an explicit administrator decision, never an automatic purge.
      const ent = getEntitlements({ tenantKey: this.tenantId });
      if (stored.max_days > ent.retentionDaysMax) {
        console.warn('[FT_RETENTION_ENTITLEMENT_EXCEEDED]', { tenantRef: tenantRef(this.tenantId), stored_days: stored.max_days, plan: ent.planId, plan_max_days: ent.retentionDaysMax });
      }
    }
    const maxAgeMs = effectiveMaxDays * dayMs;
    
    let deletedCount = 0;
    let reason = '';

    // Phase 1: Delete by age (older than max_days)
    for (const snap of snapshots) {
      const snapMs = strictIsoMs(snap.captured_at);
      const ageMs = nowMs - snapMs;
      if (ageMs > maxAgeMs) {
        await snapshotStorage.deleteSnapshot(snap.snapshot_id);
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      reason = `Deleted ${deletedCount} snapshots older than ${effectiveMaxDays} days`;
      return { deleted_count: deletedCount, reason };
    }

    // Phase 2: Delete by FIFO if count exceeds max_records
    const maxRecords = snapshotType === 'daily' ? policy.max_records_daily : policy.max_records_weekly;
    if (snapshots.length > maxRecords) {
      const toDelete = snapshots.length - maxRecords;
      // Oldest snapshots are at the end (array sorted by date desc)
      for (let i = 0; i < toDelete; i++) {
        await snapshotStorage.deleteSnapshot(snapshots[snapshots.length - 1 - i].snapshot_id);
        deletedCount++;
      }
      reason = `FIFO deletion: removed oldest ${toDelete} snapshots to stay within ${maxRecords} record limit`;
    }

    return { deleted_count: deletedCount, reason };
  }
}

/**
 * PHASE 6 v2: Snapshot Ledger - Read-only evidence record
 * 
 * Provides immutable, read-only access to snapshot evidence.
 * All modifications are rejected; ledger is write-once at creation time.
 */
export class SnapshotLedger {
  constructor(private tenantId: string) {}

  async getSnapshot(snapshotId: string): Promise<Snapshot> {
    const key = getSnapshotKey(this.tenantId, snapshotId);
    const data = await kvs.get(key);
    if (!data) {
      throw new Error(`Snapshot not found: ${snapshotId}`);
    }
    return JSON.parse(data as string);
  }

  async getAllSnapshots(): Promise<Snapshot[]> {
    const kvResults = await storageListByPrefix(`snapshot:${this.tenantId}:`);
    const snapshots: Snapshot[] = [];
    for (const item of kvResults) {
      const data = await kvs.get(item.key);
      if (data) {
        snapshots.push(JSON.parse(data as string));
      }
    }
    return snapshots;
  }
}

/**
 * PHASE 6 v2: Evidence Integrity Checker - Cryptographic verification
 * 
 * Verifies snapshot immutability through hash validation.
 * Detects tampering by comparing stored hash against recomputed value.
 */
export class EvidenceIntegrityChecker {
  constructor(private tenantId: string) {}

  async verifyIntegrity(snapshot: Snapshot): Promise<boolean> {
    const currentHash = computeCanonicalHash(snapshot.payload);
    return currentHash === snapshot.canonical_hash;
  }

  async verifyAllSnapshots(): Promise<Map<string, boolean>> {
    const ledger = new SnapshotLedger(this.tenantId);
    const snapshots = await ledger.getAllSnapshots();
    const results = new Map<string, boolean>();

    for (const snapshot of snapshots) {
      const isValid = await this.verifyIntegrity(snapshot);
      results.set(snapshot.snapshot_id, isValid);
    }

    return results;
  }
}

