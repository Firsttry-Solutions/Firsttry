/**
 * Resolver: refreshNow
 * Called when user clicks "Refresh Now" button.
 *
 * Uses canonical collectSnapshotCore for all snapshot creation.
 * Returns structured result with snapshotId and status.
 * Logs SNAPSHOT_WRITE_PROOF on success.
 */

import { collectSnapshotCore, CollectedSnapshot } from "../status/collectSnapshotCore";
import { failClosed } from '../shared/failClosed';
import {
  generateTraceIdStable,
  generateTraceIdInstance,
  emitResolverErrorLog,
  classifyError,
  ErrorCode,
} from "./backbone_error_handling";
import { BACKEND_BUILD_SHA } from "../build/backend_build";
import { acquireLock, releaseLock } from '../infra/kvlock';
import { attempt } from '../shared/outcome';
import { deletionInProgress, revokeDeletionConfirmation } from './ft_deleteSnapshots_v1';

export interface RefreshNowResult {
  ok: boolean;
  snapshotId?: string;
  generatedAtUtc?: string;
  tenantKeyHash?: string;
  buildSha?: string;
  snapshotCount?: number;
  errorCode?: string;
  errorMessage?: string;
  errorStage?: string;
}

export async function refreshNow_resolver(req: any): Promise<RefreshNowResult> {
  const context = req.context || req;
  const uiReqId = req?.payload?.uiReqId || `refresh_${Date.now()}`;
  const backendBuildSha = BACKEND_BUILD_SHA;

  console.log(
    "REFRESH_NOW_INITIATED",
    JSON.stringify({
      uiReqId,
      ts: new Date().toISOString()
    })
  );

  // Mutual exclusion with stored-evidence deletion (same lease as ft_deleteSnapshots_v1 and ft_runAccessIntelligence_v1, infra/kvlock.ts): a collection cannot run while a
  // deletion step runs, and cannot start while a deletion job is open, so deleted evidence is not re-created halfway through a deletion. A collection that cannot establish
  // the lease is refused rather than run unprotected.
  const lock = await acquireLock('collect');
  if (lock.acquired === false) {
    return lock.reason === 'HELD'
      ? { ok: false, errorCode: 'OPERATION_IN_PROGRESS', errorStage: 'lock', errorMessage: 'A collection or deletion is running. Wait a minute and try again.' }
      : { ok: false, errorCode: 'LOCK_UNAVAILABLE', errorStage: 'lock', errorMessage: 'The collection could not be protected against a concurrent operation. Try again shortly.' };
  }
  try {
    if (await deletionInProgress()) {
      const revoked = await attempt('REVOKE_CONFIRMATION', () => revokeDeletionConfirmation());   // a failure is recorded, not hidden; a stale confirmation is refused by the fingerprint check anyway
      console.log('REFRESH_NOW_REFUSED', JSON.stringify({ uiReqId, reasonCode: 'DELETION_IN_PROGRESS', confirmationRevoked: revoked.ok, revokeFailure: revoked.ok === false ? revoked.code : undefined }));
      return { ok: false, errorCode: 'DELETION_IN_PROGRESS', errorStage: 'lock', errorMessage: 'A stored-evidence deletion is in progress. Finish it before collecting new evidence.' };
    }
    return await collectLocked(context, uiReqId, backendBuildSha);
  } finally {
    await releaseLock(lock.owner);
  }
}

async function collectLocked(context: any, uiReqId: string, backendBuildSha: string): Promise<RefreshNowResult> {
  try {
    // Call canonical collection core
    const snapshot: CollectedSnapshot = await collectSnapshotCore(context, uiReqId);

    console.log(
      "REFRESH_NOW_SUCCESS",
      JSON.stringify({
        uiReqId,
        snapshotId: snapshot.snapshotId,
        buildSha: snapshot.buildSha,
        ts: new Date().toISOString()
      })
    );

    return {
      ok: true,
      snapshotId: snapshot.snapshotId,
      generatedAtUtc: snapshot.generatedAtUtc,
      tenantKeyHash: snapshot.tenantKeyHash,
      buildSha: snapshot.buildSha,
      snapshotCount: 1  // Will be incremented by collectSnapshotCore
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const errorCode: ErrorCode = classifyError(err, "collection");
    const traceIdStable = generateTraceIdStable(errorCode, err, backendBuildSha);
    const traceIdInstance = generateTraceIdInstance(traceIdStable, err);
    
    emitResolverErrorLog(
      traceIdStable,
      traceIdInstance,
      errorCode,
      errorMsg,
      backendBuildSha,
      uiReqId,
      "refreshNow"
    );

    console.error(
      "REFRESH_NOW_ERROR",
      JSON.stringify({
        uiReqId,
        errorCode,
        errorMessage: errorMsg,
        trace_id_stable: traceIdStable,
        trace_id_instance: traceIdInstance,
        ts: new Date().toISOString()
      })
    );

    throw failClosed('FT_RESOLVER_REFRESH_FAILED', `Refresh now failed: ${errorMsg}`, err);
  }
}
