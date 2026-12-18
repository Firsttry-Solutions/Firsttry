/**
 * Recertification DATA SOURCE (R77 OPINTEL, XP07/F03). PURE. Two inputs the recertification state machine (recertification.ts) needs and the repo did not hold:
 *  1. DECISION LEDGER records (`RecertDecisionRecord`): one record per administrator decision on one entitlement, create-only, chained per entitlement.
 *  2. OBSERVATIONS (`ObservationRecord`): the entitlements present in ONE committed deep run, with an explicit completeness verdict.
 *
 * Entitlements are non-person grants only (anyone, any logged-in user, application role, group, project role) of the stored grant analysis; individual users are counted by the analysis, not named, so they are
 * never an entitlement here. COMPLETE-OR-UNKNOWN: an observation is COMPLETE only when the run's grant evaluation covered every project (status EVALUATED, no failed project, nothing truncated). Only a COMPLETE
 * observation can say an entitlement is ABSENT; an incomplete one can only confirm presence, and everything else is `null` (UNKNOWN) - which the state machine never treats as absent.
 */
import type { ActorRef } from '../actorRef';
import { isSameActor } from '../actorRef';
import { canonicalJson, parseUtcIso, sha256Hex } from '../canonical';
import { rowsOfProject, type AccessRow, type HolderKind } from '../access/accessIntelligence';
import type { ProjectAccess } from '../grantAnalysis';
import { SEAL_SCHEMA, redactActor, sealOf, type ErasureSeal, type Json } from '../identitySeal';
import { ERASED_ACTOR_REF } from '../roleAssignments';
import { RECERT_OUTCOMES, type PresenceObservation, type RecertEvent, type Entitlement } from './recertification';

export const MAX_OBSERVED_KEYS = 3000;
export const MAX_KEY_LENGTH = 300;
export const ENTITLEMENT_HOLDER_KINDS: ReadonlySet<HolderKind> = new Set<HolderKind>(['ANYONE', 'ANY_LOGGED_IN', 'APPLICATION_ROLE', 'GROUP_DIRECT', 'GROUP_VIA_ROLE', 'PROJECT_ROLE']);
export const RECERT_REASON_CODES: readonly string[] = Object.freeze(['ACCESS_STILL_NEEDED', 'NO_LONGER_NEEDED', 'ROLE_CHANGE', 'BUSINESS_EXCEPTION', 'NEEDS_MORE_TIME']);
export const OBSERVATION_SCHEMA = 'ft.recertObservation@1' as const;
export const DECISION_SCHEMA = 'ft.recertDecision@1' as const;
export const APPROVAL_SCHEMA = 'ft.recertApproval@1' as const;

export const entitlementKeyOf = (r: AccessRow): string | null => {
  if (!ENTITLEMENT_HOLDER_KINDS.has(r.holderKind)) return null;
  const k = `acc:${r.projectKey}:${r.permission}:${r.holderKind}:${r.holder ?? '-'}`;
  return k.length <= MAX_KEY_LENGTH && /^[\x21-\x7E ]+$/.test(k) ? k : null;
};
export const digestOfKey = (key: string): string => sha256Hex(key).slice(0, 32);

