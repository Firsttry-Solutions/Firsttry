/**
 * Changes since last review (R77 CR-14, A9, A10). Pure: no clock, no storage, no platform import.
 * It only SELECTS, FILTERS, PAGES and LABELS the result of the existing drift engine, and defines the two small stored entry types (baseline designation, drift acknowledgement).
 * Observation only: FirstTry sees THAT permission-relevant configuration changed between two collections, never WHO changed it (the Jira audit log is not read).
 */
import { contentHashOf, HEX64, parseUtcIso } from '../canonical';
import { personalDataPatterns, refuseLabel } from '../freeText';
import type { DriftEntity, DriftItem } from '../drift/driftEngine';

export const PERMISSION_RELEVANT_ENTITIES: ReadonlySet<DriftEntity> = new Set<DriftEntity>([
  'PROJECT', 'PROJECT_PRIVACY', 'SCHEME_ASSIGNMENT', 'ANYONE_GRANT', 'ANY_LOGGED_IN_GRANT', 'CUSTOMER_PORTAL_GRANT', 'APPLICATION_ROLE_GRANT', 'GROUP_GRANT', 'ROLE_GRANT', 'DYNAMIC_HOLDER', 'DIRECT_USER_GRANTS', 'ROLE_USER_ACTORS', 'ADMIN_GROUP',
]);
export const isPermissionRelevant = (e: DriftEntity): boolean => PERMISSION_RELEVANT_ENTITIES.has(e);

export const ATTRIBUTION_UNKNOWN = 'UNKNOWN_NO_AUDIT_SOURCE' as const;
export const ATTRIBUTION_NOTE = 'FirstTry cannot say who made a change: the Jira audit log is not read (it needs a scope that is not granted). Changes were observed between the two collection times only.';
export const NOT_EVALUATED: readonly string[] = Object.freeze([
  'Group membership and nested groups are not read.', 'Issue-level security and app-based permissions are not evaluated.', 'People are counted, never named: a changed count says that the number changed, not which accounts.',
  'Projects the collecting administrator cannot see are not covered (a project that disappears from the listing is reported as lost visibility, never as removed).',
  'Collection is administrator-initiated; whether a scheduled collection keeps the baseline comparison fresh on a hosted site is UNKNOWN.',
]);

export const PAGE_DEFAULT = 25;
export const PAGE_MAX = 50;
export const OFFSET_MAX = 5000;
export const MAX_BASELINES = 200;
export const MAX_ACKS = 500;
export const NOTE_MAX = 200;
export const BASELINE_POLICY_ID = '_review-baseline';
export const ACK_POLICY_ID = '_drift-ack';
export const ACK_REASON_CODES = ['EXPECTED_CHANGE', 'CHANGE_APPROVED_ELSEWHERE', 'ACCEPTED_RISK', 'NOT_PERMISSION_RELEVANT'] as const;
export type AckReason = (typeof ACK_REASON_CODES)[number];

// ---- stored entries (immutable, hash-linked, create-only keys; no person identifier anywhere) ------------------------------------------------------------------------------------
export interface BaselineEntry { readonly schemaVersion: 1; readonly kind: 'REVIEW_BASELINE'; readonly seq: number; readonly runId: string; readonly runContentHash: string; readonly collectedAtUtc: string; readonly designatedAtUtc: string; readonly previous: { seq: number; contentHash: string } | null; readonly contentHash: string }
export interface AckEntry { readonly schemaVersion: 1; readonly kind: 'DRIFT_ACK'; readonly seq: number; readonly baselineSeq: number; readonly baselineRunId: string; readonly toRunId: string; readonly driftHash: string; readonly itemCount: number; readonly reasonCode: AckReason; readonly acknowledgedAtUtc: string; readonly previous: { seq: number; contentHash: string } | null; readonly contentHash: string;
  /** R77 A10 privacy: the note is OUTSIDE the content hash, so the free text can be redacted in place (set to null with `noteRedactedAtUtc`) without breaking the hash chain. Everything else is immutable. */
  readonly note: string | null; readonly noteRedactedAtUtc: string | null }
const body = <T extends { contentHash: string }>(e: T): Omit<T, 'contentHash' | 'note' | 'noteRedactedAtUtc'> => { const { contentHash: _h, note: _n, noteRedactedAtUtc: _r, ...rest } = e as T & { note?: unknown; noteRedactedAtUtc?: unknown }; return rest as never; };
const RUN_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const prevOk = (e: { seq: number; previous: { seq: number; contentHash: string } | null }) => (e.seq === 1) === (e.previous === null) && (e.previous === null || (Number.isInteger(e.previous.seq) && e.previous.seq === e.seq - 1 && HEX64.test(e.previous.contentHash)));

