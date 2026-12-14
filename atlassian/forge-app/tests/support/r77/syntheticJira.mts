/**
 * SYNTHETIC in-memory Jira for the operational-execution tests (R77). Implements the `JiraTransport` of variants/write-config-restore with only the endpoints the adapter may call. No network, no customer data, no
 * production approval fields: every identifier is a synthetic fixture value. Fault injection: `script(call)` may answer a status, THROW (nothing applied) or APPLY_THEN_THROW (applied, then the connection drops).
 */
import type { JiraResponse, JiraTransport } from '../../../variants/write-config-restore/jiraConfigRestorePort';

export interface Call { readonly n: number; readonly method: 'GET' | 'POST' | 'DELETE'; readonly path: string; readonly body?: unknown }
export type Fault = { status: number; headers?: Record<string, string>; body?: unknown } | 'THROW' | 'APPLY_THEN_THROW' | 'APPLY_THEN_500' | undefined;
interface Fld { state: 'TRASHED' | 'ACTIVE'; name: string }
interface Grant { id: number; permission: string; holder: { type: string; parameter: string } }
interface Actor { type: string; actorGroup?: { name: string; groupId: string }; actorUser?: { accountId: string } }
/** A COMPLETE single page in the platform's paginated bean shape. */
export const page = (values: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({ startAt: 0, maxResults: 101, total: values.length, isLast: true, values, ...over });
const resp = (status: number, body: unknown = {}, headers: Record<string, string> = {}): JiraResponse => ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => body });

export class SyntheticJira implements JiraTransport {
  readonly fields = new Map<string, Fld>(); readonly schemes = new Map<string, { name: string; grants: Grant[] }>(); readonly roles = new Map<string, { name: string; actors: Actor[] }>();
  readonly groups = new Set<string>(['restored-group', 'restored-actors']); readonly projectRoles = new Set<string>(['10002']); readonly appRoles = new Set<string>(); mayAdminister = true; deleteNoop = false;
  /** per-field exposure lists (contexts, projects, screens); default: exposed everywhere */ readonly exposure = new Map<string, { contexts: string[]; projects: string[]; screens: string[] }>();
  readonly filters: { id: string; name: string; jql: string }[] = [];
  /** project key -> permission scheme id (projects using a scheme) */ readonly projects = new Map<string, string>();
  readonly calls: Call[] = []; script: ((c: Call) => Fault) | null = null; private nextGrant = 1;
  get posts(): Call[] { return this.calls.filter((c) => c.method === 'POST'); }
  get deletes(): Call[] { return this.calls.filter((c) => c.method === 'DELETE'); }
  addField(id: string, state: 'TRASHED' | 'ACTIVE' = 'TRASHED', name = `Synthetic field ${id}`): this { this.fields.set(id, { state, name }); return this; }
  addScheme(id: string, name = 'Synthetic scheme'): this { this.schemes.set(id, { name, grants: [{ id: this.nextGrant++, permission: 'BROWSE_PROJECTS', holder: { type: 'applicationRole', parameter: '' } }, { id: this.nextGrant++, permission: 'BROWSE_PROJECTS', holder: { type: 'user', parameter: 'synthetic-person-1' } }] }); return this; }
  addProject(key: string, schemeId: string): this { this.projects.set(key, schemeId); return this; }
  /** a group grant on an existing scheme (the removal tests start from grants that exist) */
  withGrant(schemeId: string, permission: string, type: string, parameter: string): this { this.schemes.get(schemeId)!.grants.push({ id: this.nextGrant++, permission, holder: { type, parameter } }); return this; }
  withGroupActor(key: string, roleId: string, group: string): this { this.roles.get(`${key}|${roleId}`)!.actors.push({ type: 'atlassian-group-role-actor', actorGroup: { name: group, groupId: group } }); return this; }
  addRole(key: string, roleId: string, name = 'Synthetic role'): this { this.roles.set(`${key}|${roleId}`, { name, actors: [{ type: 'atlassian-user-role-actor', actorUser: { accountId: 'synthetic-person-2' } }] }); return this; }
  hasGrant(scheme: string, permission: string, type: string, parameter: string): boolean { return !!this.schemes.get(scheme)?.grants.some((g) => g.permission === permission && g.holder.type === type && g.holder.parameter === parameter); }
  hasGroupActor(key: string, roleId: string, group: string): boolean { return !!this.roles.get(`${key}|${roleId}`)?.actors.some((a) => a.type === 'atlassian-group-role-actor' && (a.actorGroup?.name === group || a.actorGroup?.groupId === group)); }

