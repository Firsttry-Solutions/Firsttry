/**
 * Persistent audit evidence (R76 C1). PURE: no I/O, no clock, no @forge import. See docs/enterprise/AUDIT_PERSISTENCE_R76.md for the investigation and decision.
 *
 * One per-installation hash chain of events. The hashed body carries NO actor, pseudonym, display name or person reference (a scan refuses identifier shapes); attribution is an
 * erasable link outside the hash (auditAttribution.ts). entryHash = sha256(canonical({ previousHash, snapshotPayload: body })), the same formula as governanceRecord.chainHashOf.
 * The body names the installation scope digest, so an entry copied from another installation fails verification.
 */
import { HEX64, contentHashOf, parseUtcIso, sha256Hex } from './canonical';
import { containsDirectIdentifier, type ActorRef } from './actorRef';
import { chainHashOf } from './governanceRecord';

export const AUDIT_SCHEMA = 'ft.audit@1' as const;
export const AUDIT_CLASSES = ['MANDATORY', 'BEST_EFFORT'] as const;
export type AuditClass = typeof AUDIT_CLASSES[number];
export const AUDIT_OUTCOMES = ['ALLOWED', 'DENIED', 'FAILED', 'INTERRUPTED'] as const;
export type AuditOutcome = typeof AUDIT_OUTCOMES[number];
/** Hard cap of retained events (bounded retention); older events are trimmed by maintenance and the head flags the truncation. */
export const AUDIT_MAX_RECORDS = 5000;
export const GENESIS_HASH = '0'.repeat(64);
export const MAX_PAGE = 100;

const KIND = /^[A-Z0-9_.:-]{1,64}$/, REASON = /^[A-Z0-9_.:-]{1,64}$/, SUBJECT = /^[A-Za-z0-9_.:-]{1,128}$/, OPERATION = /^[A-Za-z0-9._:-]{8,128}$/;

/** Digest of the installation scope (server-context tenant id). */
export const scopeDigestOf = (tenantId: string): string => sha256Hex(`ft-audscope:v1:${tenantId}`);
/** Deterministic from the operation id (idempotency): same class + kind + operation => same event id. */
export const auditEventId = (cls: AuditClass, kind: string, operationId: string): string => `aud_${sha256Hex(`ft-audit:v1\n${cls}\n${kind}\n${operationId}`).slice(0, 32)}`;

export interface AuditAppendInput {
  readonly tenantId: string; readonly class: AuditClass; readonly kind: string; readonly outcome: AuditOutcome; readonly subjectRef: string | null; readonly operationId: string;
  /** Optional actor from the attribution port (null/NONE/SYSTEM_JOB: unattributed). Never part of the hashed body. */
  readonly attribution?: ActorRef | null; readonly reasonCode?: string | null; readonly occurredAtUtc: string;
}
export interface AuditBody { readonly schema: typeof AUDIT_SCHEMA; readonly scope: string; readonly seq: number; readonly eventId: string; readonly occurredAtUtc: string; readonly class: AuditClass; readonly kind: string; readonly outcome: AuditOutcome; readonly subjectRef: string | null; readonly reasonCode: string | null }
export interface AuditEntry extends AuditBody { readonly previousHash: string; readonly entryHash: string }
export interface AuditHead { readonly v: 1; readonly seq: number; readonly headHash: string; readonly firstSeq: number; readonly baseHash: string; readonly firstAtUtc: string; readonly truncated: boolean; readonly count: number }

/** Validation of an append input: fixed codes only, never echoes the input. */
export function validateAuditInput(i: AuditAppendInput): string | null {
  if (!i || typeof i !== 'object') return 'INPUT_INVALID';
  if (typeof i.tenantId !== 'string' || i.tenantId.length === 0 || i.tenantId.length > 256) return 'SCOPE_INVALID';
  if (!(AUDIT_CLASSES as readonly string[]).includes(i.class)) return 'CLASS_INVALID';
  if (typeof i.kind !== 'string' || !KIND.test(i.kind)) return 'KIND_INVALID';
  if (!(AUDIT_OUTCOMES as readonly string[]).includes(i.outcome)) return 'OUTCOME_INVALID';
  if (typeof i.operationId !== 'string' || !OPERATION.test(i.operationId) || containsDirectIdentifier(i.operationId)) return 'OPERATION_ID_INVALID';
  if (i.subjectRef !== null && (typeof i.subjectRef !== 'string' || !SUBJECT.test(i.subjectRef) || containsDirectIdentifier(i.subjectRef))) return 'SUBJECT_INVALID';
  if (i.reasonCode !== undefined && i.reasonCode !== null && (typeof i.reasonCode !== 'string' || !REASON.test(i.reasonCode))) return 'REASON_INVALID';
  if (parseUtcIso(i.occurredAtUtc) === null) return 'TIME_INVALID';
  return null;
}

