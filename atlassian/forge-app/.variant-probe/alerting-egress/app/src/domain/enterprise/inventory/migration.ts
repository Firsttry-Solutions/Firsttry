/**
 * Migration readiness, dry-run plan and id remap between TWO exported inventory documents (R77: B12 XP12, B13 XP13, B16 XP16). PURE, read only, no Jira call, no storage, no write port.
 *  - Input is two documents already accepted by `verifyDocument`; this module never trusts list items beyond a defensive projection (i, n, t, c, s, p): no account field can reach the output.
 *  - Matching is by name only (case/punctuation-insensitive). Ids are per site and are NEVER matched across sites; a match is a mapping CANDIDATE, never an equivalence.
 *  - A dataset not COMPLETE on both sides is NOT_COMPARABLE. The report never says "ready": datasets the app cannot read are always listed UNKNOWN.
 *  - It is not the Jira Cloud Migration Assistant (JCMA behaviour is unverified) and cannot detect failures inside Atlassian's migration. The plan has no execution path.
 */
import { contentHashOf } from '../canonical';
import { UNAVAILABLE_SOURCES, type InventoryPayload } from './inventory';
import { EXECUTION_STATEMENT, UNKNOWN_EVERYWHERE } from './changePlan';
import type { ExportLists } from './transfer';
import type { ReviewDisplay, ReviewRow } from './display';

export const READINESS_SCHEMA = 'ft.migration-readiness@1' as const;
export const PLAN_SCHEMA = 'ft.migration-plan@1' as const;
export const REMAP_SCHEMA = 'ft.migration-remap@1' as const;
export const MAX_LIST_ITEMS = 20_000;
export const PAGE = 100;            // items returned per category per dataset; counts are always exact
export const MAX_PLAN_ITEMS = 200;
export const MAX_LOOKUP_IDS = 100;
export const MAX_NAME = 256;
export const CORE_DATASET_IDS = ['fields', 'trashedFields', 'groupCatalogue', 'issueTypes', 'schemes'] as const;
/** Optional sections: carried in `lists.extended.<id>` = { state, items:[{i,n}] } when a producer supplied them (the extended datasets are scope-gated and default OFF; the current exporter does not write them). Absent = UNKNOWN, never "none". They are covered by the file hash only, not by the stored record's dataset references. */
export const OPTIONAL_DATASET_IDS = ['workflows', 'workflowSchemes', 'issueTypeSchemes', 'screens', 'screenSchemes', 'notificationSchemes', 'fieldContexts'] as const;
export const DATASET_IDS = [...CORE_DATASET_IDS, ...OPTIONAL_DATASET_IDS] as const;
export type DatasetId = typeof DATASET_IDS[number];
const LABEL: Readonly<Record<DatasetId, string>> = Object.freeze({ fields: 'Custom and system fields', trashedFields: 'Trashed fields', groupCatalogue: 'Groups (catalogue)', issueTypes: 'Issue types', schemes: 'Permission schemes', workflows: 'Workflows (optional section)', workflowSchemes: 'Workflow schemes (optional section)', issueTypeSchemes: 'Issue type schemes (optional section)', screens: 'Screens (optional section)', screenSchemes: 'Screen schemes (optional section)', notificationSchemes: 'Notification schemes (optional section)', fieldContexts: 'Custom field contexts (optional section)' });
const isOptional = (d: DatasetId): boolean => (OPTIONAL_DATASET_IDS as readonly string[]).includes(d);
export const NOT_JCMA_STATEMENT = 'This report is not equivalent to the Jira Cloud Migration Assistant (JCMA) checks: JCMA behaviour was not verified here. It compares two exported inventory files by name, cannot see failures inside Atlassian\'s migration, and is not a migration plan, a backup or a certification.';
export const MATCH_STATEMENT = 'Ids are per site and are never matched across sites. A name found on both sides is a candidate for a mapping, not an equivalent object; the same name can mean a different configuration.';