export interface ObservationRecord {
  readonly schema: typeof OBSERVATION_SCHEMA; readonly runId: string; readonly runContentHash: string; readonly observedAtUtc: string;
  readonly complete: boolean; readonly reasons: readonly string[]; readonly projectsEvaluated: number; readonly projectsNotEvaluated: number; readonly skippedHolders: number;
  readonly keys: readonly string[]; readonly truncated: boolean;
}
export function buildObservation(i: { runId: string; runContentHash: string; observedAtUtc: string; grantsStatus: string; projectsFailed: number; projects: readonly ProjectAccess[] }): ObservationRecord {
  const keys = new Set<string>(); let skipped = 0; let unkeyable = 0;
  // skipped = counts and unresolvable classes (never entitlements); unkeyable = a real holder the key cannot represent
  for (const p of i.projects) for (const r of rowsOfProject(p)) { const k = entitlementKeyOf(r); if (k === null) { if (ENTITLEMENT_HOLDER_KINDS.has(r.holderKind)) unkeyable++; else skipped++; continue; } keys.add(k); }
  const sorted = [...keys].sort(); const truncated = sorted.length > MAX_OBSERVED_KEYS;
  const reasons: string[] = [];
  if (i.grantsStatus !== 'EVALUATED') reasons.push(`GRANT_ANALYSIS_${i.grantsStatus}`);
  if (i.projectsFailed > 0) reasons.push('PROJECTS_NOT_EVALUATED');
  if (i.projects.length === 0) reasons.push('NO_PROJECTS_EVALUATED');
  if (truncated) reasons.push('OBSERVATION_TRUNCATED');
  if (unkeyable > 0) reasons.push('HOLDER_NOT_REPRESENTABLE');
  return { schema: OBSERVATION_SCHEMA, runId: i.runId, runContentHash: i.runContentHash, observedAtUtc: i.observedAtUtc, complete: reasons.length === 0, reasons, projectsEvaluated: i.projects.length, projectsNotEvaluated: i.projectsFailed, skippedHolders: skipped, keys: sorted.slice(0, MAX_OBSERVED_KEYS), truncated };
}
export function isObservationShape(v: unknown): v is ObservationRecord {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o === 'object' && o.schema === OBSERVATION_SCHEMA && typeof o.runId === 'string' && typeof o.runContentHash === 'string' && typeof o.observedAtUtc === 'string' && parseUtcIso(o.observedAtUtc) !== null && typeof o.complete === 'boolean'
    && Array.isArray(o.keys) && (o.keys as unknown[]).length <= MAX_OBSERVED_KEYS && (o.keys as unknown[]).every((k) => typeof k === 'string' && k.length <= MAX_KEY_LENGTH) && Array.isArray(o.reasons) && typeof o.truncated === 'boolean'
    && (o.complete === false || (o.truncated === false && (o.reasons as unknown[]).length === 0));   // a record that claims COMPLETE while truncated or carrying reasons is not trusted
}
/** present: true = seen; false = absent, ONLY from a complete observation; null = UNKNOWN (incomplete and not seen). */
export const presenceIn = (o: ObservationRecord, key: string): boolean | null => (o.keys.includes(key) ? true : o.complete ? false : null);

export interface RecertDecisionRecord {
  readonly schema: typeof DECISION_SCHEMA; readonly key: string; readonly seq: number; readonly outcome: string; readonly reasonCode: string; readonly decidedAtUtc: string;
  readonly approved: false; readonly decidedBy: ActorRef; readonly observationRunId: string; readonly recordHash: string;
}
const hashOf = (r: Omit<RecertDecisionRecord, 'recordHash'>): string => sha256Hex(canonicalJson(r));
export function buildDecision(i: { key: string; seq: number; outcome: string; reasonCode: string; decidedAtUtc: string; decidedBy: ActorRef; observationRunId: string }): RecertDecisionRecord | { code: string } {
  if (!(RECERT_OUTCOMES as readonly string[]).includes(i.outcome)) return { code: 'OUTCOME_INVALID' };
  if (!RECERT_REASON_CODES.includes(i.reasonCode)) return { code: 'REASON_CODE_INVALID' };
  if (i.key.length === 0 || i.key.length > MAX_KEY_LENGTH || !i.key.startsWith('acc:')) return { code: 'KEY_INVALID' };
  if (parseUtcIso(i.decidedAtUtc) === null) return { code: 'TIME_INVALID' };
  if (i.decidedBy.kind !== 'PSEUDONYM') return { code: 'DECIDER_NOT_ATTRIBUTABLE' };
  if (!Number.isInteger(i.seq) || i.seq < 1 || i.seq > 999_999) return { code: 'SEQ_INVALID' };
  const base = { schema: DECISION_SCHEMA, key: i.key, seq: i.seq, outcome: i.outcome, reasonCode: i.reasonCode, decidedAtUtc: i.decidedAtUtc, approved: false as const, decidedBy: i.decidedBy, observationRunId: i.observationRunId };
  return { ...base, recordHash: hashOf(base) };
}
const redactedHashOf = (rest: Json): string => sha256Hex(canonicalJson(rest));
/**
 * Re-verified on every read: a tampered or malformed stored record is never trusted. An ERASED record (decidedBy replaced by the erased pseudonym) is verified against its seal instead: the original
 * record hash is retained as provenance and the seal holds the hash of the redacted content.
 */
