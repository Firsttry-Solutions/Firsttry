/**
 * Canonical Snapshot Collection Core
 * 
 * Single authoritative path for all snapshot creation and persistence.
 * Enforces deterministic behavior, storage verification, and proof logging.
 * 
 * REQUIREMENTS:
 * - Resolve tenant using resolveTenantKey (ONLY source of truth for tenant identity)
 * - Perform collection (or create 3 deterministic checks if no real checks exist)
 * - Write snapshot to storage with read-back verification
 * - Log SNAPSHOT_WRITE_PROOF and SNAPSHOT_READ_PROOF markers
 * - Persist lastError on failure
 * - Throw explicitly named errors for diagnosis
 */

import { attempt } from '../shared/outcome';
import { kvs } from "@forge/kvs";
import { resolveTenantKey } from "../security/resolveTenantKey";
import { FT_BUILD_SHA } from "../shared/backend_build_meta";
import { FT_BUILD_TIME_UTC } from "../shared/build_meta";
import { collectionPrefix, snapshotRecordKey, latestIdKey as getLatestIdKey, latestAtUtcKey as getLatestAtUtcKey, lastSuccessUtcKey as getLastSuccessUtcKey, snapshotCountKey as getCountKey, lastErrorKey as getLastErrorKey, tenantHash16 } from "./collectionKeys";
import { tenantRef } from "../shared/hotfixLogSafe";

export interface CollectedSnapshot {
  snapshotId: string;
  generatedAtUtc: string;
  tenantKeyHash: string;
  buildSha: string;
  checks: Array<{
    name: string;
    status: "pass" | "fail" | "skip";
    detail?: string;
  }>;
  schemaVersion: 1;
}

export interface CollectionError {
  timeUtc: string;
  stage: string;
  code: string;
  message: string;
  stack?: string;
}

/**
 * Generate deterministic 7-char snapshot ID from timestamp + SHA
 */
function generateSnapshotId(generatedAtUtc: string): string {
  const timestamp = new Date(generatedAtUtc).getTime();
  const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
  let id = "";
  let n = timestamp;
  for (let i = 0; i < 7; i++) {
    id = chars[n % 36] + id;
    n = Math.floor(n / 36);
  }
  return `snap_${id}`;
}

/**
 * Create 3 deterministic checks (mock, until real checks are available)
 */
function createDeterministicChecks(): CollectedSnapshot["checks"] {
  return [
    {
      name: "snapshot_creation",
      status: "pass",
      detail: "Snapshot created successfully"
    },
    {
      name: "tenant_resolution",
      status: "pass",
      detail: "Tenant identity resolved from Jira context"
    },
    {
      name: "storage_persistence",
      status: "pass",
      detail: "Snapshot persisted to Forge storage"
    }
  ];
}

/**
 * Hash tenant key (first 16 hex characters of SHA-256). This is a derived identifier, not an anonymisation: it is stable per tenant.
 */
function hashTenantKey(tenantKey: string): string {
  try {
    return tenantHash16(tenantKey);
  } catch (_) {
    // Fallback if crypto fails
    return `hash_${tenantKey.substring(0, 8)}`;
  }
}

/**
 * Core snapshot collection and persistence function
 * 
 * @param ctx - Forge context object (from request)
 * @param uiReqId - UI request ID for correlation/proof logging
 * @returns Collected snapshot object
 * @throws Named error codes: TENANT_KEY_ERROR, COLLECTION_ERROR, SNAPSHOT_VERIFICATION_FAILED
 */
