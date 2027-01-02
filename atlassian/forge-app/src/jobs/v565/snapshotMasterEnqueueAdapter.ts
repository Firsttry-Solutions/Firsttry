/**
 * v5.6.5 Snapshot Master Enqueue Adapter
 *
 * Wired to the existing Phase 6 SnapshotCapturer — the canonical snapshot
 * creation mechanism in this repo (used by createGovernanceSnapshotNow resolver).
 *
 * This adapter:
 * - Persists executionContext, trigger, schemaVersion into the job record
 * - Delegates snapshot capture to SnapshotCapturer (phase6/snapshot_capture)
 * - Saves results via SnapshotStorage / SnapshotRunStorage (phase6/snapshot_storage)
 * - dryRun: verifies wiring is reachable without side-effects
 */
import { safeToken } from '../../shared/safeLog';
import { kvs } from "@forge/kvs";
import { V565_SCHEMA_VERSION, capReason, nowUtcIso } from "../../v565/constants";
import { setJobStatus, setJobMeta } from "./jobStatus";
import { abortIfMasterFailed } from "./workerAbort";
import { SnapshotCapturer } from "../../phase6/snapshot_capture";
import { SnapshotStorage, SnapshotRunStorage } from "../../phase6/snapshot_storage";
import { resolveTenantIdentity } from "../../core/tenant_identity";

type EnqueueArgs = {
  jobId: string;
  executionContext: "APP" | "USER";
  trigger: "SCHEDULED" | "CATCH_UP_APP" | "MANUAL_UI";
  dryRun: boolean;
  /** Optional Forge invocation context for tenant resolution */
  context?: any;
};

const PROBE_KEY = "ft:v565:adapter:probe";

async function probeStorageRoundTrip(): Promise<void> {
  const v = { schemaVersion: V565_SCHEMA_VERSION, t: nowUtcIso() };
  await kvs.set(PROBE_KEY, v);
  const reread = (await kvs.get(PROBE_KEY)) as any;
  if (!reread || reread.schemaVersion !== V565_SCHEMA_VERSION) throw new Error("FT_FAIL_ADAPTER_STORAGE_PROBE");
  await kvs.delete(PROBE_KEY);
}

export async function enqueueSnapshotMaster(args: EnqueueArgs): Promise<void> {
  if (args.dryRun) {
    await probeStorageRoundTrip();
    // Verify SnapshotCapturer is importable (the import at top-of-file already proves this)
    if (typeof SnapshotCapturer !== "function") throw new Error("FT_FAIL_ADAPTER_ENQUEUE_FN_MISSING");
    console.log("FT_PROOF_ADAPTER_DRYRUN_OK_v1 ok=true");
    return;
  }

  try {
    const jobId = args.jobId;

    // Worker abort: bail if master job already marked FAILED
    if (await abortIfMasterFailed(jobId)) return;

    // Persist job meta under separate key (never overwritten by status updates)
    await setJobMeta({
      schemaVersion: V565_SCHEMA_VERSION,
      jobId,
      executionContext: args.executionContext,
      trigger: args.trigger,
      createdAtUtc: nowUtcIso(),
    });

    // Status transitions: NEW → RUNNING (meta is preserved in its own key)
    await setJobStatus(jobId, "NEW");
    await setJobStatus(jobId, "RUNNING");

    // Resolve tenant identity from provided context (scheduled triggers provide installContext)
    // FAIL CLOSED: a scheduled job without a valid installation context must not write evidence under a fabricated tenant.
    const tenantIdentity = args.context ? resolveTenantIdentity(args.context) : null;
    if (!tenantIdentity || !tenantIdentity.tenantKey) {
      throw new Error("FT_TENANT_CONTEXT_MISSING: scheduled snapshot requires a valid installation context");
    }
    const tenantId = tenantIdentity.tenantKey;
    const cloudId = tenantIdentity.cloudId ?? tenantIdentity.tenantKey; // derived from the same context, never fabricated

    // Delegate to the existing Phase 6 SnapshotCapturer — the canonical snapshot mechanism
    const now = nowUtcIso();
    const capturer = new SnapshotCapturer(tenantId, cloudId, "daily");
    const { run, snapshot } = await capturer.capture(now, now, now, now);

    // Persist results via existing storage layer
    const runStorage = new SnapshotRunStorage(tenantId, cloudId);
    await runStorage.createRun(run);

    if (snapshot) {
      const snapshotStorage = new SnapshotStorage(tenantId, cloudId);
      await snapshotStorage.createSnapshot(snapshot);
    }

    // Mark job as DONE
    await setJobStatus(jobId, "DONE");

    console.log("FT_PROOF_ADAPTER_WIRED_v1 ok=true jobId=" + safeToken(jobId, "none") + " snapshotId=" + safeToken(snapshot?.snapshot_id, "none"));
  } catch (e: any) {
    // Mark job as FAILED before re-throwing
    let statusNotWritten = false;
    try { await setJobStatus(args.jobId, "FAILED"); } catch { statusNotWritten = true; }   // best effort, but the caller is told when the job record may still read as running
    throw new Error("FT_FAIL_ADAPTER_ENQUEUE_FAILED" + (statusNotWritten ? " jobStatus=FAILED_NOT_WRITTEN" : "") + " msg=" + capReason(String(e?.message || e)));
  }
}
