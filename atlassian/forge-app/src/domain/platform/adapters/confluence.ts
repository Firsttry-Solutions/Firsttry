/**
 * R77 Confluence Cloud PROTOTYPE adapter over the read-only transport; exercised ONLY with fake fixtures (tests/support/platform/confluenceFixtures.mts).
 * It maps space permission assignments, groups and group members onto the neutral contracts. It does not touch the Forge manifest and claims no support: the
 * exact scopes and modules a real implementation would need are documented in docs/enterprise/CROSS_PLATFORM_CONTRACTS_R77.md (manifest variant, not applied).
 * Privacy: account ids become platform-qualified pseudonyms; display names and e-mail addresses are never copied.
 */

import { asArray, collectPages, own } from '../collect';
import { DEFAULT_LIMITS, derivePlatformActor, makeEvidenceRecord, makeResourceRef, sortFacts, worstCoverage, type CollectionAdapter, type CollectionContext, type CollectionDiagnostic, type CollectionResult, type Coverage, type PermissionFact, type PlatformCapabilities, type PrincipalRecord, type ResourceRef, type SubjectRef } from '../contracts';

export const CONFLUENCE_CAPABILITIES: PlatformCapabilities = {
  platform: 'CONFLUENCE_CLOUD',
  evidence: [
    { kind: 'PERMISSION_FACTS', readable: true, basis: 'DOCUMENTED', note: 'space permission assignments (principal + operation) from the v2 API; page restrictions are NOT covered by this prototype' },
    { kind: 'PRINCIPALS', readable: true, basis: 'INFERRED', note: 'only principals visible as group members or direct grantees; no tenant-wide user list is read' },
    { kind: 'RESOURCES', readable: true, basis: 'DOCUMENTED', note: 'spaces and groups' },
    { kind: 'MEMBERSHIPS', readable: true, basis: 'INFERRED', note: 'group members by group id, one level' },
    { kind: 'AUDIT_EVENTS', readable: false, basis: 'DOCUMENTED', note: 'audit API exists (admin only) but is not implemented in this prototype' },
  ],
  pagination: { style: 'CURSOR', maxPageSize: null, basis: 'DOCUMENTED' },
  rateLimit: { model: 'VERIFIED 2026-12-09: points-based hourly quota (global pool 65,000 points/hour; identity and access reads cost 2 points), burst limits, 429 with Retry-After seconds, X-RateLimit-* headers', basis: 'DOCUMENTED', onThrottle: 'STOP_AND_MARK_PARTIAL' },
  auditLogRetentionDays: null, auditRetentionBasis: 'UNKNOWN', writeSupported: false, maturity: 'PROTOTYPE_FAKE_FIXTURES',
};

export interface ConfluenceOptions { maxMembershipLookups?: number; maxSpaces?: number }
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const WIKI_NEXT = /^\/wiki\/[A-Za-z0-9/_.?=&%,-]{1,512}$/;
/** A continuation marker is accepted only as a relative /wiki/ path: an absolute URL or a foreign host in _links.next is a malformed continuation, never followed. */
const nextOf = (b: unknown): string | null => { const n = own(own(b, '_links'), 'next'); if (n === undefined || n === null) return null; if (typeof n !== 'string' || !WIKI_NEXT.test(n)) throw new Error('bad next'); return n; };
const idStr = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 256 ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);

export class ConfluenceAdapter implements CollectionAdapter {
  readonly id = 'confluence-prototype';
  constructor(private readonly opts: ConfluenceOptions = {}) {}
  capabilities(): PlatformCapabilities { return CONFLUENCE_CAPABILITIES; }

