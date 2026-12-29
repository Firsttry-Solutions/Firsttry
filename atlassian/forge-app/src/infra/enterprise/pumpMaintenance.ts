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
 *   R  sweepRetention            R76: bounded, fenced retention sweep of expired evidence (SYSTEM_ENFORCE_RETENTION; FREE FLOOR; at most once per day; no Jira)
 * R76 ESSENTIAL versus OPTIONAL: the FREE_FLOOR steps (A, D.expire, H, R) maintain data the installation ALREADY holds and run for every installation, opted in or not, licensed or lapsed, switch on or off.
 * The PAID steps (D.reevaluate, V, E, B, C) create NEW analysis, verification, briefings or campaign instances: they run only when the administrator opted in to scheduled monitoring (flags.scheduleEnabled),
 * the feature's own switch is on (flags.features), and the licence is active. Order: essential steps first, then optional ones (a step deferred by the time budget is promoted first next pump).
 * R67 SYSTEM authority: each step requires its OWN system capability (SYSTEM_RECONCILE_DRAFTS, SYSTEM_EXPIRE_EXCEPTIONS, SYSTEM_REEVALUATE, SYSTEM_EVALUATE_EXCEPTIONS, SYSTEM_GENERATE_BRIEFINGS, SYSTEM_RECONCILE_REMEDIATION_HISTORY, SYSTEM_ADVANCE_RECURRENCE) from a sealed
 * SystemContext issued for this invocation (no user, no asUser, no administrator check, no human capability); a step without it is reported FAILED and does not run.
 */
