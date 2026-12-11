/**
 * Change attribution slot (R77 AI-4). Pure. With the current scopes FirstTry observes THAT access configuration changed between two collections, never WHO changed it (the Jira audit log is not read).
 * The DTO therefore has two states: UNKNOWN_NO_AUDIT_SOURCE (the only one producible today) and ATTRIBUTED_BY_AUDIT_RECORD, which `attributedByAuditRecord` builds ONLY from an audit-record evidence reference
 * (record id + hash + observed-at inside the comparison window) that the future, isolated audit-log integration supplies. No other code path can create the second state; no sentence claims an actor otherwise.
 */
import { HEX64, parseUtcIso } from '../canonical';

export type AttributionStatus = 'UNKNOWN_NO_AUDIT_SOURCE' | 'ATTRIBUTED_BY_AUDIT_RECORD';
export interface AuditRecordRef { readonly recordId: string; readonly recordHash: string; readonly observedAtUtc: string; readonly actorRef: string }
export interface ChangeWindow { readonly fromUtc: string; readonly toUtc: string }
export interface Attribution { readonly status: AttributionStatus; readonly source: 'NONE' | 'JIRA_AUDIT_RECORD'; readonly actorRef: string | null; readonly auditRecord: { readonly recordId: string; readonly recordHash: string; readonly observedAtUtc: string } | null; readonly note: string }

export const UNKNOWN_ATTRIBUTION_NOTE = 'FirstTry cannot say who made this change: the Jira audit log is not read (it needs a scope that is not granted). The change was observed between the two collection times only.';
export const UNKNOWN_ATTRIBUTION: Attribution = Object.freeze({ status: 'UNKNOWN_NO_AUDIT_SOURCE', source: 'NONE', actorRef: null, auditRecord: null, note: UNKNOWN_ATTRIBUTION_NOTE });

const RECORD_ID = /^[A-Za-z0-9._:-]{1,64}$/;
/** A pseudonymous account reference only: never an e-mail address, display name or raw account id. */
const ACTOR_REF = /^(actor|pseud)_[0-9a-f]{16,64}$/;

export function attributedByAuditRecord(ref: AuditRecordRef, window: ChangeWindow): { ok: true; value: Attribution } | { ok: false; code: string } {
  if (!ref || typeof ref !== 'object') return { ok: false, code: 'AUDIT_REF_MISSING' };
  if (typeof ref.recordId !== 'string' || !RECORD_ID.test(ref.recordId)) return { ok: false, code: 'AUDIT_RECORD_ID_INVALID' };
  if (typeof ref.recordHash !== 'string' || !HEX64.test(ref.recordHash)) return { ok: false, code: 'AUDIT_RECORD_HASH_INVALID' };
  if (typeof ref.actorRef !== 'string' || !ACTOR_REF.test(ref.actorRef)) return { ok: false, code: 'AUDIT_ACTOR_NOT_PSEUDONYMOUS' };
  const at = parseUtcIso(ref.observedAtUtc), a = parseUtcIso(window?.fromUtc), b = parseUtcIso(window?.toUtc);
  if (at === null || a === null || b === null || a > b) return { ok: false, code: 'AUDIT_TIME_INVALID' };
  if (at < a || at > b) return { ok: false, code: 'AUDIT_RECORD_OUTSIDE_WINDOW' };
  return { ok: true, value: Object.freeze({ status: 'ATTRIBUTED_BY_AUDIT_RECORD', source: 'JIRA_AUDIT_RECORD', actorRef: ref.actorRef, auditRecord: { recordId: ref.recordId, recordHash: ref.recordHash, observedAtUtc: ref.observedAtUtc }, note: 'Attributed by the referenced Jira audit record (the record, not a FirstTry observation, names the actor).' }) };
}

/** Validates a DTO attribution (e.g. one read back): the second state is accepted only with a complete audit reference. */
export function isValidAttribution(a: unknown): a is Attribution {
  if (!a || typeof a !== 'object') return false;
  const x = a as Attribution;
  if (x.status === 'UNKNOWN_NO_AUDIT_SOURCE') return x.source === 'NONE' && x.actorRef === null && x.auditRecord === null && typeof x.note === 'string';
  if (x.status === 'ATTRIBUTED_BY_AUDIT_RECORD') return x.source === 'JIRA_AUDIT_RECORD' && typeof x.actorRef === 'string' && ACTOR_REF.test(x.actorRef) && !!x.auditRecord && RECORD_ID.test(x.auditRecord.recordId) && HEX64.test(x.auditRecord.recordHash) && parseUtcIso(x.auditRecord.observedAtUtc) !== null;
  return false;
}
