/**
 * SYNTHETIC in-memory Jira for the operational-execution tests (R77). Implements the `JiraTransport` of variants/write-config-restore with only the endpoints the adapter may call. No network, no customer data, no
 * production approval fields: every identifier is a synthetic fixture value. Fault injection: `script(call)` may answer a status, THROW (nothing applied) or APPLY_THEN_THROW (applied, then the connection drops).
 */
import type { JiraResponse, JiraTransport } from '../../../variants/write-config-restore/jiraConfigRestorePort';

export interface Call { readonly n: number; readonly method: 'GET' | 'POST'; readonly path: string; readonly body?: unknown }
export type Fault = { status: number; headers?: Record<string, string> } | 'THROW' | 'APPLY_THEN_THROW' | 'APPLY_THEN_500' | undefined;
interface Fld { state: 'TRASHED' | 'ACTIVE'; name: string }
interface Grant { id: number; permission: string; holder: { type: string; parameter: string } }
interface Actor { type: string; actorGroup?: { name: string; groupId: string }; actorUser?: { accountId: string } }
const resp = (status: number, body: unknown = {}, headers: Record<string, string> = {}): JiraResponse => ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => body });

export class SyntheticJira implements JiraTransport {
  readonly fields = new Map<string, Fld>(); readonly schemes = new Map<string, { name: string; grants: Grant[] }>(); readonly roles = new Map<string, { name: string; actors: Actor[] }>();
  readonly calls: Call[] = []; script: ((c: Call) => Fault) | null = null; private nextGrant = 1;
  get posts(): Call[] { return this.calls.filter((c) => c.method === 'POST'); }
  addField(id: string, state: 'TRASHED' | 'ACTIVE' = 'TRASHED', name = `Synthetic field ${id}`): this { this.fields.set(id, { state, name }); return this; }
  addScheme(id: string, name = 'Synthetic scheme'): this { this.schemes.set(id, { name, grants: [{ id: this.nextGrant++, permission: 'BROWSE_PROJECTS', holder: { type: 'applicationRole', parameter: '' } }, { id: this.nextGrant++, permission: 'BROWSE_PROJECTS', holder: { type: 'user', parameter: 'synthetic-person-1' } }] }); return this; }
  addRole(key: string, roleId: string, name = 'Synthetic role'): this { this.roles.set(`${key}|${roleId}`, { name, actors: [{ type: 'atlassian-user-role-actor', actorUser: { accountId: 'synthetic-person-2' } }] }); return this; }
  hasGrant(scheme: string, permission: string, type: string, parameter: string): boolean { return !!this.schemes.get(scheme)?.grants.some((g) => g.permission === permission && g.holder.type === type && g.holder.parameter === parameter); }
  hasGroupActor(key: string, roleId: string, group: string): boolean { return !!this.roles.get(`${key}|${roleId}`)?.actors.some((a) => a.type === 'atlassian-group-role-actor' && (a.actorGroup?.name === group || a.actorGroup?.groupId === group)); }

  async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JiraResponse> {
    const call: Call = { n: this.calls.length + 1, method, path, ...(body === undefined ? {} : { body }) }; this.calls.push(call);
    const f = this.script?.(call);
    if (f === 'THROW') throw new Error('socket hang up');
    if (f && typeof f === 'object') return resp(f.status, {}, f.headers ?? {});
    const out = this.handle(method, path, body);
    if (f === 'APPLY_THEN_THROW') throw new Error('socket hang up after apply');
    if (f === 'APPLY_THEN_500') return resp(500);
    return out;
  }
  private handle(method: 'GET' | 'POST', path: string, body: unknown): JiraResponse {
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/rest\/api\/3\/field\/search(\/trashed)?\?id=(customfield_[0-9]+)&maxResults=1$/))) { const f = this.fields.get(m[2]); const want = m[1] ? 'TRASHED' : 'ACTIVE'; return resp(200, { values: f && f.state === want ? [{ id: m[2], name: f.name }] : [] }); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/restore$/)) && method === 'POST') { const f = this.fields.get(m[1]); if (!f || f.state !== 'TRASHED') return resp(404); f.state = 'ACTIVE'; return resp(204); }
    if (path.match(/^\/rest\/api\/3\/field\/customfield_[0-9]+\/(context|association\/project|screens)\?/)) return resp(200, { values: [{ id: '10001', projectId: '10000' }] });
    if ((m = path.match(/^\/rest\/api\/3\/permissionscheme\/([0-9]+)$/))) { const s = this.schemes.get(m[1]); return s ? resp(200, { id: m[1], name: s.name }) : resp(404); }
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
