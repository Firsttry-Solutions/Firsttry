/**
 * Read-only status views (contract C2 `getJobStatus`, and the stale-control indicators of requirement S05). Pure derivations: no write, no storage access,
 * never evidence content. Nothing here decides anything a UI could get wrong: the server returns states, counts, ages and reason codes, a UI renders them.
 *  - `toJobStatus`: the job's state, progress per dataset, resume time, points this hour, last error code. No holder id, no fencing token, no lineage.
 *  - `collectionStatusView`: per-dataset coverage state, freshness and age (re-assessed at `nowMs`), the run completeness, the scheduler health with the last
 *    successful collection and the next expected run where supportable, and plain indicators (STALE, CARRIED_FORWARD, NOT_COLLECTED, OVERDUE, FAILING, PARTIAL,
 *    BREAKER_OPEN, BLOCKED_*). An indicator list never contains "OK"-like text for a PARTIAL or stale state.
 */
import type { JobStateName } from '../sharedContracts';
import { COVERAGE_DATASETS } from '../../../resolvers/coverage';
import type { InstallationControl } from './installationControl';
import { isTerminalState, type CollectionKind, type JobRecord } from './jobModel';
import { utcHourKey } from './policy';
import { contributesComplete, runCompleteness, withFreshness, type DatasetCoverageRecord, type StalenessRules } from './planner';
import type { SchedulerHealth } from './scheduling';
import { buildJobGuidance, type JobGuidance } from './jobGuidance';
import { rateLimitView, type RateLimitView } from './rateLimitView';
import { classifyDegradation, type Degradation } from './degradation';

export interface JobStatusDto {
  readonly jobId: string;
  readonly contextKind: JobRecord['contextKind'];
  readonly collectionKind: CollectionKind;
  readonly state: JobStateName;
  readonly terminal: boolean;
  readonly terminalReason: string | null;
  readonly progress: ReadonlyArray<{ dataset: string; status: string; recordsCollected: number; chunksWritten: number; coverageState: string | null; coverageReason: string | null; anomaly: string | null; failureCode: string | null }>;
  readonly notAttempted: ReadonlyArray<{ kind: string; reason: string }>;
  readonly resumeAfterMs: number | null;
  readonly pointsThisHour: number;
  readonly pointsByWindow: { readonly [hourKey: string]: number };
  readonly attempts: number;
  readonly waits: number;
  readonly takeovers: number;
  readonly lastErrorCode: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly deadlineAtMs: number;
  readonly batches: number;
  /** Additive guidance; not authority, evidence completeness or a completion promise. */
  readonly guidance?: JobGuidance;
}

export function toJobStatus(job: JobRecord, nowMs: number): JobStatusDto {
  const cp = job.checkpoint;
  return Object.freeze({
    jobId: job.jobId, contextKind: job.contextKind, collectionKind: job.collectionKind, state: job.state, terminal: isTerminalState(job.state), terminalReason: job.terminalReason,
    guidance: buildJobGuidance({ state: job.state, terminal: isTerminalState(job.state), terminalReason: job.terminalReason, resumeAfterMs: job.resumeAfterMs, deadlineAtMs: job.deadlineAtMs, lastErrorCode: job.lastErrorCode }, nowMs),
    progress: Object.keys(cp.datasets).sort().filter(k => cp.datasets[k].status !== 'NOT_ATTEMPTED').map(k => { const p = cp.datasets[k]; return { dataset: k, status: p.status, recordsCollected: p.recordsCollected, chunksWritten: p.chunksWritten, coverageState: p.coverageState, coverageReason: p.coverageReason, anomaly: p.anomaly, failureCode: p.failureCode }; }),
    notAttempted: job.plan.notAttempted.map(n => ({ kind: n.kind, reason: n.reason })),
    resumeAfterMs: job.resumeAfterMs, pointsThisHour: job.pointsByWindow[utcHourKey(nowMs)] ?? 0, pointsByWindow: { ...job.pointsByWindow },
    attempts: job.attempts, waits: job.waits, takeovers: job.takeovers, lastErrorCode: job.lastErrorCode, createdAtMs: job.createdAtMs, updatedAtMs: job.updatedAtMs, deadlineAtMs: job.deadlineAtMs, batches: cp.counters.batches,
  });
}

export type Indicator = 'STALE' | 'CARRIED_FORWARD' | 'NOT_COLLECTED' | 'COVERAGE_DEGRADED' | 'SCHEDULE_OVERDUE' | 'SCHEDULE_FAILING' | 'SCHEDULE_PARTIAL' | 'SCHEDULE_BREAKER_OPEN' | 'SCHEDULE_LEDGER_INVALID' | 'BLOCKED_UNLICENSED' | 'BLOCKED_KILL_SWITCH' | 'BLOCKED_DISABLED' | 'WAITING_FOR_QUOTA';
export interface CollectionStatusView {
  readonly datasets: ReadonlyArray<{ kind: string; state: string; freshness: string; readAtUtc: string | null; /** What the stored read established, in the stored words (e.g. ALL_PAGES_READ_NO_SHIFT_SEEN;first_read=…;last_read=…); never a claim about every account. */ basis: string | null; ageMs: number | null; reason: string | null; contributesComplete: boolean; contextKind: string; /** D3: typed reason and next step; null only when the dataset is COMPLETE. */ degradation: Degradation | null }>;
  readonly runCompleteness: 'COMPLETE' | 'PARTIAL';
  /** The earliest and the latest time any dataset of the result was read (each dataset carries its own read time; a long collection spans days). null when nothing was read. Never a single "as of" time. */
  readonly readSpan: { readonly firstReadAtUtc: string | null; readonly lastReadAtUtc: string } | null;
  readonly scheduler: { state: string; blockedBy: string; lastSuccessAtUtc: string | null; lastCompleteSuccessAtUtc: string | null; nextExpectedSlotUtc: string | null; consecutiveFailures: number } | null;
  readonly waitingForQuotaUntilMs: number | null;
  /** R77 A5: rate-limit state with the retry window; never implies completeness. */
  readonly rateLimit: RateLimitView;
  readonly indicators: readonly Indicator[];
}

