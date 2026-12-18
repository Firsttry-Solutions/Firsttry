/**
 * R77 getAppContext licence source: STATE x ENTRY-POINT matrix through the REAL compositions (LOCAL_PROVEN on the SIMULATED platform; the hosted shape of getAppContext in a scheduled trigger is UNVERIFIED).
 * The licence reaches every entry point ONLY through `getAppContext()` (a mock of the binding) or the cached / License API fallback; `context.license` is absent everywhere (what the official scheduled-trigger event documents).
 * States: PAID build: active, trial, inactive, expired, never-licensed, missing, stale, retrieval-failure; FREE build (no licensing block; getAppContext is never asked).
 * Entry classes: scheduled pump (+ its mandatory maintenance), resolver new premium work, resolver existing-evidence access / export, queue consumer, evidence retention, evidence deletion.
 * Rules asserted: premium NEW work only for active / trial in a paid build; existing evidence access, export (except the never-licensed class rule), retention and deletion are never refused for the licence; the free build gates nothing.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { createScheduledHandler } from '../../src/enterprise/scheduled';
import { withLicenceFallback } from '../../src/infra/enterprise/licenceComposition';
import { licenceCacheKey } from '../../src/domain/enterprise/storageKeys';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';
import { buildCollectionRuntime, handleWakeDelivery, type CollectionPorts } from '../../src/infra/enterprise/collectionRuntime';
import { wakeFor } from '../../src/domain/enterprise/collection/queueAdapter';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const MIN = 60_000; const who = { accountId: 'SYN_admin', license: undefined as unknown };
const ACTIVE = { active: true, isEvaluation: false, type: 'COMMERCIAL' }; const TRIAL = { active: true, isEvaluation: true, trialEndDate: '2027-02-01T00:00:00Z' }; const INACTIVE = { active: false }; const EXPIRED = { active: false, subscriptionEndDate: '2026-11-01T00:00:00Z' };
const NOT_FOUND = { status: 200, json: async () => ({ results: [{ appId: 'a1', error: { type: 'NOT_FOUND' } }] }) };
const http500 = { status: 500, headers: { get: () => null }, json: async () => ({}) };

type Entitled = 'YES' | 'NO' | 'STALE';
interface Scn { readonly name: string; readonly free?: boolean; /** what getAppContext does */ readonly ctx: 'THROW' | { license: unknown }; readonly api?: unknown; readonly staleCache?: boolean; readonly premium: Entitled; /** never-licensed class rule: EVIDENCE_EXPORT keys are the paid variant */ readonly exportRefused?: boolean }
const SCN: Scn[] = [
  { name: 'paid / active', ctx: { license: ACTIVE }, premium: 'YES' },
  { name: 'paid / trial', ctx: { license: TRIAL }, premium: 'YES' },
  { name: 'paid / inactive', ctx: { license: INACTIVE }, premium: 'NO' },
  { name: 'paid / expired', ctx: { license: EXPIRED }, premium: 'NO' },
  { name: 'paid / never licensed (getAppContext none, API NOT_FOUND)', ctx: { license: undefined }, api: NOT_FOUND, premium: 'NO' },   // this install held a licence object when it collected, so export of its evidence is never refused (the never-subscribed class rule is in paidLicensingReadinessR77 D)
  { name: 'paid / missing (no source answers)', ctx: { license: undefined }, premium: 'NO' },
  { name: 'paid / stale (getAppContext fails, cache 65 min old)', ctx: 'THROW', api: http500, staleCache: true, premium: 'STALE' },
  { name: 'paid / retrieval failure (getAppContext throws, API 500, no cache)', ctx: 'THROW', api: http500, premium: 'NO' },
  { name: 'FREE build (getAppContext would say active: never asked)', free: true, ctx: { license: ACTIVE }, premium: 'NO' },
];

