/**
 * Bounded, paged, semantically annotated view of an inventory diff (R77 backlog B2 / A3; matrix XP02; pain points P04 CMJ cannot compare snapshots, P06 backup fear).
 * Pure functions over `InventoryDiff` (stored inventory snapshots only: no Jira read, no scope). The underlying `diffInventory` result and its `diffHash` are unchanged; this module only
 * (a) bounds how much of it one response carries, (b) pages one section deterministically and (c) labels what can be said semantically:
 *   - RENAMED: the SAME id with a different name (ids are stable inside one site), so a rename is never reported as delete + add.
 *   - POSSIBLE_RECREATION: a removed id and an added id with the same normalised name. This is a CANDIDATE only (confidence LOW, NOT_EQUIVALENT_UNTIL_CONFIRMED): the same name may be a different object.
 * Deterministic: entries are ordered ADDED, REMOVED, CHANGED, then by id (code-unit order); cursors are offsets into that order and carry nothing else.
 */
import type { InventoryDiff, SectionDiff } from './inventory';
import { UNAVAILABLE_SOURCES } from './inventory';

export const DIFF_SECTIONS = ['fields', 'trashedFields', 'groups', 'groupCatalogue', 'issueTypes', 'schemes'] as const;
export type DiffSectionName = typeof DIFF_SECTIONS[number];
export const DEFAULT_DIFF_PAGE = 50;
export const MAX_DIFF_PAGE = 200;
export const MAX_RECREATION_CANDIDATES = 50;
export const MAX_COUNTERPART_IDS = 3;
const CURSOR = /^c1\.(\d{1,7})$/;

export interface DiffEntry { readonly kind: 'ADDED' | 'REMOVED' | 'CHANGED'; readonly id: string; readonly name: string | null; readonly changes?: readonly string[]; readonly renamed?: true; readonly possibleRecreation?: { readonly counterpartIds: readonly string[]; readonly confidence: 'LOW'; readonly label: 'NOT_EQUIVALENT_UNTIL_CONFIRMED' } }
export interface DiffCounts { readonly added: number; readonly removed: number; readonly changed: number; readonly renamed: number; readonly possibleRecreations: number }

export type PagingRequest = { ok: true; limit: number; section: DiffSectionName | null; offset: number } | { ok: false; reason: string };
/** Validates the optional paging fields of the diff request: limit 1..MAX_DIFF_PAGE (default DEFAULT_DIFF_PAGE), section from the closed list, cursor only together with a section. */
export function parsePaging(p: Readonly<Record<string, unknown>>): PagingRequest {
  let limit = DEFAULT_DIFF_PAGE;
  if (p.limit !== undefined) { if (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > MAX_DIFF_PAGE) return { ok: false, reason: 'LIMIT_INVALID' }; limit = p.limit; }
  let section: DiffSectionName | null = null;
  if (p.section !== undefined) { if (typeof p.section !== 'string' || !(DIFF_SECTIONS as readonly string[]).includes(p.section)) return { ok: false, reason: 'SECTION_INVALID' }; section = p.section as DiffSectionName; }
  let offset = 0;
  if (p.cursor !== undefined) {
    if (section === null) return { ok: false, reason: 'CURSOR_REQUIRES_SECTION' };
    const m = typeof p.cursor === 'string' ? CURSOR.exec(p.cursor) : null; if (!m) return { ok: false, reason: 'CURSOR_INVALID' };
    offset = Number(m[1]);
  }
  return { ok: true, limit, section, offset };
}

const norm = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const byId = <T extends { id: string }>(a: readonly T[]): T[] => [...a].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

interface Built { readonly entries: DiffEntry[]; readonly counts: DiffCounts; readonly recreations: ReadonlyArray<{ name: string; removedIds: string[]; addedIds: string[] }> }
function build(s: Extract<SectionDiff<{ id: string; name: string }>, { status: 'COMPARED' }>): Built {
  const added = byId(s.added as Array<{ id: string; name: string }>), removed = byId(s.removed as Array<{ id: string; name: string }>), changed = byId(s.changed);
  const addedByName = new Map<string, string[]>(), removedByName = new Map<string, string[]>();
  for (const x of added) { const k = norm(x.name); if (k) addedByName.set(k, [...(addedByName.get(k) ?? []), x.id]); }
  for (const x of removed) { const k = norm(x.name); if (k) removedByName.set(k, [...(removedByName.get(k) ?? []), x.id]); }
  const pair = (k: string, other: Map<string, string[]>) => { const ids = other.get(k); return ids && ids.length ? { counterpartIds: ids.slice(0, MAX_COUNTERPART_IDS), confidence: 'LOW' as const, label: 'NOT_EQUIVALENT_UNTIL_CONFIRMED' as const } : undefined; };
  const entries: DiffEntry[] = [];
  for (const x of added) { const pr = pair(norm(x.name), removedByName); entries.push({ kind: 'ADDED', id: x.id, name: x.name, ...(pr ? { possibleRecreation: pr } : {}) }); }
  for (const x of removed) { const pr = pair(norm(x.name), addedByName); entries.push({ kind: 'REMOVED', id: x.id, name: x.name, ...(pr ? { possibleRecreation: pr } : {}) }); }
  let renamed = 0;
  for (const x of changed) { const r = x.changes.includes('name'); if (r) renamed++; entries.push({ kind: 'CHANGED', id: x.id, name: null, changes: [...x.changes], ...(r ? { renamed: true as const } : {}) }); }
  const recreations = [...addedByName.entries()].filter(([k]) => removedByName.has(k)).map(([k, ids]) => ({ name: (added.find((x) => norm(x.name) === k) as { name: string }).name, removedIds: removedByName.get(k)!.slice(0, MAX_COUNTERPART_IDS), addedIds: ids.slice(0, MAX_COUNTERPART_IDS) })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, counts: { added: added.length, removed: removed.length, changed: changed.length, renamed, possibleRecreations: recreations.length }, recreations };
}

