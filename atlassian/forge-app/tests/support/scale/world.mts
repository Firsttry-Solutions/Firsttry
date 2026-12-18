/**
 * One simulated Forge installation: clock, invocation runner, meter, fault plan, synthetic tenant, fake Jira, fake KVS and (optionally) queue, wired
 * together. This is the entry point other lanes use.
 *
 *   const world = createWorld({ tenant: 'medium', onTick: (ms) => vi.setSystemTime(ms) });
 *   const res = await world.runUi(() => handler(request));          // 25 s limit, killed if exceeded
 *   world.meter.jira.calls / .points ; world.kvs.rawKeys() ; world.faults.failWrite(4, { when: 'before' })
 *
 * vi.mock factories (hoisted) read the current world at call time, so one test file can build a new world per test:
 *   const H = vi.hoisted(() => ({ world: null as any }));
 *   vi.mock('@forge/api', async () => (await import('../support/scale/index.mts')).forgeApiMock(() => H.world));
 *   vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
 */
import { VirtualClock } from './clock.mts';
import { FaultPlan } from './faults.mts';
import { FakeJira, JiraQuotaPool, apiModuleOf, type FakeJiraOptions } from './fakeJira.mts';
import { FakeKvs, kvsModuleOf } from './fakeKvs.mts';
import { FakeQueue, type Consumer } from './fakeQueue.mts';
import { InvocationRunner, type InvocationKind, type InvocationResult, type RunOptions } from './invocation.mts';
import { defaultLimits, type PlatformLimits } from './limits.mts';
import { Meter } from './meter.mts';
import type { HarnessContext } from './context.mts';
import type { SizeClassName, TenantSpec } from './classes.mts';
import { generateTenant, type SyntheticTenant } from './tenant.mts';

export interface WorldOptions {
  tenant: SizeClassName | TenantSpec | SyntheticTenant;
  seed?: string;
  startMs?: number;
  onTick?: (ms: number) => void;
  /** See VirtualClockOptions.autoDrive: lets test code call the doubles directly without a driver. */
  autoDrive?: boolean;
  limits?: Partial<PlatformLimits>;
  jira?: FakeJiraOptions;
  pool?: JiraQuotaPool;
}

export interface World extends HarnessContext {
  /** The tenant Jira currently serves (see jira.setTenant). */
  readonly tenant: SyntheticTenant;
  readonly jira: FakeJira;
  readonly kvs: FakeKvs;
  queue(consumer: Consumer, opts?: { consumerTimeoutMs?: number; hopLatencyMs?: number }): FakeQueue;
  run<T>(kind: InvocationKind, fn: () => Promise<T>, opts?: RunOptions): Promise<InvocationResult<T>>;
  runUi<T>(fn: () => Promise<T>, opts?: RunOptions): Promise<InvocationResult<T>>;
  runAsync<T>(fn: () => Promise<T>, opts?: RunOptions): Promise<InvocationResult<T>>;
  /** Advances virtual time without running anything (for "two minutes later"). */
  advance(ms: number): Promise<void>;
}

const isTenant = (x: unknown): x is SyntheticTenant => typeof x === 'object' && x !== null && 'accounts' in x && 'fixtureDigest' in x;

export function createWorld(opts: WorldOptions): World {
  const limits = defaultLimits(opts.limits);
  const clock = new VirtualClock({ startMs: opts.startMs, onTick: opts.onTick, autoDrive: opts.autoDrive });
  const runner = new InvocationRunner(clock, limits);
  const meter = new Meter();
  const faults = new FaultPlan();
  const ctx: HarnessContext = { clock, runner, meter, faults, limits };
  const tenant = isTenant(opts.tenant) ? opts.tenant : generateTenant(opts.tenant, { seed: opts.seed });
  const kvs = new FakeKvs(ctx);
  const jira = new FakeJira(ctx, tenant, { ...opts.jira, pool: opts.pool ?? opts.jira?.pool });
  const world: World = {
    ...ctx, get tenant() { return jira.tenant; }, jira, kvs,
    queue: (consumer, o) => new FakeQueue(ctx, consumer, o),
    run: (kind, fn, o) => runner.run(kind, fn, o),
    runUi: (fn, o) => runner.run('ui', fn, o),
    runAsync: (fn, o) => runner.run('async', fn, o),
    advance: (ms) => clock.run(clock.sleep(ms)),
  };
  return world;
}

/** vi.mock('@forge/api') factory result bound to the current world. */
export const forgeApiMock = (getWorld: () => World) => apiModuleOf(() => getWorld().jira);
/** vi.mock('@forge/kvs') factory result bound to the current world. */
export const forgeKvsMock = (getWorld: () => World) => kvsModuleOf(() => getWorld().kvs);
