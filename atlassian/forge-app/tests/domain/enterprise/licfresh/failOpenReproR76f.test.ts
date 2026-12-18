/** R76f reproduction of the LICWIRE fail-open. Written against the PRE-FIX behaviour: each test asserts the SAFE outcome and FAILS on integration/r72-successor 5059de74 (see the report), passes after the fix. */
import { describe, it, expect } from 'vitest';
import { makeFixture, fakeResolver, request, LICENSE } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { handleWakeDelivery } from '../../../../src/infra/enterprise/collectionRuntime';

const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK' })])) });
const world = (license: unknown) => { const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-repro') }); (fx.deps as { license: unknown }).license = license; const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps); return r; };

describe('resolver path: evidence whose freshness cannot be established must not authorise NEW premium work', () => {
  it('a THROWING freshness / evidence port with an ACTIVE context licence is refused (was: caught and treated as FRESH = granted)', async () => {
    const r = world({ read: (q: any) => q?.context?.license, freshness: () => { throw new Error('boom'); }, evidence: () => { throw new Error('boom'); } });
    expect((await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).ok).toBe(false);
  });
  it('a port with NO freshness / evidence capability (the optional port absent) is not FRESH by default (was: defaulted to FRESH = granted)', async () => {
    const r = world({ read: (q: any) => q?.context?.license });
    expect((await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).ok).toBe(false);
  });
});

describe('queue consumer: an absent licence context must not authorise arbitrary premium execution', () => {
  it('a scheduled job with no original authorisation and no licence in the consumer context is NOT handed to the runner (was: any job continued when licenseRaw was undefined)', async () => {
    const handled: unknown[] = [];
    const job = { jobId: 'job-abcdefgh', tenantSlot: 't', contextKind: 'SCHEDULED_APP', collectionKind: 'FULL', trigger: { kind: 'SCHEDULED', scheduleKey: 'collect-v1', slotStartUtc: '2026-12-08T03:00:00Z' }, state: 'QUEUED', chainPushes: 0, deadlineAtMs: Date.now() + 3_600_000, checkpoint: { datasets: { a: { status: 'RUNNING' } } } };
    const rt: any = { ports: { licenseRaw: undefined, clock: { nowMs: () => Date.now() }, kv: {}, tenantSlot: 't' }, store: { inspectJob: async () => ({ status: 'OK', job }), getJob: async () => null }, runner: { handleWake: async (e: unknown) => { handled.push(e); return { jobId: null, outcome: 'NO_OP', batches: 0, audit: [] }; } } };
    await handleWakeDelivery(rt, { jobId: 'job-abcdefgh', seq: 1 });
    expect(handled.length).toBe(0);
  });
});
