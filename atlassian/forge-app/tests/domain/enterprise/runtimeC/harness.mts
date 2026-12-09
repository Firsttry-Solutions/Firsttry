import { attributionRig } from '../../../support/attributionRig.mts';
/** Shared builders for the Integration C reachability tests: a Forge-runtime world (FakeKvs, virtual clock), real authorize bound to the request, real registry, synthetic actors. */
import { createHash, createHmac } from 'crypto';
import { createWorld, WhereConditions } from '../../../support/scale/index.mts';
import { forgeKvsAdapter } from '../../../../src/infra/enterprise/forgeKvs';
import { registerEnterpriseModules, type EnterpriseDeps } from '../../../../src/resolvers/enterprise/registry';
import { createCampaignsModule, type CampaignsModuleOptions } from '../../../../src/resolvers/enterprise/modules/campaigns';
import { authorize, buildAuthorizationInputs, type ProbeOutcome } from '../../../../src/domain/enterprise/assurance/authorize';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { canonicalizeToJSON } from '../../../../src/canonicalize';

export const CLOUD = '11111111-2222-3333-4444-555555555555';
export const OTHER_CLOUD = '99999999-2222-3333-4444-555555555555';
export const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'runtime-c-actor-secret-not-real').update(m, 'utf8').digest('hex') };
export const sealer = { seal: (m: string) => createHmac('sha256', 'runtime-c-seal-secret-not-real').update(m, 'utf8').digest('hex') };
export const LICENSED = { active: true };
export const T_START = Date.UTC(2026, 11, 5, 10, 0, 0);

