/**
 * Maintenance the hourly pump runs AFTER its own job upkeep (R67 integration). Scheduled invocations have NO user: nothing here mints an administrator context, no
 * actor is recorded, and the pump only reaches this code when the installation is licensed and an administrator opted in. Every step is idempotent and bounded, and a
 * failing step is reported in the summary (never swallowed) without stopping the others.
 *   A  reconcileDrafts           finish or abandon publication drafts older than the lease window (under the shared ftlock lease fence)
 *   D  expireDueExceptions       append the system EXPIRED record for exceptions past their expiry
 *   D  reevaluateAfterCollection re-evaluate verified outcomes against the latest committed run (regression reopens remediation)
 *   E  evaluateExceptions        R74: stored committed evidence -> governance-by-exception ledger (SYSTEM_EVALUATE_EXCEPTIONS; paid; PROPOSED, NOT APPROVED)
 *   B  generateBriefings         R74: stored evidence + ledger -> management briefing for the ADMIN audience (SYSTEM_GENERATE_BRIEFINGS; paid; PROPOSED, NOT APPROVED)
 *   H  reconcileRemediationHistory R75: stored remediation link ledgers -> formal history anchoring (SYSTEM_RECONCILE_REMEDIATION_HISTORY; bounded page + cursor; heals divergence, no Jira)
 *   V  recordObservedVerification R75: stored fresh evidence -> MACHINE_OBSERVED VERIFICATION (SYSTEM_RECORD_OBSERVED_VERIFICATION; paid; PROPOSED, NOT APPROVED); after D so a recurrence is handled first
 *   C  advanceDueRecurrences     materialise due next campaign instances (entitlement-gated, no actor)
 * R67 SYSTEM authority: each step requires its OWN system capability (SYSTEM_RECONCILE_DRAFTS, SYSTEM_EXPIRE_EXCEPTIONS, SYSTEM_REEVALUATE, SYSTEM_EVALUATE_EXCEPTIONS, SYSTEM_GENERATE_BRIEFINGS, SYSTEM_RECONCILE_REMEDIATION_HISTORY, SYSTEM_ADVANCE_RECURRENCE) from a sealed
 * SystemContext issued for this invocation (no user, no asUser, no administrator check, no human capability); a step without it is reported FAILED and does not run.
 */
import { policySummary } from '../../domain/enterprise/verificationPolicy/text';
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
import { reconcileHistoryStep } from './historyPumpStep';
import { priorityIndexBackfillStep, memoizeCampaignListing } from './priorityIndexBackfillStep';
import { autoVerificationStep, readHumanVerificationList } from './autoVerificationStep';
import { evaluateExceptionsStep, generateBriefingsStep, type StepBody, type GovernanceStepPorts } from './systemGovernanceSteps';

/** What the maintenance steps ask before they run. `require` returns null when the sealed system context of THIS invocation carries the capability, else the denial reason. */
export interface SystemAuthority { require(capability: SystemCapability): string | null }
/** Issue the per-invocation SystemContext (all system capabilities of the scheduled worker) and bind a verifier to the same invocation; every `require` re-verifies seal, tenant, invocation and lifetime. */
export function createSystemAuthority(i: { sealer: AuthSealer; tenantId: string | null; invocationId: string; clock: Clock; /** Narrower grant (default: all system capabilities of the scheduled worker). */ capabilities?: readonly SystemCapability[] }): SystemAuthority {
  if (i.tenantId === null) return { require: () => 'TENANT_MISMATCH' };
  const ctx = issueSystemContext({ tenantId: i.tenantId, invocationId: i.invocationId, capabilities: [...(i.capabilities ?? SYSTEM_CAPABILITIES)], issuedAtMs: i.clock.nowMs() }, i.sealer);
  const verifier: AuthVerifier = { sealer: i.sealer, tenantId: i.tenantId, invocationId: i.invocationId };
  return { require: (cap) => { const r = authorizeSystem(ctx, cap, verifier, i.clock.nowMs()); return r.allow ? null : (r as { reason: string }).reason; } };
}