/** firstReadAtUtc = the earliest FIRST ACCEPTED READ of any dataset of the result (saved in the job checkpoint, `firstReadMs`), else the earliest seal time; lastReadAtUtc = the latest dataset SEAL time (each dataset's seal follows its last accepted read within one batch). */
function readSpanOf(ds: ReadonlyArray<{ readAtUtc: string | null; firstReadAtMs?: number | null }>, firstReadMs: number | null | undefined): { firstReadAtUtc: string | null; lastReadAtUtc: string } | null {
  const t = ds.map((d) => (d.readAtUtc === null ? NaN : Date.parse(d.readAtUtc))).filter((n) => Number.isFinite(n));
  if (t.length === 0) return null;
  // The first read is what was STORED (with the evidence, else in the job record); when neither is there it is null, never the seal time of a dataset
  const stored = [...ds.map((d) => d.firstReadAtMs), firstReadMs].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return { firstReadAtUtc: stored.length > 0 ? new Date(Math.min(...stored)).toISOString() : null, lastReadAtUtc: new Date(Math.max(...t)).toISOString() };
}

export function collectionStatusView(i: { records: readonly DatasetCoverageRecord[]; rules: StalenessRules; nowMs: number; scheduler: SchedulerHealth | null; control: InstallationControl | null; quotaWaitResumeAfterMs?: readonly number[]; firstReadMs?: number | null }): CollectionStatusView {
  const assessed = COVERAGE_DATASETS.map(k => i.records.find(r => r.kind === k)).map((r, idx) => (r ? withFreshness(r, i.nowMs, i.rules) : null));
  const indicators = new Set<Indicator>();
  const datasets0 = COVERAGE_DATASETS.map((k, idx) => {
    const r = assessed[idx];
    if (!r) { indicators.add('NOT_COLLECTED'); return { kind: k, state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtUtc: null, basis: null, ageMs: null, reason: 'NOT_COLLECTED', contributesComplete: false, contextKind: 'NONE', degradation: null }; }
    if (r.freshness === 'STALE') indicators.add('STALE');
    if (r.freshness === 'CARRIED_FORWARD') indicators.add('CARRIED_FORWARD');
    if (r.freshness === 'UNAVAILABLE') indicators.add('NOT_COLLECTED');
    if (r.state !== 'COMPLETE') indicators.add('COVERAGE_DEGRADED');
    return { kind: k, state: r.state, freshness: r.freshness, readAtUtc: r.readAtMs === null ? null : new Date(r.readAtMs).toISOString(), basis: typeof r.basis === 'string' ? r.basis.slice(0, 300) : null, ageMs: r.readAtMs === null ? null : Math.max(0, i.nowMs - r.readAtMs), reason: r.reason, contributesComplete: contributesComplete(r), contextKind: r.contextKind, degradation: null };
  });
  const s = i.scheduler;
  if (s) {
    if (s.state === 'OVERDUE') indicators.add('SCHEDULE_OVERDUE');
    if (s.state === 'FAILING') indicators.add('SCHEDULE_FAILING');
    if (s.state === 'PARTIAL') indicators.add('SCHEDULE_PARTIAL');
    if (s.state === 'BREAKER_OPEN') indicators.add('SCHEDULE_BREAKER_OPEN');
    if (s.state === 'LEDGER_INVALID') indicators.add('SCHEDULE_LEDGER_INVALID');
    if (s.blockedBy === 'UNLICENSED') indicators.add('BLOCKED_UNLICENSED');
    if (s.blockedBy === 'KILL_SWITCH') indicators.add('BLOCKED_KILL_SWITCH');
    if (s.blockedBy === 'CONFIG_DISABLED') indicators.add('BLOCKED_DISABLED');
  }
  const waiting = i.control && i.control.quota.stopUntilMs > i.nowMs ? i.control.quota.stopUntilMs : null;
  const rateLimit = rateLimitView({ nowMs: i.nowMs, stopUntilMs: i.control?.quota.stopUntilMs, lastStopReason: i.control?.quota.lastStopReason, waitResumeAfterMs: i.quotaWaitResumeAfterMs, datasets: datasets0.map(d => ({ kind: d.kind, reason: d.reason })) });
  const datasets = datasets0.map(d => ({ ...d, degradation: classifyDegradation({ state: d.state, reason: d.reason, retryAtUtc: rateLimit.retryAtUtc }) }));
  if (waiting !== null || rateLimit.state === 'PAUSED') indicators.add('WAITING_FOR_QUOTA');
  return Object.freeze({
    datasets, readSpan: readSpanOf(datasets0.map((d) => ({ readAtUtc: d.readAtUtc, firstReadAtMs: i.records.find((r) => r.kind === d.kind)?.firstReadAtMs ?? null })), i.firstReadMs), runCompleteness: runCompleteness(assessed.filter((r): r is DatasetCoverageRecord => r !== null)),
    scheduler: s ? { state: s.state, blockedBy: s.blockedBy, lastSuccessAtUtc: s.lastSuccessAtUtc, lastCompleteSuccessAtUtc: s.lastCompleteSuccessAtUtc, nextExpectedSlotUtc: s.nextExpectedSlotUtc, consecutiveFailures: s.consecutiveFailures } : null,
    waitingForQuotaUntilMs: waiting, rateLimit, indicators: [...indicators].sort(),
  });
}
