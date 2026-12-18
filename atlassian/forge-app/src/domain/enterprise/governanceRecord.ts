/**
 * GovernanceRecord: the envelope for append-only governance records (schedule runs, policy evaluations, campaigns, review items, decisions,
 * approvals, exceptions, remediations, verifications).
 *
 *  - schemaVersion, kind, recordId (DERIVED from kind + idempotency key, so a duplicate submission maps to the same record and a create-only write collides),
 *    supersedes pointer { recordId, contentHash } to the exact record it replaces, createdAtUtc SUPPLIED BY THE CALLER (no hidden clock), idempotencyKey.
 *  - contentHash = sha256 of canonical JSON of every field EXCEPT the actor and the hash itself. The actor is therefore outside what the chain commits to:
 *    identity can be erased or swapped to NONE (privacy) without changing any hash or breaking any chain link. The cost is stated plainly: the chain does not
 *    attest WHO acted. Attribution integrity must come from a separate mechanism once the identity model is decided (enterprise assurance matrix 3.2).
 *  - Records are never mutated: a correction is a new record whose `supersedes` names the previous one. `appendRecord` is the pure decision function.
 *  - Chain compatibility: `chainHashOf` is exactly the production formula sha256(canonical({ previousHash, snapshotPayload })) (hashChain.ts), so these
 *    records can be chained once the chain accepts more than one payload kind (G06). The chain code is not modified here.
 * Unknown fields are rejected at every level of the envelope. The payload is open JSON (per-kind payload validators are injected by the slice that owns
 * the kind) but is bounded, JSON-safe and scanned for identifier shapes.
 */
import {
  HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, isJsonSafe, parseUtcIso, sha256Hex, visitStrings, type JsonValue, type Validation,
} from './canonical';
import { containsDirectIdentifier, parseActorRef, type ActorRef } from './actorRef';
import type { SnapshotHashChain } from '../../governance/hashChain';
import { KVS_VALUE_BUDGET_BYTES } from './valueBudget';

export const RECORD_KINDS = ['SCHEDULE_RUN', 'POLICY_EVAL', 'CAMPAIGN', 'REVIEW_ITEM', 'DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION'] as const;
export type RecordKind = typeof RECORD_KINDS[number];
export const GOVERNANCE_RECORD_SCHEMA_VERSION = 1 as const;
export const CHAIN_SCHEMA_LABEL = `ft.govrecord@${GOVERNANCE_RECORD_SCHEMA_VERSION}`;

/** Record id prefix per kind (also used by the storage key registry to reject a record id of another kind). */
export const RECORD_ID_PREFIX: Readonly<Record<RecordKind, string>> = Object.freeze({
  SCHEDULE_RUN: 'run', POLICY_EVAL: 'pev', CAMPAIGN: 'cmp', REVIEW_ITEM: 'rvw', DECISION: 'dec', APPROVAL: 'apr', EXCEPTION: 'exc', REMEDIATION: 'rem', VERIFICATION: 'ver',
});

/**
 * Maximum serialized size (UTF-8 bytes of the canonical JSON of the WHOLE record: envelope, actor, payload, hash) per kind (R66). No record kind is unbounded: the
 * validator refuses a record above its kind's maximum with RECORD_EXCEEDS_KIND_BUDGET, before and independent of the 240 KiB value limit. The numbers are
 * engineering budgets (ASSUMPTION), sized from the lane payload shapes with headroom, and are ceilings, not targets.
 */
export const RECORD_MAX_BYTES: Readonly<Record<RecordKind, number>> = Object.freeze({
  SCHEDULE_RUN: 4 * 1024, POLICY_EVAL: 64 * 1024, CAMPAIGN: 128 * 1024, REVIEW_ITEM: 32 * 1024, DECISION: 16 * 1024, APPROVAL: 8 * 1024, EXCEPTION: 16 * 1024, REMEDIATION: 32 * 1024, VERIFICATION: 32 * 1024,
});
/**
 * Tighter budget for ONE payload outcome of a kind. The skipped-unlicensed run-ledger entry (one per UTC day per unlicensed install) is budgeted at 512 bytes for the
 * whole serialized record (R66; the earlier 300-byte target could not hold the 391-byte envelope). Economic impact: docs/enterprise/LEDGER_BUDGET_R66.md.
 */
