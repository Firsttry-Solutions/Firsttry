/**
 * Governance by exception, part 1: the FindingLedger (pure; no clock, no storage, no egress, no write scope).
 *
 * Two keys. identityKey = `<findingId>:<projectId>` (the repo's findingIdentityOf) correlates one finding across runs. fingerprint = sha256(findingId, projectId,
 * MATERIAL facts): volatile keys (*At, *AtUtc, *Utc, *Ms, *Timestamp) are dropped and arrays have set semantics, so ordering and timestamps never change it. It is
 * built from a canonical JSON array, never a joined string, so ("a:b","c") and ("a","b:c") cannot collide. Same fingerprint + same state = no new candidate.
 *
 * States: NEW, UNCHANGED, WORSENED, IMPROVED, RESOLVED_OBSERVED, RECURRED, EXCEPTION_ACCEPTED, EXCEPTION_EXPIRED_OPEN, NOT_EVALUATED.
 * Rules (each pinned by tests/domain/enterprise/exceptions):
 *  - RESOLVED_OBSERVED only when the finding is ABSENT from a COMPARABLE, COMPLETE-coverage, FRESH observation whose evaluated scopes include it. Absence of data
 *    never resolves: it gives NOT_EVALUATED and the last severity/exposure are kept.
 *  - A non-comparable observation can raise severity/exposure but never lower it, and never adopts an unverifiable improvement.
 *  - WORSENED = severity up, exposure up, or (comparable) the project's access WIDENED per drift. Under an ACTIVE exception worsening is measured against the baseline
 *    recorded when the exception took effect, so an accepted risk that gets worse is surfaced. An exception that expired, or vanished while the risk is open, gives
 *    EXCEPTION_EXPIRED_OPEN (sticky until resolved or a new exception is active). RESOLVED_OBSERVED then present again = RECURRED.
 *  - Candidates (the only thing downstream delivery may use) are emitted per TRANSITION, so an unchanged repeat is deduplicated. ALWAYS surfaced, never suppressed:
 *    WORSENED, EXCEPTION_EXPIRED_OPEN, escalation (every run), NEW/RECURRED of a critical-class finding, critical NOT_EVALUATED, coverage degradation.
 *    Critical class = CRITICAL or HIGH. Every suppression is returned with a reason (auditable); `assertSuppressionAllowed` is the hard guard.
 *  - Clock regression (observedAt before the ledger's last observation) is refused; the same runId is an idempotent replay.
 */
import { canonicalStringify } from '../../../utils/canonicalJson';
import { sha256Hex, parseUtcIso, MAX_JSON_DEPTH, type JsonValue } from '../canonical';
import { validateEvidenceRef, type EvidenceRef } from '../evidenceRef';
import { effectiveRiskStatus, DEFAULT_VERIFICATION_MAX_AGE_MS, type ExceptionTerm } from '../exceptionStatus';
import { findingIdentityOf } from '../../../resolvers/findingLifecycle';
import type { DriftResult } from '../drift/driftEngine';
import { deriveEscalation, escalationWorsened, type EscalationPolicy, type EscalationRatchet, type HumanEscalation } from './escalation';
import { materialFactsHash, materialityRuleFor, validateFacts, type MaterialityRule } from './materiality';

import { SEVERITIES, isSeverity, severityOrderIndex, type Severity } from '../severity';
export { SEVERITIES };
export type { Severity };
export const SEVERITY_ORDER: Readonly<Record<Severity, number>> = Object.freeze({ CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 });
export const isCriticalClass = (s: Severity): boolean => s === 'CRITICAL' || s === 'HIGH';
export const LEDGER_STATES = ['NEW', 'UNCHANGED', 'WORSENED', 'IMPROVED', 'RESOLVED_OBSERVED', 'RECURRED', 'EXCEPTION_ACCEPTED', 'EXCEPTION_EXPIRED_OPEN', 'NOT_EVALUATED'] as const;
export type LedgerState = typeof LEDGER_STATES[number];
export const MAX_LEDGER_ENTRIES = 50_000;
export const MAX_OBSERVED_FINDINGS = 20_000;
/** Bounds one entry's size (the persisted bucket budget is computed on it): at most 32 limitation keys of at most 80 characters. */
export const MAX_LIMITATION_KEYS = 32;
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const COVERAGE_RANK = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2 } as const;
export type CoverageLevel = keyof typeof COVERAGE_RANK;

