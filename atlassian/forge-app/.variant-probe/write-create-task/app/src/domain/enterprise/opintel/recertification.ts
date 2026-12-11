/**
 * Access-review recertification state machine (R77 OPINTEL, XP07/F03 family). PURE: no clock (time is a parameter), no storage, no Jira call.
 *
 * The existing campaign module runs ONE review campaign (item assignment, decisions, completion, recurrence of the campaign itself). This module adds what a campaign does not hold: the state of each
 * ENTITLEMENT (an opaque stable key such as a grant id) ACROSS cycles. It consumes the decisions the existing decision ledger already records (outcome vocabulary of decisions/constants.ts:
 * CONFIRM_ACCESS, REVOKE_REQUESTED, ACCEPT_RISK, DEFER; other outcomes are not recertification outcomes and are counted as ignored) and presence observations from later committed runs.
 *
 *   NEVER_CERTIFIED -> CERTIFIED (CONFIRM_ACCESS, valid certValidityDays) -> DUE (inside dueWindowDays of expiry) -> OVERDUE (past expiry)
 *   REVOKE_REQUESTED -> REVOKE_PENDING -> REVOKE_VERIFIED (a LATER complete observation shows it absent) | REVOKE_NOT_EFFECTIVE (still present after revokeGraceDays)
 *   DEFER -> DEFERRED (until deferMaxDays) -> OVERDUE;  ACCEPT_RISK (approved) -> RISK_ACCEPTED (valid certValidityDays) -> DUE/OVERDUE
 * A revocation is VERIFIED only by an observation taken after the decision from a COMPLETE evaluation that shows the entitlement absent; an unevaluated or incomplete observation never verifies it.
 * REVOKE_VERIFIED is the only state that reports a revocation as done. A request, an approval or a recommendation is not a revocation, and nothing here changes Jira.
 */
import type { ActorRef } from '../actorRef';
import { parseUtcIso } from '../canonical';
import { isFail, buildRecommendation, type Proposal, type Recommendation } from './controlEngine';

export const RECERT_OUTCOMES = ['CONFIRM_ACCESS', 'REVOKE_REQUESTED', 'ACCEPT_RISK', 'DEFER'] as const;
export type RecertOutcome = typeof RECERT_OUTCOMES[number];
export const RECERT_STATES = ['NEVER_CERTIFIED', 'CERTIFIED', 'DUE', 'OVERDUE', 'REVOKE_PENDING', 'REVOKE_VERIFIED', 'REVOKE_NOT_EFFECTIVE', 'DEFERRED', 'RISK_ACCEPTED', 'NO_LONGER_PRESENT'] as const;
export type RecertState = typeof RECERT_STATES[number];
export interface RecertPolicy { readonly certValidityDays: number; readonly dueWindowDays: number; readonly revokeGraceDays: number; readonly deferMaxDays: number }
export const DEFAULT_RECERT_POLICY: RecertPolicy = Object.freeze({ certValidityDays: 90, dueWindowDays: 14, revokeGraceDays: 14, deferMaxDays: 30 });
export interface Entitlement { readonly key: string; readonly label: string | null; readonly change: Proposal['change'] }
export interface RecertEvent { readonly key: string; readonly outcome: string; readonly decidedAtUtc: string; readonly approved: boolean }
/** present: true/false from a COMPLETE evaluation; null = not evaluated or incomplete (never treated as absent). */
export interface PresenceObservation { readonly key: string; readonly present: boolean | null; readonly observedAtUtc: string }
export interface RecertRow { readonly key: string; readonly label: string | null; readonly state: RecertState; readonly since: string | null; readonly nextDueUtc: string | null; readonly reasons: readonly string[] }
export interface RecertReport {
  readonly status: 'EVALUATED' | 'POLICY_INVALID' | 'TIME_INVALID';
  readonly rows: readonly RecertRow[]; readonly byState: Readonly<Record<string, number>>;
  readonly ignoredEvents: number; readonly futureDatedEvents: number; readonly unknownKeyEvents: number;
  readonly nextCycleCandidates: readonly string[]; readonly nextCycleDueUtc: string | null; readonly revokeVerified: number; readonly statement: string;
}
export const RECERT_STATEMENT = 'State per entitlement across review cycles. A revocation counts as done only when a later complete observation shows the entitlement absent. Requests, approvals and recommendations are not revocations. Who holds an entitlement is not stored; entitlements are opaque keys.';
const DAY = 86_400_000;
const validPolicy = (p: RecertPolicy): boolean => [p.certValidityDays, p.dueWindowDays, p.revokeGraceDays, p.deferMaxDays].every((n) => Number.isInteger(n) && n >= 1 && n <= 730) && p.dueWindowDays < p.certValidityDays;
const iso = (ms: number): string => new Date(ms).toISOString();

