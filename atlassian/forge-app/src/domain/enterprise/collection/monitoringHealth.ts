/**
 * R76f MONITORING HEALTH MODEL (owner decision, section 4). ONE pure function turns the opt-in, the licence state, the scheduler's run-ledger health, the stored evidence freshness and the unresolved pump
 * conditions into ONE explicit state the administrator can read, with the latest successful collection, the blockage reason and the next action. Server-built sentences: the gadget only renders them.
 *
 *   DISABLED             scheduled monitoring (or collection) was switched off by an administrator after it had been on
 *   NEVER_OPTED_IN       scheduled monitoring was never switched on (nothing optional runs, nothing is expected)
 *   UNLICENSED           a definite lapse: the licence is inactive, expired or was never granted; paid scheduled work is not run
 *   LICENCE_UNAVAILABLE  the licence could not be established (stale, malformed, missing in the scheduled context, or an UNRESOLVED LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT condition)
 *   FAILING              the newest scheduled attempts failed (or the breaker is open, or the ledger is invalid) or a pump step has an unresolved failure
 *   OVERDUE              no successful collection within two intervals
 *   STALE                the newest stored collection is older than its freshness rule (the STALE server signal)
 *   PARTIAL              the newest successful collection was partial (never green)
 *   AWAITING_FIRST_RUN   opted in and licensed, no scheduled run recorded yet
 *   HEALTHY              the only state that reads as healthy: opted in, entitled, newest run complete and fresh, and NO unresolved condition
 *
 * An unresolved condition is never aged out: it stays in `conditions` (with firstSeen, lastSeen, count) until a RECOVERY is recorded (a success, or for the licence-context condition a licence value seen by the
 * scheduled pump). An error older than two days is therefore NOT healthy. Pure: no I/O, no clock, no @forge import.
 */
import type { LicenceStateClass } from './monitoringConfigPolicy';

export const MONITORING_HEALTH_STATES = Object.freeze(['DISABLED', 'NEVER_OPTED_IN', 'UNLICENSED', 'LICENCE_UNAVAILABLE', 'FAILING', 'OVERDUE', 'STALE', 'PARTIAL', 'AWAITING_FIRST_RUN', 'HEALTHY'] as const);
export type MonitoringHealthState = typeof MONITORING_HEALTH_STATES[number];
export const LICENCE_UNKNOWN_CODE = 'LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT';
/** The newest committed collection counts as STALE when it is older than this and the coverage view did not already say so. */
export const DEFAULT_STALE_AFTER_MS = 7 * 86_400_000;

export interface HealthCondition { readonly step: string; readonly code: string; readonly count: number; readonly firstSeenUtc: string | null; readonly lastSeenUtc: string | null; readonly essential: boolean }
export interface MonitoringHealthInput {
  readonly nowMs: number; readonly scheduleEnabled: boolean; readonly collectionEnabled: boolean; readonly everOptedIn: boolean;
  readonly licence: LicenceStateClass;
  readonly scheduler: { readonly state: string; readonly lastSuccessAtUtc: string | null; readonly nextExpectedSlotUtc: string | null; readonly consecutiveFailures: number } | null;
  /** The coverage view raised its STALE indicator for the newest committed collection. */
  readonly evidenceStale: boolean;
  readonly conditions: readonly HealthCondition[];
  readonly staleAfterMs?: number;
  /** Run-ledger records seen. With none, a single missed slot (the slot that passed between opting in and the first pump) is not a failure: AWAITING_FIRST_RUN. */
  readonly ledgerRecordCount?: number;
}
/**
 * HARDEN (R76g): the six facts that the single `state` summarises, reported SEPARATELY so none stands in for another. A licence value supplied to one scheduled invocation proves licence availability only: it is NOT a valid
 * entitlement, NOT a configured monitor, NOT a completed collection and NOT fresh evidence.
 */
