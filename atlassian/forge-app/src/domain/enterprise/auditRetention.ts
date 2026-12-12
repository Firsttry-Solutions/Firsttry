/**
 * Audit-trail retention economics (R76 AUDIT3). PURE: no I/O, no clock, no @forge import. docs/enterprise/AUDIT_RETENTION_ECONOMICS_R76.md holds the measured tables.
 *
 * The retained trail is bounded by TWO limits: an age window (TTL, days) and a record cap (events). The EFFECTIVE retention is a computed value, never a promise:
 *
 *     effectiveRetentionDays = min(trimAgeDays(ttlDays), cap / eventsPerDay)
 *
 * `trimAgeDays` is the TTL the maintenance enforces: the platform expires a stored cell at its TTL (365 days at most) and a platform expiry that bypassed the head would look like an undeclared
 * omission, so the maintenance trims (and declares) one day BEFORE the ceiling: trimAgeDays(365) = 364. Settings below the ceiling are enforced as given.
 * Reductions are always allowed (privacy-preserving, any licence state); increases need an entitlement (they raise stored volume and write/trim cost).
 */
export const AUDIT_TTL_MIN_DAYS = 30;
export const AUDIT_TTL_MAX_DAYS = 365;
export const AUDIT_CAP_MIN = 1000;
export const AUDIT_CAP_MAX = 20000;
export const AUDIT_TTL_DEFAULT_DAYS = 365;
export const AUDIT_CAP_DEFAULT = 5000;
/** Days of margin kept between the maintenance's age trim and the platform TTL ceiling. */
export const AUDIT_TTL_TRIM_MARGIN_DAYS = 1;
/** The warning is raised when events were already dropped, or the next drop is projected within this many days. */
export const AUDIT_WARN_WITHIN_DAYS = 30;
/** Fewer days of history than this: the rate is not estimated (the projection would be noise), stated as such. */
export const AUDIT_RATE_MIN_HISTORY_DAYS = 3;
export const DAY_MS = 86_400_000;

export interface AuditRetentionSettings { readonly ttlDays: number; readonly cap: number }
export const AUDIT_RETENTION_DEFAULTS: AuditRetentionSettings = Object.freeze({ ttlDays: AUDIT_TTL_DEFAULT_DAYS, cap: AUDIT_CAP_DEFAULT });

export function validateRetentionSettings(v: unknown): { ok: true; value: AuditRetentionSettings } | { ok: false; code: 'SETTINGS_INVALID' | 'TTL_OUT_OF_RANGE' | 'CAP_OUT_OF_RANGE' } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, code: 'SETTINGS_INVALID' };
  const o = v as { ttlDays?: unknown; cap?: unknown };
  if (!Number.isInteger(o.ttlDays) || !Number.isInteger(o.cap)) return { ok: false, code: 'SETTINGS_INVALID' };
  const ttl = o.ttlDays as number, cap = o.cap as number;
  if (ttl < AUDIT_TTL_MIN_DAYS || ttl > AUDIT_TTL_MAX_DAYS) return { ok: false, code: 'TTL_OUT_OF_RANGE' };
  if (cap < AUDIT_CAP_MIN || cap > AUDIT_CAP_MAX) return { ok: false, code: 'CAP_OUT_OF_RANGE' };
  return { ok: true, value: Object.freeze({ ttlDays: ttl, cap }) };
}

/** The age at which the maintenance trims (declared in the head), always before the platform expiry. */
export const trimAgeDays = (ttlDays: number): number => Math.min(ttlDays, AUDIT_TTL_MAX_DAYS - AUDIT_TTL_TRIM_MARGIN_DAYS);

/** A change that lowers (or keeps) both limits is a REDUCTION; any raise is an INCREASE. */
export function classifyChange(cur: AuditRetentionSettings, next: AuditRetentionSettings): 'UNCHANGED' | 'REDUCTION' | 'INCREASE' {
  if (next.ttlDays === cur.ttlDays && next.cap === cur.cap) return 'UNCHANGED';
  return next.ttlDays > cur.ttlDays || next.cap > cur.cap ? 'INCREASE' : 'REDUCTION';
}

/**
 * Bounded operating-cost control: what the settings cost at a stated event rate (the figures are the measured per-event costs of the scale harness; see the economics document). `eventsPerDay` null
 * (rate not estimable yet) gives the WORST CASE: the cap fully used.
 */