export function isDecisionShape(v: unknown): v is RecertDecisionRecord {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.schema !== DECISION_SCHEMA || typeof o.recordHash !== 'string' || o.approved !== false) return false;
  const { recordHash, erasure, ...rest } = o; void recordHash; void erasure;
  const b = buildDecision({ key: String(o.key), seq: Number(o.seq), outcome: String(o.outcome), reasonCode: String(o.reasonCode), decidedAtUtc: String(o.decidedAtUtc), decidedBy: o.decidedBy as ActorRef, observationRunId: String(o.observationRunId) });
  if ('code' in b) return false;
  const seal = sealOf(o);
  if (seal === null) return o.erasure === undefined && b.recordHash === o.recordHash && hashOf(rest as never) === o.recordHash;
  const by = o.decidedBy as { kind?: string; ref?: unknown };
  return by.kind === 'PSEUDONYM' && by.ref === ERASED_ACTOR_REF && seal.originalHash === o.recordHash && seal.redactedSha256 === redactedHashOf(rest as Json);
}
/** Person erasure of ONE decision (null ref = every decision): decidedBy becomes the erased pseudonym; the original hash is retained and a seal over the redacted content is added. */
export function redactDecision(rec: Json, ref: string | null): { value: Json; changed: number } {
  const r = redactActor(rec.decidedBy, ref); if (r.changed === 0) return { value: rec, changed: 0 };
  const { recordHash, erasure, ...rest } = rec; void erasure; const redacted = { ...rest, decidedBy: r.value } as Json;
  return { value: { ...redacted, recordHash, erasure: { schema: SEAL_SCHEMA, originalHash: String(recordHash), redactedSha256: redactedHashOf(redacted) } satisfies ErasureSeal }, changed: 1 };
}

/**
 * SECOND-PERSON APPROVAL of an ACCEPT_RISK decision. A separate create-only record bound to the decision's record hash: the decision stays immutable. `approvedBy` is OUTSIDE the approval hash (so person
 * erasure replaces it without a seal); the hash binds key, decision sequence, decision hash and time. Valid only when the approver is a different person than the decider (re-checked on every read).
 */
