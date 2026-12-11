/**
 * Paginated history contracts: a history is a bounded INDEX of immutable PAGES, so no single stored value can grow without bound.
 *  - A page holds entries (each with a unique, strictly increasing string `id`) and is at most HISTORY_PAGE_BYTE_BUDGET serialized bytes.
 *  - The index holds at most HISTORY_INDEX_MAX_PAGES page refs and stays far below the 240 KiB value limit. When it is full, `appendHistoryPage` returns
 *    INDEX_FULL and the caller starts a new history segment (a new historyId); an index is never trimmed.
 *  - Append returns a NEW frozen index; pages and previous indexes are never edited.
 */
import { HEX64, byteLength, canonicalJson, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, isJsonSafe, sha256Hex, type Validation } from './canonical';
import { KVS_VALUE_BUDGET_BYTES, historyIndexKey, historyPageKey, planShards, type ShardPlan } from './storageKeys';

export const HISTORY_SCHEMA_VERSION = 1 as const;
/** 128 KiB serialized per page: 112 KiB under the value limit. */
export const HISTORY_PAGE_BYTE_BUDGET = 128 * 1024;
export const HISTORY_INDEX_MAX_PAGES = 400;

export interface HistoryPageRef { readonly pageIndex: number; readonly byteLength: number; readonly sha256: string; readonly entryCount: number; readonly firstEntryId: string; readonly lastEntryId: string }
export interface HistoryIndex { readonly schemaVersion: typeof HISTORY_SCHEMA_VERSION; readonly historyId: string; readonly pages: readonly HistoryPageRef[]; readonly totalEntries: number; readonly indexHash: string }

const HID = /^[A-Za-z0-9._-]{1,64}$/;
const EID = /^[A-Za-z0-9._:-]{1,128}$/;

export function buildHistoryPage(historyId: string, pageIndex: number, entries: ReadonlyArray<{ id: string; [k: string]: unknown }>): { ok: true; ref: HistoryPageRef; text: string; errors?: undefined } | { ok: false; errors: string[]; ref?: undefined; text?: undefined } {
  if (typeof historyId !== 'string' || !HID.test(historyId) || !Number.isInteger(pageIndex) || pageIndex < 0) return fail('HISTORY_PAGE_INPUT_INVALID');
  if (!Array.isArray(entries) || entries.length === 0 || !isJsonSafe(entries)) return fail('HISTORY_ENTRIES_INVALID');
  let prev = '';
  for (const e of entries) {
    if (!e || typeof e.id !== 'string' || !EID.test(e.id)) return fail('HISTORY_ENTRY_ID_INVALID');
    if (e.id <= prev) return fail('HISTORY_ENTRY_IDS_NOT_STRICTLY_INCREASING');
    prev = e.id;
  }
  const text = canonicalJson({ entries, historyId, pageIndex, schemaVersion: HISTORY_SCHEMA_VERSION });
  if (byteLength(text) > HISTORY_PAGE_BYTE_BUDGET) return fail('HISTORY_PAGE_TOO_LARGE');
  return { ok: true, text, ref: { pageIndex, byteLength: byteLength(text), sha256: sha256Hex(text), entryCount: entries.length, firstEntryId: entries[0].id, lastEntryId: entries[entries.length - 1].id } };
}

export function verifyHistoryPage(ref: HistoryPageRef, text: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof text !== 'string' || byteLength(text) !== ref?.byteLength) errors.push('HISTORY_PAGE_BYTE_LENGTH_MISMATCH');
  else if (sha256Hex(text) !== ref.sha256) errors.push('HISTORY_PAGE_SHA256_MISMATCH');
  return { ok: errors.length === 0, errors };
}

export function planHistoryPages(items: ReadonlyArray<{ id: string; bytes: number }>): ShardPlan { return planShards(items, HISTORY_PAGE_BYTE_BUDGET); }

