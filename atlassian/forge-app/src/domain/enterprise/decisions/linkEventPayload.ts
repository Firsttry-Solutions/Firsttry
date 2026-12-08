/**
 * R74 remediation history: payload of a MATERIAL remediation-link event, stored as a governance record of the EXISTING kind REMEDIATION (no new RecordKind) with
 * payloadType TASK_LINK_EVENT (the same discriminated-payload pattern CAMPAIGN already uses for TEMPLATE / INSTANCE / AUDIT_EVENT). See docs/enterprise/REMEDIATION_HISTORY.md.
 * Pure: no I/O, no clock. Ids and codes only: never a Jira issue key, summary, status name or any Jira text; never an actor (the actor lives outside the content hash).
 */
import { HEX64, compileStrict, type JsonValue } from '../canonical';

export const LINK_EVENT_TYPE = 'TASK_LINK_EVENT' as const;
export const LINK_EVENTS = ['LINKED', 'LINK_REJECTED', 'RECURRED'] as const;
export type LinkEventKind = typeof LINK_EVENTS[number];
export const LINK_SOURCES = ['EXPLICIT', 'AUTO_STRONG', 'HUMAN_CONFIRMED'] as const;
export const LINK_CONFIDENCES = ['LINKED_EXPLICIT', 'STRONG_AUTHORISED', 'PROBABLE', 'AMBIGUOUS', 'NONE'] as const;

export interface LinkEventPayload {
  payloadType: typeof LINK_EVENT_TYPE; payloadVersion: 1; sequence: number;
  reviewItemId: string; findingId: string; projectId: string;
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
  required: ['payloadType', 'payloadVersion', 'sequence', 'reviewItemId', 'findingId', 'projectId', 'event', 'issueId', 'source', 'confidence', 'signals', 'humanAction', 'evidence', 'observationHash'],
  properties: {
    payloadType: { const: LINK_EVENT_TYPE }, payloadVersion: { const: 1 }, sequence: { type: 'integer', minimum: 1, maximum: 100000 },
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
  if (x.event === 'LINK_REJECTED' && !x.humanAction) bad.push('LINK_EVENT_REJECTION_IS_HUMAN');
  if (x.event === 'RECURRED' && (x.humanAction || x.observationHash === null)) bad.push('LINK_EVENT_RECURRENCE_REQUIRES_OBSERVATION');
  if (x.event !== 'RECURRED' && x.observationHash !== null) bad.push('LINK_EVENT_OBSERVATION_ONLY_FOR_RECURRENCE');
  return bad;
}
