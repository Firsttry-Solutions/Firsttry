/**
 * Pure grant analysis (R68): the types, the tracked permissions, `buildProjectAccess`, `deriveFindings` and `schemeProblem` of the shipped access-grants resolver, moved here
 * UNCHANGED so that code without a Forge import (the sharded evidence materialiser, the campaign reader) can use the same builders. `resolvers/accessGrants.ts` re-exports them
 * and keeps the Jira reads (asUser). No behaviour change.
 */
export type GrantStatus = 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED';
import type { Severity } from './severity';
export type { Severity };

export interface PermissionAccess {
  anyone: boolean;                 // anonymous (holder type "anyone")
  anyLoggedIn: boolean;            // applicationRole holder without a specific role key: any user with product access
  applicationRoles: string[];      // applicationRole holders naming a specific application role key
  customerPortalOnly: boolean;     // sd.customer.portal.only holder
  groups: Array<{ name: string; via: string }>;   // via: 'direct' or 'role:<role name>'
  roles: string[];                 // project role names holding the permission
  directUserGrants: number;        // individual users granted directly (count only)
  roleUserActors: number;          // individual users in the holding roles (count only)
  dynamicHolders: string[];        // assignee, reporter, projectLead, userCustomField, groupCustomField present (not resolvable)
}

export interface ProjectAccess {
  key: string;
  name: string;
  style: string;
  schemeId: string;
  schemeName: string;
  browse: PermissionAccess;
  administer: PermissionAccess;
}

export interface AccessFinding {
  id: string;                 // stable across assessments: used to confirm resolution on a later assessment
  type: 'PUBLIC_PROJECT_ACCESS' | 'ANY_LOGGED_IN_BROWSE' | 'OPEN_PROJECT_ADMINISTRATION' | 'GROUP_PROJECT_ADMINISTRATION' | 'DIRECT_USER_GRANTS' | 'TEAM_MANAGED_INDICATIVE';
  severity: Severity;
  title: string;
  detected: string;           // what was detected
  appliesTo: string[];        // project keys
  why: string;                // why the access exists
  evidence: string[];         // authoritative source endpoints
  limitations: string[];
  investigate: string;        // suggested investigation (Jira administration path)
}

export interface GroupProjectAccess { group: string; projectKey: string; permission: 'BROWSE_PROJECTS' | 'ADMINISTER_PROJECTS'; via: string; schemeName: string }

export interface AccessGrantsResult {
  status: GrantStatus;
  reason: string | null;
  schemesRead: number;
  projectsEvaluated: number;
  projectsFailed: number;
  failedByCode?: Record<string, number>;   // counts of per-project read failures by code (no project keys); absent on results stored before coverage existed
  jiraCalls: number;
  projects: ProjectAccess[];
  groupProjectAccess: GroupProjectAccess[];
  findings: AccessFinding[];
  limitations: string[];
}

export const GRANT_LIMITATIONS: string[] = [
  'Only grants stored in permission schemes and project roles are read. Dynamic holders (assignee, reporter, project lead, custom-field holders) depend on each issue and cannot be resolved to people.',
  'Group membership is not expanded and nested groups are not resolved: this shows which groups hold access, not every individual who has it.',
  'Global permissions (such as Administer Jira) are not project permissions and are reported separately by administrator-group name.',
  'Issue-level security levels, customer-portal access and organisation-level sharing are not evaluated.',
  'Team-managed projects returned a permission scheme on the tested site, but Atlassian does not document this for team-managed projects: treat those rows as indicative.',
  'Permission grants are read as the invoking Jira administrator, but only for the projects the FirstTry app can list: projects the app cannot read are reported in the coverage section and are not evaluated.',
];

export const TRACKED = ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'] as const;
export const DYNAMIC = new Set(['assignee', 'reporter', 'projectLead', 'userCustomField', 'groupCustomField']);

export const emptyAccess = (): PermissionAccess => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] });