export interface Side { readonly payload: InventoryPayload; readonly lists: ExportLists; readonly documentHash: string; readonly exportedAtUtc: string }
type Attrs = { readonly t?: string; readonly c?: boolean; readonly s?: boolean; readonly p?: boolean };
interface Item { readonly id: string; readonly name: string; readonly norm: string; readonly a: Attrs }
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().slice(0, MAX_NAME);
const norm = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function project(ds: DatasetId, raw: readonly unknown[]): { items: Item[]; dropped: number } {
  const items: Item[] = []; let dropped = 0;
  for (const x of raw) {
    const o = x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null;
    if (!o || typeof o.i !== 'string' && typeof o.i !== 'number' || typeof o.n !== 'string') { dropped++; continue; }
    const name = clean(o.n), id = clean(String(o.i)); const nm = norm(name);
    if (id === '' || nm === '') { dropped++; continue; }
    const a: Attrs = ds === 'fields' ? { t: typeof o.t === 'string' ? clean(o.t) : undefined, c: typeof o.c === 'boolean' ? o.c : undefined }
      : ds === 'issueTypes' ? { s: typeof o.s === 'boolean' ? o.s : undefined, p: typeof o.p === 'boolean' ? o.p : undefined } : {};
    items.push({ id, name, norm: nm, a });
  }
  return { items, dropped };
}
interface SideDs { readonly state: string; readonly reason: string | null; readonly items: Item[] | null; readonly dropped: number }
const STATES = ['COMPLETE', 'PARTIAL', 'UNKNOWN'];
function sideOf(ds: DatasetId, s: Side): SideDs {
  const p = s.payload;
  if (isOptional(ds)) {
    const ext = (s.lists as unknown as { extended?: unknown }).extended; const sec = ext && typeof ext === 'object' && !Array.isArray(ext) ? (ext as Record<string, unknown>)[ds] : undefined;
    const o = sec && typeof sec === 'object' && !Array.isArray(sec) ? sec as Record<string, unknown> : null;
    if (!o || !Array.isArray(o.items)) return { state: 'UNKNOWN', reason: 'NOT_IN_DOCUMENT', items: null, dropped: 0 };
    const st = typeof o.state === 'string' && STATES.includes(o.state) ? o.state : 'UNKNOWN';
    if (o.items.length > MAX_LIST_ITEMS) return { state: st, reason: 'LIST_TOO_LARGE', items: null, dropped: 0 };
    const pr = project(ds, o.items); return { state: st, reason: null, items: pr.items, dropped: pr.dropped };
  }
  const state = ds === 'fields' ? p.fields.state : ds === 'trashedFields' ? p.trashedFields.state : ds === 'groupCatalogue' ? p.catalogs?.groupCatalogue.state ?? 'UNKNOWN' : ds === 'issueTypes' ? p.catalogs?.issueTypes.state ?? 'UNKNOWN' : p.catalogs?.schemes.state ?? 'UNKNOWN';
  const raw: readonly unknown[] | null = ds === 'fields' ? s.lists.fields : ds === 'trashedFields' ? s.lists.trashed : ds === 'groupCatalogue' ? s.lists.groupCatalogue : ds === 'issueTypes' ? s.lists.issueTypes : (p.catalogs?.schemes.items as readonly unknown[] | undefined) ?? null;
  if (raw === null || !Array.isArray(raw)) return { state, reason: 'LIST_NOT_IN_DOCUMENT', items: null, dropped: 0 };
  if (raw.length > MAX_LIST_ITEMS) return { state, reason: 'LIST_TOO_LARGE', items: null, dropped: 0 };
  const pr = project(ds, raw); return { state, reason: null, items: pr.items, dropped: pr.dropped };
}
const group = (items: readonly Item[]): Map<string, Item[]> => { const m = new Map<string, Item[]>(); for (const x of items) { const g = m.get(x.norm); if (g) g.push(x); else m.set(x.norm, [x]); } return m; };