export function evaluateRecertification(i: { entitlements: readonly Entitlement[]; events: readonly RecertEvent[]; observations: readonly PresenceObservation[]; policy?: RecertPolicy; nowUtc: string }): RecertReport {
  const empty = (status: RecertReport['status']): RecertReport => ({ status, rows: [], byState: {}, ignoredEvents: 0, futureDatedEvents: 0, unknownKeyEvents: 0, nextCycleCandidates: [], nextCycleDueUtc: null, revokeVerified: 0, statement: RECERT_STATEMENT });
  const policy = i.policy ?? DEFAULT_RECERT_POLICY; if (!validPolicy(policy)) return empty('POLICY_INVALID');
  const now = parseUtcIso(i.nowUtc); if (now === null) return empty('TIME_INVALID');
  const known = new Set(i.entitlements.map((e) => e.key)); let ignored = 0, future = 0, unknownKey = 0;
  const latest = new Map<string, { outcome: RecertOutcome; at: number; approved: boolean }>();
  for (const ev of i.events) {
    const at = parseUtcIso(ev.decidedAtUtc);
    if (!(RECERT_OUTCOMES as readonly string[]).includes(ev.outcome) || at === null) { ignored++; continue; }
    if (at > now) { future++; continue; }
    if (!known.has(ev.key)) { unknownKey++; }
    const cur = latest.get(ev.key); if (!cur || at >= cur.at) latest.set(ev.key, { outcome: ev.outcome as RecertOutcome, at, approved: ev.approved === true });
  }
  const obs = new Map<string, Array<{ present: boolean | null; at: number }>>();
  for (const o of i.observations) { const at = parseUtcIso(o.observedAtUtc); if (at === null || at > now) continue; obs.set(o.key, [...(obs.get(o.key) ?? []), { present: o.present, at }]); }
  const rows: RecertRow[] = [];
  const keys = [...new Set([...known, ...latest.keys()])].sort();
  const labelOf = new Map(i.entitlements.map((e) => [e.key, e.label]));
  for (const key of keys) {
    const ev = latest.get(key); const label = labelOf.get(key) ?? null; const os = (obs.get(key) ?? []).sort((a, b) => a.at - b.at);
    const row = (state: RecertState, since: number | null, nextDue: number | null, ...reasons: string[]): void => { rows.push({ key, label, state, since: since === null ? null : iso(since), nextDueUtc: nextDue === null ? null : iso(nextDue), reasons }); };
    if (!ev) { row(known.has(key) ? 'NEVER_CERTIFIED' : 'NO_LONGER_PRESENT', null, null, known.has(key) ? 'NO_RECERTIFICATION_DECISION' : 'DECISION_FOR_UNKNOWN_ENTITLEMENT'); continue; }
    const after = os.filter((o) => o.at > ev.at);
    if (ev.outcome === 'REVOKE_REQUESTED') {
      const absent = after.find((o) => o.present === false), stillPresent = after.filter((o) => o.present === true);
      if (absent) { row('REVOKE_VERIFIED', absent.at, null, 'LATER_COMPLETE_OBSERVATION_ABSENT'); continue; }
      if (!known.has(key)) { row('NO_LONGER_PRESENT', ev.at, null, 'NOT_IN_CURRENT_ENTITLEMENTS_NOT_OBSERVED_ABSENT'); continue; }
      const grace = ev.at + policy.revokeGraceDays * DAY;
      if (now > grace && stillPresent.length > 0) row('REVOKE_NOT_EFFECTIVE', ev.at, null, 'STILL_PRESENT_AFTER_GRACE');
      else row('REVOKE_PENDING', ev.at, grace, after.length === 0 ? 'NO_LATER_OBSERVATION' : after.every((o) => o.present === null) ? 'LATER_OBSERVATION_NOT_EVALUATED' : 'AWAITING_REMOVAL');
      continue;
    }
    if (!known.has(key)) { row('NO_LONGER_PRESENT', ev.at, null, 'NOT_IN_CURRENT_ENTITLEMENTS'); continue; }
    if (ev.outcome === 'DEFER') { const until = ev.at + policy.deferMaxDays * DAY; row(now > until ? 'OVERDUE' : 'DEFERRED', ev.at, until, now > until ? 'DEFER_LIMIT_PASSED' : 'DEFERRED_WITHIN_LIMIT'); continue; }
    if (ev.outcome === 'ACCEPT_RISK' && !ev.approved) { row('DUE', ev.at, ev.at, 'RISK_ACCEPTANCE_NOT_APPROVED'); continue; }
    const expiry = ev.at + policy.certValidityDays * DAY; const okState: RecertState = ev.outcome === 'ACCEPT_RISK' ? 'RISK_ACCEPTED' : 'CERTIFIED';
    if (now > expiry) row('OVERDUE', ev.at, expiry, 'CERTIFICATION_EXPIRED');
    else if (now > expiry - policy.dueWindowDays * DAY) row('DUE', ev.at, expiry, 'INSIDE_DUE_WINDOW');
    else row(okState, ev.at, expiry);
  }
  const byState: Record<string, number> = {}; for (const r of rows) byState[r.state] = (byState[r.state] ?? 0) + 1;
  const candidateStates: ReadonlySet<RecertState> = new Set<RecertState>(['NEVER_CERTIFIED', 'DUE', 'OVERDUE', 'REVOKE_NOT_EFFECTIVE']);
  const cands = rows.filter((r) => candidateStates.has(r.state)).map((r) => r.key);
  const dues = rows.filter((r) => r.nextDueUtc !== null && r.state !== 'REVOKE_VERIFIED' && r.state !== 'NO_LONGER_PRESENT').map((r) => r.nextDueUtc as string).sort();
  return { status: 'EVALUATED', rows, byState: Object.fromEntries(Object.entries(byState).sort(([a], [b]) => (a < b ? -1 : 1))), ignoredEvents: ignored, futureDatedEvents: future, unknownKeyEvents: unknownKey, nextCycleCandidates: cands, nextCycleDueUtc: dues[0] ?? null, revokeVerified: byState.REVOKE_VERIFIED ?? 0, statement: RECERT_STATEMENT };
}

