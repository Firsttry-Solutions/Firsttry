/**
 * Configuration inventory (R68 objective 4000, slices 2-5; XP01/XP02/XP05/XP06): PURE normalisation, hygiene candidates, snapshot payload, validation and semantic diff.
 *
 * What this models and what it does NOT claim:
 *  - Every figure is OBSERVED (read from Jira or from a committed run) or UNKNOWN. A candidate is a lead for an administrator to check, never proof: "no screen observed" is not "unused",
 *    "same name" is not "duplicate", an inactive ACCOUNT STATE is not inactivity of use (no last-activity data is read), a group never seen in a scheme grant may be used elsewhere.
 *  - No personal data: accounts are counted by type and active state only; no account identifier, name or e-mail is read into a snapshot.
 *  - A snapshot is a versioned record that REFERENCES its field and trashed-field lists, which are stored as chunks in the existing sharded-evidence format (same packer, 192 KiB chunks, chunk hashes, dataset hash), so the list size is not limited by one record. The chunks carry the raw-evidence TTL (90 days): after it the record and its hashes remain but the lists are RAW_EXPIRED and a diff against that version is NOT_COMPARABLE.
 *  - The diff compares like with like: a section that is not COMPLETE on either side is NOT_COMPARABLE (the same principle as the drift engine), never an empty change list.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { ChunkRef } from '../shardedEvidence';
import { containsDirectIdentifier } from '../actorRef';

export type SectionState = 'COMPLETE' | 'PARTIAL' | 'UNKNOWN';
export const INVENTORY_SCHEMA = 'ft.inventory@1' as const;
export const MAX_FIELD_PAGES = 600;
export const FIELD_TIME_BUDGET_MS = 15_000;
/** Pages per invocation (a step): fixed so that a repeated step reads the SAME pages and writes byte-identical chunks (an equal replay); the time budget only cuts earlier on a slow Jira. */
export const PAGES_PER_STEP = 40;
export const FIELD_PAGE_SIZE = 50;
export const MAX_GROUPS_STORED = 300;