export type Basis = 'NAME_EXACT' | 'NAME_NORMALISED';
export interface MatchRow { readonly name: string; readonly sourceId: string; readonly targetId: string; readonly targetName: string; readonly basis: Basis; readonly label: 'NOT_EQUIVALENT_UNTIL_MAPPED' }
export interface ConflictRow { readonly name: string; readonly sourceId: string; readonly targetId: string; readonly differs: readonly string[] }
export interface AmbiguousRow { readonly name: string; readonly sourceIds: readonly string[]; readonly targetIds: readonly string[] }
export interface OnlyRow { readonly name: string; readonly id: string }
export interface Cut<T> { readonly total: number; readonly items: readonly T[]; readonly truncated: boolean }
const cut = <T,>(a: readonly T[]): Cut<T> => ({ total: a.length, items: a.slice(0, PAGE), truncated: a.length > PAGE });
export interface DatasetReadiness {
  readonly dataset: DatasetId; readonly label: string; readonly state: 'COMPARED' | 'NOT_COMPARABLE'; readonly reason: string | null;
  readonly source: { readonly state: string; readonly count: number; readonly malformedItems: number }; readonly target: { readonly state: string; readonly count: number; readonly malformedItems: number };
  readonly matches: Cut<MatchRow>; readonly conflicts: Cut<ConflictRow>; readonly ambiguous: Cut<AmbiguousRow>; readonly onlyInSource: Cut<OnlyRow>; readonly onlyInTarget: Cut<OnlyRow>;
}
interface Full { readonly r: DatasetReadiness; readonly matches: MatchRow[]; readonly conflicts: ConflictRow[]; readonly ambiguous: AmbiguousRow[]; readonly onlyS: OnlyRow[]; readonly onlyT: OnlyRow[] }
const EMPTY: Cut<never> = { total: 0, items: [] as never[], truncated: false };

function compareDataset(ds: DatasetId, src: Side, tgt: Side): Full {
  const a = sideOf(ds, src), b = sideOf(ds, tgt);
  const meta = (x: SideDs) => ({ state: x.state, count: x.items?.length ?? 0, malformedItems: x.dropped });
  const why = a.reason ?? b.reason ?? (a.state !== 'COMPLETE' || b.state !== 'COMPLETE' ? 'SECTION_NOT_COMPLETE_ON_A_SIDE' : null);
  if (why !== null || a.items === null || b.items === null) return { r: { dataset: ds, label: LABEL[ds], state: 'NOT_COMPARABLE', reason: why ?? 'LIST_NOT_IN_DOCUMENT', source: meta(a), target: meta(b), matches: EMPTY, conflicts: EMPTY, ambiguous: EMPTY, onlyInSource: EMPTY, onlyInTarget: EMPTY }, matches: [], conflicts: [], ambiguous: [], onlyS: [], onlyT: [] };
  const ga = group(a.items), gb = group(b.items);
  const matches: MatchRow[] = [], conflicts: ConflictRow[] = [], ambiguous: AmbiguousRow[] = [], onlyS: OnlyRow[] = [], onlyT: OnlyRow[] = [];
  for (const [k, sa] of ga) {
    const sb = gb.get(k);
    if (!sb) { for (const x of sa) onlyS.push({ name: x.name, id: x.id }); continue; }
    if (sa.length > 1 || sb.length > 1) { ambiguous.push({ name: sa[0].name, sourceIds: sa.map((x) => x.id).sort(), targetIds: sb.map((x) => x.id).sort() }); continue; }
    const x = sa[0], y = sb[0]; const differs: string[] = [];
    if (ds === 'fields') { if (x.a.t !== undefined && y.a.t !== undefined && x.a.t !== y.a.t) differs.push('TYPE'); if (x.a.c !== undefined && y.a.c !== undefined && x.a.c !== y.a.c) differs.push('CUSTOM_VS_SYSTEM'); }
    if (ds === 'issueTypes') { if (x.a.s !== undefined && y.a.s !== undefined && x.a.s !== y.a.s) differs.push('SUBTASK'); }
    if (differs.length > 0) conflicts.push({ name: x.name, sourceId: x.id, targetId: y.id, differs });
    else matches.push({ name: x.name, sourceId: x.id, targetId: y.id, targetName: y.name, basis: x.name === y.name ? 'NAME_EXACT' : 'NAME_NORMALISED', label: 'NOT_EQUIVALENT_UNTIL_MAPPED' });
  }
  for (const [k, sb] of gb) if (!ga.has(k)) for (const y of sb) onlyT.push({ name: y.name, id: y.id });
  const byName = <T extends { name: string }>(l: T[]) => l.sort((p, q) => (p.name < q.name ? -1 : p.name > q.name ? 1 : 0));
  byName(matches); byName(conflicts); byName(ambiguous); byName(onlyS); byName(onlyT);
  return { r: { dataset: ds, label: LABEL[ds], state: 'COMPARED', reason: null, source: meta(a), target: meta(b), matches: cut(matches), conflicts: cut(conflicts), ambiguous: cut(ambiguous), onlyInSource: cut(onlyS), onlyInTarget: cut(onlyT) }, matches, conflicts, ambiguous, onlyS, onlyT };
}

