/**
 * Scheduling contracts (E03; FEAS 4.3 to 4.9, SCALE 3.4). Pure: the manifest trigger, the queue and the storage are wired later by the integration owner.
 *
 *  1. `validateScheduleConfig`: the administrator's schedule settings. OPT-IN, default OFF. Frequencies are DAILY / EVERY_2_DAYS / WEEKLY / MONTHLY only (never an
 *     hourly or five-minute cadence: FEAS S07); the interval must respect the tenant size class minimum; enabling needs a LICENSED or TRIAL entitlement
 *     (UNLICENSED and UNKNOWN fail closed) and the kill switch off; the write needs a server-side ALLOW for CONFIGURE; the version is a compare-and-set
 *     (`expectedVersion`); every accepted change returns an AuditEvent.
 *  2. `assignSlot` / `latestSlotStart` / `nextSlotStart`: the installation's collection slot derived from a hash of its opaque key (hour, minute, day phase),
 *     not from the clock, plus start jitter. No coordinator, no randomness: the same installation always gets the same slot.
 *  3. The run ledger: every attempt of a slot is a SCHEDULE_RUN governance record (PLANNED / STARTED / COMPLETE / FAILED / SKIPPED / INTERRUPTED). A status
 *     change is a NEW record that supersedes the previous one (append-only, never an update); the id derives from (schedule key, slot, status, sequence),
 *     so a duplicate invocation maps to the same record.
 *  4. `analyzeRunLedger`: missed-run and failure detection from the ledger alone (Forge gives no delivery receipt and does not retry a scheduled invocation): MISSED
 *     slots, INTERRUPTED attempts, consecutive failures, a circuit breaker, "no successful run within 2 intervals" (OVERDUE), PARTIAL never green, the last
 *     successful collection and the next expected run where supportable.
 * Personal data: none. The actor of a ledger record is NONE for scheduled runs.
 */
import { NO_ACTOR, type ActorRef } from '../actorRef';
import { compileStrict, fail, parseUtcIso, sha256Hex, type JsonValue, type Validation } from '../canonical';
import { createGovernanceRecord, deriveIdempotencyKey, verifyLineage, validateGovernanceRecord, type GovernanceRecord, type PayloadValidators } from '../governanceRecord';
import type { AuditEvent, AuthDecision, EntitlementState, LicenseSnapshot } from '../sharedContracts';
import { COLLECTION_KINDS, type CollectionKind } from './jobModel';
import { COLLECTION_POLICY, DAY_MS, HOUR_MS, MINUTE_MS, SIZE_CLASS_POLICY, type SizeClassName } from './policy';
import { hashedJitterMs } from './jitter';

// ---- licence -------------------------------------------------------------------------------------------------------------------------------------

/** Entitlement from the server-read licence snapshot. Fails closed: anything not positively ACTIVE is UNLICENSED or UNKNOWN. */
export function entitlementOf(s: LicenseSnapshot | null | undefined): EntitlementState {
  if (!s || typeof s !== 'object' || s.present !== true) return 'UNKNOWN';
  if (s.active === true) return s.isEvaluation === true ? 'TRIAL' : 'LICENSED';
  if (s.active === false) return 'UNLICENSED';
  return 'UNKNOWN';
}
export const scheduleMayRun = (e: EntitlementState): boolean => e === 'LICENSED' || e === 'TRIAL';

// ---- schedule configuration ----------------------------------------------------------------------------------------------------------------------

export const FREQUENCIES = { DAILY: DAY_MS, EVERY_2_DAYS: 2 * DAY_MS, WEEKLY: 7 * DAY_MS, MONTHLY: 28 * DAY_MS } as const;
export type Frequency = keyof typeof FREQUENCIES;
const FORBIDDEN_FREQUENCIES = ['FIVE_MINUTE', 'HOURLY', 'HOUR', 'MINUTE', 'EVERY_HOUR', 'FIVEMINUTE'];

export interface ScheduleConfig {
  readonly schemaVersion: 1;
  readonly version: number;
  readonly enabled: boolean;
  readonly frequency: Frequency;
  readonly collectionKind: CollectionKind;
  readonly intervalMs: number;
}
export const DEFAULT_SCHEDULE_CONFIG: ScheduleConfig = Object.freeze({ schemaVersion: 1 as const, version: 0, enabled: false, frequency: 'DAILY' as Frequency, collectionKind: 'SHALLOW' as CollectionKind, intervalMs: DAY_MS });

