/**
 * Jira-backed adapter of the C9 (configuration restore) write ports (R77 operational execution lane). VARIANT: NOT part of `src/`, not built, not imported by any resolver, not reachable from the shipped manifest.
 * It implements the three component ports of `ConfigRestoreWritePort` (`fields`, `permissions`, `roles`) over an injected `JiraTransport`, so every REST mapping is testable against a synthetic in-memory Jira
 * (tests/support/r77/syntheticJira.mts) without any network or Forge import. The Forge transport (`forgeTransport.ts`) runs as the INVOKING, APPROVING administrator (`asUser`), never `asApp`.
 *
 * Only RE-CREATING operations exist here (a restore never removes): POST field restore, POST one permission grant, POST one group actor. Removal methods required by the port types answer FORBIDDEN and send nothing.
 * Every request is checked against a closed allowlist (method + path shape) BEFORE it is sent; a path outside it throws `WRITE_PATH_NOT_ALLOWED` (a programming error, never a Jira answer).
 * Defence in depth: every write first asks the installation kill switch (`allowWrites`); a closed switch sends nothing and answers FORBIDDEN. Idempotency: Jira documents no idempotency header for these calls, so the engine's
 * idempotency key is used (a) to refuse a second send of the same key within this adapter instance and (b) with a read-before-write (an already-present grant or actor is not POSTed again). Both are check-then-act, NOT atomic:
 * the engine's read-back verification decides the outcome. Documented operations: see docs/enterprise/OPEXEC_R77.md section 2.
 */
import { sha256Hex } from '../../src/domain/enterprise/canonical';
import { MAX_ASSOCIATION_IDS, type FieldAssociations, type FieldRestoreWritePort, type FieldState, type PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { grantMatches, type Grant, type PermissionSchemeWritePort, type SchemeView } from '../../src/domain/enterprise/writes/permissionScheme';
import type { ProjectRoleWritePort, RoleView } from '../../src/domain/enterprise/writes/projectRoleActors';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';
import { createSchemeProjectsReader } from '../../src/domain/enterprise/writes/schemeProjects';
import type { HolderKind, RestoreAccessPolicy, RestoreAccessPort } from '../../src/domain/enterprise/writes/restoreAccessSafety';
import { completePage } from '../common/pagedRead';

export interface JiraResponse { readonly ok: boolean; readonly status: number; readonly headers: { get(n: string): string | null }; json(): Promise<unknown> }
/** One HTTP exchange with the platform. A transport that cannot complete throws; the adapter maps that to an AMBIGUOUS outcome (the write may have been applied). */
export interface JiraTransport { request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JiraResponse> }
export interface RestoreAdapterDeps { readonly transport: JiraTransport; readonly nowMs: () => number; /** installation kill switch, read before EVERY write */ readonly allowWrites: () => Promise<boolean>;
  /** The installation's CURRENT restore-access policy (the adapter does not own it; a missing or failing provider refuses every access-granting plan). */
  readonly readPolicy?: () => Promise<PortOutcome<RestoreAccessPolicy>> }

const FIELD_ID = /^customfield_[0-9]{1,10}$/; const SCHEME_ID = /^[0-9]{1,10}$/; const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/; const ROLE_ID = /^[0-9]{1,10}$/;
export const PATHS = {
  restore: (id: string): string => `/rest/api/3/field/${id}/restore`,
  fieldTrashed: (id: string): string => `/rest/api/3/field/search/trashed?id=${id}&maxResults=1`,
  fieldActive: (id: string): string => `/rest/api/3/field/search?id=${id}&maxResults=1`,
  contexts: (id: string): string => `/rest/api/3/field/${id}/context?maxResults=${MAX_ASSOCIATION_IDS + 1}`,
  projects: (id: string): string => `/rest/api/3/field/${id}/association/project?maxResults=${MAX_ASSOCIATION_IDS + 1}`,
  screens: (id: string): string => `/rest/api/3/field/${id}/screens?maxResults=${MAX_ASSOCIATION_IDS + 1}`,
  scheme: (id: string): string => `/rest/api/3/permissionscheme/${id}`,
  grants: (id: string): string => `/rest/api/3/permissionscheme/${id}/permission`,
  role: (projectKey: string, roleId: string): string => `/rest/api/3/project/${projectKey}/role/${roleId}`,
  groupByName: (name: string): string => `/rest/api/3/group/bulk?groupName=${encodeURIComponent(name)}&maxResults=1`,
  groupById: (id: string): string => `/rest/api/3/group/bulk?groupId=${encodeURIComponent(id)}&maxResults=1`,
  projectRole: (id: string): string => `/rest/api/3/role/${id}`,
  applicationRole: (key: string): string => `/rest/api/3/applicationrole/${encodeURIComponent(key)}`,
  myAdmin: '/rest/api/3/mypermissions?permissions=ADMINISTER',
};
/** The complete set of requests this adapter can ever send. */
export const pathAllowed = (method: 'GET' | 'POST', path: string): boolean => typeof path === 'string' && path.length < 220 && (method === 'POST'
  ? /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/restore$/.test(path) || /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}\/permission$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/role\/[0-9]{1,10}$/.test(path)
  : /^\/rest\/api\/3\/field\/search(\/trashed)?\?id=customfield_[0-9]{1,10}&maxResults=1$/.test(path) || /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/(context|association\/project|screens)\?maxResults=[0-9]{1,3}$/.test(path)
    || /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}(\/permission)?$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/role\/[0-9]{1,10}$/.test(path)
    || /^\/rest\/api\/3\/project\/search\?startAt=[0-9]{1,6}&maxResults=50$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/permissionscheme$/.test(path)
    || /^\/rest\/api\/3\/group\/bulk\?(groupName|groupId)=[A-Za-z0-9%._~-]{1,300}&maxResults=1$/.test(path) || /^\/rest\/api\/3\/role\/[0-9]{1,10}$/.test(path) || /^\/rest\/api\/3\/applicationrole\/[A-Za-z0-9%._~-]{1,100}$/.test(path) || path === '/rest/api/3/mypermissions?permissions=ADMINISTER');

