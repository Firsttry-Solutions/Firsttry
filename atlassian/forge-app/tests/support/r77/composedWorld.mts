/** World for the COMPOSED enterprise variant tests: the REAL composeOpsWiring (variants/ops-composed/compose.ts) over ONE in-memory KV and ONE synthetic Jira (as-user and removal transports), driving the REAL resolver modules. No network, no customer data. */
import { opsJourneyModule } from '../../../src/resolvers/enterprise/modules/opsJourney';
import { opsRestoreModule } from '../../../src/resolvers/enterprise/modules/opsRestore';
import { opsAccessModule } from '../../../src/resolvers/enterprise/modules/opsAccess';
import { opsDeployModule } from '../../../src/resolvers/enterprise/modules/opsDeploy';
import { opsRecertModule } from '../../../src/resolvers/enterprise/modules/opsRecert';
import { buildRecommendation, isFail, type Recommendation, type RecommendationKind } from '../../../src/domain/enterprise/opintel/controlEngine';
import { saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { sha256Hex } from '../../../src/domain/enterprise/canonical';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { SyntheticJira } from './syntheticJira.mts';
import { AuditSink, actorOf } from './writeFakes.mts';
import { memoryKv } from './journeyWorld.mts';

export const FLAGS = { cleanup: 'ENTERPRISE_WRITE_TRASH_FIELD', restore: 'ENTERPRISE_WRITE_CONFIG_RESTORE', access: 'ENTERPRISE_WRITE_ACCESS_REMOVAL', deploy: 'ENTERPRISE_WRITE_TARGET_CHANGE', recert: 'ENTERPRISE_WRITE_ACCESS_REMOVAL' } as const;
const T0 = Date.parse('2026-12-10T10:00:00Z');
const mods = { cleanup: opsJourneyModule, restore: opsRestoreModule, access: opsAccessModule, deploy: opsDeployModule, recert: opsRecertModule } as const;
export type Capability = keyof typeof mods;

export function composedWorld(flagsOn: readonly Capability[] = []) {
  const jira = new SyntheticJira().addField('customfield_10001', 'TRASHED').addScheme('10000').addRole('OPS', '10002')
    .withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGrant('10000', 'ADMINISTER_PROJECTS', 'group', 'ops-admins').withGroupActor('OPS', '10002', 'legacy-actors');
  const clock = { t: T0 }; const kv = memoryKv(); const audit = new AuditSink();
  const env: Record<string, string | undefined> = {}; for (const c of flagsOn) env[FLAGS[c]] = 'true';
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  /** one resolver invocation as administrator `who`; the clock moves 1s before every call */
  const invoke = async (cap: Capability, key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return (mods[cap].resolvers as Record<string, (r: unknown, c: unknown) => Promise<any>>)[key]({ payload }, call(who)); };
  const seed = async (kind: RecommendationKind, intent: 'NARROW_ACCESS' | 'REVIEW_ONLY', change: Record<string, string> | null, id = 'pg_seed'): Promise<Recommendation> => {
    const b = buildRecommendation({ kind, intent, subject: { section: 'permissionGrant', id, name: null }, basis: { source: 'EFFECTIVE_ACCESS', evidenceHash: sha256Hex(`${kind}:${id}`), fromRef: null, toRef: null }, rationale: 'Synthetic recommendation for a composed test.', evidence: ['synthetic'], limitations: ['synthetic'], change, proposedBy: actorOf(9), nowUtc: new Date(clock.t).toISOString() });
    if (isFail(b)) throw new Error(`seed ${b.code}`); const s = await saveRecommendationVersion(kv, b.rec); if (s.status === 'REFUSED') throw new Error(`seed store ${s.code}`); return b.rec;
  };
  return { jira, kv, clock, env, audit, wired, call, invoke, seed };
}
export type ComposedWorld = ReturnType<typeof composedWorld>;
