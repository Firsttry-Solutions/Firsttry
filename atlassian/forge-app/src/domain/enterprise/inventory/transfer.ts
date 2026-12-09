/**
 * Portable inventory document, integrity verification and cross-site comparison (R68, XP12 migration readiness and XP15 configuration protection; read-only, local proof).
 *
 *  - The document carries one stored inventory version (its governance record, payload and the verified lists) and a document hash. `verifyDocument` re-derives everything it can WITHOUT
 *    the app that produced it: the record hash and id (the same validator as storage), the chunk hashes and dataset hash of every list (the same packer), and the document hash.
 *  - It is NOT a backup: it records what was OBSERVED (names, ids, counts) and cannot be restored by this app (no write scope exists). It makes no statement about data that was not read.
 *  - `compareDocuments` is a migration-readiness aid, not a migration plan: object ids are per-site and are NEVER matched across sites; a name that appears on both sides is only a CANDIDATE for
 *    a mapping (NOT_EQUIVALENT_UNTIL_MAPPED), never an equivalence. Datasets the current scopes cannot read are listed as UNKNOWN, not as compatible.
 */
import { canonicalJson, contentHashOf, sha256Hex } from '../canonical';
import { validateGovernanceRecord, type GovernanceRecord } from '../governanceRecord';
import { datasetHashOf, packChunks } from '../shardedEvidence';
import { UNAVAILABLE_SOURCES, validateInventoryPayload, type DatasetRef, type InventoryPayload } from './inventory';

export const EXPORT_SCHEMA = 'ft.inventory-export@1' as const;
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const EXPORT_STATEMENT = 'This file records what the app observed in one Jira site at one time (names, ids, counts). It is not a backup, cannot be restored by this app, and says nothing about data that was not read. Ids belong to this site only.';
export interface ExportLists { readonly fields: readonly unknown[] | null; readonly trashed: readonly unknown[] | null; readonly groupCatalogue: readonly unknown[] | null; readonly issueTypes: readonly unknown[] | null }
export interface InventoryDocument { readonly schema: typeof EXPORT_SCHEMA; readonly exportedAtUtc: string; readonly statement: string; readonly record: GovernanceRecord; readonly lists: ExportLists; readonly documentHash: string }

const bodyOf = (d: Omit<InventoryDocument, 'documentHash'>) => ({ schema: d.schema, exportedAtUtc: d.exportedAtUtc, statement: d.statement, record: d.record, lists: d.lists });
export function buildDocument(i: { record: GovernanceRecord; lists: ExportLists; exportedAtUtc: string }): InventoryDocument | { error: 'EXPORT_TOO_LARGE' } {
  const body = { schema: EXPORT_SCHEMA, exportedAtUtc: i.exportedAtUtc, statement: EXPORT_STATEMENT, record: i.record, lists: i.lists };
  const doc: InventoryDocument = { ...body, documentHash: contentHashOf(bodyOf(body)) };
  return canonicalJson(doc).length > MAX_DOCUMENT_BYTES ? { error: 'EXPORT_TOO_LARGE' } : doc;
}

export type VerifyCode = 'DOCUMENT_SHAPE_INVALID' | 'DOCUMENT_HASH_MISMATCH' | 'RECORD_INVALID' | 'PAYLOAD_INVALID' | 'LIST_MISSING' | 'LIST_HASH_MISMATCH' | 'TOO_LARGE';
export type VerifyResult = { ok: true; payload: InventoryPayload; recordContentHash: string } | { ok: false; code: VerifyCode; detail: string | null };
const refFor = (p: InventoryPayload, k: keyof ExportLists): DatasetRef | null => (k === 'fields' ? p.fields.dataset : k === 'trashed' ? p.trashedFields.dataset : k === 'groupCatalogue' ? p.catalogs?.groupCatalogue.dataset ?? null : p.catalogs?.issueTypes.dataset ?? null);

export function verifyDocument(input: unknown): VerifyResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'DOCUMENT_SHAPE_INVALID', detail: null };
  let text: string; try { text = canonicalJson(input); } catch { return { ok: false, code: 'DOCUMENT_SHAPE_INVALID', detail: 'NOT_JSON_SAFE' }; }
  if (text.length > MAX_DOCUMENT_BYTES) return { ok: false, code: 'TOO_LARGE', detail: null };
  const d = input as InventoryDocument;
  if (d.schema !== EXPORT_SCHEMA || typeof d.exportedAtUtc !== 'string' || typeof d.documentHash !== 'string' || !d.record || !d.lists || typeof d.lists !== 'object') return { ok: false, code: 'DOCUMENT_SHAPE_INVALID', detail: null };
  if (d.documentHash !== contentHashOf(bodyOf(d))) return { ok: false, code: 'DOCUMENT_HASH_MISMATCH', detail: null };
  const rec = validateGovernanceRecord(d.record);
  if (!rec.ok || rec.value.kind !== 'POLICY_EVAL' || !validateInventoryPayload(rec.value.payload)) return { ok: false, code: rec.ok ? 'PAYLOAD_INVALID' : 'RECORD_INVALID', detail: rec.ok ? null : rec.errors[0] ?? null };
  const payload = rec.value.payload as unknown as InventoryPayload;
  for (const k of ['fields', 'trashed', 'groupCatalogue', 'issueTypes'] as const) {
    const ref = refFor(payload, k); const items = d.lists[k];
    if (ref === null) { if (items !== null && Array.isArray(items) && items.length > 0) return { ok: false, code: 'LIST_HASH_MISMATCH', detail: `${k}:UNEXPECTED_ITEMS` }; continue; }
    if (!Array.isArray(items)) return { ok: false, code: 'LIST_MISSING', detail: k };
    // re-pack with the recorded start indexes: batches are the recorded chunks' counts in order
    const refs: DatasetRef['chunks'][number][] = []; let at = 0;
    for (const c of ref.chunks) {
      const slice = items.slice(at, at + c.count); at += c.count;
      const p = packChunks(ref.datasetId, slice, c.index);
      if (!p.ok || p.chunks.length !== 1 || p.chunks[0].ref.sha256 !== c.sha256) return { ok: false, code: 'LIST_HASH_MISMATCH', detail: k };
      refs.push(p.chunks[0].ref);
    }
    if (at !== items.length || datasetHashOf(refs) !== ref.datasetHash) return { ok: false, code: 'LIST_HASH_MISMATCH', detail: k };
  }
  return { ok: true, payload, recordContentHash: rec.value.contentHash };
}