export interface ObservedFinding { readonly findingId: string; readonly projectId: string; readonly severity: Severity; /** Integer >= 0, higher = more exposed. */ readonly exposure: number; /** MATERIAL facts only. */ readonly facts: JsonValue; /** A verified deadline (exception expiry, review deadline) set by the observation builder from stored records; never client input. */ readonly deadlineUtc?: string | null; readonly limitationKeys?: readonly string[] }
export interface ObservationCoverage { readonly state: CoverageLevel; readonly unknownScopes: readonly string[] }
export interface Observation {
  readonly runId: string; readonly observedAtUtc: string; readonly evidence: EvidenceRef;
  /** From the drift gate: NOT_COMPARABLE means no improvement/resolution may be claimed. */
  readonly comparison: 'COMPARABLE' | 'NOT_COMPARABLE';
  readonly coverage: ObservationCoverage;
  /** identityKeys (findingIdentityOf) that were evaluated this run, whether they failed or passed. Only these can be RESOLVED_OBSERVED. */
  readonly evaluatedScopes: readonly string[];
  readonly findings: readonly ObservedFinding[];
  readonly passingCount: number;
  readonly widenedProjectIds?: readonly string[];
  readonly exceptions?: readonly ExceptionTerm[];
}
/**
 * Hardened evaluation (R72). Without a context the ledger keeps its R71 behaviour (global fingerprint rule, an escalation candidate on every run): that path is deprecated and
 * is not reachable from `evaluateAndPersist`. With a context: per-class materiality (materiality.ts), escalation DERIVED from the policy, verified facts and human records
 * (escalation.ts), and an escalation notification only when the situation got worse than what was last notified (a ratchet).
 */
export interface EvalContext {
  readonly policy: EscalationPolicy;
  readonly humanEscalations: ReadonlyMap<string, readonly HumanEscalation[]>;
  readonly materiality?: Readonly<Record<string, MaterialityRule>>;
}
export const comparisonOf = (d: DriftResult): Observation['comparison'] => (d.status === 'COMPARED' ? 'COMPARABLE' : 'NOT_COMPARABLE');
export const widenedProjectIds = (d: DriftResult): string[] => [...new Set(d.items.filter(i => i.direction === 'WIDENED' && i.projectId !== null).map(i => i.projectId as string))].sort();

export interface LedgerEntry {
  readonly identityKey: string; readonly findingId: string; readonly projectId: string; readonly fingerprint: string; readonly factsHash: string;
  readonly severity: Severity; readonly exposure: number; readonly state: LedgerState; readonly escalation: boolean;
  readonly firstSeenUtc: string; readonly lastObservedUtc: string; readonly lastChangedUtc: string; readonly occurrences: number;
  readonly acceptedBaseline: { readonly severity: Severity; readonly exposure: number } | null;
  readonly previous: { readonly state: LedgerState; readonly severity: Severity; readonly exposure: number; readonly factsChanged: boolean } | null;
  readonly limitationKeys: readonly string[];
  /** Hardened mode only: what the last escalation notification covered (a ratchet: a new notification is due only when this is exceeded). */
  readonly escalationState?: EscalationRatchet | null;
}
export interface Ledger {
  readonly schemaVersion: 1; readonly version: number; readonly lastRunId: string | null; readonly lastObservedAtUtc: string | null;
  readonly coverage: ObservationCoverage; readonly passingCount: number; readonly entries: Readonly<Record<string, LedgerEntry>>;
}
export const emptyLedger = (): Ledger => ({ schemaVersion: 1, version: 0, lastRunId: null, lastObservedAtUtc: null, coverage: { state: 'COMPLETE', unknownScopes: [] }, passingCount: 0, entries: {} });