export const SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES = 512;
export const RECORD_OUTCOME_MAX_BYTES: Readonly<Partial<Record<RecordKind, Readonly<Record<string, number>>>>> = Object.freeze({
  SCHEDULE_RUN: Object.freeze({ SKIPPED_UNLICENSED: SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES }),
});
/** The maximum serialized size that applies to a record of `kind` with this payload (the outcome budget when one exists, else the kind maximum). */
export function recordMaxBytes(kind: RecordKind, payload: unknown): number {
  const outcome = payload !== null && typeof payload === 'object' ? (payload as { outcome?: unknown }).outcome : undefined;
  const tight = typeof outcome === 'string' ? RECORD_OUTCOME_MAX_BYTES[kind]?.[outcome] : undefined;
  return tight !== undefined ? tight : RECORD_MAX_BYTES[kind];
}

export interface SupersedesPointer { readonly recordId: string; readonly contentHash: string }
export interface GovernanceRecord {
  readonly schemaVersion: typeof GOVERNANCE_RECORD_SCHEMA_VERSION;
  readonly kind: RecordKind;
  readonly recordId: string;
  readonly idempotencyKey: string;
  readonly createdAtUtc: string;
  readonly supersedes: SupersedesPointer | null;
  readonly actor: ActorRef;
  readonly payload: { readonly [k: string]: JsonValue };
  readonly contentHash: string;
}
export type PayloadValidators = Partial<Record<RecordKind, (payload: Record<string, JsonValue>) => string[]>>;
export interface ValidateOptions { payloadValidators?: PayloadValidators }

// ---- idempotency ---------------------------------------------------------------------------------------------------------------------------------

const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
/** 8 to 128 characters of [A-Za-z0-9._:-]: no whitespace, separators of paths, wildcards or e-mail shapes. Unique per (kind, key). */
export const validateIdempotencyKey = (k: unknown): boolean => typeof k === 'string' && IDEMPOTENCY_RE.test(k) && !containsDirectIdentifier(k);

/** Deterministic key from stable parts, e.g. ('SCHEDULE_RUN', [scheduleKey, slotStartUtc]). Parts are validated; the kind is lower-cased as a namespace. */
export function deriveIdempotencyKey(kind: RecordKind, parts: readonly string[]): string {
  if (!RECORD_KINDS.includes(kind) || !Array.isArray(parts) || parts.length === 0) throw new Error('IDEMPOTENCY_KEY_INPUT_INVALID');
  for (const p of parts) if (typeof p !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(p)) throw new Error('IDEMPOTENCY_KEY_INPUT_INVALID');
  const key = [kind.toLowerCase(), ...parts].join(':');
  if (!validateIdempotencyKey(key)) throw new Error('IDEMPOTENCY_KEY_INPUT_INVALID');
  return key;
}

/** recordId = <kind prefix>_<first 32 hex of sha256(kind \n idempotencyKey)>. Same kind + key always yields the same id. */
export const deriveRecordId = (kind: RecordKind, idempotencyKey: string): string => `${RECORD_ID_PREFIX[kind]}_${sha256Hex(`${kind}\n${idempotencyKey}`).slice(0, 32)}`;

// ---- schema --------------------------------------------------------------------------------------------------------------------------------------

