/**
 * R77 Jira adapter: a READ-ONLY MAPPING of the existing collected Jira shapes (accounts, projects, permission schemes, roles) onto the neutral contracts.
 * No Jira call is made here and no existing behaviour changes: the existing collector, packs and verifier are untouched. This file is the proof that the
 * contracts can carry what the shipping product already collects (see tests/domain/platform/jiraGolden.test.ts).
 */
import { resourceIdentityOf, type RecordedResourceKind } from '../../enterprise/resourceIdentity';
import type { ActorHmac } from '../../enterprise/actorRef';
import { derivePlatformActor, makeEvidenceRecord, makeResourceRef, sortFacts, worstCoverage, type CollectionResult, type Coverage, type PermissionFact, type PlatformCapabilities, type PrincipalRecord, type ResourceRef, type SubjectRef } from '../contracts';

export interface JiraAccountInput { accountId: string; accountType: string; active: boolean; groupIdx?: number[] }
export interface JiraProjectInput { id: string; key: string; name: string; style?: string; projectTypeKey?: string; isPrivate?: boolean }
export interface JiraHolderInput { type: string; parameter?: string | null; value?: string | null }
export interface JiraGrantInput { permission: string; holder: JiraHolderInput }
export interface JiraSchemeInput { id: string; name: string; permissions: readonly JiraGrantInput[] }
export interface JiraRoleInput { id: string; name: string }
export interface JiraMappingInput {
  scope: string; observedAtUtc: string; hmac: ActorHmac;
  accounts: readonly JiraAccountInput[]; projects: readonly JiraProjectInput[]; schemes: readonly JiraSchemeInput[]; roles: readonly JiraRoleInput[];
  /** project id -> scheme id (existing projectSchemeMapping dataset). Projects without an entry get no facts. */
  schemeOfProject: Readonly<Record<string, string>>;
  coverageByDataset: Readonly<Record<string, Coverage>>;
}

const ADAPTER = 'jira-readonly-mapping';
const DYNAMIC_HOLDERS = new Set(['projectLead', 'reporter', 'assignee', 'currentAssignee', 'userCustomField', 'groupCustomField', 'issueLeader', 'issueRoleLevel']);

const toRef = (scope: string, kind: RecordedResourceKind, record: unknown): ResourceRef => {
  const r = resourceIdentityOf(kind, record);   // existing identity rule: id is identity, label is display text, absent id = unverified
  const neutral = kind === 'PROJECT' ? 'CONTAINER' : kind === 'PERMISSION_SCHEME' ? 'PERMISSION_SET' : kind;
  return makeResourceRef('JIRA_CLOUD', scope, neutral, `jira.${kind.toLowerCase()}`, r.id, r.label);
};

