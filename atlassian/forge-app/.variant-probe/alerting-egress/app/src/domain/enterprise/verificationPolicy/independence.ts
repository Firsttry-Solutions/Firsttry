/**
 * R76b REVIEWER INDEPENDENCE: the attesting person is not a person who created, owned or executed the corrective action, confirmed the corrective link or accepted the risk. Derived ONLY from the
 * trusted pseudonymous actor refs stored on the item's ledger records (REMEDIATION records carry the planner/owner/link confirmer, EXCEPTION and ACCEPT_RISK decision records the risk accepter);
 * nothing is read from a request. Pure.
 *  - INDEPENDENT     the reviewer is an identifiable person, every involved person is identifiable, at least one is on record, and none equals the reviewer.
 *  - SELF_REVIEW     the reviewer's ref equals an involved person's ref: NOT independent (takes precedence).
 *  - UNDETERMINABLE  identity of the reviewer or of an involved person is not persisted or erased, or no involved person is on record: independence cannot be established and NEVER counts as independent.
 * LIMIT (stated): the Jira assignee/executor of the corrective task is not persisted by FirstTry, so "executed" is covered only where that person also made a FirstTry record.
 */
import { ACTOR_REF_PATTERN, type ActorRef } from '../actorRef';
import type { GovernanceRecord } from '../governanceRecord';
import { payloadOf } from '../decisions/derive';
import type { DecisionPayload } from '../decisions/payloads';

export const INDEPENDENCE_STATES = ['INDEPENDENT', 'SELF_REVIEW', 'UNDETERMINABLE'] as const;
export type Independence = typeof INDEPENDENCE_STATES[number];
export type InvolvedRole = 'CORRECTIVE_ACTION' | 'RISK_ACCEPTANCE';
export interface Involved { readonly role: InvolvedRole; readonly actor: ActorRef }
export interface IndependenceAssessment { readonly result: Independence; readonly reasons: readonly string[] }

/** R76 IDENT: an identifiable person is a PSEUDONYM with a well-formed reference. A malformed or unknown value (no ref, `unknown`, a wrong shape) is NOT a person and can never establish independence. */
const isIdentifiable = (a: ActorRef | null | undefined): boolean => !!a && a.kind === 'PSEUDONYM' && typeof a.ref === 'string' && ACTOR_REF_PATTERN.test(a.ref);
export function assessIndependence(reviewer: ActorRef, involved: readonly Involved[]): IndependenceAssessment {
  if (!isIdentifiable(reviewer)) return { result: 'UNDETERMINABLE', reasons: ['REVIEWER_NOT_IDENTIFIABLE'] };
  if (involved.some((i) => !i || !i.actor || (i.actor.kind === 'PSEUDONYM' && !isIdentifiable(i.actor)))) return { result: 'UNDETERMINABLE', reasons: ['INVOLVED_PERSON_NOT_IDENTIFIABLE'] };
  const persons = involved.filter((i) => i.actor.kind === 'PSEUDONYM');
  if (persons.some((i) => i.actor.ref === reviewer.ref)) return { result: 'SELF_REVIEW', reasons: [...new Set(persons.filter((i) => i.actor.ref === reviewer.ref).map((i) => `SAME_PERSON_AS_${i.role}`))].sort() };
  if (involved.some((i) => i.actor.kind === 'NONE')) return { result: 'UNDETERMINABLE', reasons: ['INVOLVED_PERSON_NOT_IDENTIFIABLE'] };
  if (persons.length === 0) return { result: 'UNDETERMINABLE', reasons: ['NO_INVOLVED_PERSON_ON_RECORD'] };
  return { result: 'INDEPENDENT', reasons: [] };
}
/** The persons the ledger records as involved. SYSTEM_JOB records are not persons and are skipped; an erased (NONE) actor stays in the list so independence is UNDETERMINABLE, never assumed. */
export function involvedFromLedger(records: readonly GovernanceRecord[]): Involved[] {
  const out: Involved[] = [];
  for (const r of records) {
    if (r.actor.kind === 'SYSTEM_JOB') continue;
    if (r.kind === 'REMEDIATION') out.push({ role: 'CORRECTIVE_ACTION', actor: r.actor });
    else if (r.kind === 'EXCEPTION') out.push({ role: 'RISK_ACCEPTANCE', actor: r.actor });
    else if (r.kind === 'DECISION' && payloadOf<DecisionPayload>(r).outcome === 'ACCEPT_RISK') out.push({ role: 'RISK_ACCEPTANCE', actor: r.actor });
  }
  return out;
}
export const hasRiskAcceptance = (records: readonly GovernanceRecord[]): boolean => records.some((r) => r.kind === 'EXCEPTION' || (r.kind === 'DECISION' && payloadOf<DecisionPayload>(r).outcome === 'ACCEPT_RISK'));
