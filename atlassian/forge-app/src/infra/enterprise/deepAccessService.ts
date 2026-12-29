/**
 * Deep effective-access reads (R77 EFFCOV-DEEPER). Two LIVE, read-only, administrator-context reads joined with the STORED grant analysis of the newest committed deep collection:
 *  - personAccess: the groups of ONE person (GET user/groups) joined with the stored grant paths;
 *  - issueSecurityOverview: the security levels visible per project (GET project/{key}/securitylevel), bounded per call.
 * Nothing is written, nothing about the person is stored or logged. A refused, rate-limited or unreadable read is an explicit state and is never turned into "no access" or an empty list.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import type { ProjectAccess } from '../../domain/enterprise/grantAnalysis';
import { latestRun } from './inventoryService';
import { interpretMemberPage, groupGrants, MEMBER_PAGE_SIZE, MAX_MEMBER_PAGES, MAX_MEMBERS_RETURNED, MEMBER_TIME_BUDGET_MS } from '../../domain/enterprise/access/groupMembers';
import { interpretGroups, interpretLevels, personAccessOf, MAX_SECURITY_PROJECTS, type SecurityOutcome } from '../../domain/enterprise/access/personAccess';

export interface DeepReadPort { get(path: string): Promise<HttpResponseLike> }
export const SECURITY_TIME_BUDGET_MS = 15_000;

type Grants = { status: 'OK'; newerRunsSkipped: ReadonlyArray<{ runId: string; reason: string }>; runId: string; collectedAtUtc: string; complete: boolean; projects: ProjectAccess[]; notEvaluated: number } | { status: 'NOT_AVAILABLE'; reason: string; newerRunsSkipped: ReadonlyArray<{ runId: string; reason: string }> };
async function storedGrants(kv: KvStore): Promise<Grants> {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return { status: 'NOT_AVAILABLE', reason: r.reason, newerRunsSkipped: r.newerRunsSkipped };
  const g = r.snap.snapshot.accessGrants as { status: string; projects: ProjectAccess[]; projectsFailed: number };
  if (g.status === 'NOT_EVALUATED' || !Array.isArray(g.projects)) return { status: 'NOT_AVAILABLE', reason: 'GRANTS_NOT_EVALUATED', newerRunsSkipped: r.newerRunsSkipped };
  return { status: 'OK', newerRunsSkipped: r.newerRunsSkipped, runId: r.snap.probe.rec.runId, collectedAtUtc: r.snap.snapshot.collection.collectedAtUtc as string, complete: g.status === 'EVALUATED' && g.projectsFailed === 0, projects: g.projects, notEvaluated: g.projectsFailed };
}

export async function personAccess(kv: KvStore, port: DeepReadPort, accountId: string, projectKey: string | null) {
  const grants = await storedGrants(kv);
  if (grants.status === 'NOT_AVAILABLE') return { status: 'NOT_AVAILABLE' as const, reason: grants.reason, newerRunsSkipped: grants.newerRunsSkipped };   // no live call is made without stored grants to join
  if (projectKey !== null && !grants.projects.some((p) => p.key === projectKey)) return { status: 'PROJECT_NOT_EVALUATED' as const, reason: 'PROJECT_NOT_IN_EVALUATED_LIST', evidence: { runId: grants.runId, newerRunsSkipped: grants.newerRunsSkipped, collectedAtUtc: grants.collectedAtUtc } };
  let resp: HttpResponseLike;
  try { resp = await port.get(`/rest/api/3/user/groups?accountId=${encodeURIComponent(accountId)}`); } catch (e) { return { status: 'GROUPS_UNREADABLE' as const, reason: 'GROUPS_READ_FAILED', errorClass: e instanceof Error ? e.name : 'Error' }; }
  let body: unknown = null;
  if (resp.status === 200) { try { body = await resp.json(); } catch (e) { return { status: 'GROUPS_UNREADABLE' as const, reason: 'GROUPS_BODY_UNREADABLE', errorClass: e instanceof Error ? e.name : 'Error' }; } }
  const g = interpretGroups(resp.status, body, resp.headers.get('retry-after'));
  if (g.state !== 'COMPLETE') return { status: 'GROUPS_' + g.state as 'GROUPS_NOT_PERMITTED' | 'GROUPS_PERSON_NOT_FOUND' | 'GROUPS_RATE_LIMITED' | 'GROUPS_UNREADABLE', reason: g.state, retryAfterSeconds: 'retryAfterSeconds' in g ? g.retryAfterSeconds ?? null : null };
  const r = personAccessOf(accountId, g.groups, grants.projects, projectKey, grants.complete);
  return { ...r, evidence: { runId: grants.runId, newerRunsSkipped: grants.newerRunsSkipped, collectedAtUtc: grants.collectedAtUtc, projectsNotEvaluated: grants.notEvaluated } };
}

export async function issueSecurityOverview(kv: KvStore, port: DeepReadPort, keys: readonly string[] | null, offset: number, nowMs: () => number) {
  const grants = await storedGrants(kv);
  if (grants.status === 'NOT_AVAILABLE') return { status: 'NOT_AVAILABLE' as const, reason: grants.reason, newerRunsSkipped: grants.newerRunsSkipped };
  const known = grants.projects.map((p) => p.key).sort();
  const wanted = keys ? keys.filter((k) => known.includes(k)) : known.slice(offset, offset + MAX_SECURITY_PROJECTS);
  const skipped = keys ? keys.filter((k) => !known.includes(k)) : [];
  const t0 = nowMs(); const outcomes: SecurityOutcome[] = []; let stop: 'NOT_READ_RATE_LIMITED' | 'NOT_READ_OUT_OF_TIME' | null = null; let retryAfterSeconds: number | null = null;
  for (const k of wanted) {
    if (stop) { outcomes.push({ projectKey: k, state: stop }); continue; }
    if (nowMs() - t0 > SECURITY_TIME_BUDGET_MS) { stop = 'NOT_READ_OUT_OF_TIME'; outcomes.push({ projectKey: k, state: stop }); continue; }
    let resp: HttpResponseLike;
    try { resp = await port.get(`/rest/api/3/project/${encodeURIComponent(k)}/securitylevel`); } catch { outcomes.push({ projectKey: k, state: 'UNREADABLE' }); continue; }
    let body: unknown = null;
    if (resp.status === 200) { try { body = await resp.json(); } catch { outcomes.push({ projectKey: k, state: 'UNREADABLE' }); continue; } }
    const o = interpretLevels(k, resp.status, body);
    outcomes.push(o);
    if (o.state === 'NOT_READ_RATE_LIMITED') { stop = o.state; const n = Number(resp.headers.get('retry-after')); retryAfterSeconds = Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 3600) : null; }
  }
  const nextOffset = keys ? null : offset + MAX_SECURITY_PROJECTS < known.length ? offset + MAX_SECURITY_PROJECTS : null;
  const unread = outcomes.filter((o) => o.state === 'UNREADABLE' || o.state === 'NOT_READ_RATE_LIMITED' || o.state === 'NOT_READ_OUT_OF_TIME' || o.state === 'NOT_PERMITTED').length;
  return { status: (unread === 0 && skipped.length === 0 ? 'EVALUATED' : 'PARTIAL') as 'EVALUATED' | 'PARTIAL', evidence: { runId: grants.runId, newerRunsSkipped: grants.newerRunsSkipped, collectedAtUtc: grants.collectedAtUtc }, projectsKnown: known.length, outcomes, skippedKeys: skipped.slice(0, 25), nextOffset, retryAfterSeconds,
    summary: { withLevels: outcomes.filter((o) => o.state === 'LEVELS_VISIBLE').length, noneVisible: outcomes.filter((o) => o.state === 'NONE_VISIBLE').length, notRead: unread + outcomes.filter((o) => o.state === 'PROJECT_NOT_VISIBLE').length } };
}

/** Members of ONE group (live, paged, bounded, never stored) beside the stored grant paths that group holds. COMPLETE only when the last page was read inside the bounds; otherwise PARTIAL with counts. */
export async function groupMembers(kv: KvStore, port: DeepReadPort, groupName: string, nowMs: () => number) {
  const grants = await storedGrants(kv);
  if (grants.status === 'NOT_AVAILABLE') return { status: 'NOT_AVAILABLE' as const, reason: grants.reason, newerRunsSkipped: grants.newerRunsSkipped };   // no live call without stored grants to join
  const held = groupGrants(groupName, grants.projects);
  const t0 = nowMs(); const members: { ref: string; active: boolean; kind: string }[] = []; let total: number | null = null; let complete = false; let stop: 'MEMBERS_RATE_LIMITED' | 'MEMBERS_OUT_OF_TIME' | 'MEMBERS_PAGE_LIMIT' | null = null; let retryAfterSeconds: number | null = null; let pages = 0;
  for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
    if (nowMs() - t0 > MEMBER_TIME_BUDGET_MS) { stop = 'MEMBERS_OUT_OF_TIME'; break; }
    let resp: HttpResponseLike;
    try { resp = await port.get(`/rest/api/3/group/member?groupname=${encodeURIComponent(groupName)}&startAt=${page * MEMBER_PAGE_SIZE}&maxResults=${MEMBER_PAGE_SIZE}`); } catch (e) { return { status: 'MEMBERS_UNREADABLE' as const, reason: 'MEMBERS_READ_FAILED', errorClass: e instanceof Error ? e.name : 'Error' }; }
    let body: unknown = null;
    if (resp.status === 200) { try { body = await resp.json(); } catch (e) { return { status: 'MEMBERS_UNREADABLE' as const, reason: 'MEMBERS_BODY_UNREADABLE', errorClass: e instanceof Error ? e.name : 'Error' }; } }
    const r = interpretMemberPage(resp.status, body, resp.headers.get('retry-after'));
    if (r.state === 'RATE_LIMITED' && members.length > 0) { stop = 'MEMBERS_RATE_LIMITED'; retryAfterSeconds = r.retryAfterSeconds ?? null; break; }
    if (r.state !== 'PAGE') return { status: ('MEMBERS_' + r.state) as 'MEMBERS_NOT_PERMITTED' | 'MEMBERS_GROUP_NOT_FOUND' | 'MEMBERS_RATE_LIMITED' | 'MEMBERS_UNREADABLE', reason: r.state, retryAfterSeconds: 'retryAfterSeconds' in r ? r.retryAfterSeconds ?? null : null };
    pages++; members.push(...r.members); if (r.total !== null) total = r.total;
    if (r.isLast) { complete = true; break; }
    if (r.count === 0) return { status: 'MEMBERS_UNREADABLE' as const, reason: 'EMPTY_PAGE_NOT_LAST' };   // would loop without progress
    if (page === MAX_MEMBER_PAGES - 1) stop = 'MEMBERS_PAGE_LIMIT';
  }
  const active = members.filter((m) => m.active).length;
  return { status: (complete ? 'EVALUATED' : 'PARTIAL') as 'EVALUATED' | 'PARTIAL', groupRef: groupName, membersRead: members.length, membersTotal: complete ? members.length : total, activeRead: active, pages, stoppedBy: stop, retryAfterSeconds,
    members: members.slice(0, MAX_MEMBERS_RETURNED), membersTruncated: members.length > MAX_MEMBERS_RETURNED, grants: held, collectionComplete: grants.complete,
    evidence: { runId: grants.runId, newerRunsSkipped: grants.newerRunsSkipped, collectedAtUtc: grants.collectedAtUtc, projectsNotEvaluated: grants.notEvaluated } };
}