export function buildEntry(i: AuditAppendInput, prev: { seq: number; hash: string }): AuditEntry {
  const eventId = auditEventId(i.class, i.kind, i.operationId);
  const body: AuditBody = { schema: AUDIT_SCHEMA, scope: scopeDigestOf(i.tenantId), seq: prev.seq + 1, eventId, occurredAtUtc: i.occurredAtUtc, class: i.class, kind: i.kind, outcome: i.outcome, subjectRef: i.subjectRef, reasonCode: i.reasonCode ?? null };
  return Object.freeze({ ...body, previousHash: prev.hash, entryHash: chainHashOf(prev.hash, body) });
}
export const bodyOf = (e: AuditEntry): AuditBody => ({ schema: e.schema, scope: e.scope, seq: e.seq, eventId: e.eventId, occurredAtUtc: e.occurredAtUtc, class: e.class, kind: e.kind, outcome: e.outcome, subjectRef: e.subjectRef, reasonCode: e.reasonCode });
export const entryHashOf = (e: AuditEntry): string => chainHashOf(e.previousHash, bodyOf(e));

const ENTRY_KEYS = 'class,entryHash,eventId,kind,occurredAtUtc,outcome,previousHash,reasonCode,schema,scope,seq,subjectRef';
/** Strict parse of a stored entry (unknown fields refused: a stored actor field would be rejected here). */
export function parseEntry(v: unknown): AuditEntry | null {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join() !== ENTRY_KEYS) return null;
  const o = v as AuditEntry;
  if (o.schema !== AUDIT_SCHEMA || !HEX64.test(o.scope) || !Number.isInteger(o.seq) || o.seq < 1 || !/^aud_[0-9a-f]{32}$/.test(o.eventId) || parseUtcIso(o.occurredAtUtc) === null
    || !(AUDIT_CLASSES as readonly string[]).includes(o.class) || !KIND.test(o.kind) || !(AUDIT_OUTCOMES as readonly string[]).includes(o.outcome) || !HEX64.test(o.previousHash) || !HEX64.test(o.entryHash)
    || (o.subjectRef !== null && !SUBJECT.test(o.subjectRef)) || (o.reasonCode !== null && !REASON.test(o.reasonCode))) return null;
  return Object.freeze({ ...o });
}
export function parseHead(v: unknown): AuditHead | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as AuditHead;
  return o.v === 1 && Number.isInteger(o.seq) && o.seq >= 0 && HEX64.test(o.headHash) && Number.isInteger(o.firstSeq) && o.firstSeq >= 1 && HEX64.test(o.baseHash) && parseUtcIso(o.firstAtUtc) !== null && typeof o.truncated === 'boolean' && Number.isInteger(o.count) && o.count >= 0 && Object.keys(o).length === 8 ? o : null;
}

export type ChainProblem = 'ENTRY_INVALID' | 'HASH_MISMATCH' | 'PREDECESSOR_MISMATCH' | 'SEQUENCE_GAP' | 'SEQUENCE_DUPLICATE' | 'SCOPE_MISMATCH' | 'HEAD_MISMATCH' | 'OMISSION' | 'TRUNCATION_UNDECLARED';
/**
 * Verifies a CONTIGUOUS run of entries `[from..to]` in ascending order. Anchor = the hash of the entry before the first (`baseHash` of the head for the retained start, or the previous
 * page's last hash). When `head` is given and the run reaches the head, the head hash and count must agree (omission / undeclared truncation are reported).
 */
export function verifyAuditChain(entries: readonly unknown[], anchor: { seq: number; hash: string }, scopeDigest: string, head?: AuditHead | null): { ok: boolean; problems: ChainProblem[]; verified: number; lastSeq: number; lastHash: string } {
  const problems = new Set<ChainProblem>(); let prev = { ...anchor }; let verified = 0;
  for (const raw of entries) {
    const e = parseEntry(raw);
    if (!e) { problems.add('ENTRY_INVALID'); break; }
    const before = problems.size;
    if (e.scope !== scopeDigest) problems.add('SCOPE_MISMATCH');
    if (e.seq === prev.seq) problems.add('SEQUENCE_DUPLICATE'); else if (e.seq !== prev.seq + 1) problems.add('SEQUENCE_GAP');
    if (e.previousHash !== prev.hash) problems.add('PREDECESSOR_MISMATCH');
    if (entryHashOf(e) !== e.entryHash) problems.add('HASH_MISMATCH');
    if (problems.size !== before || !(e.seq === prev.seq + 1 && e.previousHash === prev.hash && entryHashOf(e) === e.entryHash && e.scope === scopeDigest)) { problems.add(problems.size === before ? 'ENTRY_INVALID' : [...problems][problems.size - 1]); break; }   // only the clean prefix counts as verified
    prev = { seq: e.seq, hash: e.entryHash }; verified++;
  }
  if (head) {
    if (anchor.seq + 1 !== head.firstSeq && anchor.seq !== head.firstSeq - 1) { /* anchor not at the retained start: a continuation page; only the tail checks apply */ }
    if (prev.seq === head.seq && prev.hash !== head.headHash && verified > 0) problems.add('HEAD_MISMATCH');
    if (anchor.seq === head.firstSeq - 1 && verified > 0 && prev.seq < head.seq) problems.add('OMISSION');
    if (anchor.seq === head.firstSeq - 1 && verified === 0 && head.count > 0) problems.add('OMISSION');
    if (anchor.seq === head.firstSeq - 1 && verified > 0 && prev.seq === head.seq && verified !== head.count) problems.add('OMISSION');
    if (anchor.seq === 0 && head.firstSeq > 1 && !head.truncated) problems.add('TRUNCATION_UNDECLARED');
  }
  return { ok: problems.size === 0, problems: [...problems].sort(), verified, lastSeq: prev.seq, lastHash: prev.hash };
}