function wiring(s: Scn, a: { rt: { kv: any; ports: { clock: { nowMs(): number } } } }) {
  const calls = { app: 0, api: 0 }; let until = 0; const clock = a.rt.ports.clock;
  const seed = () => { if (s.staleCache) a.rt.kv.set(licenceCacheKey(), { fetchedAtMs: clock.nowMs() - 65 * MIN, outcome: 'OK', raw: { active: true } }); };
  const build = { enabled: s.free !== true };
  const appContext = () => { calls.app++; if (s.ctx === 'THROW') throw new Error('Forge runtime not bound'); return { license: s.ctx.license, environmentType: 'PRODUCTION' }; };
  const requestAtlassian = (async () => { calls.api++; return s.api ?? http500; }) as never;
  const coordinator = { reserve: async (n: number, w: number) => { if (n < until) return { ok: false as const }; until = n + w; return { ok: true as const, token: 't' }; }, extend: async () => undefined };
  return { calls, build, appContext, requestAtlassian, coordinator, seed };
}

describe.each(SCN)('$name', (s) => {
  it('SCHEDULED: opted-in install, real pump over 26 hourly slots: new collection only when entitled; stale = upkeep without admission; mandatory maintenance runs in EVERY state', async () => {
    const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', { name: 'lic-appctx', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world;
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { accountId: 'SYN_admin' });   // opt-in is an administrator action under the default test licence; the pump then sees no context licence
    const w = wiring(s, a as never); const maint: string[] = [];
    const h = createScheduledHandler((ctx: unknown) => withLicenceFallback({ ...a.rt.ports, licenseRaw: undefined }, ctx, w.build, () => ({ requestAtlassian: w.requestAtlassian, appContext: w.appContext, coordinator: w.coordinator })), () => async (e: string) => { maint.push(e); return []; });
    let admitted = 0; let last: any; let ran = 0;
    for (let i = 0; i < 26; i++) {
      w.seed();
      const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error?.message}`);
      last = out.value; if (last.admission === 'ACCEPTED') admitted++; if (last.outcome === 'RAN') ran++; await a.rt.world.advance(HOUR);
    }
    if (s.premium === 'YES') { expect(last.outcome).toBe('RAN'); expect(admitted, 'entitled install gets its scheduled slot').toBeGreaterThan(0); }
    else if (s.premium === 'STALE') { expect(last.outcome).toBe('RAN'); expect(admitted).toBe(0); }
    else { expect(last.outcome).toBe('UNLICENSED'); expect(admitted, 'no new scheduled collection without an entitled licence').toBe(0); expect(ran).toBe(0); }
    expect(maint.length, 'mandatory maintenance (retention, integrity, security upkeep) ran every invocation').toBe(26);
    if (s.free) { expect(w.calls.app, 'free build never asks getAppContext').toBe(0); expect(w.calls.api).toBe(0); }
    else expect(w.calls.app).toBeGreaterThan(0);
    if (s.ctx !== 'THROW' && !s.free && (s.ctx as { license: unknown }).license !== undefined) expect(w.calls.api, 'getAppContext answered: the rate-limited License API is not used').toBe(0);
  }, 180_000);

  it('RESOLVER / RETENTION / DELETION / EXPORT: premium NEW work follows the licence; existing evidence access, export, retention and deletion are never refused for it', async () => {
    const cur: Scn = { ...s, ctx: { license: ACTIVE }, free: false, staleCache: false };   // collect first under an active licence, then switch to the scenario
    const holder: { w: ReturnType<typeof wiring> | null } = { w: null };
    const a: any = makeAcceptance({ identity: 'ON', consent: true, evidenceRetention: true, tenant: customSpec('small', { name: 'lic-appctx-r', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never,
      licenceWiring: { licenceBuild: { get enabled() { return (holder.w ?? { build: { enabled: true } }).build.enabled; } }, licenceAppContext: () => holder.w!.appContext(), licenceRequest: (...x: unknown[]) => (holder.w!.requestAtlassian as any)(...x), licenceCoordinator: { reserve: (n: number, wd: number) => holder.w!.coordinator.reserve(n, wd), extend: async () => undefined } } } as never);
    holder.w = wiring(cur, a); let r: any;
    for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'appctx-0001', collectionKind: 'FULL' }, who); if (r.data.job.terminal) break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state, 'collected under an active getAppContext licence').toBe('COMMITTED');
    await a.rt.kv.delete(licenceCacheKey()); holder.w = wiring(s, a); holder.w.seed(); a.transport.script = 'ADMIN';
    const paidKey = await a.call('ft_getSharingInventory_v1', {}, who);   // NEW paid work: fresh Jira collection
    if (s.premium === 'YES') expect(paidKey.status).not.toBe('LICENSE_REQUIRED'); else expect(paidKey).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    if (s.premium === 'STALE') expect(paidKey.licenceCode).toBe('LICENCE_STALE');
    const access = await a.call('ft_getHealthQueue_v1', {}, who); expect(access.ok, `existing evidence access: ${JSON.stringify(access).slice(0, 200)}`).toBe(true);
    const exp = await a.call('ft_exportOpen_v1', { runRef: r.data.job.jobId }, who); expect(exp.ok, `export of existing evidence: ${JSON.stringify(exp).slice(0, 200)}`).toBe(true);
    const ret = await a.call('ft_evidenceRetention_v1', { action: 'GET' }, who); expect(ret.ok, `retention: ${JSON.stringify(ret).slice(0, 200)}`).toBe(true);
    const pv: any = await a.call('ft_privacyErasePreview_v1', { target: 'ALL' }, who); expect(pv.ok, JSON.stringify(pv).slice(0, 300)).toBe(true);
    let del: any = await a.call('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' }, who);
    for (let i = 0; i < 80 && del?.ok && del.data.status === 'IN_PROGRESS'; i++) del = await a.call('ft_privacyEraseContinue_v1', {}, who);
    expect(del, 'deletion').toMatchObject({ ok: true, data: { status: 'COMPLETED' } });
    if (s.free) { expect(holder.w.calls.app).toBe(0); expect(holder.w.calls.api).toBe(0); }
  }, 240_000);

  it('QUEUE CONSUMER: a job the pump authorised continues unless the licence is an explicit lapse (inactive / expired / never licensed); missing, stale and retrieval failure never mint or stop authorised continuation', async () => {
    const rt: any = makeRuntime();
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const grant = wiring({ name: 'grant', ctx: { license: ACTIVE }, premium: 'YES' }, { rt: { kv: rt.ports.kv, ports: rt.ports } });
    const pumpPorts = await withLicenceFallback({ ...rt.ports, licenseRaw: undefined }, { cloudId: 'x' }, grant.build, () => ({ requestAtlassian: grant.requestAtlassian, appContext: grant.appContext, coordinator: grant.coordinator }));
    const h = createScheduledHandler(() => pumpPorts); const out: any = await rt.world.runAsync(() => h({}, { cloudId: 'x' }), { limitMs: 55_000 });
    expect(out.value).toMatchObject({ outcome: 'RAN', admission: 'ACCEPTED' });
    const job = (await rt.store.listActiveJobs(10))[0]; expect((job as any).authorisation).toMatchObject({ evidenceSource: 'APP_CONTEXT' });
    await rt.ports.kv.delete(licenceCacheKey());
    const w = wiring(s, { rt: { kv: rt.ports.kv, ports: rt.ports } }); w.seed();
    const ports: CollectionPorts = await withLicenceFallback({ ...rt.ports, licenseRaw: undefined }, { cloudId: 'x' }, w.build, () => ({ requestAtlassian: w.requestAtlassian, appContext: w.appContext, coordinator: w.coordinator }));
    const rtm = buildCollectionRuntime(ports, { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' });
    const d: any = await rt.world.runAsync(() => handleWakeDelivery(rtm, wakeFor(job as never)), { limitMs: 55_000 }); expect(d.status, d.error?.message).toBe('COMPLETED');
    const lapse = s.name.includes('inactive') || s.name.includes('expired') || s.name.includes('never licensed');
    if (lapse) { expect(d.value.report).toBeNull(); expect(d.value.dropped).toMatch(/^REFUSED_LICENCE_/); } else { expect(d.value.dropped).toBeNull(); expect(d.value.report).not.toBeNull(); }
  }, 120_000);
});