const inputSchema = {
  type: 'object', additionalProperties: false,
  properties: { enabled: { type: 'boolean' }, frequency: { enum: Object.keys(FREQUENCIES) }, collectionKind: { enum: [...COLLECTION_KINDS] }, expectedVersion: { type: 'integer', minimum: 0 } },
  required: ['expectedVersion'],
};
const checkInput = compileStrict(inputSchema);

export interface ScheduleContext {
  readonly sizeClass: SizeClassName;
  readonly entitlement: EntitlementState;
  readonly killSwitch: { readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean };
  readonly current: ScheduleConfig;
  readonly auth: AuthDecision;
  readonly actor: ActorRef;
  readonly nowMs: number;
}
export type ScheduleValidation = { readonly status: 'ACCEPTED'; readonly config: ScheduleConfig; readonly audit: AuditEvent } | { readonly status: 'REJECTED'; readonly errors: string[]; readonly audit?: AuditEvent };

/** The shortest interval allowed for a collection kind and size class (SCALE 3.4). */
export const minIntervalMs = (kind: CollectionKind, size: SizeClassName): number => (kind === 'SHALLOW' ? SIZE_CLASS_POLICY[size].shallowMinIntervalMs : SIZE_CLASS_POLICY[size].fullMinIntervalMs);

