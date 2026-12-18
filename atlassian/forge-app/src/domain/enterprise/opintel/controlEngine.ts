/**
 * Operational-intelligence control engine (R77 OPINTEL). ONE typed recommendation lifecycle shared by every operational-intelligence producer (drift, change impact, duplicate/unused candidates,
 * effective-access remediation, access recertification, licence inactivity). PURE: no clock (time is a parameter), no storage, no Jira call, no write port, no import of any infra.
 *
 *   DISCOVER -> ANALYSE -> RECOMMEND -> APPROVE -> EXECUTE -> VERIFY -> PROVE -> MONITOR
 *
 * Producers cover DISCOVER, ANALYSE and RECOMMEND (they build a typed, hash-bound `Proposal`). This module adds the lifecycle states for the later stages. It NEVER executes: EXECUTE is performed by a
 * SEPARATE governed-write lane which receives a `GovernedWriteHandoff` (only for an approved, executable, unexpired proposal) and reports back an `ExecutionReceipt`. Nothing here imports that lane.
 *
 * Counting rule (pinned by tests): IDENTIFICATION IS NOT REMEDIATION. `countsAsRemediation` is true only after an independent read-back VERIFIED the change (state VERIFIED, PROVEN or MONITORING).
 * A proposal, an approval, a handoff or an execution receipt that was not read back never counts. `remediation.claimed` is the literal false until then.
 *
 * Every function returns an explicit structured outcome `{ ok: true, ... } | { ok: false, code, detail }`; nothing is swallowed and nothing throws for a business condition.
 */
import { canonicalJson, parseUtcIso, sha256Hex } from '../canonical';
import { containsDirectIdentifier, isSameActor, type ActorRef } from '../actorRef';

export const CONTROL_STAGES = ['DISCOVER', 'ANALYSE', 'RECOMMEND', 'APPROVE', 'EXECUTE', 'VERIFY', 'PROVE', 'MONITOR'] as const;
export type ControlStage = typeof CONTROL_STAGES[number];

export const RECOMMENDATION_KINDS = [
  'DRIFT_RESTORE', 'DRIFT_REVERT', 'DRIFT_ACCESS_NARROW', 'DRIFT_REVIEW',
  'CLEAN_UP_CANDIDATE', 'ACCESS_NARROW', 'RECERT_REVOKE', 'CHANGE_IMPACT_HOLD', 'LICENCE_INACTIVE_REVIEW', 'POLICY_VIOLATION', 'TARGET_DEPLOY',
] as const;
export type RecommendationKind = typeof RECOMMENDATION_KINDS[number];
/** REVIEW_ONLY: a human decision with no governed write behind it (never handed off). */
export const INTENTS = ['RESTORE', 'REVERT', 'CLEAN_UP', 'NARROW_ACCESS', 'REVOKE_ACCESS', 'DEPLOY_TO_TARGET', 'REVIEW_ONLY'] as const;
export type Intent = typeof INTENTS[number];
export const SOURCES = ['INVENTORY_DRIFT', 'ACCESS_DRIFT', 'CHANGE_IMPACT', 'DUPLICATE_UNUSED', 'EFFECTIVE_ACCESS', 'RECERTIFICATION', 'LICENCE_UTILISATION', 'POLICY_ENFORCEMENT', 'SOURCE_SNAPSHOT'] as const;
export type Source = typeof SOURCES[number];

export const STATES = ['PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED', 'HANDED_OFF', 'EXECUTED_UNVERIFIED', 'EXECUTION_FAILED', 'VERIFIED', 'VERIFICATION_FAILED', 'PROVEN', 'MONITORING', 'REGRESSED'] as const;
export type State = typeof STATES[number];
export const STAGE_OF_STATE: Readonly<Record<State, ControlStage>> = Object.freeze({
  PROPOSED: 'RECOMMEND', APPROVED: 'APPROVE', REJECTED: 'APPROVE', EXPIRED: 'RECOMMEND', HANDED_OFF: 'EXECUTE', EXECUTED_UNVERIFIED: 'EXECUTE', EXECUTION_FAILED: 'EXECUTE',
  VERIFIED: 'VERIFY', VERIFICATION_FAILED: 'VERIFY', PROVEN: 'PROVE', MONITORING: 'MONITOR', REGRESSED: 'MONITOR',
});
const TERMINAL: ReadonlySet<State> = new Set<State>(['REJECTED', 'EXPIRED', 'EXECUTION_FAILED', 'VERIFICATION_FAILED']);
export const isTerminal = (s: State): boolean => TERMINAL.has(s);

