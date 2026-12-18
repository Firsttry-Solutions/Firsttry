/**
 * PHASE 6 v2: DAILY SNAPSHOT HANDLER
 * 
 * Scheduled function that runs daily (via Forge scheduledTrigger).
 * 
 * Principles:
 * - Idempotent (same input always produces same output)
 * - Atomic (all-or-nothing: either snapshot succeeds or fails cleanly)
 * - Tenant-isolated (all keys prefixed by tenant_id)
 * - Deterministic (same Jira state → same hash)
 * - READ-ONLY Jira access (no write endpoints)
 */

import { scheduled } from '@forge/api';
import {
  SnapshotRunStorage,
  SnapshotStorage,
  RetentionEnforcer,
} from '../phase6/snapshot_storage';
import { SnapshotCapturer } from '../phase6/snapshot_capture';
import {
  getIdempotencyKey,
} from '../phase6/constants';
import { errorFields } from '../shared/safeLog';

/**
 * Core handler logic (extracted to prevent top-level side effects)
 */
export type SnapshotLogicResult = { skipped?: 'ALREADY_RAN'; idempotencyCheck?: 'IDEMPOTENCY_CHECK_UNAVAILABLE'; idempotencyCode?: string };
async function dailySnapshotLogic(tenantId: string, cloudId: string): Promise<SnapshotLogicResult> {
  try {
    // Idempotency: use window start date
    const windowStart = new Date();
    windowStart.setHours(0, 0, 0, 0);
    const windowStartISO = windowStart.toISOString().split('T')[0];
    const idempotencyKey = getIdempotencyKey(tenantId, 'daily', windowStartISO);

    // Check if already ran today
    const runStorage = new SnapshotRunStorage(tenantId, cloudId);
    const existingRuns = await runStorage.listRuns(
      { snapshot_type: 'daily' },
      0,
      100
    );

    // A listing that failed cannot show whether the run exists: record IDEMPOTENCY_CHECK_UNAVAILABLE and run anyway (capturing the evidence beats silently missing it; a duplicate is keyed and harmless).
    const idempotencyUnavailable = typeof existingRuns.list_error === 'string';
    const alreadyRan = !idempotencyUnavailable && existingRuns.items.some(run =>
      run.scheduled_for.startsWith(windowStartISO)
    );

    if (alreadyRan) {
      console.log(`Daily snapshot already ran for ${idempotencyKey}, skipping`);
      return { skipped: 'ALREADY_RAN' };
    }
    if (idempotencyUnavailable) console.warn(`[snapshot_daily] IDEMPOTENCY_CHECK_UNAVAILABLE code=${existingRuns.list_error}; running`);

    // Capture snapshot
    const capturer = new SnapshotCapturer(tenantId, cloudId, 'daily');
    const startedAtISO = new Date().toISOString(); // capture() takes explicit ISO timestamps (clock-injection contract); wall clock here is non-canonical run metadata
    const { run, snapshot } = await capturer.capture(startedAtISO, startedAtISO, startedAtISO, new Date().toISOString());

    // Save run record
    await runStorage.createRun(run);

    // Save snapshot if successful
    if (snapshot) {
      const snapshotStorage = new SnapshotStorage(tenantId, cloudId);
      await snapshotStorage.createSnapshot(snapshot);

      // Enforce retention
      const enforcer = new RetentionEnforcer(tenantId, cloudId);
      const { deleted_count, reason } = await enforcer.enforceRetention('daily');
      if (deleted_count > 0) {
        console.log(`Retention enforcement: ${reason}`);
      }
    }

    console.log(`Daily snapshot completed: ${run.run_id}, status=${run.status}`);
    return idempotencyUnavailable ? { idempotencyCheck: 'IDEMPOTENCY_CHECK_UNAVAILABLE', idempotencyCode: existingRuns.list_error } : {};
  } catch (error) {
    console.error('Daily snapshot handler error:', errorFields(error));
    throw error;
  }
}

/**
 * Register the scheduled event handler (safe initialization)
 * Called during app startup to set up the event listener
 */
export function registerScheduledHandler(): void {
  if (!scheduled || !scheduled.on) {
    console.warn('[snapshot_daily] scheduled.on not available during init; skipping registration');
    return;
  }
  
  scheduled.on('phase6:daily', async (request) => {
    const { tenantId, cloudId } = request.payload;
    await dailySnapshotLogic(tenantId, cloudId);
  });
}

/**
 * Exported handler for Forge manifest compatibility
 */
export async function handle(event: any, context: any) {
  const { cloudId } = context;
  const tenantId = cloudId; // Forge uses cloudId as tenant identifier

  try {
    const r = await dailySnapshotLogic(tenantId, cloudId);
    return { statusCode: 200, body: 'Daily snapshot completed', ...r };
  } catch (error) {
    console.error('Daily snapshot handler error:', errorFields(error));
    return { statusCode: 500, body: `Error: ${error}` };
  }
}