const dataset = (state: string, basis = 'B') => ({ state, reason: null, basis, summary: 's' });
export const coverageObject = (over: Record<string, string> = {}) => {
  const d = { accounts: 'COMPLETE', projects: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE', permissionSchemes: 'COMPLETE', ...over } as Record<string, string>;
  const rank: Record<string, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
  const overall = Object.values(d).reduce((w, s) => (rank[s] > rank[w] ? s : w), 'COMPLETE');
  return { version: 1, basis: 'FIRSTTRY_COVERAGE_V1', overall, accounts: dataset(d.accounts), projects: dataset(d.projects, 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID'), projectSchemeMapping: dataset(d.projectSchemeMapping), projectRoles: dataset(d.projectRoles), permissionSchemes: dataset(d.permissionSchemes), limitations: [] };
};
const holders = (o: Record<string, unknown> = {}) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o });

/** A real-shaped legacy governance snapshot (accessGrants, projectInventory, collection, adminGroupNames, exposure) with a genuine canonical hash. */
export function legacySnapshot(opts: { coverage?: object | null; collectedAtUtc?: string; extraProject?: boolean } = {}) {
  const collection: Record<string, unknown> = { collectedAtUtc: opts.collectedAtUtc ?? '2026-12-04T10:00:00.000Z', usersComplete: true, projectsComplete: true };
  if (opts.coverage !== null) collection.coverage = opts.coverage ?? coverageObject();
  const snap: Record<string, any> = {
    schemaVersion: '1.0', snapshotKind: 'GOVERNANCE', exportEligible: true,
    totals: { totalUsers: 10, activeUsers: 9, externalUsers: 1 }, exposure: { globalAdmins: [], globalAdminCount: 2, projectAdmins: {}, publicProjects: ['ALPHA'] },
    projectInventory: [{ id: '10001', key: 'ALPHA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }, { id: '10002', key: 'BRAVO', name: 'Bravo', projectTypeKey: 'software', style: 'classic', isPrivate: false }, ...(opts.extraProject ? [{ id: '10003', key: 'CHARLIE', name: 'Charlie', projectTypeKey: 'software', style: 'next-gen', isPrivate: false }] : [])],
    adminGroupNames: ['jira-administrators'],
    accessGrants: {
      status: 'EVALUATED', reason: null, schemesRead: 1, projectsEvaluated: 2, projectsFailed: 0, jiraCalls: 3, groupProjectAccess: [], limitations: [],
      projects: [
        { key: 'ALPHA', name: 'Alpha', style: 'classic', schemeId: '1', schemeName: 's', browse: holders({ anyone: true }), administer: holders({ groups: [{ name: 'proj-admins', via: 'role:Administrators' }], roles: ['Administrators'], roleUserActors: 1 }) },
        { key: 'BRAVO', name: 'Bravo', style: 'classic', schemeId: '1', schemeName: 's', browse: holders({ anyLoggedIn: true, groups: [{ name: 'devs', via: 'direct' }] }), administer: holders() },
      ],
      findings: [{ id: 'PUBLIC_PROJECT_ACCESS', type: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', title: 't', detected: 'd', appliesTo: ['ALPHA'], why: 'w', evidence: [], limitations: [], investigate: 'i' }],
    },
    collection, evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, canonicalHash: '',
  };
  snap.canonicalHash = createHash('sha256').update(canonicalizeToJSON({ ...snap, canonicalHash: '' })).digest('hex');
  return snap;
}

export function newRuntime(opts: { module?: CampaignsModuleOptions; startMs?: number; noAttribution?: boolean } = {}) {
  const world = createWorld({ tenant: 'small', autoDrive: true, startMs: opts.startMs ?? T_START });
  const kv = forgeKvsAdapter(world.kvs.kvs, WhereConditions.beginsWith);
  const attrRig = attributionRig('inst-runtime-c');
  const state = { probe: 'GRANTED' as ProbeOutcome | 'GARBAGE', adminCalls: 0 };
  const clock = { nowMs: () => world.clock.now() };
  const authorizeFn: EnterpriseDeps['authorize'] = (capability, request) => authorize(capability, buildAuthorizationInputs(request, {
    deriveActor: (a) => derivePseudonym(a, hmac), probe: { administrator: () => state.probe as ProbeOutcome }, roleSlots: [], policy: { roleDelegationEnabled: false }, nowMs: clock.nowMs(), separation: null, resourceInstallation: null,
  }));
  const deps: EnterpriseDeps = {
    kv, clock, sealer: () => sealer, license: { read: (r: any) => r?.context?.license },
    ...(opts.noAttribution ? {} : { attribution: () => attrRig.writer }),   // R77 FPRINT: person references need the keyed provider (legacy unkeyed v1 is never written)
    permissions: { administrator: () => { state.adminCalls++; return state.probe as ProbeOutcome; } }, actors: { derive: (a) => derivePseudonym(a, hmac) }, authorize: authorizeFn,
  };
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const mod = createCampaignsModule(opts.module);
  const keys = registerEnterpriseModules({ define: (k, f) => { defs[k] = f; } }, [mod], deps);
  const seed = (snap = legacySnapshot(), at = world.clock.now() - 86_400_000) => {
    const id = `ft:snapshot:governance:${at}`;
    world.kvs.rawSet(id, snap);
    world.kvs.rawSet('ft:snapshot:index:v1', { schemaVersion: 1, entries: [{ snapshotId: id, canonicalHash: snap.canonicalHash, findingKeysTruncated: false }] });
    world.kvs.rawSet('ft:snapshot:latest:governance', { snapshotId: id, canonicalHash: snap.canonicalHash });
    return id;
  };
  const req = (payload: unknown, o: { license?: unknown; accountId?: string | null; cloudId?: string; installContext?: string } = {}) => ({
    payload, context: { ...(o.accountId === null ? {} : { accountId: o.accountId ?? 'acct-admin-1' }), cloudId: o.cloudId ?? CLOUD, ...(o.installContext ? { installContext: o.installContext } : {}), ...(o.license === undefined ? { license: LICENSED } : o.license === 'none' ? {} : { license: o.license }) },
  });
  const call = (key: string, payload: unknown, o: Parameters<typeof req>[1] = {}) => defs[key](req(payload, o));
  return { world, kv, state, deps, defs, keys, mod, seed, req, call, writes: () => world.meter.kvs.writes };
}
export type Runtime = ReturnType<typeof newRuntime>;

export const TEMPLATE = { templateId: 'quarterly-access-review', version: 1, name: 'Quarterly access review', dueOffsetDays: 14, completion: { acceptableOutcomes: ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE'], requireApproval: true, coverageRequirement: 'ALL_ITEMS_REVIEWABLE', minimumReviewableItems: 1 }, recurrence: null };
export const SCOPE = { projectIds: null, grantKinds: ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] };
export const PERIOD = { startUtc: '2026-12-01T00:00:00.000Z', endUtc: '2027-03-01T00:00:00.000Z' };
export const createReq = (over: Record<string, unknown> = {}) => ({ campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: SCOPE, period: PERIOD, requestId: 'create-request-0001', ...over });
export async function seedCampaign(rt: Runtime, over: Record<string, unknown> = {}) {
  const t = await rt.call('ft_campCreateTemplate_v1', { template: TEMPLATE }); if (!t.ok) throw new Error('template ' + JSON.stringify(t));
  const c = await rt.call('ft_campCreateCampaign_v1', createReq(over)); if (!c.ok) throw new Error('campaign ' + JSON.stringify(c));
  return { id: c.data.result.campaignId as string, res: c };
}
