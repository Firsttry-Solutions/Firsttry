/**
 * Resolver: getSnapshotDebug
 * 
 * PHASE 2 IMPLEMENTATION:
 * Returns debug/proof panel data showing actual storage state and snapshot metadata.
 * Called after refreshNow to display proof of persistence.
 *
 * Key difference from getStatusSnapshot:
 * - Returns raw storage debug info (not normalized status)
 * - Shows snapshotCount, timestamps, storage state
 * - Used by UI proof panel for marketplace evidence
 * - Logs TENANT_PROOF on entry
 * - Logs SNAPSHOT_READ_PROOF after reading
 *
 * Fail-closed: Returns error object if tenant identity cannot be resolved.
 */

import { resolveTenantKey } from "../security/resolveTenantKey";
import { getStatusSnapshot, listEvidenceSnapshotMeta } from "../status/statusStorage";
import {
  generateTraceIdStable,
  generateTraceIdInstance,
  emitResolverErrorLog,
  classifyError,
  ErrorCode,
} from "./backbone_error_handling";
import { BACKEND_BUILD_SHA } from "../build/backend_build";
import { errorFields, safeLog, tenantRef, safeToken } from '../shared/safeLog';

export interface SnapshotDebugInfo {
  ok: boolean;
  tenantKeyHash?: string;
  snapshotCount?: number;
  lastSnapshotAtUtc?: string;
  lastSnapshotId?: string;
  storageState?: "EMPTY" | "NON_EMPTY";
  lastAttemptAtUtc?: string;
  lastSuccessAtUtc?: string;
  failures7d?: number;
  checksCompletedLifetime?: number;
  error?: { name: string; message: string };
}

export async function getSnapshotDebug_resolver(req: any): Promise<SnapshotDebugInfo> {
  const context = req.context || req;
  const uiReqId = req?.payload?.uiReqId || `debug_${Date.now()}`;
  const backendBuildSha = BACKEND_BUILD_SHA;
  
  let tenantKey: string;
  let tenantKeyHash: string;
  
  try {
    const tenantInfo = resolveTenantKey(context);
    tenantKey = tenantInfo.tenantKey;
    tenantKeyHash = tenantInfo.tenantKeyHash;
    // TENANT_PROOF: log on entry
    console.log("TENANT_PROOF", JSON.stringify({
      resolver: "getSnapshotDebug",
      tenantRef: tenantRef(tenantKeyHash),
      source: safeToken(tenantInfo.source, 'none'),
      ts: new Date().toISOString()
    }));
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const errorCode: ErrorCode = "TENANT_CONTEXT_MISSING";
    const traceIdStable = generateTraceIdStable(errorCode, err, backendBuildSha);
    const traceIdInstance = generateTraceIdInstance(traceIdStable, err);
    
    emitResolverErrorLog(
      traceIdStable,
      traceIdInstance,
      errorCode,
      errorMsg,
      backendBuildSha,
      uiReqId,
      "getSnapshotDebug"
    );
    
    console.error(`[getSnapshotDebug] Tenant key resolution failed: ${errorFields(err).errorClass}`);
    return {
      ok: false,
      error: { name: "NO_TENANT_IDENTITY", message: errorMsg },
    };
  }

  safeLog('info', 'SNAPSHOT_DEBUG_RESOLVING', { resolver: 'getSnapshotDebug', tenantRef: tenantRef(tenantKey) });

  try {
    // Read current status snapshot
    const snapshot = await getStatusSnapshot(tenantKey);

    if (!snapshot) {
      // No snapshot written yet
      console.log("SNAPSHOT_READ_PROOF", JSON.stringify({
        tenantRef: tenantRef(tenantKeyHash),
        snapshotCount: 0,
        storageState: "EMPTY",
        ts: new Date().toISOString()
      }));
      return {
        ok: true,
        tenantKeyHash,
        snapshotCount: 0,
        lastSnapshotAtUtc: null,
        lastSnapshotId: null,
        storageState: "EMPTY",
        lastAttemptAtUtc: null,
        lastSuccessAtUtc: null,
        failures7d: 0,
        checksCompletedLifetime: 0,
      };
    }

    // Extract debug fields from snapshot
    const snapshotCount = snapshot.storage?.snapshotCountRetained ?? 0;
    const lastSnapshotAtUtc = snapshot.storage?.lastSnapshotIso ?? null;
    const lastAttemptAtUtc = snapshot.scheduler?.lastAttemptIso ?? null;
    const lastSuccessAtUtc = snapshot.scheduler?.lastSuccessIso ?? null;
    const failures7d = snapshot.scheduler?.failures7d ?? 0;
    const checksCompletedLifetime = snapshot.checks?.length ?? 0;

    // SNAPSHOT_READ_PROOF: log proof of read
    const storageState = snapshotCount > 0 ? "NON_EMPTY" : "EMPTY";
    console.log("SNAPSHOT_READ_PROOF", JSON.stringify({
      tenantRef: tenantRef(tenantKeyHash),
      snapshotCount,
      storageState: safeToken(storageState, 'none'),
      ts: new Date().toISOString()
    }));

    return {
      ok: true,
      tenantKeyHash,
      snapshotCount,
      lastSnapshotAtUtc: lastSnapshotAtUtc || undefined,
      lastSnapshotId: snapshot.snapshotId,
      storageState,
      lastAttemptAtUtc: lastAttemptAtUtc || undefined,
      lastSuccessAtUtc: lastSuccessAtUtc || undefined,
      failures7d,
      checksCompletedLifetime,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const errorCode: ErrorCode = classifyError(err, "storage");
    const traceIdStable = generateTraceIdStable(errorCode, err, backendBuildSha);
    const traceIdInstance = generateTraceIdInstance(traceIdStable, err);
    
    emitResolverErrorLog(
      traceIdStable,
      traceIdInstance,
      errorCode,
      errorMsg,
      backendBuildSha,
      uiReqId,
      "getSnapshotDebug"
    );
    
    console.error(
      `[getSnapshotDebug] Resolver error:`,
      errorFields(err).errorClass
    );
    return {
      ok: false,
      tenantKeyHash,
      error: {
        name: err instanceof Error ? err.name : "UNKNOWN_ERROR",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/**
 * Hash tenant key for privacy (show hashed value in logs, not raw key)
 */
function hashTenantKey(tenantKey: string): string {
  // Use simple hash for display purposes (not cryptographic)
  let hash = 0;
  for (let i = 0; i < tenantKey.length; i++) {
    const char = tenantKey.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return `hash_${Math.abs(hash).toString(16).substring(0, 8)}`;
}
