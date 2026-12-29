/**
 * R76 operator-visible pump status record (failure visibility). ONE bounded record of the installation (key `ft:gov:v1:exl:pst:status`, sub-namespace of the EXCEPTION_LEDGER family: 365-day TTL and
 * delete-all already apply) holding, per pump step: the bounded error CODE of the current failure (null = healthy), the count of consecutive failing invocations, the first/last failure instant, the
 * last success instant, and the persisted resume cursor of a paged step. Written ONLY when something changed (a failure, a count, a recovery, a new success, a cursor move, a deferral): an idle pump
 * writes nothing. A failure is never swallowed (the step result is FAILED and the record carries it); a success or a NOT_APPLICABLE probe clears it. No Jira data, no message text, no identity:
 * codes match /^[A-Z0-9_:.-]{1,60}$/. Read by `ft_getCollectionStatus_v1` (the administrator's status panel).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { isRateLimited } from '../../domain/enterprise/kvPort';
import { FEATURE_SWITCHES, featuresOf, type FeatureSwitchName, type FlagsRecord } from '../../domain/enterprise/collection/controlFlags';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import type { HealthCondition } from '../../domain/enterprise/collection/monitoringHealth';

export const PUMP_STATUS_KEY = `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}pst:status`;
export interface StepStatus { code: string | null; count: number; firstFailedAtUtc: string | null; lastFailedAtUtc: string | null; lastSuccessAtUtc: string | null; cursor: string | null }
export interface PumpStatusRecord { v: 1; updatedAtUtc: string; /** Optional steps deferred by the invocation time budget (promoted first next pump). */ deferred: string[]; steps: Record<string, StepStatus> }
/** A healthy step's last-success instant is refreshed at most this often (a recovery from a failure is always recorded at once). */
export const SUCCESS_REFRESH_MS = 86_400_000;
/**
 * R76f bounded write cost: a step that fails AGAIN with the SAME code within this window is coalesced (no write). The condition is never hidden: it stays recorded with its original firstFailedAtUtc, its last
 * recorded instant and the count of RECORDED observations (so the count is a lower bound on invocations, not an exact tally). A new code, a first failure, or a recovery always writes at once.
 */
export const FAILURE_COALESCE_MS = 6 * 3_600_000;
const CODE = /^[A-Z0-9_:.-]{1,60}$/;
const STEP = /^[A-Z]\.[A-Za-z]{2,40}$/;
const empty = (): PumpStatusRecord => ({ v: 1, updatedAtUtc: new Date(0).toISOString(), deferred: [], steps: {} });
const blank = (): StepStatus => ({ code: null, count: 0, firstFailedAtUtc: null, lastFailedAtUtc: null, lastSuccessAtUtc: null, cursor: null });

/** Strict read: anything malformed is treated as no record (the next write replaces it); a read failure propagates (reported, not hidden). */
export async function readPumpStatus(kv: KvStore): Promise<PumpStatusRecord> {
  const raw = (await kv.get(PUMP_STATUS_KEY)) as Partial<PumpStatusRecord> | undefined;
  if (!raw || raw.v !== 1 || typeof raw.steps !== 'object' || raw.steps === null || Array.isArray(raw.steps)) return empty();
  const out = empty(); out.updatedAtUtc = typeof raw.updatedAtUtc === 'string' ? raw.updatedAtUtc : out.updatedAtUtc;
  out.deferred = Array.isArray(raw.deferred) ? raw.deferred.filter((x): x is string => typeof x === 'string' && STEP.test(x)).slice(0, 16) : [];
  for (const [k, s] of Object.entries(raw.steps).slice(0, 24)) {
    if (!STEP.test(k) || !s || typeof s !== 'object') continue;
    const x = s as Partial<StepStatus>;
    out.steps[k] = { code: typeof x.code === 'string' && CODE.test(x.code) ? x.code : null, count: Number.isInteger(x.count) && (x.count as number) >= 0 ? Math.min(x.count as number, 1_000_000) : 0,
      firstFailedAtUtc: typeof x.firstFailedAtUtc === 'string' ? x.firstFailedAtUtc : null, lastFailedAtUtc: typeof x.lastFailedAtUtc === 'string' ? x.lastFailedAtUtc : null, lastSuccessAtUtc: typeof x.lastSuccessAtUtc === 'string' ? x.lastSuccessAtUtc : null,
      cursor: typeof x.cursor === 'string' && x.cursor.length <= 400 ? x.cursor : null };
  }
  return out;
}

/** A bounded, data-free CODE for a thrown error: a platform rate/quota failure is RATE_LIMITED; an error whose message starts with an UPPER_SNAKE token keeps that token; else ERR_<NAME>. */
export function failureCodeOf(e: unknown): string {
  if (isRateLimited(e)) return 'RATE_LIMITED';
  if (e instanceof Error) { const m = /^([A-Z][A-Z0-9_]{2,50})(?::|$)/.exec(e.message); if (m) return m[1]; return `ERR_${e.name.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 40) || 'UNKNOWN'}`; }
  return 'ERR_UNKNOWN';
}