export type CandidateKind = LedgerState | 'ESCALATION' | 'COVERAGE_DEGRADED';
export interface NotificationCandidate { readonly id: string; readonly identityKey: string; readonly fingerprint: string | null; readonly kind: CandidateKind; readonly severity: Severity | null; readonly escalation: boolean; readonly runId: string; readonly observedAtUtc: string; /** Why an ESCALATION candidate exists (derived reasons). */ readonly reasons?: readonly string[] }
export const SUPPRESSION_REASONS = ['QUIET_UNCHANGED_NONCRITICAL', 'ALREADY_SURFACED_UNCHANGED', 'DUPLICATE_ALREADY_SURFACED', 'EXCEPTION_ACTIVE_NO_WORSENING', 'INFORMATIONAL_NO_ACTION', 'NOT_EVALUATED_LISTED_IN_VIEW', 'COVERAGE_UNCHANGED_SHOWN_IN_VIEW', 'ESCALATION_ALREADY_NOTIFIED'] as const;
export type SuppressionReason = typeof SUPPRESSION_REASONS[number];
export interface SuppressionRecord { readonly identityKey: string; readonly fingerprint: string | null; readonly state: CandidateKind; readonly reason: SuppressionReason; readonly runId: string }
export type ApplyStatus = 'APPLIED' | 'IDEMPOTENT_REPLAY' | 'CLOCK_REGRESSION' | 'INVALID' | 'CAPACITY_EXCEEDED';
export interface ApplyResult { readonly status: ApplyStatus; readonly reasons: readonly string[]; readonly ledger: Ledger; readonly candidates: readonly NotificationCandidate[]; readonly suppressed: readonly SuppressionRecord[] }

// ---- fingerprint ---------------------------------------------------------------------------------------------------------------------------------

const VOLATILE = /(At|AtUtc|Utc|Ms|Timestamp|timestamp)$/;
function normalise(v: JsonValue, depth: number): JsonValue {
  if (depth > MAX_JSON_DEPTH) throw new Error('FACTS_TOO_DEEP');
  if (Array.isArray(v)) return v.map(x => normalise(x, depth + 1)).sort((a, b) => { const x = canonicalStringify(a), y = canonicalStringify(b); return x < y ? -1 : x > y ? 1 : 0; });
  if (v && typeof v === 'object') { const o: { [k: string]: JsonValue } = {}; for (const k of Object.keys(v).sort()) if (!VOLATILE.test(k)) o[k] = normalise(v[k], depth + 1); return o; }
  return v;
}
export function factsHashOf(facts: JsonValue): string { return sha256Hex(canonicalStringify(normalise(facts, 0))); }
export const fingerprintOf = (findingId: string, projectId: string, factsHash: string): string => `fp_${sha256Hex(canonicalStringify([findingId, projectId, factsHash])).slice(0, 40)}`;

// ---- guard ---------------------------------------------------------------------------------------------------------------------------------------

export interface SurfaceFacts { readonly state: CandidateKind; readonly critical: boolean; readonly escalation: boolean; readonly transition: boolean; readonly sameStateAndFingerprintAsBefore: boolean; /** Hardened mode: the escalation is identical to or lower than what was already notified. The condition stays in the view. */ readonly escalationAlreadyNotified?: boolean }
export const mustSurface = (s: SurfaceFacts): boolean => s.escalation || s.state === 'WORSENED' || s.state === 'EXCEPTION_EXPIRED_OPEN' || s.state === 'COVERAGE_DEGRADED' || s.state === 'ESCALATION'
  || ((s.state === 'NEW' || s.state === 'RECURRED' || s.state === 'NOT_EVALUATED') && s.critical);
