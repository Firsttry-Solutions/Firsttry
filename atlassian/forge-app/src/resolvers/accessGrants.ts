/**
 * Access grants: who can browse and administer each project, and through which permission-scheme grant, role or group.
 *
 * Read-only. Uses only scopes the app already holds (read:jira-work):
 *   GET /rest/api/3/permissionscheme?expand=all          (all schemes with their grants)
 *   GET /rest/api/3/project/{key}/permissionscheme       (scheme assigned to a project)
 *   GET /rest/api/3/project/{key}/role                   (role id -> role url)
 *   GET /rest/api/3/project/{key}/role/{id}              (role actors: groups and users)
 * The calls run as the invoking Jira administrator (asUser): the project-scheme and role endpoints require Administer Jira or
 * Administer Projects, and an app user does not hold those. When the permission is missing the result is NOT_EVALUATED with the HTTP
 * status, never "no findings".
 *
 * Personal data: only group names, role names, project keys and COUNTS of individual user grants/actors are kept. No account identifiers.
 *
 * Limits stated with every result (see LIMITATIONS): dynamic holders (assignee, reporter, project lead, custom-field holders), nested group
 * membership, issue-level security, customer-portal access and team-managed access levels cannot be resolved from these endpoints.
 */
import api from '@forge/api';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag
const { route } = require('@forge/api') as typeof import('@forge/api');

export * from '../domain/enterprise/grantAnalysis';
import { emptyAccess, TRACKED, schemeProblem, buildProjectAccess, deriveFindings, GRANT_LIMITATIONS, type AccessFinding, type AccessGrantsResult, type GroupProjectAccess, type PermissionAccess, type ProjectAccess } from '../domain/enterprise/grantAnalysis';
void emptyAccess; void buildProjectAccess;
const MAX_PROJECTS = 500;

async function getJson(url: any, stats: { jiraCalls: number }): Promise<{ ok: boolean; status: number; body: any }> {
  stats.jiraCalls++;
  const r: any = await (api as any).asUser().requestJira(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) return { ok: false, status: r.status, body: null };
  return { ok: true, status: r.status, body: await r.json() };
}

async function inBatches<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>, expired: () => boolean, onExpired: (x: T) => R): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    // Time budget: Forge UI invocations are limited to 25 s. Stop starting new batches and report the rest as not read instead of timing out with nothing stored.
    out.push(...(expired() ? batch.map(onExpired) : await Promise.all(batch.map(fn))));
  }
  return out;
}

const countByCode = (failed: any[]): Record<string, number> => failed.reduce((o: Record<string, number>, f: any) => { const c = String(f.error); o[c] = (o[c] ?? 0) + 1; return o; }, {});

const notEvaluated = (reason: string, stats: { jiraCalls: number }, schemesRead = 0, failedByCode: Record<string, number> = {}): AccessGrantsResult => ({
  status: 'NOT_EVALUATED', reason, schemesRead, projectsEvaluated: 0, projectsFailed: 0, failedByCode, jiraCalls: stats.jiraCalls, projects: [], groupProjectAccess: [], findings: [], limitations: GRANT_LIMITATIONS,
});