// ---- coverage statement -------------------------------------------------------------------------------------------------------------------------

export interface AuditCoverageStatement {
  readonly firstRecordAtUtc: string | null;
  readonly coverageStartKind: 'FROM_INCEPTION' | 'FROM_FEATURE_ENABLE';
  /** true: events before the first persisted record were not persisted (always true for FROM_FEATURE_ENABLE). Never filled with fabricated history. */
  readonly historicalGap: boolean;
  readonly truncatedByRetention: boolean;
  readonly totalKnown: boolean;
  readonly total: number | null;
  /** true only when the trail is provably complete from its declared start AND nothing was trimmed. An empty trail with an unknown total is never complete. */
  readonly complete: boolean;
  readonly pending: number | null;
  /** R76 AUDIT3: the COMPUTED retention (effective days, drops, projection, warning); present on pages read from the store. Never a promise of the configured TTL. */
  readonly retention?: import('./auditRetention').RetentionView;
  readonly statement: string;
}
export function coverageOf(head: AuditHead | null, pending: number | null): AuditCoverageStatement {
  const gap = true;   // the feature has been enabled from this release onward; every installation starts FROM_FEATURE_ENABLE
  const base = { coverageStartKind: 'FROM_FEATURE_ENABLE' as const, historicalGap: gap, pending };
  if (head === null || head.seq === 0) return { ...base, firstRecordAtUtc: null, truncatedByRetention: false, totalKnown: false, total: null, complete: false, statement: 'No persisted audit events exist for this installation. This is NOT a complete trail: operations before audit persistence was enabled were not recorded, and the absence of events proves nothing about earlier activity.' };
  return { ...base, firstRecordAtUtc: head.firstAtUtc, truncatedByRetention: head.truncated, totalKnown: true, total: head.count, complete: false,
    statement: `Persisted audit events from ${head.firstAtUtc} (feature enable). Earlier operations were not persisted (historical gap).${head.truncated ? ' Older persisted events were removed by bounded retention.' : ''}${pending ? ` ${pending} operation(s) await audit reconciliation.` : ''}` };
}

// ---- ports ----------------------------------------------------------------------------------------------------------------------------------------

export type AuditAppendResult =
  | { status: 'APPENDED' | 'REPLAY'; eventId: string; seq: number; entryHash: string; /** present (true) only when a pseudonymous actor was supplied but the binding key was unavailable, so the event was recorded UNATTRIBUTED */ unattributed?: true }
  | { status: 'REFUSED'; code: string }
  | { status: 'UNAVAILABLE'; code: string };
export interface AuditPort { append(input: AuditAppendInput): Promise<AuditAppendResult> }
export interface AuditRecordView extends AuditEntry { readonly attribution: 'VERIFIED' | 'UNVERIFIED' | 'ERASED' | 'NONE' }
export interface AuditPage { readonly records: readonly AuditRecordView[]; readonly nextCursor: string | null; readonly coverage: AuditCoverageStatement; readonly chain: { readonly verified: boolean; readonly problems: readonly ChainProblem[] } }
export interface AuditReader { page(q: { tenantId: string; cursor?: string | null; limit?: number; fromUtc?: string; toUtc?: string }): Promise<AuditPage | { status: 'UNAVAILABLE'; code: string }> }
/** Pack input shape (packFormat5 AuditExcerptInput) plus the coverage statement; consumed by exportSource / governanceReaders / PACKINTEG. */
export interface AuditExcerptWithCoverage { events: readonly { eventId: string; occurredAtUtc: string; kind: string; actor: ActorRef; capability: null; outcome: 'ALLOWED' | 'DENIED' | 'FAILED'; subjectRef: string | null; evidenceContentHash: string | null; reasonCode: string | null }[]; totalInPeriod: number | null; truncated: boolean; periodStartUtc: string; periodEndUtc: string; coverage: AuditCoverageStatement }
export { contentHashOf };
