/**
 * Configuration documentation and inventory search (R68 lane B/C; XP01, XP13). Pure: both read ONE saved inventory version already loaded and verified by the store, never Jira.
 * Every section says what was OBSERVED, what is PARTIAL and what is UNKNOWN with the exact missing source. A name that is not found is never evidence of absence when the section is not COMPLETE.
 * Not a certification, not a backup, not a statement about use.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { LoadedInventory, SectionState } from './inventory';
import { UNAVAILABLE_SOURCES } from './inventory';
import { displayToText, type ReviewDisplay, type ReviewRow, type ReviewSection } from './display';

export const DOC_SCHEMA = 'ft.config-documentation@1' as const;
export const DOC_ROWS_PER_SECTION = 200;
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;
export const SEARCH_PER_SECTION = 25;
export const DOC_STATEMENT = 'This document describes what the app observed in one saved inventory version of one Jira site. It lists names, ids and counts; it is not a backup, not a certification, not an assessment against any standard, and it says nothing about whether an item is used. A section that is PARTIAL or UNKNOWN is incomplete; an item missing from it is not evidence that it does not exist.';
export const SEARCH_STATEMENT = 'Search covers the saved inventory version only (names and ids, case-insensitive, substring). A section that is not COMPLETE, or whose list is no longer stored, can hide a match: no result there is not evidence of absence. Filters and dashboards are not part of the saved version; use the sharing inventory for them.';

interface SourceRef { readonly seq: number; readonly recordId: string; readonly contentHash: string; readonly createdAtUtc: string }
export type DocInput = LoadedInventory & { readonly source: SourceRef };
const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
const stateRow = (s: SectionState, label: string, detail: string): ReviewRow => row(s === 'COMPLETE' ? 'OBSERVED' : s === 'PARTIAL' ? 'ATTENTION' : 'UNKNOWN', label, s === 'COMPLETE' ? detail : `${s}: ${detail}`);
const listNote = (state: LoadedInventory['listsState']): string | null => (state === 'LOADED' ? null : state === 'RAW_EXPIRED' ? 'the stored list has expired; take a new snapshot' : 'the stored list failed its integrity check and is not used');
const capped = <T>(a: readonly T[]): { shown: T[]; more: number } => ({ shown: a.slice(0, DOC_ROWS_PER_SECTION), more: Math.max(0, a.length - DOC_ROWS_PER_SECTION) });
const sortBy = <T>(a: readonly T[], k: (x: T) => string): T[] => [...a].sort((x, y) => (k(x) < k(y) ? -1 : k(x) > k(y) ? 1 : 0));
const unk = (v: number | null): string => (v === null ? 'UNKNOWN' : String(v));

function listSection(heading: string, state: SectionState, reason: string | null, items: ReadonlyArray<ReviewRow> | null, total: number, lists: LoadedInventory['listsState']): ReviewSection {
  const note = listNote(lists);
  if (items === null) return { heading, rows: [row('UNKNOWN', heading, `${note ?? reason ?? 'not collected in this version'}.`)] };
  const c = capped(items);
  return { heading: `${heading} (${total})`, rows: [stateRow(state, `Coverage`, `${total} read${reason ? `; ${reason}` : ''}.`), ...c.shown, ...(c.more > 0 ? [row('OBSERVED', 'Not listed', `${c.more} more are in the exported inventory file.`)] : [])] };
}

export function buildDocumentationDisplay(i: DocInput): ReviewDisplay {
  const p = i.payload; const cat = p.catalogs;
  const fieldRows = i.fields === null ? null : sortBy(i.fields, (f) => f.n).map((f) => row('OBSERVED', f.n, `${f.i}; ${f.c ? 'custom' : 'system'} ${f.t}; screens ${unk(f.s)}; contexts ${unk(f.x)}`));
  const trashRows = i.trashed === null ? null : sortBy(i.trashed, (f) => f.n).map((f) => row('OBSERVED', f.n, `${f.i}; in the trash${f.d ? ` since ${f.d}` : ''}`));
  const groupRows = !cat || i.groupCatalogue == null ? null : sortBy(i.groupCatalogue, (g) => g.n).map((g) => row('OBSERVED', g.n, g.i));
  const typeRows = !cat || i.issueTypes == null ? null : sortBy(i.issueTypes, (t) => t.n).map((t) => row('OBSERVED', t.n, `${t.i}; ${t.s ? 'sub-task' : 'standard'}; hierarchy level ${unk(t.h)}`));
  const schemeRows = !cat ? null : sortBy(cat.schemes.items, (s) => s.n).map((s) => row('OBSERVED', s.n, `${s.i}; permission scheme used by ${s.p} project${s.p === 1 ? '' : 's'} in the deep collection shown`));
  const accounts: ReviewSection = { heading: 'Accounts (counts only; no person is recorded)', rows: [stateRow(p.accounts.state, 'Accounts', `${p.accounts.total} in total, ${p.accounts.active} active, ${p.accounts.inactive} inactive; by type ${Object.keys(p.accounts.byType).sort().map((k) => `${k} ${p.accounts.byType[k]}`).join(', ') || 'none'}. Account state is not usage.`)] };
  const groupsSeen: ReviewSection = { heading: 'Groups seen in permission scheme grants', rows: [stateRow(p.groups.state, 'Groups', `${p.groups.totalObserved} seen in grants${p.groups.names.length ? `: ${p.groups.names.slice(0, 50).join(', ')}${p.groups.names.length > 50 ? ', and more' : ''}` : ''}. Membership is UNKNOWN here.`)] };
  const unknown: ReviewSection = { heading: 'Not read (UNKNOWN)', rows: UNAVAILABLE_SOURCES.map((u) => row('UNKNOWN', u.dataset, u.missing)) };
  return {
    id: 'config-documentation', title: `Configuration documentation, inventory version ${i.source.seq}`, statement: DOC_STATEMENT,
    sections: [
      { heading: 'Source', rows: [row('OBSERVED', `Inventory version ${i.source.seq}`, `Taken ${i.source.createdAtUtc}. Record ${i.source.recordId}. Content hash ${i.source.contentHash}.`)] },
      accounts, groupsSeen,
      listSection('Fields', p.fields.state, p.fields.reason, fieldRows, p.fields.readCount, i.listsState),
      listSection('Fields in the trash', p.trashedFields.state, p.trashedFields.reason, trashRows, p.trashedFields.readCount, i.listsState),
      listSection('Group catalogue', cat ? cat.groupCatalogue.state : 'UNKNOWN', cat ? cat.groupCatalogue.reason : 'this version was taken before the catalogues existed', groupRows, cat ? cat.groupCatalogue.readCount : 0, i.listsState),
      listSection('Issue types', cat ? cat.issueTypes.state : 'UNKNOWN', cat ? cat.issueTypes.reason : 'this version was taken before the catalogues existed', typeRows, cat ? cat.issueTypes.readCount : 0, i.listsState),
      listSection('Permission schemes', cat ? cat.schemes.state : 'UNKNOWN', cat ? cat.schemes.reason : 'this version was taken before the catalogues existed', schemeRows, cat ? cat.schemes.items.length : 0, 'LOADED'),
      unknown,
    ],
  };
}

export interface ConfigDocumentation { readonly schema: typeof DOC_SCHEMA; readonly source: SourceRef; readonly display: ReviewDisplay; readonly statement: string; readonly contentHash: string }
/** The hash covers the source reference and the display, not the generation time, so the same version always yields the same document. */
export function buildConfigDocumentation(i: DocInput, generatedAtUtc: string): { document: ConfigDocumentation; text: string; filename: string } {
  const display = buildDocumentationDisplay(i);
  const contentHash = sha256Hex(canonicalJson({ schema: DOC_SCHEMA, source: i.source, display, statement: DOC_STATEMENT }));
  const document: ConfigDocumentation = { schema: DOC_SCHEMA, source: i.source, display, statement: DOC_STATEMENT, contentHash };
  const text = [`Generated ${generatedAtUtc}`, '', displayToText(display), '', `Content hash (sha-256 of the source reference and this document): ${contentHash}`].join('\n');
  return { document, text, filename: `firsttry-configuration-documentation-v${i.source.seq}-${contentHash.slice(0, 12)}.txt` };
}

