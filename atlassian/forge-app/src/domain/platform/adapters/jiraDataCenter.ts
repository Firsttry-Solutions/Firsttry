/**
 * R77 Jira Data Center PROTOTYPE read adapter over the neutral read-only transport; exercised ONLY with fake fixtures (tests/support/platform/jiraDcFixtures.mts).
 * Second platform behind the existing neutral ports (migration track F names Data Center as a source). It reads projects, permission schemes (with the project to scheme
 * mapping), groups and group members, and maps them onto the neutral contracts. It carries no credential and no URL: the host would inject a transport. It touches no manifest.
 *
 * Differences from the cloud shapes that the contracts absorb without change (INFERRED from the Data Center REST reference as recalled by the author; UNVERIFIED against live
 * documentation and any real instance, see docs/enterprise/XPLAT_JIRA_DC_R77.md): users are identified by a user KEY (no account id), groups by NAME (no group id), the group
 * member list is offset paged with an `isLast` flag, the project list is a single array, and a user holder in a permission scheme names a user by username or key (UNVERIFIED which).
 * Privacy: user keys and usernames become platform-qualified pseudonyms; display names, e-mail addresses and avatars are never copied.
 */
import { asArray, collectPages, own } from '../collect';
import { DEFAULT_LIMITS, derivePlatformActor, makeEvidenceRecord, makeResourceRef, sortFacts, worstCoverage, type CollectionAdapter, type CollectionContext, type CollectionDiagnostic, type CollectionResult, type Coverage, type PermissionFact, type PlatformCapabilities, type PrincipalRecord, type ResourceRef, type SubjectRef } from '../contracts';

export const JIRA_DC_CAPABILITIES: PlatformCapabilities = {
  platform: 'JIRA_DATA_CENTER',
  evidence: [
    { kind: 'PERMISSION_FACTS', readable: true, basis: 'INFERRED', note: 'permission scheme grants joined to projects through the per-project scheme lookup; project role ACTORS are not expanded' },
    { kind: 'PRINCIPALS', readable: true, basis: 'INFERRED', note: 'only principals visible as group members or direct grantees; no instance-wide user list is read' },
    { kind: 'RESOURCES', readable: true, basis: 'INFERRED', note: 'projects, groups, project roles referenced by grants' },
    { kind: 'MEMBERSHIPS', readable: true, basis: 'INFERRED', note: 'direct group members by group name, one level; nested groups are not expanded' },
    { kind: 'AUDIT_EVENTS', readable: false, basis: 'UNKNOWN', note: 'the audit log is not read by this prototype' },
  ],
  pagination: { style: 'OFFSET', maxPageSize: null, basis: 'UNKNOWN' },
  rateLimit: { model: 'instance-managed (administrator-configured rate limiting, if any); a 429 stops the dataset and is disclosed', basis: 'UNKNOWN', onThrottle: 'STOP_AND_MARK_PARTIAL' },
  auditLogRetentionDays: null, auditRetentionBasis: 'UNKNOWN', writeSupported: false, maturity: 'PROTOTYPE_FAKE_FIXTURES',
};

export interface JiraDcOptions { maxProjects?: number; maxGroups?: number }
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const idStr = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 256 ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,255}$/; const PERMISSION = /^[A-Z][A-Z0-9_]{1,80}$/;
const DYNAMIC = new Set(['reporter', 'assignee', 'lead', 'projectLead', 'userCustomField', 'groupCustomField', 'issueLeader', 'issueRoleLevel']);
/** Offset continuation for the member list: the next startAt as a decimal string, only when the page says it is not the last and progress is made. Anything else is a malformed continuation. */
const memberNext = (b: unknown): string | null => {
  const last = own(b, 'isLast'); if (last === true) return null; if (last !== false) throw new Error('no isLast');
  const start = own(b, 'startAt'); const vals = own(b, 'values'); if (typeof start !== 'number' || !Array.isArray(vals) || vals.length === 0) throw new Error('no progress');
  return String(start + vals.length);
};

export class JiraDataCenterAdapter implements CollectionAdapter {
  readonly id = 'jira-dc-prototype';
  constructor(private readonly opts: JiraDcOptions = {}) {}
  capabilities(): PlatformCapabilities { return JIRA_DC_CAPABILITIES; }