export const MAX_SUBJECT_ID = 100;
export const MAX_NAME = 120;
export const MAX_TEXT = 400;
export const MAX_LIST = 12;
export const MAX_HISTORY = 24;
export const DEFAULT_TTL_DAYS = 30;
const DAY_MS = 86_400_000;

export interface Subject { readonly section: string; readonly id: string; readonly name: string | null }
export interface Basis { readonly source: Source; readonly evidenceHash: string; readonly fromRef: string | null; readonly toRef: string | null }
export interface Proposal {
  readonly schema: 'ft.opintel.proposal@1';
  readonly kind: RecommendationKind; readonly intent: Intent;
  /** true only when a governed-write lane could take this intent. It says nothing about whether that lane exists, is enabled or holds the scope. */
  readonly executable: boolean;
  readonly scopeClass: 'WRITE_CONFIGURATION' | 'NONE';
  readonly subject: Subject; readonly basis: Basis;
  /** The exact non-person configuration change a governed lane would be asked to plan (null for review-only items). The lane re-reads the live state and re-plans; this is a request, not an instruction. */
  readonly change: Readonly<Record<string, string | number | boolean | null>> | null;
  readonly rationale: string; readonly evidence: readonly string[]; readonly limitations: readonly string[];
  readonly createdAtUtc: string; readonly expiresAtUtc: string;
}
export interface HistoryEntry { readonly from: State; readonly to: State; readonly atUtc: string; readonly actor: string; readonly code: string }
export interface Approval { readonly approvedBy: ActorRef; readonly approvedAtUtc: string; readonly boundTo: string }
export interface Execution { readonly outcome: 'APPLIED' | 'PARTIAL' | 'FAILED'; readonly receiptRef: string; readonly executedAtUtc: string }
export interface Verification { readonly outcome: 'VERIFIED' | 'NOT_VERIFIED'; readonly observedEvidenceHash: string; readonly observedAtUtc: string }
export interface Lifecycle {
  readonly state: State; readonly version: number; readonly proposedBy: ActorRef;
  readonly approval: Approval | null; readonly execution: Execution | null; readonly verification: Verification | null; readonly proofRef: string | null;
  readonly remediation: { readonly claimed: boolean };
  readonly history: readonly HistoryEntry[]; readonly historyOmitted: number;
}
export interface Recommendation { readonly recId: string; readonly proposalHash: string; readonly proposal: Proposal; readonly lifecycle: Lifecycle }

export type Failure = { readonly ok: false; readonly code: string; readonly detail: string };
export type Outcome<T> = (T & { readonly ok: true }) | Failure;
export const isFail = <T>(x: Outcome<T> | Failure | { readonly ok: true }): x is Failure => x.ok === false;
const no = (code: string, detail: string): Failure => ({ ok: false, code, detail });

