/**
 * Migration readiness and post-migration verification from TWO exported inventory documents (R77 backlog B12; matrix XP12; pain point P02 CMJ migration failure). Pure and read-only: it works on the
 * lists of two documents that `verifyDocument` has already accepted, reads nothing from Jira and needs no scope. Object ids are per site and are NEVER matched across sites; a name on both sides is a
 * mapping SUGGESTION (confidence labelled), never an equivalence. Deterministic (names in code-unit order) and bounded (MAX_READINESS_ITEMS per list, with the true counts beside).
 * It cannot detect an Atlassian-side migration failure, anything the stored datasets do not cover (see UNAVAILABLE_SOURCES) or whether two same-named objects behave the same.
 */
import { UNAVAILABLE_SOURCES, type InventoryPayload } from './inventory';
import { side, type ExportLists } from './transfer';

export const MAX_READINESS_ITEMS = 200;
export const READINESS_STATEMENT = 'Suggestions only. Ids belong to one site each and are never matched; a shared name is not proof that two objects are the same or behave the same. The check covers the stored datasets only, cannot see Atlassian-side migration failures, and is not a migration plan.';
export interface MappingSuggestion { readonly name: string; readonly sourceIds: readonly string[]; readonly targetIds: readonly string[]; readonly mapping: 'ONE_TO_ONE' | 'AMBIGUOUS'; readonly confidence: 'MEDIUM' | 'LOW'; readonly typeDiffers: boolean; readonly label: 'SUGGESTION_NOT_A_MIGRATION_STEP' }
export interface ReadinessSection {
  readonly dataset: string; readonly state: 'COMPARED' | 'NOT_COMPARABLE'; readonly reason: string | null; readonly sourceCount: number; readonly targetCount: number;
  readonly matchedNames: number; readonly missingInTargetCount: number; readonly unexpectedInTargetCount: number;
  readonly suggestions: readonly MappingSuggestion[]; readonly missingInTarget: readonly string[]; readonly unexpectedInTarget: readonly string[]; readonly truncated: boolean;
}
export interface ReadinessReport { readonly sections: readonly ReadinessSection[]; readonly summary: { readonly sectionsCompared: number; readonly sectionsNotComparable: number; readonly missingInTarget: number; readonly ambiguousMappings: number }; readonly notEvaluated: ReadonlyArray<{ dataset: string; missing: string }>; readonly statement: string }
type Doc = { payload: InventoryPayload; lists: ExportLists };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function readinessReport(source: Doc, target: Doc): ReadinessReport {
  const defs: Array<[string, keyof ExportLists, (p: InventoryPayload) => string]> = [
    ['Custom and system fields', 'fields', (p) => p.fields.state], ['Trashed fields', 'trashed', (p) => p.trashedFields.state],
    ['Groups (catalogue)', 'groupCatalogue', (p) => p.catalogs?.groupCatalogue.state ?? 'UNKNOWN'], ['Issue types', 'issueTypes', (p) => p.catalogs?.issueTypes.state ?? 'UNKNOWN'],
  ];
  const typeOf = (items: readonly any[]): Map<string, string> => { const m = new Map<string, string>(); for (const x of items) if (typeof x.t === 'string') m.set(String(x.i), x.t); return m; };
  const build = (dataset: string, sl: readonly any[] | null, tl: readonly any[] | null, complete: boolean): ReadinessSection => {
    if (sl === null || tl === null || !complete) return { dataset, state: 'NOT_COMPARABLE', reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE', sourceCount: sl ? sl.length : 0, targetCount: tl ? tl.length : 0, matchedNames: 0, missingInTargetCount: 0, unexpectedInTargetCount: 0, suggestions: [], missingInTarget: [], unexpectedInTarget: [], truncated: false };
    const a = side(sl, 'i', 'n'), b = side(tl, 'i', 'n'); const ta = typeOf(sl), tb = typeOf(tl);
    const all = [...a.entries()].filter(([k]) => b.has(k)).map(([k, v]): MappingSuggestion => {
      const bv = b.get(k)!, sIds = [...v.ids].sort(cmp), tIds = [...bv.ids].sort(cmp), one = sIds.length === 1 && tIds.length === 1;
      const differs = sIds.some((s) => ta.has(s) && tIds.some((t) => tb.has(t) && tb.get(t) !== ta.get(s))) && one;
      return { name: v.name, sourceIds: sIds, targetIds: tIds, mapping: one ? 'ONE_TO_ONE' : 'AMBIGUOUS', confidence: one && !differs ? 'MEDIUM' : 'LOW', typeDiffers: differs, label: 'SUGGESTION_NOT_A_MIGRATION_STEP' };
    }).sort((x, y) => cmp(x.name, y.name));
    const missing = [...a.entries()].filter(([k]) => !b.has(k)).map(([, v]) => v.name).sort(cmp), extra = [...b.entries()].filter(([k]) => !a.has(k)).map(([, v]) => v.name).sort(cmp);
    return { dataset, state: 'COMPARED', reason: null, sourceCount: sl.length, targetCount: tl.length, matchedNames: all.length, missingInTargetCount: missing.length, unexpectedInTargetCount: extra.length, suggestions: all.slice(0, MAX_READINESS_ITEMS), missingInTarget: missing.slice(0, MAX_READINESS_ITEMS), unexpectedInTarget: extra.slice(0, MAX_READINESS_ITEMS), truncated: all.length > MAX_READINESS_ITEMS || missing.length > MAX_READINESS_ITEMS || extra.length > MAX_READINESS_ITEMS };
  };
  const sections = defs.map(([label, k, st]) => build(label, source.lists[k] as readonly any[] | null, target.lists[k] as readonly any[] | null, st(source.payload) === 'COMPLETE' && st(target.payload) === 'COMPLETE'));
  const sa = source.payload.catalogs?.schemes, ta = target.payload.catalogs?.schemes;
  sections.push(build('Permission schemes', sa ? (sa.items as readonly any[]) : null, ta ? (ta.items as readonly any[]) : null, !!sa && !!ta && sa.state === 'COMPLETE' && ta.state === 'COMPLETE'));
  const ok = sections.filter((s) => s.state === 'COMPARED');
  return {
    sections, summary: { sectionsCompared: ok.length, sectionsNotComparable: sections.length - ok.length, missingInTarget: ok.reduce((n, s) => n + s.missingInTargetCount, 0), ambiguousMappings: ok.reduce((n, s) => n + s.suggestions.filter((x) => x.mapping === 'AMBIGUOUS').length, 0) },
    notEvaluated: UNAVAILABLE_SOURCES.map((u) => ({ dataset: u.dataset, missing: u.missing })), statement: READINESS_STATEMENT,
  };
}
