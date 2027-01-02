/**
 * Runtime rig for integration B: one simulated installation (harness world: virtual clock, FakeJira with the shared points pool, FakeKvs, FakeQueue) with the REAL runtime code on top
 * (ftjob entity store, executor, runner, schedule pump, consumer entry, resolver module). Handlers are invoked as the Forge runtime would: `handler(event, context)` inside an invocation.
 */
import { createWorld, customSpec, rngFor, type JiraQuotaPool, type TenantSpec, type World } from '../../../../support/scale/index.mts';
import { realKv } from '../../../../support/runtimeA/rig.mts';
import { kvOf, kvChainPort } from '../../../../__mocks__/publication-harness';
import { harnessEntityPort } from './entityHarness.mts';
import { createScheduledHandler } from '../../../../../src/enterprise/scheduled';
import { createConsumerEntry } from '../../../../../src/enterprise/consumer';
import { createCollectionModule } from '../../../../../src/resolvers/enterprise/modules/collection';
import { registerEnterpriseModules, type EnterpriseDeps } from '../../../../../src/resolvers/enterprise/registry';
import { EntityJobStore } from '../../../../../src/infra/enterprise/jobEntityStore';
import type { CollectionPorts } from '../../../../../src/infra/enterprise/collectionRuntime';
import { createKeyedRefProvider } from '../../../../../src/infra/enterprise/keyedRefProvider';
import { forgeSecretPort } from '../../../../../src/infra/enterprise/installSecret';
import { randomBytes } from 'node:crypto';
import type { AuditEvent } from '../../../../../src/domain/enterprise/sharedContracts';

export const TINY = customSpec('small', { name: 'rt-tiny', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });
export const LICENSED = { active: true, isEvaluation: false } as const;

export interface RigOptions { kvReadBudget?: number; testCeiling?: number; tenant?: TenantSpec; startMs?: number; pool?: JiraQuotaPool; license?: unknown; sizeClass?: 'small' | 'medium' | 'large' | 'xl'; firstSlice?: boolean; /** G1: installation id for the keyed fingerprint provider (default one fixed id); `null` = no provider (key absent). */ installationId?: string | null; legacyFingerprintPolicy?: 'REFUSE' | 'COMPARE_ONCE' }

