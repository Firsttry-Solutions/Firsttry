/**
 * Composition of the collection plane for ONE invocation (R66 integration B). Pure assembly over injected ports: nothing here imports Forge, reads a request, or keeps module-level
 * state, so the scheduled handler, the queue consumer and the tests all build the same graph. Production ports: `collectionForge.ts`; tests: the harness doubles.
 */
import { sha256Hex } from '../../domain/enterprise/canonical';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { ChainPort, KvStore } from '../../domain/enterprise/kvPort';
import { COLLECTION_PLATFORM_LIMITS, COLLECTION_POLICY, type SizeClassName } from '../../domain/enterprise/collection/policy';
import { QuotaGovernor } from '../../domain/enterprise/collection/quotaGovernor';
import { CollectionRunner, type RunReport, type RunnerDeps } from '../../domain/enterprise/collection/runner';
import type { QueueAdapter } from '../../domain/enterprise/collection/queueAdapter';
import type { AdmissionDeps } from '../../domain/enterprise/collection/admission';
import { BatchLatencyEstimator, type BudgetKind } from '../../domain/enterprise/collection/timeBudget';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import { EntityJobStore, type JobEntityPort } from './jobEntityStore';
import type { AppReadableKey, AppReadability } from '../../domain/enterprise/collection/planner';
import { CollectionExecutor, planForContext, type AdminGrantsPort, type AdminProjectPort, type JiraAppPort } from './collectionExecutor';
import type { KeyedRefProvider } from './keyedRefProvider';
import { ForgeQueueAdapter, type QueuePort } from './queue';
import { RunLedger, closeLedgerFor, previousCommittedRunId, type ScheduleDeps } from './scheduleRuntime';
import { evaluateCommittedRun } from './collectionEvaluation';
import { missingEvidence, normaliseLicenceEvidence, platformContextEvidence, type LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import { decideQueuedWork } from '../../domain/enterprise/collection/queuedAuthorisation';
import { checkpointFinished } from '../../domain/enterprise/collection/checkpoint';
import { isTerminalState } from '../../domain/enterprise/collection/jobModel';

/** The evidence of an asynchronous (scheduled or queue) invocation. Attached evidence wins (validated); else a present `licenseRaw` is the platform context; else MISSING. Never FRESH by default. */
export function portsLicenceEvidence(p: Pick<CollectionPorts, 'licenseRaw' | 'licenceEvidence'>): LicenceEvidence {
  if (p.licenceEvidence !== undefined) return normaliseLicenceEvidence(p.licenceEvidence);
  return p.licenseRaw !== undefined ? platformContextEvidence(p.licenseRaw) : missingEvidence('LICENCE_ABSENT_IN_ASYNC_CONTEXT');
}

export interface CollectionPorts {
  readonly kv: KvStore;
  readonly entity: JobEntityPort;
  readonly chain: ChainPort;
  readonly jira: JiraAppPort;
  readonly queue: QueuePort;
  readonly clock: Clock;
  /** Opaque per-installation label (a hash). Never a raw cloud id. */
  readonly tenantSlot: string;
  /** A fresh unpredictable id per invocation (the lease holder). */
  newHolderId(): string;
  sleep(ms: number): Promise<void>;
  /** In [0, 1). */
  random(): number;
  deletionInProgress(): Promise<boolean>;
  readonly licenseRaw?: unknown;
  /** R76f: the licence evidence (value + freshness + provenance) attached by `withLicenceFallback`. Absent: derived by `portsLicenceEvidence` (never FRESH by default). */
  readonly licenceEvidence?: LicenceEvidence;
  readonly licenceAnomalies?: readonly string[];
  readonly adminListing?: AdminProjectPort;
  readonly adminGrants?: AdminGrantsPort;
  /** App-identity grant reads for the scheduled path and the app read access proven for them (hosted evidence only). Absent or empty: the scheduled path never attempts mapping or roles. */
  readonly appGrants?: AdminGrantsPort;
  readonly appReadability?: Partial<Record<AppReadableKey, AppReadability>>;
  /** Harness only: kind of the scheduled job (default SHALLOW). */
  readonly scheduleCollectionKind?: 'SHALLOW' | 'FULL';
  /** R77 TTV (default OFF; deployment flag ENTERPRISE_FIRST_SLICE=ON): administrator collections read cheap decision-bearing datasets first, publish sealed datasets before a quota wait, and resume after the installation's own hourly cap with a shorter jitter. Never applies to the scheduled path. */
  readonly firstSlice?: boolean;
  /** G1: keyed-reference provider for the accounts repeated-page fingerprint. Absent: the accounts dataset fails closed (FINGERPRINT_KEY_UNAVAILABLE). */
  readonly refKeys?: KeyedRefProvider;
  readonly legacyFingerprintPolicy?: 'REFUSE' | 'COMPARE_ONCE';
  emitAudit?(e: AuditEvent): Promise<void>;
  sizeClass?(): SizeClassName;
  /** AUTHORISED TEST only: validated point ceiling above the production cap (testCeiling.ts), or null. Production wiring supplies it only from a non-PRODUCTION environment setting. */
  testPointCeiling?(): number | null;
  /** Test seam only (see ExecutorDeps.kvReadBudgetPerMinute). */
  kvReadBudgetPerMinute?: number;
}

/** Opaque tenant label from the platform-supplied installation identity: a hash, never stored raw. */
export const tenantSlotOf = (installationIdentity: string): string => `t_${sha256Hex(`ft-tenant\n${installationIdentity}`).slice(0, 24)}`;

export function buildCollectionRuntime(p: CollectionPorts, opts: { budgetKind: BudgetKind; contextKind: 'SCHEDULED_APP' | 'ADMIN_INITIATED'; wakeQueue?: QueueAdapter }) {
  const store = new EntityJobStore(p.entity);
  const queue: QueueAdapter = opts.wakeQueue ?? new ForgeQueueAdapter(p.queue);
  const sizeClass = p.sizeClass ?? ((): SizeClassName => 'small');
  const firstSlice = p.firstSlice === true && opts.contextKind === 'ADMIN_INITIATED';
  const flagsOf = async () => { const f = await store.getFlags(); return { collectionEnabled: f.collectionEnabled, scheduleEnabled: f.scheduleEnabled, maxPointsPerHour: f.maxPointsPerHour }; };
  const executor = new CollectionExecutor({ ...(p.kvReadBudgetPerMinute !== undefined ? { kvReadBudgetPerMinute: p.kvReadBudgetPerMinute } : {}), emergencyStop: async () => { const f = await flagsOf(); return !f.collectionEnabled || (opts.contextKind === 'SCHEDULED_APP' && !f.scheduleEnabled) || (await p.deletionInProgress()); }, kv: p.kv, store, clock: p.clock, chain: p.chain, jira: p.jira, adminListing: opts.contextKind === 'ADMIN_INITIATED' ? p.adminListing : undefined, adminGrants: opts.contextKind === 'ADMIN_INITIATED' ? p.adminGrants : undefined, appGrants: opts.contextKind === 'SCHEDULED_APP' ? p.appGrants : undefined, appReadability: opts.contextKind === 'SCHEDULED_APP' ? p.appReadability : undefined, firstSlice: firstSlice, refKeys: p.refKeys, legacyFingerprintPolicy: p.legacyFingerprintPolicy });
  const runnerDeps: RunnerDeps = {
    store, clock: p.clock, queue, executor, holderId: p.newHolderId(), sleep: p.sleep, limits: COLLECTION_PLATFORM_LIMITS, budgetKind: opts.budgetKind, sizeClass,
    flags: flagsOf, deletionInProgress: p.deletionInProgress, emitAudit: p.emitAudit,
    // An administrator invocation has a 15 s soft budget: the default pessimistic first-batch estimate (the 60 s batch cap) would never start a batch. A batch is at most four paged reads.
    ...(opts.budgetKind === 'ADMIN_UI' ? { estimator: new BatchLatencyEstimator(0.3, 4_000) } : {}),
    ...(p.testPointCeiling ? { testPointCeiling: p.testPointCeiling } : {}),
    makeGovernor: (initial, classCap, baselineCap) => {
      // The runner reads flags.maxPointsPerHour (async) before building the governor and passes min(class cap, administrator cap) as classCap.
      return new QuotaGovernor({ clock: p.clock, sleep: p.sleep, random: p.random, installationKey: p.tenantSlot, hourlyPointCap: classCap, ...(baselineCap !== undefined ? { baselineCap } : {}), initialState: initial, ...(firstSlice ? { config: { localCapJitterMaxMs: COLLECTION_POLICY.firstSliceLocalCapJitterMaxMs } } : {}) });
    },
  };
  const runner = new CollectionRunner(runnerDeps);
  const admission = (planKind: 'SCHEDULED_APP' | 'ADMIN_INITIATED'): AdmissionDeps => ({ store, clock: p.clock, tenantSlot: p.tenantSlot, flags: flagsOf, deletionInProgress: p.deletionInProgress, planFor: (c, k) => planForContext(c ?? planKind, k, (c ?? planKind) === 'SCHEDULED_APP' ? p.appReadability : undefined), sizeClass });
  const scheduleDeps = (): ScheduleDeps => ({ store, kv: p.kv, clock: p.clock, queue, limits: COLLECTION_PLATFORM_LIMITS, tenantSlot: p.tenantSlot, licenseRaw: p.licenseRaw, licenceEvidence: portsLicenceEvidence(p), sizeClass, scheduleCollectionKind: p.scheduleCollectionKind, deletionInProgress: p.deletionInProgress, planFor: (c, k) => planForContext(c, k, c === 'SCHEDULED_APP' ? p.appReadability : undefined), emitAudit: p.emitAudit });
  return { store, queue, executor, runner, runnerDeps, admission, scheduleDeps, ports: p };
}
export type CollectionRuntime = ReturnType<typeof buildCollectionRuntime>;

export type ConsumerReport = { readonly report: RunReport | null; readonly dropped: string | null; readonly evaluation: string | null };

/**
 * One queue delivery. A wake for an ADMINISTRATOR-initiated job is dropped without any state change: a queue consumer has no administrator authority, and running it here
 * would label app-context reads as administrator evidence. After a COMMITTED scheduled run: the run ledger slot is closed and policy and drift are evaluated.
 */
export async function handleWakeDelivery(rt: CollectionRuntime, event: unknown): Promise<ConsumerReport> {
  const jobId = event && typeof event === 'object' ? (event as { jobId?: unknown }).jobId : undefined;
  if (typeof jobId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(jobId)) {
    const insp = await rt.store.inspectJob(jobId);
    if (insp.status === 'OK' && insp.job && insp.job.contextKind !== 'SCHEDULED_APP') return { report: null, dropped: 'ADMIN_JOB_NOT_EXECUTABLE_IN_QUEUE', evaluation: null };
  }
  // R76f QUEUE POLICY (queuedAuthorisation.ts): the consumer authorises nothing by itself. A scheduled job continues only under the durable ORIGINAL authorisation the pump minted from FRESH active evidence
  // (same installation, same scope, inside the chain limit and the deadline); an explicit lapse stops continuation; only the commit of already sealed evidence (RECOVERY) survives a lapse. A context that
  // carries no licence is MISSING evidence, never permission. A refusal makes no Jira call and no write; the pump expires the job at its deadline and the free-floor steps reconcile interrupted publications.
  if (typeof jobId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(jobId)) {
    const insp = await rt.store.inspectJob(jobId);
    if (insp.status === 'OK' && insp.job) {
      const j = insp.job;
      const ev = portsLicenceEvidence(rt.ports);
      const assessment = classifyEntitlement(readLicenseSnapshot(ev.raw), rt.ports.clock.nowMs(), ev.status);
      const d = decideQueuedWork({ requested: 'JOB_WAKE', installationSlot: rt.ports.tenantSlot, nowMs: rt.ports.clock.nowMs(), assessment, job: { tenantSlot: j.tenantSlot, trigger: j.trigger, collectionKind: j.collectionKind, authorisation: j.authorisation, chainPushes: j.chainPushes, deadlineAtMs: j.deadlineAtMs, terminal: isTerminalState(j.state), finished: checkpointFinished(j.checkpoint) } });
      if (!d.allowed && d.code !== 'REFUSED_TERMINAL') return { report: null, dropped: d.code, evaluation: null };   // a terminal job's wake is dropped by the runner itself (replay)
    }
  }
  const report = await rt.runner.handleWake(event);
  let evaluation: string | null = null;
  if (report.jobId !== null && (report.outcome === 'COMMITTED' || report.outcome === 'FAILED' || report.outcome === 'ABANDONED' || report.outcome === 'PARTIAL')) {
    const job = await rt.store.getJob(report.jobId);
    if (job !== null && job.contextKind === 'SCHEDULED_APP') {
      const ledger = new RunLedger(rt.ports.kv, rt.ports.clock);
      await closeLedgerFor(ledger, job);
      if (report.outcome === 'COMMITTED') {
        const prev = await previousCommittedRunId(ledger, rt.ports.clock.nowMs(), rt.ports.tenantSlot, job.jobId);
        evaluation = (await evaluateCommittedRun({ kv: rt.ports.kv, clock: rt.ports.clock, runId: job.jobId, previousRunId: prev })).status;
      }
    }
  }
  return { report, dropped: null, evaluation };
}
