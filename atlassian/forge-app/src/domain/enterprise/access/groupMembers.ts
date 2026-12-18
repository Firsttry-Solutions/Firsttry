/**
 * Who is in ONE group, and what stored grant paths that group holds (R77 EFFCOV-DEEPER, group membership / individual people behind a group). Pure; no platform import.
 *
 * The members are read live (paged, bounded) and never stored. The answer is COMPLETE only when the last page was seen inside the bounds; otherwise it is PARTIAL and says how many were read and, when
 * reported, the total. A refused, missing or unreadable read is a named state, never an empty member list. Groups inside groups are not exposed by the member listing, so they are NOT expanded here.
 */
import { rowsOfProject, type AccessPermission } from './accessIntelligence';
import type { ProjectAccess } from '../grantAnalysis';
import { sha256Hex } from '../canonical';

/** A group name: 1..255 characters, no control character, no quote, angle bracket or backslash. */
export const GROUP_NAME = { test: (v: string): boolean => v.length >= 1 && v.length <= 255 && [...v].every((c) => { const k = c.charCodeAt(0); return k > 31 && k !== 127 && c !== '<' && c !== '>' && c !== '"' && c !== '\\'; }) };
export const MEMBER_PAGE_SIZE = 50;
export const MAX_MEMBER_PAGES = 10;
export const MAX_MEMBERS_RETURNED = 200;
export const MAX_GROUP_GRANT_ROWS = 100;
export const MEMBER_TIME_BUDGET_MS = 15_000;

export type MemberPage =
  | { readonly state: 'PAGE'; readonly members: readonly { readonly ref: string; readonly active: boolean; readonly kind: string }[]; readonly isLast: boolean; readonly total: number | null; readonly count: number }
  | { readonly state: 'NOT_PERMITTED' | 'GROUP_NOT_FOUND' | 'RATE_LIMITED' | 'UNREADABLE'; readonly retryAfterSeconds?: number };

const mref = (accountId: string): string => sha256Hex(`ft.person-ref@1\n${accountId}`).slice(0, 10);

/** One page of the member listing. Any shape other than the documented one is UNREADABLE, never an empty page. */
export function interpretMemberPage(status: number, body: unknown, retryAfter: string | null): MemberPage {
  if (status === 401 || status === 403) return { state: 'NOT_PERMITTED' };
  if (status === 404) return { state: 'GROUP_NOT_FOUND' };
  if (status === 429) { const n = Number(retryAfter); return { state: 'RATE_LIMITED', ...(Number.isFinite(n) && n > 0 ? { retryAfterSeconds: Math.min(Math.ceil(n), 3600) } : {}) }; }
  const b = body && typeof body === 'object' ? (body as { values?: unknown; isLast?: unknown; total?: unknown }) : null;
  if (status !== 200 || !b || !Array.isArray(b.values) || b.values.length > 1000 || typeof b.isLast !== 'boolean') return { state: 'UNREADABLE' };
  const members: { ref: string; active: boolean; kind: string }[] = [];
  for (const v of b.values) {
    const o = v && typeof v === 'object' ? (v as { accountId?: unknown; active?: unknown; accountType?: unknown }) : null;
    if (!o || typeof o.accountId !== 'string' || o.accountId.length === 0 || o.accountId.length > 128) return { state: 'UNREADABLE' };
    members.push({ ref: mref(o.accountId), active: o.active !== false, kind: typeof o.accountType === 'string' ? o.accountType.slice(0, 20) : 'unknown' });
  }
  return { state: 'PAGE', members, isLast: b.isLast, total: Number.isInteger(b.total) && (b.total as number) >= 0 ? (b.total as number) : null, count: members.length };
}

export interface GroupGrantRow { readonly projectKey: string; readonly projectName: string; readonly permission: AccessPermission; readonly path: string }
/** Stored grant paths whose holder is exactly this group (direct or through a project role). Absence is NO_GRANT_FOUND, never "no access". */
export function groupGrants(groupName: string, projects: readonly ProjectAccess[]): { rows: readonly GroupGrantRow[]; total: number; truncated: boolean } {
  const rows: GroupGrantRow[] = [];
  for (const p of projects) for (const r of rowsOfProject(p)) if ((r.holderKind === 'GROUP_DIRECT' || r.holderKind === 'GROUP_VIA_ROLE') && r.holder === groupName) rows.push({ projectKey: p.key, projectName: p.name.slice(0, 120), permission: r.permission, path: r.path });
  return { rows: rows.slice(0, MAX_GROUP_GRANT_ROWS), total: rows.length, truncated: rows.length > MAX_GROUP_GRANT_ROWS };
}

export const GROUP_LIMITATIONS: readonly string[] = Object.freeze([
  'Members are the people the platform lists for this group at the moment of the request. They are not stored. COMPLETE means the last page was read inside the bounds; PARTIAL means more members exist than were read.',
  'Groups inside groups are not exposed by the member listing and are NOT expanded here. A person can also reach this project through another group, anyone, a role with individual users, or an individual grant that this view does not show.',
  'Grant paths are those of the newest committed deep collection; changes since are not seen. NO_GRANT_FOUND is not "no access".',
]);