/** Hard rule: a must-surface item is suppressed ONLY as a duplicate of an identical, already-surfaced condition, and an escalation never. Throws otherwise. */
export function assertSuppressionAllowed(s: SurfaceFacts, reason: SuppressionReason): void {
  if (s.escalation || s.state === 'ESCALATION') {
    if (!(s.escalationAlreadyNotified === true && reason === 'ESCALATION_ALREADY_NOTIFIED' && !s.transition)) throw new Error('SUPPRESSION_FORBIDDEN:ESCALATION');
    return;
  }
  if (!mustSurface(s)) return;
  if (s.transition) throw new Error(`SUPPRESSION_FORBIDDEN:${s.state}:TRANSITION`);
  if (reason !== 'DUPLICATE_ALREADY_SURFACED' && reason !== 'ALREADY_SURFACED_UNCHANGED') throw new Error(`SUPPRESSION_FORBIDDEN:${s.state}:${reason}`);
  if (!s.sameStateAndFingerprintAsBefore) throw new Error(`SUPPRESSION_FORBIDDEN:${s.state}:NOT_IDENTICAL`);
}

// ---- update --------------------------------------------------------------------------------------------------------------------------------------

const fail = (status: ApplyStatus, ledger: Ledger, ...reasons: string[]): ApplyResult => ({ status, reasons, ledger, candidates: [], suppressed: [] });
const maxSev = (a: Severity, b: Severity): Severity => (SEVERITY_ORDER[a] <= SEVERITY_ORDER[b] ? a : b);
const sortStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const CLIENT_ESCALATION_FIELDS = ['escalationRequired', 'escalation', 'escalate', 'urgency'] as const;
export function validateObservation(o: Observation, ctx?: EvalContext): string | null {
  if (!o || typeof o !== 'object' || typeof o.runId !== 'string' || o.runId.trim() === '' || parseUtcIso(o.observedAtUtc) === null) return 'OBSERVATION_INVALID';
  if (!validateEvidenceRef(o.evidence).ok) return 'EVIDENCE_INVALID';
  if ((o.comparison !== 'COMPARABLE' && o.comparison !== 'NOT_COMPARABLE') || !o.coverage || !(o.coverage.state in COVERAGE_RANK) || !Array.isArray(o.coverage.unknownScopes) || !Array.isArray(o.evaluatedScopes) || !Array.isArray(o.findings)) return 'OBSERVATION_INVALID';
  if (!Number.isInteger(o.passingCount) || o.passingCount < 0) return 'PASSING_COUNT_INVALID';
  if (o.findings.length > MAX_OBSERVED_FINDINGS) return 'TOO_MANY_FINDINGS';
  const seen = new Set<string>();
  for (const f of o.findings) {
    if (f && typeof f === 'object' && CLIENT_ESCALATION_FIELDS.some(k => Object.prototype.hasOwnProperty.call(f, k))) return 'ESCALATION_FIELD_REFUSED';
    if (!f || !ID_RE.test(f.findingId) || !ID_RE.test(f.projectId) || !isSeverity(f.severity) || !Number.isInteger(f.exposure) || f.exposure < 0) return 'FINDING_INVALID';
    const k = findingIdentityOf(f.findingId, f.projectId);
    if (seen.has(k)) return 'FINDING_DUPLICATE_IDENTITY';
    seen.add(k);
    try { if (ctx) validateFacts(f.facts, materialityRuleFor(f.findingId, ctx.materiality)); else normalise(f.facts, 0); canonicalStringify(f.facts); } catch { return 'FACTS_INVALID'; }
    if (f.limitationKeys !== undefined && (!Array.isArray(f.limitationKeys) || f.limitationKeys.length > MAX_LIMITATION_KEYS || f.limitationKeys.some(k => typeof k !== 'string' || k.length > 80))) return 'LIMITATION_KEYS_INVALID';
    if (f.deadlineUtc !== undefined && f.deadlineUtc !== null && parseUtcIso(f.deadlineUtc) === null) return 'DEADLINE_INVALID';
  }
  return null;
}

