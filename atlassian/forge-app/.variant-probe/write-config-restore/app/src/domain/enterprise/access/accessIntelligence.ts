/**
 * Effective-access rows and lenses over the stored grant analysis (R77 AI-1). Pure; no Forge import. Input is the evaluated `ProjectAccess` list of ONE committed run (built by the shipped pure builders); output is a
 * deterministic, pageable list of rows, each naming the grant PATH. What the stored evidence cannot establish is a fixed disclosure list, never an absent row:
 * group membership, nested groups, issue-level security, app-based permissions and individual identities are not stored, so "access of a user" is answered only for groups the administrator names.
 */
import type { PermissionAccess, ProjectAccess } from '../grantAnalysis';
import { canonicalJson, sha256Hex } from '../canonical';

export type AccessPermission = 'BROWSE_PROJECTS' | 'ADMINISTER_PROJECTS';
export type HolderKind = 'ANYONE' | 'ANY_LOGGED_IN' | 'CUSTOMER_PORTAL_ONLY' | 'APPLICATION_ROLE' | 'GROUP_DIRECT' | 'GROUP_VIA_ROLE' | 'PROJECT_ROLE' | 'USER_GRANTS_COUNT' | 'ROLE_USERS_COUNT' | 'DYNAMIC_HOLDER';
/** YES: the grant covers whoever is in the named holder class. UNDETERMINED: a count or a class whose members are not stored; the row cannot say whether it covers the person asked about. */
export type Applies = 'YES' | 'UNDETERMINED';
export interface AccessRow { readonly projectKey: string; readonly projectName: string; readonly schemeName: string; readonly permission: AccessPermission; readonly holderKind: HolderKind; readonly holder: string | null; readonly count: number | null; readonly applies: Applies; readonly path: string }
export type Lens = 'PROJECT' | 'GROUP' | 'GROUPS';

export const PAGE_SIZE = 100;
export const MAX_GROUP_NAMES = 20;
export const MAX_GROUP_NAME_LENGTH = 255;
export const NOT_EVALUATED: ReadonlyArray<{ readonly layer: string; readonly reason: string }> = Object.freeze([
  { layer: 'Group membership', reason: 'Who is in a group is not read or stored. Access of an individual is therefore answered only for groups you name.' },
  { layer: 'Nested groups', reason: 'Groups inside groups are not resolved.' },
  { layer: 'Issue-level security', reason: 'Issue security schemes and levels are not read; an issue can be hidden from people who hold project access.' },
  { layer: 'App-based permissions and app access', reason: 'Permissions granted or limited by installed apps are not read.' },
  { layer: 'Application role membership', reason: 'Which people hold a product-access role is not read.' },
  { layer: 'Individual users', reason: 'Direct user grants and users in project roles are counted, never named; no account identity is stored.' },
  { layer: 'Dynamic holders', reason: 'Assignee, reporter, project lead and custom-field holders depend on each issue and are not resolved.' },
  { layer: 'Global permissions and organisation-level access', reason: 'Jira administration permissions and Atlassian organisation settings are not part of this view.' },
]);

const KIND_ORDER: Readonly<Record<HolderKind, number>> = { ANYONE: 0, ANY_LOGGED_IN: 1, CUSTOMER_PORTAL_ONLY: 2, APPLICATION_ROLE: 3, GROUP_DIRECT: 4, GROUP_VIA_ROLE: 5, PROJECT_ROLE: 6, USER_GRANTS_COUNT: 7, ROLE_USERS_COUNT: 8, DYNAMIC_HOLDER: 9 };
const PERM_ORDER: Readonly<Record<AccessPermission, number>> = { BROWSE_PROJECTS: 0, ADMINISTER_PROJECTS: 1 };
const permWord = (p: AccessPermission) => (p === 'BROWSE_PROJECTS' ? 'Browse projects' : 'Administer projects');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rowsOfPermission(p: ProjectAccess, permission: AccessPermission, a: PermissionAccess): AccessRow[] {
  const base = { projectKey: p.key, projectName: p.name, schemeName: p.schemeName, permission };
  const scheme = `permission scheme "${p.schemeName}"`;
  const out: AccessRow[] = [];
  const add = (holderKind: HolderKind, holder: string | null, count: number | null, applies: Applies, path: string) => out.push({ ...base, holderKind, holder, count, applies, path });
  if (a.anyone) add('ANYONE', null, null, 'YES', `${scheme} grants ${permWord(permission)} to anyone (including people who are not logged in)`);
  if (a.anyLoggedIn) add('ANY_LOGGED_IN', null, null, 'YES', `${scheme} grants ${permWord(permission)} to any logged-in user with product access`);
  if (a.customerPortalOnly) add('CUSTOMER_PORTAL_ONLY', null, null, 'UNDETERMINED', `${scheme} grants ${permWord(permission)} to portal-only customers; who they are is not stored`);
  for (const r of a.applicationRoles) add('APPLICATION_ROLE', r, null, 'UNDETERMINED', `${scheme} grants ${permWord(permission)} to application role "${r}"; its members are not stored`);
  for (const g of a.groups) {
    if (g.via === 'direct') add('GROUP_DIRECT', g.name, null, 'YES', `${scheme} grants ${permWord(permission)} directly to group "${g.name}"`);
    else add('GROUP_VIA_ROLE', g.name, null, 'YES', `${scheme} grants ${permWord(permission)} to project role "${g.via.replace(/^role:/, '')}"; group "${g.name}" is an actor of that role in project ${p.key}`);
  }
  for (const r of a.roles) add('PROJECT_ROLE', r, null, 'UNDETERMINED', `${scheme} grants ${permWord(permission)} to project role "${r}"`);
  if (a.directUserGrants > 0) add('USER_GRANTS_COUNT', null, a.directUserGrants, 'UNDETERMINED', `${scheme} grants ${permWord(permission)} to ${a.directUserGrants} individual user(s); they are counted, not named`);
  if (a.roleUserActors > 0) add('ROLE_USERS_COUNT', null, a.roleUserActors, 'UNDETERMINED', `${a.roleUserActors} individual user(s) are actors of the roles that hold ${permWord(permission)}; they are counted, not named`);
  for (const d of a.dynamicHolders) add('DYNAMIC_HOLDER', d, null, 'UNDETERMINED', `${scheme} grants ${permWord(permission)} to the dynamic holder "${d}"; it depends on each issue`);
  return out;
}