export type ReadinessStatus = 'NOT_ASSESSABLE' | 'ATTENTION_NEEDED' | 'NO_GAPS_IN_COMPARED_DATASETS';
export interface Readiness {
  readonly schema: typeof READINESS_SCHEMA; readonly status: ReadinessStatus;
  readonly source: { readonly documentHash: string; readonly exportedAtUtc: string; readonly seq: number }; readonly target: { readonly documentHash: string; readonly exportedAtUtc: string; readonly seq: number };
  readonly datasets: readonly DatasetReadiness[];
  readonly totals: { readonly compared: number; readonly notComparable: number; readonly optionalNotComparable: number; readonly matches: number; readonly conflicts: number; readonly ambiguous: number; readonly onlyInSource: number; readonly onlyInTarget: number };
  readonly accounts: { readonly source: { readonly state: string; readonly total: number; readonly active: number; readonly inactive: number }; readonly target: { readonly state: string; readonly total: number; readonly active: number; readonly inactive: number }; readonly note: string };
  readonly unknown: ReadonlyArray<{ readonly dataset: string; readonly missing: string }>; readonly statement: string; readonly matchStatement: string; readonly readinessHash: string;
}
const num = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const acc = (x: Side) => { const a = x.payload.accounts; return { state: typeof a?.state === 'string' ? a.state : 'UNKNOWN', total: num(a?.total), active: num(a?.active), inactive: num(a?.inactive) }; };
const accountsOf = (a: Side, b: Side) => ({ source: acc(a), target: acc(b), note: 'Account COUNTS only, as stored. Accounts are never listed, matched or compared by identity; a count says nothing about who is in either site, which licence they hold or whether they exist in the target.' });
/** Always UNKNOWN: the inventory files never hold these, so no optional section can supply them. */
export const ALWAYS_UNKNOWN: ReadonlyArray<{ readonly dataset: string; readonly missing: string }> = Object.freeze([
  { dataset: 'Field options and the contents of field contexts', missing: 'not stored by any inventory collector (only context entries, when an optional section carries them)' },
  { dataset: 'Permission scheme contents (grants, roles)', missing: 'only scheme names and project counts are stored in an inventory; grants are in evidence runs, not in the export file' },
  { dataset: 'Project keys and project configuration', missing: 'not in the inventory export file' },
  { dataset: 'Users and group membership', missing: 'only account counts are stored; membership and per-user data are not' },
  { dataset: 'Issues, attachments, boards, filters, dashboards, automation, apps and their data', missing: 'never read by the inventory' },
]);
const COVERS: Readonly<Record<string, readonly DatasetId[]>> = { 'Workflows': ['workflows'], 'Workflow schemes': ['workflowSchemes'], 'Issue type schemes': ['issueTypeSchemes'], 'Screens and screen schemes': ['screens', 'screenSchemes'] };
function unknownOf(ds: readonly DatasetReadiness[]): Array<{ dataset: string; missing: string }> {
  const done = (id: DatasetId) => ds.find((d) => d.dataset === id)?.state === 'COMPARED';
  const keep = UNAVAILABLE_SOURCES.filter((u) => u.dataset !== 'Field contexts and options' && u.dataset !== 'Group membership').filter((u) => { const c = COVERS[u.dataset]; return !(c && c.every(done)); });
  return [...keep, ...ALWAYS_UNKNOWN].map((u) => ({ dataset: u.dataset, missing: u.missing }));
}
export type CompareRefusal = 'SOURCE_AND_TARGET_IDENTICAL';
export interface Computed { readonly readiness: Readiness; readonly full: readonly Full[] }
export function computeReadiness(source: Side, target: Side): Computed | { refused: CompareRefusal } {
  if (source.documentHash === target.documentHash) return { refused: 'SOURCE_AND_TARGET_IDENTICAL' };
  const full = DATASET_IDS.map((d) => compareDataset(d, source, target));
  const ds = full.map((f) => f.r); const sum = (f: (r: DatasetReadiness) => number) => ds.reduce((n, r) => n + f(r), 0);
  const core = ds.filter((r) => !isOptional(r.dataset));
  const totals = { compared: ds.filter((r) => r.state === 'COMPARED').length, notComparable: core.filter((r) => r.state !== 'COMPARED').length, optionalNotComparable: ds.filter((r) => isOptional(r.dataset) && r.state !== 'COMPARED').length, matches: sum((r) => r.matches.total), conflicts: sum((r) => r.conflicts.total), ambiguous: sum((r) => r.ambiguous.total), onlyInSource: sum((r) => r.onlyInSource.total), onlyInTarget: sum((r) => r.onlyInTarget.total) };
  const status: ReadinessStatus = totals.compared === 0 ? 'NOT_ASSESSABLE' : totals.conflicts + totals.ambiguous + totals.onlyInSource + totals.notComparable > 0 ? 'ATTENTION_NEEDED' : 'NO_GAPS_IN_COMPARED_DATASETS';
  const body = { schema: READINESS_SCHEMA, status, source: { documentHash: source.documentHash, exportedAtUtc: source.exportedAtUtc, seq: source.payload.seq }, target: { documentHash: target.documentHash, exportedAtUtc: target.exportedAtUtc, seq: target.payload.seq }, datasets: ds, totals, accounts: accountsOf(source, target), unknown: unknownOf(ds), statement: NOT_JCMA_STATEMENT, matchStatement: MATCH_STATEMENT };
  return { readiness: { ...body, readinessHash: contentHashOf(body) }, full };
}

