/**
 * R76F IDENT2 (C4.1 / C6.1): the machine-readable inventory of every record class that carries an identity reference (a pseudonym `ap1_...`, an owner label, or an erasable link) and the
 * erasure vocabulary every agent uses. docs/enterprise/IDENTITY_RECORD_CLASSES_R76.md is the human table; tests/domain/enterprise/identityRecordClassesR76.test.ts keeps the two aligned.
 * Pure data. Nothing here reads storage.
 */
export const ERASURE_STATES = ['DISPLAY_REDACTION', 'EXPORT_REDACTION', 'STORAGE_RESTRICTION', 'ERASED', 'RETENTION_EXCEPTION'] as const;
export type ErasureState = typeof ERASURE_STATES[number];
/** Only these two may be reported as complete (C6.1). The first three leave the identifying original stored. */
export const COMPLETE_STATES: readonly ErasureState[] = Object.freeze(['ERASED', 'RETENTION_EXCEPTION'] as const);
export const isCompleteState = (s: ErasureState): boolean => COMPLETE_STATES.includes(s);

export type Location = 'INSIDE_HASH' | 'OUTSIDE_HASH' | 'PLAIN_CELL' | 'LINK' | 'SECRET' | 'DERIVED';
export interface IdentityRecordClass {
  readonly id: string; readonly family: string; readonly field: string; readonly location: Location;
  /** Form of the reference: a person pseudonym, a free-text label, an erasable link, or a key. */
  readonly form: 'PSEUDONYM' | 'FREE_TEXT_LABEL' | 'LINK' | 'KEY_MATERIAL' | 'COMMITMENT' | 'NONE';
  /** How an erasure removes it (v1 = records written before payload v2). */
  readonly erasure: 'ENVELOPE_UNATTRIBUTE' | 'LEDGER_SCRUB' | 'LINK_DELETE' | 'TRANSFORM_AND_DISPOSE' | 'KEY_DELETE' | 'SEALED_REDACTION' | 'NOT_DETECTABLE' | 'BY_CONSTRUCTION';
  /** Reported by the erasure scan/receipt per class. */
  readonly reported: boolean;
}
const c = (id: string, family: string, field: string, location: Location, form: IdentityRecordClass['form'], erasure: IdentityRecordClass['erasure'], reported = true): IdentityRecordClass =>
  Object.freeze({ id, family, field, location, form, erasure, reported });