export function validateScheduleConfig(input: unknown, ctx: ScheduleContext): ScheduleValidation {
  const ev = (kind: string, outcome: AuditEvent['outcome'], reason: string | null): AuditEvent => ({
    eventId: `evt_${sha256Hex(`${kind}|${ctx.current.version}|${ctx.nowMs}|${outcome}|${reason ?? ''}`).slice(0, 32)}`, occurredAtUtc: new Date(ctx.nowMs).toISOString(), kind,
    actor: ctx.actor ?? NO_ACTOR, capability: 'CONFIGURE', outcome, subjectRef: 'schedule', evidenceContentHash: null, reasonCode: reason,
  });
  // Authorisation first: nothing about the input is examined for a caller who may not configure.
  if (!ctx.auth || ctx.auth.allow !== true || ctx.auth.capability !== 'CONFIGURE') {
    const reason = ctx.auth && ctx.auth.allow === false ? (ctx.auth as { reason: string }).reason : 'NO_IDENTITY';
    return { status: 'REJECTED', errors: ['UNAUTHORISED'], audit: ev('SCHEDULE_CONFIG_DENIED', 'DENIED', reason) };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { status: 'REJECTED', errors: ['CONFIG_INVALID_SHAPE'] };
  const raw = input as Record<string, unknown>;
  if (typeof raw.frequency === 'string' && FORBIDDEN_FREQUENCIES.includes(raw.frequency.toUpperCase())) return { status: 'REJECTED', errors: ['FREQUENCY_NOT_ALLOWED'] };
  const schemaErrors = checkInput(input);
  if (schemaErrors.length > 0) return { status: 'REJECTED', errors: schemaErrors };
  const errors: string[] = [];
  const cur = ctx.current;
  if (raw.expectedVersion !== cur.version) errors.push('VERSION_CONFLICT');
  const enabled = raw.enabled === undefined ? cur.enabled : (raw.enabled as boolean);
  const frequency = (raw.frequency === undefined ? cur.frequency : raw.frequency) as Frequency;
  const collectionKind = (raw.collectionKind === undefined ? cur.collectionKind : raw.collectionKind) as CollectionKind;
  const intervalMs = FREQUENCIES[frequency];
  if (intervalMs < minIntervalMs(collectionKind, ctx.sizeClass)) errors.push(`INTERVAL_BELOW_MINIMUM_FOR_${ctx.sizeClass.toUpperCase()}_${collectionKind}`);
  if (enabled) {
    if (!scheduleMayRun(ctx.entitlement)) errors.push('LICENSE_REQUIRED');
    if (!ctx.killSwitch.collectionEnabled || !ctx.killSwitch.scheduleEnabled) errors.push('KILL_SWITCH_ON');
  }
  if (errors.length > 0) return { status: 'REJECTED', errors: [...new Set(errors)].sort(), audit: ev('SCHEDULE_CONFIG_REJECTED', 'FAILED', [...new Set(errors)].sort()[0]) };
  // Disabling is always allowed (stopping scheduled work needs no licence and ignores the kill switch).
  const config: ScheduleConfig = Object.freeze({ schemaVersion: 1 as const, version: cur.version + 1, enabled, frequency, collectionKind, intervalMs });
  return { status: 'ACCEPTED', config, audit: ev('SCHEDULE_CONFIG_CHANGED', 'ALLOWED', enabled ? 'ENABLED' : 'DISABLED') };
}

// ---- slot assignment -----------------------------------------------------------------------------------------------------------------------------

export interface SlotAssignment { readonly hourOfDay: number; readonly minuteOfHour: number; readonly periodDays: number; readonly phaseDays: number; readonly startJitterMs: number }

/** Deterministic slot from a hash of the opaque installation key (SCALE 3.4 items 1 and 2). */
export function assignSlot(installationKey: string, frequency: Frequency): SlotAssignment {
  const periodDays = FREQUENCIES[frequency] / DAY_MS;
  return Object.freeze({
    hourOfDay: hashedJitterMs(installationKey, 'slot-hour', 24), minuteOfHour: hashedJitterMs(installationKey, 'slot-minute', 60),
    periodDays, phaseDays: hashedJitterMs(installationKey, `slot-phase:${periodDays}`, periodDays), startJitterMs: hashedJitterMs(installationKey, 'slot-start-jitter', COLLECTION_POLICY.startJitterMaxMs),
  });
}
const slotTimeOfDay = (a: SlotAssignment): number => a.hourOfDay * HOUR_MS + a.minuteOfHour * MINUTE_MS;
/** The latest slot start at or before `nowMs` (UTC ms). */
export function latestSlotStart(nowMs: number, a: SlotAssignment): number {
  if (!Number.isFinite(nowMs) || nowMs < 0) throw new Error('SLOT_INPUT_INVALID');
  let day = Math.floor(nowMs / DAY_MS);
  const mod = (n: number, m: number) => ((n % m) + m) % m;
  // step back to a day on the period grid
  day -= mod(day - a.phaseDays, a.periodDays);
  let start = day * DAY_MS + slotTimeOfDay(a);
  if (start > nowMs) start -= a.periodDays * DAY_MS;
  return start;
}
export const nextSlotStart = (nowMs: number, a: SlotAssignment): number => latestSlotStart(nowMs, a) + a.periodDays * DAY_MS;
export const slotIdOf = (startMs: number): string => new Date(startMs).toISOString().replace('.000Z', 'Z');

// ---- run ledger ----------------------------------------------------------------------------------------------------------------------------------

export const LEDGER_STATUSES = ['PLANNED', 'STARTED', 'COMPLETE', 'FAILED', 'SKIPPED', 'INTERRUPTED'] as const;
export type LedgerStatus = typeof LEDGER_STATUSES[number];
export const SKIP_REASONS = ['DISABLED', 'UNLICENSED', 'KILL_SWITCH', 'DELETION_IN_PROGRESS', 'ALREADY_RUNNING', 'NOT_DUE', 'MISSED_SLOT'] as const;
const NEXT: Readonly<Record<LedgerStatus, readonly LedgerStatus[]>> = {
  PLANNED: ['STARTED', 'SKIPPED', 'FAILED'], STARTED: ['COMPLETE', 'FAILED', 'INTERRUPTED'], INTERRUPTED: ['STARTED', 'FAILED'], COMPLETE: [], FAILED: [], SKIPPED: [],
};

export interface RunLedgerPayload {
  scheduleKey: string; slotStartUtc: string; status: LedgerStatus; seqInSlot: number; reason: string | null; jobId: string | null; collectionKind: CollectionKind; runCompleteness: 'COMPLETE' | 'PARTIAL' | null;
}
const CODE = /^[A-Z0-9_:]{1,100}$/;

/** Payload validator for SCHEDULE_RUN records (pass as `payloadValidators.SCHEDULE_RUN`). Returns error codes. */
export function validateRunLedgerPayload(p: Record<string, JsonValue>): string[] {
  const errs: string[] = [];
  const keys = Object.keys(p).sort().join(',');
  if (keys !== 'collectionKind,jobId,reason,runCompleteness,scheduleKey,seqInSlot,slotStartUtc,status') return ['LEDGER_PAYLOAD_FIELDS'];
  if (!LEDGER_STATUSES.includes(p.status as LedgerStatus)) errs.push('LEDGER_STATUS_INVALID');
  if (!COLLECTION_KINDS.includes(p.collectionKind as CollectionKind)) errs.push('LEDGER_KIND_INVALID');
  if (typeof p.scheduleKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(p.scheduleKey)) errs.push('LEDGER_SCHEDULE_KEY_INVALID');
  if (typeof p.slotStartUtc !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(p.slotStartUtc) || parseUtcIso(p.slotStartUtc) === null) errs.push('LEDGER_SLOT_INVALID');
  if (!Number.isInteger(p.seqInSlot) || (p.seqInSlot as number) < 1 || (p.seqInSlot as number) > 50) errs.push('LEDGER_SEQ_INVALID');
  if (p.reason !== null && (typeof p.reason !== 'string' || !CODE.test(p.reason))) errs.push('LEDGER_REASON_INVALID');
  if (p.jobId !== null && (typeof p.jobId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(p.jobId))) errs.push('LEDGER_JOB_ID_INVALID');
  if (p.runCompleteness !== null && p.runCompleteness !== 'COMPLETE' && p.runCompleteness !== 'PARTIAL') errs.push('LEDGER_COMPLETENESS_INVALID');
  if (p.status === 'COMPLETE' && p.runCompleteness === null) errs.push('LEDGER_COMPLETE_WITHOUT_COMPLETENESS');
  if (p.status === 'SKIPPED' && (typeof p.reason !== 'string' || !(SKIP_REASONS as readonly string[]).includes(p.reason))) errs.push('LEDGER_SKIP_REASON_UNKNOWN');
  return errs;
}
export const LEDGER_VALIDATORS: PayloadValidators = { SCHEDULE_RUN: validateRunLedgerPayload };

export interface NewLedgerRecordInput {
  scheduleKey: string; slotStartUtc: string; status: LedgerStatus; collectionKind: CollectionKind; createdAtUtc: string;
  reason?: string | null; jobId?: string | null; runCompleteness?: 'COMPLETE' | 'PARTIAL' | null;
  /** The head record of this slot so far (null for the first record of the slot). */
  previous: GovernanceRecord | null;
}
/** Build the next ledger record of a slot. Refuses an illegal status change, a record for another slot, and time going backwards. */
export function buildRunLedgerRecord(i: NewLedgerRecordInput): Validation<GovernanceRecord> {
  const prevPayload = i.previous ? (i.previous.payload as unknown as RunLedgerPayload) : null;
  if (i.previous) {
    if (i.previous.kind !== 'SCHEDULE_RUN' || !prevPayload || prevPayload.slotStartUtc !== i.slotStartUtc || prevPayload.scheduleKey !== i.scheduleKey) return fail('LEDGER_PREVIOUS_FOR_OTHER_SLOT');
    if (!(NEXT[prevPayload.status] ?? []).includes(i.status)) return fail(`LEDGER_ILLEGAL_STATUS_CHANGE:${prevPayload.status}_TO_${i.status}`);
  } else if (i.status !== 'PLANNED' && i.status !== 'STARTED' && i.status !== 'SKIPPED') return fail('LEDGER_FIRST_RECORD_STATUS_INVALID');
  const seqInSlot = prevPayload ? prevPayload.seqInSlot + 1 : 1;
  const payload: RunLedgerPayload = { scheduleKey: i.scheduleKey, slotStartUtc: i.slotStartUtc, status: i.status, seqInSlot, reason: i.reason ?? null, jobId: i.jobId ?? null, collectionKind: i.collectionKind, runCompleteness: i.runCompleteness ?? null };
  const parts = [i.scheduleKey, i.slotStartUtc, i.status, String(seqInSlot)];
  const keyLength = ['schedule_run', ...parts].join(':').length;
  if (!parts.every(x => typeof x === 'string' && /^[A-Za-z0-9._:-]+$/.test(x)) || keyLength < 8 || keyLength > 128) return fail('LEDGER_KEY_INPUT_INVALID');
  const key = deriveIdempotencyKey('SCHEDULE_RUN', parts);
  return createGovernanceRecord({
    kind: 'SCHEDULE_RUN', idempotencyKey: key, createdAtUtc: i.createdAtUtc, actor: NO_ACTOR, payload: payload as unknown as Record<string, unknown>,
    supersedes: i.previous ? { recordId: i.previous.recordId, contentHash: i.previous.contentHash } : null,
  }, { payloadValidators: LEDGER_VALIDATORS });
}

/** Head record (not superseded) per slot, validated. A malformed record or a broken lineage is reported, not skipped. */
export function ledgerHeads(records: readonly unknown[]): { heads: Map<string, GovernanceRecord>; problems: string[] } {
  const lineage = verifyLineage(records, { payloadValidators: LEDGER_VALIDATORS });
  const problems = [...lineage.problems];
  const valid: GovernanceRecord[] = [];
  for (const r of records) { const v = validateGovernanceRecord(r, { payloadValidators: LEDGER_VALIDATORS }); if (v.ok && v.value.kind === 'SCHEDULE_RUN') valid.push(v.value); else if (v.ok) problems.push('LEDGER_RECORD_OF_OTHER_KIND'); }
  const superseded = new Set(valid.filter(r => r.supersedes).map(r => (r.supersedes as { recordId: string }).recordId));
  const heads = new Map<string, GovernanceRecord>();
  for (const r of valid) {
    if (superseded.has(r.recordId)) continue;
    const slot = (r.payload as unknown as RunLedgerPayload).slotStartUtc;
    if (heads.has(slot)) problems.push(`LEDGER_SLOT_HAS_TWO_HEADS:${slot}`); else heads.set(slot, r);
  }
  return { heads, problems: [...new Set(problems)].sort() };
}

/** Is the installation's slot due, and not yet attempted? The scheduled trigger exits early when not (it is only a wake-up). */
export function isSlotDue(i: { nowMs: number; assignment: SlotAssignment; heads: ReadonlyMap<string, GovernanceRecord>; enabledSinceMs: number }): { due: boolean; slotStartUtc: string; reason: 'DUE' | 'ALREADY_ATTEMPTED' | 'BEFORE_ENABLED' } {
  const start = latestSlotStart(i.nowMs, i.assignment);
  const id = slotIdOf(start);
  if (start < i.enabledSinceMs) return { due: false, slotStartUtc: id, reason: 'BEFORE_ENABLED' };
  if (i.heads.has(id)) return { due: false, slotStartUtc: id, reason: 'ALREADY_ATTEMPTED' };
  return { due: true, slotStartUtc: id, reason: 'DUE' };
}

// ---- health analysis -----------------------------------------------------------------------------------------------------------------------------

export type SchedulerState = 'DISABLED' | 'NEVER_RUN' | 'OK' | 'PARTIAL' | 'OVERDUE' | 'FAILING' | 'BREAKER_OPEN' | 'LEDGER_INVALID';
export type BlockedBy = 'NONE' | 'CONFIG_DISABLED' | 'KILL_SWITCH' | 'UNLICENSED' | 'BREAKER_OPEN';
export interface SchedulerHealth {
  state: SchedulerState;
  blockedBy: BlockedBy;
  lastSuccessAtUtc: string | null;
  lastCompleteSuccessAtUtc: string | null;
  consecutiveFailures: number;
  missedSlots: string[];
  interruptedSlots: string[];
  /** Ledger records the caller should append (INTERRUPTED for stale STARTED attempts, SKIPPED(MISSED_SLOT) for missed slots). Never applied here. */
  recommended: Array<{ slotStartUtc: string; status: LedgerStatus; reason: string }>;
  nextExpectedSlotUtc: string | null;
  problems: string[];
}
export interface HealthInput {
  records: readonly unknown[]; config: ScheduleConfig; assignment: SlotAssignment; nowMs: number; enabledSinceMs: number;
  entitlement: EntitlementState; killSwitch: { collectionEnabled: boolean; scheduleEnabled: boolean };
  /** A STARTED attempt older than this is INTERRUPTED (timeout + margin). */
  startedStaleAfterMs: number;
  graceMs?: number; breakerThreshold?: number; lookbackSlots?: number;
}

export function analyzeRunLedger(i: HealthInput): SchedulerHealth {
  const grace = i.graceMs ?? 2 * HOUR_MS, breaker = i.breakerThreshold ?? 3, lookback = i.lookbackSlots ?? 12;
  const { heads, problems } = ledgerHeads(i.records);
  const base = { lastSuccessAtUtc: null as string | null, lastCompleteSuccessAtUtc: null as string | null, consecutiveFailures: 0, missedSlots: [] as string[], interruptedSlots: [] as string[], recommended: [] as SchedulerHealth['recommended'], nextExpectedSlotUtc: null as string | null, problems };
  if (problems.length > 0) return { ...base, state: 'LEDGER_INVALID', blockedBy: 'NONE' };
  const blockedBy: BlockedBy = !i.config.enabled ? 'CONFIG_DISABLED' : (!i.killSwitch.collectionEnabled || !i.killSwitch.scheduleEnabled) ? 'KILL_SWITCH' : !scheduleMayRun(i.entitlement) ? 'UNLICENSED' : 'NONE';

  const pay = (r: GovernanceRecord) => r.payload as unknown as RunLedgerPayload;
  const slots = [...heads.keys()].sort();
  let lastSuccess: GovernanceRecord | null = null, lastComplete: GovernanceRecord | null = null;
  const interrupted: string[] = [];
  const recommended: SchedulerHealth['recommended'] = [];
  for (const s of slots) {
    const r = heads.get(s) as GovernanceRecord, p = pay(r);
    if (p.status === 'COMPLETE') { lastSuccess = r; if (p.runCompleteness === 'COMPLETE') lastComplete = r; }
    const startedAt = parseUtcIso(r.createdAtUtc) as number;
    if ((p.status === 'STARTED' || p.status === 'PLANNED') && i.nowMs - startedAt > i.startedStaleAfterMs) { interrupted.push(s); recommended.push({ slotStartUtc: s, status: p.status === 'STARTED' ? 'INTERRUPTED' : 'FAILED', reason: p.status === 'STARTED' ? 'STARTED_NOT_FINISHED' : 'PLANNED_NOT_STARTED' }); }
  }
  // Missed slots: expected slot starts (up to the lookback) older than the grace period that have no ledger record at all.
  const missed: string[] = [];
  let probe = latestSlotStart(i.nowMs, i.assignment);
  for (let n = 0; n < lookback; n++, probe -= i.assignment.periodDays * DAY_MS) {
    if (probe < i.enabledSinceMs) break;
    const id = slotIdOf(probe);
    if (i.nowMs - probe > grace && !heads.has(id)) { missed.push(id); recommended.push({ slotStartUtc: id, status: 'SKIPPED', reason: 'MISSED_SLOT' }); }
  }
  // Consecutive failures: newest slots first; a COMPLETE ends the run; SKIPPED is neither a success nor a failure.
  const timeline = [...new Set([...slots, ...missed])].sort().reverse();
  let consecutive = 0;
  for (const s of timeline) {
    const h = heads.get(s);
    if (!h) { consecutive++; continue; }
    const st = pay(h).status;
    if (st === 'COMPLETE') break;
    if (st === 'FAILED' || interrupted.includes(s) || st === 'INTERRUPTED') consecutive++;
  }
  const lastSuccessUtc = lastSuccess ? (lastSuccess as GovernanceRecord).createdAtUtc : null;
  const lastCompleteUtc = lastComplete ? (lastComplete as GovernanceRecord).createdAtUtc : null;
  const newestStatus = timeline.length > 0 && heads.get(timeline[0]) ? pay(heads.get(timeline[0]) as GovernanceRecord).status : null;
  const lastSuccessMs = lastSuccessUtc ? (parseUtcIso(lastSuccessUtc) as number) : null;

  let state: SchedulerState;
  if (blockedBy === 'CONFIG_DISABLED') state = 'DISABLED';
  else if (consecutive >= breaker) state = 'BREAKER_OPEN';
  else if (slots.length === 0 && missed.length === 0) state = 'NEVER_RUN';
  else if (consecutive > 0 && (newestStatus === 'FAILED' || newestStatus === 'INTERRUPTED' || interrupted.includes(timeline[0]) || !heads.get(timeline[0]))) state = 'FAILING';
  else if (lastSuccessMs === null || i.nowMs - lastSuccessMs > 2 * i.config.intervalMs) state = 'OVERDUE';
  else if (lastSuccess && pay(lastSuccess).runCompleteness === 'PARTIAL') state = 'PARTIAL';
  else state = 'OK';
  const effectiveBlocked: BlockedBy = state === 'BREAKER_OPEN' ? 'BREAKER_OPEN' : blockedBy;
  return {
    state, blockedBy: effectiveBlocked, lastSuccessAtUtc: lastSuccessUtc, lastCompleteSuccessAtUtc: lastCompleteUtc, consecutiveFailures: consecutive, missedSlots: missed.sort(), interruptedSlots: interrupted.sort(),
    recommended, nextExpectedSlotUtc: effectiveBlocked === 'NONE' ? slotIdOf(nextSlotStart(i.nowMs, i.assignment)) : null, problems,
  };
}