import { policySummary } from '../../domain/enterprise/verificationPolicy/text';
import { LIST_PAGE_SIZE, type KvStore } from '../../domain/enterprise/kvPort';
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
import { deliverAlertsStep } from './alertingStep';
import { createCampaignReader } from './governanceReaders';
import type { AlertingDeps } from '../../domain/enterprise/alerting/engine';
import { evaluateExceptionsStep, generateBriefingsStep, type StepBody, type GovernanceStepPorts } from './systemGovernanceSteps';
import { DEFAULT_FEATURES, type FeatureSwitches, type FeatureSwitchName } from '../../domain/enterprise/collection/controlFlags';
import { executeRetentionSweep } from './retentionSweep';
import { evaluatePolicyEnforcementStep } from './policyEnforceStep';
import { detectDriftRecommendationsStep } from './opintelDriftStep';
import { monitorRecurrenceStep } from './opintelMonitorStep';
import { SYSTEM_AUDIT_POLICY } from '../../domain/enterprise/auditCoveragePolicy';
import { failureCodeOf, foldStatus, readPumpStatus, writePumpStatus, type PumpStatusRecord } from './pumpStatus';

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
  /** LMR-03: alerting dependencies (secret storage, flag environment, optional egress adapter). Absent: the alert step is not run. */
  readonly alerting?: Omit<AlertingDeps, 'kv' | 'clock'>;
  /** R76 B: the privacy maintenance step (resume of an interrupted identity erasure; default-off reporting). Absent: the step is not run. */
  readonly privacy?: () => Promise<StepBody>;
  /** R77 scheduled protection: the unattended backup tick (src/infra/enterprise/scheduledBackup.ts), supplied only by a wiring that owns its read port, licence evidence and signer. Absent: the step is not run (the shipped shell supplies none). */
  readonly scheduledBackup?: () => Promise<StepBody>;
  /** R76 AUDITLOG: reconciles pending audit intents and trims the audit trail to its retention cap (idempotent, bounded; runs inside the existing H step, no new step; emits no audit events). */
  /** R76 AUDIT3: records the MANDATORY system mutations of the coverage policy (SYSTEM_AUDIT_POLICY). PENDING = applied but not yet durably audited (the step reports it as not complete). Absent: not recorded (direct callers and older harnesses). */
  readonly systemAudit?: (e: { kind: string; operationId: string; count: number }) => Promise<'RECORDED' | 'PENDING'>;
  readonly auditReconcile?: () => Promise<{ appended: number; cleared: number; trimmed: number; pending: number; failed: number }>;
  /** R75 optional policy / corrective-link ports of the machine-observed verification step (defaults: product defaults, no link ledger). */
  readonly verificationPolicy?: () => Promise<import('../../domain/enterprise/decisions').DecisionConfig | null>;
  readonly hasCorrectiveLink?: (reviewItemId: string) => Promise<boolean>;
  /** R74 optional per-feature monitoring opt-in (absent: the administrator's pump opt-in). */
  readonly monitoringOptIn?: () => Promise<boolean>;
  /** R74 replaceable evidence descriptor of a committed run (tests; default is the stored committed run). */
  readonly describeRun?: GovernanceStepPorts['describeRun'];
  /** Lease window after which a DRAFT publication is reconciled (default 10 minutes). */
  readonly leaseWindowMs?: number;
  /**
   * R76: what the administrator allowed for THIS invocation (from the stored flags the pump already read). Absent = opted in with every switch on (direct callers and older harnesses). `optedIn: false`
   * (the installation never opted in to scheduled monitoring, or the collection kill switch is on): only ESSENTIAL (FREE_FLOOR) steps run; every optional step is SKIPPED before it reads anything.
   */
  readonly mode?: { readonly optedIn: boolean; readonly features: FeatureSwitches };
  /** R76: wall-clock budget of the whole maintenance (default 40 s of the 55 s scheduled limit). Optional steps not started inside it are SKIPPED `TIME_BUDGET` and promoted first next pump. */
  readonly stepBudgetMs?: number;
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
  'R.sweepRetention': Object.freeze({ capability: 'SYSTEM_ENFORCE_RETENTION', tier: 'FREE_FLOOR' }),                     // R76: expiry of evidence past the audit period; the platform TTL is primary, this removes what it does not reach
  'A.reconcileDrafts': Object.freeze({ capability: 'SYSTEM_RECONCILE_DRAFTS', tier: 'FREE_FLOOR' }),                       // finish/abandon interrupted publication drafts of existing evidence
  'D.expireDueExceptions': Object.freeze({ capability: 'SYSTEM_EXPIRE_EXCEPTIONS', tier: 'FREE_FLOOR' }),                 // an expired exception must stop suppressing: consistency of existing records
  'D.reevaluateAfterCollection': Object.freeze({ capability: 'SYSTEM_REEVALUATE', tier: 'PAID', feature: 'reevaluation' }),                          // evaluation of verified outcomes against new evidence
  'H.reconcileRemediationHistory': Object.freeze({ capability: 'SYSTEM_RECONCILE_REMEDIATION_HISTORY', tier: 'FREE_FLOOR' }), // integrity healing of existing history, no Jira, no new judgement
  'P.privacyMaintenance': Object.freeze({ capability: 'SYSTEM_PRIVACY_MAINTENANCE', tier: 'FREE_FLOOR' }),                 // R76 B: resume an interrupted identity erasure; default-off reporting poll. Never licence-gated
  'P.backfillPriorityIndex': Object.freeze({ capability: 'SYSTEM_BACKFILL_PRIORITY_INDEX', tier: 'FREE_FLOOR' }),           // R76c: derives a cache of ordering facts from existing item records only: no Jira, no collection
  'V.recordObservedVerification': Object.freeze({ capability: 'SYSTEM_RECORD_OBSERVED_VERIFICATION', tier: 'PAID', feature: 'remediationVerification' }),
  'E.evaluateExceptions': Object.freeze({ capability: 'SYSTEM_EVALUATE_EXCEPTIONS', tier: 'PAID', feature: 'exceptionEvaluation' }),
  'B.generateBriefings': Object.freeze({ capability: 'SYSTEM_GENERATE_BRIEFINGS', tier: 'PAID', feature: 'briefingGeneration' }),
  'N.deliverAlerts': Object.freeze({ capability: 'SYSTEM_DELIVER_ALERTS', tier: 'PAID' }),   // LMR-03: in-product alert inbox harvest + (flag-gated, default OFF) external delivery; no feature switch: the egress flag, the stored destination and the licence are its gates
  'C.advanceDueRecurrences': Object.freeze({ capability: 'SYSTEM_ADVANCE_RECURRENCE', tier: 'PAID', feature: 'campaignRecurrence' }),
  'K.scheduledBackup': Object.freeze({ capability: 'SYSTEM_SCHEDULED_BACKUP', tier: 'PAID' }),   // R77: unattended configuration snapshot under the administrator's standing authorisation; the tick checks flag, environment, authorisation, licence freshness and period itself; no feature switch
} as const satisfies Record<string, { capability: SystemCapability; tier: PumpStepTier; feature?: FeatureSwitchName }>);
/** ESSENTIAL = maintains data the installation already holds (FREE_FLOOR); OPTIONAL = creates new analysis or work (PAID). A PAID step with a `feature` is also gated by that administrator switch. */
export const isEssentialStep = (name: PumpStepName): boolean => PUMP_STEP_TIERS[name].tier === 'FREE_FLOOR';
type PumpStepName = keyof typeof PUMP_STEP_TIERS;
const paidAllowed = (e: EntitlementState): boolean => e === 'LICENSED' || e === 'TRIAL';