// ---- B13 dry-run plan ----
export type PlanAction = 'CREATE_OR_MAP_IN_TARGET' | 'RESOLVE_CONFLICT' | 'DISAMBIGUATE';
export type Risk = 'LOW' | 'MEDIUM' | 'HIGH';
export interface PlanItem { readonly seq: number; readonly dataset: DatasetId; readonly action: PlanAction; readonly name: string; readonly sourceIds: readonly string[]; readonly targetIds: readonly string[]; readonly risk: Risk; readonly riskReason: string; readonly notHeldByInventory: string }
export interface MigrationPlan {
  readonly schema: typeof PLAN_SCHEMA; readonly mode: 'DRY_RUN'; readonly execution: 'NONE'; readonly writePort: 'ABSENT'; readonly status: 'PLANNED' | 'NOTHING_TO_PLAN' | 'NOT_ASSESSABLE';
  readonly basis: { readonly readinessHash: string }; readonly overallRisk: Risk | 'NONE'; readonly counts: Readonly<Record<PlanAction, number>>; readonly blastRadius: { readonly objects: number; readonly shown: number; readonly cap: number; readonly omitted: number };
  readonly items: readonly PlanItem[]; readonly notPlanned: readonly string[]; readonly rollback: string; readonly unknown: ReadonlyArray<{ readonly label: string; readonly detail: string }>; readonly statement: string; readonly planHash: string;
}
const NOT_HELD: Readonly<Record<DatasetId, string>> = Object.freeze({
  fields: 'Field contexts, options, screen placement and issue data are not in the file', trashedFields: 'Everything except id, name and trashed date', groupCatalogue: 'Group members and the roles and permissions that reference the group',
  issueTypes: 'Issue type scheme and workflow mappings, screens and issues of the type', schemes: 'Scheme contents (grants) and the projects using it',
  workflows: 'Transitions, rules, conditions, validators and post functions as configured', workflowSchemes: 'Which workflow each issue type uses and the projects using the scheme', issueTypeSchemes: 'Which projects use the scheme', screens: 'Screen tabs and the fields placed on them', screenSchemes: 'Which screen is used for which operation and the projects using it', notificationSchemes: 'Recipients and events', fieldContexts: 'Context scope (projects, issue types) and the options',
});
export const PLAN_ROLLBACK = 'No rollback is provided or verified by FirstTry. Objects created in the target site are removed (if Jira allows it) only by an administrator in Jira; a created object cannot be assumed to be removable or restorable. Export the target inventory before and after any change.';
const RANK: Readonly<Record<Risk, number>> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
function riskOf(ds: DatasetId, a: PlanAction, name: string, custom: boolean | null): [Risk, string] {
  if (a === 'RESOLVE_CONFLICT') return ['HIGH', 'The same name has a different type or kind on the two sites; mapping them would change data meaning.'];
  if (a === 'DISAMBIGUATE') return ['MEDIUM', 'More than one object carries this name on a side; a mapping cannot be chosen from names alone.'];
  if (ds === 'fields') return custom === false ? ['HIGH', `A system field ("${name}") cannot be created by an administrator; the target must already have it.`] : ['MEDIUM', 'A custom field is missing in the target; its contexts, options and screens are not in the file.'];
  if (isOptional(ds)) return ['MEDIUM', 'An object of this kind is missing in the target; its configuration is not in the file and cannot be reproduced from it.'];
  if (ds === 'schemes') return ['MEDIUM', 'A permission scheme is missing in the target; its grants are not in the file.'];
  if (ds === 'issueTypes') return ['LOW', 'An issue type is missing in the target; scheme and workflow mappings are not in the file.'];
  if (ds === 'trashedFields') return ['LOW', 'A trashed field exists only in the source; usually nothing needs to be created.'];
  return ['LOW', 'A group is missing in the target; membership is not in the file.'];
}
export function buildMigrationPlan(c: Computed): MigrationPlan {
  const items: Omit<PlanItem, 'seq'>[] = [];
  for (const f of c.full) {
    const ds = f.r.dataset;
    for (const x of f.conflicts) { const [risk, why] = riskOf(ds, 'RESOLVE_CONFLICT', x.name, null); items.push({ dataset: ds, action: 'RESOLVE_CONFLICT', name: x.name, sourceIds: [x.sourceId], targetIds: [x.targetId], risk, riskReason: `${why} Differs: ${x.differs.join(', ')}.`, notHeldByInventory: NOT_HELD[ds] }); }
    for (const x of f.ambiguous) { const [risk, why] = riskOf(ds, 'DISAMBIGUATE', x.name, null); items.push({ dataset: ds, action: 'DISAMBIGUATE', name: x.name, sourceIds: x.sourceIds, targetIds: x.targetIds, risk, riskReason: why, notHeldByInventory: NOT_HELD[ds] }); }
    for (const x of f.onlyS) { const [risk, why] = riskOf(ds, 'CREATE_OR_MAP_IN_TARGET', x.name, ds === 'fields' ? x.id.startsWith('customfield_') : null); items.push({ dataset: ds, action: 'CREATE_OR_MAP_IN_TARGET', name: x.name, sourceIds: [x.id], targetIds: [], risk, riskReason: why, notHeldByInventory: NOT_HELD[ds] }); }
  }
  items.sort((p, q) => RANK[q.risk] - RANK[p.risk] || (p.dataset < q.dataset ? -1 : p.dataset > q.dataset ? 1 : 0) || (p.name < q.name ? -1 : p.name > q.name ? 1 : 0) || (p.sourceIds[0] < q.sourceIds[0] ? -1 : 1));
  const counts = { CREATE_OR_MAP_IN_TARGET: 0, RESOLVE_CONFLICT: 0, DISAMBIGUATE: 0 } as Record<PlanAction, number>; for (const x of items) counts[x.action]++;
  const shown = items.slice(0, MAX_PLAN_ITEMS).map((x, i) => ({ seq: i + 1, ...x }));
  const overall: Risk | 'NONE' = items.length === 0 ? 'NONE' : items.reduce<Risk>((m, x) => (RANK[x.risk] > RANK[m] ? x.risk : m), 'LOW');
  const status: MigrationPlan['status'] = c.readiness.status === 'NOT_ASSESSABLE' ? 'NOT_ASSESSABLE' : items.length === 0 ? 'NOTHING_TO_PLAN' : 'PLANNED';
  const notPlanned = [`${c.readiness.totals.onlyInTarget} object(s) exist only in the target: no action is suggested.`, `${c.readiness.totals.notComparable} core and ${c.readiness.totals.optionalNotComparable} optional dataset(s) were not comparable and are not planned.`, 'Everything listed UNKNOWN in the readiness report is not planned.'];
  const body = { schema: PLAN_SCHEMA, mode: 'DRY_RUN' as const, execution: 'NONE' as const, writePort: 'ABSENT' as const, status, basis: { readinessHash: c.readiness.readinessHash }, overallRisk: overall, counts, blastRadius: { objects: items.length, shown: shown.length, cap: MAX_PLAN_ITEMS, omitted: items.length - shown.length }, itemsHash: contentHashOf(items), items: shown, notPlanned, rollback: PLAN_ROLLBACK, unknown: [...UNKNOWN_EVERYWHERE], statement: `${EXECUTION_STATEMENT} ${NOT_JCMA_STATEMENT}` };
  const { itemsHash: _h, ...pub } = body; void _h;
  return { ...pub, planHash: contentHashOf(body) };
}