const schema = {
  type: 'object', additionalProperties: false,
  required: ['schemaVersion', 'kind', 'recordId', 'idempotencyKey', 'createdAtUtc', 'supersedes', 'actor', 'payload', 'contentHash'],
  properties: {
    schemaVersion: { const: GOVERNANCE_RECORD_SCHEMA_VERSION },
    kind: { enum: [...RECORD_KINDS] },
    recordId: { type: 'string', pattern: '^[a-z]{2,4}_[0-9a-f]{32}$' },
    idempotencyKey: { type: 'string', pattern: IDEMPOTENCY_RE.source },
    createdAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    supersedes: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['recordId', 'contentHash'], properties: { recordId: { type: 'string', pattern: '^[a-z]{2,4}_[0-9a-f]{32}$' }, contentHash: { type: 'string', pattern: HEX64.source } } }] },
    actor: { type: 'object' },
    payload: { type: 'object' },
    contentHash: { type: 'string', pattern: HEX64.source },
  },
};
const checkSchema = compileStrict(schema);

/** The fields the content hash and the chain commit to: everything except the actor and the hash itself. */
const hashedBody = (r: Omit<GovernanceRecord, 'contentHash' | 'actor'> & { actor?: unknown; contentHash?: unknown }) => ({
  schemaVersion: r.schemaVersion, kind: r.kind, recordId: r.recordId, idempotencyKey: r.idempotencyKey, createdAtUtc: r.createdAtUtc, supersedes: r.supersedes, payload: r.payload,
});

function validateInternal(input: unknown, opts: ValidateOptions | undefined): Validation<GovernanceRecord> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('RECORD_INVALID_SHAPE');
  const errors = checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const raw = input as Record<string, unknown>;
  const bad: string[] = [];
  const actor = parseActorRef(raw.actor);
  if (!actor.ok) bad.push(...actor.errors);
  if (!isJsonSafe(raw.payload) || Array.isArray(raw.payload)) bad.push('PAYLOAD_NOT_JSON_SAFE_OBJECT');
  if (parseUtcIso(raw.createdAtUtc) === null) bad.push('CREATED_AT_NOT_A_UTC_TIMESTAMP');
  if (!validateIdempotencyKey(raw.idempotencyKey)) bad.push('IDEMPOTENCY_KEY_INVALID');
  if (bad.length > 0) return fail(...bad);
  if (byteLength(canonicalJson(raw.payload)) > KVS_VALUE_BUDGET_BYTES) return fail('RECORD_TOO_LARGE');
  let identifierFound = false;
  visitStrings(raw.payload, s => { if (containsDirectIdentifier(s)) identifierFound = true; });
  if (identifierFound) return fail('PAYLOAD_CONTAINS_IDENTIFIER');
  const rec = cloneJson(raw) as unknown as GovernanceRecord;
  if (rec.recordId !== deriveRecordId(rec.kind, rec.idempotencyKey)) return fail('RECORD_ID_NOT_DERIVED_FROM_KIND_AND_KEY');
  if (rec.supersedes && rec.supersedes.recordId === rec.recordId) return fail('SELF_SUPERSEDE');
  const narrowed = opts?.payloadValidators?.[rec.kind];
  if (narrowed) { const e = narrowed(rec.payload as Record<string, JsonValue>); if (e.length > 0) return fail(...e); }
  if (rec.contentHash !== contentHashOf(hashedBody(rec))) return fail('CONTENT_HASH_MISMATCH');
  const size = byteLength(canonicalJson({ ...hashedBody(rec), actor: rec.actor, contentHash: rec.contentHash }));
  if (size > KVS_VALUE_BUDGET_BYTES) return fail('RECORD_TOO_LARGE');
  if (size > recordMaxBytes(rec.kind, rec.payload)) return fail('RECORD_EXCEEDS_KIND_BUDGET');
  return { ok: true, value: deepFreeze({ ...rec, actor: (actor as { ok: true; value: ActorRef }).value }) };
}

/** Validate a stored or received record: shape, derived id, hash, JSON safety, identifier scan, size. Returns a frozen copy. */
export const validateGovernanceRecord = (input: unknown, opts?: ValidateOptions): Validation<GovernanceRecord> => validateInternal(input, opts);

