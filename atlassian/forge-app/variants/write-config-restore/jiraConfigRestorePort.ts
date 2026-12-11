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
import type { Grant, PermissionSchemeWritePort, SchemeView } from '../../src/domain/enterprise/writes/permissionScheme';
import type { ProjectRoleWritePort, RoleView } from '../../src/domain/enterprise/writes/projectRoleActors';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';

export interface JiraResponse { readonly ok: boolean; readonly status: number; readonly headers: { get(n: string): string | null }; json(): Promise<unknown> }
/** One HTTP exchange with the platform. A transport that cannot complete throws; the adapter maps that to an AMBIGUOUS outcome (the write may have been applied). */
export interface JiraTransport { request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JiraResponse> }
export interface RestoreAdapterDeps { readonly transport: JiraTransport; readonly nowMs: () => number; /** installation kill switch, read before EVERY write */ readonly allowWrites: () => Promise<boolean> }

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
};
/** The complete set of requests this adapter can ever send. */
export const pathAllowed = (method: 'GET' | 'POST', path: string): boolean => typeof path === 'string' && path.length < 220 && (method === 'POST'
  ? /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/restore$/.test(path) || /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}\/permission$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/role\/[0-9]{1,10}$/.test(path)
  : /^\/rest\/api\/3\/field\/search(\/trashed)?\?id=customfield_[0-9]{1,10}&maxResults=1$/.test(path) || /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/(context|association\/project|screens)\?maxResults=[0-9]{1,3}$/.test(path)
    || /^\/rest\/api\/3\/permissionscheme\/[0-9]{1,10}(\/permission)?$/.test(path) || /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,9}\/role\/[0-9]{1,10}$/.test(path));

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
const FAIL_AMBIGUOUS: Failure = { status: 'ERROR', transient: true };   // transport threw or the body was unreadable: the write MAY have been applied; the engine reads back

export interface RestoreAdapter { readonly fields: FieldRestoreWritePort; readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort; /** idempotency keys this instance has already sent a write for (diagnostics and tests) */ sentKeys(): readonly string[] }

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

  const firstName = (body: unknown, id: string): string | null => {
    const v = (body as { values?: { id?: unknown; name?: unknown }[] } | null)?.values; const hit = Array.isArray(v) ? v.find((x) => x && x.id === id) : undefined;
    return hit && typeof hit.name === 'string' ? hit.name : null;
  };
  const fields: FieldRestoreWritePort = {
    async readField(fieldId): Promise<PortOutcome<FieldState>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      try {
        const t = await send('GET', PATHS.fieldTrashed(fieldId)); const tc = classify(t, deps.nowMs); if (tc) return tc;
        const tb = await json(t); if (tb === undefined) return FAIL_AMBIGUOUS; const tn = firstName(tb, fieldId); if (tn !== null) return { status: 'OK', value: { state: 'TRASHED', name: tn } };
        const a = await send('GET', PATHS.fieldActive(fieldId)); const ac = classify(a, deps.nowMs); if (ac) return ac;
        const ab = await json(a); if (ab === undefined) return FAIL_AMBIGUOUS; const an = firstName(ab, fieldId);
        return { status: 'OK', value: an !== null ? { state: 'ACTIVE', name: an } : { state: 'ABSENT', name: '' } };
      } catch (e) { if (isPathError(e)) throw e; return FAIL_AMBIGUOUS; }
    },
    async readAssociations(fieldId): Promise<PortOutcome<FieldAssociations>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const one = async (path: string, pick: (v: any) => unknown): Promise<readonly string[] | null | 'LIMIT'> => {
        try {
          const r = await send('GET', path); if (r.status === 429) return 'LIMIT'; if (!r.ok) return null;
          const body = (await json(r)) as { values?: unknown[] } | null | undefined; if (!body || !Array.isArray(body.values)) return null;
          return body.values.map(pick).filter((x): x is string | number => typeof x === 'string' || typeof x === 'number').map(String).slice(0, MAX_ASSOCIATION_IDS + 1);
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
  const matches = (g: RawGrant, want: Grant): boolean => g.permission === want.permission && g.holder?.type === want.holder.type && String(g.holder?.parameter ?? '') === want.holder.parameter;
  async function readSchemeView(schemeId: string, grant: Grant): Promise<PortOutcome<SchemeView>> {
    if (!SCHEME_ID.test(schemeId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
    try {
      const s = await send('GET', PATHS.scheme(schemeId)); if (s.status === 404) return { status: 'OK', value: { exists: false, name: '', grantPresent: false, holdersForPermission: 0, personHoldersForPermission: 0, grantsDigest: '' } };
      const sc = classify(s, deps.nowMs); if (sc) return sc; const sb = (await json(s)) as { name?: unknown } | null | undefined; if (sb === undefined) return FAIL_AMBIGUOUS;
      const g = await send('GET', PATHS.grants(schemeId)); const gc = classify(g, deps.nowMs); if (gc) return gc;
      const gb = (await json(g)) as { permissions?: RawGrant[] } | null | undefined; if (!gb || !Array.isArray(gb.permissions)) return FAIL_AMBIGUOUS;
      const forPerm = gb.permissions.filter((x) => x.permission === grant.permission); const persons = forPerm.filter((x) => x.holder?.type === 'user').length;
      const lines = forPerm.filter((x) => x.holder?.type !== 'user').map((x) => `${String(x.holder?.type)}|${String(x.holder?.parameter ?? '')}`).sort();   // person holders never enter the digest: only their number does
      return { status: 'OK', value: { exists: true, name: typeof sb?.name === 'string' ? sb.name : '', grantPresent: gb.permissions.some((x) => matches(x, grant)), holdersForPermission: forPerm.length, personHoldersForPermission: persons, grantsDigest: sha256Hex(`ft-scheme-grants:v1\n${grant.permission}\n${lines.join('\n')}\n#persons=${persons}`).slice(0, 32) } };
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
      const c = classify(r, deps.nowMs); if (c) return c; const b = (await json(r)) as { name?: unknown; actors?: RawActor[] } | null | undefined; if (!b || !Array.isArray(b.actors)) return FAIL_AMBIGUOUS;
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
  return { fields, permissions, roles, sentKeys: () => [...sent.keys()].sort() };
}
