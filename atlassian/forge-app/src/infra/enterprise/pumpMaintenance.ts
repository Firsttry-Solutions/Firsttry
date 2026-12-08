/**
 * Maintenance the hourly pump runs AFTER its own job upkeep (R67 integration). Scheduled invocations have NO user: nothing here mints an administrator context, no
 * actor is recorded, and the pump only reaches this code when the installation is licensed and an administrator opted in. Every step is idempotent and bounded, and a
 * failing step is reported in the summary (never swallowed) without stopping the others.
 *   A  reconcileDrafts           finish or abandon publication drafts older than the lease window (under the shared ftlock lease fence)
 *   D  expireDueExceptions       append the system EXPIRED record for exceptions past their expiry
 *   D  reevaluateAfterCollection re-evaluate verified outcomes against the latest committed run (regression reopens remediation)
 *   C  advanceDueRecurrences     materialise due next campaign instances (entitlement-gated, no actor)
 * R67 SYSTEM authority: each step requires its OWN system capability (SYSTEM_RECONCILE_DRAFTS, SYSTEM_EXPIRE_EXCEPTIONS, SYSTEM_REEVALUATE, SYSTEM_ADVANCE_RECURRENCE) from a sealed
 * SystemContext issued for this invocation (no user, no asUser, no administrator check, no human capability); a step without it is reported FAILED and does not run.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { AuthSealer, AuthVerifier, Clock, EntitlementState, SystemCapability } from '../../domain/enterprise/sharedContracts';
import { SYSTEM_CAPABILITIES } from '../../domain/enterprise/sharedContracts';
import { authorizeSystem, issueSystemContext } from '../../domain/enterprise/decisions/authz';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { parseJobRecord } from '../../domain/enterprise/jobRecord';
import { reconcileDrafts } from '../../services/enterprise/publicationService';
import { createChainPort } from './chainAdapter';
import { acquireLeaseFence } from './leaseFence';
import { expireDueExceptions, reevaluateAfterCollection, type CommittedRunRef } from './decisionMaintenance';
import type { CampaignRecordReader } from './decisionPorts';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import { probeCommittedRun } from './reportingReaders';
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { createCompositeEvidenceReader, type EvidenceReader } from './campaignEvidence';
import { advanceDueRecurrences } from '../../resolvers/enterprise/modules/campaigns';

/** What the maintenance steps ask before they run. `require` returns null when the sealed system context of THIS invocation carries the capability, else the denial reason. */
export interface SystemAuthority { require(capability: SystemCapability): string | null }
/** Issue the per-invocation SystemContext (all system capabilities of the scheduled worker) and bind a verifier to the same invocation; every `require` re-verifies seal, tenant, invocation and lifetime. */
export function createSystemAuthority(i: { sealer: AuthSealer; tenantId: string | null; invocationId: string; clock: Clock }): SystemAuthority {
  if (i.tenantId === null) return { require: () => 'TENANT_MISMATCH' };
  const ctx = issueSystemContext({ tenantId: i.tenantId, invocationId: i.invocationId, capabilities: [...SYSTEM_CAPABILITIES], issuedAtMs: i.clock.nowMs() }, i.sealer);
  const verifier: AuthVerifier = { sealer: i.sealer, tenantId: i.tenantId, invocationId: i.invocationId };
  return { require: (cap) => { const r = authorizeSystem(ctx, cap, verifier, i.clock.nowMs()); return r.allow ? null : (r as { reason: string }).reason; } };
}

export interface PumpMaintenancePorts {
  readonly kv: KvStore; readonly clock: Clock; readonly entitlement: EntitlementState; readonly system: SystemAuthority;
  readonly governance: GovernanceStore | null; readonly campaigns: CampaignRecordReader | null;
  readonly evidence?: EvidenceReader;
  /** Lease window after which a DRAFT publication is reconciled (default 10 minutes). */
  readonly leaseWindowMs?: number;
}
export type StepResult = { readonly step: string; readonly status: 'DONE' | 'SKIPPED' | 'FAILED'; readonly detail: string };

async function step(name: string, system: SystemAuthority, capability: SystemCapability, f: () => Promise<string | null>): Promise<StepResult> {
  const denied = system.require(capability);
  if (denied !== null) return { step: name, status: 'FAILED', detail: `SYSTEM_AUTHORITY_DENIED:${denied}` };
  try { const r = await f(); return r === null ? { step: name, status: 'SKIPPED', detail: 'NOT_APPLICABLE' } : { step: name, status: 'DONE', detail: r }; }
  catch (e) { return { step: name, status: 'FAILED', detail: e instanceof Error ? `${e.name}:${e.message.slice(0, 120)}` : 'UNKNOWN' }; }   // reported in the summary, not swallowed
}

/**
 * Latest COMMITTED evidence of this installation, or null: the newest committed SHARDED run (the authoritative layout; its id is the run id) or the newest committed legacy publication job
 * (id `ft:snapshot:governance:<ms>`), whichever was created later. R68: the sharded side was missing, so scheduled re-evaluation (regression) never saw a sharded collection.
 */
