import { attributionRig } from '../support/attributionRig.mts';
import { derivePseudonym, NO_ACTOR, type ActorRef } from '../../src/domain/enterprise/actorRef';
import { createCampaignService, type DecisionSummaryProvider } from '../../src/domain/enterprise/campaigns/service';
import { createHmac } from 'crypto';
import { issueAuthContext } from '../../src/domain/enterprise/decisions/authz';
import type { AuthContext, AuthSealer, AuthVerifier } from '../../src/domain/enterprise/sharedContracts';
import type { ReviewEvidenceDescriptor, ProjectEvidenceRow, GrantHolders } from '../../src/domain/enterprise/campaigns/evidenceDescriptor';
import type { ItemDecisionSummary } from '../../src/domain/enterprise/campaigns/types';
import { mkRef, coverageWith, testHmac } from './enterprise-fixtures';
import { CampaignKvDouble } from './campaign-kv';

export const T0 = '2026-12-01T10:00:00.000Z';
export const T0_MS = Date.parse(T0);
export const DAY = 86_400_000;
export const actor = (name: string): ActorRef => derivePseudonym(`acct-${name}`, testHmac());
export const ADMIN = actor('admin'), ADMIN2 = actor('admin2'), REV1 = actor('rev1'), REV2 = actor('rev2'), APP1 = actor('app1'), RO = actor('ro');

/** Sealed contexts (shared contract): minted at call time from the CURRENT fixture clock (60 s lifetime), under the test sealer. */
export const TENANT = 'tenant-campaigns-0001', INVOCATION = 'invocation-campaigns-0001';
export const SEALER: AuthSealer = { seal: (m: string) => createHmac('sha256', 'campaign-test-seal-secret').update(m, 'utf8').digest('hex') };
export const VERIFIER: AuthVerifier = { sealer: SEALER, tenantId: TENANT, invocationId: INVOCATION };
export const fixtureClock: { nowMs: () => number } = { nowMs: () => T0_MS };
const mint = (a: ActorRef, roles: string[], capabilities: string[], over: Record<string, unknown> = {}): AuthContext => {
  const r = issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: a, adminCheck: 'VERIFIED_ADMIN', roles, capabilities, issuedAtMs: fixtureClock.nowMs(), ...over } as any, SEALER);
  if (!r.ok) throw new Error('mint refused: ' + r.reason);
  return r.context;
};
/** Verified administrator with the paid capability (licensed). */
export const adminCtx = (a: ActorRef = ADMIN, over: Record<string, unknown> = {}): AuthContext => mint(a, [], ['VIEW_EVIDENCE', 'MANAGE_CAMPAIGNS'], over);
/** Administrator whose entitlement lapsed: free-floor read only. */
export const lapsedAdminCtx = (a: ActorRef = ADMIN): AuthContext => mint(a, [], ['VIEW_EVIDENCE']);
/** Delegated (future) role holders: no administrator marker, delegated read capability only. */
export const roleCtx = (a: ActorRef, roles: string[]): AuthContext => mint(a, roles, ['VIEW_CAMPAIGNS']);
export const reviewerCtx = (a: ActorRef): AuthContext => roleCtx(a, ['REVIEWER']);
export const approverCtx = (a: ActorRef = APP1): AuthContext => roleCtx(a, ['APPROVER']);
/** READ_ONLY = delegated read capability with no role slot (the shared READ_ONLY slot cannot be minted by the sealing implementation yet). */
export const readOnlyCtx = (a: ActorRef = RO): AuthContext => roleCtx(a, []);
/** A context with no role and no capability that matters. */
export const ctx = (a: ActorRef, roles: string[] = []): AuthContext => mint(a, roles, []);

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
  templateId: 'quarterly-access-review', version: 1, name: 'Quarterly access review', dueOffsetDays: 14,   completion: { acceptableOutcomes: ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE'], requireApproval: true, coverageRequirement: 'ALL_ITEMS_REVIEWABLE', minimumReviewableItems: 1 },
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
  fixtureClock.nowMs = () => clock.nowMs();
  const rig = attributionRig();   // R77 FPRINT: person references need the keyed attribution provider; the service refuses to write legacy unkeyed v1
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true, attribution: rig.writer });
  return { kv, clock, decisions, svc, rig };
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