export const norm = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export interface CompareSection { readonly dataset: string; readonly sourceCount: number; readonly targetCount: number; readonly nameCandidates: ReadonlyArray<{ readonly name: string; readonly sourceIds: readonly string[]; readonly targetIds: readonly string[]; readonly label: 'NOT_EQUIVALENT_UNTIL_MAPPED' }>; readonly onlyInSourceNames: number; readonly onlyInTargetNames: number; readonly state: 'COMPARED' | 'NOT_COMPARABLE'; readonly reason: string | null }
export interface CompareResult { readonly sections: readonly CompareSection[]; readonly unknown: ReadonlyArray<{ dataset: string; missing: string }>; readonly statement: string }
export const COMPARE_STATEMENT = 'Ids are per site and are never matched across sites. A name found on both sides is a candidate for a mapping, not an equivalent object; the same name can mean a different configuration. Datasets the current scopes cannot read are not compared. This is a readiness aid, not a migration plan.';
export function side(items: readonly any[], idKey: string, nameKey: string): Map<string, { name: string; ids: string[] }> {
  const m = new Map<string, { name: string; ids: string[] }>();
  for (const x of items) { const k = norm(String(x[nameKey] ?? '')); if (k === '') continue; const cur = m.get(k) ?? { name: String(x[nameKey]), ids: [] }; cur.ids.push(String(x[idKey])); m.set(k, cur); }
  return m;
}
export function compareDocuments(source: { payload: InventoryPayload; lists: ExportLists }, target: { payload: InventoryPayload; lists: ExportLists }): CompareResult {
  const defs: Array<[string, keyof ExportLists, string, string, (p: InventoryPayload) => string]> = [
    ['Custom and system fields', 'fields', 'i', 'n', (p) => p.fields.state], ['Trashed fields', 'trashed', 'i', 'n', (p) => p.trashedFields.state],
    ['Groups (catalogue)', 'groupCatalogue', 'i', 'n', (p) => p.catalogs?.groupCatalogue.state ?? 'UNKNOWN'], ['Issue types', 'issueTypes', 'i', 'n', (p) => p.catalogs?.issueTypes.state ?? 'UNKNOWN'],
  ];
  const sections: CompareSection[] = defs.map(([label, k, idk, nk, st]) => {
    const sl = source.lists[k], tl = target.lists[k];
    if (sl === null || tl === null || st(source.payload) !== 'COMPLETE' || st(target.payload) !== 'COMPLETE') return { dataset: label, sourceCount: sl ? sl.length : 0, targetCount: tl ? tl.length : 0, nameCandidates: [], onlyInSourceNames: 0, onlyInTargetNames: 0, state: 'NOT_COMPARABLE' as const, reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE' };
    const a = side(sl as any[], idk, nk), b = side(tl as any[], idk, nk);
    const cand = [...a.entries()].filter(([k2]) => b.has(k2)).map(([k2, v]) => ({ name: v.name, sourceIds: v.ids.sort(), targetIds: b.get(k2)!.ids.sort(), label: 'NOT_EQUIVALENT_UNTIL_MAPPED' as const })).sort((x, y) => (x.name < y.name ? -1 : 1));
    return { dataset: label, sourceCount: sl.length, targetCount: tl.length, nameCandidates: cand, onlyInSourceNames: [...a.keys()].filter((x) => !b.has(x)).length, onlyInTargetNames: [...b.keys()].filter((x) => !a.has(x)).length, state: 'COMPARED' as const, reason: null };
  });
  const sa = source.payload.catalogs?.schemes, ta = target.payload.catalogs?.schemes;
  sections.push(sa && ta && sa.state === 'COMPLETE' && ta.state === 'COMPLETE' ? (() => { const a = side(sa.items as any[], 'i', 'n'), b = side(ta.items as any[], 'i', 'n'); return { dataset: 'Permission schemes', sourceCount: sa.items.length, targetCount: ta.items.length, nameCandidates: [...a.entries()].filter(([k]) => b.has(k)).map(([k, v]) => ({ name: v.name, sourceIds: v.ids.sort(), targetIds: b.get(k)!.ids.sort(), label: 'NOT_EQUIVALENT_UNTIL_MAPPED' as const })), onlyInSourceNames: [...a.keys()].filter((x) => !b.has(x)).length, onlyInTargetNames: [...b.keys()].filter((x) => !a.has(x)).length, state: 'COMPARED' as const, reason: null }; })()
    : { dataset: 'Permission schemes', sourceCount: sa?.items.length ?? 0, targetCount: ta?.items.length ?? 0, nameCandidates: [], onlyInSourceNames: 0, onlyInTargetNames: 0, state: 'NOT_COMPARABLE' as const, reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE' });
  return { sections, unknown: UNAVAILABLE_SOURCES.map((u) => ({ dataset: u.dataset, missing: u.missing })), statement: COMPARE_STATEMENT };
}
export const documentFingerprint = (d: InventoryDocument): string => sha256Hex(d.documentHash).slice(0, 16);