const INTENT_RULES: Readonly<Record<RecommendationKind, ReadonlyArray<Intent>>> = Object.freeze({
  DRIFT_RESTORE: ['RESTORE'], DRIFT_REVERT: ['REVERT'], DRIFT_ACCESS_NARROW: ['NARROW_ACCESS'], DRIFT_REVIEW: ['REVIEW_ONLY'],
  CLEAN_UP_CANDIDATE: ['CLEAN_UP', 'REVIEW_ONLY'], ACCESS_NARROW: ['NARROW_ACCESS', 'REVIEW_ONLY'], RECERT_REVOKE: ['REVOKE_ACCESS', 'REVIEW_ONLY'],
  CHANGE_IMPACT_HOLD: ['REVIEW_ONLY'], LICENCE_INACTIVE_REVIEW: ['REVIEW_ONLY'], POLICY_VIOLATION: ['CLEAN_UP', 'NARROW_ACCESS', 'REVIEW_ONLY'], TARGET_DEPLOY: ['DEPLOY_TO_TARGET'],
});
const SOURCE_OF_KIND: Readonly<Record<RecommendationKind, Source>> = Object.freeze({
  DRIFT_RESTORE: 'INVENTORY_DRIFT', DRIFT_REVERT: 'INVENTORY_DRIFT', DRIFT_ACCESS_NARROW: 'ACCESS_DRIFT', DRIFT_REVIEW: 'INVENTORY_DRIFT',
  CLEAN_UP_CANDIDATE: 'DUPLICATE_UNUSED', ACCESS_NARROW: 'EFFECTIVE_ACCESS', RECERT_REVOKE: 'RECERTIFICATION', CHANGE_IMPACT_HOLD: 'CHANGE_IMPACT', LICENCE_INACTIVE_REVIEW: 'LICENCE_UTILISATION', POLICY_VIOLATION: 'POLICY_ENFORCEMENT', TARGET_DEPLOY: 'SOURCE_SNAPSHOT',
});

const boundText = (s: string, max: number): string => s.slice(0, max);
const cleanList = (xs: readonly string[]): string[] => xs.slice(0, MAX_LIST).map((x) => boundText(x, MAX_TEXT));

export interface ProposalInput {
  readonly kind: RecommendationKind; readonly intent: Intent; readonly subject: Subject; readonly basis: Basis;
  readonly rationale: string; readonly evidence: readonly string[]; readonly limitations: readonly string[];
  readonly change?: Proposal['change'];
  readonly proposedBy: ActorRef; readonly nowUtc: string; readonly ttlDays?: number;
}

/**
 * Builds a recommendation in state PROPOSED. Refuses (never repairs): an unknown kind/intent, an intent the kind does not allow, a basis whose source does not belong to the kind, a missing evidence
 * hash, a subject id that is not a bounded configuration id, a malformed time, and any text that looks like an account identifier or e-mail address (person data must not enter a proposal).
 */
