/**
 * Lane 5 / CostGuard: pure per-installation consumption controls (r64_capacity_economics_model.md section 4.5, protections P1 to P11).
 *
 * What this is: functions from (class, state, time, usage) to an explicit decision. State is a plain value with a `version` field that the caller stores
 * with a compare-and-set write; the module keeps NO state of its own (no module-level mutable data), reads no clock and does no I/O.
 *
 * What it is NOT: there is no cross-tenant budget coordinator in Forge (storage and quotas are per installation; module memory is a tenant-isolation
 * hazard). Every rule is local to one installation and is identical for all installations, so fairness is only approximated. The "kill switch" is therefore
 * a configuration value injected by the caller: a deploy-time constant (changing it needs a release) or a per-installation record. It cannot be flipped
 * for all installations at once at run time, and this is a stated limitation, not a defect to be papered over.
 *
 * TRIP RULE (every cap): the guard stops or defers NEW work and returns a ledger entry and a banner. It never deletes, truncates, overwrites or silently
 * drops evidence already stored, and never marks a partial result COMPLETE or "no findings". Every refusal carries `dataEffect: 'NONE'`.
 *
 * All numeric budgets are MODEL_DERIVED (a table of the capacity model, which itself is a MODEL, not a hosted measurement) or ASSUMPTION; none is a
 * documented platform limit. Re-read r64 section 6 (unverified inputs) before relying on any of them.
 */

export const SIZE_CLASS_NAMES = ['free', 'small', 'medium', 'large', 'xl'] as const;
export type SizeClass = typeof SIZE_CLASS_NAMES[number];

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export interface ClassBudget {
  /** P2 minimum schedule interval. */
  minScheduleIntervalMs: number;
  /** P1 minimum time between manual collections. */
  manualRunMinIntervalMs: number;
  /** Per-install Jira points per hour budget (50% of the modelled pool). */
  hourlyPointsBudget: number;
  /** P3 hard stops per collection (125% of the modelled collection). */
  collectionPoints: number;
  collectionCalls: number;
  rawSnapshotCapBytes: number;
  collectionWallMs: number;
  /** P7 retained-evidence cap. */
  retainedEvidenceCapBytes: number;
  chunkEventsPerCollection: number;
  /** P9 exports per rolling day. */
  exportsPerDay: number;
}

const budget = (b: ClassBudget): Readonly<ClassBudget> => Object.freeze(b);
/** Values: r64 capacity model 4.5 table (collection budgets, intervals, caps) and 3.1 (wall time, T1). Decimal KB and MB are used: the smaller reading. */
export const SIZE_CLASS_BUDGETS: Readonly<Record<SizeClass, Readonly<ClassBudget>>> = Object.freeze({
  free: budget({ minScheduleIntervalMs: 24 * HOUR, manualRunMinIntervalMs: 5 * MIN, hourlyPointsBudget: 50_050, collectionPoints: 599, collectionCalls: 82, rawSnapshotCapBytes: 42_500, collectionWallMs: 35_000, retainedEvidenceCapBytes: 7_000_000, chunkEventsPerCollection: 5, exportsPerDay: 10 }),
  small: budget({ minScheduleIntervalMs: 6 * HOUR, manualRunMinIntervalMs: 5 * MIN, hourlyPointsBudget: 50_250, collectionPoints: 2_000, collectionCalls: 258, rawSnapshotCapBytes: 99_100, collectionWallMs: 39_000, retainedEvidenceCapBytes: 7_000_000, chunkEventsPerCollection: 5, exportsPerDay: 10 }),
  medium: budget({ minScheduleIntervalMs: 6 * HOUR, manualRunMinIntervalMs: 15 * MIN, hourlyPointsBudget: 55_000, collectionPoints: 33_932, collectionCalls: 3_544, rawSnapshotCapBytes: 958_900, collectionWallMs: 128_000, retainedEvidenceCapBytes: 33_000_000, chunkEventsPerCollection: 8, exportsPerDay: 10 }),
  large: budget({ minScheduleIntervalMs: 12 * HOUR, manualRunMinIntervalMs: 60 * MIN, hourlyPointsBudget: 100_000, collectionPoints: 397_980, collectionCalls: 39_154, rawSnapshotCapBytes: 10_420_000, collectionWallMs: 14_066_000, retainedEvidenceCapBytes: 302_000_000, chunkEventsPerCollection: 57, exportsPerDay: 10 }),
  xl: budget({ minScheduleIntervalMs: 12 * HOUR, manualRunMinIntervalMs: 120 * MIN, hourlyPointsBudget: 250_000, collectionPoints: 1_752_005, collectionCalls: 164_254, rawSnapshotCapBytes: 34_700_000, collectionWallMs: 24_472_000, retainedEvidenceCapBytes: 288_000_000, chunkEventsPerCollection: 223, exportsPerDay: 10 }),
});