  async collect(ctx: CollectionContext): Promise<CollectionResult> {
    const limits = ctx.limits ?? DEFAULT_LIMITS; const T = ctx.transport; const scope = ctx.scope; const at = ctx.nowUtc;
    const diagnostics: CollectionDiagnostic[] = []; const cov: Record<string, Coverage> = {};
    const actorOf = (d: string) => derivePlatformActor('CONFLUENCE_CLOUD', scope, d, ctx.hmac);

    const sp = await collectPages(T, { dataset: 'spaces', path: '/wiki/api/v2/spaces', query: { limit: 250 } }, b => asArray(own(b, 'results')), limits, nextOf);
    diagnostics.push(...sp.diagnostics); cov.spaces = sp.coverage;
    const spaces: ResourceRef[] = []; let skipped = 0;
    for (const s of sp.records) { const o = asObj(s); const id = idStr(o?.id); if (!o || !id) { skipped++; continue; } spaces.push(makeResourceRef('CONFLUENCE_CLOUD', scope, 'CONTAINER', 'confluence.space', id, o.name)); }
    const cap = this.opts.maxSpaces ?? spaces.length; if (spaces.length > cap) { spaces.length = cap; diagnostics.push({ dataset: 'spaces', code: 'SPACE_LIMIT', detail: `limit=${cap}` }); cov.spaces = worstCoverage([cov.spaces, 'PARTIAL']); }
    if (skipped) { diagnostics.push({ dataset: 'spaces', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${skipped}` }); cov.spaces = worstCoverage([cov.spaces, 'PARTIAL']); }

    const gp = await collectPages(T, { dataset: 'groups', path: '/wiki/rest/api/group', query: { limit: 200 } }, b => asArray(own(b, 'results')), limits, nextOf);
    diagnostics.push(...gp.diagnostics); cov.groups = gp.coverage;
    const groups = new Map<string, ResourceRef>();
    for (const g of gp.records) { const o = asObj(g); const id = idStr(o?.id); if (o && id) groups.set(id, makeResourceRef('CONFLUENCE_CLOUD', scope, 'GROUP', 'confluence.group', id, o.name)); }

    const facts: PermissionFact[] = []; let permOk = 0, permBad = 0; let throttled = false; let malformed = 0;
    for (const space of spaces) {
      const pr = await collectPages(T, { dataset: `perms:${space.id}`, path: `/wiki/api/v2/spaces/${encodeURIComponent(space.id as string)}/permissions`, query: { limit: 250 } }, b => asArray(own(b, 'results')), limits, nextOf);
      diagnostics.push(...pr.diagnostics); if (pr.coverage === 'COMPLETE') permOk++; else permBad++;
      for (const rec of pr.records) {
        const o = asObj(rec); const pObj = asObj(o?.principal); const op = asObj(o?.operation); const pid = idStr(pObj?.id); const key = typeof op?.key === 'string' ? op.key : null; const tt = typeof op?.targetType === 'string' ? op.targetType : null;
        if (!o || !pObj || !pid || !key || !tt || !/^[a-z_-]{1,40}$/.test(key) || !/^[a-z_-]{1,40}$/.test(tt)) { malformed++; continue; }
        let subject: SubjectRef; let grantKind: PermissionFact['grantKind'];
        if (pObj.type === 'user') { subject = { type: 'PRINCIPAL', actor: actorOf(pid) }; grantKind = 'DIRECT'; }
        else if (pObj.type === 'group') { subject = { type: 'GROUP', group: groups.get(pid) ?? makeResourceRef('CONFLUENCE_CLOUD', scope, 'GROUP', 'confluence.group', pid, null) }; grantKind = 'GROUP'; }
        else if (pObj.type === 'role') { subject = { type: 'ROLE', role: makeResourceRef('CONFLUENCE_CLOUD', scope, 'ROLE', 'confluence.role', pid, null) }; grantKind = 'ROLE'; }
        else { malformed++; continue; }
        facts.push({ subject, resource: space, permission: `${tt}.${key}`, effect: 'ALLOW', grantKind, source: { adapter: this.id, dataset: 'space-permissions', recordRef: null }, observedAtUtc: at, coverage: 'COMPLETE' });
      }
      if (pr.diagnostics.some(d => d.code === 'RATE_LIMITED')) { throttled = true; break; }
    }
    if (malformed) diagnostics.push({ dataset: 'space-permissions', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${malformed}` });
    cov.permissions = spaces.length === 0 ? (cov.spaces === 'COMPLETE' ? 'COMPLETE' : cov.spaces) : permBad === 0 && !throttled && malformed === 0 ? 'COMPLETE' : permOk > 0 || facts.length > 0 ? 'PARTIAL' : 'FAILED';
    if (cov.spaces !== 'COMPLETE') cov.permissions = worstCoverage([cov.permissions, cov.spaces === 'FAILED' ? 'FAILED' : 'PARTIAL']);
    // Anonymous / public access and page-level restrictions are not read by this prototype: say so rather than imply completeness.
    cov.publicAccessAndRestrictions = 'UNKNOWN'; diagnostics.push({ dataset: 'publicAccessAndRestrictions', code: 'NOT_EVALUATED', detail: null });
    for (const f of facts) (f as { coverage: Coverage }).coverage = cov.permissions;

    const principals = new Map<string, PrincipalRecord & { memberOf: string[] }>(); cov.memberships = 'COMPLETE'; let lookups = 0; const maxL = this.opts.maxMembershipLookups ?? 200;
    for (const [gid, g] of groups) {
      if (lookups >= maxL) { diagnostics.push({ dataset: 'memberships', code: 'MEMBERSHIP_LOOKUP_LIMIT', detail: `limit=${maxL}` }); cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
      if (throttled) { cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); break; }
      lookups++;
      const m = await collectPages(T, { dataset: `members:${gid}`, path: `/wiki/rest/api/group/${encodeURIComponent(gid)}/membersByGroupId`, query: { limit: 200 } }, b => asArray(own(b, 'results')), limits, nextOf);
      diagnostics.push(...m.diagnostics); cov.memberships = worstCoverage([cov.memberships, m.coverage === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL']);
      for (const u of m.records) { const o = asObj(u); const aid = idStr(o?.accountId); if (!o || !aid) continue; const p = principals.get(aid) ?? { actor: actorOf(aid), memberOf: [] as string[] }; p.memberOf.push(g.id as string); principals.set(aid, p); }
      if (m.diagnostics.some(d => d.code === 'RATE_LIMITED')) { throttled = true; cov.memberships = worstCoverage([cov.memberships, 'PARTIAL']); }
    }
    for (const f of facts) if (f.subject.type === 'PRINCIPAL') { const k = f.subject.actor; if (![...principals.values()].some(p => p.actor.actor.kind === 'PSEUDONYM' && k.actor.kind === 'PSEUDONYM' && p.actor.actor.ref === k.actor.ref)) principals.set(`direct:${k.actor.ref}`, { actor: k, memberOf: [] }); }
    cov.principals = cov.memberships;

    const sorted = sortFacts(facts); const princ = [...principals.values()];
    const rec = (kind: 'PERMISSION_FACTS' | 'RESOURCES' | 'PRINCIPALS' | 'MEMBERSHIPS', c: Coverage, reason: string, payload: readonly unknown[]) => makeEvidenceRecord({ platform: 'CONFLUENCE_CLOUD', scope, kind, observedAtUtc: at, coverage: c, coverageReason: c === 'COMPLETE' ? null : reason, payload });
    const permCov = worstCoverage([cov.permissions, cov.publicAccessAndRestrictions]);
    const evidence = [
      rec('PERMISSION_FACTS', permCov, cov.permissions === 'COMPLETE' ? 'PUBLIC_ACCESS_AND_PAGE_RESTRICTIONS_NOT_EVALUATED' : 'SPACE_PERMISSION_DATASET_NOT_COMPLETE', sorted),
      rec('RESOURCES', worstCoverage([cov.spaces, cov.groups]), 'SPACE_OR_GROUP_DATASET_NOT_COMPLETE', [...spaces, ...groups.values()]),
      rec('PRINCIPALS', cov.principals, 'MEMBERSHIP_DATASET_NOT_COMPLETE', princ.map(p => p.actor)),
      rec('MEMBERSHIPS', cov.memberships, 'MEMBERSHIP_DATASET_NOT_COMPLETE', princ.filter(p => p.memberOf.length).map(p => ({ actor: p.actor, memberOf: [...p.memberOf].sort() }))),
    ];
    return { platform: 'CONFLUENCE_CLOUD', scope, observedAtUtc: at, resources: [...spaces, ...groups.values()], principals: princ, facts: sorted, evidence, coverageByDataset: cov, coverage: worstCoverage(Object.values(cov)), diagnostics };
  }
}
