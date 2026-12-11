/** World for the OPS-DEPLOY journey tests (R77): a synthetic TARGET Jira + the variant restore adapter on the target + the REAL resolver module handlers + in-memory stores + a SIGNED snapshot of a DIFFERENT (source) installation. No network, no customer data, no production approval fields. */
import { opsDeployModule } from '../../../src/resolvers/enterprise/modules/opsDeploy';
import { saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { WRITE_FLAG_TARGET_CHANGE, type TargetChangeWritePort } from '../../../src/domain/enterprise/writes/targetChange';
import type { RestoreAccessPolicy } from '../../../src/domain/enterprise/writes/restoreAccessSafety';
import { SyntheticJira } from './syntheticJira.mts';
import { AuditSink, MemoryWriteStore, actorOf } from './writeFakes.mts';
import { memoryKv } from './journeyWorld.mts';
import { C9_POLICY, C9_TENANT, FakeSnapshotStore, buildC9Parts, contextOfSnapshot } from './governedFixtures.mts';

const T0 = Date.parse('2026-12-10T10:00:00Z');
export const TARGET_TENANT = 'tenant-B';
/** the source objects exist in the signed snapshot fixtures (C9); the target objects are DIFFERENT ids on the target site */
export const GRANT_MAPPING = { component: 'C5_PERMISSION', source: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } }, target: { op: 'ADD_GRANT', schemeId: '20000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'prod-group' } } } as const;
export const ACTOR_MAPPING = { component: 'C6_ROLE_ACTOR', source: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' }, target: { op: 'ADD_GROUP_ACTOR', projectKey: 'PRD', roleId: '30002', groupId: 'prod-actors' } } as const;

export function deployWorld(over: { wired?: boolean; policy?: RestoreAccessPolicy | null; parts?: ReturnType<typeof buildC9Parts>; noSource?: boolean; sourceTenant?: string } = {}) {
  const jira = new SyntheticJira().addScheme('20000').addRole('PRD', '30002'); jira.groups.add('prod-group'); jira.groups.add('prod-actors'); jira.projectRoles.add('30002');
  const clock = { t: T0 }; const kv = memoryKv(); const audit = new AuditSink();
  const env: Record<string, string | undefined> = { [WRITE_FLAG_TARGET_CHANGE]: 'true' };
  const kill = { allow: true }; const adapterGate = { open: true };
  const policy = { current: (over.policy === undefined ? { version: 'target-p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] } : over.policy) as RestoreAccessPolicy | null };
  const adapter = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow && adapterGate.open, readPolicy: async () => (policy.current ? { status: 'OK', value: policy.current } : { status: 'ERROR', transient: false }) });
  const snapshots = new FakeSnapshotStore(); const parts = over.parts ?? buildC9Parts(); snapshots.putParts(scopeDigestOf(over.sourceTenant ?? C9_TENANT), parts);
  const port: TargetChangeWritePort = { permissions: adapter.permissions, roles: adapter.roles, access: adapter.access, ...(over.noSource ? {} : { source: { tenantId: over.sourceTenant ?? C9_TENANT, snapshots, snapshotPolicy: C9_POLICY } }) };
  const store = new MemoryWriteStore();
  const wiring = { store, port: () => port, killSwitchAllows: async () => kill.allow, setSwitch: async (on: boolean) => { kill.allow = on; return on; },
    proposerOf: async (id: string) => ((store.rows.get(`${scopeDigestOf(TARGET_TENANT)}|${id}`) as any)?.record.proposer as any) ?? null };
  const call = (who: number, tenant = TARGET_TENANT) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: tenant }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...(over.wired === false ? {} : { opsDeploy: wiring }) } } as any);
  const invoke = async (key: string, payload: Record<string, unknown>, who = 1, tenant = TARGET_TENANT): Promise<any> => { clock.t += 1000; return opsDeployModule.resolvers[key]({ payload }, call(who, tenant)); };
  const snap = contextOfSnapshot(parts.record);
  const ack = async () => (await invoke('ft_opsDeployGet_v1', {})).data.effectsHash as string;
  /** propose (admin 1) -> approve (admin 2) of one mapping; returns the ids */
  const planned = async (mapping: unknown = GRANT_MAPPING) => {
    const p = await invoke('ft_opsDeployPropose_v1', { mapping, snapshotId: snap.snapshotId, snapshotDigest: snap.snapshotDigest, acknowledgeEffects: await ack() }, 1); if (!p.ok) throw new Error(`propose ${p.code} ${JSON.stringify(p.reasons)}`);
    const ids = { changeId: p.data.view.changeId as string, recId: p.data.recommendation.recId as string };
    const a = await invoke('ft_opsDeployApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2); if (!a.ok) throw new Error(`approve ${a.code}`);
    return { ...ids, view: a.data.view as any, proposed: p };
  };
  const confirmOf = (view: any, effectsHash: string) => ({ planHash: view.planHash, effectsHash, actions: ['TARGET_CHANGE'], itemCount: view.items.length, refs: view.items.map((i: any) => i.ref) });
  const run = async (j: { changeId: string; recId: string; view: any }, who = 2) => invoke('ft_opsDeployExecute_v1', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirmOf(j.view, await ack()) }, who);
  return { jira, kv, audit, clock, env, kill, adapterGate, policy, adapter, snapshots, parts, snap, store, call, invoke, port, planned, run, ack, confirmOf, saveRec: (r: any) => saveRecommendationVersion(kv, r) };
}
export type DeployWorld = ReturnType<typeof deployWorld>;
