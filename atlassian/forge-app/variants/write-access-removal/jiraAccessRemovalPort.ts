/**
 * Jira-backed REMOVAL adapter for NARROW_ACCESS (R77, VARIANT: NOT part of `src/`, not built, not imported by any shipped code or resolver). It implements the removal half of the C5/C6 ports, which the restore adapter
 * deliberately answers FORBIDDEN. Two removal operations exist and nothing else:
 *   - `DELETE /rest/api/3/permissionscheme/{schemeId}/permission/{permissionId}`  (remove ONE grant; the id is found by reading the scheme and requiring EXACTLY ONE exact match: zero = already absent, more than one = CONFLICT, never a guess)
 *   - `DELETE /rest/api/3/project/{key}/role/{roleId}?group=NAME` or `?groupId=GUID`  (remove ONE group actor)
 * Scopes (UNVERIFIED until staging, only in manifest.write-access-removal.variant.yml): delete:permission:jira, write:project-role:jira. Runs as the INVOKING, APPROVING administrator.
 * Guards: closed allowlist (method + path shape); the installation kill switch is read before EVERY removal (an unreadable switch is closed); at most one send per idempotency key per instance; read-before-write; a person
 * grant or person actor can never be addressed (only group, project-role and application-role holders). Reads reuse the reviewed restore adapter through a GET-only wrapper with a CLOSED write switch.
 * Reversal is NOT automated and NOT universal: the compensating action is the C5/C6 re-add of the exact grant or group actor recorded in the plan, as a new governed plan; it restores that grant only, not any access a person lost meanwhile.
 */
import { createJiraConfigRestoreAdapter, type JiraResponse } from '../write-config-restore/jiraConfigRestorePort';
import { grantMatches, isPublicHolder, type PermissionSchemeWritePort } from '../../src/domain/enterprise/writes/permissionScheme';
import type { ProjectRoleWritePort } from '../../src/domain/enterprise/writes/projectRoleActors';
import type { RestoreAccessPort } from '../../src/domain/enterprise/writes/restoreAccessSafety';
import type { SchemeProjectsPort } from '../../src/domain/enterprise/writes/accessRemoval';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';

export interface RemovalTransport { request(method: 'GET' | 'DELETE', path: string): Promise<JiraResponse> }
export interface RemovalAdapterDeps { readonly transport: RemovalTransport; readonly nowMs: () => number; readonly allowWrites: () => Promise<boolean> }
const SCHEME = /^[0-9]{1,10}$/; const KEY = /^[A-Z][A-Z0-9_]{1,9}$/; const ROLE = /^[0-9]{1,10}$/; const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const GROUP = /^[A-Za-z0-9 _.:-]{1,100}$/;
export const removalPathAllowed = (method: 'GET' | 'DELETE', path: string): boolean => typeof path === 'string' && path.length < 240 && (method === 'DELETE'
  ? /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}\/permission\/[0-9]{1,12}$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/role\/[0-9]{1,10}\?(group|groupId)=[A-Za-z0-9%._~-]{1,300}$/.test(path)
  : /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}\/permission$/.test(path) || /^\/rest\/api\/3\/project\/search\?startAt=[0-9]{1,6}&maxResults=50$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/permissionscheme$/.test(path));
