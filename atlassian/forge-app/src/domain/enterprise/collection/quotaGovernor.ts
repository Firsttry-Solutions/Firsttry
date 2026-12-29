/**
 * QuotaGovernor: the request-admission layer between the collector and Jira (SCALE 1.4, AC1 to AC9). It implements the shared `RequestBudget` contract
 * and wraps every Jira call. Per installation, in that installation's state only: no cross-tenant coordinator exists in Forge (SCALE 3.3), so fairness is
 * only approximated by identical conservative local rules plus per-installation hashed jitter.
 *
 *   AC1  points estimate from object counts (1 + objects x weight; identity/access objects weigh 2, core objects 1)
 *   AC2/3 per-UTC-hour ledger with a per-installation cap (size class); background and manual collection draw from the same ledger
 *   AC4  concurrency 6; 2 on `X-RateLimit-NearLimit: true`; 1 after any burst 429; steps back up only after a run of successes
 *   AC5  pacing: at most 50 requests per second per endpoint
 *   AC6  429 `jira-quota-global-based` / `jira-quota-tenant-based`: STOP ALL CALLS until max(next UTC hour, now + Retry-After) + hashed jitter (0 to 1,200 s);
 *        429 `jira-burst-based`: Retry-After + up to 500 ms, then exponential backoff with FULL jitter (base 2 s, cap 30 s), at most 4 retries per request, then a
 *        job-level retry (never an unbounded loop); 503 and other 5xx are never retried inline (job-level retry, Retry-After honoured); 401/403/404 are not retried
 *   AC8  `admission()` tells the caller whether a new request may start (used to refuse manual runs while WAITING_QUOTA)
 * Never a retry storm: after a quota 429 NO further request is sent until the stop time (concurrent in-flight calls re-check it after their own pacing delay);
 * retries use only idempotent GETs supplied by the caller; the number of inline retries per governor is capped.
 * Time, sleeping and randomness are injected. Errors are never swallowed: only recognised transient network errors become an explicit RETRY_LATER outcome,
 * every other error (including an invocation kill) propagates.
 */
import type { Clock, RequestBudget } from '../sharedContracts';
import { COLLECTION_POLICY, msOf, nextUtcHour, utcHourKey } from './policy';
import { hashedJitterMs } from './jitter';
import { parseRetryAfter } from './retryAfter';
import type { QuotaState } from './installationControl';

export interface HttpResponseLike { readonly ok: boolean; readonly status: number; readonly headers: { get(name: string): string | null }; json(): Promise<unknown> }
export interface GovernedCall {
  /** Endpoint label (pacing and metrics key), for example 'users/search'. Never contains identifiers. */
  readonly endpoint: string;
  /** A fresh, idempotent GET each time it is called. */
  readonly call: () => Promise<HttpResponseLike>;
  /** Points reserved before the call (default 1). */
  readonly estimatePoints?: number;
  /** Actual points of a successful response, from the body (default: the estimate). */
  readonly pointsOf?: (body: unknown) => number;
}
export type WaitReason = 'GLOBAL_QUOTA' | 'TENANT_QUOTA' | 'LOCAL_HOURLY_CAP' | 'STOP_ACTIVE' | 'UNKNOWN_REASON_LONG_RETRY_AFTER';
export type RetryCode = 'BURST_RETRIES_EXHAUSTED' | 'SERVICE_UNAVAILABLE' | 'SERVER_ERROR' | 'NETWORK_ERROR' | 'RETRY_STORM_CAP';
export type GovernedOutcome =
  | { readonly kind: 'OK'; readonly status: number; readonly body: unknown; readonly points: number }
  | { readonly kind: 'WAIT_QUOTA'; readonly resumeAfterMs: number; readonly reason: WaitReason }
  | { readonly kind: 'RETRY_LATER'; readonly code: RetryCode; readonly delayMs: number }
  | { readonly kind: 'HTTP_FAILURE'; readonly status: number; readonly code: string };

