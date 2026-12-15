/**
 * SCHEDULED BACKUP POLICY (R77, PURE: no I/O, no clock). An unattended backup is NOT an administrator action and NOT a restoration authority:
 *   - it runs under an INSTALLATION-SCOPED STANDING AUTHORISATION that an administrator granted explicitly (who, when, how often, how many to keep, until when, which environment) and that expires (<= 90 days) or is revoked at any time;
 *   - the only operation it carries is SCHEDULED_SNAPSHOT_COLLECTION: a read of Jira and a write of FirstTry's own snapshot. Restoration, approval and every Jira write keep their own governed journey; nothing in this module is consulted by them;
 *   - execution identity is the APP (`app:scheduled-backup`), never an administrator's account; the granting administrator is recorded only as the pseudonymous reference;
 *   - licence: new paid work needs FRESH evidence of an active entitlement from a real source; a lapse stops NEW scheduled snapshots (stored evidence stays readable/exportable);
 *   - bounded failure handling: exponential backoff, suspension after MAX_CONSECUTIVE_FAILURES (an administrator must re-grant), one attempt per period.
 */
import { sha256Hex } from '../canonical';
import type { LicenceEvidence } from '../licenceFreshness';
import { licenceWorkDecision } from '../licenceFreshness';

export const SCHEDULED_OPERATION = 'SCHEDULED_SNAPSHOT_COLLECTION' as const;
export const SCHEDULED_EXECUTOR = 'app:scheduled-backup' as const;
export const DAY_MS = 86_400_000;
export const MAX_AUTH_DAYS = 90; export const MIN_INTERVAL_DAYS = 1; export const MAX_INTERVAL_DAYS = 30; export const MIN_KEEP = 3; export const MAX_KEEP = 28;   // below MAX_STORED_SNAPSHOTS (30): two slots stay free
export const MIN_RETAIN_MS = DAY_MS;   // a recovery point younger than this is never rotated out
export const MAX_CONSECUTIVE_FAILURES = 5; export const BACKOFF_BASE_MS = 15 * 60_000; export const BACKOFF_CAP_MS = 6 * 3_600_000; export const LEASE_MS = 5 * 60_000;