export interface MonitoringHealthDimensions {
  /** Could the licence be established at all (a stale, malformed, missing or unavailable answer, or an unresolved LICENCE_UNKNOWN condition, is not AVAILABLE). */
  readonly licenceAvailability: 'AVAILABLE' | 'STALE' | 'UNAVAILABLE';
  /** Is a valid, active entitlement established (ENTITLED only). A known lapse is NOT_VALID; an unestablished licence is UNKNOWN. */
  readonly entitlement: 'VALID' | 'NOT_VALID' | 'UNKNOWN';
  readonly configuration: 'ENABLED' | 'DISABLED' | 'NEVER_OPTED_IN';
  /** What the scheduler's run ledger says (not whether anything was collected). */
  readonly schedulerExecution: 'NOT_APPLICABLE' | 'NOT_RUN_YET' | 'RUNNING_ON_TIME' | 'FAILING' | 'OVERDUE' | 'UNKNOWN';
  /** Did the newest successful collection complete everything it planned. */
  readonly collectionCompletion: 'NONE' | 'COMPLETE' | 'PARTIAL' | 'UNKNOWN';
  readonly evidenceFreshness: 'CURRENT' | 'STALE' | 'UNKNOWN';
}
export interface MonitoringHealth {
  readonly dimensions: MonitoringHealthDimensions;
  readonly state: MonitoringHealthState; readonly healthy: boolean;
  readonly lastSuccessfulCollectionAtUtc: string | null; readonly nextExpectedSlotUtc: string | null;
  readonly blockageCode: string | null; readonly blockageReason: string | null; readonly nextAction: string;
  readonly conditions: ReadonlyArray<HealthCondition & { readonly unresolved: true }>;
}

const SENTENCES: Readonly<Record<MonitoringHealthState, { reason: string | null; action: string }>> = Object.freeze({
  DISABLED: { reason: 'Scheduled monitoring is switched off.', action: 'Nothing is needed. Switch scheduled monitoring on to resume it (needs an active licence); you can still collect manually.' },
  NEVER_OPTED_IN: { reason: 'Scheduled monitoring has not been switched on for this installation.', action: 'Switch on "Collect from Jira on a schedule" if you want continuous monitoring (needs an active licence), or collect manually at any time.' },
  UNLICENSED: { reason: 'The licence is not active, so scheduled monitoring is paused. Your stored evidence stays available and exportable.', action: 'Renew or activate the licence to resume scheduled monitoring, or switch scheduled monitoring off.' },
  LICENCE_UNAVAILABLE: { reason: 'FirstTry could not confirm the licence for scheduled runs, so paid scheduled work is not being run.', action: 'Open the app as an administrator so the licence is read again; this clears by itself once a scheduled run sees the licence. Contact support if it persists.' },
  FAILING: { reason: 'Recent scheduled monitoring attempts failed or a background step has an unresolved failure.', action: 'Review the unresolved conditions below. Scheduled runs retry on their own; start a manual collection to check Jira access, and contact support if it persists.' },
  OVERDUE: { reason: 'No scheduled collection has succeeded within two intervals.', action: 'Check that scheduled monitoring is on and the licence is active, then start a manual collection.' },
  STALE: { reason: 'The newest stored collection is older than its freshness rule, so the results may be out of date.', action: 'Start a manual collection, or wait for the next scheduled run.' },
  PARTIAL: { reason: 'The newest successful collection was partial: some datasets were not collected.', action: 'Open the coverage details for the missing datasets and re-run the collection.' },
  AWAITING_FIRST_RUN: { reason: null, action: 'The first scheduled run will happen at the next expected slot; you can also collect manually now.' },
  HEALTHY: { reason: null, action: 'No action needed.' },
});