// ---- B16 id remap ----
export type LookupVerdict = 'MAPPED' | 'AMBIGUOUS' | 'CONFLICT' | 'UNMAPPED' | 'UNKNOWN_ID' | 'NOT_COMPARABLE';
export interface Remap {
  readonly schema: typeof REMAP_SCHEMA; readonly basis: { readonly readinessHash: string };
  readonly datasets: ReadonlyArray<{ readonly dataset: DatasetId; readonly label: string; readonly state: 'COMPARED' | 'NOT_COMPARABLE'; readonly reason: string | null; readonly mapped: Cut<{ sourceId: string; targetId: string; name: string; basis: Basis }>; readonly unmapped: number; readonly ambiguous: number; readonly conflicts: number }>;
  readonly lookup: ReadonlyArray<{ readonly id: string; readonly verdict: LookupVerdict; readonly targetIds: readonly string[]; readonly name: string | null }> | null;
  readonly statement: string; readonly remapHash: string;
}
export function buildRemap(c: Computed, lookup: { dataset: DatasetId; ids: readonly string[] } | null): Remap {
  const datasets = c.full.map((f) => ({ dataset: f.r.dataset, label: f.r.label, state: f.r.state, reason: f.r.reason, mapped: cut(f.matches.map((m) => ({ sourceId: m.sourceId, targetId: m.targetId, name: m.name, basis: m.basis }))), unmapped: f.onlyS.length, ambiguous: f.ambiguous.length, conflicts: f.conflicts.length }));
  let res: Remap['lookup'] = null;
  if (lookup) {
    const f = c.full.find((x) => x.r.dataset === lookup.dataset)!;
    res = lookup.ids.map((id) => {
      if (f.r.state !== 'COMPARED') return { id, verdict: 'NOT_COMPARABLE' as const, targetIds: [], name: null };
      const m = f.matches.find((x) => x.sourceId === id); if (m) return { id, verdict: 'MAPPED' as const, targetIds: [m.targetId], name: m.name };
      const cf = f.conflicts.find((x) => x.sourceId === id); if (cf) return { id, verdict: 'CONFLICT' as const, targetIds: [cf.targetId], name: cf.name };
      const am = f.ambiguous.find((x) => x.sourceIds.includes(id)); if (am) return { id, verdict: 'AMBIGUOUS' as const, targetIds: am.targetIds, name: am.name };
      const o = f.onlyS.find((x) => x.id === id); return o ? { id, verdict: 'UNMAPPED' as const, targetIds: [], name: o.name } : { id, verdict: 'UNKNOWN_ID' as const, targetIds: [], name: null };
    });
  }
  const tableHash = contentHashOf(c.full.map((f) => [f.r.dataset, f.matches.map((m) => [m.sourceId, m.targetId])]));
  const body = { schema: REMAP_SCHEMA, basis: { readinessHash: c.readiness.readinessHash }, datasets, lookup: res, statement: `${MATCH_STATEMENT} The table is a candidate list: review it before using any target id, and never apply it to data automatically. Only one-to-one matches without a type conflict are listed.`, tableHash };
  const { tableHash: _t, ...pub } = body; void _t;
  return { ...pub, remapHash: tableHash };
}