export interface StandingAuthorisation {
  readonly v: 1; readonly operation: typeof SCHEDULED_OPERATION; readonly tenantScope: string; readonly environment: 'staging' | 'production';
  readonly intervalDays: number; readonly keep: number; readonly datasets: readonly string[]; readonly grantedAtMs: number; readonly expiresAtMs: number; readonly grantedBy: string; readonly binding: string;
}
const bindingOf = (a: Omit<StandingAuthorisation, 'binding'>): string => sha256Hex(`ft-scheduled-backup-auth:v1|${a.operation}|${a.tenantScope}|${a.environment}|${a.intervalDays}|${a.keep}|${[...a.datasets].sort().join(',')}|${a.grantedAtMs}|${a.expiresAtMs}|${a.grantedBy}`);
export type GrantInput = { tenantScope: string; environment: 'staging' | 'production'; intervalDays: unknown; keep: unknown; expiresInDays: unknown; datasets: readonly string[]; grantedBy: string | null; nowMs: number };
export function grantStandingAuthorisation(i: GrantInput): { ok: true; value: StandingAuthorisation } | { ok: false; code: string } {
  if (!i.grantedBy) return { ok: false, code: 'GRANTING_ACTOR_NOT_ATTRIBUTABLE' };   // an authorisation nobody can be named for is never created
  if (!Number.isInteger(i.intervalDays) || (i.intervalDays as number) < MIN_INTERVAL_DAYS || (i.intervalDays as number) > MAX_INTERVAL_DAYS) return { ok: false, code: 'INTERVAL_DAYS_INVALID' };
  if (!Number.isInteger(i.keep) || (i.keep as number) < MIN_KEEP || (i.keep as number) > MAX_KEEP) return { ok: false, code: 'KEEP_INVALID' };
  if (!Number.isInteger(i.expiresInDays) || (i.expiresInDays as number) < 1 || (i.expiresInDays as number) > MAX_AUTH_DAYS) return { ok: false, code: 'EXPIRY_INVALID' };
  if (i.datasets.length === 0) return { ok: false, code: 'DATASETS_INVALID' };
  const base = { v: 1 as const, operation: SCHEDULED_OPERATION, tenantScope: i.tenantScope, environment: i.environment, intervalDays: i.intervalDays as number, keep: i.keep as number, datasets: [...i.datasets].sort(), grantedAtMs: i.nowMs, expiresAtMs: i.nowMs + (i.expiresInDays as number) * DAY_MS, grantedBy: i.grantedBy };
  return { ok: true, value: Object.freeze({ ...base, binding: bindingOf(base) }) };
}
/** null = valid for this installation and environment at `nowMs`; otherwise the refusal code. A copy on another installation or environment, an edited field or an expired record never verifies. */
export function verifyStandingAuthorisation(a: unknown, tenantScope: string, environment: string, nowMs: number): string | null {
  const x = a as Partial<StandingAuthorisation> | null; if (!x || typeof x !== 'object' || x.v !== 1 || x.operation !== SCHEDULED_OPERATION) return 'AUTHORISATION_ABSENT_OR_WRONG_OPERATION';
  if (typeof x.binding !== 'string' || !Array.isArray(x.datasets) || typeof x.grantedBy !== 'string' || !Number.isInteger(x.grantedAtMs) || !Number.isInteger(x.expiresAtMs) || !Number.isInteger(x.intervalDays) || !Number.isInteger(x.keep)) return 'AUTHORISATION_MALFORMED';
  if (x.tenantScope !== tenantScope) return 'AUTHORISATION_OTHER_INSTALLATION'; if (x.environment !== environment) return 'AUTHORISATION_OTHER_ENVIRONMENT';
  if (bindingOf(x as StandingAuthorisation) !== x.binding) return 'AUTHORISATION_BINDING_INVALID'; if (nowMs >= (x.expiresAtMs as number)) return 'AUTHORISATION_EXPIRED'; if (nowMs < (x.grantedAtMs as number)) return 'AUTHORISATION_NOT_YET_VALID';
  if ((x.intervalDays as number) < MIN_INTERVAL_DAYS || (x.intervalDays as number) > MAX_INTERVAL_DAYS || (x.keep as number) < MIN_KEEP || (x.keep as number) > MAX_KEEP) return 'AUTHORISATION_OUT_OF_BOUNDS';
  return null;
}
export interface ScheduleState { readonly consecutiveFailures: number; readonly nextAttemptAtMs: number; readonly lastSuccessAtMs: number | null; readonly lastFailureCode: string | null; readonly lastRunId: string | null }
export const INITIAL_STATE: ScheduleState = Object.freeze({ consecutiveFailures: 0, nextAttemptAtMs: 0, lastSuccessAtMs: null, lastFailureCode: null, lastRunId: null });
export const periodOf = (nowMs: number, intervalDays: number): number => Math.floor(nowMs / (intervalDays * DAY_MS));
/** attempt 0 is the plain period id; a retry after a failed attempt gets its own id (an incomplete snapshot keeps its id) */
export const requestIdOf = (intervalDays: number, period: number, attempt = 0): string => `sched-${intervalDays}d-${period}${attempt > 0 ? `-r${attempt}` : ''}`;
export const afterFailure = (s: ScheduleState, nowMs: number, code: string): ScheduleState => ({ ...s, consecutiveFailures: s.consecutiveFailures + 1, lastFailureCode: code.slice(0, 80), nextAttemptAtMs: nowMs + Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** s.consecutiveFailures) });
export const afterSuccess = (s: ScheduleState, nowMs: number, runId: string): ScheduleState => ({ consecutiveFailures: 0, nextAttemptAtMs: 0, lastSuccessAtMs: nowMs, lastFailureCode: null, lastRunId: runId });

export type TickDecision = { readonly action: 'RUN'; readonly period: number; readonly requestId: string } | { readonly action: 'SKIP'; readonly reason: string };
/** One tick of the (hourly) trigger: runs at most once per period, never on a lapsed or unverifiable licence, never on a suspended, expired or foreign authorisation. */
export function decideTick(i: { auth: unknown; tenantScope: string; environment: string; nowMs: number; state: ScheduleState; licence: { evidence: LicenceEvidence; entitlement: { readonly state: string; readonly reason: string } } }): TickDecision {
  const bad = verifyStandingAuthorisation(i.auth, i.tenantScope, i.environment, i.nowMs); if (bad) return { action: 'SKIP', reason: bad };
  const a = i.auth as StandingAuthorisation;
  if (i.state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return { action: 'SKIP', reason: 'SUSPENDED_AFTER_FAILURES' };
  const ev = i.licence.evidence; if (ev.status !== 'FRESH' || ev.source === 'NONE' || ev.source === 'TEST_INJECTION') return { action: 'SKIP', reason: 'LICENCE_EVIDENCE_NOT_FRESH' };
  if (!licenceWorkDecision(i.licence.entitlement, 'NEW_PAID_WORK').allowed) return { action: 'SKIP', reason: 'LICENCE_NOT_ACTIVE' };
  if (i.nowMs < i.state.nextAttemptAtMs) return { action: 'SKIP', reason: 'BACKOFF' };
  const period = periodOf(i.nowMs, a.intervalDays);
  if (i.state.lastSuccessAtMs !== null && periodOf(i.state.lastSuccessAtMs, a.intervalDays) >= period) return { action: 'SKIP', reason: 'NOT_DUE' };
  return { action: 'RUN', period, requestId: requestIdOf(a.intervalDays, period, i.state.consecutiveFailures) };
}
