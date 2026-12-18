/**
 * R77 Azure DevOps PROTOTYPE adapter. Implements the neutral CollectionAdapter port against the read-only transport; exercised ONLY with fake fixtures.
 * Nothing here contacts Azure DevOps, holds a credential, or claims product support. Response shapes follow the official REST reference as recorded in
 * tests/support/platform/azdoFixtures.mts (labelled there: not re-fetched in this session). Read-only: no write path exists.
 *
 * Privacy: user descriptors become platform-qualified pseudonyms; display names, UPNs, e-mail addresses and free-text audit details are never copied.
 */
import { containsDirectIdentifier } from '../../enterprise/actorRef';
import { collectPages, own, asArray } from '../collect';
import {
  DEFAULT_LIMITS, derivePlatformActor, makeEvidenceRecord, makeResourceRef, sortFacts, worstCoverage,
  type CollectionAdapter, type CollectionContext, type CollectionDiagnostic, type CollectionResult, type Coverage, type PermissionFact, type PlatformActorRef, type PlatformCapabilities, type PrincipalRecord, type ResourceRef, type SubjectRef,
} from '../contracts';
import { parseUtcIso } from '../../enterprise/canonical';

export const AZDO_CAPABILITIES: PlatformCapabilities = {
  platform: 'AZURE_DEVOPS',
  evidence: [
    { kind: 'PERMISSION_FACTS', readable: true, basis: 'DOCUMENTED', note: 'security namespaces and access control lists (allow/deny bitmasks); decoding is per namespace' },
    { kind: 'PRINCIPALS', readable: true, basis: 'DOCUMENTED', note: 'graph users; identity descriptor to graph subject descriptor resolution via the identities API' },
    { kind: 'RESOURCES', readable: true, basis: 'DOCUMENTED', note: 'projects and graph groups' },
    { kind: 'MEMBERSHIPS', readable: true, basis: 'DOCUMENTED', note: 'graph memberships (direction Down, depth 1 is the only documented value); nested groups are detected and disclosed, not expanded' },
    { kind: 'AUDIT_EVENTS', readable: true, basis: 'DOCUMENTED', note: 'audit log query (preview API); not available on Azure DevOps Server; needs the audit read scope' },
  ],
  pagination: { style: 'CONTINUATION_TOKEN', maxPageSize: null, basis: 'DOCUMENTED' },
  rateLimit: { model: 'VERIFIED 2026-12-09: global consumption limit 200 TSTUs per sliding 5 minutes; 429 with TF400733 message; Retry-After (seconds) can arrive on HTTP 200 responses; X-RateLimit-* headers', basis: 'DOCUMENTED', onThrottle: 'STOP_AND_MARK_PARTIAL' },
  auditLogRetentionDays: 90, auditRetentionBasis: 'DOCUMENTED', writeSupported: false, maturity: 'PROTOTYPE_FAKE_FIXTURES',
};

export interface AzureDevOpsOptions {
  /** Namespace display names to read. Default: the project-level namespace only. */
  namespaces?: readonly string[];
  includeAudit?: boolean;
  /** ISO UTC lower bound for the audit query; older than the retention window makes audit coverage PARTIAL. */
  auditSinceUtc?: string;
  maxMembershipLookups?: number;
  identityBatchSize?: number;
  /** ACL token for a project in the project namespace. UNVERIFIED: the official ACL page shows only opaque tokens; default is the documented-elsewhere format and must be confirmed on a live organisation. */
  projectToken?: (projectId: string) => string;
}
const API = '7.1';
const PROJECT_TOKEN = (id: string) => `$PROJECT:vstfs:///Classification/TeamProject/${id}`;
const GUIDISH = /^[0-9a-fA-F-]{8,64}$/;
const DESCRIPTOR_OK = (d: unknown): d is string => typeof d === 'string' && d.length > 0 && d.length <= 512;
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const maskOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff ? v >>> 0 : null);
/** VERIFIED sample: "2019-03-05T14:05:02.1460838+00:00". Only a zero offset is accepted (UTC); anything else is skipped, never guessed. */
const normaliseTs = (v: unknown): string | null => { if (typeof v !== 'string') return null; const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|\+00:00)$/.exec(v); if (!m) return null; const t = `${m[1]}.${((m[2] ?? '') + '000').slice(0, 3)}Z`; return parseUtcIso(t) === null ? null : t; };

