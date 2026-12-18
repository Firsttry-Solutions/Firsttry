/**
 * Governance by exception: ESCALATION is derived, never asserted (pure, plus create-only storage of policies and human records over the KvStore port).
 *
 * Severity (how bad the finding is) and escalation (how urgently a person must act) are different things. HIGH is not CRITICAL: nothing here maps one to the other.
 * `escalationRequired` is the OR of reasons, each derived from
 *   1. a versioned, authorised EscalationPolicy (an immutable stored object naming who authorised it and which actors may escalate), and
 *   2. verified facts of the observation (severity, exposure, deadline, recurrence count), and
 *   3. explicit HUMAN escalation records: stored separately, attributable to a pseudonymous actor the policy lists, create-only, revocable by a second record.
 * A boolean supplied by a caller is not an input anywhere: an observed finding that carries one is refused (findingLedger.validate).
 */
import { canonicalStringify } from '../../../utils/canonicalJson';
import { parseUtcIso, sha256Hex } from '../canonical';
import { parseActorRef, type ActorRef } from '../actorRef';
import { isAlreadyExists } from '../publication';
import { listAllKeys, type KvStore } from '../kvPort';
import { KEY_FAMILIES, exlEscalationKey, exlEscalationRevokedKey, exlPolicyKey, ttlFor } from '../storageKeys';
import { SEVERITIES, SEVERITY_ORDER, type LedgerState, type Severity } from './findingLedger';

export const ESCALATION_REASONS = ['SEVERITY', 'EXPOSURE', 'DEADLINE', 'RECURRENCE', 'EXPIRED_EXCEPTION', 'HUMAN'] as const;
export type EscalationReason = typeof ESCALATION_REASONS[number];
export const MAX_HUMAN_ESCALATIONS = 500;
const KEY_RE = /^[A-Za-z0-9._-]{1,64}:[A-Za-z0-9._-]{1,64}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface EscalationPolicy {
  readonly schemaVersion: 1; readonly policyId: string; readonly version: number;
  readonly authorisedBy: ActorRef; readonly authorisedAtUtc: string;
  /** Severities that escalate on their own. Distinct classes: ['CRITICAL'] does not include HIGH. */
  readonly severities: readonly Severity[];
  readonly minExposure: number | null;
  /** Escalate when a verified deadline is within this many ms (stage 1) or has passed (stage 2). null = deadlines never escalate. */
  readonly deadlineWarnMs: number | null;
  readonly recurrenceAtLeast: number | null;
  /** An expired exception with the finding still open escalates only for these severities. */
  readonly expiredExceptionSeverities: readonly Severity[];
  /** ActorRef.ref values allowed to record a human escalation. */
  readonly escalators: readonly string[];
}
export function validateEscalationPolicy(p: unknown): string[] {
  const e: string[] = [];
  if (!p || typeof p !== 'object') return ['POLICY_NOT_AN_OBJECT'];
  const x = p as Partial<EscalationPolicy>;
  if (x.schemaVersion !== 1) e.push('POLICY_SCHEMA_VERSION');
  if (typeof x.policyId !== 'string' || !ID_RE.test(x.policyId)) e.push('POLICY_ID');
  if (!Number.isInteger(x.version) || (x.version as number) < 1) e.push('POLICY_VERSION');
  const a = parseActorRef(x.authorisedBy);
  if (!a.ok || a.value.kind !== 'PSEUDONYM') e.push('POLICY_NOT_AUTHORISED_BY_A_PERSON');
  if (parseUtcIso(x.authorisedAtUtc) === null) e.push('POLICY_AUTHORISED_AT');
  const sevOk = (v: unknown): boolean => Array.isArray(v) && v.every(s => (SEVERITIES as readonly string[]).includes(s as string));
  if (!sevOk(x.severities)) e.push('POLICY_SEVERITIES'); if (!sevOk(x.expiredExceptionSeverities)) e.push('POLICY_EXPIRED_EXCEPTION_SEVERITIES');
  for (const [k, v] of [['minExposure', x.minExposure], ['deadlineWarnMs', x.deadlineWarnMs], ['recurrenceAtLeast', x.recurrenceAtLeast]] as const) if (v !== null && !(Number.isInteger(v) && (v as number) >= 0)) e.push(`POLICY_${k}`);
  if (!Array.isArray(x.escalators) || !x.escalators.every(r => typeof r === 'string' && /^ap1_[0-9a-f]{16}$/.test(r))) e.push('POLICY_ESCALATORS');
  return e;
}