export interface PumpMaintenancePorts {
  readonly kv: KvStore; readonly clock: Clock; readonly entitlement: EntitlementState; readonly system: SystemAuthority;
  readonly governance: GovernanceStore | null; readonly campaigns: CampaignRecordReader | null;
  readonly evidence?: EvidenceReader;
  /** R76 B: the privacy maintenance step (resume of an interrupted identity erasure; default-off reporting). Absent: the step is not run. */
  readonly privacy?: () => Promise<StepBody>;
  /** R75 optional policy / corrective-link ports of the machine-observed verification step (defaults: product defaults, no link ledger). */
  readonly verificationPolicy?: () => Promise<import('../../domain/enterprise/decisions').DecisionConfig | null>;
  readonly hasCorrectiveLink?: (reviewItemId: string) => Promise<boolean>;
  /** R74 optional per-feature monitoring opt-in (absent: the administrator's pump opt-in). */
  readonly monitoringOptIn?: () => Promise<boolean>;
  /** R74 replaceable evidence descriptor of a committed run (tests; default is the stored committed run). */
  readonly describeRun?: GovernanceStepPorts['describeRun'];
  /** Lease window after which a DRAFT publication is reconciled (default 10 minutes). */
  readonly leaseWindowMs?: number;
  /** R76c: asked before the priority-index backfill reads or writes anything and again before every write (absent: the step is skipped, fail closed). */
  readonly deletionInProgress?: () => Promise<boolean>;
}
export type StepResult = { readonly step: string; readonly status: 'DONE' | 'SKIPPED' | 'FAILED'; readonly detail: string };

/**
 * R76 tier registry (owner decision: internal INTEGRITY and PRIVACY-RECOVERY operations run on the FREE FLOOR; premium steps stop at licence lapse). One row per pump step: the system capability it
 * requires and its tier. FREE_FLOOR steps never read the entitlement; PAID steps are SKIPPED `LICENCE_NOT_ACTIVE` unless the state handed over is LICENSED or TRIAL (a lapse, or UNKNOWN, stops them
 * BEFORE they read or write anything). The pump reaches this code on a lapse too (scheduleRuntime runs maintenance on the UNLICENSED outcome) so the free floor continues.
 */
export type PumpStepTier = 'FREE_FLOOR' | 'PAID';
export const PUMP_STEP_TIERS = Object.freeze({
  'A.reconcileDrafts': Object.freeze({ capability: 'SYSTEM_RECONCILE_DRAFTS', tier: 'FREE_FLOOR' }),                       // finish/abandon interrupted publication drafts of existing evidence
  'D.expireDueExceptions': Object.freeze({ capability: 'SYSTEM_EXPIRE_EXCEPTIONS', tier: 'FREE_FLOOR' }),                 // an expired exception must stop suppressing: consistency of existing records
  'D.reevaluateAfterCollection': Object.freeze({ capability: 'SYSTEM_REEVALUATE', tier: 'PAID' }),                          // evaluation of verified outcomes against new evidence
  'H.reconcileRemediationHistory': Object.freeze({ capability: 'SYSTEM_RECONCILE_REMEDIATION_HISTORY', tier: 'FREE_FLOOR' }), // integrity healing of existing history, no Jira, no new judgement
  'P.privacyMaintenance': Object.freeze({ capability: 'SYSTEM_PRIVACY_MAINTENANCE', tier: 'FREE_FLOOR' }),                 // R76 B: resume an interrupted identity erasure; default-off reporting poll. Never licence-gated
  'P.backfillPriorityIndex': Object.freeze({ capability: 'SYSTEM_BACKFILL_PRIORITY_INDEX', tier: 'FREE_FLOOR' }),           // R76c: derives a cache of ordering facts from existing item records only: no Jira, no collection
  'V.recordObservedVerification': Object.freeze({ capability: 'SYSTEM_RECORD_OBSERVED_VERIFICATION', tier: 'PAID' }),
  'E.evaluateExceptions': Object.freeze({ capability: 'SYSTEM_EVALUATE_EXCEPTIONS', tier: 'PAID' }),
  'B.generateBriefings': Object.freeze({ capability: 'SYSTEM_GENERATE_BRIEFINGS', tier: 'PAID' }),
  'C.advanceDueRecurrences': Object.freeze({ capability: 'SYSTEM_ADVANCE_RECURRENCE', tier: 'PAID' }),
} as const satisfies Record<string, { capability: SystemCapability; tier: PumpStepTier }>);
type PumpStepName = keyof typeof PUMP_STEP_TIERS;
const paidAllowed = (e: EntitlementState): boolean => e === 'LICENSED' || e === 'TRIAL';

