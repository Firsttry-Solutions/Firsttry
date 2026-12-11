/**
 * Person erasure of records whose hash covers an identity (R77 OPS-JOURNEY 3, IDENTITY_RECORD_CLASSES: WRITE_CHANGE_PLAN_ACTORS, RECOMMENDATION_LIFECYCLE_ACTORS, RECERT_DECISION_ACTOR). PURE.
 *
 * SEALED REDACTION. The pseudonym is replaced by ERASED_ACTOR_REF everywhere it is stored. Where the identity sits INSIDE a hash (the proposer inside a plan body, the decider inside a decision
 * record hash) the ORIGINAL hash stays stored as provenance (it is the identifier other records bind to: change id, idempotency keys, receipts) and an `erasure` seal is added that holds
 * (a) the original hash, (b) a hash of the REDACTED content. After erasure the record is verified against the seal: any later edit of the redacted content is still detected, and every reference to the
 * original hash still resolves. The original hash is NOT recomputable any more (that would need the pseudonym): that is the stated price, and `sealHolds` reports it as SEALED, never as the original.
 * Where the identity sits OUTSIDE every hash (recommendation lifecycle, approver of a plan) the value is replaced and nothing else changes.
 */
import { canonicalJson, sha256Hex } from './canonical';
import { ERASED_ACTOR_REF } from './roleAssignments';
import { ACTOR_REF_PATTERN } from './actorRef';

export const SEAL_SCHEMA = 'ft.identityErasure@1' as const;
export interface ErasureSeal { readonly schema: typeof SEAL_SCHEMA; readonly originalHash: string; readonly redactedSha256: string }
export type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const hit = (r: unknown, ref: string | null): boolean => typeof r === 'string' && r !== ERASED_ACTOR_REF && ACTOR_REF_PATTERN.test(r) && (ref === null || r === ref);
/** An ActorRef object {kind:'PSEUDONYM', ref} naming the target becomes the erased pseudonym; anything else is returned as is. */
export function redactActor(a: unknown, ref: string | null): { value: unknown; changed: number } {
  if (isObj(a) && a.kind === 'PSEUDONYM' && hit(a.ref, ref)) return { value: { kind: 'PSEUDONYM', ref: ERASED_ACTOR_REF }, changed: 1 };
  return { value: a, changed: 0 };
}
const GOV_SCHEMA = /^ft\.writeChange\.[A-Za-z]+@1$/;
export const isGovernedChange = (v: unknown): v is Json => isObj(v) && typeof v.schema === 'string' && GOV_SCHEMA.test(v.schema) && isObj(v.plan) && typeof v.planHash === 'string';
export const sealOf = (v: unknown): ErasureSeal | null => (isObj(v) && isObj(v.erasure) && v.erasure.schema === SEAL_SCHEMA && typeof v.erasure.originalHash === 'string' && typeof v.erasure.redactedSha256 === 'string' ? (v.erasure as unknown as ErasureSeal) : null);

/** Governed change record (every capability schema): proposer, approver (outside the plan hash) and plan.proposer (INSIDE the plan hash, sealed). */
export function redactChange(rec: Json, ref: string | null): { value: Json; changed: number } {
  let changed = 0; const out: Json = { ...rec };
  for (const f of ['proposer', 'approver']) { const r = redactActor(out[f], ref); if (r.changed) { out[f] = r.value; changed++; } }
  const plan = out.plan as Json;
  if (hit(plan.proposer, ref)) {
    const redacted = { ...plan, proposer: ERASED_ACTOR_REF };
    out.plan = redacted; changed++;
    out.erasure = { schema: SEAL_SCHEMA, originalHash: String(rec.planHash), redactedSha256: sha256Hex(canonicalJson(redacted)) } satisfies ErasureSeal;
  }
  return { value: out, changed };
}
/** The plan-binding check of a (possibly erased) change record: original records recompute the plan hash; sealed records verify the seal and that the original hash is the retained one. */
export function planBindingBroken(r: { plan: unknown; planHash: string }, recompute: (plan: never) => string): boolean {
  const s = sealOf(r);
  if (s === null) return recompute(r.plan as never) !== r.planHash;
  return !(isObj(r.plan) && r.plan.proposer === ERASED_ACTOR_REF && s.originalHash === r.planHash && s.redactedSha256 === sha256Hex(canonicalJson(r.plan)));
}

/** Recommendation lifecycle (outside the proposal hash): proposedBy, approval.approvedBy, and the truncated actor label of each history entry. */
export function redactRecommendation(rec: Json, ref: string | null): { value: Json; changed: number } {
  if (!isObj(rec.lifecycle)) return { value: rec, changed: 0 };
  let changed = 0; const l: Json = { ...rec.lifecycle };
  const p = redactActor(l.proposedBy, ref); if (p.changed) { l.proposedBy = p.value; changed++; }
  if (isObj(l.approval)) { const a = redactActor(l.approval.approvedBy, ref); if (a.changed) { l.approval = { ...l.approval, approvedBy: a.value }; changed++; } }
  if (Array.isArray(l.history)) l.history = l.history.map((h) => {
    if (!isObj(h) || typeof h.actor !== 'string' || !h.actor.startsWith('actor:ap1_') || h.actor === 'actor:erased') return h;
    if (ref !== null && h.actor !== `actor:${ref.slice(0, 8)}`) return h;
    changed++; return { ...h, actor: 'actor:erased' };
  });
  return { value: changed === 0 ? rec : { ...rec, lifecycle: l }, changed };
}
/** Any pseudonym still present (other than the erased one) in a value: used by the residual check. */
export const REF_G = /ap1_[0-9a-f]{16}/g;
export const refsIn = (v: unknown): string[] => [...new Set(JSON.stringify(v).match(REF_G) ?? [])].filter((x) => x !== ERASED_ACTOR_REF);
