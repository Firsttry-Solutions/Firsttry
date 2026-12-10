/**
 * Ledger: the append-only record set of one subject (a review item, or a campaign sign-off) plus its head, the unit of concurrency control.
 *
 *  - The head is stored under the registered key family LINEAGE_HEAD (storageKeys.lineageHeadKey): ITEM ledgers under kind DECISION, CAMPAIGN ledgers under
 *    kind APPROVAL. It lists every record (id, kind, content hash) in append order and carries a `version`. EVERY mutation writes its new records and the new
 *    head in ONE conditional transaction that expects the head version the caller read: two concurrent mutations cannot both commit (the loser writes nothing).
 *  - Records are stored under the registered record keys (storageKeys.recordKey) with create-only preconditions. They are never updated or deleted here.
 *  - Loading re-validates everything with the payload validators and `verifyLineage`; a missing, altered, forked or dangling record fails closed.
 *  - Time: the head remembers the latest record time; a clock that moves backwards is refused by the caller (no record is ever dated before its predecessor).
 */
import { HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, compileStrict, contentHashOf, parseUtcIso } from '../canonical';
import { validateGovernanceRecord, verifyLineage, RECORD_KINDS, type GovernanceRecord, type RecordKind } from '../governanceRecord';
import { KVS_VALUE_BUDGET_BYTES, lineageHeadKey, recordKey } from '../storageKeys';
import { LIMITS } from './constants';
import { PAYLOAD_VALIDATORS } from './payloads';
import type { GovernanceStore, StoreWrite, TransactResult } from './ports';

export const LEDGER_SCHEMA_VERSION = 1 as const;
export interface LedgerSubject { readonly kind: 'ITEM' | 'CAMPAIGN'; readonly id: string }
export interface LedgerEntry { readonly recordId: string; readonly kind: RecordKind; readonly contentHash: string }
export interface LedgerHead {
  readonly schemaVersion: typeof LEDGER_SCHEMA_VERSION; readonly subjectKind: LedgerSubject['kind']; readonly subjectId: string;
  readonly version: number; readonly lastAtUtc: string | null; readonly entries: readonly LedgerEntry[]; readonly headHash: string;
}
export interface Ledger { subject: LedgerSubject; head: LedgerHead | null; /** Version of the stored head cell (null when none). */ cellVersion: number | null; /** Head version as seen by callers: 0 when there is no head. */ version: number; records: GovernanceRecord[] }
export type LedgerLoad = { status: 'OK'; ledger: Ledger } | { status: 'INVALID'; code: 'LEDGER_SUBJECT_INVALID' | 'LEDGER_HEAD_INVALID' | 'LEDGER_RECORD_MISSING' | 'LEDGER_RECORD_INVALID' | 'LEDGER_LINEAGE_INVALID' };

export const SUBJECT_ID_PATTERN = { ITEM: /^rvw_[0-9a-f]{32}$/, CAMPAIGN: /^cmp_[0-9a-f]{32}$/ } as const;
export const validatorOpts = { payloadValidators: PAYLOAD_VALIDATORS };

export function ledgerHeadKey(s: LedgerSubject): string {
  if (!s || !SUBJECT_ID_PATTERN[s.kind]?.test(s.id)) throw new Error('LEDGER_SUBJECT_INVALID');
  return lineageHeadKey(s.kind === 'ITEM' ? 'DECISION' : 'APPROVAL', s.id);
}

const headBody = (h: Omit<LedgerHead, 'headHash'>) => ({ schemaVersion: h.schemaVersion, subjectKind: h.subjectKind, subjectId: h.subjectId, version: h.version, lastAtUtc: h.lastAtUtc, entries: h.entries });
const checkHead = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'subjectKind', 'subjectId', 'version', 'lastAtUtc', 'entries', 'headHash'],
  properties: {
    schemaVersion: { const: LEDGER_SCHEMA_VERSION }, subjectKind: { enum: ['ITEM', 'CAMPAIGN'] }, subjectId: { type: 'string', pattern: '^(rvw|cmp)_[0-9a-f]{32}$' },
    version: { type: 'integer', minimum: 1 }, lastAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    entries: { type: 'array', minItems: 1, maxItems: LIMITS.LEDGER_MAX_RECORDS, items: { type: 'object', additionalProperties: false, required: ['recordId', 'kind', 'contentHash'], properties: { recordId: { type: 'string', pattern: '^[a-z]{2,4}_[0-9a-f]{32}$' }, kind: { enum: [...RECORD_KINDS] }, contentHash: { type: 'string', pattern: HEX64.source } } } },
    headHash: { type: 'string', pattern: HEX64.source },
  },
});