export interface HumanEscalation {
  readonly schemaVersion: 1; readonly recordId: string; readonly identityKey: string; readonly escalatedBy: ActorRef; readonly escalatedAtUtc: string;
  readonly reasonCode: 'OWNER_REQUEST' | 'AUDIT_FINDING' | 'EXTERNAL_DEADLINE' | 'OTHER'; readonly policyVersion: number;
}
export interface EscalationRatchet { readonly reasons: readonly EscalationReason[]; readonly severity: Severity; readonly exposure: number; readonly deadlineStage: 0 | 1 | 2; readonly humanIds: readonly string[] }
export interface EscalationFacts { readonly severity: Severity; readonly exposure: number; readonly occurrences: number; readonly state: LedgerState; readonly deadlineUtc: string | null; readonly nowMs: number }
export interface EscalationDecision { readonly required: boolean; readonly ratchet: EscalationRatchet | null }

/** Derivation. `human` must already be the valid, unrevoked records of this finding (loadHumanEscalations). A resolved finding never escalates. */
export function deriveEscalation(policy: EscalationPolicy, f: EscalationFacts, human: readonly HumanEscalation[]): EscalationDecision {
  if (f.state === 'RESOLVED_OBSERVED') return { required: false, ratchet: null };
  const reasons: EscalationReason[] = [];
  if (policy.severities.includes(f.severity)) reasons.push('SEVERITY');
  if (policy.minExposure !== null && f.exposure >= policy.minExposure) reasons.push('EXPOSURE');
  let stage: 0 | 1 | 2 = 0;
  const dl = f.deadlineUtc === null ? null : parseUtcIso(f.deadlineUtc);
  if (policy.deadlineWarnMs !== null && dl !== null) { if (dl <= f.nowMs) stage = 2; else if (dl - f.nowMs <= policy.deadlineWarnMs) stage = 1; if (stage > 0) reasons.push('DEADLINE'); }
  if (policy.recurrenceAtLeast !== null && f.occurrences >= policy.recurrenceAtLeast && f.occurrences > 1) reasons.push('RECURRENCE');
  if (f.state === 'EXCEPTION_EXPIRED_OPEN' && policy.expiredExceptionSeverities.includes(f.severity)) reasons.push('EXPIRED_EXCEPTION');
  const humanIds = human.map(h => h.recordId).sort();
  if (humanIds.length > 0) reasons.push('HUMAN');
  return reasons.length === 0 ? { required: false, ratchet: null } : { required: true, ratchet: { reasons, severity: f.severity, exposure: f.exposure, deadlineStage: stage, humanIds } };
}
/** A NEW notification is due only when the situation got materially worse than what was last notified: a new reason, higher severity, higher exposure, later deadline stage or a new human record. */
export function escalationWorsened(prev: EscalationRatchet | null | undefined, next: EscalationRatchet): boolean {
  if (!prev) return true;
  return next.reasons.some(r => !prev.reasons.includes(r)) || SEVERITY_ORDER[next.severity] < SEVERITY_ORDER[prev.severity] || next.exposure > prev.exposure || next.deadlineStage > prev.deadlineStage || next.humanIds.some(i => !prev.humanIds.includes(i));
}

// ---- storage: immutable policy versions and human escalation records -----------------------------------------------------------------------------------

export async function saveEscalationPolicy(kv: KvStore, p: EscalationPolicy): Promise<'CREATED' | 'EXISTS'> {
  const bad = validateEscalationPolicy(p); if (bad.length > 0) throw new Error(`ESCALATION_POLICY_INVALID:${bad.join(',')}`);
  try { await kv.set(exlPolicyKey(p.version), p, { ttl: ttlFor('EXCEPTION_LEDGER'), failIfExists: true }); return 'CREATED'; } catch (e) { if (isAlreadyExists(e)) return 'EXISTS'; throw e; }
}
export async function loadEscalationPolicy(kv: KvStore, version: number): Promise<EscalationPolicy | null> {
  const v = await kv.get(exlPolicyKey(version)); return v !== undefined && validateEscalationPolicy(v).length === 0 ? v as EscalationPolicy : null;
}

