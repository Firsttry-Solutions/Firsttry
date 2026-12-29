import { chunkKey, chunkKeyAddr } from './storageKeys';
/** First 8 hex of a chunk sha256 (the content-addressed key suffix). */
export const chunkSha8 = (sha256: string): string => sha256.slice(0, 8);
export const LEGACY_SHA8 = '00000000';
const HEX64 = /^[0-9a-f]{64}$/;
/** Read a chunk value: the content-addressed key when its sha256 is known, then the legacy index key (chunks written before content addressing). */
export async function getChunkValue(get: (key: string) => Promise<unknown>, datasetId: string, index: number, sha256?: string | null): Promise<unknown> {
  if (typeof sha256 === 'string' && HEX64.test(sha256)) { const v = await get(chunkKeyAddr(datasetId, index, chunkSha8(sha256))); if (v !== undefined) return v; }
  return get(chunkKey(datasetId, index));
}

// ---- storage units -------------------------------------------------------------------------------------------------------------------
/** The platform counts storage reads in UNITS of 10 KB, not in reads: a value of 186 KB is 19 units. A piece entry is 9 characters: its 8-hex address and one base-36 digit with the units of its size (1..24). */
export const UNIT_BYTES = 10 * 1024;
/** The platform's value limit is 240 KiB = 24 units: the size of any value whose size is not known. */
export const UNIT_MAX = 24;
export const unitsOfBytes = (n: number): number => (Number.isFinite(n) ? Math.min(UNIT_MAX, Math.max(1, Math.ceil(n / UNIT_BYTES))) : UNIT_MAX);
export const entryOf = (sha8: string, bytes: number): string => sha8 + unitsOfBytes(bytes).toString(36);
/** Splits 9-character entries into the checkpoint's two parallel strings. */
export function splitEntries(entries: string): { chunkShas: string; chunkUnits: string } {
  let a = '', b = ''; for (let i = 0; i + 9 <= entries.length; i += 9) { a += entries.slice(i, i + 8); b += entries[i + 8]; } return { chunkShas: a, chunkUnits: b };
}
/** Joins the checkpoint strings into 9-character entries; a piece whose size was not recorded (an older checkpoint) counts as the maximum. */
export function joinEntries(shas: string, units: string | undefined, count: number): string {
  let out = ''; for (let i = 0; i < count; i++) out += (shas.slice(i * 8, i * 8 + 8) || '00000000') + (units && units[i] ? units[i] : UNIT_MAX.toString(36)); return out;
}
export const unitsAt = (entries: string | undefined, i: number): number => { const c = entries && entries[i * 9 + 8]; const n = c ? parseInt(c, 36) : NaN; return Number.isInteger(n) && n >= 1 && n <= UNIT_MAX ? n : UNIT_MAX; };
export const sha8At = (entries: string | undefined, i: number): string => (entries ? entries.slice(i * 9, i * 9 + 8) : '');

/** A storage-read pause or a read refused as too large is NOT damage. Readers that turn errors into "unreadable" / "no run" must let these through unchanged so the caller can answer by name (retry later / too large). */
export const isStorageReadStop = (e: unknown): boolean => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && /^(KV_READ_BUDGET|READ_UNITS_EXCEED_BUDGET|PRESENTATION_READ_TOO_LARGE|EXPORT_READ_TOO_LARGE|EVALUATION_READ_TOO_LARGE|FINAL_CHECK_TOO_LARGE)$/.test(c); };
