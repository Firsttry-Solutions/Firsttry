/**
 * Maintenance the hourly pump runs AFTER its own job upkeep (R67 integration). Scheduled invocations have NO user: nothing here mints an administrator context, no
 * actor is recorded, and the pump only reaches this code when the installation is licensed and an administrator opted in. Every step is idempotent and bounded, and a
 * failing step is reported in the summary (never swallowed) without stopping the others.
 *   A  reconcileDrafts           finish or abandon publication drafts older than the lease window (under the shared ftlock lease fence)
 *   D  expireDueExceptions       append the system EXPIRED record for exceptions past their expiry
 *   D  reevaluateAfterCollection re-evaluate verified outcomes against the latest committed run (regression reopens remediation)
 *   C  advanceDueRecurrences     materialise due next campaign instances (entitlement-gated, no actor)
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock, EntitlementState } from '../../domain/enterprise/sharedContracts';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { parseJobRecord } from '../../domain/enterprise/jobRecord';
import { reconcileDrafts } from '../../services/enterprise/publicationService';
import { createChainPort } from './chainAdapter';
import { acquireLeaseFence } from './leaseFence';
import { expireDueExceptions, reevaluateAfterCollection, type CommittedRunRef } from './decisionMaintenance';
import type { CampaignRecordReader } from './decisionPorts';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import { createLegacyEvidenceReader, type EvidenceReader } from './campaignEvidence';
import { advanceDueRecurrences } from '../../resolvers/enterprise/modules/campaigns';

export interface PumpMaintenancePorts {
  readonly kv: KvStore; readonly clock: Clock; readonly entitlement: EntitlementState;
  readonly governance: GovernanceStore | null; readonly campaigns: CampaignRecordReader | null;
  readonly evidence?: EvidenceReader;
  /** Lease window after which a DRAFT publication is reconciled (default 10 minutes). */
  readonly leaseWindowMs?: number;
}
export type StepResult = { readonly step: string; readonly status: 'DONE' | 'SKIPPED' | 'FAILED'; readonly detail: string };

async function step(name: string, f: () => Promise<string | null>): Promise<StepResult> {
  try { const r = await f(); return r === null ? { step: name, status: 'SKIPPED', detail: 'NOT_APPLICABLE' } : { step: name, status: 'DONE', detail: r }; }
  catch (e) { return { step: name, status: 'FAILED', detail: e instanceof Error ? `${e.name}:${e.message.slice(0, 120)}` : 'UNKNOWN' }; }   // reported in the summary, not swallowed
}

/** Latest COMMITTED publication job of this installation, or null. Bounded listing of the job family. */
export async function latestCommittedRun(kv: KvStore, maxKeys = 200): Promise<CommittedRunRef | null> {
  const prefix = KEY_FAMILIES.JOB_STATE.prefix; let best: CommittedRunRef | null = null; let seen = 0; let cursor: string | null = null;
  do {
    const page = await kv.list(prefix, cursor, 50); cursor = page.nextCursor;
    for (const k of page.keys) {
      if (seen++ >= maxKeys) return best;
      const rec = parseJobRecord(await kv.get(k), k.slice(prefix.length));
      if (!rec || rec.job.state !== 'COMMITTED' || !/^\d{6,20}$/.test(rec.snapshotId)) continue;
      if (best === null || rec.job.createdAtUtc > best.createdAtUtc) best = { runId: rec.runId, snapshotId: rec.snapshotId, createdAtUtc: rec.job.createdAtUtc, collectionContext: 'SCHEDULED_APP' };
    }
  } while (cursor);
  return best;
}

export async function runPumpMaintenance(p: PumpMaintenancePorts): Promise<StepResult[]> {
  const out: StepResult[] = [];
  out.push(await step('A.reconcileDrafts', async () => {
    const lease = await acquireLeaseFence('pump-reconcile', p.clock);
    if (!lease.acquired) return null;
    try { const r = await reconcileDrafts({ kv: p.kv, fence: lease.fence, chain: createChainPort({ clock: p.clock }), clock: p.clock }, { leaseWindowMs: p.leaseWindowMs ?? 600_000 }); return `scanned=${r.scanned} finished=${r.finished} abandoned=${r.abandoned}`; }
    finally { await lease.release(); }
  }));
  if (p.governance && p.campaigns) {
    const rt = { kv: p.kv, clock: p.clock, governance: p.governance, campaigns: p.campaigns };
    out.push(await step('D.expireDueExceptions', async () => { const r = await expireDueExceptions(rt, p.clock.nowMs()); return `scanned=${r.scanned} applied=${r.applied.length}`; }));
    out.push(await step('D.reevaluateAfterCollection', async () => {
      const run = await latestCommittedRun(p.kv); if (run === null) return null;
      const r = await reevaluateAfterCollection(rt, run); return `scanned=${r.scanned} applied=${r.applied.length} triggers=${r.triggers.length}`;
    }));
  } else out.push({ step: 'D.maintenance', status: 'SKIPPED', detail: 'GOVERNANCE_OR_CAMPAIGN_PORT_ABSENT' });
  out.push(await step('C.advanceDueRecurrences', async () => { const r = await advanceDueRecurrences({ kv: p.kv, clock: p.clock, evidence: p.evidence ?? createLegacyEvidenceReader(p.kv), entitlement: p.entitlement }); return `${r.status} created=${r.created.length}`; }));
  return out;
}