export interface RecertApprovalRecord { readonly schema: typeof APPROVAL_SCHEMA; readonly key: string; readonly decisionSeq: number; readonly decisionHash: string; readonly approvedAtUtc: string; readonly approvedBy: ActorRef; readonly approvalHash: string }
const approvalHashOf = (o: { key: string; decisionSeq: number; decisionHash: string; approvedAtUtc: string }): string => sha256Hex(canonicalJson({ schema: APPROVAL_SCHEMA, key: o.key, decisionSeq: o.decisionSeq, decisionHash: o.decisionHash, approvedAtUtc: o.approvedAtUtc }));
export function buildApproval(d: RecertDecisionRecord, approvedBy: ActorRef, approvedAtUtc: string): RecertApprovalRecord | { code: string } {
  if (d.outcome !== 'ACCEPT_RISK') return { code: 'NOT_A_RISK_ACCEPTANCE' };
  if (approvedBy.kind !== 'PSEUDONYM') return { code: 'APPROVER_NOT_A_PERSON' };
  if (isSameActor(approvedBy, d.decidedBy)) return { code: 'SELF_APPROVAL_REFUSED' };
  if (parseUtcIso(approvedAtUtc) === null) return { code: 'TIME_INVALID' };
  const base = { key: d.key, decisionSeq: d.seq, decisionHash: d.recordHash, approvedAtUtc }; return { schema: APPROVAL_SCHEMA, ...base, approvedBy, approvalHash: approvalHashOf(base) };
}
/** Does this stored approval validly approve THIS decision? Hash-bound to the decision's retained record hash; separation re-checked unless one side was erased (erasure keeps the approval valid). */
export function approvalHolds(a: unknown, d: RecertDecisionRecord): a is RecertApprovalRecord {
  const o = a as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.schema !== APPROVAL_SCHEMA || o.key !== d.key || o.decisionSeq !== d.seq || o.decisionHash !== d.recordHash || d.outcome !== 'ACCEPT_RISK') return false;
  if (typeof o.approvedAtUtc !== 'string' || parseUtcIso(o.approvedAtUtc) === null || o.approvalHash !== approvalHashOf({ key: d.key, decisionSeq: d.seq, decisionHash: d.recordHash, approvedAtUtc: o.approvedAtUtc })) return false;
  const by = o.approvedBy as { kind?: string; ref?: unknown } | null; if (!by || by.kind !== 'PSEUDONYM' || typeof by.ref !== 'string') return false;
  const erased = by.ref === ERASED_ACTOR_REF || (d.decidedBy.kind === 'PSEUDONYM' && d.decidedBy.ref === ERASED_ACTOR_REF);
  return erased || !(d.decidedBy.kind === 'PSEUDONYM' && d.decidedBy.ref === by.ref);
}
/** Person erasure of an approval: approvedBy is outside the approval hash, so it is replaced in place. */
export function redactApproval(rec: Json, ref: string | null): { value: Json; changed: number } { const r = redactActor(rec.approvedBy, ref); return r.changed === 0 ? { value: rec, changed: 0 } : { value: { ...rec, approvedBy: r.value }, changed: 1 }; }

export const approvalIdOf = (key: string, seq: number): string => `${digestOfKey(key)}:${String(seq).padStart(6, '0')}`;
export interface SourceInputs { readonly entitlements: Entitlement[]; readonly events: RecertEvent[]; readonly observations: PresenceObservation[] }
/** The recertification evaluator's inputs, from stored records. Observations are produced for every DECIDED key (history before a decision is irrelevant). */
export function recertInputs(decisions: readonly RecertDecisionRecord[], observations: readonly ObservationRecord[], approvals: ReadonlyMap<string, unknown> = new Map()): SourceInputs & { entitlementsComplete: boolean; latestObservationAtUtc: string | null } {
  const obs = [...observations].sort((a, b) => (a.observedAtUtc < b.observedAtUtc ? -1 : 1)); const latest = obs[obs.length - 1] ?? null;
  // Known entitlements: those of the latest observation, PLUS those of the newest COMPLETE one when the latest is incomplete (an incomplete observation cannot remove an entitlement from the list: its silence is UNKNOWN).
  const lastComplete = [...obs].reverse().find((o) => o.complete) ?? null; const known = [...new Set([...(latest?.keys ?? []), ...(latest && !latest.complete ? lastComplete?.keys ?? [] : [])])].sort();
  const entitlements: Entitlement[] = known.map((key) => ({ key, label: key, change: null }));
  const events: RecertEvent[] = decisions.map((d) => ({ key: d.key, outcome: d.outcome, decidedAtUtc: d.decidedAtUtc, approved: approvalHolds(approvals.get(approvalIdOf(d.key, d.seq)), d) }));
  const decided = [...new Set(decisions.map((d) => d.key))].sort(); const out: PresenceObservation[] = [];
  for (const key of decided) for (const o of obs) out.push({ key, present: presenceIn(o, key), observedAtUtc: o.observedAtUtc });
  return { entitlements, events, observations: out, entitlementsComplete: latest?.complete === true, latestObservationAtUtc: latest?.observedAtUtc ?? null };
}