export type RecordEscalationResult = { status: 'RECORDED' | 'REPLAY'; record: HumanEscalation } | { status: 'REFUSED'; reason: 'NOT_AN_AUTHORISED_ESCALATOR' | 'INPUT_INVALID' | 'POLICY_INVALID' };
export interface EscalationInput { identityKey: string; escalatedBy: ActorRef; clientRequestId: string; reasonCode: HumanEscalation['reasonCode']; atUtc: string }
/** The actor must be a pseudonymous person the policy lists; SYSTEM_JOB and NONE are refused. Create-only, keyed by (finding, actor, clientRequestId): a replay stores nothing twice. */
export async function recordHumanEscalation(kv: KvStore, policy: EscalationPolicy, i: EscalationInput): Promise<RecordEscalationResult> {
  if (validateEscalationPolicy(policy).length > 0) return { status: 'REFUSED', reason: 'POLICY_INVALID' };
  const a = parseActorRef(i?.escalatedBy);
  if (!a.ok || a.value.kind !== 'PSEUDONYM' || !policy.escalators.includes(a.value.ref as string)) return { status: 'REFUSED', reason: 'NOT_AN_AUTHORISED_ESCALATOR' };
  if (typeof i.identityKey !== 'string' || !KEY_RE.test(i.identityKey) || typeof i.clientRequestId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(i.clientRequestId) || parseUtcIso(i.atUtc) === null
    || !['OWNER_REQUEST', 'AUDIT_FINDING', 'EXTERNAL_DEADLINE', 'OTHER'].includes(i.reasonCode)) return { status: 'REFUSED', reason: 'INPUT_INVALID' };
  const recordId = `esc_${sha256Hex(canonicalStringify([i.identityKey, a.value.ref, i.clientRequestId])).slice(0, 32)}`;
  const record: HumanEscalation = { schemaVersion: 1, recordId, identityKey: i.identityKey, escalatedBy: a.value, escalatedAtUtc: i.atUtc, reasonCode: i.reasonCode, policyVersion: policy.version };
  try { await kv.set(exlEscalationKey(recordId), record, { ttl: ttlFor('EXCEPTION_LEDGER'), failIfExists: true }); return { status: 'RECORDED', record }; } catch (e) { if (isAlreadyExists(e)) return { status: 'REPLAY', record }; throw e; }
}
/** Append-only revocation by an authorised escalator (a second key; the original record is never rewritten). */
export async function revokeHumanEscalation(kv: KvStore, policy: EscalationPolicy, recordId: string, by: ActorRef, atUtc: string): Promise<'REVOKED' | 'REFUSED'> {
  const a = parseActorRef(by);
  if (!a.ok || a.value.kind !== 'PSEUDONYM' || !policy.escalators.includes(a.value.ref as string) || !ID_RE.test(recordId) || parseUtcIso(atUtc) === null) return 'REFUSED';
  try { await kv.set(exlEscalationRevokedKey(recordId), { recordId, revokedBy: a.value, revokedAtUtc: atUtc }, { ttl: ttlFor('EXCEPTION_LEDGER'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
  return 'REVOKED';
}
/** Valid = stored, well-formed, made by an actor the CURRENT policy lists, not revoked. Reads one listing plus two gets per record (bounded by MAX_HUMAN_ESCALATIONS). */
export async function loadHumanEscalations(kv: KvStore, policy: EscalationPolicy): Promise<Map<string, HumanEscalation[]>> {
  const out = new Map<string, HumanEscalation[]>();
  const keys = await listAllKeys(kv, KEY_FAMILIES.EXCEPTION_LEDGER.prefix + 'esc:', MAX_HUMAN_ESCALATIONS);
  for (const k of keys) {
    const r = await kv.get(k) as HumanEscalation | undefined;
    const a = parseActorRef(r?.escalatedBy);
    if (!r || r.schemaVersion !== 1 || !KEY_RE.test(r.identityKey) || !a.ok || a.value.kind !== 'PSEUDONYM' || !policy.escalators.includes(a.value.ref as string)) continue;
    if ((await kv.get(exlEscalationRevokedKey(r.recordId))) !== undefined) continue;
    (out.get(r.identityKey) ?? out.set(r.identityKey, []).get(r.identityKey) as HumanEscalation[]).push(r);
  }
  return out;
}