async function step(name: PumpStepName, p: { system: SystemAuthority; entitlement: EntitlementState; mode?: PumpMaintenancePorts['mode'] }, f: () => Promise<StepBody>, before?: () => Promise<void>): Promise<StepResult & { code?: string }> {
  const row = PUMP_STEP_TIERS[name] as { capability: SystemCapability; tier: PumpStepTier; feature?: FeatureSwitchName };
  const denied = p.system.require(row.capability);
  if (denied !== null) return { step: name, status: 'FAILED', detail: `SYSTEM_AUTHORITY_DENIED:${denied}`, code: 'SYSTEM_AUTHORITY_DENIED' };
  if (row.tier === 'PAID') {   // optional work: never for an installation that did not opt in, never with its switch off, never after a lapse; nothing read, nothing written
    const mode = p.mode ?? { optedIn: true, features: DEFAULT_FEATURES };
    if (!mode.optedIn) return { step: name, status: 'SKIPPED', detail: 'NOT_OPTED_IN' };
    if (row.feature !== undefined && mode.features[row.feature] !== true) return { step: name, status: 'SKIPPED', detail: `FEATURE_OFF:${row.feature}` };
    if (!paidAllowed(p.entitlement)) return { step: name, status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' };
  }
  try { if (before) await before(); const r = await f(); return r === null ? { step: name, status: 'SKIPPED', detail: 'NOT_APPLICABLE' } : typeof r === 'object' ? { step: name, status: 'SKIPPED', detail: r.skip } : { step: name, status: 'DONE', detail: r }; }
  catch (e) { return { step: name, status: 'FAILED', detail: e instanceof Error ? `${e.name}:${e.message.slice(0, 120)}` : 'UNKNOWN', code: failureCodeOf(e) }; }   // reported in the summary and in the status record, not swallowed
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
  let newest: CommittedRunRef | null = null; const skipped: Array<{ runId: string; reason: string }> = [];
  for (const c of sharded) {   // newest first until one is readable: a run whose manifests are gone must not hide an older readable one
    const p = await probeCommittedRun(kv, c.runId);
    if (p.status === 'OK') { newest = { runId: p.rec.runId, snapshotId: p.rec.runId, createdAtUtc: p.run.createdAtUtc, collectionContext: p.run.collectionContext as CommittedRunRef['collectionContext'], ...(skipped.length > 0 ? { newerRunsSkipped: skipped } : {}) }; break; }
    if (p.status !== 'NO_JOB') skipped.push({ runId: c.runId, reason: p.status });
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

type Planned = { name: PumpStepName; run: () => Promise<StepBody> };
const RETENTION_EVERY_MS = 86_400_000;

/**
 * R76 AUDIT3: a step that reports governance mutations (counts in its detail, per SYSTEM_AUDIT_POLICY) records ONE MANDATORY system event per run. An unrecorded event makes the step FAILED with
 * COMPLETED_AUDIT_PENDING (the mutation is applied; the maintenance outbox completes the record), never DONE. A step that is not MANDATORY, reports no mutation or runs without a port is unchanged.
 */
export async function auditedStepBody(p: Pick<PumpMaintenancePorts, 'systemAudit'>, name: string, startedMs: number, run: () => Promise<StepBody>): Promise<StepBody> {
  const body = await run(); const row = SYSTEM_AUDIT_POLICY.find((r) => r.key === name);
  if (!p.systemAudit || !row || row.cls !== 'MANDATORY' || !row.counter || row.kind === null || typeof body !== 'string') return body;
  const m = row.counter.exec(body); const count = m ? Number(m[1]) : 0; if (!(count > 0)) return body;
  const res = await p.systemAudit({ kind: row.kind, operationId: `sys:${name}:${new Date(startedMs).toISOString()}`, count }).catch(() => 'PENDING' as const);
  if (res !== 'RECORDED') throw Object.assign(new Error(`COMPLETED_AUDIT_PENDING:${body}`), { code: 'COMPLETED_AUDIT_PENDING' });
  return body;
}

export async function runPumpMaintenance(p0: PumpMaintenancePorts): Promise<StepResult[]> {
  const p: PumpMaintenancePorts = { ...p0, kv: memoizeReads(p0.kv), campaigns: memoizeCampaignListing(p0.campaigns) };
  const started = p.clock.nowMs(); const budgetMs = p.stepBudgetMs ?? 40_000;
  const out: Array<StepResult & { code?: string }> = [];
  let status: PumpStatusRecord | null = null; const cursors: Record<string, string | null> = {};
  // The status record is read lazily, by the first step that passed its authority and gates: with no established tenant, or for an installation with nothing to run, nothing extra is touched.
  let statusRead = false; const loadStatus = async (): Promise<void> => { if (statusRead) return; statusRead = true; try { status = await readPumpStatus(p.kv); } catch (e) { out.push({ step: 'S.pumpStatus', status: 'FAILED', detail: `READ:${failureCodeOf(e)}`, code: failureCodeOf(e) }); } };
  const gov = p.governance; const camp = p.campaigns;
  const rt = gov && camp ? { kv: p.kv, clock: p.clock, governance: gov, campaigns: camp } : null;

  // ---- ESSENTIAL (FREE_FLOOR): maintain what the installation already holds; run whatever the opt-in, switches or licence say --------------------------------------------------------------
  const essential: Planned[] = [
    { name: 'A.reconcileDrafts', run: async () => {
      // Idle probe: no job record at all = nothing to reconcile, no lease taken. The scan is paged: the next-page cursor is PERSISTED (status record) so a draft behind many committed runs is reached, not re-skipped every pump.
      const from = status?.steps['A.reconcileDrafts']?.cursor ?? null;
      const jobPrefix = KEY_FAMILIES.JOB_STATE.prefix; const page0 = await p.kv.list(jobPrefix, from, LIST_PAGE_SIZE);   // same page the reconciliation reads: the per-invocation memo serves it once
      if (from === null && page0.keys.length === 0) { cursors['A.reconcileDrafts'] = null; return null; }
      // R76d: nothing to reconcile (every record of the page is a readable COMMITTED job) = no lease acquire/release (2 writes every hour before); any other state takes the lease and reconciles as before
      let allCommitted = true; for (const k of page0.keys) { const rec = parseJobRecord(await p.kv.get(k), k.slice(jobPrefix.length)); if (!rec || rec.job.state !== 'COMMITTED') { allCommitted = false; break; } }
      if (allCommitted) { cursors['A.reconcileDrafts'] = page0.nextCursor ?? null; return `scanned=${page0.keys.length} finished=0 abandoned=0`; }
      const lease = await acquireLeaseFence('pump-reconcile', p.clock);
      if (!lease.acquired) return { skip: 'LEASE_HELD' };
      try {
        const r = await reconcileDrafts({ kv: p.kv, fence: lease.fence, chain: createChainPort({ clock: p.clock }), clock: p.clock }, { leaseWindowMs: p.leaseWindowMs ?? 600_000, maxJobs: LIST_PAGE_SIZE,   // one listing page per pump (the resume cursor of reconcileDrafts is page-aligned)
           ...(from !== null ? { cursor: from } : {}) });
        cursors['A.reconcileDrafts'] = r.stoppedBy === 'DONE' ? null : r.nextCursor;
        if (r.stoppedBy === 'RATE_LIMITED') throw Object.assign(new Error('RATE_LIMITED'), { code: 'RATE_LIMITED' });
        return `scanned=${r.scanned} finished=${r.finished} abandoned=${r.abandoned}${r.stoppedBy === 'BUDGET' ? ' more=true' : ''}`;
      } finally { await lease.release(); }
    } },
    ...(rt ? [{ name: 'D.expireDueExceptions' as const, run: async () => { const r = await expireDueExceptions(rt, p.clock.nowMs()); return `scanned=${r.scanned} applied=${r.applied.length}`; } }] : []),
    ...(gov || p.auditReconcile ? [{ name: 'H.reconcileRemediationHistory' as const, run: async (): Promise<StepBody> => {
      let history: StepBody = null, historyError: unknown = null;
      if (gov) { try { history = await reconcileHistoryStep({ kv: p.kv, governance: gov, clock: p.clock }); } catch (e) { historyError = e; } }
      let auditDetail: string | null = null;
      if (p.auditReconcile) { const a = await p.auditReconcile(); if (a.appended + a.cleared + a.trimmed + a.pending + a.failed > 0) auditDetail = `audit appended=${a.appended} cleared=${a.cleared} trimmed=${a.trimmed} pending=${a.pending}`; if (a.failed > 0 && historyError === null) throw new Error(`AUDIT_RECONCILE_FAILED:${a.failed}`); }
      if (historyError !== null) throw historyError;
      const h = typeof history === 'string' ? history : null;
      return h && auditDetail ? `${h} ${auditDetail}` : h ?? auditDetail;
    } }] : []),   // R75 history + R76 audit-trail reconciliation (FREE_FLOOR integrity healing of stored data)
    { name: 'R.sweepRetention', run: async () => {
      // At most once a day (the platform TTL is primary): the due time is the last success in the status record, so an idle installation reads nothing else.
      const last = status?.steps['R.sweepRetention']?.lastSuccessAtUtc; if (last && p.clock.nowMs() - Date.parse(last) < RETENTION_EVERY_MS) return { skip: 'NOT_DUE' };
      const lease = await acquireLeaseFence('pump-retention', p.clock); if (!lease.acquired) return { skip: 'LEASE_HELD' };
      try {
        const r = await executeRetentionSweep(p.kv, { fence: lease.fence, clock: p.clock }, {}, { maxKeys: 200 });
        if (r.status === 'RATE_LIMITED') throw Object.assign(new Error('RATE_LIMITED'), { code: 'RATE_LIMITED' });
        if (r.status === 'REFUSED') { if (r.code === 'DELETION_IN_PROGRESS') return { skip: 'DELETION_IN_PROGRESS' }; throw new Error(`RETENTION_REFUSED:${r.code}`); }
        return `deleted=${r.deleted} complete=${r.complete}`;
      } finally { await lease.release(); }
    } },
    ...(p.privacy ? [{ name: 'P.privacyMaintenance' as const, run: () => p.privacy!() }] : []),   // R76 B: FREE_FLOOR resume of an interrupted identity erasure; before every paid step, runs on a lapse
    ...(rt ? [{ name: 'P.backfillPriorityIndex' as const, run: () => priorityIndexBackfillStep({ kv: p.kv, clock: p.clock, governance: rt.governance, campaigns: rt.campaigns, ...(p.deletionInProgress ? { deletionInProgress: p.deletionInProgress } : {}) }) }] : []),   // R76c: FREE_FLOOR derived-cache maintenance from existing item records
  ];
  // ---- OPTIONAL (PAID): new analysis / verification / briefings / campaign instances; opt-in + switch + licence gated in step() -----------------------------------------------------------------
  const optional: Planned[] = [
    ...(rt ? [
      { name: 'D.reevaluateAfterCollection' as const, run: async () => {
        // Idle path: with no campaign there is no review item to re-evaluate, so the job family is not even scanned.
        if ((await rt.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;
        const run = await latestCommittedRun(p.kv); if (run === null) return null;
        const r = await reevaluateAfterCollection(rt, run); return `scanned=${r.scanned} applied=${r.applied.length} triggers=${r.triggers.length}`;
      } },
      { name: 'V.recordObservedVerification' as const, run: () => autoVerificationStep({ ...rt, entitlement: p.entitlement, latestRun: () => latestCommittedRun(p.kv), ...(p.verificationPolicy ? { policy: p.verificationPolicy } : {}), ...(p.monitoringOptIn ? { monitoringOptIn: p.monitoringOptIn } : {}), ...(p.hasCorrectiveLink ? { hasCorrectiveLink: p.hasCorrectiveLink } : {}) }) },
    ] : []),
    // R74: independent of D (they need no governance or campaign port): each step has its own capability, gate and failure isolation; E before B so a briefing sees the ledger of the same pump.
    { name: 'E.evaluateExceptions', run: async (): Promise<StepBody> => {
      const e = await evaluateExceptionsStep(gp());
      if (e !== null && typeof e === 'object' && (e.skip === 'LICENCE_NOT_ACTIVE' || e.skip === 'MONITORING_NOT_OPTED_IN')) return e;   // the gate said stop: nothing else of this feature runs
      // R77 OPINTEL: stored inventory snapshot pair -> typed recommendations (read-only on Jira; same feature switch, same system capability: it is exception evaluation of stored evidence). An error here is reported by the step wrapper, not swallowed.
      const d = await detectDriftRecommendationsStep({ kv: p.kv, clock: p.clock });
      // R77 OPS-JOURNEY 2: recurrence monitoring of verified clean-ups against the newest stored snapshot (idle: one recommendation listing, no write).
      const mo = await monitorRecurrenceStep({ kv: p.kv, clock: p.clock });
      // R77 item 14: administrator-defined enforcement policy -> violation recommendations (detect + propose only; idle writes nothing).
      const pe = await evaluatePolicyEnforcementStep({ kv: p.kv, clock: p.clock, ...(p.describeRun ? { describeRun: p.describeRun } : {}) });
      const parts = [typeof e === 'string' ? e : e === null ? null : `skip:${e.skip}`, typeof d === 'string' ? `drift:${d}` : d === null ? null : `drift-skip:${d.skip}`, typeof mo === 'string' ? `monitor:${mo}` : mo === null ? null : `monitor-skip:${mo.skip}`, typeof pe === 'string' ? `policy:${pe}` : pe === null ? null : `policy-skip:${pe.skip}`].filter((x): x is string => x !== null);
      return parts.length === 0 ? null : typeof e === 'object' && e !== null && typeof d !== 'string' && typeof mo !== 'string' && typeof pe !== 'string' ? e : parts.join(' ');
    } },
    { name: 'B.generateBriefings', run: () => generateBriefingsStep(gp()) },
    ...(p.alerting ? [{ name: 'N.deliverAlerts' as const, run: () => { const hv = gp().humanVerification; return deliverAlertsStep({ kv: p.kv, clock: p.clock, alerting: { ...p.alerting!, kv: p.kv, clock: p.clock }, ...(hv ? { humanVerification: hv } : {}), ...(gov && camp ? { campaigns: createCampaignReader({ governance: gov, campaigns: camp }) } : {}) }); } }] : []),   // LMR-03: after E and B so a new briefing or escalation is alerted in the same pump
    ...(p.scheduledBackup ? [{ name: 'K.scheduledBackup' as const, run: () => p.scheduledBackup!() }] : []),
    { name: 'C.advanceDueRecurrences', run: async () => { const r = await advanceDueRecurrences({ kv: p.kv, clock: p.clock, evidence: p.evidence ?? createCompositeEvidenceReader(p.kv), entitlement: p.entitlement }); return `${r.status} created=${r.created.length}`; } },
  ];
  function gp(): GovernanceStepPorts {
    return { kv: p.kv, clock: p.clock, entitlement: p.entitlement, latestRun: () => latestCommittedRun(p.kv), newestRunHint: () => newestCommittedRunHint(p.kv), ...(p.monitoringOptIn ? { monitoringOptIn: p.monitoringOptIn } : {}), ...(p.describeRun ? { describeRun: p.describeRun } : {}),
      // R76: the briefing's "awaiting independent verification" section reads the SAME revalidated list as the gadget (stored evidence and ledger only)
      ...(gov && camp ? { humanVerification: humanVerificationReader({ kv: p.kv, clock: p.clock, governance: gov, campaigns: camp, policy: p.verificationPolicy, hasCorrectiveLink: p.hasCorrectiveLink }) } : {}) };
  }

  const audited = (s: Planned): (() => Promise<StepBody>) => () => auditedStepBody(p, s.name, started, s.run);
  for (const s of essential) { out.push(await step(s.name, p, audited(s), loadStatus)); if (s.name === 'A.reconcileDrafts' && !rt) out.push({ step: 'D.maintenance', status: 'SKIPPED', detail: 'GOVERNANCE_OR_CAMPAIGN_PORT_ABSENT' }); }
  // Fairness across steps: an optional step that the time budget cut off last pump goes first this pump (registry order inside each group, so D precedes V and E precedes B).
  const deferredBefore = new Set(status?.deferred ?? []); const order = [...optional.filter((s) => deferredBefore.has(s.name)), ...optional.filter((s) => !deferredBefore.has(s.name))];
  const deferred: string[] = [];
  for (const s of order) {
    if ((p.mode?.optedIn ?? true) && p.clock.nowMs() - started > budgetMs) { deferred.push(s.name); out.push({ step: s.name, status: 'SKIPPED', detail: 'TIME_BUDGET' }); continue; }
    out.push(await step(s.name, p, audited(s), loadStatus));
  }
  if (status !== null) {
    try { const { next, changed } = foldStatus(status, out, new Date(p.clock.nowMs()).toISOString(), cursors, deferred); if (changed) await writePumpStatus(p.kv, next); }
    catch (e) { out.push({ step: 'S.pumpStatus', status: 'FAILED', detail: `WRITE:${failureCodeOf(e)}`, code: failureCodeOf(e) }); }   // the visibility record itself failing is reported, never hidden
  }
  return out.map(({ step: st, status: sx, detail }) => ({ step: st, status: sx, detail }));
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
