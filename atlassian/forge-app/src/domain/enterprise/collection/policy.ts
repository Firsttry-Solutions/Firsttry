/**
 * Lane 2 collection policy constants (pure data, no logic).
 *
 * Source: r64_scale_architecture.md sections 1.2 to 1.6 and 3.4 (SCALE) and r64_scheduled_execution_feasibility.md 4.3 (FEAS). Every value here is POLICY or
 * ASSUMPTION (a design constant chosen to stay below a documented platform limit), never an Atlassian rule. The documented PLATFORM limits that the
 * collection plane reacts to are not hard-coded here: they are part of the injected `CollectionPlatformLimits`, whose default `COLLECTION_PLATFORM_LIMITS` is
 * derived from the C5 shared `platformLimits` module (R66; the Lane 2 mirror was removed).
 */
import { PLATFORM_LIMITS } from '../platformLimits';

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;

/** Platform limits the collection plane depends on. All values are injected into the services that use them. */
export interface CollectionPlatformLimits {
  /** Maximum `delayInSeconds` of a queue push (async events API). */
  readonly queueMaxDelaySeconds: number;
  /** Cyclic push limit: pushes from handlers originating in one initial invocation. */
  readonly queueCyclicPushes: number;
  /** Events accepted by one push request. */
  readonly queueEventsPerPush: number;
}
/** The collection plane's view of the C5 shared platform limits (src/domain/enterprise/platformLimits.ts is the single source; R66 replaced the Lane 2 mirror). */
export const COLLECTION_PLATFORM_LIMITS: Readonly<CollectionPlatformLimits> = Object.freeze({
  queueMaxDelaySeconds: PLATFORM_LIMITS.queueMaxDelaySeconds, queueCyclicPushes: PLATFORM_LIMITS.queueCyclicPushes, queueEventsPerPush: PLATFORM_LIMITS.queueEventsPerPush,
});