export type StepOutcome = { step: string; status: 'DONE' | 'SKIPPED' | 'FAILED'; detail: string; /** Present for a failure that carries its own bounded code. */ code?: string };
/**
 * Fold one invocation's step results into the record. Pure. DONE sets lastSuccess (refreshed at most daily while healthy) and clears the failure; SKIPPED NOT_APPLICABLE / NOT_DUE clears the failure (nothing left to do) without claiming a success;
 * every other SKIPPED (licence, switch, opt-in, lease held, time budget) leaves the record as it was; FAILED records the code, increments the count and keeps the first failure instant.
 */
export function foldStatus(prev: PumpStatusRecord, results: readonly StepOutcome[], nowIso: string, cursors: Readonly<Record<string, string | null>>, deferred: readonly string[]): { next: PumpStatusRecord; changed: boolean } {
  const next: PumpStatusRecord = { v: 1, updatedAtUtc: prev.updatedAtUtc, deferred: [...deferred].sort(), steps: structuredClone(prev.steps) };
  let changed = JSON.stringify(prev.deferred) !== JSON.stringify(next.deferred);
  for (const r of results) {
    if (!STEP.test(r.step)) continue;
    const s = next.steps[r.step] ?? blank(); const before = JSON.stringify(s);
    if (r.status === 'FAILED') { const c0 = (r.code ?? r.detail.split(':').slice(0, 2).join(':')).toUpperCase().replace(/[^A-Z0-9_:.-]/g, '_').slice(0, 60); const c = CODE.test(c0) ? c0 : 'ERR_UNKNOWN';
      if (s.code === c && s.lastFailedAtUtc !== null && Date.parse(nowIso) - Date.parse(s.lastFailedAtUtc) < FAILURE_COALESCE_MS && !Object.prototype.hasOwnProperty.call(cursors, r.step)) continue;   // same failure, recorded recently: no write, still visible
      s.code = c; s.count = Math.min(s.count + 1, 1_000_000); s.firstFailedAtUtc = s.firstFailedAtUtc ?? nowIso; s.lastFailedAtUtc = nowIso; }
    else if (r.status === 'DONE' && s.code === null && s.lastSuccessAtUtc !== null && Date.parse(nowIso) - Date.parse(s.lastSuccessAtUtc) < SUCCESS_REFRESH_MS) { /* healthy and recently recorded: no write (an idle pump writes nothing) */ }
    else if (r.status === 'DONE') { s.code = null; s.count = 0; s.firstFailedAtUtc = null; s.lastFailedAtUtc = null; s.lastSuccessAtUtc = nowIso; }
    else if (r.detail === 'NOT_APPLICABLE' || r.detail === 'NOT_DUE') { s.code = null; s.count = 0; s.firstFailedAtUtc = null; s.lastFailedAtUtc = null; }
    if (Object.prototype.hasOwnProperty.call(cursors, r.step)) s.cursor = cursors[r.step] ?? null;
    if (JSON.stringify(s) !== before || next.steps[r.step] === undefined && JSON.stringify(s) !== JSON.stringify(blank())) { next.steps[r.step] = s; changed = true; }
  }
  if (changed) next.updatedAtUtc = nowIso;
  return { next, changed };
}

/**
 * R76d: the scheduled context carried NO licence value (UNVERIFIED that Forge scheduled/async contexts carry `license`): paid scheduled work was skipped as unlicensed, and the administrator must see that this may be a platform
 * gap, not a lapse. Written ONLY on the absent path (once per UTC day while it persists; the count shows how long), so a pump that sees a licence pays nothing; R76f: it is NEVER aged out; it clears only when the scheduled pump sees a licence value (clearLicenceContext).
 */
export const LICENCE_CONTEXT_STEP = 'L.licenceContext';
export const LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT = 'LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT';
export async function noteLicenceContext(kv: KvStore, nowMs: number): Promise<'RECORDED' | 'UNCHANGED'> {
  const prev = await readPumpStatus(kv); const s = prev.steps[LICENCE_CONTEXT_STEP]; const nowIso = new Date(nowMs).toISOString();
  if (s && s.code === LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT && s.lastFailedAtUtc !== null && nowMs - Date.parse(s.lastFailedAtUtc) < SUCCESS_REFRESH_MS) return 'UNCHANGED';   // at most one write per UTC day while it persists
  // R76f: the condition is NEVER aged out. Each daily observation keeps firstFailedAtUtc and raises the count; only a recorded recovery (clearLicenceContext) resolves it.
  const { next } = foldStatus(prev, [{ step: LICENCE_CONTEXT_STEP, status: 'FAILED', detail: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT, code: LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT }], nowIso, {}, prev.deferred);
  await writePumpStatus(kv, next); return 'RECORDED';
}
/**
 * R76f RECOVERY of the licence-context condition: called by the scheduled pump when its context DID carry a licence value (whatever its state). One status read; a write ONLY when the condition is recorded, so a healthy
 * pump pays one read and no write. Until this runs the condition stays unresolved and visible.
 */