export function buildRecommendation(i: ProposalInput): Outcome<{ rec: Recommendation }> {
  const allowed = INTENT_RULES[i.kind];
  if (!allowed) return no('KIND_UNKNOWN', 'recommendation kind is not recognised');
  if (!allowed.includes(i.intent)) return no('INTENT_NOT_ALLOWED_FOR_KIND', `${i.kind} cannot carry intent ${i.intent}`);
  if (SOURCE_OF_KIND[i.kind] !== i.basis.source) return no('BASIS_SOURCE_MISMATCH', `${i.kind} requires source ${SOURCE_OF_KIND[i.kind]}`);
  if (!/^[0-9a-f]{64}$/.test(i.basis.evidenceHash)) return no('EVIDENCE_HASH_INVALID', 'evidenceHash must be 64 lowercase hex characters');
  if (!/^[A-Za-z0-9_.:\- ]{1,100}$/.test(i.subject.id) || i.subject.section.length === 0 || i.subject.section.length > 40) return no('SUBJECT_INVALID', 'subject id or section is not a bounded configuration identifier');
  const now = parseUtcIso(i.nowUtc);
  if (now === null) return no('TIME_INVALID', 'nowUtc is not a UTC ISO time');
  if (i.proposedBy.kind === 'NONE') return no('PROPOSER_ABSENT', 'a proposal needs a person or the system job as proposer');
  const ttl = i.ttlDays ?? DEFAULT_TTL_DAYS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 365) return no('TTL_INVALID', 'ttlDays must be an integer from 1 to 365');
  const change = i.change ?? null;
  if (change !== null && (Object.keys(change).length > 12 || Object.values(change).some((v) => typeof v === 'string' && v.length > 200))) return no('CHANGE_INVALID', 'change has too many keys or an oversized value');
  if (change !== null && i.intent === 'REVIEW_ONLY') return no('CHANGE_ON_REVIEW_ONLY', 'a review-only recommendation carries no change');
  const changeTexts = change === null ? [] : [...Object.keys(change), ...Object.values(change).filter((v): v is string => typeof v === 'string')];
  const texts = [...changeTexts, i.subject.id, i.subject.name ?? '', i.rationale, ...i.evidence, ...i.limitations, i.basis.fromRef ?? '', i.basis.toRef ?? ''];
  if (texts.some((t) => containsDirectIdentifier(t))) return no('PERSON_DATA_REFUSED', 'text shaped like an account identifier or e-mail address cannot enter a proposal');
  const executable = i.intent !== 'REVIEW_ONLY';
  const proposal: Proposal = {
    schema: 'ft.opintel.proposal@1', kind: i.kind, intent: i.intent, executable, scopeClass: executable ? 'WRITE_CONFIGURATION' : 'NONE',
    subject: { section: i.subject.section, id: i.subject.id, name: i.subject.name === null ? null : boundText(i.subject.name, MAX_NAME) },
    basis: i.basis, change: change === null ? null : Object.fromEntries(Object.entries(change).sort(([a], [b]) => (a < b ? -1 : 1))), rationale: boundText(i.rationale, MAX_TEXT), evidence: cleanList(i.evidence), limitations: cleanList(i.limitations),
    createdAtUtc: new Date(now).toISOString(), expiresAtUtc: new Date(now + ttl * DAY_MS).toISOString(),
  };
  const proposalHash = sha256Hex(canonicalJson(proposal));
  const lifecycle: Lifecycle = { state: 'PROPOSED', version: 1, proposedBy: i.proposedBy, approval: null, execution: null, verification: null, proofRef: null, remediation: { claimed: false }, history: [], historyOmitted: 0 };
  return { ok: true, rec: { recId: `rec_${proposalHash.slice(0, 32)}`, proposalHash, proposal, lifecycle } };
}

/** Recomputes the proposal hash: a stored or transported recommendation whose proposal was altered is detected here. */
export const verifyRecommendation = (r: Recommendation): Outcome<{ rec: Recommendation }> =>
  sha256Hex(canonicalJson(r.proposal)) !== r.proposalHash || r.recId !== `rec_${r.proposalHash.slice(0, 32)}` ? no('PROPOSAL_TAMPERED', 'proposal does not match its hash') : { ok: true, rec: r };

const actorLabel = (a: ActorRef): string => (a.kind === 'PSEUDONYM' ? `actor:${a.ref.slice(0, 8)}` : a.kind === 'SYSTEM_JOB' ? 'actor:system-job' : 'actor:none');
function advance(r: Recommendation, to: State, atUtc: string, actor: ActorRef, code: string, patch: Partial<Lifecycle>): Recommendation {
  const entry: HistoryEntry = { from: r.lifecycle.state, to, atUtc, actor: actorLabel(actor), code };
  const all = [...r.lifecycle.history, entry]; const over = Math.max(0, all.length - MAX_HISTORY);
  const next: Lifecycle = { ...r.lifecycle, ...patch, state: to, version: r.lifecycle.version + 1, history: all.slice(over), historyOmitted: r.lifecycle.historyOmitted + over };
  return { ...r, lifecycle: { ...next, remediation: { claimed: remediationStates.has(to) && next.verification?.outcome === 'VERIFIED' } } };
}
const remediationStates: ReadonlySet<State> = new Set<State>(['VERIFIED', 'PROVEN', 'MONITORING']);