const PROVENANCE: Readonly<Record<keyof ClassBudget, 'MODEL_DERIVED' | 'ASSUMPTION'>> = Object.freeze({
  minScheduleIntervalMs: 'MODEL_DERIVED', manualRunMinIntervalMs: 'ASSUMPTION', hourlyPointsBudget: 'MODEL_DERIVED', collectionPoints: 'MODEL_DERIVED', collectionCalls: 'MODEL_DERIVED',
  rawSnapshotCapBytes: 'MODEL_DERIVED', collectionWallMs: 'ASSUMPTION', retainedEvidenceCapBytes: 'ASSUMPTION', chunkEventsPerCollection: 'MODEL_DERIVED', exportsPerDay: 'ASSUMPTION',
});
export const budgetProvenance = (key: keyof ClassBudget): 'MODEL_DERIVED' | 'ASSUMPTION' => PROVENANCE[key];

const isClass = (c: unknown): c is SizeClass => typeof c === 'string' && (SIZE_CLASS_NAMES as readonly string[]).includes(c);
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const nonNeg = (n: unknown): n is number => isNum(n) && n >= 0;
const usageError = (): never => { throw new Error('COST_USAGE_INVALID'); };

/** Every refusal says that no stored data was touched. */
export interface Refusal {
  readonly allow: false;
  readonly code: string;
  readonly reason: string;
  readonly retryAfterSeconds: number | null;
  readonly banner: string;
  readonly dataEffect: 'NONE';
}
const refuse = (code: string, reason: string, retryAfterSeconds: number | null = null, extra: Record<string, unknown> = {}): Refusal & Record<string, unknown> =>
  ({ allow: false, code, reason, retryAfterSeconds, banner: reason, dataEffect: 'NONE', ...extra });
const invalid = (): Refusal => refuse('GUARD_INPUT_INVALID', 'The consumption guard received an invalid input and refused the request.');

// ---- classification ----------------------------------------------------------------------------------------------------------------------------------

const CLASS_LIMITS: ReadonlyArray<{ cls: SizeClass; accounts: number; projects: number }> = Object.freeze([
  { cls: 'free', accounts: 10, projects: 10 }, { cls: 'small', accounts: 50, projects: 30 }, { cls: 'medium', accounts: 1_000, projects: 300 },
  { cls: 'large', accounts: 10_000, projects: 3_000 }, { cls: 'xl', accounts: 50_000, projects: 10_000 },
]);

/**
 * Smallest class whose volumes hold the observed counts. Unknown or invalid counts use the TIGHTEST class (small): a first collection can then stop
 * early with INCOMPLETE:BUDGET_EXCEEDED_*, which is the safe direction for cost; the counts of that partial run reclassify the installation.
 */
export function classifyInstall(counts: { accounts: number | null; projects: number | null }): { class: SizeClass; basis: 'OBSERVED' | 'UNKNOWN_TIGHTEST_CLASS'; overXl: boolean } {
  const a = counts?.accounts;
  const p = counts?.projects;
  if (!nonNeg(a) || !nonNeg(p)) return { class: 'small', basis: 'UNKNOWN_TIGHTEST_CLASS', overXl: false };
  for (const l of CLASS_LIMITS) if (a <= l.accounts && p <= l.projects) return { class: l.cls, basis: 'OBSERVED', overXl: false };
  return { class: 'xl', basis: 'OBSERVED', overXl: true };
}