export interface FieldEntry { readonly i: string; readonly n: string; readonly t: string; readonly c: boolean; readonly s: number | null; readonly x: number | null; readonly u: 'TRACKED' | 'NO_INFORMATION' | 'UNKNOWN'; readonly d: string | null; readonly r: boolean }
export interface AccountSection { readonly state: SectionState; readonly total: number; readonly active: number; readonly inactive: number; readonly byType: { readonly [t: string]: number } }
export interface InventoryPayload {
  readonly event: 'INVENTORY_SNAPSHOT'; readonly schema: typeof INVENTORY_SCHEMA; readonly seq: number; readonly source: { readonly runId: string | null; readonly runContentHash: string | null };
  readonly accounts: AccountSection;
  readonly groups: { readonly state: SectionState; readonly basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS'; readonly names: readonly string[]; readonly totalObserved: number };
  readonly fields: { readonly state: SectionState; readonly reason: string | null; readonly readCount: number; readonly dataset: DatasetRef | null };
  readonly trashedFields: { readonly state: SectionState; readonly reason: string | null; readonly readCount: number; readonly dataset: DatasetRef | null };
  /** Optional: absent in a version taken before the catalogues existed (those sections then read as UNKNOWN). */
  readonly catalogs?: CatalogSections;
}
export interface GroupEntry { readonly i: string; readonly n: string }
export interface IssueTypeEntry { readonly i: string; readonly n: string; readonly s: boolean; readonly h: number | null; readonly p: boolean }
export interface SchemeEntry { readonly i: string; readonly n: string; readonly p: number }
export interface ListSection { readonly state: SectionState; readonly reason: string | null; readonly readCount: number; readonly dataset: DatasetRef | null }
/** R68 batch: catalogues beyond fields, read on current scopes (read:jira-user: /group/bulk; read:jira-work: /issuetype) plus the permission schemes seen in the newest deep run. */
export interface CatalogSections { readonly groupCatalogue: ListSection; readonly issueTypes: ListSection; readonly schemes: { readonly state: SectionState; readonly reason: string | null; readonly items: readonly SchemeEntry[] } }
export const MAX_SCHEMES_STORED = 500;
/**
 * Feasibility of user activity and licence data on the CURRENT scopes (XP08/XP09), from the collection source and the harness, not from assumption. AVAILABLE = read and used; NOT_COLLECTED = the API
 * exists with current scopes but the app does not read it (cost or privacy), with the reason; UNKNOWN = the source is not available with current scopes, with the exact missing source.
 */
export const ACCOUNT_DATA_SOURCES: ReadonlyArray<{ readonly datum: string; readonly state: 'AVAILABLE' | 'NOT_COLLECTED' | 'UNKNOWN'; readonly note: string }> = Object.freeze([
  { datum: 'Account type (atlassian, customer, app)', state: 'AVAILABLE', note: 'GET /rest/api/3/users/search (read:jira-user), counted, never stored per person' },
  { datum: 'Account state (active or inactive)', state: 'AVAILABLE', note: 'same call; this is the account state, not usage' },
  { datum: 'Display name and e-mail', state: 'NOT_COLLECTED', note: 'returned by the API (e-mail subject to the account privacy setting) but deliberately never read into storage' },
  { datum: 'Groups of one user', state: 'NOT_COLLECTED', note: 'GET /rest/api/3/user/groups (read:jira-user) costs one call and 2 points per user: not collected for the whole site; a bounded sample is possible and is not built' },
  { datum: 'Last activity or last login', state: 'UNKNOWN', note: 'not in the Jira users API; the Atlassian Admin organization API (last-active dates) needs an organization API key and egress, neither granted' },
  { datum: 'Product access and licence seat counts', state: 'UNKNOWN', note: 'GET /rest/api/3/applicationrole and /license/approximateLicenseCount need manage:jira-configuration (not granted); counts are also cached up to 7 days' },
]);
/** What this inventory CANNOT read with the current scopes, each with the exact missing source (never shown as empty). */
export const UNAVAILABLE_SOURCES: ReadonlyArray<{ readonly dataset: string; readonly missing: string }> = Object.freeze([
  { dataset: 'Workflows', missing: 'GET /rest/api/3/workflows/search needs manage:jira-configuration (not granted)' },
  { dataset: 'Workflow schemes', missing: 'GET /rest/api/3/workflowscheme needs manage:jira-configuration (not granted)' },
  { dataset: 'Issue type schemes', missing: 'GET /rest/api/3/issuetypescheme needs manage:jira-configuration (not granted)' },
  { dataset: 'Screens and screen schemes', missing: 'GET /rest/api/3/screens and /screenscheme need manage:jira-project or manage:jira-configuration (not granted)' },
  { dataset: 'Field contexts and options', missing: 'GET /rest/api/3/field/{id}/context needs manage:jira-configuration (not granted)' },
  { dataset: 'Group membership', missing: 'GET /rest/api/3/group/member needs manage:jira-configuration (not granted); per-user /user/groups costs one call per user' },
  { dataset: 'Licence seat counts', missing: 'GET /rest/api/3/license/approximateLicenseCount needs manage:jira-configuration (not granted)' },
  { dataset: 'User last activity', missing: 'not in the Jira users API; the Atlassian Admin organization API needs an organization key and egress (not granted)' },
]);
export interface DatasetRef { readonly datasetId: string; readonly datasetHash: string; readonly chunks: readonly ChunkRef[] }
export interface TrashedEntry { readonly i: string; readonly n: string; readonly d: string | null }
/** A snapshot with its lists loaded and verified; `items === null` means the chunks are no longer there (RAW_EXPIRED) or failed verification. */
export interface LoadedInventory { readonly payload: InventoryPayload; readonly fields: readonly FieldEntry[] | null; readonly trashed: readonly TrashedEntry[] | null; readonly groupCatalogue?: readonly GroupEntry[] | null; readonly issueTypes?: readonly IssueTypeEntry[] | null; readonly listsState: 'LOADED' | 'RAW_EXPIRED' | 'INTEGRITY_FAILED' }
/** One dataset id per REQUEST and kind (not per sequence): a resumed read keeps writing to the same dataset whichever invocation continues it. */
export const datasetIdFor = (requestHash: string, kind: 'fields' | 'trashedFields' | 'groupCatalogue' | 'issueTypes'): string => `ds_${sha256Hex(`ft-inventory-dataset:v2\n${requestHash}\n${kind}`).slice(0, 32)}`;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const DATE = /^\d{4}-\d{2}-\d{2}/;

/** Normalises one /rest/api/3/field/search value. Returns null for an entry without a usable id (counted by the caller as unreadable, never invented). */
export function normaliseField(raw: unknown): FieldEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; name?: unknown; schema?: { type?: unknown; custom?: unknown } | null; isLocked?: unknown; screensCount?: unknown; contextsCount?: unknown; lastUsed?: { type?: unknown; value?: unknown } | null };
  const id = typeof o.id === 'string' ? o.id : ''; if (!/^[A-Za-z0-9_.-]{1,100}$/.test(id)) return null;
  if (containsDirectIdentifier(str(o.name, 120))) return null;   // a name that looks like an account id or e-mail is never stored: the entry counts as unreadable (the section is PARTIAL)
  const lu = o.lastUsed && typeof o.lastUsed === 'object' ? o.lastUsed : null;
  const u: FieldEntry['u'] = lu === null ? 'UNKNOWN' : lu.type === 'TRACKED' ? 'TRACKED' : lu.type === 'NO_INFORMATION' ? 'NO_INFORMATION' : 'UNKNOWN';
  const d = u === 'TRACKED' && typeof lu?.value === 'string' && DATE.test(lu.value) ? lu.value.slice(0, 10) : null;
  return { i: id, n: str(o.name, 120), t: str(o.schema?.type, 40) || 'unknown', c: id.startsWith('customfield_') || o.schema?.custom !== undefined && o.schema?.custom !== null, s: num(o.screensCount), x: num(o.contextsCount), u, d, r: o.isLocked === true };
}
export function normaliseTrashed(raw: unknown): { i: string; n: string; d: string | null } | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; name?: unknown; trashedDate?: unknown };
  const id = typeof o.id === 'string' ? o.id : ''; if (!/^[A-Za-z0-9_.-]{1,100}$/.test(id)) return null;
  if (containsDirectIdentifier(str(o.name, 120))) return null;
  return { i: id, n: str(o.name, 120), d: typeof o.trashedDate === 'string' && DATE.test(o.trashedDate) ? o.trashedDate.slice(0, 10) : null };
}

