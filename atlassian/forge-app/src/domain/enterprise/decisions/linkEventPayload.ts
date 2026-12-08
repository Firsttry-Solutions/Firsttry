/**
 * R74 remediation history: payload of a MATERIAL remediation-link event, stored as a governance record of the EXISTING kind REMEDIATION (no new RecordKind) with
 * payloadType TASK_LINK_EVENT (the same discriminated-payload pattern CAMPAIGN already uses for TEMPLATE / INSTANCE / AUDIT_EVENT). See docs/enterprise/REMEDIATION_HISTORY.md.
 * Pure: no I/O, no clock. Ids and codes only: never a Jira issue key, summary, status name or any Jira text; never an actor (the actor lives outside the content hash).
 */
import { HEX64, UTC_ISO_PATTERN, compileStrict, type JsonValue } from '../canonical';

export const LINK_EVENT_TYPE = 'TASK_LINK_EVENT' as const;
export const LINK_EVENTS = ['LINKED', 'LINK_REJECTED', 'RECURRED'] as const;
export type LinkEventKind = typeof LINK_EVENTS[number];
export const LINK_SOURCES = ['EXPLICIT', 'AUTO_STRONG', 'HUMAN_CONFIRMED'] as const;
/** Who or what decided (never WHO as a person): a deterministic rule, a documented marker, or a human action. */
export const LINK_AUTHORITIES = ['EXPLICIT_MARKER', 'STRONG_MATCH_POLICY', 'HUMAN_CONFIRMATION', 'HUMAN_REJECTION', 'RECURRENCE_OBSERVATION'] as const;
/**
 * ATTRIBUTED       a person acted and a commitment binds the stored pseudonym (verify with remediationHistory.verifyAttribution; erasable).
 * NOT_PERSISTED    a person acted but identity persistence is OFF: nothing was recorded, none invented.
 * NOT_RECORDED     a person acted but no binding could be produced (legacy ledger without a stored actor): honest absence.
 * SYSTEM           no person: a deterministic system rule or observation.
 */
export const LINK_ATTRIBUTIONS = ['ATTRIBUTED', 'NOT_PERSISTED', 'NOT_RECORDED', 'SYSTEM'] as const;
export const LINK_CONFIDENCES = ['LINKED_EXPLICIT', 'STRONG_AUTHORISED', 'PROBABLE', 'AMBIGUOUS', 'NONE'] as const;

export interface LinkEventPayload {
  payloadType: typeof LINK_EVENT_TYPE; payloadVersion: 2; sequence: number;
  /** The AUTHORITATIVE remediation state this event belongs to: the stable finding+resource scope id (`fsc_`), or the review item id (`rvw_`) when the finding has no scope. Events are never re-anchored under another campaign's item. */
  subjectId: string;
  /** Reference only: the review item (campaign) through which the action happened. */
  reviewItemId: string; findingId: string; projectId: string;
  /** Durable unique id of this event (equals the record id; derived from subject, kind, issue and discriminator). */
  eventId: string;
  /** The ACTUAL time of the action (never the reconciliation time); null only for a legacy event whose time was never stored. */
  eventAtUtc: string | null;
  authority: typeof LINK_AUTHORITIES[number];
  /** Deterministic policy that justified an automatic link (null otherwise). */
  policy: string | null;
  attribution: typeof LINK_ATTRIBUTIONS[number];
  /** sha256 commitment over (eventId, pseudonym, secret nonce held only in the erasable actor link); non-null iff attribution is ATTRIBUTED. It proves WHICH pseudonym, never who the person is. */
  attributionCommitment: string | null;
  event: LinkEventKind;
  /** Opaque numeric Jira issue id (the operational ledger already stores it); never a key. */
  issueId: string;
  /** LINKED only. EXPLICIT = documented marker, AUTO_STRONG = automatic unique strong match, HUMAN_CONFIRMED = a person confirmed it. */
  source: typeof LINK_SOURCES[number] | null;
  confidence: typeof LINK_CONFIDENCES[number] | null;
  /** Signal codes that justified an AUTO_STRONG link (sorted, unique). */
  signals: string[];
  /** True when a human took this action (confirmation or rejection). Who it was is NOT in the payload: see the envelope actor and its hash exclusion. */
  humanAction: boolean;
  /** The authoritative evidence reference of the finding this event is about (the review item's observation). */
  evidence: { snapshotId: string; contentHash: string };
  /** RECURRED only: hash of the evidence in which the finding returned. */
  observationHash: string | null;
}