export interface AuditCostProjection {
  readonly basis: 'OBSERVED_RATE' | 'WORST_CASE_CAP_FULL';
  readonly retainedEventsMax: number;
  readonly storedBytesMax: number;
  readonly kvsWritesPerDay: number | null;
  readonly kvsReadsPerDay: number | null;
  readonly trimDeletesPerDay: number | null;
}
/** Measured by tests/runtime/auditRetentionEconomicsR76.test.ts (bytes of the stored cells of one event; cell reads/writes of one append and one trim). */
export const AUDIT_COST_PER_EVENT = Object.freeze({ bytesStored: 600, writesPerEvent: 3, readsPerEvent: 2, trimDeletesPerEvent: 3, trimReadsPerEvent: 1 });
export function projectCost(s: AuditRetentionSettings, eventsPerDay: number | null): AuditCostProjection {
  const retained = eventsPerDay === null ? s.cap : Math.min(s.cap, Math.ceil(eventsPerDay * trimAgeDays(s.ttlDays)));
  const c = AUDIT_COST_PER_EVENT;
  return Object.freeze({ basis: eventsPerDay === null ? 'WORST_CASE_CAP_FULL' as const : 'OBSERVED_RATE' as const, retainedEventsMax: retained, storedBytesMax: retained * c.bytesStored,
    kvsWritesPerDay: eventsPerDay === null ? null : Math.round(eventsPerDay * c.writesPerEvent * 10) / 10, kvsReadsPerDay: eventsPerDay === null ? null : Math.round(eventsPerDay * (c.readsPerEvent + c.trimReadsPerEvent) * 10) / 10,
    trimDeletesPerDay: eventsPerDay === null ? null : Math.round(eventsPerDay * c.trimDeletesPerEvent * 10) / 10 });
}

export interface RetentionStats { readonly droppedByCap: number; readonly droppedByAge: number; readonly lastTrimAtUtc: string | null }
export const EMPTY_RETENTION_STATS: RetentionStats = Object.freeze({ droppedByCap: 0, droppedByAge: 0, lastTrimAtUtc: null });

export interface RetentionView {
  readonly ttlDays: number; readonly cap: number; readonly trimAgeDays: number;
  readonly retainedEvents: number; readonly oldestEventAtUtc: string | null; readonly retainedSpanDays: number | null;
  /** Observed events per day over the retained span; null while fewer than AUDIT_RATE_MIN_HISTORY_DAYS of history exist. */
  readonly eventsPerDay: number | null; readonly rateBasis: 'OBSERVED' | 'INSUFFICIENT_HISTORY';
  /** min(trimAgeDays, cap / eventsPerDay). With no rate: trimAgeDays as an UPPER BOUND (`effectiveIsUpperBound`). */
  readonly effectiveRetentionDays: number; readonly effectiveIsUpperBound: boolean;
  readonly bindingLimit: 'CAP' | 'TTL' | 'NONE_OBSERVED';
  readonly droppedByCap: number; readonly droppedByAge: number; readonly droppedTotal: number;
  /** Days until the next event is projected to be dropped (0 = events were already dropped and the trail keeps dropping); null when not estimable. */
  readonly projectedTruncationInDays: number | null;
  readonly warning: boolean; readonly warningText: string | null;
  readonly cost: AuditCostProjection;
}

export function retentionView(i: { settings: AuditRetentionSettings; head: { count: number; firstAtUtc: string; seq: number; truncated?: boolean } | null; stats: RetentionStats; nowMs: number }): RetentionView {
  const { settings: s, head, stats } = i; const tAge = trimAgeDays(s.ttlDays);
  const count = head && head.seq > 0 ? head.count : 0;
  const firstMs = head && head.seq > 0 ? Date.parse(head.firstAtUtc) : NaN;
  const span = Number.isFinite(firstMs) ? Math.max(0, (i.nowMs - firstMs) / DAY_MS) : null;
  const rate = span !== null && span >= AUDIT_RATE_MIN_HISTORY_DAYS && count > 0 ? count / span : null;
  const capDays = rate !== null ? s.cap / rate : null;
  const effective = capDays !== null ? Math.min(tAge, capDays) : tAge;
  const binding: RetentionView['bindingLimit'] = capDays === null ? 'NONE_OBSERVED' : capDays < tAge ? 'CAP' : 'TTL';
  const dropped = stats.droppedByCap + stats.droppedByAge;
  const flaggedTruncated = head?.truncated === true;   // the head's flag is authoritative even when the counters are absent or unreadable
  let projected: number | null = null;
  if (dropped > 0 || flaggedTruncated) projected = 0;
  else if (count > 0 && span !== null) {
    const byAge = Math.max(0, tAge - span);
    const byCap = rate !== null && rate > 0 ? Math.max(0, (s.cap - count) / rate) : null;
    projected = byCap === null ? byAge : Math.min(byAge, byCap);
  }
  const r1 = (n: number): number => Math.round(n * 10) / 10;
  let warningText: string | null = null;
  if (dropped === 0 && flaggedTruncated) warningText = `Older audit events have been removed by the retention limits (the number removed is not recorded). The retained trail covers about ${r1(Math.min(effective, span ?? effective))} days, not ${s.ttlDays}.`;
  else if (dropped > 0) warningText = `Older audit events have been removed by the retention limits (${stats.droppedByAge} by age, ${stats.droppedByCap} by the ${s.cap}-event cap). The retained trail covers about ${r1(Math.min(effective, span ?? effective))} days, not ${s.ttlDays}.`;
  else if (projected !== null && projected <= AUDIT_WARN_WITHIN_DAYS) warningText = binding === 'CAP' || (rate !== null && s.cap - count <= rate * AUDIT_WARN_WITHIN_DAYS)
    ? `At the current rate (about ${r1(rate ?? 0)} events per day) the ${s.cap}-event cap is reached in about ${Math.ceil(projected)} days; older events will then be removed. Effective retention is about ${r1(effective)} days, not ${s.ttlDays}.`
    : `The oldest audit events reach the ${tAge}-day age limit in about ${Math.ceil(projected)} days and will then be removed.`;
  return Object.freeze({ ttlDays: s.ttlDays, cap: s.cap, trimAgeDays: tAge, retainedEvents: count, oldestEventAtUtc: count > 0 && head ? head.firstAtUtc : null, retainedSpanDays: span === null ? null : r1(span),
    eventsPerDay: rate === null ? null : r1(rate), rateBasis: rate === null ? 'INSUFFICIENT_HISTORY' as const : 'OBSERVED' as const, effectiveRetentionDays: r1(effective), effectiveIsUpperBound: rate === null,
    bindingLimit: binding, droppedByCap: stats.droppedByCap, droppedByAge: stats.droppedByAge, droppedTotal: dropped, projectedTruncationInDays: projected === null ? null : r1(projected),
    warning: warningText !== null, warningText, cost: projectCost(s, rate) });
}