  async collect(ctx: CollectionContext): Promise<CollectionResult> {
    const limits = ctx.limits ?? DEFAULT_LIMITS; const T = ctx.transport; const scope = ctx.scope; const at = ctx.nowUtc;
    const diagnostics: CollectionDiagnostic[] = []; const cov: Record<string, Coverage> = {};
    const actorOf = (d: string) => derivePlatformActor('JIRA_DATA_CENTER', scope, d, ctx.hmac);
    const note = (dataset: string, code: string, detail: string | null) => diagnostics.push({ dataset, code, detail });

    // projects: one array response
    const pr = await collectPages(T, { dataset: 'projects', path: '/rest/api/2/project' }, b => asArray(b), limits);
    diagnostics.push(...pr.diagnostics); cov.projects = pr.coverage;
    const projects: ResourceRef[] = []; const keyOf = new Map<string, string>(); let skipped = 0;
    for (const p of pr.records) { const o = asObj(p); const id = idStr(o?.id); const key = typeof o?.key === 'string' && PROJECT_KEY.test(o.key) ? o.key : null; if (!o || !id || !key) { skipped++; continue; } const r = makeResourceRef('JIRA_DATA_CENTER', scope, 'CONTAINER', 'jiradc.project', id, o.name); projects.push(r); keyOf.set(id, key); }
    const capP = this.opts.maxProjects ?? projects.length; if (projects.length > capP) { projects.length = capP; note('projects', 'PROJECT_LIMIT', `limit=${capP}`); cov.projects = worstCoverage([cov.projects, 'PARTIAL']); }
    if (skipped) { note('projects', 'RECORDS_SKIPPED_MALFORMED', `count=${skipped}`); cov.projects = worstCoverage([cov.projects, 'PARTIAL']); }

    // permission schemes (grants inline)
    const sc = await collectPages(T, { dataset: 'permissionSchemes', path: '/rest/api/2/permissionscheme', query: { expand: 'permissions' } }, b => asArray(own(b, 'permissionSchemes')), limits);
    diagnostics.push(...sc.diagnostics); cov.permissionSchemes = sc.coverage;
    const schemes = new Map<string, unknown[]>(); let badSchemes = 0;
    for (const s of sc.records) { const o = asObj(s); const id = idStr(o?.id); const perms = asArray(o?.permissions); if (!o || !id || !perms) { badSchemes++; continue; } schemes.set(id, perms); }
    if (badSchemes) { note('permissionSchemes', 'RECORDS_SKIPPED_MALFORMED', `count=${badSchemes}`); cov.permissionSchemes = worstCoverage([cov.permissionSchemes, 'PARTIAL']); }

    // project -> scheme mapping (one read per project)
    const schemeOf = new Map<string, string>(); cov.projectSchemeMapping = projects.length === 0 ? cov.projects : 'COMPLETE'; let throttled = false;
    for (const p of projects) {
      if (throttled) { cov.projectSchemeMapping = worstCoverage([cov.projectSchemeMapping, 'PARTIAL']); break; }
      const m = await collectPages(T, { dataset: `scheme-of:${p.id}`, path: `/rest/api/2/project/${encodeURIComponent(keyOf.get(p.id as string) as string)}/permissionscheme` }, b => (asObj(b) ? [b] : null), limits);
      diagnostics.push(...m.diagnostics); const sid = m.coverage === 'COMPLETE' ? idStr(own(m.records[0], 'id')) : null;
      if (sid) schemeOf.set(p.id as string, sid); else cov.projectSchemeMapping = worstCoverage([cov.projectSchemeMapping, 'PARTIAL']);
      if (m.diagnostics.some(d => d.code === 'RATE_LIMITED')) throttled = true;
    }
    if (cov.projects !== 'COMPLETE') cov.projectSchemeMapping = worstCoverage([cov.projectSchemeMapping, cov.projects === 'FAILED' ? 'FAILED' : 'PARTIAL']);

    // groups (names are the identity: there is no group id in this model)
    const gp = await collectPages(T, { dataset: 'groups', path: '/rest/api/2/groups/picker', query: { maxResults: 1000 } }, b => asArray(own(b, 'groups')), limits);
    diagnostics.push(...gp.diagnostics); cov.groups = gp.coverage;
    const groups = new Map<string, ResourceRef>();
    for (const g of gp.records) { const n = typeof own(g, 'name') === 'string' ? (own(g, 'name') as string) : null; if (n && n.length <= 256) groups.set(n, makeResourceRef('JIRA_DATA_CENTER', scope, 'GROUP', 'jiradc.group', n, n)); }
    const capG = this.opts.maxGroups ?? 200;

    // facts
    const facts: PermissionFact[] = []; let malformed = 0; const unresolvedUsers = new Set<string>(); const directHolders: string[] = [];
    const roleRef = (id: string) => makeResourceRef('JIRA_DATA_CENTER', scope, 'ROLE', 'jiradc.role', id, null);
    const factsFor = (p: ResourceRef, perms: unknown[], sid: string) => {
      for (const g of perms) {
        const o = asObj(g); const h = asObj(o?.holder); const perm = typeof o?.permission === 'string' && PERMISSION.test(o.permission) ? o.permission : null; const type = typeof h?.type === 'string' ? h.type : null;
        if (!o || !h || !perm || !type) { malformed++; continue; }
        const par = h.parameter == null ? null : idStr(h.parameter);
        let subject: SubjectRef | null = null; let grantKind: PermissionFact['grantKind'] = 'ROLE';
        if (type === 'anyone') { subject = { type: 'ANYONE' }; grantKind = 'PUBLIC'; }
        else if (type === 'applicationRole' && par === null) { subject = { type: 'AUTHENTICATED_ANY' }; grantKind = 'AUTHENTICATED_ANY'; }
        else if (type === 'group' && par) { subject = { type: 'GROUP', group: groups.get(par) ?? makeResourceRef('JIRA_DATA_CENTER', scope, 'GROUP', 'jiradc.group', par, par) }; grantKind = 'GROUP'; }
        else if (type === 'projectRole' && par) { subject = { type: 'ROLE', role: roleRef(par) }; grantKind = 'ROLE'; }
        else if (type === 'user' && par) { directHolders.push(par); subject = { type: 'PRINCIPAL', actor: actorOf(par) }; grantKind = 'DIRECT'; }
        else if (DYNAMIC.has(type)) { subject = { type: 'DYNAMIC', holder: type }; grantKind = 'ROLE'; }
        if (!subject) { malformed++; continue; }
        facts.push({ subject, resource: p, permission: perm, effect: 'ALLOW', grantKind, source: { adapter: this.id, dataset: 'permission-schemes', recordRef: sid }, observedAtUtc: at, coverage: 'COMPLETE' });
      }
    };
    let unmapped = 0;
    for (const p of projects) { const sid = schemeOf.get(p.id as string); const perms = sid ? schemes.get(sid) : undefined; if (!sid || !perms) { unmapped++; continue; } factsFor(p, perms, sid); }
    if (malformed) note('permission-schemes', 'RECORDS_SKIPPED_MALFORMED', `count=${malformed}`);
    if (unmapped) note('permission-schemes', 'PROJECT_WITHOUT_READABLE_SCHEME', `count=${unmapped}`);
    cov.permissions = projects.length === 0 ? worstCoverage([cov.projects, cov.permissionSchemes]) : worstCoverage([cov.permissionSchemes, cov.projectSchemeMapping, cov.projects, malformed || unmapped ? 'PARTIAL' : 'COMPLETE']);
    if (cov.permissions === 'FAILED' && facts.length > 0) cov.permissions = 'PARTIAL';
    for (const f of facts) (f as { coverage: Coverage }).coverage = cov.permissions;

    // memberships (user key is the identity; the username is read only to resolve direct holders and is never stored)
    const principals = new Map<string, PrincipalRecord & { memberOf: string[] }>(); const keyOfName = new Map<string, string>(); cov.memberships = 'COMPLETE'; let lookups = 0;
    for (const [gname, g] of groups) {
      if (lookups >= capG) { note('memberships', 'MEMBERSHIP_LOOKUP_LIMIT', `limit=${capG}`); cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
      if (throttled) { cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
      lookups++;
      const m = await collectPages(T, { dataset: `members:${gname}`, path: '/rest/api/2/group/member', query: { groupname: gname, maxResults: 50 } }, b => asArray(own(b, 'values')), limits, memberNext);
      diagnostics.push(...m.diagnostics); cov.memberships = worstCoverage([cov.memberships, m.coverage === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL']);
      for (const u of m.records) { const o = asObj(u); const key = idStr(o?.key); if (!o || !key) continue; if (typeof o.name === 'string') keyOfName.set(o.name, key); const p = principals.get(key) ?? { actor: actorOf(key), memberOf: [] as string[] }; p.memberOf.push(g.id as string); principals.set(key, p); }
      if (m.diagnostics.some(d => d.code === 'RATE_LIMITED')) { throttled = true; cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); }
    }
    // direct holders: a holder naming a known member (by key or username) maps to that member's pseudonym; otherwise it stays a separate, unresolved pseudonym and principals are PARTIAL
    const resolved = new Map<string, string>(); for (const h of new Set(directHolders)) { const key = principals.has(h) ? h : keyOfName.get(h); if (key) resolved.set(h, key); else unresolvedUsers.add(h); }
    for (let i = 0; i < facts.length; i++) { const f = facts[i]; if (f.subject.type === 'PRINCIPAL') for (const [h, key] of resolved) if (key !== h && JSON.stringify(f.subject.actor) === JSON.stringify(actorOf(h))) facts[i] = { ...f, subject: { type: 'PRINCIPAL', actor: actorOf(key) } }; }
    for (const f of facts) if (f.subject.type === 'PRINCIPAL') { const a = f.subject.actor; if (a.actor.kind === 'PSEUDONYM' && ![...principals.values()].some(p => p.actor.actor.kind === 'PSEUDONYM' && p.actor.actor.ref === (a.actor as { ref: string }).ref)) principals.set(`direct:${a.actor.ref}`, { actor: a, memberOf: [] }); }
    cov.principals = unresolvedUsers.size ? worstCoverage([cov.memberships, 'PARTIAL']) : cov.memberships;
    if (unresolvedUsers.size) note('principals', 'DIRECT_HOLDER_UNRESOLVED', `count=${unresolvedUsers.size}`);
    if (cov.groups !== 'COMPLETE') cov.memberships = worstCoverage([cov.memberships, cov.groups === 'FAILED' ? 'FAILED' : 'PARTIAL']);
    // role actors are not expanded and the audit log is not read: say so rather than imply completeness
    cov.roleActors = 'UNKNOWN'; note('roleActors', 'NOT_EVALUATED', null);

    const sorted = sortFacts(facts); const princ = [...principals.values()];
    const rec = (kind: 'PERMISSION_FACTS' | 'RESOURCES' | 'PRINCIPALS' | 'MEMBERSHIPS', c: Coverage, reason: string, payload: readonly unknown[]) => makeEvidenceRecord({ platform: 'JIRA_DATA_CENTER', scope, kind, observedAtUtc: at, coverage: c, coverageReason: c === 'COMPLETE' ? null : reason, payload });
    const evidence = [
      rec('PERMISSION_FACTS', worstCoverage([cov.permissions, cov.roleActors]), cov.permissions === 'COMPLETE' ? 'PROJECT_ROLE_ACTORS_NOT_EVALUATED' : 'PERMISSION_DATASET_NOT_COMPLETE', sorted),
      rec('RESOURCES', worstCoverage([cov.projects, cov.groups]), 'PROJECT_OR_GROUP_DATASET_NOT_COMPLETE', [...projects, ...groups.values()]),
      rec('PRINCIPALS', cov.principals, 'MEMBERSHIP_OR_HOLDER_RESOLUTION_NOT_COMPLETE', princ.map(p => p.actor)),
      rec('MEMBERSHIPS', cov.memberships, 'MEMBERSHIP_DATASET_NOT_COMPLETE', princ.filter(p => p.memberOf.length).map(p => ({ actor: p.actor, memberOf: [...p.memberOf].sort() }))),
    ];
    return { platform: 'JIRA_DATA_CENTER', scope, observedAtUtc: at, resources: [...projects, ...groups.values()], principals: princ, facts: sorted, evidence, coverageByDataset: cov, coverage: worstCoverage(Object.values(cov)), diagnostics };
  }
}