export async function fetchAccessGrants(projects: Array<{ key?: string; name?: string; style?: string }>, stats: { jiraCalls: number }, deadlineMs: number = Number.POSITIVE_INFINITY): Promise<AccessGrantsResult> {
  const callsBefore = stats.jiraCalls;
  const local = { jiraCalls: 0 };
  try {
    if (projects.length > MAX_PROJECTS) return notEvaluated('PROJECT_LIMIT_EXCEEDED', local);
    const all = await getJson(route`/rest/api/3/permissionscheme?expand=all`, local);
    if (!all.ok) return notEvaluated(`PERMISSION_SCHEMES_HTTP_${all.status}`, local);
    const schemes = new Map<string, any>();
    if (!Array.isArray(all.body?.permissionSchemes)) return notEvaluated('PERMISSION_SCHEMES_MALFORMED', local);
    for (const s of all.body.permissionSchemes) if (s && typeof s === 'object' && s.id !== undefined && s.id !== null) schemes.set(String(s.id), s);

    const rows = await inBatches(projects.filter(p => p.key), 10, async (p) => {
      const key = String(p.key);
      const ps = await getJson(route`/rest/api/3/project/${key}/permissionscheme`, local);
      if (!ps.ok) return { key, error: `PROJECT_SCHEME_HTTP_${ps.status}` } as any;
      const scheme = schemes.get(String(ps.body?.id));
      if (!scheme) return { key, error: 'SCHEME_NOT_IN_LIST' } as any;
      const problem = schemeProblem(scheme);
      if (problem) return { key, error: problem } as any;
      const needed = new Set<string>();
      for (const g of scheme.permissions || []) if (TRACKED.includes(g.permission) && g.holder?.type === 'projectRole') needed.add(String(g.holder.parameter ?? g.holder.value));
      const rolesById = new Map<string, { name: string; groups: string[]; userCount: number }>();
      if (needed.size) {
        const rl = await getJson(route`/rest/api/3/project/${key}/role`, local);
        if (!rl.ok) return { key, error: `PROJECT_ROLES_HTTP_${rl.status}` } as any;
        if (!rl.body || typeof rl.body !== 'object' || Array.isArray(rl.body)) return { key, error: 'PROJECT_ROLES_MALFORMED' } as any;
        for (const [, url] of Object.entries(rl.body) as Array<[string, string]>) {
          const id = String(url).split('/').pop() as string;
          if (!needed.has(id)) continue;
          const rd = await getJson(route`/rest/api/3/project/${key}/role/${id}`, local);
          if (!rd.ok) return { key, error: `PROJECT_ROLE_HTTP_${rd.status}` } as any;
          // A successful response without a usable actors list is malformed data, not an empty role.
          const actors: any[] = rd.body?.actors;
          if (!Array.isArray(actors) || actors.some(a => !a || typeof a !== 'object' || typeof a.type !== 'string')) return { key, error: 'PROJECT_ROLE_MALFORMED' } as any;
          rolesById.set(id, {
            name: String(rd.body?.name ?? id),
            groups: actors.filter(a => a.type === 'atlassian-group-role-actor').map(a => String(a.actorGroup?.displayName ?? a.actorGroup?.name ?? a.displayName)),
            userCount: actors.filter(a => a.type === 'atlassian-user-role-actor').length,
          });
        }
      }
      // Every role the scheme grants through must have been retrieved: an id absent from the role list is missing data, not a role without actors.
      for (const id of needed) if (!rolesById.has(id)) return { key, error: 'PROJECT_ROLE_MISSING' } as any;
      return buildProjectAccess({ key, name: String(p.name ?? ''), style: String(p.style ?? '') }, { id: String(scheme.id), name: String(scheme.name), permissions: scheme.permissions || [] }, rolesById);
    }, () => Date.now() > deadlineMs, (p) => ({ key: String(p.key), error: 'TIME_BUDGET_EXCEEDED' } as any));

    const ok = rows.filter(r => !(r as any).error) as ProjectAccess[];
    const failed = rows.filter(r => (r as any).error) as any[];
    stats.jiraCalls = callsBefore + local.jiraCalls;
    if (ok.length === 0 && failed.length > 0) return notEvaluated(String(failed[0].error), { jiraCalls: local.jiraCalls }, schemes.size, countByCode(failed));
    const { findings, groupProjectAccess } = deriveFindings(ok);
    return {
      status: failed.length ? 'PARTIAL' : 'EVALUATED',
      reason: failed.length ? `${failed.length} project(s) could not be read (${Array.from(new Set(failed.map(f => f.error))).join(', ')})` : null,
      schemesRead: schemes.size, projectsEvaluated: ok.length, projectsFailed: failed.length, failedByCode: countByCode(failed), jiraCalls: local.jiraCalls,
      projects: ok.sort((a, b) => a.key.localeCompare(b.key)), groupProjectAccess, findings, limitations: GRANT_LIMITATIONS,
    };
  } catch (e: any) {
    stats.jiraCalls = callsBefore + local.jiraCalls;
    return notEvaluated('PERMISSION_ANALYSIS_ERROR: ' + String(e?.message || e).slice(0, 80), local);
  }
}