const check = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadType', 'payloadVersion', 'sequence', 'subjectId', 'eventId', 'eventAtUtc', 'authority', 'policy', 'attribution', 'attributionCommitment', 'reviewItemId', 'findingId', 'projectId', 'event', 'issueId', 'source', 'confidence', 'signals', 'humanAction', 'evidence', 'observationHash'],
  properties: {
    payloadType: { const: LINK_EVENT_TYPE }, payloadVersion: { const: 2 }, sequence: { type: 'integer', minimum: 1, maximum: 100000 },
    subjectId: { type: 'string', pattern: '^(rvw|fsc)_[0-9a-f]{32}$' }, eventId: { type: 'string', pattern: '^rem_[0-9a-f]{32}$' }, eventAtUtc: { anyOf: [{ type: 'null' }, { type: 'string', pattern: UTC_ISO_PATTERN }] },
    authority: { enum: [...LINK_AUTHORITIES] }, policy: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[A-Za-z0-9:._>=-]{1,80}$' }] },
    attribution: { enum: [...LINK_ATTRIBUTIONS] }, attributionCommitment: { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] },
    reviewItemId: { type: 'string', pattern: '^rvw_[0-9a-f]{32}$' }, findingId: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,64}$' }, projectId: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,64}$' },
    event: { enum: [...LINK_EVENTS] }, issueId: { type: 'string', pattern: '^[0-9]{1,18}$' },
    source: { anyOf: [{ type: 'null' }, { enum: [...LINK_SOURCES] }] }, confidence: { anyOf: [{ type: 'null' }, { enum: [...LINK_CONFIDENCES] }] },
    signals: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{2,59}$' } }, humanAction: { type: 'boolean' },
    evidence: { type: 'object', additionalProperties: false, required: ['snapshotId', 'contentHash'], properties: { snapshotId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' }, contentHash: { type: 'string', pattern: HEX64.source } } },
    observationHash: { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] },
  },
});

export function validateLinkEventPayload(p: Record<string, JsonValue>): string[] {
  const e = check(p);
  if (e.length > 0) return e;
  const x = p as unknown as LinkEventPayload; const bad: string[] = [];
  const sorted = x.signals.every((s, i) => i === 0 || x.signals[i - 1] < s);
  if (!sorted) bad.push('LINK_EVENT_SIGNALS_NOT_SORTED_UNIQUE');
  if (x.event === 'LINKED') {
    if (x.source === null || x.confidence === null) bad.push('LINK_EVENT_LINKED_REQUIRES_SOURCE');
    if (x.humanAction !== (x.source === 'HUMAN_CONFIRMED')) bad.push('LINK_EVENT_HUMAN_FLAG_INCONSISTENT');
    if (x.signals.length > 0 && x.source !== 'AUTO_STRONG') bad.push('LINK_EVENT_SIGNALS_ONLY_FOR_AUTO');
  } else if (x.source !== null || x.confidence !== null || x.signals.length > 0) bad.push('LINK_EVENT_FIELDS_ONLY_FOR_LINKED');
  if ((x.attribution === 'ATTRIBUTED') !== (x.attributionCommitment !== null)) bad.push('LINK_EVENT_COMMITMENT_INCONSISTENT');
  if (x.humanAction === (x.attribution === 'SYSTEM')) bad.push('LINK_EVENT_ATTRIBUTION_INCONSISTENT');
  if ((x.policy !== null) !== (x.source === 'AUTO_STRONG')) bad.push('LINK_EVENT_POLICY_ONLY_FOR_AUTO');
  if (x.event === 'LINK_REJECTED' && !x.humanAction) bad.push('LINK_EVENT_REJECTION_IS_HUMAN');
  if (x.event === 'RECURRED' && (x.humanAction || x.observationHash === null)) bad.push('LINK_EVENT_RECURRENCE_REQUIRES_OBSERVATION');
  if (x.event !== 'RECURRED' && x.observationHash !== null) bad.push('LINK_EVENT_OBSERVATION_ONLY_FOR_RECURRENCE');
  return bad;
}
