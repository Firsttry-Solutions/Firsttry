/**
 * Drift-acknowledgement NOTE: free-text discovery rows, in-place redaction and person-erasure scrub (R77 A10 privacy). No Forge import.
 * The note lives outside the entry's content hash (changesSinceReview.ts), so redaction sets `note` to null and records `noteRedactedAtUtc`; the hash chain stays valid and nothing else changes.
 * Bounded: at most MAX_ACKS entries exist; one call reads at most `max` (default 200); a call is idempotent and resumable by calling again while `remaining` is true.
 * The storage TTL is renewed on a rewritten entry (the family TTL, 365 days): the entry no longer holds the free text, so no personal-data retention is extended.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { personalDataPatterns, type PersonalDataPattern } from '../../domain/enterprise/freeText';
import { ACK_POLICY_ID, redactAckEntry, validateAckEntry, type AckEntry } from '../../domain/enterprise/changes/changesSinceReview';

export const ACK_NOTE_PREFIX = `${KEY_FAMILIES.POLICY_VERSION.prefix}${ACK_POLICY_ID}:`;
export type AckNoteMode = { readonly mode: 'FLAGGED' } | { readonly mode: 'ALL_TEXT' } | { readonly mode: 'MENTIONING'; readonly ref: string };
type Kv = Pick<KvStore, 'list'> & Partial<Pick<KvStore, 'get' | 'set'>>;
export interface AckNoteRow { readonly seq: number; readonly patterns: readonly PersonalDataPattern[] }

/** Read-only walk for discovery: ids and pattern names only, never the text. */
export async function scanAckNotes(kv: Kv, max = 200): Promise<{ scanned: number; withNote: number; flagged: AckNoteRow[]; unreadable: number; complete: boolean }> {
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(ACK_NOTE_PREFIX, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= max);
  let withNote = 0, unreadable = 0; const flagged: AckNoteRow[] = [];
  for (const k of keys.slice(0, max)) {
    const e = kv.get ? validateAckEntry(await kv.get(k)) : null;
    if (!e) { unreadable++; continue; }
    if (e.note === null) continue;
    withNote++; const patterns = personalDataPatterns(e.note); if (patterns.length > 0) flagged.push({ seq: e.seq, patterns });
  }
  return { scanned: Math.min(keys.length, max), withNote, flagged: flagged.slice(0, 50), unreadable, complete: cursor === null && keys.length <= max };
}

export interface AckNoteRedaction { readonly visited: number; readonly redacted: number; readonly unreadable: number; readonly remaining: boolean }
export async function redactAckNotes(kv: Kv, nowIso: string, sel: AckNoteMode, max = 200): Promise<AckNoteRedaction> {
  if (!kv.get || !kv.set) return { visited: 0, redacted: 0, unreadable: 0, remaining: false };
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(ACK_NOTE_PREFIX, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= max);
  let redacted = 0, unreadable = 0;
  for (const k of keys.slice(0, max)) {
    const e: AckEntry | null = validateAckEntry(await kv.get(k));
    if (!e) { unreadable++; continue; }
    if (e.note === null) continue;
    const hit = sel.mode === 'ALL_TEXT' || (sel.mode === 'FLAGGED' && personalDataPatterns(e.note).length > 0) || (sel.mode === 'MENTIONING' && e.note.includes(sel.ref));
    if (!hit) continue;
    await kv.set(k, redactAckEntry(e, nowIso), { ttl: ttlFor('POLICY_VERSION') }); redacted++;
  }
  return { visited: Math.min(keys.length, max), redacted, unreadable, remaining: cursor !== null || keys.length > max };
}
