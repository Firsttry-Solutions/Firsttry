/**
 * Effective access of ONE person and issue-level security overview (R77 EFFCOV-DEEPER; group membership, individual access, issue-level security). Pure; no Forge import.
 *
 * What it does: joins (a) the groups of one person, read live and never stored, with (b) the grant paths of the newest stored deep collection, and (c) per-project issue security levels read live.
 * What it never does: it does not say that a person has no access. A person is shown as GRANTED only through a grant path that names a group of that person (or anyone / any logged-in user);
 * everything else is NOT_ESTABLISHED or NO_GRANT_FOUND, and the layers that are still not read (nested groups, app permissions, issue-level security MEMBERS, individual-user grants) are always listed.
 * The account identifier is used for one read and is never stored, logged or echoed; only a short hash reference is returned.
 */
import { NOT_EVALUATED, rowsOfProject, type AccessPermission } from './accessIntelligence';
import type { ProjectAccess } from '../grantAnalysis';
import { sha256Hex } from '../canonical';

export const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
export const MAX_PERSON_PROJECT_ROWS = 300;
export const MAX_GROUPS_OF_PERSON = 500;
export const MAX_SECURITY_PROJECTS = 25;
export const MAX_LEVEL_NAMES = 10;
export const MAX_NAME = 120;

export type GroupsRead =
  | { readonly state: 'COMPLETE'; readonly groups: readonly string[] }
  | { readonly state: 'NOT_PERMITTED' | 'PERSON_NOT_FOUND' | 'RATE_LIMITED' | 'UNREADABLE'; readonly retryAfterSeconds?: number };

/** Interprets the response of the groups-of-a-person read. Any shape that is not exactly the documented one is UNREADABLE, never an empty group list. */
export function interpretGroups(status: number, body: unknown, retryAfter: string | null): GroupsRead {
  if (status === 401 || status === 403) return { state: 'NOT_PERMITTED' };
  if (status === 404) return { state: 'PERSON_NOT_FOUND' };
  if (status === 429) { const n = Number(retryAfter); return { state: 'RATE_LIMITED', ...(Number.isFinite(n) && n > 0 ? { retryAfterSeconds: Math.min(Math.ceil(n), 3600) } : {}) }; }
  if (status !== 200 || !Array.isArray(body) || body.length > MAX_GROUPS_OF_PERSON) return { state: 'UNREADABLE' };
  const names: string[] = [];
  for (const g of body) { const n = g && typeof g === 'object' ? (g as { name?: unknown }).name : undefined; if (typeof n !== 'string' || n.length === 0 || n.length > 255) return { state: 'UNREADABLE' }; names.push(n); }
  return { state: 'COMPLETE', groups: [...new Set(names)].sort() };
}

export type PersonVerdict = 'GRANTED' | 'NOT_ESTABLISHED' | 'NO_GRANT_FOUND';
export interface PersonRow { readonly projectKey: string; readonly projectName: string; readonly permission: AccessPermission; readonly verdict: PersonVerdict; readonly via: readonly string[]; readonly undetermined: readonly string[] }
export interface PersonAccessResult {
  readonly status: 'EVALUATED' | 'PARTIAL';
  readonly personRef: string; readonly groupsRead: number; readonly rows: readonly PersonRow[]; readonly rowsTotal: number; readonly truncated: boolean;
  readonly summary: { readonly granted: number; readonly notEstablished: number; readonly noGrantFound: number };
}

export const personRef = (accountId: string): string => sha256Hex(`ft.person-ref@1\n${accountId}`).slice(0, 10);