// ---- guard state (stored by the caller with a compare-and-set on `version`) ------------------------------------------------------------------------

export interface GuardState {
  readonly version: number;
  readonly lastManualStartMs: number | null;
  readonly lastRateLimitLedgerMs: number | null;
  readonly exportTimestamps: readonly number[];
}
export const newGuardState = (): GuardState => Object.freeze({ version: 0, lastManualStartMs: null, lastRateLimitLedgerMs: null, exportTimestamps: Object.freeze([]) as readonly number[] });
const isGuardState = (s: unknown): s is GuardState => {
  if (s === null || typeof s !== 'object') return false;
  const g = s as Record<string, unknown>;
  return Number.isInteger(g.version) && (g.lastManualStartMs === null || isNum(g.lastManualStartMs)) && (g.lastRateLimitLedgerMs === null || isNum(g.lastRateLimitLedgerMs))
    && Array.isArray(g.exportTimestamps) && g.exportTimestamps.every(isNum);
};
const next = (s: GuardState, patch: Partial<Omit<GuardState, 'version'>>): GuardState => Object.freeze({ ...s, ...patch, version: s.version + 1 });

// ---- P1 manual runs ----------------------------------------------------------------------------------------------------------------------------------

export type ManualRunDecision = { allow: true; state: GuardState } | (Refusal & { state: GuardState; ledgerDue?: boolean; activeRunId?: string });

export function checkManualRun(cls: SizeClass, state: GuardState, nowMs: number, activeRunId: string | null): ManualRunDecision {
  if (!isClass(cls) || !isNum(nowMs) || !isGuardState(state)) return { ...invalid(), state };
  if (activeRunId !== null) return { ...refuse('DUPLICATE_ACTIVE_RUN', 'A collection is already running; its run id is returned instead of starting a second one.', null, { activeRunId }), state } as ManualRunDecision;
  const interval = SIZE_CLASS_BUDGETS[cls].manualRunMinIntervalMs;
  const last = state.lastManualStartMs;
  if (last !== null && nowMs < last) return { ...refuse('CLOCK_REGRESSION', 'The clock moved backwards; the manual-run limit cannot be evaluated and no run was started.'), state } as ManualRunDecision;
  if (last !== null && nowMs - last < interval) {
    const ledgerDue = state.lastRateLimitLedgerMs === null || nowMs - state.lastRateLimitLedgerMs >= HOUR || nowMs < state.lastRateLimitLedgerMs;
    const retry = Math.ceil((interval - (nowMs - last)) / 1000);
    const r = refuse('RATE_LIMITED', `Collections for an installation of this size are limited to one per ${interval / MIN} minutes.`, retry, { ledger: { outcome: 'REFUSED_RATE_LIMIT' }, ledgerDue });
    return { ...r, state: ledgerDue ? next(state, { lastRateLimitLedgerMs: nowMs }) : state } as ManualRunDecision;
  }
  return { allow: true, state: next(state, { lastManualStartMs: nowMs }) };
}

// ---- P2 schedule interval -----------------------------------------------------------------------------------------------------------------------------

const MAX_INTERVAL_MS = 366 * DAY;
export type IntervalDecision =
  | { ok: true; effectiveMs: number; clamped: boolean; banner: string | null }
  | { ok: false; code: 'SCHEDULE_INTERVAL_TOO_SHORT' | 'SCHEDULE_INTERVAL_INVALID'; minimumMs: number; banner: string; dataEffect: 'NONE' };

/** SAVE refuses a shorter interval; STORED (found in storage) is clamped server-side. An unusable value is refused on save and clamped when stored. */
export function checkScheduleInterval(cls: SizeClass, requestedMs: unknown, origin: 'SAVE' | 'STORED'): IntervalDecision {
  const min = SIZE_CLASS_BUDGETS[isClass(cls) ? cls : 'small'].minScheduleIntervalMs;
  const hours = min / HOUR;
  const banner = `Minimum interval for your size is ${hours} hours because of Jira API limits.`;
  const usable = isNum(requestedMs) && Number.isInteger(requestedMs) && requestedMs > 0 && requestedMs <= MAX_INTERVAL_MS;
  if (usable && (requestedMs as number) >= min) return { ok: true, effectiveMs: requestedMs as number, clamped: false, banner: null };
  if (origin === 'STORED') return { ok: true, effectiveMs: min, clamped: true, banner };
  return { ok: false, code: usable ? 'SCHEDULE_INTERVAL_TOO_SHORT' : 'SCHEDULE_INTERVAL_INVALID', minimumMs: min, banner, dataEffect: 'NONE' };
}