export interface NewRecordInput {
  kind: RecordKind; idempotencyKey: string; createdAtUtc: string; actor: ActorRef; payload: { [k: string]: unknown }; supersedes?: SupersedesPointer | null;
}

/** Build a record from caller-supplied fields (id and hash are derived here), then validate it exactly as a stored record would be. */
export function createGovernanceRecord(input: NewRecordInput, opts?: ValidateOptions): Validation<GovernanceRecord> {
  if (!input || typeof input !== 'object' || !RECORD_KINDS.includes(input.kind) || typeof input.idempotencyKey !== 'string') return fail('RECORD_INPUT_INVALID');
  if (!isJsonSafe(input.payload) || Array.isArray(input.payload) || typeof input.payload !== 'object') return fail('PAYLOAD_NOT_JSON_SAFE_OBJECT');
  const body = {
    schemaVersion: GOVERNANCE_RECORD_SCHEMA_VERSION, kind: input.kind, recordId: deriveRecordId(input.kind, input.idempotencyKey), idempotencyKey: input.idempotencyKey,
    createdAtUtc: input.createdAtUtc, supersedes: input.supersedes ?? null, payload: cloneJson(input.payload),
  };
  // The payload passed isJsonSafe above, so canonicalisation cannot throw (no undefined, Date, NaN, function or cycle can reach it).
  return validateInternal({ ...body, actor: input.actor, contentHash: contentHashOf(body) }, opts);
}

// ---- append-only decision -----------------------------------------------------------------------------------------------------------------------

export type RefusalCode =
  | 'INVALID_RECORD' | 'HISTORY_INVALID' | 'IDEMPOTENCY_KEY_CONFLICT' | 'DUPLICATE_RECORD_ID' | 'SUPERSEDES_TARGET_MISSING' | 'SUPERSEDES_HASH_MISMATCH'
  | 'SUPERSEDES_KIND_MISMATCH' | 'SUPERSEDES_ALREADY_SUPERSEDED' | 'TIME_REGRESSION';
export type AppendResult = { status: 'APPENDED'; record: GovernanceRecord } | { status: 'REPLAY'; record: GovernanceRecord } | { status: 'REFUSED'; code: RefusalCode; detail?: string };

/**
 * Pure decision for appending `candidate` to the complete history (all records of the lineage set the caller holds). Never mutates anything.
 * A history that does not contain the superseded record is treated as truncated and the append is refused rather than guessed.
 */
