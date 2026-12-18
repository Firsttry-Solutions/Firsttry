/**
 * R77 pack bridge (PROTOTYPE): projects neutral facts onto the five dataset shapes and the collector-shaped snapshot that the EXISTING evidence-pack builder consumes,
 * so the existing builder and the dependency-free offline verifier can be run UNCHANGED over a non-Jira collection.
 *
 * Honest limitation, recorded in the output itself: the existing pack schema is Jira-shaped (projects, permission schemes, "browse" and "administer"). This bridge
 * maps a platform's containers, permission sets and two chosen permission names onto those slots. The pack therefore proves INTEGRITY of the carried data, not that
 * the platform's semantics are expressed faithfully; a neutral pack schema is a next increment (see docs/enterprise/CROSS_PLATFORM_CONTRACTS_R77.md).
 */
import { createHash } from 'crypto';
import { summariseAccess } from '../accessSummary';
import { resourceKey, worstCoverage, type CollectionResult, type Coverage } from '../contracts';

export const BRIDGE_DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'] as const;
export type BridgeDataset = (typeof BRIDGE_DATASETS)[number];
export interface BridgeOptions {
  /** Permission names (as they appear in PermissionFact.permission) mapped onto the pack's two evaluated slots. */
  readPermission: string; adminPermission: string;
  /** Resource nativeKind that plays the container role, and the dataset coverage keys of the source result to fold into each pack dataset. */
  containerNativeKind: string;
  coverageSources: Readonly<Record<BridgeDataset, readonly string[]>>;
  snapshotId: string; siteId: string; buildShaShort: string; appVersion: string; collectedAtUtc: string;
}
export interface BridgeOutput {
  datasets: Record<BridgeDataset, unknown[]>;
  coverage: Record<BridgeDataset, Coverage>;
  /** Everything of the collector-shaped snapshot except `collection.coverage`, which the caller supplies from the existing coverage builder. */
  snapshotCore: any;
  limitations: string[];
}
const slug = (s: string) => (s.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'P').slice(0, 10);
const sid = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export function bridgeToPackInputs(res: CollectionResult, o: BridgeOptions): BridgeOutput {
  const containers = res.resources.filter(r => r.nativeKind === o.containerNativeKind && r.verified);
  const groupsOf = new Map<string, Set<string>>(); // container key -> group ids with any fact
  for (const f of res.facts) if (f.subject.type === 'GROUP' && f.subject.group.id) { const k = resourceKey(f.resource); (groupsOf.get(k) ?? groupsOf.set(k, new Set()).get(k)!).add(f.subject.group.id); }
  const namespaces = [...new Set(res.facts.map(f => f.permission.split('.')[0]))].sort();
  const keyOf = (r: (typeof containers)[number], i: number) => `${slug(r.label ?? 'P')}${i}`;
  const keyById = new Map(containers.map((c, i) => [c.id as string, keyOf(c, i)]));

  const accounts = res.principals.map((p, n) => ({ n, type: 'other', active: true, groups: [] as number[] }));
  const projects = containers.map(c => ({ projectId: c.id, key: keyById.get(c.id as string), name: c.label ?? 'unnamed', style: 'classic', typeKey: o.containerNativeKind, isPrivate: true }));
  const projectSchemeMapping = containers.map(c => ({ projectId: c.id, schemeId: sid(`${res.platform}|${res.scope}|permission-set`) }));
  const projectRoles = containers.flatMap(c => [...(groupsOf.get(resourceKey(c)) ?? [])].sort().map(g => ({ projectId: c.id, roleId: sid(g), groupActors: 1, userActors: 0 })));
  const permissionSchemes = [{ id: sid(`${res.platform}|${res.scope}|permission-set`), name: `${res.platform}:permission-set`, kind: 'mapped', permissions: [...new Set(res.facts.filter(f => f.effect === 'ALLOW').map(f => `${f.permission}|${f.subject.type}`))].sort().map(x => { const [permission, type] = x.split('|'); return { permission, holder: { type: type.toLowerCase(), parameter: null } }; }) }];

  const cov = (k: BridgeDataset): Coverage => worstCoverage(o.coverageSources[k].map(s => res.coverageByDataset[s] ?? 'UNKNOWN'));
  const coverage = Object.fromEntries(BRIDGE_DATASETS.map(k => [k, cov(k)])) as Record<BridgeDataset, Coverage>;

  const flag = (a: ReturnType<typeof summariseAccess>) => ({ anyone: a.anyone, anyLoggedIn: a.anyAuthenticated, groups: a.groups.map(name => ({ name, via: 'DIRECT' })), roles: a.roles, directUserGrants: a.directPrincipals, roleUserActors: 0, dynamicHolders: a.dynamicHolders });
  const projectRows = containers.map(c => ({ key: keyById.get(c.id as string), name: c.label ?? 'unnamed', style: 'classic', schemeName: `${res.platform}:permission-set`, browse: flag(summariseAccess(res.facts, c, o.readPermission)), administer: flag(summariseAccess(res.facts, c, o.adminPermission)) }));
  const groupProjectAccess = containers.flatMap(c => res.facts.filter(f => resourceKey(f.resource) === resourceKey(c) && f.subject.type === 'GROUP' && f.effect === 'ALLOW' && (f.permission === o.readPermission || f.permission === o.adminPermission)).map(f => ({ group: (f.subject as any).group.label ?? (f.subject as any).group.id, projectKey: keyById.get(c.id as string), permission: f.permission === o.adminPermission ? 'ADMINISTER_PROJECTS' : 'BROWSE_PROJECTS', via: 'scheme', schemeName: `${res.platform}:permission-set` })));
  const directAdmin = projectRows.filter(p => p.administer.directUserGrants > 0).map(p => p.key as string);
  const limitations = [
    `Mapped from ${res.platform} (PROTOTYPE, fake fixtures). The pack schema is Jira-shaped: containers fill the "project" slots, ${o.readPermission} fills "browse" and ${o.adminPermission} fills "administer".`,
    'Integrity of the carried data is verified by the offline verifier; fidelity of the platform semantics is NOT established by the pack.',
    'Nested groups are not expanded. Inherited and explicit grants are both present in the source facts but only explicit allows are summarised.',
  ];
  const snapshotCore = {
    snapshotId: o.snapshotId, siteId: o.siteId, buildShaShort: o.buildShaShort,
    collection: { collectedAtUtc: o.collectedAtUtc, durationMs: 1000, appVersion: o.appVersion, usersPages: 1, projectsPages: 1, adminProjectsPages: 1, jiraCalls: 0 },
    userBreakdown: { atlassian: 0, customer: 0, app: 0, other: accounts.length, inactive: 0 }, totals: { totalUsers: accounts.length, activeUsers: accounts.length },
    projectInventory: containers.map(c => ({ id: c.id, key: keyById.get(c.id as string), name: c.label ?? 'unnamed', projectTypeKey: o.containerNativeKind, style: 'classic', isPrivate: true })),
    evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, exposure: { globalAdminCount: 0 }, adminGroupNames: [],
    accessGrants: { status: coverage.permissionSchemes === 'COMPLETE' ? 'EVALUATED' : 'PARTIAL', reason: coverage.permissionSchemes === 'COMPLETE' ? null : 'SOURCE_DATASET_NOT_COMPLETE', schemesRead: namespaces.length, projectsEvaluated: containers.length, projectsFailed: 0, failedByCode: {},
      findings: directAdmin.length ? [{ id: 'DIRECT_USER_GRANTS', severity: 'LOW', title: 'Direct user grants', detected: `${directAdmin.length} project(s)`, appliesTo: directAdmin, why: 'A principal holds the mapped administer permission directly instead of through a group.', evidence: ['permission facts'], limitations: ['Mapped from a prototype adapter.'], investigate: 'Review the grant.' }] : [],
      projects: projectRows, groupProjectAccess, limitations },
  };
  return { datasets: { accounts, projects, projectSchemeMapping, projectRoles, permissionSchemes }, coverage, snapshotCore, limitations };
}
