/**
 * SYNTHETIC in-memory Jira for the OPS-JOURNEY (R77): custom fields with usage lists, paged field search, field trash. Implements the `JiraTransport` of variants/write-config-restore. No network, no customer data.
 * Fault injection per call: a status, THROW (nothing applied), APPLY_THEN_THROW (applied, connection dropped); `trashNoop` makes the trash call answer 204 without changing anything.
 */
import { page } from './syntheticJira.mts';
import type { JiraResponse, JiraTransport } from '../../../variants/write-config-restore/jiraConfigRestorePort';

export interface JCall { readonly n: number; readonly method: 'GET' | 'POST'; readonly path: string }
export type JFault = { status: number; headers?: Record<string, string> } | 'THROW' | 'APPLY_THEN_THROW' | undefined;
interface JField { name: string; type: string; state: 'ACTIVE' | 'TRASHED'; contexts: string[]; projects: string[]; screens: string[] }
const resp = (status: number, body: unknown = {}, headers: Record<string, string> = {}): JiraResponse => ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => body });

export class JourneyJira implements JiraTransport {
  readonly fields = new Map<string, JField>(); readonly calls: JCall[] = []; readonly filters: { id: string; name: string; jql: string }[] = []; script: ((c: JCall) => JFault) | null = null; trashNoop = false;
  get trashPosts(): JCall[] { return this.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/trash')); }
  get posts(): JCall[] { return this.calls.filter((c) => c.method === 'POST'); }
  add(n: number, name: string, type: string, use: { contexts?: string[]; projects?: string[]; screens?: string[] } = {}, state: 'ACTIVE' | 'TRASHED' = 'ACTIVE'): this { this.fields.set(`customfield_${n}`, { name, type, state, contexts: use.contexts ?? [], projects: use.projects ?? [], screens: use.screens ?? [] }); return this; }
  stateOf(id: string): 'ACTIVE' | 'TRASHED' | 'ABSENT' { return this.fields.get(id)?.state ?? 'ABSENT'; }
  async request(method: 'GET' | 'POST', path: string): Promise<JiraResponse> {
    const call: JCall = { n: this.calls.length + 1, method, path }; this.calls.push(call);
    const f = this.script?.(call);
    if (f === 'THROW') throw new Error('socket hang up');
    if (f && typeof f === 'object') return resp(f.status, {}, f.headers ?? {});
    const out = this.handle(method, path);
    if (f === 'APPLY_THEN_THROW') throw new Error('socket hang up after apply');
    return out;
  }
  private handle(method: 'GET' | 'POST', path: string): JiraResponse {
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/rest\/api\/3\/field\/search\?type=custom&maxResults=50&startAt=([0-9]+)$/))) {
      const all = [...this.fields.entries()].filter(([, f]) => f.state === 'ACTIVE').sort((a, b) => Number(a[0].slice(12)) - Number(b[0].slice(12))); const s = Number(m[1]);
      const vs = all.slice(s, s + 50); return resp(200, { startAt: s, maxResults: 50, total: all.length, isLast: s + vs.length >= all.length, values: vs.map(([id, f]) => ({ id, name: f.name, schema: { custom: f.type } })) });
    }
    if ((m = path.match(/^\/rest\/api\/3\/field\/search(\/trashed)?\?id=(customfield_[0-9]+)&maxResults=1$/))) { const f = this.fields.get(m[2]); const want = m[1] ? 'TRASHED' : 'ACTIVE'; return resp(200, page(f && f.state === want ? [{ id: m[2], name: f.name }] : [], { maxResults: 1 })); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/(context|association\/project|screens)\?/))) { const f = this.fields.get(m[1]); if (!f) return resp(404); const l = m[2] === 'context' ? f.contexts.map((id) => ({ id })) : m[2] === 'screens' ? f.screens.map((id) => ({ id })) : f.projects.map((id) => ({ projectId: id })); return resp(200, page(l)); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/restore$/)) && method === 'POST') { const f = this.fields.get(m[1]); if (!f || f.state !== 'TRASHED') return resp(404); f.state = 'ACTIVE'; return resp(204); }
    if ((m = path.match(/^\/rest\/api\/3\/field\/(customfield_[0-9]+)\/trash$/)) && method === 'POST') { const f = this.fields.get(m[1]); if (!f || f.state !== 'ACTIVE') return resp(400); if (!this.trashNoop) f.state = 'TRASHED'; return resp(204); }
    if ((m = path.match(/^\/rest\/api\/3\/filter\/search\?expand=jql&startAt=([0-9]+)&maxResults=([0-9]+)$/))) { const st = Number(m[1]), mx = Number(m[2]); const vs = this.filters.slice(st, st + mx); return resp(200, { startAt: st, maxResults: mx, total: this.filters.length, isLast: st + vs.length >= this.filters.length, values: vs }); }
    return resp(404);
  }
}