const expired = (r: Recommendation, nowMs: number): boolean => { const e = parseUtcIso(r.proposal.expiresAtUtc); return e === null || nowMs > e; };
function guard(r: Recommendation, nowUtc: string, expect: State): Failure | { ok: true; nowMs: number } {
  const v = verifyRecommendation(r); if (isFail(v)) return v;
  const nowMs = parseUtcIso(nowUtc); if (nowMs === null) return no('TIME_INVALID', 'nowUtc is not a UTC ISO time');
  if (r.lifecycle.state !== expect) return no('STATE_NOT_ALLOWED', `expected ${expect}, found ${r.lifecycle.state}`);
  return { ok: true, nowMs };
}

/** Lazy expiry: a PROPOSED or APPROVED recommendation past its expiry moves to EXPIRED when asked (no timer, nothing stored by this function). */
export function expireIfDue(r: Recommendation, nowUtc: string): Outcome<{ rec: Recommendation; changed: boolean }> {
  const v = verifyRecommendation(r); if (isFail(v)) return v;
  const nowMs = parseUtcIso(nowUtc); if (nowMs === null) return no('TIME_INVALID', 'nowUtc is not a UTC ISO time');
  if ((r.lifecycle.state === 'PROPOSED' || r.lifecycle.state === 'APPROVED') && expired(r, nowMs)) return { ok: true, rec: advance(r, 'EXPIRED', nowUtc, r.lifecycle.proposedBy, 'EXPIRED_UNDECIDED', {}), changed: true };
  return { ok: true, rec: r, changed: false };
}

/** APPROVE. A different person than the proposer (a SYSTEM_JOB proposer is nobody, so any person may approve); the approval is bound to the proposal hash; an expired proposal cannot be approved. */
export function approve(r: Recommendation, approver: ActorRef, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const g = guard(r, nowUtc, 'PROPOSED'); if (isFail(g)) return g;
  if (approver.kind !== 'PSEUDONYM') return no('APPROVER_NOT_A_PERSON', 'only an identified person can approve');
  if (isSameActor(approver, r.lifecycle.proposedBy)) return no('SELF_APPROVAL_REFUSED', 'the approver must differ from the proposer');
  if (expired(r, g.nowMs)) return no('PROPOSAL_EXPIRED', 'the proposal expired before approval');
  return { ok: true, rec: advance(r, 'APPROVED', nowUtc, approver, 'APPROVED', { approval: { approvedBy: approver, approvedAtUtc: nowUtc, boundTo: r.proposalHash } }) };
}
export function reject(r: Recommendation, actor: ActorRef, nowUtc: string, reasonCode: string): Outcome<{ rec: Recommendation }> {
  const g = guard(r, nowUtc, 'PROPOSED'); if (isFail(g)) return g;
  if (actor.kind !== 'PSEUDONYM') return no('REJECTER_NOT_A_PERSON', 'only an identified person can reject');
  if (!/^[A-Z_]{3,40}$/.test(reasonCode)) return no('REASON_CODE_INVALID', 'reason code must be 3-40 upper-case letters or underscore');
  return { ok: true, rec: advance(r, 'REJECTED', nowUtc, actor, reasonCode, {}) };
}

/** What the SEPARATE governed-write lane receives. Present only for an approved, executable, unexpired, untampered proposal. Carrying it grants no authority: that lane re-plans, re-approves and re-checks. */
export interface GovernedWriteHandoff {
  readonly recId: string; readonly proposalHash: string; readonly intent: Exclude<Intent, 'REVIEW_ONLY'>; readonly scopeClass: 'WRITE_CONFIGURATION';
  readonly target: { readonly section: string; readonly id: string }; readonly change: Proposal['change']; readonly approvedBy: ActorRef; readonly approvedAtUtc: string; readonly requiresIndependentApproval: true;
}
export function handoffOf(r: Recommendation, nowUtc: string): Outcome<{ handoff: GovernedWriteHandoff }> {
  const g = guard(r, nowUtc, 'APPROVED'); if (isFail(g)) return g;
  const ap = r.lifecycle.approval;
  if (!ap || ap.boundTo !== r.proposalHash) return no('APPROVAL_NOT_BOUND', 'approval is missing or bound to another proposal');
  if (!r.proposal.executable || r.proposal.intent === 'REVIEW_ONLY') return no('NOT_EXECUTABLE', 'this recommendation is a review item; no governed write exists for it');
  if (expired(r, g.nowMs)) return no('PROPOSAL_EXPIRED', 'the proposal expired; propose again from fresh evidence');
  return { ok: true, handoff: { recId: r.recId, proposalHash: r.proposalHash, intent: r.proposal.intent, scopeClass: 'WRITE_CONFIGURATION', target: { section: r.proposal.subject.section, id: r.proposal.subject.id }, change: r.proposal.change, approvedBy: ap.approvedBy, approvedAtUtc: ap.approvedAtUtc, requiresIndependentApproval: true } };
}
/** Records that the handoff was delivered (EXECUTE stage entered). Does not claim anything was changed. */
export function markHandedOff(r: Recommendation, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const h = handoffOf(r, nowUtc); if (isFail(h)) return h;
  return { ok: true, rec: advance(r, 'HANDED_OFF', nowUtc, r.lifecycle.proposedBy, 'HANDED_TO_GOVERNED_LANE', {}) };
}

