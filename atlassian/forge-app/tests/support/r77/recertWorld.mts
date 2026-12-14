/** World for the RECERT variant tests: the REAL composeRecertWiring (variants/ops-recert/recert.ts) and, side by side in the same install, the REAL composeOpsWiring (access removal) over ONE in-memory KV and ONE synthetic Jira. Observations and decisions are written through the REAL stored-record functions; only the committed deep run is a stand-in (a mutable run). No network, no customer data. */
import { opsRecertModule } from '../../../src/resolvers/enterprise/modules/opsRecert';
import { opsRecertSourceModule } from '../../../src/resolvers/enterprise/modules/opsRecertSource';
import { opsAccessModule } from '../../../src/resolvers/enterprise/modules/opsAccess';
import { collectObservation, type RunSource } from '../../../src/infra/enterprise/opintelRecert';
import type { ProjectAccess } from '../../../src/domain/enterprise/grantAnalysis';
import { composeRecertWiring } from '../../../variants/ops-recert/recert';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { SyntheticJira } from './syntheticJira.mts';
import { AuditSink, actorOf } from './writeFakes.mts';
import { memoryKv } from './journeyWorld.mts';

export const FLAG = 'ENTERPRISE_WRITE_ACCESS_REMOVAL';
export const PERM_KEY = 'acc:PRJ:BROWSE_PROJECTS:GROUP_DIRECT:temp-contractors';
const T0 = Date.parse('2026-12-10T10:00:00Z');
const access = (groups: string[], anyone = false) => ({ anyone, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: groups.map((name) => ({ name, via: 'direct' })), roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] });
export const projectOf = (browseGroups: string[], schemeId = '10000'): ProjectAccess => ({ key: 'PRJ', name: 'Project', style: 'classic', schemeId, schemeName: 'Default', browse: access(browseGroups), administer: access([]) });

export function recertWorld(opts: { readonly flag?: boolean; readonly withAccessJourney?: boolean } = {}) {
  const jira = new SyntheticJira().addScheme('10000').addRole('OPS', '10002').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'staff');
  const clock = { t: T0 }; const kv = memoryKv(); const audit = new AuditSink(); const env: Record<string, string | undefined> = opts.flag === false ? {} : { [FLAG]: 'true' };
  const run = { runId: 'run_1', status: 'EVALUATED', projectsFailed: 0, projects: [projectOf(['temp-contractors', 'staff'])] as ProjectAccess[], hash: 'h'.repeat(64) };
  const runSource: RunSource = async () => ({ status: 'OK', run: { runId: run.runId, contentHash: run.hash, grants: { status: run.status, projects: run.projects, projectsFailed: run.projectsFailed } } });
  const recertSlots = composeRecertWiring({ kv, removalTransport: jira as never, nowMs: () => clock.t, runSource });
  const accessSlots = opts.withAccessJourney ? composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t }) : {};
  const wired = { ...accessSlots, ...recertSlots };
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const mods: Record<string, Record<string, (r: unknown, c: unknown) => Promise<any>>> = { recert: opsRecertModule.resolvers as never, source: opsRecertSourceModule.resolvers as never, access: opsAccessModule.resolvers as never };
  /** one resolver invocation as administrator `who`; the clock moves 1s before every call */
  const invoke = async (m: 'recert' | 'source' | 'access', key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return mods[m][key]({ payload }, call(who)); };
  /** observe the stored evidence of the current run, `afterMs` after the current clock (the stored record is create-only per run id) */
  const observe = async (afterMs = 1000) => { clock.t += afterMs; return collectObservation(kv, new Date(clock.t).toISOString(), runSource); };
  return { jira, kv, clock, env, audit, run, runSource, wired, call, invoke, observe };
}
export type RecertWorld = ReturnType<typeof recertWorld>;