export function createBaselineEntry(i: { seq: number; runId: string; runContentHash: string; collectedAtUtc: string; designatedAtUtc: string }, previous: BaselineEntry | null): BaselineEntry {
  const b = { schemaVersion: 1 as const, kind: 'REVIEW_BASELINE' as const, seq: i.seq, runId: i.runId, runContentHash: i.runContentHash, collectedAtUtc: i.collectedAtUtc, designatedAtUtc: i.designatedAtUtc, previous: previous ? { seq: previous.seq, contentHash: previous.contentHash } : null };
  return { ...b, contentHash: contentHashOf(b) };
}
export function validateBaselineEntry(v: unknown): BaselineEntry | null {
  const e = v as BaselineEntry | null;
  if (!e || typeof e !== 'object' || e.schemaVersion !== 1 || e.kind !== 'REVIEW_BASELINE' || !Number.isInteger(e.seq) || e.seq < 1 || e.seq > MAX_BASELINES * 1000) return null;
  if (typeof e.runId !== 'string' || !RUN_ID.test(e.runId) || typeof e.runContentHash !== 'string' || !HEX64.test(e.runContentHash) || parseUtcIso(e.collectedAtUtc) === null || parseUtcIso(e.designatedAtUtc) === null || typeof e.contentHash !== 'string' || !prevOk(e)) return null;
  if (Object.keys(e).length !== 9) return null;
  return e.contentHash === contentHashOf(body(e)) ? e : null;
}
export function createAckEntry(i: { seq: number; baselineSeq: number; baselineRunId: string; toRunId: string; driftHash: string; itemCount: number; reasonCode: AckReason; note: string | null; acknowledgedAtUtc: string }, previous: AckEntry | null): AckEntry {
  const b = { schemaVersion: 1 as const, kind: 'DRIFT_ACK' as const, seq: i.seq, baselineSeq: i.baselineSeq, baselineRunId: i.baselineRunId, toRunId: i.toRunId, driftHash: i.driftHash, itemCount: i.itemCount, reasonCode: i.reasonCode, acknowledgedAtUtc: i.acknowledgedAtUtc, previous: previous ? { seq: previous.seq, contentHash: previous.contentHash } : null };
  return { ...b, contentHash: contentHashOf(b), note: i.note, noteRedactedAtUtc: null };
}
/** The note is not covered by the hash; a stored note is bounded and control-character free, but an identifier SHAPE does not make the entry invalid on read (it is withheld from output and found by discovery / removed by redaction). */
export function validateAckEntry(v: unknown): AckEntry | null {
  const e = v as AckEntry | null;
  if (!e || typeof e !== 'object' || e.schemaVersion !== 1 || e.kind !== 'DRIFT_ACK' || !Number.isInteger(e.seq) || e.seq < 1 || !Number.isInteger(e.baselineSeq) || e.baselineSeq < 1 || !Number.isInteger(e.itemCount) || e.itemCount < 1) return null;
  if (typeof e.baselineRunId !== 'string' || !RUN_ID.test(e.baselineRunId) || typeof e.toRunId !== 'string' || !RUN_ID.test(e.toRunId) || typeof e.driftHash !== 'string' || !HEX64.test(e.driftHash)) return null;
  if (!(ACK_REASON_CODES as readonly unknown[]).includes(e.reasonCode) || parseUtcIso(e.acknowledgedAtUtc) === null || typeof e.contentHash !== 'string' || !prevOk(e)) return null;
  if (e.note !== null && (typeof e.note !== 'string' || e.note.length > NOTE_MAX || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(e.note))) return null;
  if (e.noteRedactedAtUtc !== null && (parseUtcIso(e.noteRedactedAtUtc) === null || e.note !== null)) return null;
  if (Object.keys(e).length !== 14) return null;
  return e.contentHash === contentHashOf(body(e)) ? e : null;
}
/** What a note may show: a note with an identifier shape is withheld (never returned or exported). */
export const noteForOutput = (e: Pick<AckEntry, 'note' | 'noteRedactedAtUtc'>): { note: string | null; noteState: 'NONE' | 'SHOWN' | 'WITHHELD_FLAGGED' | 'REDACTED' } =>
  e.noteRedactedAtUtc !== null ? { note: null, noteState: 'REDACTED' } : e.note === null ? { note: null, noteState: 'NONE' } : personalDataPatterns(e.note).length > 0 ? { note: null, noteState: 'WITHHELD_FLAGGED' } : { note: e.note, noteState: 'SHOWN' };