const refSchema = { type: 'object', additionalProperties: false, required: ['pageIndex', 'byteLength', 'sha256', 'entryCount', 'firstEntryId', 'lastEntryId'], properties: { pageIndex: { type: 'integer', minimum: 0 }, byteLength: { type: 'integer', minimum: 1, maximum: HISTORY_PAGE_BYTE_BUDGET }, sha256: { type: 'string', pattern: HEX64.source }, entryCount: { type: 'integer', minimum: 1 }, firstEntryId: { type: 'string', pattern: EID.source }, lastEntryId: { type: 'string', pattern: EID.source } } };
const checkIndex = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'historyId', 'pages', 'totalEntries', 'indexHash'],
  properties: { schemaVersion: { const: HISTORY_SCHEMA_VERSION }, historyId: { type: 'string', pattern: HID.source }, pages: { type: 'array', maxItems: HISTORY_INDEX_MAX_PAGES, items: refSchema }, totalEntries: { type: 'integer', minimum: 0 }, indexHash: { type: 'string', pattern: HEX64.source } },
});
const body = (i: Omit<HistoryIndex, 'indexHash'>) => ({ schemaVersion: i.schemaVersion, historyId: i.historyId, pages: i.pages, totalEntries: i.totalEntries });

export function validateHistoryIndex(input: unknown): Validation<HistoryIndex> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('HISTORY_INDEX_INVALID_SHAPE');
  const e = checkIndex(input);
  if (e.length > 0) return fail(...e);
  const x = cloneJson(input) as HistoryIndex;
  const bad: string[] = [];
  x.pages.forEach((p, i) => {
    if (p.pageIndex !== i) bad.push('HISTORY_PAGE_INDEX_NOT_CONTIGUOUS');
    if (p.firstEntryId > p.lastEntryId) bad.push('HISTORY_PAGE_RANGE_INVALID');
    if (i > 0 && p.firstEntryId <= x.pages[i - 1].lastEntryId) bad.push('HISTORY_PAGES_NOT_ORDERED');
  });
  if (x.totalEntries !== x.pages.reduce((a, p) => a + p.entryCount, 0)) bad.push('HISTORY_TOTAL_ENTRIES_MISMATCH');
  if (bad.length > 0) return fail(...[...new Set(bad)].sort());
  if (x.indexHash !== contentHashOf(body(x))) return fail('HISTORY_INDEX_HASH_MISMATCH');
  if (byteLength(canonicalJson(x)) > KVS_VALUE_BUDGET_BYTES) return fail('HISTORY_INDEX_TOO_LARGE');
  return { ok: true, value: deepFreeze(x) };
}

export function emptyHistoryIndex(historyId: string): HistoryIndex {
  if (typeof historyId !== 'string' || !HID.test(historyId)) throw new Error('HISTORY_ID_INVALID');
  const b = { schemaVersion: HISTORY_SCHEMA_VERSION, historyId, pages: [] as HistoryPageRef[], totalEntries: 0 };
  return deepFreeze({ ...b, indexHash: contentHashOf(b) });
}

/** Append-only: the ref must be the next page index, belong in order after the previous page, and fit the bounded index. Returns a new index. */
export function appendHistoryPage(index: HistoryIndex, ref: HistoryPageRef): Validation<HistoryIndex> {
  const cur = validateHistoryIndex(index);
  if (!cur.ok) return fail('HISTORY_INDEX_INVALID');
  if (!ref || typeof ref !== 'object') return fail('HISTORY_PAGE_REF_INVALID');
  if (cur.value.pages.length >= HISTORY_INDEX_MAX_PAGES) return fail('INDEX_FULL');
  const b = { schemaVersion: HISTORY_SCHEMA_VERSION, historyId: cur.value.historyId, pages: [...cur.value.pages, ref], totalEntries: cur.value.totalEntries + (Number.isInteger(ref.entryCount) ? ref.entryCount : 0) };
  if (!isJsonSafe(b)) return fail('HISTORY_PAGE_REF_INVALID');
  return validateHistoryIndex({ ...b, indexHash: contentHashOf(b) });
}

/** Keys an index declares: its own key and one key per page. */
export const declaredKeysOfHistoryIndex = (i: HistoryIndex): string[] => [historyIndexKey(i.historyId), ...i.pages.map(p => historyPageKey(i.historyId, p.pageIndex))].sort();
