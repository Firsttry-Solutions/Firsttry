import { derivePseudonym, NO_ACTOR, type ActorRef } from '../../src/domain/enterprise/actorRef';
import { createCampaignService, type DecisionSummaryProvider } from '../../src/domain/enterprise/campaigns/service';
import type { AuthContext } from '../../src/domain/enterprise/campaigns/authorization';
import type { ReviewEvidenceDescriptor, ProjectEvidenceRow, GrantHolders } from '../../src/domain/enterprise/campaigns/evidenceDescriptor';
import type { ItemDecisionSummary } from '../../src/domain/enterprise/campaigns/types';
import { mkRef, coverageWith, testHmac } from './enterprise-fixtures';
import { CampaignKvDouble } from './campaign-kv';

export const T0 = '2026-12-01T10:00:00.000Z';
export const T0_MS = Date.parse(T0);
export const DAY = 86_400_000;
export const actor = (name: string): ActorRef => derivePseudonym(`acct-${name}`, testHmac());
export const ADMIN = actor('admin'), ADMIN2 = actor('admin2'), REV1 = actor('rev1'), REV2 = actor('rev2'), APP1 = actor('app1'), RO = actor('ro');

export const ctx = (a: ActorRef, over: Partial<AuthContext> = {}): AuthContext => ({ actor: a, adminCheck: 'NOT_ADMIN', roles: [], heldSlotIds: [], entitlement: 'LICENSED', tenantVerified: true, ...over });
export const adminCtx = (a: ActorRef = ADMIN, over: Partial<AuthContext> = {}): AuthContext => ctx(a, { adminCheck: 'VERIFIED_ADMIN', roles: ['ADMINISTRATOR'], ...over });
export const reviewerCtx = (a: ActorRef, over: Partial<AuthContext> = {}): AuthContext => ctx(a, { roles: ['REVIEWER'], ...over });
export const approverCtx = (a: ActorRef = APP1): AuthContext => ctx(a, { roles: ['APPROVER'] });
export const readOnlyCtx = (a: ActorRef = RO): AuthContext => ctx(a, { roles: ['READ_ONLY'] });

const holders = (over: Partial<GrantHolders> = {}): GrantHolders => ({ anyone: false, anyLoggedIn: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...over });
export const mkProject = (id: string, over: Partial<ProjectEvidenceRow> & { browse?: Partial<GrantHolders>; administer?: Partial<GrantHolders> } = {}): ProjectEvidenceRow => ({
  projectId: id, keyLabel: `K${id}`, style: 'classic', grantsRead: true, ...over, browse: holders(over.browse), administer: holders(over.administer),
});

/** Default descriptor: 3 projects (public, any-logged-in + group admin, direct users + role) plus findings and site administrators. */
export const mkDescriptor = (over: Partial<ReviewEvidenceDescriptor> = {}): ReviewEvidenceDescriptor => ({
  evidenceRef: mkRef(),
  projects: [
    mkProject('10001', { browse: { anyone: true } }),
    mkProject('10002', { browse: { anyLoggedIn: true, groups: [{ name: 'devs', via: 'direct' }] }, administer: { groups: [{ name: 'proj-admins', via: 'role:Administrators' }], roles: ['Administrators'], roleUserActors: 2 } }),
    mkProject('10003', { style: 'next-gen', browse: { directUserGrants: 2 }, administer: { directUserGrants: 1 } }),
  ],
  findings: [
    { findingId: 'PUBLIC_PROJECT_ACCESS', type: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', projectIds: ['10001'] },
    { findingId: 'ANY_LOGGED_IN_BROWSE', type: 'ANY_LOGGED_IN_BROWSE', severity: 'MEDIUM', projectIds: ['10002'] },
  ],
  siteAdministrators: { status: 'EVALUATED_BY_GROUP_NAME', memberCount: 3, matchedGroupNames: ['jira-administrators'] },
  excludedProjectRows: [],
  ...over,
});
export const refWithHash = (hex: string, over: Record<string, unknown> = {}) => mkRef({ contentHash: hex.repeat(64).slice(0, 64), snapshotId: `s${hex}`, ...over });
export const legacyRef = () => mkRef({ coverage: { ...coverageWith('accounts', 'UNKNOWN'), legacy: true, overall: 'UNKNOWN', datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } } });
export const partialRef = () => mkRef({ coverage: coverageWith('projectRoles', 'PARTIAL') });

export const ALL_KINDS = ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER', 'SITE_ADMIN_GROUPS'];
export const ALL_SCOPE = { projectIds: null, grantKinds: ALL_KINDS, findingTypes: ['PUBLIC_PROJECT_ACCESS', 'ANY_LOGGED_IN_BROWSE'] };
export const TEMPLATE = {
  templateId: 'quarterly-access-review', version: 1, name: 'Quarterly access review', dueOffsetDays: 14, allowSelfAssignment: false,
  completion: { acceptableOutcomes: ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE'], requireApproval: true, coverageRequirement: 'ALL_ITEMS_REVIEWABLE', minimumReviewableItems: 1 },
  recurrence: null,
};
export const PERIOD = { startUtc: '2026-12-01T00:00:00.000Z', endUtc: '2027-03-01T00:00:00.000Z' };

export class TestClock { t = T0_MS; nowMs(): number { return this.t; } advance(ms: number): void { this.t += ms; } set(iso: string): void { this.t = Date.parse(iso); } }
export class StubDecisions implements DecisionSummaryProvider {
  list: ItemDecisionSummary[] = [];
  async summariesFor(): Promise<ItemDecisionSummary[]> { return this.list; }
}

export function newWorld() {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions();
  const svc = createCampaignService({ kv, clock, decisions });
  return { kv, clock, decisions, svc };
}
export type World = ReturnType<typeof newWorld>;

export async function seedCampaign(w: World, over: { template?: any; descriptor?: ReviewEvidenceDescriptor; scope?: any; approvers?: string[]; campaignKey?: string; requestId?: string; materialize?: boolean } = {}) {
  const tpl = over.template ?? TEMPLATE;
  const t = await w.svc.createTemplate(adminCtx(), tpl); if (!t.ok) throw new Error('template: ' + t.code + ' ' + (t.detail ?? []).join(','));
  const descriptor = over.descriptor ?? mkDescriptor();
  const c = await w.svc.createCampaign(adminCtx(), {
    campaignKey: over.campaignKey ?? 'q4-2026', template: { templateId: tpl.templateId, version: tpl.version }, scope: over.scope ?? ALL_SCOPE, descriptor, period: PERIOD, approvers: over.approvers ?? [APP1.ref as string], requestId: over.requestId ?? 'create-request-1',
  });
  if (!c.ok) throw new Error('campaign: ' + c.code + ' ' + (c.detail ?? []).join(','));
  const id = (c.data as any).campaignId as string;
  if (over.materialize !== false) { for (let i = 0; i < 50; i++) { const m = await w.svc.materializeItems(adminCtx(), id, descriptor, 25); if (!m.ok) throw new Error('materialize: ' + m.code); if ((m.data as any).complete) break; } }
  return { id, descriptor, summary: c.data as any };
}
export { NO_ACTOR };