export function sortRows(rows: AccessRow[]): AccessRow[] {
  return rows.sort((x, y) => cmp(x.projectKey, y.projectKey) || PERM_ORDER[x.permission] - PERM_ORDER[y.permission] || KIND_ORDER[x.holderKind] - KIND_ORDER[y.holderKind] || cmp(x.holder ?? '', y.holder ?? '') || cmp(x.path, y.path));
}
export function rowsOfProject(p: ProjectAccess): AccessRow[] { return sortRows([...rowsOfPermission(p, 'BROWSE_PROJECTS', p.browse), ...rowsOfPermission(p, 'ADMINISTER_PROJECTS', p.administer)]); }
/** Stable hash of one project's access facts, used to say whether two collections hold identical access for the project. */
export const factsHashOf = (p: ProjectAccess): string => sha256Hex(canonicalJson(rowsOfProject(p).map((r) => [r.permission, r.holderKind, r.holder, r.count])));

export type LensQuery = { readonly lens: 'PROJECT'; readonly key: string } | { readonly lens: 'GROUP'; readonly names: readonly [string] } | { readonly lens: 'GROUPS'; readonly names: readonly string[] };
export interface LensResult { readonly rows: AccessRow[]; readonly matchedGroups: string[]; readonly unmatchedGroups: string[]; readonly projectFound: boolean }

const lower = (s: string) => s.toLocaleLowerCase('en-US');
export function lensRows(projects: readonly ProjectAccess[], q: LensQuery): LensResult {
  if (q.lens === 'PROJECT') {
    const p = projects.find((x) => x.key === q.key);
    return { rows: p ? rowsOfProject(p) : [], matchedGroups: [], unmatchedGroups: [], projectFound: !!p };
  }
  const want = new Map(q.names.map((n) => [lower(n), n]));
  const matched = new Set<string>(); const rows: AccessRow[] = [];
  for (const p of projects) for (const r of rowsOfProject(p)) {
    if (r.holderKind === 'GROUP_DIRECT' || r.holderKind === 'GROUP_VIA_ROLE') { if (r.holder !== null && want.has(lower(r.holder))) { rows.push(r); matched.add(lower(r.holder)); } continue; }
    // GROUPS lens: classes that cover every person (anyone, any logged-in) and classes that cannot be excluded (counts, roles, dynamic holders) are shown, because they may also apply to the person.
    if (q.lens === 'GROUPS') rows.push(r);
  }
  return { rows: sortRows(rows), matchedGroups: [...matched].sort(), unmatchedGroups: [...want.keys()].filter((k) => !matched.has(k)).map((k) => want.get(k)!).sort(), projectFound: true };
}

// ---- paging: an opaque cursor bound to the query AND the evidence (a changed run or query refuses the cursor) ----
export const cursorBinding = (q: LensQuery, runContentHash: string): string => sha256Hex(canonicalJson({ q, runContentHash })).slice(0, 16);
export const makeCursor = (binding: string, offset: number): string => `ac1.${binding}.${offset}`;
export function parseCursor(c: unknown, binding: string, total: number): { ok: true; offset: number } | { ok: false; code: string } {
  if (c === undefined || c === null) return { ok: true, offset: 0 };
  if (typeof c !== 'string' || !/^ac1\.[0-9a-f]{16}\.\d{1,9}$/.test(c)) return { ok: false, code: 'CURSOR_INVALID' };
  const [, b, o] = c.split('.');
  if (b !== binding) return { ok: false, code: 'CURSOR_STALE_OR_FOREIGN' };
  const offset = Number(o);
  if (offset > total || offset % PAGE_SIZE !== 0) return { ok: false, code: 'CURSOR_INVALID' };
  return { ok: true, offset };
}
export function pageOf<T>(rows: readonly T[], offset: number, binding: string): { items: T[]; nextCursor: string | null; total: number } {
  const items = rows.slice(offset, offset + PAGE_SIZE); const next = offset + PAGE_SIZE;
  return { items, nextCursor: next < rows.length ? makeCursor(binding, next) : null, total: rows.length };
}

export function validateGroupNames(v: unknown): { ok: true; names: string[] } | { ok: false; code: string } {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_GROUP_NAMES) return { ok: false, code: 'GROUP_NAMES_INVALID' };
  const out = new Set<string>();
  for (const n of v) {
    if (typeof n !== 'string') return { ok: false, code: 'GROUP_NAMES_INVALID' };
    const t = n.trim();
    if (t.length === 0 || t.length > MAX_GROUP_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(t)) return { ok: false, code: 'GROUP_NAMES_INVALID' };
    out.add(t);
  }
  return { ok: true, names: [...out].sort(cmp) };
}

export function rowsToText(title: string, lines: readonly string[], rows: readonly AccessRow[]): string {
  return [title, ...lines, '', ...rows.map((r) => `${r.projectKey}\t${permWord(r.permission)}\t${r.applies === 'YES' ? 'applies' : 'undetermined'}\t${r.path}`)].join('\n') + '\n';
}