export class AzureDevOpsAdapter implements CollectionAdapter {
  readonly id = 'azure-devops-prototype';
  constructor(private readonly opts: AzureDevOpsOptions = {}) {}
  capabilities(): PlatformCapabilities { return AZDO_CAPABILITIES; }

  async collect(ctx: CollectionContext): Promise<CollectionResult> {
    const limits = ctx.limits ?? DEFAULT_LIMITS; const T = ctx.transport; const scope = ctx.scope; const at = ctx.nowUtc;
    const diagnostics: CollectionDiagnostic[] = []; const cov: Record<string, Coverage> = {};
    const actorOf = (d: string): PlatformActorRef => derivePlatformActor('AZURE_DEVOPS', scope, d, ctx.hmac);

    // 1. projects
    const pr = await collectPages(T, { service: 'core', dataset: 'projects', path: '/_apis/projects', query: { 'api-version': API, $top: 100 } }, b => asArray(own(b, 'value')), limits);
    diagnostics.push(...pr.diagnostics); cov.projects = pr.coverage;
    const projectRefs: ResourceRef[] = []; let malformedProjects = 0;
    for (const p of pr.records) { const o = asObj(p); if (!o || typeof o.id !== 'string' || !GUIDISH.test(o.id)) { malformedProjects++; continue; } projectRefs.push(makeResourceRef('AZURE_DEVOPS', scope, 'CONTAINER', 'azdo.project', o.id, o.name)); }
    if (malformedProjects) { diagnostics.push({ dataset: 'projects', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${malformedProjects}` }); cov.projects = worstCoverage([cov.projects, 'PARTIAL']); }

    // 2. security namespaces (action bit tables)
    const ns = await collectPages(T, { service: 'core', dataset: 'namespaces', path: '/_apis/securitynamespaces', query: { 'api-version': API } }, b => asArray(own(b, 'value')), limits);
    diagnostics.push(...ns.diagnostics); cov.namespaces = ns.coverage;
    const wanted = new Set(this.opts.namespaces ?? ['Project']);
    const namespaces = new Map<string, { name: string; actions: Map<number, string> }>();
    for (const n of ns.records) {
      const o = asObj(n); if (!o || typeof o.namespaceId !== 'string' || typeof o.name !== 'string' || !wanted.has(o.name)) continue;
      const actions = new Map<number, string>();
      for (const a of asArray(o.actions) ?? []) { const ao = asObj(a); const bit = maskOf(ao?.bit); if (ao && bit !== null && bit > 0 && (bit & (bit - 1)) === 0 && typeof ao.name === 'string' && ao.name !== '') actions.set(bit, ao.name); }
      namespaces.set(o.namespaceId, { name: o.name, actions });
    }
    for (const w of wanted) if (![...namespaces.values()].some(v => v.name === w) && ns.coverage !== 'FAILED') { diagnostics.push({ dataset: 'namespaces', code: 'NAMESPACE_NOT_FOUND', detail: w.slice(0, 64) }); cov.namespaces = worstCoverage([cov.namespaces, 'PARTIAL']); }

    // 3. graph groups and users
    const gr = await collectPages(T, { service: 'vssps', dataset: 'groups', path: '/_apis/graph/groups', query: { 'api-version': `${API}-preview.1` } }, b => asArray(own(b, 'value')), limits);
    const us = await collectPages(T, { service: 'vssps', dataset: 'users', path: '/_apis/graph/users', query: { 'api-version': `${API}-preview.1` } }, b => asArray(own(b, 'value')), limits);
    diagnostics.push(...gr.diagnostics, ...us.diagnostics); cov.groups = gr.coverage; cov.users = us.coverage;
    const groupBySubject = new Map<string, ResourceRef>();
    for (const g of gr.records) { const o = asObj(g); if (!o || !DESCRIPTOR_OK(o.descriptor)) continue; const lab = typeof o.principalName === 'string' && !containsDirectIdentifier(o.principalName) ? o.principalName : o.displayName; groupBySubject.set(o.descriptor, makeResourceRef('AZURE_DEVOPS', scope, 'GROUP', 'azdo.group', o.descriptor, lab)); }
    const principals = new Map<string, PrincipalRecord & { memberOf: string[] }>();
    for (const u of us.records) { const o = asObj(u); if (!o || !DESCRIPTOR_OK(o.descriptor)) continue; principals.set(o.descriptor, { actor: actorOf(o.descriptor), memberOf: [] }); }

    // 4. memberships (one level, bounded)
    const memberEdges: Array<{ group: string; member: string }> = []; let lookups = 0; const maxLookups = this.opts.maxMembershipLookups ?? 200; cov.memberships = 'COMPLETE'; let nested = 0, unmatched = 0;
    for (const [gd] of groupBySubject) {
      if (lookups >= maxLookups) { diagnostics.push({ dataset: 'memberships', code: 'MEMBERSHIP_LOOKUP_LIMIT', detail: `limit=${maxLookups}` }); cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
      lookups++;
      const m = await collectPages(T, { service: 'vssps', dataset: `memberships:${gd}`, path: `/_apis/graph/memberships/${gd}`, query: { direction: 'Down', depth: 1, 'api-version': `${API}-preview.1` } }, b => asArray(own(b, 'value')), limits);
      diagnostics.push(...m.diagnostics); cov.memberships = worstCoverage([cov.memberships, m.coverage === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL']);
      for (const e of m.records) { const o = asObj(e); if (o && DESCRIPTOR_OK(o.memberDescriptor)) { if (groupBySubject.has(o.memberDescriptor)) nested++; else if (!principals.has(o.memberDescriptor)) unmatched++; memberEdges.push({ group: gd, member: o.memberDescriptor }); } }
      if (m.diagnostics.some(d => d.code === 'RATE_LIMITED')) { cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
    }
    if (nested) { diagnostics.push({ dataset: 'memberships', code: 'NESTED_GROUP_NOT_EXPANDED', detail: `count=${nested}` }); cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); }
    if (unmatched) { diagnostics.push({ dataset: 'memberships', code: 'MEMBER_DESCRIPTOR_UNMATCHED', detail: `count=${unmatched}` }); cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); }
    for (const e of memberEdges) { const p = principals.get(e.member); const g = groupBySubject.get(e.group); if (p && g?.id) p.memberOf.push(g.id); }

    // 5. ACLs per project and namespace
    const aclRows: Array<{ ns: string; nsName: string; projectIdx: number; descriptor: string; allow: number; deny: number; inAllow: number; inDeny: number }> = [];
    let aclOk = 0, aclBad = 0; let throttled = false;
    outer: for (const [nsId, n] of namespaces) for (let i = 0; i < projectRefs.length; i++) {
      const a = await collectPages(T, { service: 'core', dataset: `acl:${n.name}:${projectRefs[i].id}`, path: `/_apis/accesscontrollists/${nsId}`, query: { token: (this.opts.projectToken ?? PROJECT_TOKEN)(projectRefs[i].id as string), includeExtendedInfo: 'true', recurse: 'false', 'api-version': API } }, b => asArray(own(b, 'value')), limits);
      diagnostics.push(...a.diagnostics);
      if (a.coverage === 'COMPLETE') aclOk++; else aclBad++;
      for (const acl of a.records) {
        const ao = asObj(acl); const dict = asObj(ao?.acesDictionary); if (!dict) { aclBad++; continue; }
        for (const [key, v] of Object.entries(dict)) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') { diagnostics.push({ dataset: 'acl', code: 'ACE_MALFORMED', detail: null }); aclBad++; continue; }
          const ace = asObj(v); const allow = maskOf(ace?.allow), deny = maskOf(ace?.deny); if (!ace || allow === null || deny === null) { diagnostics.push({ dataset: 'acl', code: 'ACE_MALFORMED', detail: null }); aclBad++; continue; }
          const ext = asObj(ace.extendedInfo);
          aclRows.push({ ns: nsId, nsName: n.name, projectIdx: i, descriptor: DESCRIPTOR_OK(ace.descriptor) ? ace.descriptor : key, allow, deny, inAllow: maskOf(ext?.inheritedAllow) ?? 0, inDeny: maskOf(ext?.inheritedDeny) ?? 0 });
        }
      }
      if (a.diagnostics.some(d => d.code === 'RATE_LIMITED')) { throttled = true; break outer; }
    }
    cov.acl = namespaces.size === 0 || projectRefs.length === 0 ? (cov.projects === 'COMPLETE' && cov.namespaces === 'COMPLETE' ? 'COMPLETE' : 'UNKNOWN') : aclBad === 0 && !throttled ? 'COMPLETE' : aclOk > 0 || aclRows.length > 0 ? 'PARTIAL' : 'FAILED';
    if (cov.projects !== 'COMPLETE' || cov.namespaces !== 'COMPLETE') cov.acl = worstCoverage([cov.acl, cov.projects === 'FAILED' || cov.namespaces === 'FAILED' ? 'FAILED' : 'PARTIAL']);

    // 6. resolve ACE identity descriptors to graph subjects (batched, bounded)
    const wantedIds = [...new Set(aclRows.map(r => r.descriptor))].sort(); const resolved = new Map<string, { subject: string | null; isGroup: boolean }>();
    const batch = Math.max(1, Math.min(this.opts.identityBatchSize ?? 50, 200)); cov.identities = 'COMPLETE';
    for (let i = 0; i < wantedIds.length && !throttled; i += batch) {
      const part = wantedIds.slice(i, i + batch);
      const r = await collectPages(T, { service: 'vssps', dataset: `identities:${i / batch}`, path: '/_apis/identities', query: { descriptors: part.join(','), queryMembership: 'None', 'api-version': API } }, b => asArray(own(b, 'value')), limits);
      diagnostics.push(...r.diagnostics); cov.identities = worstCoverage([cov.identities, r.coverage === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL']);
      for (const x of r.records) { const o = asObj(x); if (o && DESCRIPTOR_OK(o.descriptor)) { const sd = DESCRIPTOR_OK(o.subjectDescriptor) ? o.subjectDescriptor : null; const sc = asObj(asObj(asObj(o.properties)?.SchemaClassName)); resolved.set(o.descriptor, { subject: sd, isGroup: (sd !== null && /^(vssgp|aadgp)\./.test(sd)) || sc?.$value === 'Group' }); } }
      if (r.diagnostics.some(d => d.code === 'RATE_LIMITED')) throttled = true;
    }
    let unresolved = 0;
    const facts: PermissionFact[] = [];
    for (const row of aclRows) {
      const ns = [...namespaces.entries()].find(([id]) => id === row.ns)![1]; const r = resolved.get(row.descriptor);
      let subject: SubjectRef; let kind: PermissionFact['grantKind'];
      if (r?.isGroup) { const g = r.subject ? groupBySubject.get(r.subject) : undefined; subject = { type: 'GROUP', group: g ?? makeResourceRef('AZURE_DEVOPS', scope, 'GROUP', 'azdo.group', r.subject ?? row.descriptor, null) }; kind = 'GROUP'; }
      else { if (!r) unresolved++; subject = { type: 'PRINCIPAL', actor: actorOf(r?.subject ?? `identity:${row.descriptor}`) }; kind = 'DIRECT'; }
      const emit = (mask: number, effect: 'ALLOW' | 'DENY', grantKind: PermissionFact['grantKind'], skip: number) => { for (const [bit, name] of ns.actions) if ((mask & bit) !== 0 && (skip & bit) === 0) facts.push({ subject, resource: projectRefs[row.projectIdx], permission: `${ns.name}.${name}`, effect, grantKind, source: { adapter: this.id, dataset: 'accesscontrollists', recordRef: null }, observedAtUtc: at, coverage: cov.acl }); };
      emit(row.allow, 'ALLOW', kind, 0); emit(row.deny, 'DENY', kind, 0); emit(row.inAllow, 'ALLOW', 'INHERITED', row.allow); emit(row.inDeny, 'DENY', 'INHERITED', row.deny);
    }
    if (unresolved) { diagnostics.push({ dataset: 'identities', code: 'IDENTITY_UNRESOLVED', detail: `count=${unresolved}` }); cov.identities = worstCoverage([cov.identities, 'PARTIAL']); }

    // 7. audit log (optional)
    const auditPayload: unknown[] = []; let auditCov: Coverage | null = null; let auditReason: string | null = null;
    if (this.opts.includeAudit) {
      const since = this.opts.auditSinceUtc ?? null;
      const ra = await collectPages(T, { service: 'auditservice', dataset: 'audit', path: '/_apis/audit/auditlog', query: { 'api-version': `${API}-preview.1`, batchSize: 200, skipAggregation: 'true', ...(since ? { startTime: since } : {}) } }, b => asArray(own(b, 'decoratedAuditLogEntries')) ?? asArray(own(own(b, 'value'), 'decoratedAuditLogEntries')), limits,
        b => { const r = own(b, 'decoratedAuditLogEntries') !== undefined ? b : own(b, 'value'); return own(r, 'hasMore') === true && typeof own(r, 'continuationToken') === 'string' ? (own(r, 'continuationToken') as string) : null; });
      diagnostics.push(...ra.diagnostics); auditCov = ra.coverage; let skipped = 0;
      for (const e of ra.records) {
        const o = asObj(e); const ts = normaliseTs(o?.timestamp); const actorKey = o && (DESCRIPTOR_OK(o.actorCUID) ? o.actorCUID : DESCRIPTOR_OK(o.actorUserId) ? o.actorUserId : null);
        if (!o || ts === null || typeof o.actionId !== 'string' || typeof o.id !== 'string') { skipped++; continue; }
        auditPayload.push({ id: o.id, occurredAtUtc: ts, actionId: o.actionId, area: typeof o.area === 'string' ? o.area : null, category: typeof o.category === 'string' ? o.category : null, scopeType: typeof o.scopeType === 'string' ? o.scopeType : null, projectId: typeof o.projectId === 'string' && GUIDISH.test(o.projectId) ? o.projectId : null, actor: actorKey ? actorOf(actorKey) : null, detailsOmitted: true });
      }
      if (skipped) { diagnostics.push({ dataset: 'audit', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${skipped}` }); auditCov = worstCoverage([auditCov, 'PARTIAL']); }
      const horizon = Date.parse(at) - AZDO_CAPABILITIES.auditLogRetentionDays! * 86_400_000;
      const sinceMs = since ? Date.parse(since) : null;
      if (sinceMs === null || sinceMs < horizon) { auditCov = worstCoverage([auditCov, 'PARTIAL']); auditReason = 'AUDIT_RETENTION_WINDOW_90_DAYS'; }
      cov.audit = auditCov;
    }