type Failure = Exclude<PortOutcome<never>, { status: 'OK' }>;
const classify = (r: JiraResponse, nowMs: () => number): Failure | null => {
  if (r.ok) return null; if (r.status === 401 || r.status === 403) return { status: 'FORBIDDEN' }; if (r.status === 404) return { status: 'NOT_FOUND' }; if (r.status === 409 || r.status === 400) return { status: 'CONFLICT' };
  if (r.status === 429) { const ra = parseRetryAfter(r.headers.get('Retry-After'), nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; }
  return { status: 'ERROR', transient: r.status >= 500 };
};
export interface RemovalAdapter { readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort; readonly scheme: SchemeProjectsPort; readonly access: Pick<RestoreAccessPort, 'actorMayAdminister'>; sentKeys(): readonly string[] }

/** Upper bound of projects probed to learn which use a scheme (one GET each). Beyond it the answer is INCOMPLETE (unknown, never "none"). */
export const MAX_SCHEME_PROJECT_PROBES = 300;
export function createJiraAccessRemovalAdapter(deps: RemovalAdapterDeps): RemovalAdapter {
  const sent = new Map<string, PortOutcome<null>>();
  const reads = createJiraConfigRestoreAdapter({
    transport: { request: async (m, p, b) => { if (m === 'POST') throw new Error('WRITE_PATH_NOT_ALLOWED'); void b; return deps.transport.request(m, p); } },   // GET only: the removal adapter can never POST
    nowMs: deps.nowMs, allowWrites: async () => false,
  });
  const send = async (method: 'GET' | 'DELETE', path: string): Promise<JiraResponse> => { if (!removalPathAllowed(method, path)) throw new Error('WRITE_PATH_NOT_ALLOWED'); return deps.transport.request(method, path); };
  async function guardedRemove(key: string, path: string): Promise<PortOutcome<null>> {
    const prior = sent.get(key); if (prior && prior.status === 'OK') return prior;
    let allowed: boolean; try { allowed = await deps.allowWrites(); } catch { return { status: 'FORBIDDEN' }; }
    if (!allowed) return { status: 'FORBIDDEN' };   // closed or unreadable switch: nothing is sent
    try { const r = await send('DELETE', path); const f = classify(r, deps.nowMs); const o: PortOutcome<null> = f ?? { status: 'OK', value: null }; sent.set(key, o); return o; }
    catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; const o: PortOutcome<null> = { status: 'ERROR', transient: true }; sent.set(key, o); return o; }   // the removal MAY have been applied: the engine reads back
  }
  const permissions: PermissionSchemeWritePort = {
    readScheme: (s, g) => reads.permissions.readScheme(s, g),
    async addGrant(): Promise<PortOutcome<null>> { return { status: 'FORBIDDEN' }; },   // removal only; a compensating re-add runs through the restore adapter as a new governed plan
    async removeGrant(schemeId, grant, key): Promise<PortOutcome<null>> {
      if (!SCHEME.test(schemeId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      if (grant.holder.type !== 'group' && grant.holder.type !== 'projectRole' && grant.holder.type !== 'applicationRole' && !isPublicHolder(grant.holder.type)) return { status: 'FORBIDDEN' };   // a person or any other holder is never addressable
      let r: JiraResponse; try { r = await send('GET', `/rest/api/3/permissionscheme/${schemeId}/permission`); } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; }
      const f = classify(r, deps.nowMs); if (f) return f;
      let b: { permissions?: { id?: unknown; permission?: unknown; holder?: { type?: unknown; parameter?: unknown } }[] } | null; try { b = (await r.json()) as typeof b; } catch { return { status: 'ERROR', transient: true }; }
      if (!b || !Array.isArray(b.permissions) || !b.permissions.every((x) => x && typeof x.permission === 'string' && x.holder && typeof x.holder.type === 'string')) return { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' };
      const hits = b.permissions.filter((x) => grantMatches(x, grant));
      if (hits.length === 0) return { status: 'OK', value: null };   // already absent: read-before-write; the engine's read-back still decides
      if (hits.length > 1) return { status: 'CONFLICT' };   // ambiguous: never guess which grant to delete
      const id = hits[0].id; if ((typeof id !== 'number' && typeof id !== 'string') || !/^[0-9]{1,12}$/.test(String(id))) return { status: 'ERROR', transient: false, detail: 'GRANT_ID_INVALID' };
      return guardedRemove(key, `/rest/api/3/permissionscheme/${schemeId}/permission/${String(id)}`);
    },
  };
  const roles: ProjectRoleWritePort = {
    readRole: (k, r, g) => reads.roles.readRole(k, r, g),
    async addGroupActor(): Promise<PortOutcome<null>> { return { status: 'FORBIDDEN' }; },
    async removeGroupActor(projectKey, roleId, groupId, key): Promise<PortOutcome<null>> {
      if (!KEY.test(projectKey) || !ROLE.test(roleId) || !GROUP.test(groupId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const cur = await reads.roles.readRole(projectKey, roleId, groupId); if (cur.status !== 'OK') return cur; if (!cur.value.exists) return { status: 'NOT_FOUND' };
      if (!cur.value.groupActorPresent) return { status: 'OK', value: null };
      return guardedRemove(key, `/rest/api/3/project/${projectKey}/role/${roleId}?${GUID.test(groupId) ? 'groupId' : 'group'}=${encodeURIComponent(groupId)}`);
    },
  };
  /** LIVE read of which projects use a scheme: project search (50 per page), then each project's assigned scheme. Any failed or oversized read is an ERROR outcome, never an empty list. */
  const scheme: SchemeProjectsPort = {
    async projectsUsing(schemeId) {
      if (!SCHEME.test(schemeId)) return { status: 'ERROR', transient: false, detail: 'SCHEME_ID_INVALID' };
      const keys: string[] = []; const seen = new Set<string>(); const PAGE = 50; const INCOMPLETE: PortOutcome<never> = { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' };
      // Complete-or-unknown (same controls as liveFieldsSource): every page must echo the startAt asked for, never exceed the page size asked for, never be empty before the last page, never repeat a project, and the last page must agree with `total`. The next page starts after the rows actually received.
      for (let start = 0, pages = 0; ; pages++) {
        if (pages > MAX_SCHEME_PROJECT_PROBES + 1) return INCOMPLETE;   // hard stop: cannot loop on a server that does not advance
        let r: JiraResponse; try { r = await send('GET', `/rest/api/3/project/search?startAt=${start}&maxResults=${PAGE}`); } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; }
        const f = classify(r, deps.nowMs); if (f) return f;
        let b: { values?: { key?: unknown }[]; isLast?: unknown; startAt?: unknown; maxResults?: unknown; total?: unknown } | null; try { b = (await r.json()) as typeof b; } catch { return { status: 'ERROR', transient: true }; }
        if (!b || !Array.isArray(b.values) || typeof b.isLast !== 'boolean' || !b.values.every((v) => v && typeof v.key === 'string' && KEY.test(v.key))) return INCOMPLETE;
        if (b.startAt !== start) return INCOMPLETE;                                   // the page is not the one asked for
        if (b.values.length > PAGE) return INCOMPLETE;                                 // more rows than asked for: contradictory metadata
        if (b.values.length === 0 && !b.isLast) return INCOMPLETE;                    // an empty page before the end: cannot advance
        for (const v of b.values) { const k = String(v.key); if (seen.has(k)) return INCOMPLETE; seen.add(k); keys.push(k); }
        if (keys.length > MAX_SCHEME_PROJECT_PROBES) return { status: 'ERROR', transient: false, detail: 'TOO_MANY_PROJECTS_TO_PROBE' };
        start += b.values.length;
        if (b.total !== undefined && (typeof b.total !== 'number' || !Number.isInteger(b.total) || b.total < start || (b.isLast && b.total !== start) || (!b.isLast && b.total === start))) return INCOMPLETE;
        if (b.isLast) break;
      }
      const using: string[] = [];
      for (const k of keys) {
        let r: JiraResponse; try { r = await send('GET', `/rest/api/3/project/${k}/permissionscheme`); } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; }
        const f = classify(r, deps.nowMs); if (f) return f;
        let b: { id?: unknown } | null; try { b = (await r.json()) as typeof b; } catch { return { status: 'ERROR', transient: true }; }
        if (!b || (typeof b.id !== 'number' && typeof b.id !== 'string')) return { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' };
        if (String(b.id) === schemeId) using.push(k);
      }
      return { status: 'OK', value: using.sort() };
    },
  };
  return { permissions, roles, scheme, access: { actorMayAdminister: () => reads.access.actorMayAdminister() }, sentKeys: () => [...sent.keys()] };
}
