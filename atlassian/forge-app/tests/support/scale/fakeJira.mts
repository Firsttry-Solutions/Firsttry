/**
 * Fake Jira Cloud REST v3 for the endpoints the collector uses (r64_scheduled_execution_feasibility.md section 1.1), serving a SyntheticTenant.
 * Never touches the network. Reproduces the pagination behaviours the product guards against and enforces the rate limits:
 *   - users/search: no total, short non-final pages on a deterministic share of pages, ends on an empty page,
 *   - project/search: honours startAt/maxResults (max 100), isLast and total, and lists only what the calling identity may see
 *     (the app identity does not see `hiddenFromApp` projects; the invoking administrator sees all, so coverage PARTIAL paths are reachable),
 *   - Jira points quota: 1 base + 1 per core object + 2 per identity/access object (ASSUMPTION about which objects are which, see pointsOf),
 *     an hourly pool that can be SHARED by several tenants (JiraQuotaPool), 429 with Retry-After to the next UTC hour, X-RateLimit-NearLimit under 20%,
 *   - burst limit per endpoint per virtual second (limit value is an ASSUMPTION, see limits.mts),
 *   - injected faults (faults.mts): 429, 5xx, timeout, truncated page, malformed body, duplicate page, empty-but-not-last page.
 * Every call is metered (calls, points, bytes, per endpoint) and advances virtual time by the endpoint's latency.
 */
import type { HarnessContext } from './context.mts';
import type { JiraFaultRule } from './faults.mts';
import { seedFor } from './prng.mts';
import type { SyntheticTenant } from './tenant.mts';

export interface LatencyProfile { users: number; projects: number; groups: number; schemeList: number; grants: number; mypermissions: number }
/** Calibrated on the measured staging run (r64_capacity_economics_model.md section 1.2): 0.171 s per users page, 0.219 s per project page, 0.161 s per group lookup, 0.212 s per grants call. */
export const STAGING_LATENCY: Readonly<LatencyProfile> = { users: 171, projects: 219, groups: 161, schemeList: 250, grants: 212, mypermissions: 150 };
export const scaleLatency = (p: LatencyProfile, factor: number): LatencyProfile => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v * factor])) as unknown as LatencyProfile;

const HOUR_MS = 3_600_000;

/** An hourly points pool. `scope: 'global'` is the documented default (one pool for ALL tenants of the app); share one instance between FakeJira instances to model that. */
export class JiraQuotaPool {
  private used = new Map<number, number>();
  constructor(readonly capacity: number, readonly scope: 'global' | 'tenant' = 'global') {}
  private hour(now: number): number { return Math.floor(now / HOUR_MS); }
  usedAt(now: number): number { return this.used.get(this.hour(now)) ?? 0; }
  remaining(now: number): number { return Math.max(0, this.capacity - this.usedAt(now)); }
  exhausted(now: number): boolean { return this.remaining(now) <= 0; }
  nearLimit(now: number): boolean { return this.remaining(now) < this.capacity * 0.2; }
  retryAfterSec(now: number): number { return Math.ceil(((this.hour(now) + 1) * HOUR_MS - now) / 1000); }
  charge(points: number, now: number): void { this.used.set(this.hour(now), this.usedAt(now) + points); }
  /** Pre-consumes points, as other tenants (or earlier runs) would have in the same hour. */
  preload(points: number, now: number): void { this.charge(points, now); }
}

export interface JiraResponse { ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<any>; text(): Promise<string> }

const response = (status: number, body: unknown, headers: Record<string, string> = {}, malformed = false): JiraResponse => {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (n: string) => lower[n.toLowerCase()] ?? null },
    json: async () => { if (malformed) throw new SyntaxError('Unexpected end of JSON input'); return JSON.parse(JSON.stringify(body)); },
    text: async () => (malformed ? '{"values":[{"id":"1' : JSON.stringify(body)),
  };
};

type Identity = 'app' | 'user';
interface Routed { label: string; latencyKey: keyof LatencyProfile; run: () => { status: number; body: any; headers?: Record<string, string> } }