export function normaliseGroup(raw: unknown): GroupEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { groupId?: unknown; name?: unknown };
  const name = str(o.name, 120); const id = typeof o.groupId === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(o.groupId) ? o.groupId : '';
  if (name === '' || id === '' || containsDirectIdentifier(name)) return null;   // a group without an id cannot be matched later; an identifier-shaped name is never stored
  return { i: id, n: name };
}
export function normaliseIssueType(raw: unknown): IssueTypeEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; name?: unknown; subtask?: unknown; hierarchyLevel?: unknown; scope?: unknown };
  const id = typeof o.id === 'string' ? o.id : typeof o.id === 'number' ? String(o.id) : ''; if (!/^[0-9]{1,20}$/.test(id)) return null;
  const name = str(o.name, 120); if (name === '' || containsDirectIdentifier(name)) return null;
  return { i: id, n: name, s: o.subtask === true, h: Number.isSafeInteger(o.hierarchyLevel) ? (o.hierarchyLevel as number) : null, p: !!o.scope && typeof o.scope === 'object' };
}
export interface CatalogCandidates {
  readonly groupsNotInGrants: ReadonlyArray<{ readonly id: string; readonly name: string; readonly label: 'OBSERVED_IN_CATALOGUE_NOT_IN_PERMISSION_GRANTS'; readonly membership: 'UNKNOWN'; readonly useElsewhere: 'UNKNOWN' }> | null;
  readonly duplicateIssueTypes: ReadonlyArray<{ readonly name: string; readonly ids: readonly string[]; readonly label: 'OBSERVED_SAME_NAME' }>;
  readonly statement: string;
}
export const CATALOG_STATEMENT = 'A group not seen in a permission-scheme grant may still have members and be used in workflows, filters, notifications or apps; membership is not read. Issue types with the same name may be intended (project-scoped types). These are leads to check, not findings.';
export function catalogCandidates(groups: readonly GroupEntry[] | null, observedGrantGroups: readonly string[] | null, issueTypes: readonly IssueTypeEntry[] | null): CatalogCandidates {
  const seen = observedGrantGroups === null ? null : new Set(observedGrantGroups.map((g) => g.toLowerCase()));
  const notIn = groups === null || seen === null ? null : groups.filter((g) => !seen.has(g.n.toLowerCase())).map((g) => ({ id: g.i, name: g.n, label: 'OBSERVED_IN_CATALOGUE_NOT_IN_PERMISSION_GRANTS' as const, membership: 'UNKNOWN' as const, useElsewhere: 'UNKNOWN' as const })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const by = new Map<string, IssueTypeEntry[]>(); for (const t of issueTypes ?? []) { const k = normName(t.n); if (k !== '') by.set(k, [...(by.get(k) ?? []), t]); }
  const dup = [...by.values()].filter((g) => g.length > 1).map((g) => ({ name: g[0].n, ids: g.map((t) => t.i).sort(), label: 'OBSERVED_SAME_NAME' as const })).sort((a, b) => (a.name < b.name ? -1 : 1));
  return { groupsNotInGrants: notIn, duplicateIssueTypes: dup, statement: CATALOG_STATEMENT };
}

const normName = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export interface FieldCandidates {
  readonly duplicateNameCandidates: ReadonlyArray<{ readonly name: string; readonly fieldIds: readonly string[]; readonly label: 'OBSERVED_SAME_NAME_AND_TYPE' }>;
  readonly noScreenCandidates: ReadonlyArray<{ readonly id: string; readonly name: string; readonly label: 'OBSERVED_ON_NO_SCREEN'; readonly lastUsed: 'TRACKED' | 'NO_INFORMATION' | 'UNKNOWN'; readonly lastUsedDate: string | null; readonly usageElsewhere: 'UNKNOWN' }>;
  readonly usageUnknown: number; readonly statement: string;
}
export const CANDIDATE_STATEMENT = 'Candidates are leads to check, not findings. "On no screen" does not show a field is unused (automation, filters, apps, boards and issues are not read); "same name and type" does not show two fields are redundant. Anything not observed is UNKNOWN.';
const DAY = 86_400_000;
/** Custom, unlocked fields only. A field with tracked last use within `recentDays` is never a no-screen candidate. */
export function fieldCandidates(fields: readonly FieldEntry[], nowMs: number, recentDays = 365): FieldCandidates {
  const custom = fields.filter((f) => f.c);
  const by = new Map<string, FieldEntry[]>();
  for (const f of custom) { const k = `${normName(f.n)}|${f.t}`; if (normName(f.n) === '') continue; by.set(k, [...(by.get(k) ?? []), f]); }
  const dup = [...by.values()].filter((g) => g.length > 1).map((g) => ({ name: g[0].n, fieldIds: g.map((f) => f.i).sort(), label: 'OBSERVED_SAME_NAME_AND_TYPE' as const })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const recent = (f: FieldEntry) => f.u === 'TRACKED' && f.d !== null && nowMs - Date.parse(f.d) < recentDays * DAY;
  const none = custom.filter((f) => !f.r && f.s === 0 && !recent(f)).map((f) => ({ id: f.i, name: f.n, label: 'OBSERVED_ON_NO_SCREEN' as const, lastUsed: f.u, lastUsedDate: f.d, usageElsewhere: 'UNKNOWN' as const })).sort((a, b) => (a.id < b.id ? -1 : 1));
  return { duplicateNameCandidates: dup, noScreenCandidates: none, usageUnknown: custom.filter((f) => f.s === null).length, statement: CANDIDATE_STATEMENT };
}

const listSection = (x: { complete: boolean; reason: string | null; unreadable: number; readCount: number; dataset: DatasetRef | null } | null, missing: string): ListSection =>
  (x === null ? { state: 'UNKNOWN', reason: missing, readCount: 0, dataset: null } : { state: x.complete && x.unreadable === 0 ? 'COMPLETE' : 'PARTIAL', reason: x.unreadable > 0 && x.complete ? 'UNREADABLE_ENTRIES' : x.reason, readCount: x.readCount, dataset: x.dataset });
function catalogSections(c: NonNullable<Parameters<typeof buildInventoryPayload>[0]['catalogs']>): CatalogSections {
  const sch = c.schemes;
  const items = sch ? [...sch.items].sort((a, b) => (a.i < b.i ? -1 : 1)).slice(0, MAX_SCHEMES_STORED) : [];
  return { groupCatalogue: listSection(c.groups, 'GROUPS_NOT_READ'), issueTypes: listSection(c.issueTypes, 'ISSUE_TYPES_NOT_READ'),
    schemes: sch === null ? { state: 'UNKNOWN', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS', items: [] } : { state: sch.complete && sch.items.length <= MAX_SCHEMES_STORED ? 'COMPLETE' : 'PARTIAL', reason: sch.items.length > MAX_SCHEMES_STORED ? 'RECORD_BUDGET' : sch.reason, items } };
}

/** Builds the payload from lists that are ALREADY packed into datasets. The section is COMPLETE only when the read finished and every entry was readable. */
export function buildInventoryPayload(i: {
  seq: number; runId: string | null; runContentHash: string | null; accounts: AccountSection | null; groupNames: readonly string[] | null;
  catalogs?: { groups: { complete: boolean; reason: string | null; unreadable: number; readCount: number; dataset: DatasetRef | null } | null; issueTypes: { complete: boolean; reason: string | null; unreadable: number; readCount: number; dataset: DatasetRef | null } | null; schemes: { complete: boolean; reason: string | null; items: readonly SchemeEntry[] } | null };
  fields: { complete: boolean; reason: string | null; unreadable: number; readCount: number; dataset: DatasetRef | null } | null; trashed: { complete: boolean; reason: string | null; readCount: number; dataset: DatasetRef | null } | null;
}): InventoryPayload {
  const groups = [...new Set(i.groupNames ?? [])].sort();
  return {
    event: 'INVENTORY_SNAPSHOT', schema: INVENTORY_SCHEMA, seq: i.seq, source: { runId: i.runId, runContentHash: i.runContentHash },
    accounts: i.accounts ?? { state: 'UNKNOWN', total: 0, active: 0, inactive: 0, byType: {} },
    groups: { state: i.groupNames === null ? 'UNKNOWN' : 'PARTIAL', basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', names: groups.slice(0, MAX_GROUPS_STORED), totalObserved: groups.length },
    fields: { state: i.fields === null ? 'UNKNOWN' : i.fields.complete && i.fields.unreadable === 0 ? 'COMPLETE' : 'PARTIAL', reason: i.fields === null ? 'FIELDS_NOT_READ' : i.fields.unreadable > 0 && i.fields.complete ? 'UNREADABLE_ENTRIES' : i.fields.reason, readCount: i.fields?.readCount ?? 0, dataset: i.fields?.dataset ?? null },
    ...(i.catalogs ? { catalogs: catalogSections(i.catalogs) } : {}),
    trashedFields: { state: i.trashed === null ? 'UNKNOWN' : i.trashed.complete ? 'COMPLETE' : 'PARTIAL', reason: i.trashed === null ? 'TRASHED_NOT_READ' : i.trashed.reason, readCount: i.trashed?.readCount ?? 0, dataset: i.trashed?.dataset ?? null },
  };
}

export function validateInventoryPayload(p: unknown): p is InventoryPayload {
  const o = p as InventoryPayload | null;
  return !!o && typeof o === 'object' && o.event === 'INVENTORY_SNAPSHOT' && o.schema === INVENTORY_SCHEMA && Number.isInteger(o.seq) && o.seq >= 1 && !!o.accounts && !!o.groups && Array.isArray(o.groups.names)
    && !!o.fields && Number.isInteger(o.fields.readCount) && (o.fields.dataset === null || Array.isArray(o.fields.dataset.chunks)) && !!o.trashedFields && Number.isInteger(o.trashedFields.readCount) && (o.trashedFields.dataset === null || Array.isArray(o.trashedFields.dataset.chunks));
}

export type SectionDiff<T> = { status: 'COMPARED'; added: T[]; removed: T[]; changed: Array<{ id: string; changes: string[] }> } | { status: 'NOT_COMPARABLE'; reason: string };
export interface InventoryDiff { readonly fromSeq: number; readonly toSeq: number; readonly accounts: { status: 'COMPARED'; delta: { total: number; active: number; inactive: number } } | { status: 'NOT_COMPARABLE'; reason: string }; readonly groups: SectionDiff<string>; readonly fields: SectionDiff<{ id: string; name: string }>; readonly trashedFields: SectionDiff<{ id: string; name: string }>; readonly groupCatalogue: SectionDiff<{ id: string; name: string }>; readonly issueTypes: SectionDiff<{ id: string; name: string }>; readonly schemes: SectionDiff<{ id: string; name: string }>; readonly diffHash: string; readonly statement: string }
export const DIFF_STATEMENT = 'Differences are between two observed inventories. A section that was not complete on both sides is NOT_COMPARABLE; no change is inferred from missing data, and who changed anything is not known.';

function listDiff<T extends { id: string; name: string; sig: string }>(a: T[], b: T[], aOk: boolean, bOk: boolean, label: string, attrs: readonly string[]): SectionDiff<{ id: string; name: string }> {
  if (!aOk || !bOk) return { status: 'NOT_COMPARABLE', reason: `${label}_NOT_COMPLETE_ON_${!aOk && !bOk ? 'BOTH_SIDES' : !aOk ? 'FROM_SIDE' : 'TO_SIDE'}` };
  const am = new Map(a.map((x) => [x.id, x])), bm = new Map(b.map((x) => [x.id, x]));
  const added = [...bm.values()].filter((x) => !am.has(x.id)).map((x) => ({ id: x.id, name: x.name })).sort((p, q) => (p.id < q.id ? -1 : 1));
  const removed = [...am.values()].filter((x) => !bm.has(x.id)).map((x) => ({ id: x.id, name: x.name })).sort((p, q) => (p.id < q.id ? -1 : 1));
  const changed: Array<{ id: string; changes: string[] }> = [];
  for (const [id, x] of am) { const y = bm.get(id); if (y && x.sig !== y.sig) changed.push({ id, changes: describeChange(x.sig, y.sig, attrs) }); }
  return { status: 'COMPARED', added, removed, changed: changed.sort((p, q) => (p.id < q.id ? -1 : 1)) };
}
/** Attribute names per section: a changed issue type hierarchy level or scheme project count is named as such (it was once reported under another section's attribute name). */
const FIELD_ATTRS = ['name', 'type', 'screens', 'contexts', 'locked'] as const, TRASHED_ATTRS = ['name', '', '', '', '', 'trashedDate'] as const, TYPE_ATTRS = ['name', '', '', '', 'subtask', 'hierarchyLevel'] as const, SCHEME_ATTRS = ['name', 'projectCount'] as const, GROUP_ATTRS = ['name'] as const;
const describeChange = (x: string, y: string, names: readonly string[]): string[] => { const xs = x.split('|'), ys = y.split('|'); return xs.map((v, k) => (v !== ys[k] ? names[k] || `attr${k}` : '')).filter(Boolean); };

export function diffInventory(fromL: LoadedInventory, toL: LoadedInventory): InventoryDiff {
  const from = fromL.payload, to = toL.payload;
  const fe = (f: FieldEntry) => ({ id: f.i, name: f.n, sig: [f.n, f.t, f.s, f.x, f.r].join('|') });
  const te = (f: { i: string; n: string; d: string | null }) => ({ id: f.i, name: f.n, sig: [f.n, '', '', '', '', f.d].join('|') });
  const accOk = from.accounts.state === 'COMPLETE' && to.accounts.state === 'COMPLETE';
  const accounts: InventoryDiff['accounts'] = accOk ? { status: 'COMPARED', delta: { total: to.accounts.total - from.accounts.total, active: to.accounts.active - from.accounts.active, inactive: to.accounts.inactive - from.accounts.inactive } } : { status: 'NOT_COMPARABLE', reason: 'ACCOUNTS_NOT_COMPLETE_ON_A_SIDE' };
  const groups: SectionDiff<string> = from.groups.state === 'UNKNOWN' || to.groups.state === 'UNKNOWN' || from.groups.totalObserved > from.groups.names.length || to.groups.totalObserved > to.groups.names.length ? { status: 'NOT_COMPARABLE', reason: 'GROUPS_NOT_COMPLETE_ON_A_SIDE' }
    : { status: 'COMPARED', added: to.groups.names.filter((g) => !from.groups.names.includes(g)), removed: from.groups.names.filter((g) => !to.groups.names.includes(g)), changed: [] };
  const fields = listDiff((fromL.fields ?? []).map(fe), (toL.fields ?? []).map(fe), from.fields.state === 'COMPLETE' && fromL.fields !== null, to.fields.state === 'COMPLETE' && toL.fields !== null, 'FIELDS', FIELD_ATTRS);
  const trashedFields = listDiff((fromL.trashed ?? []).map(te), (toL.trashed ?? []).map(te), from.trashedFields.state === 'COMPLETE' && fromL.trashed !== null, to.trashedFields.state === 'COMPLETE' && toL.trashed !== null, 'TRASHED', TRASHED_ATTRS);
  const ge = (g: GroupEntry) => ({ id: g.i, name: g.n, sig: g.n }), ie = (t: IssueTypeEntry) => ({ id: t.i, name: t.n, sig: [t.n, '', '', '', t.s, t.h].join('|') }), se = (x: SchemeEntry) => ({ id: x.i, name: x.n, sig: [x.n, x.p].join('|') });
  const fc = from.catalogs, tc = to.catalogs;
  const groupCatalogue = listDiff((fromL.groupCatalogue ?? []).map(ge), (toL.groupCatalogue ?? []).map(ge), fc?.groupCatalogue.state === 'COMPLETE' && !!fromL.groupCatalogue, tc?.groupCatalogue.state === 'COMPLETE' && !!toL.groupCatalogue, 'GROUP_CATALOGUE', GROUP_ATTRS);
  const issueTypes = listDiff((fromL.issueTypes ?? []).map(ie), (toL.issueTypes ?? []).map(ie), fc?.issueTypes.state === 'COMPLETE' && !!fromL.issueTypes, tc?.issueTypes.state === 'COMPLETE' && !!toL.issueTypes, 'ISSUE_TYPES', TYPE_ATTRS);
  const schemes = listDiff((fc?.schemes.items ?? []).map(se), (tc?.schemes.items ?? []).map(se), fc?.schemes.state === 'COMPLETE', tc?.schemes.state === 'COMPLETE', 'SCHEMES', SCHEME_ATTRS);
  const body = { fromSeq: from.seq, toSeq: to.seq, accounts, groups, fields, trashedFields, groupCatalogue, issueTypes, schemes };
  return { ...body, diffHash: sha256Hex(canonicalJson(body)), statement: DIFF_STATEMENT };
}