export function appendRecord(history: readonly GovernanceRecord[], candidate: unknown, opts?: ValidateOptions): AppendResult {
  const c = validateGovernanceRecord(candidate, opts);
  if (!c.ok) return { status: 'REFUSED', code: 'INVALID_RECORD', detail: c.errors[0] };
  if (!Array.isArray(history)) return { status: 'REFUSED', code: 'HISTORY_INVALID' };
  for (const h of history) if (!validateGovernanceRecord(h, opts).ok) return { status: 'REFUSED', code: 'HISTORY_INVALID' };
  const rec = c.value;
  const sameKey = history.find(h => h.kind === rec.kind && h.idempotencyKey === rec.idempotencyKey);
  if (sameKey) return sameKey.contentHash === rec.contentHash ? { status: 'REPLAY', record: sameKey } : { status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' };
  if (history.some(h => h.recordId === rec.recordId)) return { status: 'REFUSED', code: 'DUPLICATE_RECORD_ID' };
  if (rec.supersedes) {
    const target = history.find(h => h.recordId === rec.supersedes!.recordId);
    if (!target) return { status: 'REFUSED', code: 'SUPERSEDES_TARGET_MISSING' };
    if (target.contentHash !== rec.supersedes.contentHash) return { status: 'REFUSED', code: 'SUPERSEDES_HASH_MISMATCH' };
    if (target.kind !== rec.kind) return { status: 'REFUSED', code: 'SUPERSEDES_KIND_MISMATCH' };
    if (history.some(h => h.supersedes?.recordId === target.recordId)) return { status: 'REFUSED', code: 'SUPERSEDES_ALREADY_SUPERSEDED' };
    if ((parseUtcIso(rec.createdAtUtc) as number) < (parseUtcIso(target.createdAtUtc) as number)) return { status: 'REFUSED', code: 'TIME_REGRESSION' };
  }
  return { status: 'APPENDED', record: rec };
}

/** Structural check of a stored set: valid records, unique ids, no dangling or hash-mismatched pointers, no forks, no time regression. Truncation shows up as DANGLING_SUPERSEDES. */
export function verifyLineage(records: readonly unknown[], opts?: ValidateOptions): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const valid: GovernanceRecord[] = [];
  for (const r of records) { const v = validateGovernanceRecord(r, opts); if (v.ok) valid.push(v.value); else problems.push('RECORD_INVALID'); }
  const byId = new Map<string, GovernanceRecord>();
  for (const r of valid) { if (byId.has(r.recordId)) problems.push(`DUPLICATE_RECORD_ID:${r.recordId}`); else byId.set(r.recordId, r); }
  const superseded = new Map<string, number>();
  for (const r of valid) {
    if (!r.supersedes) continue;
    const t = byId.get(r.supersedes.recordId);
    if (!t) { problems.push(`DANGLING_SUPERSEDES:${r.recordId}`); continue; }
    if (t.contentHash !== r.supersedes.contentHash) problems.push(`SUPERSEDES_HASH_MISMATCH:${r.recordId}`);
    if (t.kind !== r.kind) problems.push(`SUPERSEDES_KIND_MISMATCH:${r.recordId}`);
    if ((parseUtcIso(r.createdAtUtc) as number) < (parseUtcIso(t.createdAtUtc) as number)) problems.push(`TIME_REGRESSION:${r.recordId}`);
    superseded.set(t.recordId, (superseded.get(t.recordId) ?? 0) + 1);
  }
  for (const [id, n] of superseded) if (n > 1) problems.push(`FORK:${id}`);
  return { ok: problems.length === 0, problems: [...new Set(problems)].sort() };
}

// ---- chain compatibility -------------------------------------------------------------------------------------------------------------------------

/** What a chain entry commits to for a record: the hashed body plus its content hash. No actor. */
export const toChainPayload = (r: GovernanceRecord) => ({ ...hashedBody(r), contentHash: r.contentHash });
/** Same derivation as hashChain.ts `snapshotHash`: sha256 of the canonical payload. */
export const chainPayloadHash = (payload: unknown): string => contentHashOf(payload);
/** Same derivation as hashChain.ts `chainHash`: sha256(canonical({ previousHash, snapshotPayload })). */
export const chainHashOf = (previousHash: string, payload: unknown): string => contentHashOf({ previousHash, snapshotPayload: payload });

/** A chain entry shaped exactly like the existing SnapshotHashChain, for a governance record. */
export function toChainEntry(r: GovernanceRecord, at: { chainIndex: number; previousHash: string; appendedUtc: string; snapshotKey?: string }): SnapshotHashChain {
  if (!Number.isInteger(at.chainIndex) || at.chainIndex < 0 || !HEX64.test(at.previousHash) || parseUtcIso(at.appendedUtc) === null) throw new Error('CHAIN_ENTRY_INPUT_INVALID');
  const payload = toChainPayload(r);
  return {
    chainIndex: at.chainIndex, snapshotHash: chainPayloadHash(payload), previousHash: at.previousHash, chainHash: chainHashOf(at.previousHash, payload),
    appendedUtc: at.appendedUtc, schemaVersion: CHAIN_SCHEMA_LABEL, ruleSetVersion: r.kind, ...(typeof at.snapshotKey === 'string' ? { snapshotKey: at.snapshotKey } : {}),
  };
}