export const IDENTITY_RECORD_CLASSES: readonly IdentityRecordClass[] = Object.freeze([
  c('CAMPAIGN_APPROVERS_V1', 'cmp (KVS)', 'payload.approvers[]', 'INSIDE_HASH', 'PSEUDONYM', 'TRANSFORM_AND_DISPOSE'),
  c('CAMPAIGN_APPROVERS_V2', 'cmp (KVS)', 'payload.approverSlots[].commitment', 'INSIDE_HASH', 'COMMITMENT', 'BY_CONSTRUCTION'),
  c('CAMPAIGN_CREATION_FINGERPRINT_V1', 'cmp (KVS)', 'payload.creationFingerprint (hash over the approver list)', 'INSIDE_HASH', 'PSEUDONYM', 'TRANSFORM_AND_DISPOSE'),
  c('REVIEW_ITEM_ASSIGNEE_V1', 'rvw (KVS)', 'payload.assignment.assignee {kind:ACTOR}', 'INSIDE_HASH', 'PSEUDONYM', 'TRANSFORM_AND_DISPOSE'),
  c('REVIEW_ITEM_ASSIGNEE_V2', 'rvw (KVS)', 'payload.assignment.assignee {kind:ACTOR_COMMITTED}', 'INSIDE_HASH', 'COMMITMENT', 'BY_CONSTRUCTION'),
  c('REMEDIATION_OWNER_SLOT', 'rem (ftgov)', 'payload.ownerSlot', 'INSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('DECISION_JUSTIFICATION_TEXT', 'dec (ftgov)', 'payload.justification', 'INSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('EXCEPTION_JUSTIFICATION_TEXT', 'exc (ftgov)', 'payload.justification', 'INSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('APPROVAL_REJECTION_REASON_TEXT', 'apr (ftgov)', 'payload.reason (REJECTED)', 'INSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('DRIFT_ACK_NOTE_TEXT', 'policy (_drift-ack, KVS)', 'note', 'OUTSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('CAMPAIGN_TEMPLATE_NAME_TEXT', 'tpl (KVS)', 'payload.template.name', 'INSIDE_HASH', 'FREE_TEXT_LABEL', 'NOT_DETECTABLE'),
  c('REMEDIATION_LINK_EVENT_COMMITMENT', 'rem (ftgov)', 'payload.attributionCommitment', 'INSIDE_HASH', 'COMMITMENT', 'BY_CONSTRUCTION'),
  c('RECORD_ENVELOPE_ACTOR', 'run pev cmp rvw dec apr exc rem ver tpl', 'envelope.actor', 'OUTSIDE_HASH', 'PSEUDONYM', 'ENVELOPE_UNATTRIBUTE'),
  c('CAMPAIGN_AUDIT_EVENT_ACTOR', 'cmp (KVS)', 'envelope.actor of AUDIT_EVENT records', 'OUTSIDE_HASH', 'PSEUDONYM', 'ENVELOPE_UNATTRIBUTE'),
  c('ACTOR_LINK', 'actlink', '{recordId, actorRef, nonce[, slotId, mac]}', 'LINK', 'LINK', 'LINK_DELETE'),
  c('REMEDIATION_LEDGER_CONFIRMED_BY', 'rdl (ftgov)', 'links[].confirmedByRef', 'PLAIN_CELL', 'PSEUDONYM', 'LEDGER_SCRUB'),
  c('ROLE_ASSIGNMENT_LEDGER', 'ectl:roles', 'actor, grantedBy, revokedBy', 'PLAIN_CELL', 'PSEUDONYM', 'LEDGER_SCRUB'),
  c('AUDITOR_GRANT_LEDGER', 'ectl:auditors', 'auditor, grantedBy, revokedBy', 'PLAIN_CELL', 'PSEUDONYM', 'LEDGER_SCRUB'),
  c('ESCALATION_POLICY', 'exl:pol', 'authorisedBy, escalators[]', 'PLAIN_CELL', 'PSEUDONYM', 'LEDGER_SCRUB'),
  c('HUMAN_ESCALATION', 'exl:esc, exl:escx', 'escalatedBy, revokedBy', 'PLAIN_CELL', 'PSEUDONYM', 'LEDGER_SCRUB'),
  c('WRITE_CHANGE_PLAN_ACTORS', 'wchg (WRITE_CHANGE)', 'proposer, approver, plan.proposer (inside the plan hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('RECOMMENDATION_LIFECYCLE_ACTORS', 'exl:rec:r (EXCEPTION_LEDGER)', 'lifecycle.proposedBy, approval.approvedBy, history[].actor (outside the proposal hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('RECERT_DECISION_ACTOR', 'exl:rcd (EXCEPTION_LEDGER)', 'decidedBy (inside the record hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('RECERT_APPROVAL_ACTOR', 'exl:rca (EXCEPTION_LEDGER)', 'approvedBy (outside the approval hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('POLICY_DEFINITION_ACTOR', 'exl:pep (EXCEPTION_LEDGER)', 'definedBy (outside the policy content hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('POLICY_EXCEPTION_ACTOR', 'exl:pex (EXCEPTION_LEDGER)', 'requestedBy (inside the request hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('POLICY_EXCEPTION_APPROVAL_ACTOR', 'exl:pea (EXCEPTION_LEDGER)', 'approvedBy (outside the approval hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('POLICY_PROMOTION_LINK_ACTOR', 'exl:pel (EXCEPTION_LEDGER)', 'promotedBy (outside every hash)', 'PLAIN_CELL', 'PSEUDONYM', 'SEALED_REDACTION'),
  c('ERASURE_JOB_TARGET', 'erj', 'job.targetRef (open job only)', 'PLAIN_CELL', 'PSEUDONYM', 'BY_CONSTRUCTION', false),
  c('SUBJECT_BINDING_KEY', 'secret store bindsec:<selector>', 'per-subject attribution binding key', 'SECRET', 'KEY_MATERIAL', 'KEY_DELETE'),
  c('INSTALL_ACTOR_SECRET', 'secret store actsec:1', 'per-install pseudonym HMAC secret', 'SECRET', 'KEY_MATERIAL', 'NOT_DETECTABLE', false),
  c('TRANSFORMATION_CERTIFICATE', 'ftrdx', 'transformedFrom.originalContentSha256 (hash of the original, no identity)', 'DERIVED', 'NONE', 'BY_CONSTRUCTION', false),
]);
export const classById = (id: string): IdentityRecordClass | undefined => IDENTITY_RECORD_CLASSES.find((x) => x.id === id);

/** Classes whose identifying original must be transformed and disposed (v1 hashed payload references). */
export const TRANSFORM_CLASSES: readonly string[] = Object.freeze(IDENTITY_RECORD_CLASSES.filter((x) => x.erasure === 'TRANSFORM_AND_DISPOSE').map((x) => x.id));

/** Derived views, queues, caches and indexes inspected for identity (C4.1). Each carries NO identity by construction; `guard` names the test that keeps it so. */
export const IDENTITY_FREE_SURFACES: readonly { surface: string; why: string }[] = Object.freeze([
  { surface: 'campaign priority index (cpx)', why: 'item id, finding id, project id, severity only' },
  { surface: 'history pages / index (hpage, hindex)', why: 'link events carry commitments, not pseudonyms; actor is envelope-only' },
  { surface: 'collection / publication queues (queue.ts)', why: 'payloads carry run ids and scope, never an actor reference' },
  { surface: 'licence cache (lic)', why: 'licence fields only' },
  { surface: 'evidence packs v5 and exports', why: 'actors are pack-local labels ("Actor N"); ownerSlot and role slots are labels' },
  { surface: 'briefing and gadget views', why: 'derived at read time; people appear as labels or selectors' },
]);
