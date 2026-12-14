/** World for the OPS-RESTORE / OPS-ACCESS / OPS-RECERT journey tests (R77): synthetic Jira + the variant adapters + the REAL resolver module handlers + in-memory stores. No network, no customer data, no production approval fields. */
import { opsRestoreModule } from '../../../src/resolvers/enterprise/modules/opsRestore';
import { opsAccessModule } from '../../../src/resolvers/enterprise/modules/opsAccess';
import { opsRecertModule, type RecertData, type RecertObservation } from '../../../src/resolvers/enterprise/modules/opsRecert';
import { buildRecommendation, isFail, type Recommendation, type RecommendationKind } from '../../../src/domain/enterprise/opintel/controlEngine';
import { saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { createJiraAccessRemovalAdapter } from '../../../variants/write-access-removal/jiraAccessRemovalPort';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { WRITE_FLAG_CONFIG_RESTORE } from '../../../src/domain/enterprise/writes/configRestore';
import { WRITE_FLAG_ACCESS_REMOVAL } from '../../../src/domain/enterprise/writes/accessRemoval';
import type { RestoreAccessPolicy } from '../../../src/domain/enterprise/writes/restoreAccessSafety';
import { sha256Hex } from '../../../src/domain/enterprise/canonical';
import { SyntheticJira } from './syntheticJira.mts';
import { AuditSink, MemoryWriteStore, actorOf } from './writeFakes.mts';
import { memoryKv } from './journeyWorld.mts';
import { C9_POLICY, C9_TENANT, FakeSnapshotStore, buildC9Parts, contextOfSnapshot } from './governedFixtures.mts';

const T0 = Date.parse('2026-12-10T10:00:00Z');
export const GRANT_CHANGE = { op: 'REMOVE_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holderType: 'group', holderParameter: 'temp-contractors' } as const;
export const ACTOR_CHANGE = { op: 'REMOVE_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'legacy-actors' } as const;
export const RESTORE_GRANT_ITEM = { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } } } as const;
export const RESTORE_ACTOR_ITEM = { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' } } as const;

export function restoreWorld(over: { wired?: boolean; policy?: RestoreAccessPolicy | null } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'TRASHED').addScheme('10000').addRole('OPS', '10002')
    .withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGrant('10000', 'ADMINISTER_PROJECTS', 'group', 'ops-admins').withGroupActor('OPS', '10002', 'legacy-actors');
  const clock = { t: T0 }; const kv = memoryKv(); const audit = new AuditSink();
  const env: Record<string, string | undefined> = { [WRITE_FLAG_CONFIG_RESTORE]: 'true', [WRITE_FLAG_ACCESS_REMOVAL]: 'true' };
  const kill = { allow: true }; const adapterGate = { open: true };   // `adapterGate.open=false` closes the switch ONLY where the adapters read it (after the engine passed its own check)
  const policy = { current: (over.policy === undefined ? { version: 'p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] } : over.policy) as RestoreAccessPolicy | null };
  const restoreAdapter = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow && adapterGate.open, readPolicy: async () => (policy.current ? { status: 'OK', value: policy.current } : { status: 'ERROR', transient: false }) });
  const removalAdapter = createJiraAccessRemovalAdapter({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow && adapterGate.open });
  const snapshots = new FakeSnapshotStore(); const parts = buildC9Parts(); snapshots.putParts(scopeDigestOf(C9_TENANT), parts);
  const restorePort = { fields: restoreAdapter.fields, permissions: restoreAdapter.permissions, roles: restoreAdapter.roles, access: restoreAdapter.access, snapshots, snapshotPolicy: C9_POLICY };
  const removalPort = { permissions: removalAdapter.permissions, roles: removalAdapter.roles, scheme: removalAdapter.scheme, access: removalAdapter.access };
  const stores = { opsRestore: new MemoryWriteStore(), opsAccess: new MemoryWriteStore(), opsRecert: new MemoryWriteStore() };
  const recert: { data: RecertData | null; obs: Map<string, RecertObservation | null> } = { data: null, obs: new Map() };
  const wiring = (slot: keyof typeof stores, port: unknown, extra: object = {}) => ({ store: stores[slot], port: () => port, killSwitchAllows: async () => kill.allow, setSwitch: async (on: boolean) => { kill.allow = on; return on; },
    proposerOf: async (id: string) => ((stores[slot].rows.get(`${scopeDigestOf('tenant-A')}|${id}`) as any)?.record.proposer as any) ?? null, ...extra });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) },
      ...(over.wired === false ? {} : { opsRestore: wiring('opsRestore', restorePort), opsAccess: wiring('opsAccess', removalPort), opsRecert: wiring('opsRecert', removalPort, { recert: { load: async () => recert.data, observe: async (k: string) => recert.obs.get(k) ?? null } }) }) } } as any);
  const mods = { restore: opsRestoreModule, access: opsAccessModule, recert: opsRecertModule };
  /** one resolver invocation as administrator `who`; the clock moves 1s before every call so that "after" is always measurable */
  const invoke = async (journey: keyof typeof mods, key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return mods[journey].resolvers[key]({ payload }, call(who)); };
  const nowIso = () => new Date(clock.t).toISOString();
  /** stores a typed recommendation (as a producer would have) and returns it */
  const seed = async (kind: RecommendationKind, intent: 'RESTORE' | 'NARROW_ACCESS' | 'REVOKE_ACCESS' | 'REVIEW_ONLY', change: Record<string, string> | null, id = 'pg_seed', source: 'INVENTORY_DRIFT' | 'EFFECTIVE_ACCESS' | 'ACCESS_DRIFT' = 'EFFECTIVE_ACCESS'): Promise<Recommendation> => {
    const b = buildRecommendation({ kind, intent, subject: { section: 'permissionGrant', id, name: null }, basis: { source, evidenceHash: sha256Hex(`${kind}:${id}`), fromRef: null, toRef: null }, rationale: 'Synthetic recommendation for a journey test.', evidence: ['synthetic'], limitations: ['synthetic'], change, proposedBy: actorOf(9), nowUtc: nowIso() });
    if (isFail(b)) throw new Error(`seed ${b.code}`); const s = await saveRecommendationVersion(kv, b.rec); if (s.status === 'REFUSED') throw new Error(`seed store ${s.code}`); return b.rec;
  };
  return { jira, kv, audit, clock, env, kill, adapterGate, policy, restoreAdapter, removalAdapter, snapshots, parts, snapshotContext: contextOfSnapshot(parts.record), stores, recert, call, invoke, seed, restorePort, removalPort };
}
export type RestoreWorld = ReturnType<typeof restoreWorld>;