// ---- P3 collection budgets ------------------------------------------------------------------------------------------------------------------------------

export interface CollectionUsage { calls: number; points: number; rawBytes: number; wallMs: number }
export type BudgetDecision =
  | { status: 'WITHIN' }
  | { status: 'INCOMPLETE'; code: 'INCOMPLETE:BUDGET_EXCEEDED_CALLS' | 'INCOMPLETE:BUDGET_EXCEEDED_POINTS' | 'INCOMPLETE:BUDGET_EXCEEDED_BYTES' | 'INCOMPLETE:BUDGET_EXCEEDED_TIME';
      coverage: 'PARTIAL'; comparable: false; allClear: false; previousBaselineKept: true; stagedChunksKeepMs: number; banner: string; ledger: { outcome: string }; dataEffect: 'NONE' };

export function checkCollectionBudget(cls: SizeClass, usage: CollectionUsage): BudgetDecision {
  if (!isClass(cls) || !usage || !nonNeg(usage.calls) || !nonNeg(usage.points) || !nonNeg(usage.rawBytes) || !nonNeg(usage.wallMs)) return usageError();
  const b = SIZE_CLASS_BUDGETS[cls];
  const code = usage.calls > b.collectionCalls ? 'INCOMPLETE:BUDGET_EXCEEDED_CALLS'
    : usage.points > b.collectionPoints ? 'INCOMPLETE:BUDGET_EXCEEDED_POINTS'
      : usage.rawBytes > b.rawSnapshotCapBytes ? 'INCOMPLETE:BUDGET_EXCEEDED_BYTES'
        : usage.wallMs > b.collectionWallMs ? 'INCOMPLETE:BUDGET_EXCEEDED_TIME' : null;
  if (code === null) return { status: 'WITHIN' };
  return {
    status: 'INCOMPLETE', code, coverage: 'PARTIAL', comparable: false, allClear: false, previousBaselineKept: true, stagedChunksKeepMs: DAY,
    banner: 'The collection stopped at its budget. The result is incomplete and is not comparable; the previous complete snapshot remains the baseline.',
    ledger: { outcome: code }, dataEffect: 'NONE',
  };
}

// ---- P7 retained-evidence storage cap -------------------------------------------------------------------------------------------------------------------

export interface StorageDecision {
  readonly level: 'OK' | 'WARN_80' | 'OFFER_COMPACTION_95' | 'REFUSE_100';
  readonly newCollectionsAllowed: boolean;
  readonly bannerRequired: boolean;
  readonly offerExportAndCompaction: boolean;
  readonly compaction: { readonly requiresExplicitConfirmation: true; readonly auditEventRequired: true } | null;
  readonly code: 'STORAGE_CAP_REACHED' | null;
  readonly deletes: readonly never[];
  readonly dataEffect: 'NONE';
}

/** Compaction is an administrator-confirmed action with an audit event; this function never performs or schedules it, and `deletes` is always empty. */
export function checkStorageCap(cls: SizeClass, storedBytes: number, incomingBytes: number): StorageDecision {
  if (!isClass(cls) || !nonNeg(storedBytes) || !nonNeg(incomingBytes)) return usageError();
  const cap = SIZE_CLASS_BUDGETS[cls].retainedEvidenceCapBytes;
  const projected = storedBytes + incomingBytes;
  const level: StorageDecision['level'] = projected > cap ? 'REFUSE_100' : projected >= cap * 0.95 ? 'OFFER_COMPACTION_95' : projected >= cap * 0.8 ? 'WARN_80' : 'OK';
  const offer = level === 'OFFER_COMPACTION_95';
  return Object.freeze({
    level, newCollectionsAllowed: level !== 'REFUSE_100', bannerRequired: level !== 'OK', offerExportAndCompaction: offer,
    compaction: offer ? Object.freeze({ requiresExplicitConfirmation: true as const, auditEventRequired: true as const }) : null,
    code: level === 'REFUSE_100' ? 'STORAGE_CAP_REACHED' as const : null, deletes: Object.freeze([]) as readonly never[], dataEffect: 'NONE' as const,
  });
}