async function step(name: PumpStepName, p: { system: SystemAuthority; entitlement: EntitlementState }, f: () => Promise<StepBody>): Promise<StepResult> {
  const { capability, tier } = PUMP_STEP_TIERS[name];
  const denied = p.system.require(capability);
  if (denied !== null) return { step: name, status: 'FAILED', detail: `SYSTEM_AUTHORITY_DENIED:${denied}` };
  if (tier === 'PAID' && !paidAllowed(p.entitlement)) return { step: name, status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' };   // paid step after a lapse: nothing read, nothing written
  try { const r = await f(); return r === null ? { step: name, status: 'SKIPPED', detail: 'NOT_APPLICABLE' } : typeof r === 'object' ? { step: name, status: 'SKIPPED', detail: r.skip } : { step: name, status: 'DONE', detail: r }; }
  catch (e) { return { step: name, status: 'FAILED', detail: e instanceof Error ? `${e.name}:${e.message.slice(0, 120)}` : 'UNKNOWN' }; }   // reported in the summary, not swallowed
}

/**
 * Latest COMMITTED evidence of this installation, or null: the newest committed SHARDED run (the authoritative layout; its id is the run id) or the newest committed legacy publication job
 * (id `ft:snapshot:governance:<ms>`), whichever was created later. R68: the sharded side was missing, so scheduled re-evaluation (regression) never saw a sharded collection.
 */
export async function latestCommittedRun(kv: KvStore, maxKeys = 200): Promise<CommittedRunRef | null> {
  const { legacy, sharded } = await scanCommittedJobs(kv, maxKeys);
  return pickNewest(kv, legacy, sharded);
}
/** The newest COMMITTED job record (legacy or sharded) WITHOUT the readability probe: the cheap "is there anything new" check of the R74 evaluation step. */
export async function newestCommittedRunHint(kv: KvStore, maxKeys = 200): Promise<{ runId: string; createdAtUtc: string } | null> {
  const { legacy, sharded } = await scanCommittedJobs(kv, maxKeys);
  const s = [...sharded].sort((x, y) => (x.createdAtUtc < y.createdAtUtc ? 1 : x.createdAtUtc > y.createdAtUtc ? -1 : x.runId < y.runId ? 1 : -1))[0];
  if (s === undefined) return legacy === null ? null : { runId: legacy.runId, createdAtUtc: legacy.createdAtUtc };
  return legacy !== null && legacy.createdAtUtc > s.createdAtUtc ? { runId: legacy.runId, createdAtUtc: legacy.createdAtUtc } : s;
}
async function scanCommittedJobs(kv: KvStore, maxKeys: number): Promise<{ legacy: CommittedRunRef | null; sharded: Array<{ runId: string; createdAtUtc: string }> }> {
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
  return { legacy, sharded };
}
async function pickNewest(kv: KvStore, legacy: CommittedRunRef | null, sharded: Array<{ runId: string; createdAtUtc: string }>): Promise<CommittedRunRef | null> {
  sharded.sort((x, y) => (x.createdAtUtc < y.createdAtUtc ? 1 : x.createdAtUtc > y.createdAtUtc ? -1 : x.runId < y.runId ? 1 : -1));
  let newest: CommittedRunRef | null = null;
  for (const c of sharded) {   // newest first until one is readable: a run whose manifests are gone must not hide an older readable one
    const p = await probeCommittedRun(kv, c.runId);
    if (p.status === 'OK') { newest = { runId: p.rec.runId, snapshotId: p.rec.runId, createdAtUtc: p.run.createdAtUtc, collectionContext: p.run.collectionContext as CommittedRunRef['collectionContext'] }; break; }
  }
  if (newest === null) return legacy;
  return legacy !== null && legacy.createdAtUtc > newest.createdAtUtc ? legacy : newest;
}

/**
 * Per-invocation read memo (R74): steps A, D and E all scan the same job family; within ONE pump invocation they share the result. Any write or delete through this wrapper drops the whole memo, values are
 * cloned on every read, a failed read is not memoised, and nothing outlives the invocation (the next pump reads fresh).
 */
export function memoizeReads(kv: KvStore): KvStore {
  const gets = new Map<string, Promise<unknown>>(); const lists = new Map<string, Promise<Awaited<ReturnType<KvStore['list']>>>>();
  const clear = (): void => { gets.clear(); lists.clear(); };
  const once = <T>(m: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => { let q = m.get(key); if (q === undefined) { q = load(); m.set(key, q); q.catch(() => { if (m.get(key) === q) m.delete(key); }); } return q; };
  return {
    get: async (k) => { const v = await once(gets, k, () => kv.get(k)); return v === undefined ? v : structuredClone(v); },
    list: async (prefix, cursor, limit) => { const r = await once(lists, JSON.stringify([prefix, cursor, limit]), () => kv.list(prefix, cursor, limit)); return { keys: [...r.keys], nextCursor: r.nextCursor }; },
    set: async (k, v, o) => { clear(); try { await kv.set(k, v, o); } finally { clear(); } },
    delete: async (k) => { clear(); try { await kv.delete(k); } finally { clear(); } },
  };
}

export async function runPumpMaintenance(p0: PumpMaintenancePorts): Promise<StepResult[]> {
  const p: PumpMaintenancePorts = { ...p0, kv: memoizeReads(p0.kv), campaigns: memoizeCampaignListing(p0.campaigns) };
  const out: StepResult[] = [];
  out.push(await step('A.reconcileDrafts', p, async () => {
    const lease = await acquireLeaseFence('pump-reconcile', p.clock);
    if (!lease.acquired) return null;
    try { const r = await reconcileDrafts({ kv: p.kv, fence: lease.fence, chain: createChainPort({ clock: p.clock }), clock: p.clock }, { leaseWindowMs: p.leaseWindowMs ?? 600_000 }); return `scanned=${r.scanned} finished=${r.finished} abandoned=${r.abandoned}`; }
    finally { await lease.release(); }
  }));
  if (p.privacy) { const priv = p.privacy; out.push(await step('P.privacyMaintenance', p, () => priv())); }   // R76 B: FREE_FLOOR, before every paid step, runs on a lapse
  // order: A, D (exceptions, re-evaluation), H (history anchoring, needs only governance), V (auto verification), E, B, C
  const historyStep = async (): Promise<void> => { if (p.governance) { const g = p.governance; out.push(await step('H.reconcileRemediationHistory', p, () => reconcileHistoryStep({ kv: p.kv, governance: g, clock: p.clock }))); } };
  if (p.governance && p.campaigns) {
    const rt = { kv: p.kv, clock: p.clock, governance: p.governance, campaigns: p.campaigns };
    out.push(await step('D.expireDueExceptions', p, async () => { const r = await expireDueExceptions(rt, p.clock.nowMs()); return `scanned=${r.scanned} applied=${r.applied.length}`; }));
    out.push(await step('D.reevaluateAfterCollection', p, async () => {
      // Idle path: with no campaign there is no review item to re-evaluate, so the job family is not even scanned.
      if ((await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;
      const run = await latestCommittedRun(p.kv); if (run === null) return null;
      const r = await reevaluateAfterCollection(rt, run); return `scanned=${r.scanned} applied=${r.applied.length} triggers=${r.triggers.length}`;
    }));
    await historyStep();
    out.push(await step('P.backfillPriorityIndex', p, () => priorityIndexBackfillStep({ kv: p.kv, clock: p.clock, governance: p.governance!, campaigns: p.campaigns!, ...(p.deletionInProgress ? { deletionInProgress: p.deletionInProgress } : {}) })));
    out.push(await step('V.recordObservedVerification', p, () => autoVerificationStep({ ...rt, entitlement: p.entitlement, latestRun: () => latestCommittedRun(p.kv), ...(p.verificationPolicy ? { policy: p.verificationPolicy } : {}), ...(p.monitoringOptIn ? { monitoringOptIn: p.monitoringOptIn } : {}), ...(p.hasCorrectiveLink ? { hasCorrectiveLink: p.hasCorrectiveLink } : {}) })));
  } else { out.push({ step: 'D.maintenance', status: 'SKIPPED', detail: 'GOVERNANCE_OR_CAMPAIGN_PORT_ABSENT' }); await historyStep(); }
  // R74: independent of D (they need no governance or campaign port): each step has its own capability, gate and failure isolation; E before B so a briefing sees the ledger of the same pump.
  const gp: GovernanceStepPorts = { kv: p.kv, clock: p.clock, entitlement: p.entitlement, latestRun: () => latestCommittedRun(p.kv), newestRunHint: () => newestCommittedRunHint(p.kv), ...(p.monitoringOptIn ? { monitoringOptIn: p.monitoringOptIn } : {}), ...(p.describeRun ? { describeRun: p.describeRun } : {}),
    // R76: the briefing's "awaiting independent verification" section reads the SAME revalidated list as the gadget (stored evidence and ledger only)
    ...(p.governance && p.campaigns ? { humanVerification: humanVerificationReader({ kv: p.kv, clock: p.clock, governance: p.governance, campaigns: p.campaigns, policy: p.verificationPolicy, hasCorrectiveLink: p.hasCorrectiveLink }) } : {}) };
  out.push(await step('E.evaluateExceptions', p, () => evaluateExceptionsStep(gp)));
  out.push(await step('B.generateBriefings', p, () => generateBriefingsStep(gp)));
  out.push(await step('C.advanceDueRecurrences', p, async () => { const r = await advanceDueRecurrences({ kv: p.kv, clock: p.clock, evidence: p.evidence ?? createCompositeEvidenceReader(p.kv), entitlement: p.entitlement }); return `${r.status} created=${r.created.length}`; }));
  return out;
}

/** R76: adapts the revalidated human-verification list to the briefing reader (evidence reference per row; an item without prepared evidence is not a row). */
function humanVerificationReader(i: { kv: KvStore; clock: Clock; governance: GovernanceStore; campaigns: CampaignRecordReader; policy: PumpMaintenancePorts['verificationPolicy']; hasCorrectiveLink: PumpMaintenancePorts['hasCorrectiveLink'] }): NonNullable<GovernanceStepPorts['humanVerification']> {
  return {
    async needed() {
      const r = await readHumanVerificationList({ kv: i.kv, clock: i.clock, governance: i.governance, campaigns: i.campaigns, latestRun: () => latestCommittedRun(i.kv), ...(i.policy ? { policy: i.policy } : {}), ...(i.hasCorrectiveLink ? { hasCorrectiveLink: i.hasCorrectiveLink } : {}) });
      const rows = r.items.filter((x) => x.evidence !== null).map((x) => ({ reviewItemId: x.reviewItemId, projectId: x.projectId, state: x.state, evidence: { recordId: x.evidence!.snapshotId, contentHash: x.evidence!.contentHash }, collectedAtUtc: x.evidence!.collectedAtUtc, independenceRequired: x.requirement.independenceRequired, whyIndependent: x.whyIndependent }));
      const noEvidence = r.items.length - rows.length;
      const eff = i.policy ? await i.policy() : null; const pref = eff?.verificationAttestation?.policyRef;
      return { available: true as const, value: { ...(pref ? { policySummary: policySummary(pref.source, pref.version) } : {}), rows, total: r.total, incomplete: r.incomplete || noEvidence > 0, incompleteReasons: noEvidence > 0 ? [...r.incompleteReasons, 'EVIDENCE_REFERENCE_MISSING'].sort() : r.incompleteReasons } };
    },
  };
}