export const COLLECTION_POLICY = Object.freeze({
  /** SCALE 1.6: lease length stays 120 s; renewed at every batch with fencing. */
  leaseMs: 120_000,
  /** A single batch is capped at 15 s (R68: so that a whole consumer invocation, batch plus write margin, stays inside the 26 s internal engineering target; the platform limit is 900 s and is NOT the target; the lease stays 120 s). */
  maxBatchMs: 15_000,
  /** A holder refuses to start a batch when the remaining lease is below p95 batch + this margin. */
  leaseMarginMs: 30_000,
  /** Clock disagreement tolerated between invocations before a write is refused (monotonic clamp inside the tolerance). */
  clockSkewToleranceMs: 60_000,
  /** SCALE AC6 and 1.2.3. */
  maxRequestRetries: 4,
  maxJobAttempts: 12,
  maxWaits: 120,
  manualMaxAgeMs: 24 * HOUR_MS,
  /** R68: an administrator FULL collection of a large site is paced by the hourly point cap (about 3,000 points per hour) and needs days, not hours: it keeps its checkpoint and continues whenever the administrator calls again; it ends PARTIAL (DEADLINE_EXCEEDED) honestly when this limit passes. Other manual jobs keep 24 hours. */
  manualFullMaxAgeMs: 7 * DAY_MS,
  /** An administrator FULL job has NO fixed total age: it ends on completion, on an administrator's stop, or after this long WITHOUT progress. Every committed progress (a changed checkpoint) moves its deadline to progress time + this value; the 3 h wrap-up reserve then commits what is sealed as PARTIAL when the job has gone quiet. */
  fullNoProgressMs: 24 * HOUR_MS,
  /** An administrator FULL job has a FIXED longest total time from its creation, however much progress it makes (ASSUMPTION 14 days, to be approved: about twice the 183 h simulated for xl). At this limit the 3 h wrap-up reserve closes unfinished datasets as FAILED(DEADLINE_RESERVE) and the sealed ones are committed as a PARTIAL run of their own; earlier committed runs are not touched. */
  fullMaxTotalMs: 14 * DAY_MS,
  /** Storage reads one executor may issue per UTC minute while running a batch (ASSUMPTION 2,500 = 62.5% of the documented 4,000 reads per installation per minute: the rest stays for administrator pages, the pump and the other invocations). Near it the batch WAITS for the next minute (KV_READ_BUDGET), it does not fail. */
  kvReadBudgetPerMinute: 2_500,
  /** How many times one unsealed accounts/projects listing may be restarted from the beginning after the overlap read found that it moved (ASSUMPTION 2, provisional). Beyond it the dataset is sealed with LISTING_MOVED, never COMPLETE. */
  listingRestartsMax: 2,
  /** Waits allowed for such a FULL job (one per quota window; 7 days is 168 windows). */
  maxWaitsFull: 1_000,
  /** R68: an administrator FULL job that is still unfinished this long before its deadline closes its unfinished datasets as FAILED(DEADLINE_RESERVE) and commits what is sealed as a PARTIAL run. Longer than the longest quota wait (one hour) so a wake always falls inside it. */
  fullWrapUpReserveMs: 3 * HOUR_MS,
  scheduledMaxAgeMs: 72 * HOUR_MS,
  /** SCALE 1.11 option D: at most this many chained delayed-event hops before the hourly pump takes over. */
  maxChainPushes: 600,
  /** A non-terminal job with no progress for this long is re-woken by the pump (SCALE 1.11). */
  stallAfterMs: 2 * HOUR_MS,
  /** Number of applied command ids kept on the job record for duplicate-command protection. */
  appliedCommandRing: 16,
  /** Hard upper bound of a serialized job record (a job record is control data, never evidence). */
  maxJobRecordBytes: 16 * 1024,
  /** Quota backoff (SCALE AC6). */
  burstBackoffBaseMs: 2_000,
  burstBackoffCapMs: 30_000,
  burstExtraJitterMs: 500,
  /** Delay of the job-level retry after request-level burst retries are exhausted. */
  burstJobRetryDelayMs: 60_000,
  /** Jitter ceiling for resuming after an hourly quota window: 0 to 1,200 s derived from a hash of the installation (SCALE AC6). */
  quotaResumeJitterMaxMs: 1_200_000,
  /** R77 TTV: jitter ceiling (flag ENTERPRISE_FIRST_SLICE, administrator jobs only) for resuming after the installation's OWN hourly point cap. A Jira quota 429 keeps the full jitter above. */
  firstSliceLocalCapJitterMaxMs: 120_000,
  /** Jitter ceiling for the first batch of a scheduled job: 0 to 900 s (SCALE 3.4 item 2). */
  startJitterMaxMs: 900_000,
  /** A Retry-After larger than this on 429 with an unknown reason is treated as a quota wait, not a burst. */
  unknownReasonQuotaThresholdSeconds: 60,
  /** Retry-After values above this are clamped (a day). */
  retryAfterCapSeconds: 86_400,
  /** Concurrency steps (SCALE AC4). */
  defaultConcurrency: 6,
  nearLimitConcurrency: 2,
  burstConcurrency: 1,
  /** Consecutive successes before concurrency steps back up one level. */
  concurrencyRecoverySuccesses: 25,
  /** SCALE AC5: at most 50 requests per second per endpoint. */
  maxRequestsPerSecondPerEndpoint: 50,
  /** Retries per governor window beyond which no further retry is attempted (storm cap). */
  maxRetriesPerWindow: 64,
});