export interface ExecutionReceipt { readonly proposalHash: string; readonly outcome: Execution['outcome']; readonly receiptRef: string; readonly executedAtUtc: string }
/** The governed lane reports back. APPLIED/PARTIAL -> EXECUTED_UNVERIFIED (never counted); FAILED -> EXECUTION_FAILED. The receipt must name this proposal's hash. */
export function recordExecution(r: Recommendation, rc: ExecutionReceipt, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const g = guard(r, nowUtc, 'HANDED_OFF'); if (isFail(g)) return g;
  if (rc.proposalHash !== r.proposalHash) return no('RECEIPT_FOR_OTHER_PROPOSAL', 'receipt does not name this proposal hash');
  const at = parseUtcIso(rc.executedAtUtc), ap = parseUtcIso(r.lifecycle.approval?.approvedAtUtc);
  if (at === null || ap === null || at < ap) return no('RECEIPT_TIME_INVALID', 'execution time is malformed or precedes the approval');
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(rc.receiptRef)) return no('RECEIPT_REF_INVALID', 'receipt reference is not a bounded identifier');
  const execution: Execution = { outcome: rc.outcome, receiptRef: rc.receiptRef, executedAtUtc: new Date(at).toISOString() };
  return { ok: true, rec: advance(r, rc.outcome === 'FAILED' ? 'EXECUTION_FAILED' : 'EXECUTED_UNVERIFIED', nowUtc, r.lifecycle.proposedBy, `EXECUTION_${rc.outcome}`, { execution }) };
}