  async request(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<JiraResponse> {
    const call: Call = { n: this.calls.length + 1, method, path, ...(body === undefined ? {} : { body }) }; this.calls.push(call);
    const f = this.script?.(call);
    if (f === 'THROW') throw new Error('socket hang up');
    if (f && typeof f === 'object') return resp(f.status, f.body ?? {}, f.headers ?? {});
    const out = this.handle(method, path, body);
    if (f === 'APPLY_THEN_THROW') throw new Error('socket hang up after apply');
    if (f === 'APPLY_THEN_500') return resp(500);
    return out;
  }
  private handle(method: 'GET' | 'POST' | 'DELETE', path: string, body: unknown): JiraResponse {
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/rest\/api\/3\/field\/search(\/trashed)?\?id=(customfield_[0-9]+)&maxResults=1$/))) { const f = this.fields.get(m[2]); const want = m[1] ? 'TRASHED' : 'ACTIVE'; return resp(200, page(f && f.state === want ? [{ id: m[2], name: f.name }] : [], { maxResults: 1 })); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/restore$/)) && method === 'POST') { const f = this.fields.get(m[1]); if (!f || f.state !== 'TRASHED') return resp(404); f.state = 'ACTIVE'; return resp(204); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/(context|association\/project|screens)\?/))) {
      const e = this.exposure.get(m[1]) ?? { contexts: ['10001'], projects: ['10000'], screens: ['10010'] }; const l = m[2] === 'context' ? e.contexts : m[2] === 'screens' ? e.screens : e.projects;
      return resp(200, page(l.map((x) => ({ id: x, projectId: x }))));
    }
    if ((m = path.match(/^\/rest\/api\/3\/group\/bulk\?(groupName|groupId)=([^&]+)&maxResults=1$/))) { const g = decodeURIComponent(m[2]); return resp(200, page(this.groups.has(g) ? [{ name: g, groupId: g }] : [], { maxResults: 1 })); }
    if ((m = path.match(/^\/rest\/api\/3\/role\/([0-9]+)$/))) return this.projectRoles.has(m[1]) ? resp(200, { id: Number(m[1]) }) : resp(404);
    if ((m = path.match(/^\/rest\/api\/3\/applicationrole\/(.+)$/))) return this.appRoles.has(decodeURIComponent(m[1])) ? resp(200, { key: m[1] }) : resp(404);
    if (path === '/rest/api/3/mypermissions?permissions=ADMINISTER') return resp(200, { permissions: { ADMINISTER: { havePermission: this.mayAdminister } } });
    if ((m = path.match(/^\/rest\/api\/3\/filter\/search\?expand=jql&startAt=([0-9]+)&maxResults=([0-9]+)$/))) { const st = Number(m[1]), mx = Number(m[2]); const vs = this.filters.slice(st, st + mx); return resp(200, { startAt: st, maxResults: mx, total: this.filters.length, isLast: st + vs.length >= this.filters.length, values: vs }); }
    if ((m = path.match(/^\/rest\/api\/3\/project\/search\?startAt=([0-9]+)&maxResults=([0-9]+)$/))) { const st = Number(m[1]), mx = Number(m[2]); const ks = [...this.projects.keys()].sort(); return resp(200, { startAt: st, maxResults: mx, total: ks.length, isLast: st + mx >= ks.length, values: ks.slice(st, st + mx).map((key) => ({ key })) }); }
    if ((m = path.match(/^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]+)\/permissionscheme$/))) { const sid = this.projects.get(m[1]); return sid === undefined ? resp(404) : resp(200, { id: Number(sid), name: this.schemes.get(sid)?.name ?? 'scheme' }); }
    if ((m = path.match(/^\/rest\/api\/3\/permissionscheme\/([0-9]+)$/))) { const s = this.schemes.get(m[1]); return s ? resp(200, { id: m[1], name: s.name }) : resp(404); }
    if ((m = path.match(/^\/rest\/api\/3\/permissionscheme\/([0-9]+)\/permission\/([0-9]+)$/)) && method === 'DELETE') {
      const s = this.schemes.get(m[1]); if (!s) return resp(404); const i = s.grants.findIndex((g) => String(g.id) === m![2]); if (i < 0) return resp(404); if (!this.deleteNoop) s.grants.splice(i, 1); return resp(204);
    }
    if ((m = path.match(/^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]+)\/role\/([0-9]+)\?(group|groupId)=([^&]+)$/)) && method === 'DELETE') {
      const r = this.roles.get(`${m[1]}|${m[2]}`); if (!r) return resp(404); const g = decodeURIComponent(m[4]); const i = r.actors.findIndex((a) => a.type === 'atlassian-group-role-actor' && (a.actorGroup?.name === g || a.actorGroup?.groupId === g)); if (i < 0) return resp(404); if (!this.deleteNoop) r.actors.splice(i, 1); return resp(204);
    }
    if ((m = path.match(/^\/rest\/api\/3\/permissionscheme\/([0-9]+)\/permission$/))) {
      const s = this.schemes.get(m[1]); if (!s) return resp(404);
      if (method === 'GET') return resp(200, { permissions: s.grants.map((g) => ({ id: g.id, permission: g.permission, holder: { ...g.holder } })) });
      const b = body as { holder: { type: string; parameter: string }; permission: string }; s.grants.push({ id: this.nextGrant++, permission: b.permission, holder: { ...b.holder } }); return resp(201, { id: this.nextGrant - 1 });
    }
    if ((m = path.match(/^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]+)\/role\/([0-9]+)$/))) {
      const r = this.roles.get(`${m[1]}|${m[2]}`); if (!r) return resp(404);
      if (method === 'GET') return resp(200, { id: Number(m[2]), name: r.name, actors: r.actors });
      const b = body as { group?: string[]; groupId?: string[] }; for (const g of [...(b.group ?? []), ...(b.groupId ?? [])]) r.actors.push({ type: 'atlassian-group-role-actor', actorGroup: { name: g, groupId: g } }); return resp(200, { id: Number(m[2]), name: r.name, actors: r.actors });
    }
    return resp(404);
  }
}