/** Verdict per project and permission, from the stored grant paths and the groups of the person. `projects` is the evaluated list of ONE committed deep collection. */
export function personAccessOf(accountId: string, groups: readonly string[], projects: readonly ProjectAccess[], projectKey: string | null, collectionComplete: boolean): PersonAccessResult {
  const mine = new Set(groups); const rows: PersonRow[] = [];
  for (const p of projects) {
    if (projectKey !== null && p.key !== projectKey) continue;
    const byPerm = new Map<AccessPermission, { via: string[]; und: string[] }>();
    for (const r of rowsOfProject(p)) {
      const e = byPerm.get(r.permission) ?? { via: [], und: [] }; byPerm.set(r.permission, e);
      if (r.holderKind === 'ANYONE') e.via.push('Anyone (including people who are not logged in)');
      else if (r.holderKind === 'ANY_LOGGED_IN') e.via.push('Any logged-in user with product access');
      else if ((r.holderKind === 'GROUP_DIRECT' || r.holderKind === 'GROUP_VIA_ROLE') && r.holder !== null) { if (mine.has(r.holder)) e.via.push(r.path); }
      else e.und.push(r.path);
    }
    for (const permission of ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'] as const) {
      const e = byPerm.get(permission) ?? { via: [], und: [] };
      const verdict: PersonVerdict = e.via.length > 0 ? 'GRANTED' : e.und.length > 0 ? 'NOT_ESTABLISHED' : 'NO_GRANT_FOUND';
      rows.push({ projectKey: p.key, projectName: p.name.slice(0, MAX_NAME), permission, verdict, via: e.via.slice(0, 5), undetermined: e.und.slice(0, 5) });
    }
  }
  const summary = { granted: rows.filter((r) => r.verdict === 'GRANTED').length, notEstablished: rows.filter((r) => r.verdict === 'NOT_ESTABLISHED').length, noGrantFound: rows.filter((r) => r.verdict === 'NO_GRANT_FOUND').length };
  return { status: collectionComplete ? 'EVALUATED' : 'PARTIAL', personRef: personRef(accountId), groupsRead: groups.length, rows: rows.slice(0, MAX_PERSON_PROJECT_ROWS), rowsTotal: rows.length, truncated: rows.length > MAX_PERSON_PROJECT_ROWS, summary };
}

// ---- issue-level security -------------------------------------------------------------------------------------------------------------------------------------
export type SecurityOutcome =
  | { readonly projectKey: string; readonly state: 'LEVELS_VISIBLE'; readonly levelCount: number; readonly levelNames: readonly string[] }
  | { readonly projectKey: string; readonly state: 'NONE_VISIBLE' | 'NOT_PERMITTED' | 'PROJECT_NOT_VISIBLE' | 'UNREADABLE' | 'NOT_READ_RATE_LIMITED' | 'NOT_READ_OUT_OF_TIME' };

/** Interprets one project's security-level response. An empty list is NONE_VISIBLE: it never proves that no issue security scheme exists. */
export function interpretLevels(projectKey: string, status: number, body: unknown): SecurityOutcome {
  if (status === 401 || status === 403) return { projectKey, state: 'NOT_PERMITTED' };
  if (status === 404) return { projectKey, state: 'PROJECT_NOT_VISIBLE' };
  if (status === 429) return { projectKey, state: 'NOT_READ_RATE_LIMITED' };
  const levels = body && typeof body === 'object' ? (body as { levels?: unknown }).levels : undefined;
  if (status !== 200 || !Array.isArray(levels)) return { projectKey, state: 'UNREADABLE' };
  const names: string[] = [];
  for (const l of levels) { const n = l && typeof l === 'object' ? (l as { name?: unknown }).name : undefined; if (typeof n !== 'string') return { projectKey, state: 'UNREADABLE' }; names.push(n.slice(0, MAX_NAME)); }
  return names.length === 0 ? { projectKey, state: 'NONE_VISIBLE' } : { projectKey, state: 'LEVELS_VISIBLE', levelCount: names.length, levelNames: [...new Set(names)].sort().slice(0, MAX_LEVEL_NAMES) };
}

export const SECURITY_LIMITATIONS: readonly string[] = Object.freeze([
  'Only the security levels that the reading administrator can see are listed. "None visible" does not prove that the project has no issue security scheme.',
  'Who is in each security level is NOT read. A project with levels may hide individual issues from people who hold project access; this view does not say which issues or which people.',
]);
export const PERSON_LIMITATIONS: readonly string[] = Object.freeze([
  'GRANTED means a stored grant path names a group of this person, anyone, or any logged-in user. It is not a statement about a specific issue, issue-level security, an app permission or a filter.',
  'NOT_ESTABLISHED means a grant exists for a class whose members are not stored (project roles with individual users, application roles, individual-user grants, dynamic holders). NO_GRANT_FOUND is not "no access".',
  'Groups are the groups the platform reports for the person. Groups inside groups are not expanded by FirstTry, and its absence from this view is not a statement that none exist.',
  'The person\'s account identifier is used for one read and is never stored or logged. Stored grants are those of the newest committed deep collection; changes since are not seen.',
]);
export const DEEP_NOT_EVALUATED = NOT_EVALUATED.filter((x) => ['Nested groups', 'App-based permissions and app access', 'Global permissions and organisation-level access'].includes(x.layer));