// ---- P9 export caps -------------------------------------------------------------------------------------------------------------------------------------

export const EXPORT_RESPONSE_CAP_BYTES = 4_800_000;
export type ExportDecision = { allow: true; state: GuardState } | (Refusal & { state: GuardState });

export function checkExport(cls: SizeClass, state: GuardState, nowMs: number, responseBytes: number): ExportDecision {
  if (!isClass(cls) || !isNum(nowMs) || !nonNeg(responseBytes) || !isGuardState(state)) return { ...invalid(), state };
  if (responseBytes > EXPORT_RESPONSE_CAP_BYTES) return { ...refuse('EXPORT_TOO_LARGE', 'This export is larger than one response can carry; use the paged export.'), state } as ExportDecision;
  const recent = state.exportTimestamps.filter((t) => nowMs - t < DAY && t <= nowMs);
  if (recent.length >= SIZE_CLASS_BUDGETS[cls].exportsPerDay) {
    const oldest = Math.min(...recent);
    return { ...refuse('EXPORT_RATE_LIMITED', 'The daily export limit for this installation has been reached.', Math.ceil((oldest + DAY - nowMs) / 1000)), state } as ExportDecision;
  }
  return { allow: true, state: next(state, { exportTimestamps: Object.freeze([...recent, nowMs]) }) };
}

// ---- P5 circuit breaker -----------------------------------------------------------------------------------------------------------------------------------

export const BREAKER_COOLDOWN_LADDER_MS: readonly number[] = Object.freeze([6 * HOUR, 24 * HOUR, 72 * HOUR, 168 * HOUR]);
export const BREAKER_CONSECUTIVE_BAD_LIMIT = 3;
export const BREAKER_STORM_RATIO = 0.2;

export interface BreakerState {
  readonly version: number;
  readonly mode: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  readonly consecutiveBad: number;
  readonly openCount: number;
  readonly openedAtMs: number;
  readonly cooldownMs: number;
  readonly probeUsed: boolean;
}
export const newBreakerState = (): BreakerState => Object.freeze({ version: 0, mode: 'CLOSED' as const, consecutiveBad: 0, openCount: 0, openedAtMs: 0, cooldownMs: 0, probeUsed: false });
const isBreakerState = (s: unknown): s is BreakerState => {
  if (s === null || typeof s !== 'object') return false;
  const b = s as Record<string, unknown>;
  return Number.isInteger(b.version) && (b.mode === 'CLOSED' || b.mode === 'OPEN' || b.mode === 'HALF_OPEN') && Number.isInteger(b.consecutiveBad) && Number.isInteger(b.openCount)
    && isNum(b.openedAtMs) && isNum(b.cooldownMs) && typeof b.probeUsed === 'boolean';
};
const ladder = (openCount: number): number => BREAKER_COOLDOWN_LADDER_MS[Math.min(Math.max(openCount, 1), BREAKER_COOLDOWN_LADDER_MS.length) - 1];

export interface RunFinished { kind: 'RUN_FINISHED'; outcome: 'COMPLETE' | 'INCOMPLETE' | 'FAILED'; calls: number; rejected429: number }
export type BreakerTransition = 'NO_CHANGE' | 'OPENED' | 'REOPENED' | 'CLOSED';
export interface BreakerResult { state: BreakerState; transition: BreakerTransition; ledger: { outcome: string } | null; dataEffect: 'NONE' }