export function mapJiraToContracts(i: JiraMappingInput): CollectionResult {
  const roleName = new Map(i.roles.map(r => [String(r.id), r.name]));
  const schemeById = new Map(i.schemes.map(s => [String(s.id), s]));
  const resources: ResourceRef[] = [];
  const projectRefs = i.projects.map(p => toRef(i.scope, 'PROJECT', { id: p.id, key: p.key }));
  resources.push(...projectRefs, ...i.schemes.map(s => toRef(i.scope, 'PERMISSION_SCHEME', s)), ...i.roles.map(r => toRef(i.scope, 'ROLE', r)));
  const principals: PrincipalRecord[] = i.accounts.map(a => ({ actor: derivePlatformActor('JIRA_CLOUD', i.scope, a.accountId, i.hmac), memberOf: [] }));
  const facts: PermissionFact[] = [];
  i.projects.forEach((p, idx) => {
    const scheme = schemeById.get(String(i.schemeOfProject[p.id]));
    if (!scheme) return;
    for (const g of scheme.permissions) {
      const h = g.holder; const hp = h.parameter == null ? null : String(h.parameter);
      let subject: SubjectRef | null = null; let grantKind: PermissionFact['grantKind'] = 'ROLE';
      if (h.type === 'anyone') { subject = { type: 'ANYONE' }; grantKind = 'PUBLIC'; }
      else if (h.type === 'applicationRole') { subject = { type: 'AUTHENTICATED_ANY' }; grantKind = 'AUTHENTICATED_ANY'; }
      else if (h.type === 'group') { subject = { type: 'GROUP', group: toRef(i.scope, 'GROUP', { groupId: h.value ?? null, name: hp }) }; grantKind = 'GROUP'; }
      else if (h.type === 'projectRole') { subject = { type: 'ROLE', role: toRef(i.scope, 'ROLE', { id: hp, name: roleName.get(String(hp)) ?? 'role' }) }; grantKind = 'ROLE'; }
      else if (h.type === 'user' && hp) { subject = { type: 'PRINCIPAL', actor: derivePlatformActor('JIRA_CLOUD', i.scope, hp, i.hmac) }; grantKind = 'DIRECT'; }
      else if (DYNAMIC_HOLDERS.has(h.type)) { subject = { type: 'DYNAMIC', holder: h.type }; grantKind = 'ROLE'; }
      if (!subject) continue;
      facts.push({ subject, resource: projectRefs[idx], permission: g.permission, effect: 'ALLOW', grantKind, source: { adapter: ADAPTER, dataset: 'permissionSchemes', recordRef: scheme.id }, observedAtUtc: i.observedAtUtc, coverage: i.coverageByDataset.permissionSchemes ?? 'UNKNOWN' });
    }
  });
  const sorted = sortFacts(facts);
  const cov = (k: string) => i.coverageByDataset[k] ?? 'UNKNOWN';
  const mk = (kind: 'PERMISSION_FACTS' | 'PRINCIPALS' | 'RESOURCES', c: Coverage, payload: readonly unknown[]) => makeEvidenceRecord({ platform: 'JIRA_CLOUD', scope: i.scope, kind, observedAtUtc: i.observedAtUtc, coverage: c, coverageReason: c === 'COMPLETE' ? null : 'SOURCE_DATASET_NOT_COMPLETE', payload });
  const evidence = [mk('PERMISSION_FACTS', worstCoverage([cov('permissionSchemes'), cov('projectSchemeMapping')]), sorted), mk('PRINCIPALS', cov('accounts'), principals.map(p => p.actor)), mk('RESOURCES', cov('projects'), resources)];
  return { platform: 'JIRA_CLOUD', scope: i.scope, observedAtUtc: i.observedAtUtc, resources, principals, facts: sorted, evidence, coverageByDataset: { ...i.coverageByDataset }, coverage: worstCoverage(Object.values(i.coverageByDataset)), diagnostics: [] };
}

/** Descriptor of what the SHIPPING Jira collector reads (from the existing coverage datasets; no new claim). */
export const JIRA_CAPABILITIES: PlatformCapabilities = {
  platform: 'JIRA_CLOUD',
  evidence: [
    { kind: 'PERMISSION_FACTS', readable: true, basis: 'DOCUMENTED', note: 'permission schemes and project-scheme mapping, read by the shipping collector' },
    { kind: 'PRINCIPALS', readable: true, basis: 'DOCUMENTED', note: 'accounts reduced to pseudonyms' },
    { kind: 'RESOURCES', readable: true, basis: 'DOCUMENTED', note: 'projects, roles, schemes' },
    { kind: 'MEMBERSHIPS', readable: false, basis: 'DOCUMENTED', note: 'nested groups are not expanded by the shipping product' },
    { kind: 'AUDIT_EVENTS', readable: false, basis: 'UNKNOWN', note: 'not collected by the shipping collector; the product keeps its own hash-chained audit trail' },
  ],
  pagination: { style: 'OFFSET', maxPageSize: null, basis: 'UNKNOWN' },
  rateLimit: { model: 'platform-managed; handled by the existing quota governor', basis: 'UNKNOWN', onThrottle: 'STOP_AND_MARK_PARTIAL' },
  auditLogRetentionDays: null, auditRetentionBasis: 'UNKNOWN', writeSupported: false, maturity: 'VERIFIED_IN_PRODUCT',
};