const sectionOf = (d: InventoryDiff, s: DiffSectionName): SectionDiff<{ id: string; name: string }> => (s === 'groups' ? (d.groups as unknown as SectionDiff<{ id: string; name: string }>) : d[s]);
/** Group diffs carry plain names; their id IS the name (groups have no other stable key in the stored inventory). */
const asEntries = (d: InventoryDiff, s: DiffSectionName): SectionDiff<{ id: string; name: string }> => {
  const x = sectionOf(d, s);
  if (s === 'groups' && x.status === 'COMPARED') return { status: 'COMPARED', added: (x.added as unknown as string[]).map((n) => ({ id: n, name: n })), removed: (x.removed as unknown as string[]).map((n) => ({ id: n, name: n })), changed: [] };
  return x;
};

export const NOT_EVALUATED: ReadonlyArray<{ readonly what: string; readonly why: string }> = Object.freeze([
  { what: 'Old and new attribute values of a changed item', why: 'Only the names of the attributes that differ are stored in the comparison; the values before and after are not shown.' },
  { what: 'Who made a change, and when between the two versions', why: 'Only two observed versions are compared; no change history is read.' },
  { what: 'Widened or narrowed direction of a change', why: 'Inventory snapshots hold no permission grants, so no direction is given here. Grant changes with a direction are in "Change between collections" (permission drift).' },
  { what: 'A section that was not complete on both sides', why: 'It is marked NOT_COMPARABLE; no change is inferred from missing data.' },
  ...UNAVAILABLE_SOURCES.map((u) => ({ what: u.dataset, why: `Not read: ${u.missing}` })),
]);

/** One page of one section (null when the section is not comparable). */
export function sectionPage(d: InventoryDiff, s: DiffSectionName, offset: number, limit: number) {
  const x = asEntries(d, s);
  if (x.status !== 'COMPARED') return { section: s, status: x.status, reason: x.reason, counts: null, page: null, recreationCandidates: [] as Built['recreations'] };
  const b = build(x); const total = b.entries.length; const items = b.entries.slice(offset, offset + limit); const end = offset + items.length;
  return { section: s, status: 'COMPARED' as const, reason: null, counts: b.counts, page: { total, offset, limit, items, nextCursor: end < total ? `c1.${end}` : null }, recreationCandidates: b.recreations.slice(0, MAX_RECREATION_CANDIDATES) };
}

/**
 * The default (summary) view: the legacy per-section shape (`status`, `added`, `removed`, `changed`, `reason`) with each list capped at `limit`, plus counts, truncation flags and semantic labels.
 * A NOT_COMPARABLE section keeps exactly `{ status, reason }`.
 */
export function boundedDiff(d: InventoryDiff, limit: number) {
  const out: Record<string, unknown> = { fromSeq: d.fromSeq, toSeq: d.toSeq, accounts: d.accounts, diffHash: d.diffHash, statement: d.statement };
  const truncatedSections: string[] = [];
  for (const s of DIFF_SECTIONS) {
    const x = sectionOf(d, s);
    if (x.status !== 'COMPARED') { out[s] = x; continue; }
    const b = build(asEntries(d, s) as Extract<SectionDiff<{ id: string; name: string }>, { status: 'COMPARED' }>);
    const lists = x as { added: unknown[]; removed: unknown[]; changed: unknown[] };   // legacy arrays are already ordered (by id; group names sorted)
    const truncated = lists.added.length > limit || lists.removed.length > limit || lists.changed.length > limit;
    if (truncated) truncatedSections.push(s);
    out[s] = {
      status: 'COMPARED', added: lists.added.slice(0, limit), removed: lists.removed.slice(0, limit), changed: lists.changed.slice(0, limit),
      counts: b.counts, truncated, nextCursor: truncated ? 'c1.0' : null,
      semantic: { renamedIds: b.entries.filter((e) => e.renamed).slice(0, limit).map((e) => e.id), recreationCandidates: b.recreations.slice(0, MAX_RECREATION_CANDIDATES), recreationLabel: 'Candidates only: the same name on a removed and an added id can be a different object.' },
    };
  }
  return { ...out, paging: { limit, maxLimit: MAX_DIFF_PAGE, truncatedSections, howToPage: 'Request one section with {section, limit, cursor}; the cursor of a truncated section starts at c1.0.' }, notEvaluated: NOT_EVALUATED };
}

/** A section page wrapped with the identity of the comparison, for the `section` request. */
export function pagedDiff(d: InventoryDiff, s: DiffSectionName, offset: number, limit: number) {
  return { fromSeq: d.fromSeq, toSeq: d.toSeq, diffHash: d.diffHash, statement: d.statement, ...sectionPage(d, s, offset, limit), notEvaluated: NOT_EVALUATED };
}