/** Opens after 3 consecutive INCOMPLETE or FAILED runs, or when more than 20% of a run's calls were answered 429; closes after one COMPLETE run. */
export function advanceBreaker(s: BreakerState, e: RunFinished, nowMs: number): BreakerResult {
  if (!isBreakerState(s) || !isNum(nowMs) || !e || e.kind !== 'RUN_FINISHED' || !['COMPLETE', 'INCOMPLETE', 'FAILED'].includes(e.outcome) || !nonNeg(e.calls) || !nonNeg(e.rejected429) || e.rejected429 > e.calls) return usageError();
  const storm = e.calls > 0 && e.rejected429 / e.calls > BREAKER_STORM_RATIO;
  const bad = e.outcome !== 'COMPLETE' || storm;
  const bump = (patch: Partial<BreakerState>): BreakerState => Object.freeze({ ...s, ...patch, version: s.version + 1 });
  if (!bad) {
    if (s.mode === 'CLOSED') return { state: s.consecutiveBad === 0 ? s : bump({ consecutiveBad: 0 }), transition: 'NO_CHANGE', ledger: null, dataEffect: 'NONE' };
    return { state: bump({ mode: 'CLOSED', consecutiveBad: 0, openCount: 0, openedAtMs: 0, cooldownMs: 0, probeUsed: false }), transition: 'CLOSED', ledger: { outcome: 'CIRCUIT_CLOSED' }, dataEffect: 'NONE' };
  }
  if (s.mode !== 'CLOSED') {
    const openCount = s.openCount + 1;
    return { state: bump({ mode: 'OPEN', consecutiveBad: s.consecutiveBad + 1, openCount, openedAtMs: nowMs, cooldownMs: ladder(openCount), probeUsed: false }), transition: 'REOPENED', ledger: { outcome: 'CIRCUIT_REOPENED' }, dataEffect: 'NONE' };
  }
  const consecutiveBad = s.consecutiveBad + 1;
  if (consecutiveBad >= BREAKER_CONSECUTIVE_BAD_LIMIT || storm) {
    const openCount = s.openCount + 1;
    return { state: bump({ mode: 'OPEN', consecutiveBad, openCount, openedAtMs: nowMs, cooldownMs: ladder(openCount), probeUsed: false }), transition: 'OPENED', ledger: { outcome: 'CIRCUIT_OPENED' }, dataEffect: 'NONE' };
  }
  return { state: bump({ consecutiveBad }), transition: 'NO_CHANGE', ledger: null, dataEffect: 'NONE' };
}

export type BreakerDecision = { allow: true; probe: boolean; state: BreakerState } | (Refusal & { state: BreakerState });

/** Scheduled runs are suspended while OPEN. After the cooldown one run (half-open) is allowed; a manual probe is allowed once per cooldown. */
export function allowScheduledByBreaker(s: BreakerState, nowMs: number, opts: { manualProbe?: boolean } = {}): BreakerDecision {
  if (!isBreakerState(s) || !isNum(nowMs)) return { ...invalid(), state: s };
  if (s.mode === 'CLOSED') return { allow: true, probe: false, state: s };
  const remainingMs = s.openedAtMs + s.cooldownMs - nowMs;
  const bump = (patch: Partial<BreakerState>): BreakerState => Object.freeze({ ...s, ...patch, version: s.version + 1 });
  if (s.mode === 'OPEN' && remainingMs <= 0) return { allow: true, probe: false, state: bump({ mode: 'HALF_OPEN', probeUsed: true }) };
  if (opts.manualProbe === true && !s.probeUsed) return { allow: true, probe: true, state: bump({ probeUsed: true }) };
  const retry = Math.max(0, Math.ceil(remainingMs / 1000));
  return { ...refuse('CIRCUIT_OPEN', 'Scheduled collections are suspended after repeated failures; evidence already stored is unaffected.', s.mode === 'OPEN' ? retry : null), state: s } as BreakerDecision;
}

// ---- P11 kill switch --------------------------------------------------------------------------------------------------------------------------------------