export interface ReadBack { readonly observedEvidenceHash: string; readonly observedAtUtc: string; readonly independent: boolean; readonly conditionHolds: boolean }
/** VERIFY. Only an INDEPENDENT read taken after the execution, whose condition holds, verifies; an APPLIED receipt alone never does, and a PARTIAL execution can only fail verification. */
export function recordVerification(r: Recommendation, rb: ReadBack, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const g = guard(r, nowUtc, 'EXECUTED_UNVERIFIED'); if (isFail(g)) return g;
  const ex = r.lifecycle.execution; if (!ex) return no('EXECUTION_MISSING', 'no execution is recorded');
  if (!/^[0-9a-f]{64}$/.test(rb.observedEvidenceHash)) return no('EVIDENCE_HASH_INVALID', 'observedEvidenceHash must be 64 lowercase hex characters');
  const at = parseUtcIso(rb.observedAtUtc), exAt = parseUtcIso(ex.executedAtUtc);
  if (at === null || exAt === null || at <= exAt) return no('READBACK_NOT_AFTER_EXECUTION', 'the read-back must be taken after the execution');
  const ok = rb.independent && rb.conditionHolds && ex.outcome === 'APPLIED';
  const verification: Verification = { outcome: ok ? 'VERIFIED' : 'NOT_VERIFIED', observedEvidenceHash: rb.observedEvidenceHash, observedAtUtc: new Date(at).toISOString() };
  return { ok: true, rec: advance(r, ok ? 'VERIFIED' : 'VERIFICATION_FAILED', nowUtc, r.lifecycle.proposedBy, ok ? 'READ_BACK_VERIFIED' : !rb.independent ? 'READ_BACK_NOT_INDEPENDENT' : ex.outcome !== 'APPLIED' ? 'EXECUTION_PARTIAL' : 'CONDITION_DOES_NOT_HOLD', { verification }) };
}
/** PROVE: bind a stored evidence reference (for example an evidence-pack record) to a verified recommendation. */
export function recordProof(r: Recommendation, proofRef: string, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const g = guard(r, nowUtc, 'VERIFIED'); if (isFail(g)) return g;
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(proofRef)) return no('PROOF_REF_INVALID', 'proof reference is not a bounded identifier');
  return { ok: true, rec: advance(r, 'PROVEN', nowUtc, r.lifecycle.proposedBy, 'PROOF_BOUND', { proofRef }) };
}
/** MONITOR: a later observation either keeps the condition (MONITORING) or shows it regressed (REGRESSED, which no longer counts). */
export function recordMonitoring(r: Recommendation, observation: { readonly conditionStillHolds: boolean; readonly observedAtUtc: string }, nowUtc: string): Outcome<{ rec: Recommendation }> {
  const v = verifyRecommendation(r); if (isFail(v)) return v;
  if (r.lifecycle.state !== 'PROVEN' && r.lifecycle.state !== 'MONITORING') return no('STATE_NOT_ALLOWED', `expected PROVEN or MONITORING, found ${r.lifecycle.state}`);
  const at = parseUtcIso(observation.observedAtUtc), now = parseUtcIso(nowUtc);
  if (at === null || now === null) return no('TIME_INVALID', 'time is not a UTC ISO time');
  return { ok: true, rec: advance(r, observation.conditionStillHolds ? 'MONITORING' : 'REGRESSED', nowUtc, r.lifecycle.proposedBy, observation.conditionStillHolds ? 'STILL_HOLDS' : 'CONDITION_REGRESSED', {}) };
}

/** True only after an independent read-back verified the change and the condition has not since regressed. */
export const countsAsRemediation = (r: Recommendation): boolean => remediationStates.has(r.lifecycle.state) && r.lifecycle.verification?.outcome === 'VERIFIED';

export interface ControlSummary { readonly identified: number; readonly approved: number; readonly executedUnverified: number; readonly remediatedVerified: number; readonly byKind: Readonly<Record<string, number>>; readonly statement: string }
export const SUMMARY_STATEMENT = 'identified counts every recommendation ever raised; remediatedVerified counts only changes an independent read-back verified. Identification, approval, handoff and an unverified execution are never remediation.';
export function summarise(recs: readonly Recommendation[]): ControlSummary {
  const byKind: Record<string, number> = {};
  let approved = 0, executedUnverified = 0, remediatedVerified = 0;
  for (const r of recs) {
    byKind[r.proposal.kind] = (byKind[r.proposal.kind] ?? 0) + 1;
    if (r.lifecycle.approval !== null) approved++;
    if (r.lifecycle.state === 'EXECUTED_UNVERIFIED') executedUnverified++;
    if (countsAsRemediation(r)) remediatedVerified++;
  }
  return { identified: recs.length, approved, executedUnverified, remediatedVerified, byKind: Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => (a < b ? -1 : 1))), statement: SUMMARY_STATEMENT };
}
/** Cheap structural check for stored/transported values before use (never trusts a stored object's shape). */
export function isRecommendationShape(v: unknown): v is Recommendation {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>; const p = o.proposal as Record<string, unknown> | undefined; const l = o.lifecycle as Record<string, unknown> | undefined;
  return typeof o.recId === 'string' && typeof o.proposalHash === 'string' && !!p && p.schema === 'ft.opintel.proposal@1' && !!l && typeof l.state === 'string' && (STATES as readonly string[]).includes(l.state);
}