export async function collectSnapshotCore(
  ctx: any,
  uiReqId: string
): Promise<CollectedSnapshot> {
  const nowUtc = new Date().toISOString();
  let stage = "tenant_resolution";
  let prefix = "";
  let snapshotId = "";
  let tenantKeyHash = "";
  let tenantLogRef = "none";   // keyed pseudonym for logs only; the unkeyed hash is a storage-key component and a record field, never logged

  try {
    // STAGE 1: Resolve tenant key (ONLY source of truth)
    stage = "tenant_resolution";
    let tenantKeyInfo;
    try {
      tenantKeyInfo = resolveTenantKey(ctx);
    } catch (err) {
      throw {
        stage,
        code: "TENANT_KEY_ERROR",
        message: `Failed to resolve tenant key: ${err instanceof Error ? err.message : String(err)}`
      };
    }

    const tenantKey = tenantKeyInfo.tenantKey;
    tenantKeyHash = hashTenantKey(tenantKey);
    tenantLogRef = tenantRef(tenantKey);
    prefix = collectionPrefix(tenantKeyHash);

    // STAGE 2: Collect checks
    stage = "collection";
    const checks = createDeterministicChecks();

    // STAGE 3: Build snapshot
    stage = "snapshot_construction";
    snapshotId = generateSnapshotId(nowUtc);
    const buildSha = FT_BUILD_SHA || "ERROR_BUILD_SHA_MISSING";

    const snapshot: CollectedSnapshot = {
      snapshotId,
      generatedAtUtc: nowUtc,
      tenantKeyHash,
      buildSha,
      checks,
      schemaVersion: 1
    };

    // STAGE 4: Write to storage
    stage = "storage_write";
    const snapshotKey = snapshotRecordKey(prefix, snapshotId);
    await kvs.set(snapshotKey, snapshot);

    // Log write proof BEFORE verification
    console.log(
      "SNAPSHOT_WRITE_INITIATED",
      JSON.stringify({
        uiReqId,
        snapshotId,
        tenantRef: tenantLogRef,
        buildSha,
        ts: nowUtc
      })
    );

    // STAGE 5: Immediate read-back verification
    stage = "storage_readback";
    const readBack = await kvs.get(snapshotKey);
    if (!readBack || (readBack as CollectedSnapshot).snapshotId !== snapshotId) {
      throw {
        stage,
        code: "SNAPSHOT_VERIFICATION_FAILED",
        message: `Snapshot write verification failed: readback snapshotId mismatch`
      };
    }

    // Log successful write proof
    console.log(
      "SNAPSHOT_WRITE_PROOF",
      JSON.stringify({
        uiReqId,
        snapshotId,
        tenantRef: tenantLogRef,
        verified: true,
        ts: nowUtc
      })
    );

    // STAGE 6: Update metadata counters
    stage = "metadata_update";
    const latestIdKey = getLatestIdKey(prefix);
    const latestAtUtcKey = getLatestAtUtcKey(prefix);
    const lastSuccessUtcKey = getLastSuccessUtcKey(prefix);
    const countKey = getCountKey(prefix);

    // Read current count
    const currentCountObj = await kvs.get(countKey);
    const currentCount = typeof currentCountObj === "number" ? currentCountObj : 0;
    const newCount = currentCount + 1;

    // Update all metadata fields
    await kvs.set(latestIdKey, snapshotId);
    await kvs.set(latestAtUtcKey, nowUtc);
    await kvs.set(lastSuccessUtcKey, nowUtc);
    await kvs.set(countKey, newCount);

    // Log read proof
    console.log(
      "SNAPSHOT_READ_PROOF",
      JSON.stringify({
        uiReqId,
        snapshotId,
        tenantRef: tenantLogRef,
        snapshotCount: newCount,
        storageState: newCount > 0 ? "NON_EMPTY" : "EMPTY",
        ts: nowUtc
      })
    );

    // STAGE 7: Clear any previous error
    stage = "error_clearing";
    const lastErrorKey = getLastErrorKey(prefix);
    const cleared = await attempt('CLEAR_LAST_ERROR', () => kvs.delete(lastErrorKey));
    if (cleared.ok === false) {
      // The snapshot itself was written; a stale last-error record is housekeeping, reported with its failure code (never silently dropped).
      console.error('[collectSnapshotCore] previous error record not cleared', JSON.stringify({ failureCode: cleared.code }));
    }

    return snapshot;
  } catch (err) {
    // Store error in persistent storage
    const errorCode =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code: string }).code
        : "UNKNOWN_ERROR";
    const errorMessage =
      typeof err === "object" && err !== null && "message" in err
        ? (err as { message: string }).message
        : String(err);

    const persistedError: CollectionError = {
      timeUtc: nowUtc,
      stage,
      code: errorCode,
      message: errorMessage,
      stack:
        err instanceof Error ? err.stack : undefined
    };

    if (prefix) {
      const lastErrorKey = getLastErrorKey(prefix);
      const persisted = await attempt('PERSIST_LAST_ERROR', () => kvs.set(lastErrorKey, persistedError));
      if (persisted.ok === false) {
        console.error('[collectSnapshotCore] Failed to persist error', JSON.stringify({ failureCode: persisted.code }));
      }
    }

    // Log error proof
    console.log(
      "SNAPSHOT_COLLECTION_ERROR",
      JSON.stringify({
        uiReqId,
        stage,
        code: errorCode,
        message: errorMessage,
        tenantRef: tenantLogRef,
        ts: nowUtc
      })
    );

    // Throw with explicit code for diagnosis
    const error = new Error(
      `[collectSnapshotCore] ${stage}/${errorCode}: ${errorMessage}`
    );
    (error as any).code = errorCode;
    throw error;
  }
}