export type SizeClassName = 'small' | 'medium' | 'large' | 'xl';
export interface SizeClassPolicy {
  readonly hourlyPointCap: number;
  readonly shallowMinIntervalMs: number;
  readonly fullMinIntervalMs: number;
  /** null: a manual full collection is not offered as an unpaced burst; it is only a paced job (SCALE 3.4 item 4). */
  readonly manualFullCooldownMs: number | null;
}
/** SCALE 3.4 table (ASSUMPTION constants): hourly caps 1,500 / 2,500 / 3,000 / 3,000; reconciliation 7 d (XL 16.8 d); shallow 24 h (XL 38 h). */
export const SIZE_CLASS_POLICY: Readonly<Record<SizeClassName, SizeClassPolicy>> = Object.freeze({
  small: Object.freeze({ hourlyPointCap: 1_500, shallowMinIntervalMs: 24 * HOUR_MS, fullMinIntervalMs: 7 * DAY_MS, manualFullCooldownMs: 12 * HOUR_MS }),
  medium: Object.freeze({ hourlyPointCap: 2_500, shallowMinIntervalMs: 24 * HOUR_MS, fullMinIntervalMs: 7 * DAY_MS, manualFullCooldownMs: 12 * HOUR_MS }),
  large: Object.freeze({ hourlyPointCap: 3_000, shallowMinIntervalMs: 24 * HOUR_MS, fullMinIntervalMs: 7 * DAY_MS, manualFullCooldownMs: null }),
  xl: Object.freeze({ hourlyPointCap: 3_000, shallowMinIntervalMs: 38 * HOUR_MS, fullMinIntervalMs: 1_451_520_000 /* 16.8 d */, manualFullCooldownMs: null }),
});
export const SIZE_CLASSES_ORDERED: readonly SizeClassName[] = ['small', 'medium', 'large', 'xl'];

/**
 * Size class from observed counts (ASSUMPTION thresholds between the harness class volumes 50/1,000/10,000/50,000 accounts and 30/300/3,000/10,000
 * projects). The larger of the two rankings wins, so a tenant is never under-classified (under-classifying would raise its quota allowance).
 */
export function classifySize(counts: { accounts: number; projects: number }): SizeClassName {
  const rank = (n: number, bounds: readonly [number, number, number]): number => (n < bounds[0] ? 0 : n < bounds[1] ? 1 : n < bounds[2] ? 2 : 3);
  const a = Number.isFinite(counts?.accounts) && counts.accounts >= 0 ? counts.accounts : Number.POSITIVE_INFINITY;
  const p = Number.isFinite(counts?.projects) && counts.projects >= 0 ? counts.projects : Number.POSITIVE_INFINITY;
  return SIZE_CLASSES_ORDERED[Math.max(rank(a, [500, 5_000, 30_000]), rank(p, [150, 1_500, 6_000]))];
}

/** UTC hour boundaries. */
export const utcHourStart = (ms: number): number => Math.floor(ms / HOUR_MS) * HOUR_MS;
export const nextUtcHour = (ms: number): number => utcHourStart(ms) + HOUR_MS;
export const utcHourKey = (ms: number): string => new Date(utcHourStart(ms)).toISOString().slice(0, 13);

/**
 * Read an injected clock as an integer number of epoch milliseconds. A harness or platform clock may carry a fractional millisecond (paced sleeps are fractional);
 * every stored time must be an integer, so the reading is floored here, once, at the boundary. A clock that returns a non-finite or negative value fails LOUDLY:
 * time is never guessed.
 */
export function msOf(clock: { nowMs(): number }): number {
  const t = clock.nowMs();
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) throw new Error('CLOCK_INVALID');
  return Math.floor(t);
}

/**
 * App-identity read access to the deep datasets (R68). EMPTY on purpose: whether the app identity (no user) may read permission schemes, project-to-scheme mapping and project roles is a HOSTED
 * question (checklist area "App-identity access"). Until a hosted run proves it, the scheduled plan records these datasets as NOT_ATTEMPTED (APP_READABILITY_UNVERIFIED) and spends no points on them.
 * To enable after proof set the three keys to 'SUPPORTED'; the code path is already proven in the harness (tests/runtime/acceptance/21_scheduled_deep.test.ts).
 */
export const APP_DEEP_READABILITY: Readonly<Partial<Record<'permissionSchemes' | 'projectSchemeMapping' | 'projectRoles', 'SUPPORTED' | 'DENIED' | 'UNVERIFIED'>>> = Object.freeze({});