/** Pure analysis: builds per-project access from the raw API data. Exported for tests. */
export function buildProjectAccess(
  project: { key: string; name: string; style: string },
  scheme: { id: string; name: string; permissions: any[] },
  rolesById: Map<string, { name: string; groups: string[]; userCount: number }>,
): ProjectAccess {
  const out: ProjectAccess = { key: project.key, name: project.name, style: project.style, schemeId: scheme.id, schemeName: scheme.name, browse: emptyAccess(), administer: emptyAccess() };
  for (const grant of scheme.permissions || []) {
    if (!TRACKED.includes(grant.permission)) continue;
    const target = grant.permission === 'BROWSE_PROJECTS' ? out.browse : out.administer;
    const type = String(grant.holder?.type ?? '');
    const param = grant.holder?.parameter ?? grant.holder?.value ?? null;
    if (type === 'anyone') target.anyone = true;
    else if (type === 'applicationRole') { if (param === null || param === undefined || param === '') target.anyLoggedIn = true; else target.applicationRoles.push(String(param)); }
    else if (type === 'sd.customer.portal.only') target.customerPortalOnly = true;
    else if (type === 'group') target.groups.push({ name: String(grant.holder?.group?.name ?? param), via: 'direct' });
    else if (type === 'user') target.directUserGrants++;
    else if (DYNAMIC.has(type)) { if (!target.dynamicHolders.includes(type)) target.dynamicHolders.push(type); }
    else if (type === 'projectRole') {
      const role = rolesById.get(String(param));
      // A role the scheme references but the caller did not retrieve is missing DATA, never an empty grant: fail instead of dropping it.
      if (!role) throw new Error('PROJECT_ROLE_MISSING');
      target.roles.push(role.name);
      for (const g of role.groups) target.groups.push({ name: g, via: `role:${role.name}` });
      target.roleUserActors += role.userCount;
    }
  }
  for (const t of [out.browse, out.administer]) {
    t.applicationRoles = Array.from(new Set(t.applicationRoles)).sort();
    t.roles = Array.from(new Set(t.roles)).sort();
    t.dynamicHolders.sort();
    const seen = new Set<string>();
    t.groups = t.groups.filter(g => g.name && !seen.has(g.name + '|' + g.via) && seen.add(g.name + '|' + g.via)).sort((a, b) => (a.name + a.via).localeCompare(b.name + b.via));
  }
  return out;
}

