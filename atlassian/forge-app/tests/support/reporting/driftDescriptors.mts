/** R77 D05 test support: deterministic synthetic committed evidence descriptors (no real data). */
import { comparableSubsetHash } from '../../../src/domain/enterprise/drift/comparableSubset';
export const DS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'] as const;
let seed = 12345; export const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
export const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const sub = <T extends string>(a: readonly T[]): T[] => a.filter(() => rnd() < 0.4).sort();
const ROLES = ['Administrators', 'Developers', 'Users'], GROUPS = ['jira-admins', 'jira-users', 'devs', 'ops'], APPR = ['jira-software', 'jira-servicedesk'], DYN = ['reporter', 'assignee', 'lead'];
const perm = () => ({ anyone: rnd() < 0.1, anyLoggedIn: rnd() < 0.15, customerPortalOnly: rnd() < 0.1, applicationRoles: sub(APPR), roles: sub(ROLES), dynamicHolders: sub(DYN), groups: sub(GROUPS).map((g) => ({ name: g, via: pick(['DIRECT', 'ROLE']) })).sort((a, b) => (`${a.name}\u0000${a.via}` < `${b.name}\u0000${b.via}` ? -1 : 1)), directUserGrants: Math.floor(rnd() * 4), roleUserActors: Math.floor(rnd() * 4) });
export const base = (n: number) => Array.from({ length: n }, (_, i) => String(10000 + i));
function subset(ids: string[], read: Set<string>) {
  return { schemaVersion: 1 as const, projects: ids.map((id) => ({ projectId: id, keyLabel: rnd() < 0.9 ? `K${id}` : null, name: rnd() < 0.9 ? `Project ${id}` : null, style: pick(['classic', 'next-gen', null]), isPrivate: pick([true, false, null]), schemeId: pick(['1', '2', null]) })), projectAccess: ids.filter((i) => read.has(i)).map((id) => ({ projectId: id, browse: perm(), administer: perm() })), adminGroups: sub(GROUPS), totals: { accounts: pick([null, 10, 11, 12]), globalAdmins: pick([null, 1, 2]), accountsByType: Object.fromEntries(sub(['atlassian', 'app', 'customer']).map((t) => [t, Math.floor(rnd() * 5)])) } };
}
export function desc(over: { ids?: string[]; snap?: string; at?: string; ctx?: string; hashKind?: string; datasets?: Partial<Record<(typeof DS)[number], string>>; fresh?: string; legacy?: boolean; trunc?: boolean; ident?: boolean; schema?: string } = {}) {
  const ids = over.ids ?? base(1 + Math.floor(rnd() * 6)); const read = new Set(ids.filter(() => rnd() < 0.85));
  const s = subset(ids, read); const sh = comparableSubsetHash(s as never);
  const st = Object.fromEntries(DS.map((d) => [d, over.datasets?.[d] ?? 'COMPLETE'])); const rank: Record<string, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
  const overall = DS.map((d) => st[d]).reduce((w, x) => (rank[x] > rank[w] ? x : w), 'COMPLETE');
  return { ref: { snapshotId: over.snap ?? `snap-${Math.floor(rnd() * 1e6)}`, contentHash: over.hashKind === 'CANONICAL_HASH' ? 'a'.repeat(64) : sh, hashKind: over.hashKind ?? 'CONTENT_HASH', evidenceSchemaVersion: over.schema ?? 'ft.evidence@1', collectionContext: over.ctx ?? 'ADMIN_INITIATED', collectedAtUtc: over.at ?? '2026-01-01T00:00:00Z', coverage: { legacy: over.legacy ?? false, overall, datasets: st, projectsBasis: 'FIRSTTRY_COVERAGE_V1', historyTruncated: over.trunc ?? false, projectIdentityPresent: over.ident ?? true } }, commitState: 'COMMITTED' as const, datasets: Object.fromEntries(DS.map((d) => [d, { state: 'COMPLETE', freshness: over.fresh ?? 'FRESH', readAtUtc: '2026-01-01T00:00:00Z' }])), subset: s, subsetHash: sh };
}

export const reseed = (n: number): void => { seed = n; };
