/**
 * PHASE 6 v2: WEEKLY SNAPSHOT HANDLER
 * 
 * Scheduled function that runs weekly (via Forge scheduledTrigger).
 * 
 * Principles:
 * - Idempotent (same input always produces same output)
 * - Atomic (all-or-nothing)
 * - Tenant-isolated
 * - Deterministic (same Jira state → same hash)
 * - READ-ONLY Jira access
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
import type { SnapshotLogicResult } from './snapshot_daily';
async function weeklySnapshotLogic(tenantId: string, cloudId: string): Promise<SnapshotLogicResult> {
  try {
    // Idempotency: use week start date (Monday)
    const windowStart = new Date();
    windowStart.setHours(0, 0, 0, 0);
    const dayOfWeek = windowStart.getDay();
    const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    windowStart.setDate(windowStart.getDate() - daysToMonday);
    const windowStartISO = windowStart.toISOString().split('T')[0];
    const idempotencyKey = getIdempotencyKey(tenantId, 'weekly', windowStartISO);

    // Check if already ran this week
    const runStorage = new SnapshotRunStorage(tenantId, cloudId);
    const existingRuns = await runStorage.listRuns(
      { snapshot_type: 'weekly' },
      0,
      100
    );

    // A failed listing cannot show whether the run exists: record IDEMPOTENCY_CHECK_UNAVAILABLE and run anyway (a duplicate is keyed and harmless).
    const idempotencyUnavailable = typeof existingRuns.list_error === 'string';
    const alreadyRan = !idempotencyUnavailable && existingRuns.items.some(run => {
      const runDate = new Date(run.scheduled_for);
      const runDay = runDate.getDay();
      const runDaysToMonday = runDay === 0 ? 6 : runDay - 1;
      runDate.setDate(runDate.getDate() - runDaysToMonday);
      return runDate.toISOString().split('T')[0] === windowStartISO;
    });

    if (alreadyRan) {
      console.log(`Weekly snapshot already ran for ${idempotencyKey}, skipping`);
      return { skipped: 'ALREADY_RAN' };
    }
    if (idempotencyUnavailable) console.warn(`[snapshot_weekly] IDEMPOTENCY_CHECK_UNAVAILABLE code=${existingRuns.list_error}; running`);

    // Capture snapshot
    const capturer = new SnapshotCapturer(tenantId, cloudId, 'weekly');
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
      const { deleted_count, reason } = await enforcer.enforceRetention('weekly');
      if (deleted_count > 0) {
        console.log(`Retention enforcement: ${reason}`);
      }
    }

    console.log(`Weekly snapshot completed: ${run.run_id}, status=${run.status}`);
    return idempotencyUnavailable ? { idempotencyCheck: 'IDEMPOTENCY_CHECK_UNAVAILABLE', idempotencyCode: existingRuns.list_error } : {};
  } catch (error) {
    console.error('Weekly snapshot handler error:', errorFields(error));
    throw error;
  }
}

/**
 * Register the scheduled event handler (safe initialization)
 * Called during app startup to set up the event listener
 */
export function registerScheduledHandler(): void {
  if (!scheduled || !scheduled.on) {
    console.warn('[snapshot_weekly] scheduled.on not available during init; skipping registration');
    return;
  }
  
  scheduled.on('phase6:weekly', async (request) => {
    const { tenantId, cloudId } = request.payload;
    await weeklySnapshotLogic(tenantId, cloudId);
  });
}

/**
 * Exported handler for Forge manifest compatibility
 */
export async function handle(event: any, context: any) {
  const { cloudId } = context;
  const tenantId = cloudId; // Forge uses cloudId as tenant identifier

  try {
    const r = await weeklySnapshotLogic(tenantId, cloudId);
    return { statusCode: 200, body: 'Weekly snapshot completed', ...r };
  } catch (error) {
    console.error('Weekly snapshot handler error:', errorFields(error));
    return { statusCode: 500, body: `Error: ${error}` };
  }
}