export interface GovernorDeps {
  clock: Clock;
  sleep(ms: number): Promise<void>;
  /** In [0, 1). Injected: no Math.random in this module. */
  random(): number;
  /** Opaque per-installation label for the hashed jitter. */
  installationKey: string;
  hourlyPointCap: number;
  /** Optional production baseline. When set and smaller than hourlyPointCap (an authorised-test ceiling), the cap falls back to it for the rest of any hour in which a near-limit signal or a 429 was seen: interactive workload and the shared pool are protected first. */
  baselineCap?: number;
  initialState?: QuotaState;
  config?: Partial<{ defaultConcurrency: number; maxRequestsPerSecondPerEndpoint: number; maxRequestRetries: number; maxRetriesPerWindow: number; /** R77 TTV: jitter ceiling for resuming after the installation's OWN hourly cap only (never after a Jira quota 429, which keeps the full jitter). Absent: the policy value. */ localCapJitterMaxMs: number }>;
}

export interface GovernorStats {
  requests: number; retries: number; burst429: number; quota429: number; waits: number; refusedWhileStopped: number; pointsCharged: number;
  maxConcurrencySeen: number; concurrencyStepDowns: number; networkErrors: number; malformedRetryAfter: number;
}

const TRANSIENT_NETWORK: readonly string[] = Object.freeze(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
const isTransientNetworkError = (e: unknown): boolean => !!e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' && TRANSIENT_NETWORK.includes((e as { code: string }).code);

class DynamicSemaphore {
  private inFlight = 0;
  private waiters: Array<() => void> = [];
  constructor(private cap: number) {}
  setCap(n: number): void { this.cap = Math.max(1, n); this.drain(); }
  get capacity(): number { return this.cap; }
  get active(): number { return this.inFlight; }
  acquire(): Promise<void> {
    if (this.inFlight < this.cap) { this.inFlight++; return Promise.resolve(); }
    return new Promise<void>(resolve => { this.waiters.push(() => { this.inFlight++; resolve(); }); });
  }
  release(): void { this.inFlight--; this.drain(); }
  private drain(): void { while (this.waiters.length > 0 && this.inFlight < this.cap) (this.waiters.shift() as () => void)(); }
}

/** Points of a response, from the object count (SCALE AC1). Identity and access objects weigh 2, core objects 1, plus 1 per request. */
export function pointsFromBody(endpoint: string, body: unknown): number {
  const arr = (x: unknown): number => (Array.isArray(x) ? x.length : 0);
  const b = body as { values?: unknown; permissionSchemes?: unknown; actors?: unknown } | null;
  switch (endpoint) {
    case 'users/search': return 1 + 2 * arr(body);
    case 'user/groups': return 1 + 2 * arr(body);
    case 'project/search': return 1 + arr(b?.values);
    case 'permissionscheme': return 1 + arr(b?.permissionSchemes);
    case 'project/{key}/permissionscheme': return 2;
    case 'project/{key}/role': return 1 + 2 * (body && typeof body === 'object' ? Object.keys(body as object).length : 0);
    case 'project/{key}/role/{id}': return 1 + 2 * arr(b?.actors);
    case 'mypermissions': return 2;
    default: return 1;
  }
}

export class QuotaGovernor implements RequestBudget {
  private state: QuotaState;
  private readonly sem: DynamicSemaphore;
  private readonly nextSlot = new Map<string, number>();
  private successRun = 0;
  private retriesUsed = 0;
  readonly stats: GovernorStats = { requests: 0, retries: 0, burst429: 0, quota429: 0, waits: 0, refusedWhileStopped: 0, pointsCharged: 0, maxConcurrencySeen: 0, concurrencyStepDowns: 0, networkErrors: 0, malformedRetryAfter: 0 };
  private readonly defaultConcurrency: number;
  private readonly rps: number;
  private readonly maxRetries: number;
  private readonly maxRetriesPerWindow: number;
  private readonly localCapJitterMaxMs: number;

  constructor(private readonly deps: GovernorDeps) {
    if (!deps || typeof deps.installationKey !== 'string' || deps.installationKey === '' || !(deps.hourlyPointCap > 0)) throw new Error('GOVERNOR_CONFIG_INVALID');
    const c = deps.config ?? {};
    this.defaultConcurrency = c.defaultConcurrency ?? COLLECTION_POLICY.defaultConcurrency;
    this.rps = c.maxRequestsPerSecondPerEndpoint ?? COLLECTION_POLICY.maxRequestsPerSecondPerEndpoint;
    this.maxRetries = c.maxRequestRetries ?? COLLECTION_POLICY.maxRequestRetries;
    this.maxRetriesPerWindow = c.maxRetriesPerWindow ?? COLLECTION_POLICY.maxRetriesPerWindow;
    this.localCapJitterMaxMs = Math.max(0, Math.min(c.localCapJitterMaxMs ?? COLLECTION_POLICY.quotaResumeJitterMaxMs, COLLECTION_POLICY.quotaResumeJitterMaxMs));
    this.state = deps.initialState ?? { windowKey: '', pointsSpent: 0, stopUntilMs: 0, concurrency: this.defaultConcurrency, lastStopReason: null };
    this.sem = new DynamicSemaphore(Math.min(this.state.concurrency, this.defaultConcurrency));
  }

  // ---- state ---------------------------------------------------------------------------------------------------------------------------------------
  /** The persisted record. `nearLimitWindowKey` exists ONLY while an authorised-test ceiling is active AND it names the current hour: in production (no test ceiling) and after the hour has passed the record has exactly the fields of 89d1026a, so a rollback to that version still parses it. */
  exportState(): QuotaState {
    const s = this.rolled(); const { nearLimitWindowKey, ...rest } = s;
    return this.testCeilingActive() && nearLimitWindowKey === s.windowKey ? { ...rest, nearLimitWindowKey } : { ...rest };
  }
  private testCeilingActive(): boolean { const b = this.deps.baselineCap; return typeof b === 'number' && b > 0 && b < this.deps.hourlyPointCap; }
  private rolled(): QuotaState {
    const key = utcHourKey(msOf(this.deps.clock));
    if (this.state.windowKey !== key) { const { nearLimitWindowKey: _dropped, ...rest } = this.state; this.state = { ...rest, windowKey: key, pointsSpent: 0 }; }
    return this.state;
  }
  concurrency(): number { return this.sem.capacity; }
  pointsSpentThisWindow(): number { return this.rolled().pointsSpent; }
  stopUntilMs(): number { return this.state.stopUntilMs; }

  /** Resume time after a quota stop: the later of the next UTC hour and now + Retry-After, plus the installation's hashed jitter (0 to 1,200 s). */
  private resumeTime(retryAfterSeconds: number | null, jitterMaxMs: number = COLLECTION_POLICY.quotaResumeJitterMaxMs): number {
    const now = msOf(this.deps.clock);
    const base = Math.max(nextUtcHour(now), retryAfterSeconds === null ? 0 : now + retryAfterSeconds * 1000);
    return Math.ceil(base) + hashedJitterMs(this.deps.installationKey, `quota-resume:${utcHourKey(base)}`, jitterMaxMs);
  }
  private stopAll(resumeAfterMs: number, reason: string): void {
    this.state = { ...this.rolled(), stopUntilMs: Math.max(this.state.stopUntilMs, resumeAfterMs), lastStopReason: reason };
    this.markPressure();
  }
  private markPressure(): void { if (!this.testCeilingActive()) return; const s = this.rolled(); this.state = { ...s, nearLimitWindowKey: s.windowKey }; }
  /** The cap in force now: the configured cap, or the baseline for the rest of an hour in which pressure was seen. */
  effectiveCap(): number {
    const b = this.deps.baselineCap; const s = this.rolled();
    return typeof b === 'number' && b > 0 && b < this.deps.hourlyPointCap && s.nearLimitWindowKey === s.windowKey ? b : this.deps.hourlyPointCap;
  }

  /**
   * RequestBudget contract: reserve `points` against this hour's ledger. Denied while a global stop is active or when the hour's cap would be exceeded;
   * `retryAfterSeconds` is the time to the end of the stop or of the UTC hour (the caller adds the hashed jitter).
   */
  tryAcquire(points: number): { granted: true } | { granted: false; retryAfterSeconds: number | null } {
    if (!Number.isFinite(points) || points < 0) return { granted: false, retryAfterSeconds: null };
    const now = msOf(this.deps.clock);
    if (now < this.state.stopUntilMs) return { granted: false, retryAfterSeconds: Math.ceil((this.state.stopUntilMs - now) / 1000) };
    const s = this.rolled();
    if (s.pointsSpent + points > this.effectiveCap()) return { granted: false, retryAfterSeconds: Math.ceil((nextUtcHour(now) - now) / 1000) };
    this.state = { ...s, pointsSpent: s.pointsSpent + points };
    return { granted: true };
  }
  private refund(points: number): void { this.state = { ...this.rolled(), pointsSpent: Math.max(0, this.state.pointsSpent - points) }; }

  /** AC8: may a new request start now? Used by manual-run admission. */
  admission(): { open: true } | { open: false; resumeAfterMs: number; reason: WaitReason } {
    const now = msOf(this.deps.clock);
    if (now < this.state.stopUntilMs) return { open: false, resumeAfterMs: this.state.stopUntilMs, reason: this.activeStopReason() };
    if (this.rolled().pointsSpent >= this.effectiveCap()) return { open: false, resumeAfterMs: this.resumeTime(null, this.localCapJitterMaxMs), reason: 'LOCAL_HOURLY_CAP' };
    return { open: true };
  }

  // ---- concurrency ---------------------------------------------------------------------------------------------------------------------------------
  private stepDown(level: number): void {
    if (level < this.sem.capacity) { this.stats.concurrencyStepDowns++; this.sem.setCap(level); this.state = { ...this.state, concurrency: this.sem.capacity }; }
    this.successRun = 0;
  }
  private noteSuccess(): void {
    this.successRun++;
    if (this.successRun >= COLLECTION_POLICY.concurrencyRecoverySuccesses && this.sem.capacity < this.defaultConcurrency) {
      this.sem.setCap(this.sem.capacity + 1); this.state = { ...this.state, concurrency: this.sem.capacity }; this.successRun = 0;
    }
  }

  // ---- pacing --------------------------------------------------------------------------------------------------------------------------------------
  private async pace(endpoint: string): Promise<void> {
    const now = msOf(this.deps.clock);
    const at = Math.max(now, this.nextSlot.get(endpoint) ?? 0);
    this.nextSlot.set(endpoint, at + 1000 / this.rps);
    if (at > now) await this.deps.sleep(at - now);
  }

  // ---- the call ------------------------------------------------------------------------------------------------------------------------------------
  async execute(spec: GovernedCall): Promise<GovernedOutcome> {
    const estimate = spec.estimatePoints ?? 1;
    for (let attempt = 0; ; attempt++) {
      const stop = this.checkStop();
      if (stop) return stop;
      const grant = this.tryAcquire(estimate);
      if (!grant.granted) {
        this.stats.waits++;
        const resume = msOf(this.deps.clock) < this.state.stopUntilMs ? this.state.stopUntilMs : this.resumeTime((grant as { retryAfterSeconds: number | null }).retryAfterSeconds, this.localCapJitterMaxMs);
        this.stopAll(resume, 'LOCAL_HOURLY_CAP');
        return { kind: 'WAIT_QUOTA', resumeAfterMs: resume, reason: 'LOCAL_HOURLY_CAP' };
      }
      let resp: HttpResponseLike;
      await this.sem.acquire();
      try {
        await this.pace(spec.endpoint);
        // Another in-flight call may have hit a quota 429 while this one waited for its slot: re-check so that NO request is sent after the stop.
        const again = this.checkStop();
        if (again) { this.refund(estimate); return again; }
        this.stats.requests++;
        this.stats.maxConcurrencySeen = Math.max(this.stats.maxConcurrencySeen, this.sem.active);
        try { resp = await spec.call(); } catch (e) {
          if (!isTransientNetworkError(e)) throw e;
          this.refund(estimate); this.stats.networkErrors++;
          return { kind: 'RETRY_LATER', code: 'NETWORK_ERROR', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs };
        }
      } finally { this.sem.release(); }

      const out = await this.interpret(spec, resp, estimate, attempt);
      if (out !== 'RETRY') return out;
      // burst 429 retry: the delay was already applied inside interpret
    }
  }

  /** A pause already in force keeps the CAUSE that started it (local cap, Jira global/tenant quota, unknown long Retry-After) so a later refusal does not relabel it as a generic STOP_ACTIVE. Falls back to STOP_ACTIVE when the cause is unknown. */
  private activeStopReason(): WaitReason {
    const r = this.state.lastStopReason;
    if (r === 'LOCAL_HOURLY_CAP') return 'LOCAL_HOURLY_CAP';
    if (r === 'jira-quota-global-based') return 'GLOBAL_QUOTA';
    if (r === 'jira-quota-tenant-based') return 'TENANT_QUOTA';
    if (r === 'UNKNOWN_REASON_LONG_RETRY_AFTER') return 'UNKNOWN_REASON_LONG_RETRY_AFTER';
    return 'STOP_ACTIVE';
  }
  private checkStop(): GovernedOutcome | null {
    const now = msOf(this.deps.clock);
    if (now < this.state.stopUntilMs) { this.stats.refusedWhileStopped++; return { kind: 'WAIT_QUOTA', resumeAfterMs: this.state.stopUntilMs, reason: this.activeStopReason() }; }
    return null;
  }

  private async interpret(spec: GovernedCall, resp: HttpResponseLike, estimate: number, attempt: number): Promise<GovernedOutcome | 'RETRY'> {
    const now = msOf(this.deps.clock);
    const ra = parseRetryAfter(resp.headers.get('retry-after'), now);
    if (ra.kind === 'MALFORMED') this.stats.malformedRetryAfter++;
    const raSec = ra.kind === 'SECONDS' ? ra.seconds : null;
    const near = String(resp.headers.get('x-ratelimit-nearlimit') ?? '').toLowerCase() === 'true';

    if (resp.status === 429) {
      this.refund(estimate);   // a denied request is assumed to cost no points (UNVERIFIED: whether Jira charges a rejected request)
      const reason = String(resp.headers.get('ratelimit-reason') ?? '').toLowerCase();
      const quota = reason === 'jira-quota-global-based' || reason === 'jira-quota-tenant-based';
      const burst = reason === 'jira-burst-based';
      if (quota || (!burst && raSec !== null && raSec > COLLECTION_POLICY.unknownReasonQuotaThresholdSeconds)) {
        this.stats.quota429++; this.stats.waits++;
        const resume = this.resumeTime(raSec);
        this.stopAll(resume, quota ? reason : 'UNKNOWN_REASON_LONG_RETRY_AFTER');
        return { kind: 'WAIT_QUOTA', resumeAfterMs: resume, reason: reason === 'jira-quota-tenant-based' ? 'TENANT_QUOTA' : quota ? 'GLOBAL_QUOTA' : 'UNKNOWN_REASON_LONG_RETRY_AFTER' };
      }
      // burst (or an unknown reason with a short or unusable Retry-After): bounded retries, full jitter, concurrency to 1
      this.stats.burst429++; this.markPressure();
      this.stepDown(COLLECTION_POLICY.burstConcurrency);
      if (attempt >= this.maxRetries) return { kind: 'RETRY_LATER', code: 'BURST_RETRIES_EXHAUSTED', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs };
      if (this.retriesUsed >= this.maxRetriesPerWindow) return { kind: 'RETRY_LATER', code: 'RETRY_STORM_CAP', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs };
      this.retriesUsed++; this.stats.retries++;
      const backoffCeiling = Math.min(COLLECTION_POLICY.burstBackoffCapMs, COLLECTION_POLICY.burstBackoffBaseMs * 2 ** attempt);
      const wait = (raSec ?? 1) * 1000 + Math.floor(this.deps.random() * COLLECTION_POLICY.burstExtraJitterMs) + Math.floor(this.deps.random() * backoffCeiling);
      await this.deps.sleep(wait);
      return 'RETRY';
    }
    if (resp.status >= 500) {
      this.refund(estimate);
      const base = COLLECTION_POLICY.burstJobRetryDelayMs;
      const delayMs = raSec !== null ? Math.max(raSec * 1000, 5_000) : base;
      return { kind: 'RETRY_LATER', code: resp.status === 503 ? 'SERVICE_UNAVAILABLE' : 'SERVER_ERROR', delayMs };
    }
    if (!resp.ok) {
      this.refund(estimate);
      return { kind: 'HTTP_FAILURE', status: resp.status, code: resp.status === 404 ? 'NOT_FOUND' : `HTTP_${resp.status}` };
    }
    let body: unknown;
    try { body = await resp.json(); } catch (e) {
      // Only a malformed JSON body is converted (to an explicit failure); anything else, including an invocation kill, propagates.
      if (!(e instanceof SyntaxError)) throw e;
      return { kind: 'HTTP_FAILURE', status: resp.status, code: 'MALFORMED_BODY' };
    }
    const points = spec.pointsOf ? spec.pointsOf(body) : pointsFromBody(spec.endpoint, body);
    const delta = points - estimate;
    if (delta > 0) { const s = this.rolled(); this.state = { ...s, pointsSpent: s.pointsSpent + delta }; } else if (delta < 0) this.refund(-delta);
    this.stats.pointsCharged += points;
    if (near) { this.markPressure(); this.stepDown(COLLECTION_POLICY.nearLimitConcurrency); } else this.noteSuccess();
    return { kind: 'OK', status: resp.status, body, points };
  }
}

/** Points estimate of a whole collection from object counts (admission and pacing; MODEL until validated against real accounting: HOSTED_UNVERIFIED). */
export interface CollectionCounts { accounts: number; projects: number; schemes: number; rolesPerProject: number; actorsPerRole: number; groupsPerAccount: number; pageSize?: number }
export function estimateDatasetPoints(c: CollectionCounts): { accounts: number; projects: number; permissionSchemes: number; projectSchemeMapping: number; projectRoles: number; globalAdminGroups: number; total: number } {
  for (const k of ['accounts', 'projects', 'schemes', 'rolesPerProject', 'actorsPerRole', 'groupsPerAccount'] as const) if (!Number.isFinite(c[k]) || c[k] < 0) throw new Error('COUNTS_INVALID');
  const page = c.pageSize ?? 50;
  const pages = (n: number) => Math.max(1, Math.ceil(n / page) + 1);   // the listing ends on an empty page
  const accounts = pages(c.accounts) + 2 * c.accounts;
  const projects = Math.max(1, Math.ceil(c.projects / page) + 1) + c.projects;
  const permissionSchemes = 1 + c.schemes;
  const projectSchemeMapping = 2 * c.projects;
  const projectRoles = c.projects * ((1 + 2 * c.rolesPerProject) + c.rolesPerProject * (1 + 2 * c.actorsPerRole));
  const globalAdminGroups = c.accounts * (1 + 2 * c.groupsPerAccount);
  return { accounts, projects, permissionSchemes, projectSchemeMapping, projectRoles, globalAdminGroups, total: accounts + projects + permissionSchemes + projectSchemeMapping + projectRoles + globalAdminGroups };
}