type Failure = Exclude<PortOutcome<never>, { status: 'OK' }>;
function classify(res: JiraResponse, nowMs: () => number): Failure | null {
  if (res.ok) return null;
  if (res.status === 401 || res.status === 403) return { status: 'FORBIDDEN' };
  if (res.status === 404) return { status: 'NOT_FOUND' };
  if (res.status === 409 || res.status === 400) return { status: 'CONFLICT' };
  if (res.status === 429) { const ra = parseRetryAfter(res.headers.get('Retry-After'), nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; }
  return { status: 'ERROR', transient: res.status >= 500 };
}
const isPathError = (e: unknown): boolean => e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED';
const READ_INCOMPLETE: Failure = { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' };   // the answer cannot be trusted as complete: UNKNOWN, never "none"
const FAIL_AMBIGUOUS: Failure = { status: 'ERROR', transient: true };   // transport threw or the body was unreadable: the write MAY have been applied; the engine reads back

export interface RestoreAdapter { readonly access: RestoreAccessPort; readonly fields: FieldRestoreWritePort; readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort; /** idempotency keys this instance has already sent a write for (diagnostics and tests) */ sentKeys(): readonly string[] }

export function createJiraConfigRestoreAdapter(deps: RestoreAdapterDeps): RestoreAdapter {
  const sent = new Map<string, PortOutcome<null>>();
  const send = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<JiraResponse> => {
    if (!pathAllowed(method, path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
    return deps.transport.request(method, path, body);
  };
  /** The one gate every write passes: kill switch, then at-most-one send per idempotency key in this instance. */
  async function guardedWrite(key: string, path: string, body: unknown): Promise<PortOutcome<null>> {
    if (!pathAllowed('POST', path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
    const prior = sent.get(key); if (prior && prior.status === 'OK') return prior;   // already sent and accepted under this key: never a second POST
    let allowed: boolean; try { allowed = await deps.allowWrites(); } catch { return { status: 'FORBIDDEN' }; }   // an unreadable switch is a closed switch
    if (!allowed) return { status: 'FORBIDDEN' };
    try { const r = await send('POST', path, body); const f = classify(r, deps.nowMs); const out: PortOutcome<null> = f ?? { status: 'OK', value: null }; sent.set(key, out); return out; }
    catch (e) { if (isPathError(e)) throw e; sent.set(key, FAIL_AMBIGUOUS); return FAIL_AMBIGUOUS; }
  }
  const json = async (r: JiraResponse): Promise<unknown | undefined> => { try { return await r.json(); } catch { return undefined; } };   // undefined = unreadable body; callers map it to a typed failure

  /** null = the COMPLETE page holds no such field; 'UNKNOWN' = the page cannot be trusted (malformed, partial, contradictory pagination): never read as "absent". */
  const firstName = (body: unknown, id: string): string | null | 'UNKNOWN' => {
    const pg = completePage(body); if (!pg.ok) return 'UNKNOWN';
    const hit = (pg.values as { id?: unknown; name?: unknown }[]).find((x) => x && x.id === id); return hit && typeof hit.name === 'string' ? hit.name : null;
  };
  const fields: FieldRestoreWritePort = {
    async readField(fieldId): Promise<PortOutcome<FieldState>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      try {
        const t = await send('GET', PATHS.fieldTrashed(fieldId)); const tc = classify(t, deps.nowMs); if (tc) return tc;
        const tb = await json(t); if (tb === undefined) return FAIL_AMBIGUOUS; const tn = firstName(tb, fieldId); if (tn === 'UNKNOWN') return READ_INCOMPLETE; if (tn !== null) return { status: 'OK', value: { state: 'TRASHED', name: tn } };
        const a = await send('GET', PATHS.fieldActive(fieldId)); const ac = classify(a, deps.nowMs); if (ac) return ac;
        const ab = await json(a); if (ab === undefined) return FAIL_AMBIGUOUS; const an = firstName(ab, fieldId); if (an === 'UNKNOWN') return READ_INCOMPLETE;
        return { status: 'OK', value: an !== null ? { state: 'ACTIVE', name: an } : { state: 'ABSENT', name: '' } };
      } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
    },
    async readAssociations(fieldId): Promise<PortOutcome<FieldAssociations>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const one = async (path: string, pick: (v: any) => unknown): Promise<readonly string[] | null | 'LIMIT'> => {
        try {
          const r = await send('GET', path); if (r.status === 429) return 'LIMIT'; if (!r.ok) return null;
          const pg = completePage(await json(r)); if (!pg.ok) return null;   // malformed, partial, misleadingly empty or contradictory pagination: UNKNOWN, never "none"
          return pg.values.map(pick).filter((x): x is string | number => typeof x === 'string' || typeof x === 'number').map(String).slice(0, MAX_ASSOCIATION_IDS + 1);
        } catch (e) { if (isPathError(e)) throw e; return null; }   // null = UNKNOWN, a different statement from an empty list
      };
      const c = await one(PATHS.contexts(fieldId), (v) => v?.id), p = await one(PATHS.projects(fieldId), (v) => v?.projectId ?? v?.id), s = await one(PATHS.screens(fieldId), (v) => v?.id);
      if (c === 'LIMIT' || p === 'LIMIT' || s === 'LIMIT') return { status: 'RATE_LIMITED', retryAfterSec: null };
      return { status: 'OK', value: { contextIds: c, projectIds: p, screenIds: s } };
    },
    async restoreField(fieldId, idempotencyKey): Promise<PortOutcome<null>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      return guardedWrite(idempotencyKey, PATHS.restore(fieldId), undefined);
    },
  };

  // ---- permission scheme grants (ADD only)
  interface RawGrant { permission?: unknown; holder?: { type?: unknown; parameter?: unknown; value?: unknown } }
  const matches = (g: RawGrant, want: Grant): boolean => grantMatches(g, want);
  async function readSchemeView(schemeId: string, grant: Grant): Promise<PortOutcome<SchemeView>> {
    if (!SCHEME_ID.test(schemeId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
    try {
      const s = await send('GET', PATHS.scheme(schemeId)); if (s.status === 404) return { status: 'OK', value: { exists: false, name: '', grantPresent: false, holdersForPermission: 0, personHoldersForPermission: 0, grantsDigest: '' } };
      const sc = classify(s, deps.nowMs); if (sc) return sc; const sb = (await json(s)) as { name?: unknown } | null | undefined; if (sb === undefined) return FAIL_AMBIGUOUS;
      const g = await send('GET', PATHS.grants(schemeId)); const gc = classify(g, deps.nowMs); if (gc) return gc;
      const gb = (await json(g)) as { permissions?: RawGrant[] } | null | undefined; if (!gb || !Array.isArray(gb.permissions) || !gb.permissions.every((x) => x && typeof x.permission === 'string' && x.holder && typeof x.holder.type === 'string')) return READ_INCOMPLETE;   // an unparseable grant list is not "no grants"
      const forPerm = gb.permissions.filter((x) => x.permission === grant.permission); const persons = forPerm.filter((x) => x.holder?.type === 'user').length;
      const lines = forPerm.filter((x) => x.holder?.type !== 'user').map((x) => `${String(x.holder?.type)}|${String(x.holder?.parameter ?? '')}`).sort();   // person holders never enter the digest: only their number does
      return { status: 'OK', value: { exists: true, name: typeof sb?.name === 'string' ? sb.name : '', grantPresent: gb.permissions.some((x) => matches(x, grant)), matchCount: gb.permissions.filter((x) => matches(x, grant)).length, matchedGrantId: ((): string | null => { const h = gb.permissions.filter((x) => matches(x, grant)); const id = (h[0] as { id?: unknown } | undefined)?.id; return h.length === 1 && (typeof id === 'number' || typeof id === 'string') ? String(id) : null; })(), holdersForPermission: forPerm.length, personHoldersForPermission: persons, grantsDigest: sha256Hex(`ft-scheme-grants:v1\n${grant.permission}\n${lines.join('\n')}\n#persons=${persons}`).slice(0, 32) } };
    } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
  }
  const permissions: PermissionSchemeWritePort = {
    readScheme: readSchemeView,
    async addGrant(schemeId, grant, key): Promise<PortOutcome<null>> {
      const cur = await readSchemeView(schemeId, grant); if (cur.status !== 'OK') return cur; if (!cur.value.exists) return { status: 'NOT_FOUND' };
      if (cur.value.grantPresent) return { status: 'OK', value: null };   // read-before-write: nothing to add; the engine's read-back still decides
      return guardedWrite(key, PATHS.grants(schemeId), { holder: { type: grant.holder.type, parameter: grant.holder.parameter }, permission: grant.permission });
    },
    async removeGrant(): Promise<PortOutcome<null>> { return { status: 'FORBIDDEN' }; },   // a restore never removes; no removing request exists in this adapter
  };

  // ---- project role group actors (ADD only; POST adds; the verb that REPLACES the actor set is not expressible)
  interface RawActor { type?: unknown; actorGroup?: { name?: unknown; groupId?: unknown } }
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const groupHit = (a: RawActor, g: string): boolean => a.type === 'atlassian-group-role-actor' && (a.actorGroup?.groupId === g || a.actorGroup?.name === g);
  async function readRoleView(projectKey: string, roleId: string, groupId: string): Promise<PortOutcome<RoleView>> {
    if (!PROJECT_KEY.test(projectKey) || !ROLE_ID.test(roleId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
    try {
      const r = await send('GET', PATHS.role(projectKey, roleId)); if (r.status === 404) return { status: 'OK', value: { exists: false, name: '', groupActorPresent: false, groupActorCount: 0, personActorCount: 0, actorsDigest: '' } };
      const c = classify(r, deps.nowMs); if (c) return c; const b = (await json(r)) as { name?: unknown; actors?: RawActor[] } | null | undefined; if (!b || !Array.isArray(b.actors) || !b.actors.every((x) => x && typeof x.type === 'string')) return READ_INCOMPLETE;
      const groups = b.actors.filter((a) => a.type === 'atlassian-group-role-actor'); const persons = b.actors.length - groups.length;
      const lines = groups.map((a) => `${String(a.actorGroup?.groupId ?? '')}|${String(a.actorGroup?.name ?? '')}`).sort();
      return { status: 'OK', value: { exists: true, name: typeof b.name === 'string' ? b.name : '', groupActorPresent: b.actors.some((a) => groupHit(a, groupId)), groupActorCount: groups.length, personActorCount: persons, actorsDigest: sha256Hex(`ft-role-actors:v1\n${lines.join('\n')}\n#persons=${persons}`).slice(0, 32) } };
    } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
  }
  const roles: ProjectRoleWritePort = {
    readRole: readRoleView,
    async addGroupActor(projectKey, roleId, groupId, key): Promise<PortOutcome<null>> {
      const cur = await readRoleView(projectKey, roleId, groupId); if (cur.status !== 'OK') return cur; if (!cur.value.exists) return { status: 'NOT_FOUND' };
      if (cur.value.groupActorPresent) return { status: 'OK', value: null };
      return guardedWrite(key, PATHS.role(projectKey, roleId), GUID.test(groupId) ? { groupId: [groupId] } : { group: [groupId] });
    },
    async removeGroupActor(): Promise<PortOutcome<null>> { return { status: 'FORBIDDEN' }; },
  };
  // ---- current-authorisation reads (policy provider, holder existence, acting administrator's right). Reads only.
  const GROUP_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const scheme = createSchemeProjectsReader(async (path): Promise<PortOutcome<unknown>> => {
    let r: JiraResponse; try { r = await send('GET', path); } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
    const c = classify(r, deps.nowMs); if (c) return c; const b = await json(r); return b === undefined ? FAIL_AMBIGUOUS : { status: 'OK', value: b };
  });
  const access: RestoreAccessPort = {
    scheme,
    async readPolicy() { if (!deps.readPolicy) return { status: 'ERROR', transient: false, detail: 'NO_POLICY_PROVIDER' }; try { return await deps.readPolicy(); } catch { return { status: 'ERROR', transient: true }; } },
    async holderExistsNow(kind: HolderKind, parameter: string): Promise<PortOutcome<boolean>> {
      try {
        if (kind === 'group') {
          const r = await send('GET', GROUP_GUID.test(parameter) ? PATHS.groupById(parameter) : PATHS.groupByName(parameter)); const c = classify(r, deps.nowMs); if (c) return c;
          const pg = completePage(await json(r)); if (!pg.ok) return READ_INCOMPLETE;
          return { status: 'OK', value: (pg.values as { name?: unknown; groupId?: unknown }[]).some((g) => g && (g.name === parameter || g.groupId === parameter)) };
        }
        if (kind === 'projectRole' && !/^[0-9]{1,10}$/.test(parameter)) return { status: 'OK', value: false };
        const r = await send('GET', kind === 'projectRole' ? PATHS.projectRole(parameter) : PATHS.applicationRole(parameter));
        if (r.status === 404) return { status: 'OK', value: false }; const c = classify(r, deps.nowMs); if (c) return c; return { status: 'OK', value: true };
      } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
    },
    async actorMayAdminister(): Promise<PortOutcome<boolean>> {
      try {
        const r = await send('GET', PATHS.myAdmin); const c = classify(r, deps.nowMs); if (c) return c;
        const b = (await json(r)) as { permissions?: { ADMINISTER?: { havePermission?: unknown } } } | null | undefined; const h = b?.permissions?.ADMINISTER?.havePermission;
        return typeof h === 'boolean' ? { status: 'OK', value: h } : READ_INCOMPLETE;
      } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
    },
  };
  return { access, fields, permissions, roles, sentKeys: () => [...sent.keys()].sort() };
}