/** Points for a response. ASSUMPTION (rate-limiting page: 1 base + 1 per core object + 2 per identity/access object): projects/schemes are core objects; accounts, groups, role entries and actors are identity/access objects. */
export function pointsOf(label: string, body: any): number {
  const n = (x: unknown) => (Array.isArray(x) ? x.length : 0);
  switch (label) {
    case 'users/search': return 1 + 2 * n(body);
    case 'user/groups': return 1 + 2 * n(body);
    case 'group/member': return 1 + 2 * n(body?.values);
    case 'project/{key}/securitylevel': return 1;
    case 'project/search': return 1 + n(body?.values);
    case 'permissionscheme': return 1 + n(body?.permissionSchemes);
    case 'project/{key}/permissionscheme': return 2;
    case 'project/{key}/role': return 1 + 2 * Object.keys(body ?? {}).length;
    case 'project/{key}/role/{id}': return 1 + 2 * n(body?.actors);
    case 'mypermissions': return 2;
    default: return 1;
  }
}

export interface FakeJiraOptions { latency?: LatencyProfile; pool?: JiraQuotaPool; burst?: boolean; name?: string }

export class FakeJira {
  readonly name: string;
  readonly latency: LatencyProfile;
  readonly pool: JiraQuotaPool;
  private readonly burst: boolean;
  private readonly lastBody = new Map<string, unknown>();
  private readonly perSecond = new Map<string, number>();

  /** R68 inventory: the field catalogue served by /field/search and /field/search/trashed (empty unless a test sets it). `failAfterPages` makes the field listing answer 500 after that many pages. */
  /** R77: the extended read endpoints (scopes absent from the shipped manifest). `scopeGranted` false = 403 like Jira without the scope; lists keyed by route label. */
  extended: { scopeGranted: boolean; lists: Record<string, unknown[]>; groupTotals: Record<string, number>; auditRecords: unknown[]; roles: unknown[]; calls: string[] } = { scopeGranted: false, lists: {}, groupTotals: {}, auditRecords: [], roles: [], calls: [] };
  fieldData: { filters: unknown[]; dashboards: unknown[]; groups: unknown[]; issueTypes: unknown[]; fields: unknown[]; trashed: unknown[]; failAfterPages: number | null; pagesServed: number; rateLimitAfterPages: number | null } = { filters: [], dashboards: [], groups: [], issueTypes: [], fields: [], trashed: [], failAfterPages: null, pagesServed: 0, rateLimitAfterPages: null };
  private current: SyntheticTenant;
  constructor(private readonly ctx: HarnessContext, tenant: SyntheticTenant, opts: FakeJiraOptions = {}) {
    this.current = tenant;
    this.name = opts.name ?? tenant.spec.name;
    this.latency = opts.latency ?? { ...STAGING_LATENCY };
    this.pool = opts.pool ?? new JiraQuotaPool(ctx.limits.jiraPointsPerHourGlobal, 'global');
    this.burst = opts.burst ?? true;
  }

  /** The tenant Jira currently serves. */
  get tenant(): SyntheticTenant { return this.current; }
  /** Swaps the served tenant (a Jira site that changed between two collections: drift, deleted or hidden projects). */
  setTenant(t: SyntheticTenant): void { this.current = t; }

  /** Harness switch for the HOSTED question: may the app identity (no user) read the grant endpoints? Default false (assumed refused). */
  appCanReadGrants = false;
  grantsAllowed(identity: string): boolean { return identity === 'user' || (this.appCanReadGrants && identity === 'app'); }
  asApp() { return { requestJira: (u: unknown, init?: unknown) => this.request('app', u, init) }; }
  asUser() { return { requestJira: (u: unknown, init?: unknown) => this.request('user', u, init) }; }

  private shortPage(startAt: number): boolean {
    const r = this.current.spec.shortPageRate;
    return r > 0 && seedFor(this.current.seed, 'shortpage', startAt) / 4294967296 < r;
  }