export function buildMonitoringHealth(i: MonitoringHealthInput): MonitoringHealth {
  const conditions = i.conditions.filter((c) => typeof c.code === 'string' && c.code.length > 0).map((c) => ({ ...c, unresolved: true as const }));
  const licenceUnknown = conditions.some((c) => c.code === LICENCE_UNKNOWN_CODE);
  const other = conditions.filter((c) => c.code !== LICENCE_UNKNOWN_CODE);
  const firstSlotOnly = i.scheduler !== null && i.ledgerRecordCount === 0 && (i.scheduler.state === 'FAILING' || i.scheduler.state === 'OVERDUE') && i.scheduler.consecutiveFailures <= 1 && i.scheduler.lastSuccessAtUtc === null;
  const s = firstSlotOnly && i.scheduler ? { ...i.scheduler, state: 'NEVER_RUN' } : i.scheduler; const staleAfter = i.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const lastMs = s?.lastSuccessAtUtc ? Date.parse(s.lastSuccessAtUtc) : NaN;
  const aged = Number.isFinite(lastMs) && i.nowMs - lastMs > staleAfter;
  let state: MonitoringHealthState; let code: string | null = null;
  if (!i.scheduleEnabled || !i.collectionEnabled) { state = i.everOptedIn || !i.collectionEnabled ? 'DISABLED' : 'NEVER_OPTED_IN'; code = state === 'DISABLED' ? (i.collectionEnabled ? 'SCHEDULE_OFF' : 'COLLECTION_KILL_SWITCH') : null; }
  else if (licenceUnknown || i.licence === 'STALE' || i.licence === 'MALFORMED' || i.licence === 'UNAVAILABLE') { state = 'LICENCE_UNAVAILABLE'; code = licenceUnknown ? LICENCE_UNKNOWN_CODE : `LICENCE_${i.licence}`; }
  else if (i.licence !== 'ENTITLED') { state = 'UNLICENSED'; code = `LICENCE_${i.licence}`; }
  else if (other.length > 0 || (s !== null && (s.state === 'FAILING' || s.state === 'BREAKER_OPEN' || s.state === 'LEDGER_INVALID'))) { state = 'FAILING'; code = other[0]?.code ?? `SCHEDULER_${s?.state ?? 'FAILING'}`; }
  else if (s !== null && s.state === 'OVERDUE') { state = 'OVERDUE'; code = 'SCHEDULE_OVERDUE'; }
  else if (i.evidenceStale || aged) { state = 'STALE'; code = 'EVIDENCE_STALE'; }
  else if (s !== null && s.state === 'PARTIAL') { state = 'PARTIAL'; code = 'RUN_PARTIAL'; }
  else if (s === null || s.state === 'NEVER_RUN' || s.state === 'DISABLED') { state = 'AWAITING_FIRST_RUN'; }
  else state = 'HEALTHY';
  const t = SENTENCES[state];
  const configuration: MonitoringHealthDimensions['configuration'] = (!i.scheduleEnabled || !i.collectionEnabled) ? (i.everOptedIn || !i.collectionEnabled ? 'DISABLED' : 'NEVER_OPTED_IN') : 'ENABLED';
  const licenceAvailability: MonitoringHealthDimensions['licenceAvailability'] = licenceUnknown ? 'UNAVAILABLE' : i.licence === 'STALE' ? 'STALE' : (i.licence === 'MALFORMED' || i.licence === 'UNAVAILABLE') ? 'UNAVAILABLE' : 'AVAILABLE';
  const entitlement: MonitoringHealthDimensions['entitlement'] = licenceAvailability !== 'AVAILABLE' ? 'UNKNOWN' : i.licence === 'ENTITLED' ? 'VALID' : 'NOT_VALID';
  const schedulerExecution: MonitoringHealthDimensions['schedulerExecution'] = configuration !== 'ENABLED' ? 'NOT_APPLICABLE' : s === null ? 'UNKNOWN' : (s.state === 'NEVER_RUN' || s.state === 'DISABLED') ? 'NOT_RUN_YET' : s.state === 'OVERDUE' ? 'OVERDUE' : (s.state === 'FAILING' || s.state === 'BREAKER_OPEN' || s.state === 'LEDGER_INVALID') ? 'FAILING' : (s.state === 'OK' || s.state === 'PARTIAL') ? 'RUNNING_ON_TIME' : 'UNKNOWN';
  const collectionCompletion: MonitoringHealthDimensions['collectionCompletion'] = s === null || s.lastSuccessAtUtc === null ? 'NONE' : s.state === 'PARTIAL' ? 'PARTIAL' : s.state === 'OK' ? 'COMPLETE' : 'UNKNOWN';
  const evidenceFreshness: MonitoringHealthDimensions['evidenceFreshness'] = i.evidenceStale || aged ? 'STALE' : Number.isFinite(lastMs) ? 'CURRENT' : 'UNKNOWN';
  const dimensions: MonitoringHealthDimensions = Object.freeze({ licenceAvailability, entitlement, configuration, schedulerExecution, collectionCompletion, evidenceFreshness });
  return { dimensions, state, healthy: state === 'HEALTHY', lastSuccessfulCollectionAtUtc: s?.lastSuccessAtUtc ?? null, nextExpectedSlotUtc: s?.nextExpectedSlotUtc ?? null, blockageCode: code, blockageReason: t.reason, nextAction: t.action, conditions };
}