// ---- display ----
const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
export function readinessDisplay(r: Readiness): ReviewDisplay {
  return { id: 'migrationreadiness', title: 'Migration readiness from two inventory files', statement: `${r.statement} ${r.matchStatement}`, sections: [
    { heading: `Status: ${r.status}. Source version ${r.source.seq} (${r.source.exportedAtUtc}), target version ${r.target.seq} (${r.target.exportedAtUtc})`, rows: r.datasets.map((d) => (d.state === 'COMPARED'
      ? row(d.conflicts.total + d.ambiguous.total + d.onlyInSource.total > 0 ? 'ATTENTION' : 'OBSERVED', `${d.label}: ${d.source.count} in source, ${d.target.count} in target`, `Name candidates ${d.matches.total}; only in source ${d.onlyInSource.total}; only in target ${d.onlyInTarget.total}; conflicts ${d.conflicts.total}; ambiguous ${d.ambiguous.total}.`)
      : row('UNKNOWN', `${d.label}: not comparable`, `${d.reason}. No statement is made.`))) },
    { heading: 'Account counts (not compared by identity)', rows: [row('OBSERVED', `Source ${r.accounts.source.total} (${r.accounts.source.active} active), target ${r.accounts.target.total} (${r.accounts.target.active} active)`, r.accounts.note)] },
    { heading: 'If the target file was taken AFTER a migration', rows: [row('ATTENTION', `Names in the source file that are not in the target file: ${r.totals.onlyInSource}`, 'This only shows which names are absent from the target file. It cannot show whether Atlassian\'s migration succeeded, or anything about data, permissions or configuration beyond names.')] },
    { heading: 'NOT covered (UNKNOWN: not in the files or not read)', rows: r.unknown.map((u) => row('UNKNOWN', u.dataset, `Missing source: ${u.missing}.`)) },
  ] };
}
export function planDisplay(p: MigrationPlan): ReviewDisplay {
  return { id: 'migrationplan', title: 'Migration dry-run plan (nothing is changed)', statement: p.statement, sections: [
    { heading: `Status ${p.status}; overall risk ${p.overallRisk}; ${p.blastRadius.objects} object(s), ${p.blastRadius.omitted} not shown`, rows: p.items.slice(0, 50).map((i) => row(i.risk === 'LOW' ? 'OBSERVED' : 'ATTENTION', `${i.action}: ${i.name} (${i.dataset})`, `${i.risk}: ${i.riskReason} Not in the file: ${i.notHeldByInventory}.`)) },
    { heading: 'Rollback', rows: [row('NOT_AVAILABLE', 'No rollback is provided', p.rollback)] },
    { heading: 'Not planned / unknown', rows: [...p.notPlanned.map((n) => row('UNKNOWN', 'Not planned', n)), ...p.unknown.map((u) => row('UNKNOWN', u.label, u.detail))] },
  ] };
}
export function remapDisplay(m: Remap): ReviewDisplay {
  return { id: 'migrationremap', title: 'Candidate id remap between two inventory files', statement: m.statement, sections: [
    { heading: 'Per dataset', rows: m.datasets.map((d) => (d.state === 'COMPARED' ? row('OBSERVED', `${d.label}: ${d.mapped.total} one-to-one candidate(s)`, `Unmapped ${d.unmapped}; ambiguous ${d.ambiguous}; conflicts ${d.conflicts}.`) : row('UNKNOWN', `${d.label}: not comparable`, `${d.reason}.`))) },
    ...(m.lookup ? [{ heading: 'Lookup', rows: m.lookup.map((l) => row(l.verdict === 'MAPPED' ? 'OBSERVED' : l.verdict === 'UNKNOWN_ID' || l.verdict === 'NOT_COMPARABLE' ? 'UNKNOWN' : 'ATTENTION', `${l.id}: ${l.verdict}`, l.targetIds.length ? `Target ${l.targetIds.join(', ')}.` : 'No target id.')) }] : []),
  ] };
}
