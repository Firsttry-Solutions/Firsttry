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

import { kvs } from "@forge/kvs";
import { resolveTenantKey } from "../security/resolveTenantKey";
import { FT_BUILD_SHA } from "../shared/backend_build_meta";
import { FT_BUILD_TIME_UTC } from "../shared/build_meta";
import { errorFields, safeToken, tenantRef } from '../shared/safeLog';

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
  /** present (true) only when the previous collection error could not be cleared after a successful run */
  lastErrorClearFailed?: true;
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
 * Hash tenant key for privacy-safe display
 */
function hashTenantKey(tenantKey: string): string {
  try {
    // Use crypto module (available in Node.js 20.x)
    const crypto = require("crypto");
    return crypto
      .createHash("sha256")
      .update(tenantKey)
      .digest("hex")
      .substring(0, 16);
  } catch (_) {
    // Fallback if crypto fails
    return `hash_${tenantKey.substring(0, 8)}`;
  }
}

/**
 * Storage keys (R77). The earlier layout `t/<hash>/snapshots/...` contains "/", which is outside the Forge key pattern, so every write threw INVALID_KEY and nothing was ever stored.
 * The key is now `ft:collect:v1:<tenant hash>:<kind>[:<encoded id>]`: the tenant hash is lower-case hex (no ":"), the kind is one of a fixed set, and the id is encoded INJECTIVELY
 * (every character outside [A-Za-z0-9._-] becomes `#<2 hex digits>`, and "#" itself is encoded), so two different ids never share a key and no id can imitate another kind.
 * The old `t/...` keys cannot exist on a key-pattern-faithful store; delete-all still lists that prefix optionally (legacyStorageFamilies LEGACY_OPTIONAL_PREFIXES).
 */
export function encodeKeySegment(id: string): string {
  return Array.from(id, (c) => (/[A-Za-z0-9._-]/.test(c) ? c : `#${c.codePointAt(0)!.toString(16).padStart(2, '0')}`)).join('');
}
export const COLLECT_KEY_PREFIX = 'ft:collect:v1:';
export function getStoragePrefix(tenantKeyHash: string): string {
  return `${COLLECT_KEY_PREFIX}${encodeKeySegment(tenantKeyHash)}`;
}
/** The pre-R77 layout (unwritable); kept only so tests and the delete tool can name it. */
export const legacyCollectKey = (tenantKeyHash: string, tail: string): string => `t/${tenantKeyHash}/snapshots/${tail}`;
export const getSnapshotKey = (prefix: string, snapshotId: string): string => `${prefix}:s:${encodeKeySegment(snapshotId)}`;
const getLatestIdKey = (prefix: string): string => `${prefix}:latestId`;
const getLatestAtUtcKey = (prefix: string): string => `${prefix}:latestAtUtc`;
const getLastSuccessUtcKey = (prefix: string): string => `${prefix}:lastSuccessUtc`;
const getCountKey = (prefix: string): string => `${prefix}:count`;
const getLastErrorKey = (prefix: string): string => `${prefix}:lastError`;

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
    prefix = getStoragePrefix(tenantKeyHash);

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
    const snapshotKey = getSnapshotKey(prefix, snapshotId);
    await kvs.set(snapshotKey, snapshot);

    // Log write proof BEFORE verification
    console.log(
      "SNAPSHOT_WRITE_INITIATED",
      JSON.stringify({
        uiReqId: safeToken(uiReqId, 'none'),
        snapshotId: safeToken(snapshotId, 'none'),
        tenantRef: tenantRef(tenantKeyHash),
        buildSha: safeToken(buildSha, 'none'),
        ts: safeToken(nowUtc, 'none')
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
        uiReqId: safeToken(uiReqId, 'none'),
        snapshotId: safeToken(snapshotId, 'none'),
        tenantRef: tenantRef(tenantKeyHash),
        verified: true,
        ts: safeToken(nowUtc, 'none')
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
        uiReqId: safeToken(uiReqId, 'none'),
        snapshotId: safeToken(snapshotId, 'none'),
        tenantRef: tenantRef(tenantKeyHash),
        snapshotCount: newCount,
        storageState: newCount > 0 ? "NON_EMPTY" : "EMPTY",
        ts: safeToken(nowUtc, 'none')
      })
    );

    // STAGE 7: Clear any previous error
    stage = "error_clearing";
    const lastErrorKey = getLastErrorKey(prefix);
    let lastErrorClearFailed = false;
    try {
      await kvs.delete(lastErrorKey);
    } catch (_) {
      lastErrorClearFailed = true;   // the snapshot is stored; a stale previous error may still be shown, and the result says so
    }

    return lastErrorClearFailed ? { ...snapshot, lastErrorClearFailed: true } : snapshot;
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

    let errorPersisted = false;
    if (prefix) {
      const lastErrorKey = getLastErrorKey(prefix);
      try {
        await kvs.set(lastErrorKey, persistedError);
        errorPersisted = true;
      } catch (_) {
        console.error(`[collectSnapshotCore] Failed to persist error: ${errorFields(_).errorClass}`);
      }
    }

    // Log error proof
    console.log(
      "SNAPSHOT_COLLECTION_ERROR",
      JSON.stringify({
        uiReqId: safeToken(uiReqId, 'none'),
        stage: safeToken(stage, 'none'),
        code: safeToken(errorCode, 'none'),
        message: errorFields(err).errorClass,
        tenantRef: tenantRef(tenantKeyHash),
        ts: safeToken(nowUtc, 'none')
      })
    );

    // Throw with explicit code for diagnosis
    const error = new Error(
      `[collectSnapshotCore] ${stage}/${errorCode}: ${errorMessage}`
    );
    (error as any).code = errorCode;
    (error as any).errorPersisted = errorPersisted;   // false: the failure record could not be stored, so the status page cannot show it
    throw error;
  }
}