  private route(identity: Identity, path: string): Routed | null {
    const t = this.current;
    const url = new URL('http://jira.invalid' + path);
    const q = url.searchParams;
    const p = url.pathname;
    let m: RegExpMatchArray | null;
    if (p === '/rest/api/3/mypermissions') return { label: 'mypermissions', latencyKey: 'mypermissions', run: () => ({ status: 200, body: { permissions: { ADMINISTER: { havePermission: identity === 'user' && t.invokerIsAdmin } } } }) };
    if (p === '/rest/api/3/users/search') {
      return { label: 'users/search', latencyKey: 'users', run: () => {
        const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 1000);
        const size = this.shortPage(startAt) ? Math.max(1, Math.floor(max * 0.6)) : max;
        return { status: 200, body: t.accounts.slice(startAt, startAt + size).map((a) => ({ accountId: a.accountId, accountType: a.accountType, active: a.active })) };
      } };
    }
    if (p === '/rest/api/3/issuetype') return { label: 'issuetype', latencyKey: 'projects', run: () => (identity !== 'user' ? { status: 403, body: {} } : { status: 200, body: this.fieldData.issueTypes }) };
    if (p === '/rest/api/3/filter/search' || p === '/rest/api/3/dashboard/search') {
      const list = p.includes('filter') ? this.fieldData.filters : this.fieldData.dashboards;
      return { label: 'filter-dashboard/search', latencyKey: 'groups', run: () => {
        if (identity !== 'user') return { status: 403, body: {} };
        const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 50);
        const values = list.slice(startAt, startAt + max);
        return { status: 200, body: { startAt, maxResults: max, total: list.length, isLast: startAt + values.length >= list.length, values } };
      } };
    }
    if (p === '/rest/api/3/group/bulk') {
      return { label: 'group/bulk', latencyKey: 'groups', run: () => {
        if (identity !== 'user') return { status: 403, body: {} };
        const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 100);
        const values = this.fieldData.groups.slice(startAt, startAt + max);
        return { status: 200, body: { startAt, maxResults: max, total: this.fieldData.groups.length, isLast: startAt + values.length >= this.fieldData.groups.length, values } };
      } };
    }
    if (p === '/rest/api/3/field/search' || p === '/rest/api/3/field/search/trashed') {
      const list = p.endsWith('/trashed') ? this.fieldData.trashed : this.fieldData.fields;
      return { label: 'field/search', latencyKey: 'projects', run: () => {
        if (identity !== 'user') return { status: 403, body: {} };
        const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 100);
        if (this.fieldData.rateLimitAfterPages !== null && this.fieldData.pagesServed >= this.fieldData.rateLimitAfterPages) return { status: 429, body: {}, headers: { 'retry-after': '120' } };
        if (this.fieldData.failAfterPages !== null && this.fieldData.pagesServed >= this.fieldData.failAfterPages) return { status: 500, body: {} };
        this.fieldData.pagesServed++;
        const values = list.slice(startAt, startAt + max);
        return { status: 200, body: { startAt, maxResults: max, total: list.length, isLast: startAt + values.length >= list.length, values } };
      } };
    }
    const EXT: Array<[RegExp, string]> = [[/^\/rest\/api\/3\/workflows\/search$/, 'workflows'], [/^\/rest\/api\/3\/workflowscheme$/, 'workflowSchemes'], [/^\/rest\/api\/3\/issuetypescheme$/, 'issueTypeSchemes'], [/^\/rest\/api\/3\/screens$/, 'screens'], [/^\/rest\/api\/3\/screenscheme$/, 'screenSchemes'], [/^\/rest\/api\/3\/notificationscheme$/, 'notificationSchemes']];
    for (const [re, key] of EXT) if (re.test(p)) return { label: 'ext/' + key, latencyKey: 'groups', run: () => {
      this.extended.calls.push(path); if (identity !== 'user' || !this.extended.scopeGranted) return { status: 403, body: {} };
      const list = this.extended.lists[key] ?? []; const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 100); const values = list.slice(startAt, startAt + max);
      return { status: 200, body: { startAt, maxResults: max, total: list.length, isLast: startAt + values.length >= list.length, values } };
    } };
    if ((m = p.match(/^\/rest\/api\/3\/field\/([^/]+)\/context$/))) return { label: 'ext/fieldContexts', latencyKey: 'groups', run: () => {
      this.extended.calls.push(path); if (identity !== 'user' || !this.extended.scopeGranted) return { status: 403, body: {} };
      const list = this.extended.lists['fieldContexts:' + m![1]] ?? []; return { status: 200, body: { startAt: 0, maxResults: 50, total: list.length, isLast: true, values: list } };
    } };
    if (p === '/rest/api/3/applicationrole') return { label: 'ext/applicationrole', latencyKey: 'groups', run: () => { this.extended.calls.push(path); return identity !== 'user' || !this.extended.scopeGranted ? { status: 403, body: {} } : { status: 200, body: this.extended.roles }; } };
    if (p === '/rest/api/3/group/member' && q.has('groupname')) {
      // R77 EFFCOV-DEEPER: members of one group by NAME, paged by startAt/maxResults (max 50), visible to the invoking administrator only.
      return { label: 'group/member', latencyKey: 'groups', run: () => {
        if (identity !== 'user') return { status: 403, body: {} };
        const gi = t.groups.indexOf(String(q.get('groupname')));
        if (gi < 0) return { status: 404, body: {} };
        const all = t.accounts.filter((a) => a.groupIdx.includes(gi)); const startAt = Math.max(0, Number(q.get('startAt') ?? 0)); const max = Math.min(50, Math.max(1, Number(q.get('maxResults') ?? 50)));
        const values = all.slice(startAt, startAt + max).map((a) => ({ accountId: a.accountId, accountType: a.accountType, active: a.active, displayName: `Member ${a.accountId.slice(0, 6)}` }));
        return { status: 200, body: { startAt, maxResults: max, total: all.length, isLast: startAt + values.length >= all.length, values } };
      } };
    }
    if (p === '/rest/api/3/group/member') return { label: 'ext/group/member', latencyKey: 'groups', run: () => { this.extended.calls.push(path); const g = String(q.get('groupId') ?? ''); return identity !== 'user' || !this.extended.scopeGranted ? { status: 403, body: {} } : g in this.extended.groupTotals ? { status: 200, body: { startAt: 0, maxResults: 1, total: this.extended.groupTotals[g], isLast: false, values: [{ accountId: 'SYN_member', displayName: 'Member Name', emailAddress: 'm@example.com' }] } } : { status: 404, body: {} }; } };
    if (p === '/rest/api/3/auditing/record') return { label: 'ext/auditing', latencyKey: 'groups', run: () => {
      this.extended.calls.push(path); if (identity !== 'user' || !this.extended.scopeGranted) return { status: 403, body: {} };
      const off = Number(q.get('offset') ?? 0), lim = Math.min(Number(q.get('limit') ?? 1000), 1000); return { status: 200, body: { offset: off, limit: lim, total: this.extended.auditRecords.length, records: this.extended.auditRecords.slice(off, off + lim) } };
    } };
    if (p === '/rest/api/3/project/search') {
      return { label: 'project/search', latencyKey: 'projects', run: () => {
        const startAt = Number(q.get('startAt') ?? 0), max = Math.min(Number(q.get('maxResults') ?? 50), 100);
        const vis = t.visibleProjects(identity);
        const values = vis.slice(startAt, startAt + max).map((x) => ({ id: x.id, key: x.key, name: x.name, projectTypeKey: x.projectTypeKey, style: x.style, isPrivate: x.isPrivate, simplified: x.style === 'next-gen' }));
        return { status: 200, body: { self: 'https://x/rest/api/3/project/search', startAt, maxResults: max, total: vis.length, isLast: startAt + values.length >= vis.length, values } };
      } };
    }
    if (p === '/rest/api/3/user/groups') {
      return { label: 'user/groups', latencyKey: 'groups', run: () => {
        const a = t.accountById(String(q.get('accountId') ?? ''));
        if (!a) return { status: 404, body: {} };
        return { status: 200, body: a.groupIdx.map((g) => ({ name: t.groups[g], groupId: `g${g}` })) };
      } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/securitylevel$/))) {
      // R77 EFFCOV-DEEPER: every third project (by index) has two visible issue security levels; the others list none. Visible to the invoking administrator only.
      return { label: 'project/{key}/securitylevel', latencyKey: 'groups', run: () => {
        const proj = t.projectByKey(m![1]);
        if (identity !== 'user') return { status: 403, body: {} };
        if (!proj) return { status: 404, body: {} };
        return { status: 200, body: { levels: proj.index % 3 === 0 ? [{ id: `${10000 + proj.index}`, name: 'Internal only' }, { id: `${20000 + proj.index}`, name: 'Restricted' }] : [] } };
      } };
    }
    if (p === '/rest/api/3/permissionscheme') {
      return { label: 'permissionscheme', latencyKey: 'schemeList', run: () => (!this.grantsAllowed(identity) ? { status: 403, body: {} } : { status: 200, body: { permissionSchemes: t.schemes.map((s) => ({ id: s.id, name: s.name, permissions: s.permissions })) } }) };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/permissionscheme$/))) {
      return { label: 'project/{key}/permissionscheme', latencyKey: 'grants', run: () => {
        const proj = t.projectByKey(m![1]);
        if (!this.grantsAllowed(identity)) return { status: 403, body: {} };
        if (!proj) return { status: 404, body: {} };
        const s = t.schemeOfProject(proj);
        return { status: 200, body: { id: Number(s.id), name: s.name } };
      } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/role$/))) {
      return { label: 'project/{key}/role', latencyKey: 'grants', run: () => {
        const proj = t.projectByKey(m![1]);
        if (!this.grantsAllowed(identity)) return { status: 403, body: {} };
        if (!proj) return { status: 404, body: {} };
        return { status: 200, body: Object.fromEntries(t.roles.map((r) => [r.name, `https://x/rest/api/3/project/${proj.key}/role/${r.id}`])) };
      } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/role\/(\d+)$/))) {
      return { label: 'project/{key}/role/{id}', latencyKey: 'grants', run: () => {
        const proj = t.projectByKey(m![1]);
        const role = t.roles.find((r) => r.id === m![2]);
        if (!this.grantsAllowed(identity)) return { status: 403, body: {} };
        if (!proj || !role) return { status: 404, body: {} };
        return { status: 200, body: { id: Number(role.id), name: role.name, actors: t.actorsFor(proj, role.id) } };
      } };
    }
    return null;
  }

  private matchFault(label: string, identity: Identity): JiraFaultRule | null {
    for (const r of this.ctx.faults.jira) {
      const mm = r.match;
      if (mm.path && !mm.path.test(label)) continue;
      if (mm.identity && mm.identity !== identity) continue;
      r.seen++;
      const nth = mm.nth ?? 1, times = mm.times ?? 1;
      if (r.seen >= nth && r.fired < times) { r.fired++; return r; }
    }
    return null;
  }

  private async request(identity: Identity, u: unknown, _init?: unknown): Promise<JiraResponse> {
    const ctx = this.ctx;
    ctx.runner.assertAlive();
    const path = typeof u === 'string' ? u : String((u as any)?.value ?? u);
    const routed = this.route(identity, path);
    if (!routed) { ctx.meter.jiraCall('unknown', 404, 0, 0); return response(404, {}); }
    const { label, latencyKey, run } = routed;
    const now = () => ctx.clock.now();
    const latency = this.latency[latencyKey];
    const denied = (status: number, headers: Record<string, string>) => {
      ctx.meter.jiraCall(label, status, ctx.limits.jiraPointDeniedCost, 2);
      return response(status, {}, headers);
    };

    const fault = this.matchFault(label, identity);
    if (fault && fault.action.kind === 'timeout') {
      await ctx.clock.sleep(fault.action.afterMs ?? 30_000);
      ctx.runner.assertAlive();
      ctx.meter.jiraCall(label, 0, 0, 0);
      throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    }
    if (fault && fault.action.kind === '429') {
      await ctx.clock.sleep(latency);
      ctx.runner.assertAlive();
      return denied(429, { ...(fault.action.noRetryAfter ? {} : { 'retry-after': String(fault.action.retryAfterSec ?? this.pool.retryAfterSec(now())) }), 'ratelimit-reason': fault.action.reason ?? 'jira-quota-global-based', 'x-ratelimit-nearlimit': 'true' });
    }
    if (fault && fault.action.kind === '5xx') {
      await ctx.clock.sleep(latency);
      ctx.runner.assertAlive();
      return denied(fault.action.status ?? 503, {});
    }
    if (this.pool.exhausted(now())) {
      await ctx.clock.sleep(latency);
      ctx.runner.assertAlive();
      return denied(429, { 'retry-after': String(this.pool.retryAfterSec(now())), 'ratelimit-reason': this.pool.scope === 'global' ? 'jira-quota-global-based' : 'jira-quota-tenant-based', 'x-ratelimit-nearlimit': 'true' });
    }
    if (this.burst) {
      const k = `${label}|${Math.floor(now() / 1000)}`;
      const c = (this.perSecond.get(k) ?? 0) + 1;
      this.perSecond.set(k, c);
      if (c > ctx.limits.jiraBurstGetPerSecond) { await ctx.clock.sleep(latency); ctx.runner.assertAlive(); return denied(429, { 'retry-after': '1', 'ratelimit-reason': 'jira-burst-based' }); }
    }

    const ran = run(); let { status, body } = ran;
    let malformed = false;
    if (fault) {
      const a = fault.action;
      if (a.kind === 'truncated') {
        // the page is cut short but still claims what the full page would have claimed (isLast / total unchanged)
        if (Array.isArray(body)) body = body.slice(0, Math.max(0, Math.floor(body.length / 2)));
        else if (body?.values) body = { ...body, values: body.values.slice(0, Math.max(0, Math.floor(body.values.length / 2))) };
      } else if (a.kind === 'malformed') malformed = true;
      else if (a.kind === 'duplicate') { const prev = this.lastBody.get(`${identity}|${label}`); if (prev !== undefined) body = prev; }
      else if (a.kind === 'emptyNotLast' && body?.values) body = { ...body, values: [], isLast: false };
      else if (a.kind === 'oversized' && Array.isArray(body) && body.length > 0) body = body.map((r: any, i: number) => (i === 0 && r && typeof r === 'object' ? { ...r, displayName: 'X'.repeat(a.bytes) } : r));
      else if (a.kind === 'oversized' && body?.values?.length > 0) body = { ...body, values: body.values.map((r: any, i: number) => (i === 0 && r && typeof r === 'object' ? { ...r, displayName: 'X'.repeat(a.bytes), name: 'X'.repeat(a.bytes) } : r)) };
    }
    this.lastBody.set(`${identity}|${label}`, body);
    const points = status === 200 ? pointsOf(label, body) : 1;
    this.pool.charge(points, now());
    const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
    await ctx.clock.sleep(latency);
    ctx.runner.assertAlive();
    ctx.meter.jiraCall(label, status, points, bytes);
    const headers: Record<string, string> = { ...(this.pool.nearLimit(now()) ? { 'x-ratelimit-nearlimit': 'true' } : {}), ...(ran.headers ?? {}) };
    return response(status, body, headers, malformed);
  }
}

/** Tagged template standing in for `route` from '@forge/api'. */
export const route = (strings: TemplateStringsArray, ...values: unknown[]): { value: string } => ({ value: strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '') });

/** The shape vi.mock('@forge/api') must return. `getJira` is read at call time so a test can swap worlds between cases. */
export function apiModuleOf(getJira: () => FakeJira) {
  const api = { asApp: () => getJira().asApp(), asUser: () => getJira().asUser(), requestJira: (u: unknown, i?: unknown) => getJira().asApp().requestJira(u, i), route };
  return { default: api, api, route };
}
