/**
 * Storage of operational-intelligence recommendations (R77 OPINTEL). Family EXCEPTION_LEDGER, sub-prefix `rec:` (same precedent as the briefing sub-prefixes), so retention, deletion and export
 * coverage of that family apply unchanged. Every write is create-only and keyed by (recId, version): a writer never overwrites another writer's data, and a lost race is reported (`CONFLICT`), not hidden.
 * A stored value is never trusted: it is re-verified (proposal hash) on every read; a value that fails is reported as INVALID with its key, never skipped silently.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { isRecommendationShape, verifyRecommendation, type Recommendation } from '../../domain/enterprise/opintel/controlEngine';
import { isAlreadyExists } from '../kvlock';

export const MAX_LIST_RECOMMENDATIONS = 200;
const REC = (): string => `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}rec:`;
const keyOf = (recId: string, version: number): string => `${REC()}r:${recId}:${String(version).padStart(6, '0')}`;
export const markerKey = (pair: string): string => `${REC()}m:${pair}`;
export interface SaveOutcome { readonly status: 'CREATED' | 'EXISTS' | 'REFUSED'; readonly code: string | null }

export async function saveRecommendationVersion(kv: KvStore, r: Recommendation): Promise<SaveOutcome> {
  const v = verifyRecommendation(r);
  if (v.ok === false) return { status: 'REFUSED', code: v.code };
  if (!Number.isInteger(r.lifecycle.version) || r.lifecycle.version < 1 || r.lifecycle.version > 999_999) return { status: 'REFUSED', code: 'VERSION_INVALID' };
  try { await kv.set(keyOf(r.recId, r.lifecycle.version), r, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); return { status: 'CREATED', code: null }; }
  catch (e) { if (isAlreadyExists(e)) return { status: 'EXISTS', code: null }; throw e; }
}
export type LoadOutcome = { readonly status: 'FOUND'; readonly rec: Recommendation } | { readonly status: 'NOT_FOUND' } | { readonly status: 'INVALID'; readonly key: string; readonly code: string };
export async function loadRecommendation(kv: KvStore, recId: string): Promise<LoadOutcome> {
  if (!/^rec_[0-9a-f]{32}$/.test(recId)) return { status: 'INVALID', key: '', code: 'REC_ID_INVALID' };
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(`${REC()}r:${recId}:`, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length < 1000);
  if (keys.length === 0) return { status: 'NOT_FOUND' };
  keys.sort(); const key = keys[keys.length - 1]; const raw = await kv.get(key);
  if (!isRecommendationShape(raw)) return { status: 'INVALID', key, code: 'SHAPE_INVALID' };
  const v = verifyRecommendation(raw);
  return v.ok === false ? { status: 'INVALID', key, code: v.code } : { status: 'FOUND', rec: raw };
}
export interface ListedRecommendations { readonly recommendations: readonly Recommendation[]; readonly invalid: ReadonlyArray<{ readonly key: string; readonly code: string }>; readonly truncated: boolean }
/** Newest version of each recommendation, bounded. `truncated` is true when more keys exist than were read. */
export async function listRecommendations(kv: KvStore, limit = MAX_LIST_RECOMMENDATIONS): Promise<ListedRecommendations> {
  const keys: string[] = []; let cursor: string | null = null; let truncated = false;
  do { const pg = await kv.list(`${REC()}r:`, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; if (keys.length > limit * 4) { truncated = cursor !== null; break; } } while (cursor !== null);
  keys.sort(); const newest = new Map<string, string>();
  for (const k of keys) newest.set(k.slice(0, k.lastIndexOf(':')), k);
  const out: Recommendation[] = []; const invalid: Array<{ key: string; code: string }> = [];
  for (const k of [...newest.values()]) {
    if (out.length + invalid.length >= limit) { truncated = true; break; }
    const raw = await kv.get(k);
    if (!isRecommendationShape(raw)) { invalid.push({ key: k, code: 'SHAPE_INVALID' }); continue; }
    const v = verifyRecommendation(raw);
    if (v.ok === false) invalid.push({ key: k, code: v.code }); else out.push(raw);
  }
  return { recommendations: out, invalid, truncated };
}