/** RECERT_REVOKE recommendations for entitlements whose revocation was requested but is pending or not effective. Executable only when the entitlement supplied an exact non-person change. */
export function recertToRecommendations(report: RecertReport, entitlements: readonly Entitlement[], evidenceHash: string, proposedBy: ActorRef, nowUtc: string): { recommendations: Recommendation[]; refused: Array<{ code: string; key: string }> } {
  const recs: Recommendation[] = []; const refused: Array<{ code: string; key: string }> = []; const byKey = new Map(entitlements.map((e) => [e.key, e]));
  for (const r of report.rows) {
    if (r.state !== 'REVOKE_PENDING' && r.state !== 'REVOKE_NOT_EFFECTIVE') continue;
    const e = byKey.get(r.key); const change = e?.change ?? null;
    const out = buildRecommendation({ kind: 'RECERT_REVOKE', intent: change ? 'REVOKE_ACCESS' : 'REVIEW_ONLY', subject: { section: 'recertification', id: r.key, name: r.label },
      basis: { source: 'RECERTIFICATION', evidenceHash, fromRef: r.since, toRef: null }, rationale: r.state === 'REVOKE_NOT_EFFECTIVE' ? 'Revocation was requested in a review but the entitlement is still present after the grace period.' : 'Revocation was requested in a review and has not been observed as removed.',
      evidence: [`state ${r.state}`, ...r.reasons], limitations: [RECERT_STATEMENT, change ? 'Removal needs the governed lane and a different approver; the request alone removes nothing.' : 'No exact change was supplied, so this is a review item.'],
      ...(change ? { change } : {}), proposedBy, nowUtc });
    if (isFail(out)) refused.push({ code: out.code, key: r.key.slice(0, 100) }); else recs.push(out.rec);
  }
  return { recommendations: recs, refused };
}
