/**
 * Stored-value size safeguards. The Forge key-value store rejects a single value above 240 KiB. The collector registers a snapshot in the hash chain
 * BEFORE the atomic commit, so a value that is rejected at commit time leaves a chain entry for a snapshot that was never stored. Everything here is
 * therefore decided BEFORE any write: a value that cannot be stored is refused with a named reason and nothing is written.
 *
 * Size = UTF-8 bytes of the JSON string of the value (what the KVS stores), minus a safety margin below the documented limit.
 * The history index is only a summary of snapshots; it is bounded by dropping its OLDEST entries (snapshots themselves are never touched), and the
 * oldest retained entry records `predecessorTrimmed` so that a later comparison against it is reported as incomplete, never as verified remediation.
 */
export const KVS_VALUE_LIMIT_BYTES = 240 * 1024;
export const SAFETY_MARGIN_BYTES = 4 * 1024;
export const MAX_VALUE_BYTES = KVS_VALUE_LIMIT_BYTES - SAFETY_MARGIN_BYTES;
export const INDEX_BUDGET_BYTES = 200 * 1024;

export const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8');

/** The first value that cannot be stored, or null when every value fits. */
export function firstOversize(values: Array<[string, unknown]>, maxBytes: number = MAX_VALUE_BYTES): { value: string; bytes: number; limitBytes: number } | null {
  for (const [value, v] of values) { const bytes = jsonBytes(v); if (bytes > maxBytes) return { value, bytes, limitBytes: maxBytes }; }
  return null;
}

export interface HistoryIndexValue { schemaVersion: 1; entries: any[]; historyTruncated?: true; entriesDropped?: number }

/**
 * Index value for `entries` (newest first). If it would exceed `budgetBytes`, the oldest entries are dropped until it fits (the newest entry is always
 * kept), `historyTruncated` and a cumulative `entriesDropped` are set, and the oldest retained entry is marked `predecessorTrimmed`. An index that fits
 * is returned exactly as it would have been written before (no flags added).
 */
export function boundHistoryIndex(entries: any[], previouslyDropped: number = 0, budgetBytes: number = INDEX_BUDGET_BYTES): HistoryIndexValue {
  const build = (list: any[], dropped: number): HistoryIndexValue => ({ schemaVersion: 1, entries: list, ...(dropped > 0 ? { historyTruncated: true as const, entriesDropped: dropped } : {}) });
  let list = entries.slice();
  const whole = build(list, previouslyDropped);
  if (jsonBytes(whole) <= budgetBytes) return whole;
  let dropped = previouslyDropped;
  while (list.length > 1) {
    list = list.slice(0, -1); dropped++;
    const oldest = list[list.length - 1];
    const candidate = build(list.map((e, i) => (i === list.length - 1 ? { ...oldest, predecessorTrimmed: true } : e)), dropped);
    if (jsonBytes(candidate) <= budgetBytes) return candidate;
  }
  return build(list.map(e => ({ ...e, predecessorTrimmed: true })), dropped);
}
