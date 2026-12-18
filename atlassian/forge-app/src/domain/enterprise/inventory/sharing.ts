/**
 * Filters and dashboards inventory (R68, X-series): a pure summary of what the app could SEE, with the visibility gap stated. Pure, no Jira import.
 * Only ids, names and sharing scope are kept. No JQL, no description, no owner identity is stored or shown. Usage is not read, so "unused" is never claimed.
 */
export type SharingKind = 'FILTER' | 'DASHBOARD';
export type ShareScope = 'PRIVATE' | 'ALL_USERS' | 'GROUP' | 'PROJECT' | 'PROJECT_ROLE' | 'USER' | 'OTHER';
export interface SharedItem { readonly id: string; readonly name: string; readonly scopes: readonly ShareScope[]; readonly ownerActive: boolean | null }
export const MAX_LISTED = 25;
const scopeOf = (t: unknown): ShareScope => (t === 'global' || t === 'loggedin' || t === 'authenticated' ? 'ALL_USERS' : t === 'group' ? 'GROUP' : t === 'project' ? 'PROJECT' : t === 'projectRole' ? 'PROJECT_ROLE' : t === 'user' ? 'USER' : 'OTHER');

export function normaliseShared(raw: unknown): SharedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { id?: unknown; name?: unknown; owner?: { active?: unknown } | null; sharePermissions?: unknown };
  const id = typeof r.id === 'string' ? r.id : typeof r.id === 'number' ? String(r.id) : '';
  if (id === '' || id.length > 40 || typeof r.name !== 'string' || r.name.length === 0) return null;
  if (r.sharePermissions !== undefined && !Array.isArray(r.sharePermissions)) return null;
  const sp = (r.sharePermissions ?? []) as Array<{ type?: unknown }>;
  const scopes = sp.length === 0 ? (['PRIVATE'] as ShareScope[]) : [...new Set(sp.map((s) => scopeOf(s?.type)))].sort() as ShareScope[];
  return { id, name: r.name.slice(0, 200), scopes, ownerActive: r.owner && typeof r.owner.active === 'boolean' ? r.owner.active : null };
}

export interface SharingSection {
  readonly kind: SharingKind; readonly state: 'COMPLETE' | 'PARTIAL' | 'NOT_READ'; readonly reason: string | null; readonly read: number; readonly unreadable: number; readonly totalReported: number | null;
  readonly byScope: Readonly<Record<ShareScope, number>>;
  readonly sharedWithAllUsers: ReadonlyArray<{ id: string; name: string }>; readonly ownerNotActive: ReadonlyArray<{ id: string; name: string }>; readonly duplicateNames: ReadonlyArray<{ name: string; ids: readonly string[] }>;
}
const zero = (): Record<ShareScope, number> => ({ PRIVATE: 0, ALL_USERS: 0, GROUP: 0, PROJECT: 0, PROJECT_ROLE: 0, USER: 0, OTHER: 0 });
export function summariseSharing(kind: SharingKind, items: readonly SharedItem[], o: { complete: boolean; reason: string | null; unreadable: number; totalReported: number | null; notRead?: boolean }): SharingSection {
  const byScope = zero(); for (const i of items) for (const s of i.scopes) byScope[s]++;
  const by = new Map<string, SharedItem[]>(); for (const i of items) { const k = i.name.trim().toLowerCase(); by.set(k, [...(by.get(k) ?? []), i]); }
  const dup = [...by.values()].filter((v) => v.length > 1).map((v) => ({ name: v[0].name, ids: v.map((x) => x.id).slice(0, 10) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const pick = (f: (i: SharedItem) => boolean) => items.filter(f).map((i) => ({ id: i.id, name: i.name }));
  return { kind, state: o.notRead ? 'NOT_READ' : o.complete && o.unreadable === 0 ? 'COMPLETE' : 'PARTIAL', reason: o.reason, read: items.length, unreadable: o.unreadable, totalReported: o.totalReported, byScope,
    sharedWithAllUsers: pick((i) => i.scopes.includes('ALL_USERS')).slice(0, MAX_LISTED), ownerNotActive: pick((i) => i.ownerActive === false).slice(0, MAX_LISTED), duplicateNames: dup.slice(0, MAX_LISTED) };
}
export const SHARING_STATEMENT = 'Only the filters and dashboards this administrator can see were read. Jira decides what that includes. Items the app could not see are not counted, so this never says that none exist. Use, last run and subscriptions are not read, so no item is called unused. JQL and owners are not stored or shown.';
export const SHARING_NEXT = 'Open a listed item in Jira to confirm its owner, sharing and use before any change; FirstTry changes nothing.';