export async function clearLicenceContext(kv: KvStore, nowMs: number): Promise<'RECOVERED' | 'NONE'> {
  const prev = await readPumpStatus(kv); const s = prev.steps[LICENCE_CONTEXT_STEP];
  if (!s || s.code === null) return 'NONE';
  const { next, changed } = foldStatus(prev, [{ step: LICENCE_CONTEXT_STEP, status: 'DONE', detail: 'LICENCE_SEEN' }], new Date(nowMs).toISOString(), {}, prev.deferred);
  if (!changed) return 'NONE';
  await writePumpStatus(kv, next); return 'RECOVERED';
}

export async function writePumpStatus(kv: KvStore, rec: PumpStatusRecord): Promise<void> { await kv.set(PUMP_STATUS_KEY, rec, { ttl: ttlFor('EXCEPTION_LEDGER') }); }

// ---- administrator-facing view (server-built sentences: the gadget only renders) --------------------------------------------------------------------------------------------------------------------------
/** Steps that maintain data the installation already holds: never switchable. (A test pins this list to the FREE_FLOOR rows of PUMP_STEP_TIERS.) */
export const ESSENTIAL_STEP_NAMES = Object.freeze(['A.reconcileDrafts', 'D.expireDueExceptions', 'H.reconcileRemediationHistory', 'R.sweepRetention', 'P.privacyMaintenance', 'P.backfillPriorityIndex'] as const);
export const FEATURE_CATALOG: Readonly<Record<FeatureSwitchName, { label: string; detail: string }>> = Object.freeze({
  exceptionEvaluation: { label: 'Exception evaluation', detail: 'Turns stored collection results into a list of proposed findings for review. Reads only what FirstTry already stored; changes nothing in Jira.' },
  remediationVerification: { label: 'Automatic fix verification', detail: 'Records, as an automatic observation (not a person\'s approval), that a finding is no longer present in the most recent usable stored collection (a more recent one that cannot be used is named in the step note).' },
  briefingGeneration: { label: 'Management briefing', detail: 'Prepares a weekly briefing for administrators from stored results. It is not sent anywhere.' },
  reevaluation: { label: 'Re-evaluation of verified fixes', detail: 'Checks verified fixes against each new collection and reopens one if the finding returns.' },
  campaignRecurrence: { label: 'Recurring review campaigns', detail: 'Starts the next instance of a recurring review campaign when it is due.' },
});
export interface MonitoringView {
  readonly masterEnabled: boolean; readonly collectionEnabled: boolean;
  readonly masterDetail: string;
  readonly features: ReadonlyArray<{ key: FeatureSwitchName; label: string; detail: string; enabled: boolean }>;
  readonly essentialNote: string;
  readonly steps: ReadonlyArray<{ step: string; essential: boolean; state: 'FAILING' | 'OK'; code: string | null; failures: number; firstFailedAtUtc: string | null; lastSuccessAtUtc: string | null; lastFailedAtUtc: string | null }>;
  readonly deferred: readonly string[]; readonly updatedAtUtc: string | null;
}
/** `_nowMs` is kept for callers; since R76f no condition is aged out by the clock (it resolves only by a recorded recovery). */
export function monitoringView(flags: FlagsRecord, rec: PumpStatusRecord, _nowMs?: number): MonitoringView {
  const f = featuresOf(flags);
  return {
    masterEnabled: flags.scheduleEnabled, collectionEnabled: flags.collectionEnabled,
    masterDetail: flags.scheduleEnabled ? 'Scheduled monitoring is ON: FirstTry collects from Jira on a schedule and runs the features below that are switched on.' : 'Scheduled monitoring is OFF: FirstTry makes no scheduled Jira calls and runs none of the optional features below.',
    features: FEATURE_SWITCHES.map((key) => ({ key, ...FEATURE_CATALOG[key], enabled: f[key] })),
    essentialNote: 'Housekeeping of data FirstTry already holds (retention, recovery of interrupted saves, expiry of exceptions, history integrity) always runs and cannot be switched off.',
    steps: Object.entries(rec.steps).sort(([a], [b]) => (a < b ? -1 : 1)).map(([step, s0]) => { const s = s0; return ({ step, essential: (ESSENTIAL_STEP_NAMES as readonly string[]).includes(step), state: s.code === null ? 'OK' as const : 'FAILING' as const, code: s.code, failures: s.count, firstFailedAtUtc: s.firstFailedAtUtc, lastSuccessAtUtc: s.lastSuccessAtUtc, lastFailedAtUtc: s.lastFailedAtUtc }); }),
    deferred: rec.deferred, updatedAtUtc: rec.updatedAtUtc === new Date(0).toISOString() ? null : rec.updatedAtUtc,
  };
}

/** R76f: every step with an UNRESOLVED failure as a health condition (firstSeen, lastSeen, count). Nothing is aged out by the clock. */
export function healthConditionsOf(rec: PumpStatusRecord): HealthCondition[] {
  return Object.entries(rec.steps).filter(([, s]) => s.code !== null).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([step, s]) => ({ step, code: s.code as string, count: s.count, firstSeenUtc: s.firstFailedAtUtc, lastSeenUtc: s.lastFailedAtUtc, essential: (ESSENTIAL_STEP_NAMES as readonly string[]).includes(step) }));
}