    const sorted = sortFacts(facts);
    const reason = (c: Coverage, r: string) => (c === 'COMPLETE' ? null : r);
    const princList = [...principals.values()];
    const evidence = [
      makeEvidenceRecord({ platform: 'AZURE_DEVOPS', scope, kind: 'PERMISSION_FACTS', observedAtUtc: at, coverage: worstCoverage([cov.acl, cov.namespaces, cov.identities]), coverageReason: reason(worstCoverage([cov.acl, cov.namespaces, cov.identities]), 'ACL_OR_IDENTITY_DATASET_NOT_COMPLETE'), payload: sorted }),
      makeEvidenceRecord({ platform: 'AZURE_DEVOPS', scope, kind: 'RESOURCES', observedAtUtc: at, coverage: worstCoverage([cov.projects, cov.groups]), coverageReason: reason(worstCoverage([cov.projects, cov.groups]), 'PROJECT_OR_GROUP_DATASET_NOT_COMPLETE'), payload: [...projectRefs, ...groupBySubject.values()] }),
      makeEvidenceRecord({ platform: 'AZURE_DEVOPS', scope, kind: 'PRINCIPALS', observedAtUtc: at, coverage: cov.users, coverageReason: reason(cov.users, 'USER_DATASET_NOT_COMPLETE'), payload: princList.map(p => p.actor) }),
      makeEvidenceRecord({ platform: 'AZURE_DEVOPS', scope, kind: 'MEMBERSHIPS', observedAtUtc: at, coverage: cov.memberships, coverageReason: reason(cov.memberships, 'MEMBERSHIP_DATASET_NOT_COMPLETE'), payload: princList.filter(p => p.memberOf.length).map(p => ({ actor: p.actor, memberOf: [...p.memberOf].sort() })) }),
    ];
    if (auditCov) evidence.push(makeEvidenceRecord({ platform: 'AZURE_DEVOPS', scope, kind: 'AUDIT_EVENTS', observedAtUtc: at, coverage: auditCov, coverageReason: reason(auditCov, auditReason ?? 'AUDIT_DATASET_NOT_COMPLETE'), payload: auditPayload }));
    return { platform: 'AZURE_DEVOPS', scope, observedAtUtc: at, resources: [...projectRefs, ...groupBySubject.values()], principals: princList, facts: sorted, evidence, coverageByDataset: cov, coverage: worstCoverage(Object.values(cov)), diagnostics };
  }
}