/** Pure: findings and the group-to-project table from per-project access. Exported for tests. */
export function deriveFindings(projects: ProjectAccess[]): { findings: AccessFinding[]; groupProjectAccess: GroupProjectAccess[] } {
  const findings: AccessFinding[] = [];
  const keysWhere = (f: (p: ProjectAccess) => boolean) => projects.filter(f).map(p => p.key).sort();
  const pub = keysWhere(p => p.browse.anyone);
  if (pub.length) findings.push({
    id: 'PUBLIC_PROJECT_ACCESS', type: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH',
    title: 'Projects open to anonymous users',
    detected: `${pub.length} project(s) use a permission scheme that grants Browse Projects to "Anyone" (anonymous).`,
    appliesTo: pub,
    why: 'The permission scheme assigned to each project contains a Browse Projects grant with holder type "anyone".',
    evidence: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/permissionscheme'],
    limitations: ['Anonymous access also depends on the site-level "Allow anonymous access" setting, which is not read here.'],
    investigate: 'Jira settings > Issues > Permission schemes: open the scheme and review the Browse Projects grant; confirm the exposure is intended.',
  });
  const broad = keysWhere(p => p.browse.anyLoggedIn);
  if (broad.length) findings.push({
    id: 'ANY_LOGGED_IN_BROWSE', type: 'ANY_LOGGED_IN_BROWSE', severity: 'MEDIUM',
    title: 'Projects any signed-in user can browse',
    detected: `${broad.length} project(s) grant Browse Projects to every user with access to the product (application-role holder without a specific role).`,
    appliesTo: broad,
    why: 'The permission scheme contains a Browse Projects grant for an application role with no specific role key (shown in Jira as "Any logged in user").',
    evidence: ['GET /rest/api/3/permissionscheme?expand=all'],
    limitations: ['Customer and portal accounts are not necessarily covered by this grant.'],
    investigate: 'Jira settings > Issues > Permission schemes: confirm that every licensed user should see these projects.',
  });
  // R76 (evidence-backed CRITICAL): Administer Projects held by "Anyone" or by every signed-in user. Basis: the stored permission-scheme grant itself (holder type anyone / application role without a role key
  // on ADMINISTER_PROJECTS), which hands project configuration (roles, components, versions, project details) to every such user. No unread setting is needed to see the grant.
  const openAdmin = keysWhere(p => p.administer.anyone || p.administer.anyLoggedIn);
  if (openAdmin.length) findings.push({
    id: 'OPEN_PROJECT_ADMINISTRATION', type: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL',
    title: 'Projects whose permission scheme grants Administer Projects to everyone or to all signed-in users',
    detected: `${openAdmin.length} project(s) use a permission scheme that contains a stored Administer Projects grant to "Anyone" or to an application role with no specific role key (every user with access to that product). This reports the configured grant, not who can actually administer or whether it was used.`,
    appliesTo: openAdmin,
    why: 'The permission scheme assigned to each project contains an Administer Projects grant whose holder is "anyone" or an application role with no specific role key.',
    evidence: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/permissionscheme'],
    limitations: ['For the "Anyone" holder, effect for anonymous users also depends on the site-level "Allow anonymous access" setting, which is not read here.', 'This is a stored permission-scheme grant, not an effective-access result: individual users, their product access and licensing, and whether the permission was ever used are not established.', 'Administer Projects is project-scoped; it does not include the global Administer Jira permission.'],
    investigate: 'Jira settings > Issues > Permission schemes: open the scheme and review the Administer Projects grant; replace it with a specific group or project role.',
  });
  const adminGroups = new Map<string, Set<string>>();
  for (const p of projects) for (const g of p.administer.groups) { if (!adminGroups.has(g.name)) adminGroups.set(g.name, new Set()); adminGroups.get(g.name)!.add(p.key); }
  if (adminGroups.size) {
    const keys = Array.from(new Set(Array.from(adminGroups.values()).flatMap(s => Array.from(s)))).sort();
    findings.push({
      id: 'GROUP_PROJECT_ADMINISTRATION', type: 'GROUP_PROJECT_ADMINISTRATION', severity: 'INFO',
      title: 'Groups with project administration rights',
      detected: `${adminGroups.size} group(s) hold Administer Projects on ${keys.length} project(s), directly or through a project role: ${Array.from(adminGroups.keys()).sort().join(', ')}.`,
      appliesTo: keys,
      why: 'The group is a direct holder of Administer Projects or is an actor of a project role that holds it.',
      evidence: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/role/{id}'],
      limitations: ['Nested groups are not expanded.'],
      investigate: 'Jira project settings > People, and Jira settings > User management > Groups: confirm each group is expected to administer these projects.',
    });
  }
  const direct = keysWhere(p => p.browse.directUserGrants + p.administer.directUserGrants > 0);
  const directGrantCount = projects.reduce((n, p) => n + (p.browse.directUserGrants + p.administer.directUserGrants), 0);
  if (direct.length) findings.push({
    id: 'DIRECT_USER_GRANTS', type: 'DIRECT_USER_GRANTS', severity: 'LOW',
    title: 'Permissions granted to individual users',
    detected: `${direct.length} project(s) have Browse or Administer permission granted directly to individual users (not through a group or role); ${directGrantCount} individual-user grant(s) in total.`,
    appliesTo: direct,
    why: 'The permission scheme contains grants with holder type "user".',
    evidence: ['GET /rest/api/3/permissionscheme?expand=all'],
    limitations: ['Individual users are counted, not listed, to avoid storing account identifiers.'],
    investigate: 'Jira settings > Issues > Permission schemes: replace individual grants with a group or role where possible.',
  });
  const tm = keysWhere(p => p.style === 'next-gen');
  if (tm.length) findings.push({
    id: 'TEAM_MANAGED_INDICATIVE', type: 'TEAM_MANAGED_INDICATIVE', severity: 'INFO',
    title: 'Team-managed projects: indicative only',
    detected: `${tm.length} team-managed project(s) were assessed from the permission scheme returned for them.`,
    appliesTo: tm,
    why: 'Team-managed projects keep their own access settings; the API returned a simplified permission scheme for them.',
    evidence: ['GET /rest/api/3/project/{key}/permissionscheme'],
    limitations: ['Atlassian does not document permission-scheme data for team-managed projects.'],
    investigate: 'Open each team-managed project: Project settings > Access, and confirm its access level.',
  });
  const gpa: GroupProjectAccess[] = [];
  for (const p of projects) {
    for (const g of p.browse.groups) gpa.push({ group: g.name, projectKey: p.key, permission: 'BROWSE_PROJECTS', via: g.via, schemeName: p.schemeName });
    for (const g of p.administer.groups) gpa.push({ group: g.name, projectKey: p.key, permission: 'ADMINISTER_PROJECTS', via: g.via, schemeName: p.schemeName });
  }
  gpa.sort((a, b) => (a.group + a.projectKey + a.permission + a.via).localeCompare(b.group + b.projectKey + b.permission + b.via));
  findings.sort((a, b) => a.id.localeCompare(b.id));
  return { findings, groupProjectAccess: gpa };
}

/**
 * A scheme can only be analysed when every grant has the shape the analysis reads: a list of grants, each with a permission key and a holder that has a type;
 * a project-role holder must name its role. Anything else is a malformed (but HTTP-successful) response and must not be read as "no grants".
 */
export function schemeProblem(scheme: any): string | null {
  if (!scheme || typeof scheme !== 'object' || !Array.isArray(scheme.permissions)) return 'PROJECT_SCHEME_MALFORMED';
  for (const g of scheme.permissions) {
    if (!g || typeof g !== 'object' || typeof g.permission !== 'string' || !g.holder || typeof g.holder !== 'object' || typeof g.holder.type !== 'string') return 'PROJECT_SCHEME_MALFORMED';
    if (TRACKED.includes(g.permission) && g.holder.type === 'projectRole' && String(g.holder.parameter ?? g.holder.value ?? '') === '') return 'PROJECT_SCHEME_MALFORMED';
  }
  return null;
}