export function applyObservation(ledger: Ledger, obs: Observation, ctx?: EvalContext): ApplyResult {
  const bad = validateObservation(obs, ctx);
  if (bad) return fail('INVALID', ledger, bad);
  if (ledger.lastRunId === obs.runId) return fail('IDEMPOTENT_REPLAY', ledger);
  const nowMs = parseUtcIso(obs.observedAtUtc) as number;
  if (ledger.lastObservedAtUtc !== null && nowMs < (parseUtcIso(ledger.lastObservedAtUtc) as number)) return fail('CLOCK_REGRESSION', ledger, 'OBSERVED_BEFORE_LAST_OBSERVATION');

  const comparable = obs.comparison === 'COMPARABLE';
  const collected = parseUtcIso(obs.evidence.collectedAtUtc) as number;
  const fresh = collected <= nowMs && nowMs - collected <= DEFAULT_VERIFICATION_MAX_AGE_MS;
  const canResolve = comparable && obs.coverage.state === 'COMPLETE' && fresh;
  const evaluated = new Set(obs.evaluatedScopes), widened = new Set(obs.widenedProjectIds ?? []);
  const excByKey = new Map<string, ExceptionTerm[]>();
  for (const e of obs.exceptions ?? []) if (e && typeof e.findingId === 'string' && typeof e.projectId === 'string') { const k = findingIdentityOf(e.findingId, e.projectId); (excByKey.get(k) ?? excByKey.set(k, []).get(k) as ExceptionTerm[]).push(e); }

  const entries: Record<string, LedgerEntry> = { ...ledger.entries };
  const candidates: NotificationCandidate[] = [], suppressed: SuppressionRecord[] = [];
  const emit = (e: { identityKey: string; fingerprint: string | null; severity: Severity | null; escalation: boolean; escalationState?: EscalationRatchet | null }, kind: CandidateKind): void => {
    candidates.push({ id: `cand_${sha256Hex(canonicalStringify([obs.runId, e.identityKey, kind, e.fingerprint])).slice(0, 32)}`, identityKey: e.identityKey, fingerprint: e.fingerprint, kind, severity: e.severity, escalation: e.escalation, runId: obs.runId, observedAtUtc: obs.observedAtUtc, ...(kind === 'ESCALATION' && e.escalationState ? { reasons: e.escalationState.reasons } : {}) });
  };
  const suppress = (e: { identityKey: string; fingerprint: string | null }, kind: CandidateKind, reason: SuppressionReason, s: SurfaceFacts): void => {
    assertSuppressionAllowed(s, reason);
    suppressed.push({ identityKey: e.identityKey, fingerprint: e.fingerprint, state: kind, reason, runId: obs.runId });
  };
  const decide = (e: LedgerEntry, prev: LedgerEntry | undefined): void => {
    const critical = isCriticalClass(e.severity);
    const sameBefore = !!prev && prev.state === e.state && prev.fingerprint === e.fingerprint;
    const transition = !prev || prev.state !== e.state || (e.state !== 'UNCHANGED' && prev.fingerprint !== e.fingerprint);
    const s: SurfaceFacts = { state: e.state, critical, escalation: e.escalation, transition, sameStateAndFingerprintAsBefore: sameBefore };
    if (e.escalation && ctx) {
      const notify = escalationWorsened(prev?.escalationState, e.escalationState as EscalationRatchet);
      if (notify) { emit(e, 'ESCALATION'); return; }
      const surfaces = transition && (e.state === 'WORSENED' || e.state === 'EXCEPTION_EXPIRED_OPEN');
      if (!surfaces) { suppress(e, e.state, 'ESCALATION_ALREADY_NOTIFIED', { ...s, transition: false, escalationAlreadyNotified: true }); return; }
      // WORSENED (e.g. access widened) or a newly expired exception under an already-notified escalation still creates its own candidate below
    } else if (e.escalation) { emit(e, 'ESCALATION'); return; }
    if (mustSurface(s)) { if (transition) emit(e, e.state); else suppress(e, e.state, 'DUPLICATE_ALREADY_SURFACED', s); return; }
    switch (e.state) {
      case 'NEW': case 'RECURRED': if (transition) emit(e, e.state); else suppress(e, e.state, 'DUPLICATE_ALREADY_SURFACED', s); return;
      case 'UNCHANGED': suppress(e, e.state, critical ? 'ALREADY_SURFACED_UNCHANGED' : 'QUIET_UNCHANGED_NONCRITICAL', s); return;
      case 'EXCEPTION_ACCEPTED': suppress(e, e.state, 'EXCEPTION_ACTIVE_NO_WORSENING', s); return;
      case 'NOT_EVALUATED': suppress(e, e.state, 'NOT_EVALUATED_LISTED_IN_VIEW', s); return;
      default: suppress(e, e.state, 'INFORMATIONAL_NO_ACTION', s);
    }
  };

  for (const f of obs.findings) {
    const key = findingIdentityOf(f.findingId, f.projectId), prev = ledger.entries[key];
    const factsHash = ctx ? materialFactsHash(f.facts, materialityRuleFor(f.findingId, ctx.materiality)) : factsHashOf(f.facts);
    const factsChanged = !!prev && prev.factsHash !== factsHash;
    // Non-comparable evidence may raise but never lower severity or exposure.
    const sev: Severity = !prev || comparable ? f.severity : maxSev(prev.severity, f.severity);
    const exposure = !prev || comparable ? f.exposure : Math.max(prev.exposure, f.exposure);
    const worse = !!prev && (SEVERITY_ORDER[sev] < SEVERITY_ORDER[prev.severity] || exposure > prev.exposure || (comparable && factsChanged && widened.has(f.projectId)));
    const better = !!prev && comparable && !worse && (SEVERITY_ORDER[sev] > SEVERITY_ORDER[prev.severity] || exposure < prev.exposure);
    const terms = excByKey.get(key);
    const ex = terms ? effectiveRiskStatus({ findingId: f.findingId, projectId: f.projectId, observedIn: obs.evidence }, terms, obs.observedAtUtc, null) : null;
    const active = ex?.status === 'RISK_ACCEPTED_ACTIVE';
    const lapsed = ex?.status === 'RISK_ACCEPTED_EXPIRED_OPEN' || (!active && !!prev && (prev.state === 'EXCEPTION_ACCEPTED' || prev.state === 'EXCEPTION_EXPIRED_OPEN'));
    let baseline = active ? (prev?.acceptedBaseline ?? { severity: prev && prev.state !== 'RESOLVED_OBSERVED' ? prev.severity : sev, exposure: prev && prev.state !== 'RESOLVED_OBSERVED' ? prev.exposure : exposure }) : null;
    const worseThanBaseline = !!baseline && (SEVERITY_ORDER[sev] < SEVERITY_ORDER[baseline.severity] || exposure > baseline.exposure);

    let state: LedgerState;
    if (!prev) state = 'NEW';
    else if (prev.state === 'RESOLVED_OBSERVED') state = 'RECURRED';
    else if (worse || worseThanBaseline) state = 'WORSENED';
    else if (lapsed) state = 'EXCEPTION_EXPIRED_OPEN';
    else if (active) state = 'EXCEPTION_ACCEPTED';
    else state = better ? 'IMPROVED' : 'UNCHANGED';
    if (state === 'NEW' && active) state = 'EXCEPTION_ACCEPTED';
    if (!active) baseline = null;
    const effFacts = !prev || comparable || worse ? factsHash : prev.factsHash;   // an unverifiable improvement is not adopted
    const fingerprint = fingerprintOf(f.findingId, f.projectId, effFacts);
    const critical = isCriticalClass(sev);
    const occurrences = (prev?.occurrences ?? 0) + (!prev || prev.state === 'RESOLVED_OBSERVED' ? 1 : 0);
    const decision = ctx ? deriveEscalation(ctx.policy, { severity: sev, exposure, occurrences, state, deadlineUtc: f.deadlineUtc ?? null, nowMs }, ctx.humanEscalations.get(key) ?? []) : null;
    const escalation = decision ? decision.required : (state === 'EXCEPTION_EXPIRED_OPEN' && critical);
    // the ratchet keeps the highest notified level while the escalation lasts; it is cleared when the escalation ends
    const prevRatchet = prev?.escalationState ?? null;
    const escalationState: EscalationRatchet | null = decision?.ratchet ? (prevRatchet && !escalationWorsened(prevRatchet, decision.ratchet) ? prevRatchet : decision.ratchet) : null;
    const changed = !prev || prev.state !== state || prev.fingerprint !== fingerprint;
    const e: LedgerEntry = {
      identityKey: key, findingId: f.findingId, projectId: f.projectId, fingerprint, factsHash: effFacts, severity: sev, exposure, state, escalation,
      firstSeenUtc: prev?.firstSeenUtc ?? obs.observedAtUtc, lastObservedUtc: obs.observedAtUtc, lastChangedUtc: changed ? obs.observedAtUtc : (prev as LedgerEntry).lastChangedUtc,
      occurrences, acceptedBaseline: baseline,
      previous: changed && prev ? { state: prev.state, severity: prev.severity, exposure: prev.exposure, factsChanged } : (prev?.previous ?? null),
      limitationKeys: [...(f.limitationKeys ?? [])].sort(sortStr),
      ...(ctx ? { escalationState } : {}),
    };
    entries[key] = e; decide(e, prev);
  }
  const present = new Set(obs.findings.map(f => findingIdentityOf(f.findingId, f.projectId)));
  for (const key of Object.keys(ledger.entries)) {
    if (present.has(key)) continue;
    const prev = ledger.entries[key];
    if (prev.state === 'RESOLVED_OBSERVED') continue;                                   // already resolved and still absent: nothing to do
    const resolved = canResolve && evaluated.has(key);
    const state: LedgerState = resolved ? 'RESOLVED_OBSERVED' : 'NOT_EVALUATED';       // absence of data never resolves; severity is kept either way
    const changed = prev.state !== state;
    const e: LedgerEntry = { ...prev, state, escalation: false, ...(ctx ? { escalationState: null } : {}), acceptedBaseline: resolved ? null : prev.acceptedBaseline, lastObservedUtc: obs.observedAtUtc, lastChangedUtc: changed ? obs.observedAtUtc : prev.lastChangedUtc,
      previous: changed ? { state: prev.state, severity: prev.severity, exposure: prev.exposure, factsChanged: false } : prev.previous };
    entries[key] = e; decide(e, prev);
  }
  if (Object.keys(entries).length > MAX_LEDGER_ENTRIES) return fail('CAPACITY_EXCEEDED', ledger, 'LEDGER_ENTRY_LIMIT');

  // ---- coverage: degradation always surfaces; unknown coverage is carried explicitly in the ledger and the view ----
  const unknown = [...new Set(obs.coverage.unknownScopes)].sort(sortStr);
  const before = ledger.coverage;
  const degraded = COVERAGE_RANK[obs.coverage.state] > COVERAGE_RANK[before.state] || unknown.some(u => !before.unknownScopes.includes(u)) || (ledger.lastRunId === null && obs.coverage.state !== 'COMPLETE');
  const covKey = { identityKey: '*coverage*', fingerprint: null, severity: null, escalation: false };
  if (degraded) emit(covKey, 'COVERAGE_DEGRADED');
  else if (!(obs.coverage.state === 'COMPLETE' && before.state === 'COMPLETE')) suppress(covKey, 'COVERAGE_DEGRADED', 'COVERAGE_UNCHANGED_SHOWN_IN_VIEW', { state: 'IMPROVED', critical: false, escalation: false, transition: false, sameStateAndFingerprintAsBefore: true });

  const rank = (c: NotificationCandidate): number => (c.escalation || c.kind === 'ESCALATION' ? 0 : c.severity === null ? 1 : 2 + severityOrderIndex(c.severity));
  candidates.sort((a, b) => rank(a) - rank(b) || sortStr(a.id, b.id));
  suppressed.sort((a, b) => sortStr(a.identityKey, b.identityKey));
  return { status: 'APPLIED', reasons: [], candidates, suppressed, ledger: { schemaVersion: 1, version: ledger.version + 1, lastRunId: obs.runId, lastObservedAtUtc: obs.observedAtUtc, coverage: { state: obs.coverage.state, unknownScopes: unknown }, passingCount: obs.passingCount, entries } };
}

/** The ONLY thing downstream delivery (notification, review item, task) may consume. A refused observation yields none; a replay returns the stored candidates (stable ids: delivery dedups by id). */
export const deliverableCandidates = (r: ApplyResult): readonly NotificationCandidate[] => (r.status === 'APPLIED' || r.status === 'IDEMPOTENT_REPLAY' ? r.candidates : []);