export function makeRuntime(o: RigOptions = {}) {
  const world: World = createWorld({ tenant: o.tenant ?? TINY, startMs: o.startMs, pool: o.pool, autoDrive: true, jira: { burst: false } });
  const kv = realKv(world).kv as unknown as ReturnType<typeof kvOf>;
  const entity = harnessEntityPort(world);
  const store = new EntityJobStore(entity);
  const queue = world.queue(async () => undefined, { consumerTimeoutMs: 300_000 });
  const audit: AuditEvent[] = [];
  const state = { license: 'license' in o ? o.license : LICENSED, deletion: false, holder: 0, adminListing: true };
  const rng = rngFor('rt-governor', 'holder');
  const ports: CollectionPorts = {
    kv, entity, chain: kvChainPort(kv), clock: { nowMs: () => world.clock.now() }, tenantSlot: 't_runtime_tenant_a',
    jira: {
      usersSearch: (s, m) => world.jira.asApp().requestJira(`/rest/api/3/users/search?startAt=${s}&maxResults=${m}`) as any,
      projectSearch: (s, m) => world.jira.asApp().requestJira(`/rest/api/3/project/search?startAt=${s}&maxResults=${m}`) as any,
      permissionSchemes: () => world.jira.asApp().requestJira('/rest/api/3/permissionscheme?expand=all') as any,
    },
    queue: { push: async (p, opts) => queue.push([...p], opts) },
    newHolderId: () => `holder_${++state.holder}`, sleep: (ms) => world.clock.sleep(ms), random: () => rng.next(),
    deletionInProgress: async () => state.deletion,
    get licenseRaw() { return state.license; },
    adminListing: { projectSearch: (s, m) => world.jira.asUser().requestJira(`/rest/api/3/project/search?startAt=${s}&maxResults=${m}`) as any },
    adminGrants: { permissionSchemes: () => world.jira.asUser().requestJira('/rest/api/3/permissionscheme?expand=all') as any, projectScheme: (k) => world.jira.asUser().requestJira(`/rest/api/3/project/${k}/permissionscheme`) as any, projectRoles: (k) => world.jira.asUser().requestJira(`/rest/api/3/project/${k}/role`) as any, projectRole: (k, id) => world.jira.asUser().requestJira(`/rest/api/3/project/${k}/role/${id}`) as any },
    emitAudit: async (e) => { audit.push(e); },
    ...(o.installationId === null ? {} : { refKeys: createKeyedRefProvider(forgeSecretPort((world.kvs as any).kvs), { bytes: (n: number) => Uint8Array.from(randomBytes(n)) }, o.installationId ?? 'install-rig-a') }),
    ...(o.legacyFingerprintPolicy ? { legacyFingerprintPolicy: o.legacyFingerprintPolicy } : {}),
    ...(o.sizeClass ? { sizeClass: () => o.sizeClass as any } : {}),
    ...(o.firstSlice ? { firstSlice: true } : {}),
    ...(o.testCeiling ? { testPointCeiling: () => o.testCeiling as number } : {}),
    ...(o.kvReadBudget ? { kvReadBudgetPerMinute: o.kvReadBudget } : {}),
  };
  const retry = { retry: (r: { retryAfterSeconds: number }) => ({ retry: { retryAfterSec: r.retryAfterSeconds } }) };
  const consumer = createConsumerEntry(() => ports, retry as any);
  queue.setConsumer(async ({ body, attempt }) => consumer(attempt === 1 ? { payload: body } : { payload: body, retryContext: { retryCount: attempt - 1 } }, { cloudId: 'x' }) as any);
  const scheduled = createScheduledHandler(() => ports);
  const pump = () => world.runAsync(() => scheduled({}, { cloudId: 'x' }), { limitMs: 55_000 });
  const resolverDefs: Record<string, (r: unknown) => Promise<any>> = {};
  const adminProvider = () => ports;
  const mod = createCollectionModule(adminProvider);
  const deps: EnterpriseDeps = {
    kv, clock: ports.clock, sealer: () => ({ seal: () => 'a'.repeat(64) }), license: { read: () => undefined, evidence: () => ({ raw: state.license, status: 'FRESH' as const, source: 'PLATFORM_CONTEXT' as const, observedAtMs: null, anomalies: [] }) }, permissions: { administrator: () => 'GRANTED' }, actors: { derive: () => ({ kind: 'NONE', ref: null }) as never },
    authorize: async (capability, request) => {
      const deny = (request as any)?.deny;
      return deny ? { allow: false, capability, reason: deny } : { allow: true, capability };
    },
  };
  registerEnterpriseModules({ define: (k, f) => { resolverDefs[k] = f as never; } }, [mod], deps);
  const call = (key: string, payload?: unknown, extra: Record<string, unknown> = {}) => world.runUi(() => resolverDefs[key]({ payload, context: {}, ...extra }), { limitMs: 25_000 }).then((r) => { if (r.status !== 'COMPLETED') throw new Error(`resolver ${key} ${r.status}`); return r.value as any; });
  const writes = () => world.meter.writeOps().length;
  /** Runs queue deliveries (and their retries and duplicates) to quiescence. */
  const drain = () => queue.idle();
  const jobs = async () => store.listActiveJobs(50);
  /** Job entity keys (the harness rawKeys lists plain keys only). */
  const jobKeys = (): string[] => [...(((world.kvs as any).entities.get('ftjob') as Map<string, unknown> | undefined)?.keys() ?? [])].filter((k) => k.startsWith('ft:gov:v1:ejob:')).sort();
  return { world, kv, entity, store, queue, ports, state, audit, pump, call, resolverDefs, drain, writes, jobs, jobKeys, consumer, consumerEntry: consumer, scheduled };
}
export type Runtime = ReturnType<typeof makeRuntime>;