export interface SearchMatch { readonly id: string; readonly name: string; readonly detail: string }
export interface SearchSection { readonly id: string; readonly title: string; readonly searched: boolean; readonly state: SectionState; readonly note: string | null; readonly matchCount: number; readonly matches: readonly SearchMatch[] }
export interface SearchResult { readonly query: string; readonly source: SourceRef; readonly sections: readonly SearchSection[]; readonly statement: string }
export type QueryCheck = { ok: true; query: string } | { ok: false; code: 'QUERY_TOO_SHORT' | 'QUERY_TOO_LONG' | 'QUERY_NOT_TEXT' };
export function checkQuery(q: unknown): QueryCheck {
  if (typeof q !== 'string') return { ok: false, code: 'QUERY_NOT_TEXT' };
  const t = q.normalize('NFKC').trim();
  return t.length < SEARCH_MIN ? { ok: false, code: 'QUERY_TOO_SHORT' } : t.length > SEARCH_MAX ? { ok: false, code: 'QUERY_TOO_LONG' } : { ok: true, query: t };
}

export function searchInventory(i: DocInput, query: string): SearchResult {
  const q = query.toLowerCase(); const p = i.payload; const cat = p.catalogs; const lists = listNote(i.listsState);
  const hit = (...s: string[]) => s.some((x) => x.toLowerCase().includes(q));
  const mk = <T>(id: string, title: string, state: SectionState, items: readonly T[] | null, noList: string | null, test: (x: T) => boolean, map: (x: T) => SearchMatch): SearchSection => {
    if (items === null) return { id, title, searched: false, state, note: noList ?? 'not collected in this version', matchCount: 0, matches: [] };
    const m = items.filter(test);
    return { id, title, searched: true, state, note: state === 'COMPLETE' ? null : `${state}: a missing match is not evidence of absence`, matchCount: m.length, matches: sortBy(m, (x) => map(x).name).slice(0, SEARCH_PER_SECTION).map(map) };
  };
  const old = 'this version was taken before the catalogues existed';
  const sections = [
    mk('fields', 'Fields', p.fields.state, i.fields, lists ?? p.fields.reason, (f) => hit(f.n, f.i), (f) => ({ id: f.i, name: f.n, detail: `${f.c ? 'custom' : 'system'} ${f.t}; screens ${unk(f.s)}; contexts ${unk(f.x)}` })),
    mk('trashed', 'Fields in the trash', p.trashedFields.state, i.trashed, lists ?? p.trashedFields.reason, (f) => hit(f.n, f.i), (f) => ({ id: f.i, name: f.n, detail: `in the trash${f.d ? ` since ${f.d}` : ''}` })),
    mk('groups', 'Groups', cat ? cat.groupCatalogue.state : 'UNKNOWN', cat ? i.groupCatalogue ?? null : null, cat ? lists ?? cat.groupCatalogue.reason : old, (g) => hit(g.n, g.i), (g) => ({ id: g.i, name: g.n, detail: 'group' })),
    mk('issueTypes', 'Issue types', cat ? cat.issueTypes.state : 'UNKNOWN', cat ? i.issueTypes ?? null : null, cat ? lists ?? cat.issueTypes.reason : old, (t) => hit(t.n, t.i), (t) => ({ id: t.i, name: t.n, detail: `${t.s ? 'sub-task' : 'standard'}; hierarchy level ${unk(t.h)}` })),
    mk('schemes', 'Permission schemes', cat ? cat.schemes.state : 'UNKNOWN', cat ? cat.schemes.items : null, cat ? cat.schemes.reason : old, (s) => hit(s.n, s.i), (s) => ({ id: s.i, name: s.n, detail: `used by ${s.p} project${s.p === 1 ? '' : 's'} in the deep collection shown` })),
  ];
  return { query, source: i.source, sections, statement: SEARCH_STATEMENT };
}

export function searchDisplay(r: SearchResult): ReviewDisplay {
  const total = r.sections.reduce((n, s) => n + s.matchCount, 0);
  return {
    id: 'inventory-search', title: `Search results for "${r.query}" in inventory version ${r.source.seq}`, statement: r.statement,
    sections: [{ heading: 'Summary', rows: [row('OBSERVED', `${total} match${total === 1 ? '' : 'es'}`, `Searched ${r.sections.filter((s) => s.searched).length} of ${r.sections.length} sections.`)] },
      ...r.sections.map((s): ReviewSection => ({
        heading: `${s.title} (${s.searched ? `${s.matchCount} match${s.matchCount === 1 ? '' : 'es'}` : 'not searched'})`,
        rows: [...(s.note ? [row(s.searched ? 'ATTENTION' : 'UNKNOWN', 'Coverage', s.note)] : []), ...s.matches.map((m) => row('OBSERVED', m.name, `${m.id}; ${m.detail}`)), ...(s.matchCount > s.matches.length ? [row('OBSERVED', 'Not listed', `${s.matchCount - s.matches.length} more; narrow the query.`)] : [])],
      }))],
  };
}