export async function loadLedger(store: GovernanceStore, subject: LedgerSubject): Promise<LedgerLoad> {
  let headKey: string;
  try { headKey = ledgerHeadKey(subject); } catch (e) { if ((e as Error).message === 'LEDGER_SUBJECT_INVALID' || (e as Error).message === 'KEY_PART_INVALID') return { status: 'INVALID', code: 'LEDGER_SUBJECT_INVALID' }; throw e; }
  const cell = await store.get(headKey);
  if (!cell) return { status: 'OK', ledger: { subject, head: null, cellVersion: null, version: 0, records: [] } };
  let parsed: unknown;
  try { parsed = JSON.parse(cell.value); } catch (e) { if (e instanceof SyntaxError) return { status: 'INVALID', code: 'LEDGER_HEAD_INVALID' }; throw e; }
  if (checkHead(parsed).length > 0) return { status: 'INVALID', code: 'LEDGER_HEAD_INVALID' };
  const head = parsed as LedgerHead;
  if (head.subjectKind !== subject.kind || head.subjectId !== subject.id || head.headHash !== contentHashOf(headBody(head))) return { status: 'INVALID', code: 'LEDGER_HEAD_INVALID' };
  const records: GovernanceRecord[] = [];
  for (const e of head.entries) {
    const rc = await store.get(recordKey(e.kind, e.recordId));
    if (!rc) return { status: 'INVALID', code: 'LEDGER_RECORD_MISSING' };
    let raw: unknown;
    try { raw = JSON.parse(rc.value); } catch (err) { if (err instanceof SyntaxError) return { status: 'INVALID', code: 'LEDGER_RECORD_INVALID' }; throw err; }
    const v = validateGovernanceRecord(raw, validatorOpts);
    if (!v.ok || v.value.recordId !== e.recordId || v.value.kind !== e.kind || v.value.contentHash !== e.contentHash) return { status: 'INVALID', code: 'LEDGER_RECORD_INVALID' };
    records.push(v.value);
  }
  if (!verifyLineage(records, validatorOpts).ok) return { status: 'INVALID', code: 'LEDGER_LINEAGE_INVALID' };
  return { status: 'OK', ledger: { subject, head, cellVersion: cell.version, version: head.version, records } };
}

export function nextHead(ledger: Ledger, added: readonly GovernanceRecord[], atUtc: string): LedgerHead {
  if (parseUtcIso(atUtc) === null) throw new Error('LEDGER_TIME_INVALID');
  const body = {
    schemaVersion: LEDGER_SCHEMA_VERSION, subjectKind: ledger.subject.kind, subjectId: ledger.subject.id, version: ledger.version + 1, lastAtUtc: atUtc,
    entries: [...(ledger.head?.entries ?? []), ...added.map(r => ({ recordId: r.recordId, kind: r.kind, contentHash: r.contentHash }))],
  };
  return { ...body, headHash: contentHashOf(body) };
}

/** One conditional transaction: create-only record writes plus the head write expecting the version that was read. Returns the store's verdict. */
export async function commitLedger(store: GovernanceStore, ledger: Ledger, added: readonly GovernanceRecord[], atUtc: string): Promise<{ result: TransactResult; head: LedgerHead }> {
  const head = nextHead(ledger, added, atUtc);
  const headValue = canonicalJson(head);
  if (byteLength(headValue) > KVS_VALUE_BUDGET_BYTES) throw new Error('LEDGER_HEAD_TOO_LARGE');
  const writes: StoreWrite[] = [
    ...added.map(r => ({ key: recordKey(r.kind, r.recordId), expectVersion: null, value: canonicalJson(r) })),
    { key: ledgerHeadKey(ledger.subject), expectVersion: ledger.cellVersion, value: headValue },
  ];
  return { result: await store.transact(writes), head };
}