export async function latestCommittedRun(kv: KvStore, maxKeys = 200): Promise<CommittedRunRef | null> {
  // ONE scan of the job family: the job records are read once; the newest legacy job and the newest sharded runs are chosen from them, and sharded runs are probed newest first and only until one is readable.
  const prefix = KEY_FAMILIES.JOB_STATE.prefix; let legacy: CommittedRunRef | null = null; const sharded: Array<{ runId: string; createdAtUtc: string }> = []; let seen = 0; let cursor: string | null = null;
  scan: do {
    const page = await kv.list(prefix, cursor, 50); cursor = page.nextCursor;
    for (const k of page.keys) {
      if (seen++ >= maxKeys) break scan;
      const rec = parseJobRecord(await kv.get(k), k.slice(prefix.length));
      if (!rec || rec.job.state !== 'COMMITTED') continue;
      if (/^\d{6,20}$/.test(rec.snapshotId)) { if (legacy === null || rec.job.createdAtUtc > legacy.createdAtUtc) legacy = { runId: rec.runId, snapshotId: `ft:snapshot:governance:${rec.snapshotId}`, createdAtUtc: rec.job.createdAtUtc, collectionContext: 'SCHEDULED_APP' }; }
      else sharded.push({ runId: rec.runId, createdAtUtc: rec.job.createdAtUtc });
    }
  } while (cursor);
  sharded.sort((x, y) => (x.createdAtUtc < y.createdAtUtc ? 1 : x.createdAtUtc > y.createdAtUtc ? -1 : x.runId < y.runId ? 1 : -1));
  let newest: CommittedRunRef | null = null;
  for (const c of sharded) {   // newest first until one is readable: a run whose manifests are gone must not hide an older readable one
    const p = await probeCommittedRun(kv, c.runId);
    if (p.status === 'OK') { newest = { runId: p.rec.runId, snapshotId: p.rec.runId, createdAtUtc: p.run.createdAtUtc, collectionContext: p.run.collectionContext as CommittedRunRef['collectionContext'] }; break; }
  }
  if (newest === null) return legacy;
  return legacy !== null && legacy.createdAtUtc > newest.createdAtUtc ? legacy : newest;
}

export async function runPumpMaintenance(p: PumpMaintenancePorts): Promise<StepResult[]> {
  const out: StepResult[] = [];
  out.push(await step('A.reconcileDrafts', p.system, 'SYSTEM_RECONCILE_DRAFTS', async () => {
    const lease = await acquireLeaseFence('pump-reconcile', p.clock);
    if (!lease.acquired) return null;
    try { const r = await reconcileDrafts({ kv: p.kv, fence: lease.fence, chain: createChainPort({ clock: p.clock }), clock: p.clock }, { leaseWindowMs: p.leaseWindowMs ?? 600_000 }); return `scanned=${r.scanned} finished=${r.finished} abandoned=${r.abandoned} withinLease=${r.withinLease} unreadable=${r.unreadable} refused=${r.refused} stoppedBy=${r.stoppedBy}${r.entries.filter((e) => e.outcome === "REFUSED" || e.outcome === "UNREADABLE" || e.outcome === "RATE_LIMITED").slice(0, 3).map((e) => ` ${e.outcome}:${e.code ?? ""}`).join("")}`; }
    finally { await lease.release(); }
  }));
  if (p.governance && p.campaigns) {
    const rt = { kv: p.kv, clock: p.clock, governance: p.governance, campaigns: p.campaigns };
    out.push(await step('D.expireDueExceptions', p.system, 'SYSTEM_EXPIRE_EXCEPTIONS', async () => { const r = await expireDueExceptions(rt, p.clock.nowMs()); return `scanned=${r.scanned} applied=${r.applied.length}`; }));
    out.push(await step('D.reevaluateAfterCollection', p.system, 'SYSTEM_REEVALUATE', async () => {
      // Idle path: with no campaign there is no review item to re-evaluate, so the job family is not even scanned.
      if ((await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;
      const run = await latestCommittedRun(p.kv); if (run === null) return null;
      const r = await reevaluateAfterCollection(rt, run); return `scanned=${r.scanned} applied=${r.applied.length} triggers=${r.triggers.length}`;
    }));
  } else out.push({ step: 'D.maintenance', status: 'SKIPPED', detail: 'GOVERNANCE_OR_CAMPAIGN_PORT_ABSENT' });
  out.push(await step('C.advanceDueRecurrences', p.system, 'SYSTEM_ADVANCE_RECURRENCE', async () => { const r = await advanceDueRecurrences({ kv: p.kv, clock: p.clock, evidence: p.evidence ?? createCompositeEvidenceReader(p.kv), entitlement: p.entitlement }); return `${r.status} created=${r.created.length}`; }));
  return out;
}