export interface KillSwitchConfig { suspendAllScheduling: boolean; suspendedClasses: SizeClass[] }
export function validateKillSwitchConfig(input: unknown): { ok: true; value: KillSwitchConfig } | { ok: false; errors: string[] } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['KILL_SWITCH_NOT_AN_OBJECT'] };
  const c = input as Record<string, unknown>;
  const errors: string[] = [];
  for (const k of Object.keys(c)) if (k !== 'suspendAllScheduling' && k !== 'suspendedClasses') errors.push('KILL_SWITCH_UNKNOWN_FIELD');
  if (typeof c.suspendAllScheduling !== 'boolean') errors.push('KILL_SWITCH_ALL_NOT_BOOLEAN');
  if (!Array.isArray(c.suspendedClasses) || !c.suspendedClasses.every(isClass)) errors.push('KILL_SWITCH_CLASSES_INVALID');
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { suspendAllScheduling: c.suspendAllScheduling as boolean, suspendedClasses: [...(c.suspendedClasses as SizeClass[])] } };
}

export interface KillSwitchResult {
  readonly scheduled: 'ALLOWED' | 'SUSPENDED';
  readonly manual: 'ALLOWED';
  readonly reads: 'ALLOWED';
  readonly exports: 'ALLOWED';
  readonly deletion: 'ALLOWED';
  readonly bannerRequired: boolean;
  readonly dataEffect: 'NONE';
}
/** Only scheduling can be suspended. An unreadable configuration suspends scheduling (the cost-safe direction) and never blocks manual work, reads, exports or deletion. */
export function evaluateKillSwitch(config: unknown, cls: SizeClass): KillSwitchResult {
  const v = validateKillSwitchConfig(config);
  const suspended = !v.ok || v.value.suspendAllScheduling || v.value.suspendedClasses.includes(cls) || !isClass(cls);
  return Object.freeze({ scheduled: suspended ? 'SUSPENDED' as const : 'ALLOWED' as const, manual: 'ALLOWED' as const, reads: 'ALLOWED' as const, exports: 'ALLOWED' as const, deletion: 'ALLOWED' as const, bannerRequired: suspended, dataEffect: 'NONE' as const });
}

// ---- P10 log discipline -----------------------------------------------------------------------------------------------------------------------------------

export const MAX_LOG_LINES_PER_COLLECTION = 40;
export function checkLogBudget(linesEmitted: number): { ok: true } | { ok: false; code: 'LOG_BUDGET_EXCEEDED' } {
  if (!nonNeg(linesEmitted) || !Number.isInteger(linesEmitted)) return usageError();
  return linesEmitted <= MAX_LOG_LINES_PER_COLLECTION ? { ok: true } : { ok: false, code: 'LOG_BUDGET_EXCEEDED' };
}

// ---- admission of a scheduled run -------------------------------------------------------------------------------------------------------------------------

export interface AdmitInput { cls: SizeClass; nowMs: number; killSwitch: unknown; breaker: BreakerState; storedBytes: number; incomingBytes: number }
export type AdmitDecision = { admit: true } | { admit: false; code: string; reason: string; retryAfterSeconds: number | null; banner: string; dataEffect: 'NONE' };

/** Fixed order: kill switch, circuit breaker, storage cap. (License gating happens first, in licensing.scheduledRunGate; there is no user in a scheduled run.) */
export function admitScheduledRun(i: AdmitInput): AdmitDecision {
  const ks = evaluateKillSwitch(i.killSwitch, i.cls);
  if (ks.scheduled === 'SUSPENDED') return { admit: false, code: 'KILL_SWITCH_ACTIVE', reason: 'Scheduled collection is suspended by the operator.', retryAfterSeconds: null, banner: 'Scheduled collection is suspended. Manual collection, reads and exports are unaffected.', dataEffect: 'NONE' };
  const b = allowScheduledByBreaker(i.breaker, i.nowMs);
  if (!b.allow) { const r = b as Refusal; return { admit: false, code: r.code, reason: r.reason, retryAfterSeconds: r.retryAfterSeconds, banner: r.banner, dataEffect: 'NONE' }; }
  const s = checkStorageCap(i.cls, i.storedBytes, i.incomingBytes);
  if (!s.newCollectionsAllowed) return { admit: false, code: 'STORAGE_CAP_REACHED', reason: 'The retained-evidence cap for this installation is reached; nothing was deleted.', retryAfterSeconds: null, banner: 'Evidence storage is full for your size class. Export or compact (with confirmation) to continue collecting.', dataEffect: 'NONE' };
  return { admit: true };
}