/** Stored-cell validators: a persisted retention record (control cell) and the stats cell. */
export interface AuditRetentionRecord { readonly seq: number; readonly ttlDays: number; readonly cap: number; readonly changedAtUtc: string | null }
export const NEVER_SET_RETENTION: AuditRetentionRecord = Object.freeze({ seq: 0, ttlDays: AUDIT_TTL_DEFAULT_DAYS, cap: AUDIT_CAP_DEFAULT, changedAtUtc: null });
export function validateRetentionRecord(v: unknown): { ok: true; value: AuditRetentionRecord } | { ok: false; error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'NOT_AN_OBJECT' };
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== 'cap,changedAtUtc,seq,ttlDays') return { ok: false, error: 'SHAPE' };
  if (!Number.isInteger(o.seq) || (o.seq as number) < 0) return { ok: false, error: 'SEQ' };
  const s = validateRetentionSettings(o); if (s.ok === false) return { ok: false, error: s.code };
  if (o.changedAtUtc !== null && (typeof o.changedAtUtc !== 'string' || Number.isNaN(Date.parse(o.changedAtUtc)))) return { ok: false, error: 'TIME' };
  return { ok: true, value: Object.freeze({ seq: o.seq as number, ttlDays: s.value.ttlDays, cap: s.value.cap, changedAtUtc: o.changedAtUtc as string | null }) };
}
export type RetentionStatsOutcome = { status: 'OK' | 'ABSENT'; stats: RetentionStats } | { status: 'UNREADABLE'; code: string; stats: RetentionStats };
/** Structured form: an unreadable or malformed counters cell is UNREADABLE with a code (the counters then fall back to the explicit empty counters, never invented). */
export function parseRetentionStatsOutcome(text: string | null): RetentionStatsOutcome {
  if (text === null) return { status: 'ABSENT', stats: EMPTY_RETENTION_STATS };
  try {
    const o = JSON.parse(text);
    if (o && Number.isInteger(o.droppedByCap) && o.droppedByCap >= 0 && Number.isInteger(o.droppedByAge) && o.droppedByAge >= 0 && (o.lastTrimAtUtc === null || typeof o.lastTrimAtUtc === 'string')) return { status: 'OK', stats: Object.freeze({ droppedByCap: o.droppedByCap, droppedByAge: o.droppedByAge, lastTrimAtUtc: o.lastTrimAtUtc }) };
    return { status: 'UNREADABLE', code: 'STATS_SHAPE_INVALID', stats: EMPTY_RETENTION_STATS };
  } catch (parseError) { return { status: 'UNREADABLE', code: parseError instanceof Error ? 'STATS_UNPARSEABLE' : 'STATS_UNREADABLE', stats: EMPTY_RETENTION_STATS }; }
}
export function parseRetentionStats(text: string | null): RetentionStats { return parseRetentionStatsOutcome(text).stats; }

/** R77: what a PROPOSED setting would truly deliver at the observed rate (null rate: an upper bound). `satisfiesTtl` is false when the cap, not the age limit, decides: the proposal is flagged with this value, never advertised as its configured age. */
export function projectEffective(s: AuditRetentionSettings, eventsPerDay: number | null): { effectiveDays: number; isUpperBound: boolean; bindingLimit: 'CAP' | 'TTL' | 'NONE_OBSERVED'; satisfiesTtl: boolean | null } {
  const t = trimAgeDays(s.ttlDays);
  if (eventsPerDay === null || !(eventsPerDay > 0)) return { effectiveDays: t, isUpperBound: true, bindingLimit: 'NONE_OBSERVED', satisfiesTtl: null };
  const capDays = s.cap / eventsPerDay; const eff = Math.min(t, capDays);
  return { effectiveDays: Math.round(eff * 10) / 10, isUpperBound: false, bindingLimit: capDays < t ? 'CAP' : 'TTL', satisfiesTtl: capDays >= s.ttlDays };
}
/** An age limit above the platform ceiling (up to 730 requested by enterprise customers) cannot be stored: refused with the computed truthful value, never clipped silently. */
export const AUDIT_TTL_REQUEST_MAX_DAYS = 730;
