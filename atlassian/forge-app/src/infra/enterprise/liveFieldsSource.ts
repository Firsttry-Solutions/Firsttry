/**
 * Read-only FRESH source of the `fields` restore dataset (R77 OPS-BACKUP): the custom fields the platform lists RIGHT NOW, read page by page with the injected GET-only port (the fake in tests). Complete-or-UNKNOWN:
 * a dataset is COMPLETE only when the last page said it was the last, every page started where it was asked to start, no page was empty before the end, no entry was malformed and no bound was hit. Anything else
 * is PARTIAL (data kept, never claimed complete) or an ERROR (UNKNOWN coverage). 401/403 is FORBIDDEN, never an empty list. It answers only `fields`; every other dataset is NOT_FOUND so it composes in front of the other sources.
 * It does not replace the saved-inventory source for callers that want it; it exists because a restore comparison needs a read that is newer than the snapshot, not a saved one.
 */
import type { SnapshotSourcePort, SourceDataset, SourceObject } from '../../domain/enterprise/writes/snapshotCollector';
import { MAX_SOURCE_OBJECTS } from '../../domain/enterprise/writes/snapshotSourceNormalisers';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import type { SnapshotReadPort } from './snapshotJiraSource';

export const LIVE_FIELDS_PAGE = 50;
export const LIVE_FIELDS_MAX_PAGES = 40;
export const LIVE_FIELDS_PATH_PATTERNS: readonly string[] = Object.freeze(['/rest/api/3/field/search']);
export const liveFieldsPath = (startAt: number): string => `/rest/api/3/field/search?type=custom&startAt=${startAt}&maxResults=${LIVE_FIELDS_PAGE}`;
const FIELD_ID = /^customfield_[0-9]{1,10}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface LiveFieldsDeps { readonly port: () => SnapshotReadPort; readonly nowMs: () => number; readonly deadlineMs?: number }

export function createLiveFieldsSource(d: LiveFieldsDeps): SnapshotSourcePort {
  async function read(): Promise<PortOutcome<SourceDataset>> {
    const t = iso(d.nowMs()); const objects: SourceObject[] = []; const seen = new Set<string>(); let complete = false; let broken = false; let startAt = 0;
    for (let page = 0; page < LIVE_FIELDS_MAX_PAGES; page += 1) {
      if (d.deadlineMs !== undefined && d.nowMs() > d.deadlineMs) { broken = true; break; }
      const r = await d.port().get(liveFieldsPath(startAt));
      if (!r.ok) { if (r.status === 401 || r.status === 403) return { status: 'FORBIDDEN' }; if (page === 0) return { status: 'ERROR', transient: r.status === 429 || r.status >= 500 }; broken = true; break; }
      let b: unknown; try { b = await r.json(); } catch (e) { void e; b = null; }
      if (!isObj(b) || !Array.isArray(b.values) || typeof b.isLast !== 'boolean' || (b.startAt !== undefined && b.startAt !== startAt)) { if (page === 0) return { status: 'ERROR', transient: false }; broken = true; break; }
      for (const v of b.values) {
        const id = isObj(v) ? v.id : undefined;
        if (typeof id !== 'string' || !FIELD_ID.test(id)) { broken = true; continue; }
        if (!seen.has(id)) { seen.add(id); objects.push({ ref: `C2_FIELD:field:${id}`, descriptor: { fieldId: id } }); }
      }
      if (b.isLast === true) { complete = true; break; }
      if (b.values.length === 0) { broken = true; break; }   // not the last page and nothing on it: the paging is lying
      startAt += b.values.length;
    }
    const over = objects.length > MAX_SOURCE_OBJECTS;
    return { status: 'OK', value: { objects: over ? objects.slice(0, MAX_SOURCE_OBJECTS) : objects, complete: complete && !broken && !over, collectedAtUtc: t } };
  }
  return { async readDataset(id) { if (id !== 'fields') return { status: 'NOT_FOUND' }; try { return await read(); } catch (e) { void e; return { status: 'ERROR', transient: true }; } } };
}