/** Pure redaction of one entry: the note becomes null, the time is recorded; the hash and the chain are unchanged. */
export function redactAckEntry(e: AckEntry, nowIso: string): AckEntry { return { ...e, note: null, noteRedactedAtUtc: nowIso }; }

// ---- request validation (exact keys, fixed codes, never the input text) ------------------------------------------------------------------------------------------------------------
type Json = Record<string, unknown>;
const exactly = (p: Json, allowed: readonly string[]): boolean => Object.keys(p).every((k) => allowed.includes(k));
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
export type Checked<T> = { ok: true; value: T } | { ok: false; reasons: string[] };

export function validatePageRequest(p: Json): Checked<{ offset: number; limit: number; includeAcknowledged: boolean }> {
  if (!exactly(p, ['offset', 'limit', 'includeAcknowledged'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (p.offset !== undefined && !isInt(p.offset, 0, OFFSET_MAX)) return { ok: false, reasons: ['OFFSET_INVALID'] };
  if (p.limit !== undefined && !isInt(p.limit, 1, PAGE_MAX)) return { ok: false, reasons: ['LIMIT_INVALID'] };
  if (p.includeAcknowledged !== undefined && typeof p.includeAcknowledged !== 'boolean') return { ok: false, reasons: ['INCLUDE_ACKNOWLEDGED_INVALID'] };
  return { ok: true, value: { offset: (p.offset as number | undefined) ?? 0, limit: (p.limit as number | undefined) ?? PAGE_DEFAULT, includeAcknowledged: p.includeAcknowledged === true } };
}
export function validateDesignateRequest(p: Json): Checked<{ runId: string; expectedSeq: number }> {
  if (!exactly(p, ['runId', 'expectedSeq'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (typeof p.runId !== 'string' || !RUN_ID.test(p.runId)) return { ok: false, reasons: ['RUN_ID_INVALID'] };
  if (!isInt(p.expectedSeq, 0, MAX_BASELINES * 1000)) return { ok: false, reasons: ['EXPECTED_SEQ_INVALID'] };
  return { ok: true, value: { runId: p.runId, expectedSeq: p.expectedSeq } };
}
export function validateAckRequest(p: Json): Checked<{ baselineSeq: number; driftHash: string; reasonCode: AckReason; note: string | null; expectedSeq: number }> {
  if (!exactly(p, ['baselineSeq', 'driftHash', 'reasonCode', 'note', 'expectedSeq'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (!isInt(p.baselineSeq, 1, MAX_BASELINES * 1000)) return { ok: false, reasons: ['BASELINE_SEQ_INVALID'] };
  if (typeof p.driftHash !== 'string' || !HEX64.test(p.driftHash)) return { ok: false, reasons: ['DRIFT_HASH_INVALID'] };
  if (!(ACK_REASON_CODES as readonly unknown[]).includes(p.reasonCode)) return { ok: false, reasons: ['REASON_CODE_INVALID'] };
  if (!isInt(p.expectedSeq, 0, MAX_ACKS * 1000)) return { ok: false, reasons: ['EXPECTED_SEQ_INVALID'] };
  let note: string | null = null;
  if (p.note !== undefined && p.note !== null) { const r = refuseLabel(p.note, NOTE_MAX); if (r !== null) return { ok: false, reasons: [`NOTE_${r}`] }; note = (p.note as string).trim(); }
  return { ok: true, value: { baselineSeq: p.baselineSeq, driftHash: p.driftHash, reasonCode: p.reasonCode as AckReason, note, expectedSeq: p.expectedSeq } };
}

// ---- the view ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface ChangeItemOut { readonly id: string; readonly change: string; readonly entity: string; readonly direction: string; readonly projectId: string | null; readonly permission: string | null; readonly subject: string | null; readonly limitation: string | null; readonly attribution: typeof ATTRIBUTION_UNKNOWN }
export const toItemOut = (x: DriftItem): ChangeItemOut => ({ id: x.id, change: x.change, entity: x.entity, direction: x.direction, projectId: x.projectId, permission: x.permission, subject: x.subject, limitation: x.limitation, attribution: ATTRIBUTION_UNKNOWN });

export interface CompareInput {
  readonly status: 'COMPARED' | 'NOT_COMPARABLE';
  readonly driftHash: string; readonly items: readonly DriftItem[]; readonly omittedItems: number;
  readonly notices: ReadonlyArray<{ category: string; code: string; projectId: string | null; dataset: string | null }>;
}
export interface Ends { readonly runId: string; readonly collectedAtUtc: string }
export interface AckState { readonly state: 'NONE' | 'ACKNOWLEDGED' | 'EARLIER_SET_ACKNOWLEDGED_SET_CHANGED'; readonly seq: number; readonly reasonCode: AckReason | null; readonly note: string | null; readonly noteState: 'NONE' | 'SHOWN' | 'WITHHELD_FLAGGED' | 'REDACTED'; readonly acknowledgedAtUtc: string | null }

export function ackStateOf(acks: readonly AckEntry[], baselineSeq: number | null, driftHash: string | null, seq: number): AckState {
  if (baselineSeq === null || driftHash === null) return { state: 'NONE', seq, reasonCode: null, note: null, noteState: 'NONE', acknowledgedAtUtc: null };
  const mine = acks.filter((a) => a.baselineSeq === baselineSeq);
  const hit = mine.filter((a) => a.driftHash === driftHash).sort((a, b) => b.seq - a.seq)[0];
  if (hit) return { state: 'ACKNOWLEDGED', seq, reasonCode: hit.reasonCode, ...noteForOutput(hit), acknowledgedAtUtc: hit.acknowledgedAtUtc };
  return { state: mine.length > 0 ? 'EARLIER_SET_ACKNOWLEDGED_SET_CHANGED' : 'NONE', seq, reasonCode: null, note: null, noteState: 'NONE', acknowledgedAtUtc: null };
}

export interface ViewInput {
  readonly basis: 'BASELINE' | 'PREVIOUS_RUN'; readonly baseline: BaselineEntry | null; readonly from: Ends; readonly to: Ends; readonly cmp: CompareInput; readonly ack: AckState;
  readonly page: { offset: number; limit: number; includeAcknowledged: boolean };
}
export function buildComparedView(i: ViewInput) {
  const kept = i.cmp.items;
  const relevant = kept.filter((x) => isPermissionRelevant(x.entity));
  const other = kept.length - relevant.length;
  const truncated = i.cmp.omittedItems > 0;
  const hidden = i.ack.state === 'ACKNOWLEDGED' && !i.page.includeAcknowledged;
  const slice = hidden ? [] : relevant.slice(i.page.offset, i.page.offset + i.page.limit);
  const nextOffset = !hidden && i.page.offset + slice.length < relevant.length ? i.page.offset + slice.length : null;
  const widened = relevant.filter((x) => x.direction === 'WIDENED').length, narrowed = relevant.filter((x) => x.direction === 'NARROWED').length;
  const noticeCount = i.cmp.notices.length;
  let statement: string | null = null;
  if (i.cmp.status === 'COMPARED' && relevant.length === 0) statement = noticeCount === 0 && !truncated ? `No change between ${i.from.collectedAtUtc} and ${i.to.collectedAtUtc}.` : `No permission-relevant change found in what could be compared between ${i.from.collectedAtUtc} and ${i.to.collectedAtUtc}; ${noticeCount} notice(s) and ${i.cmp.omittedItems} omitted item(s) limit this statement. This is not an all-clear.`;
  return {
    status: i.cmp.status, basis: i.basis,
    baseline: i.baseline ? { seq: i.baseline.seq, runId: i.baseline.runId, collectedAtUtc: i.baseline.collectedAtUtc, designatedAtUtc: i.baseline.designatedAtUtc } : null,
    from: i.from, to: i.to, driftHash: i.cmp.driftHash,
    summary: { permissionRelevant: relevant.length, widened, narrowed, otherChangesNotListed: other, engineOmittedItems: i.cmp.omittedItems, truncated },
    emptyStatement: statement, acknowledgement: i.ack, itemsHiddenAsAcknowledged: hidden,
    items: slice.map(toItemOut), offset: i.page.offset, limit: i.page.limit, nextOffset,
    notices: i.cmp.notices.slice(0, 20), noticesTotal: noticeCount,
    attribution: { status: ATTRIBUTION_UNKNOWN, note: ATTRIBUTION_NOTE }, notEvaluated: NOT_EVALUATED,
  };
}
export type ChangesView = ReturnType<typeof buildComparedView> | { status: 'NOT_AVAILABLE'; reason: string; [k: string]: unknown } | { status: 'BASELINE_IS_NEWEST'; [k: string]: unknown };
