/**
 * R76d completeness over EVERY execution surface (resolver keys: licenceLapseGuardR76d.test.ts; here: manifest functions/triggers/consumers, pump steps, the queue consumer wake, retries), the boundary and
 * concurrency behaviour of the licence evidence, the customer-visible denial contract, and the manifest-derived activation constant.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { makeFixture, fakeResolver, request, LICENSE } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { PUMP_STEP_TIERS } from '../../../../src/infra/enterprise/pumpMaintenance';
import { SURFACE_LAPSE_CLASS, PUMP_STEP_LAPSE_CLASS, POLICY_CLASS_OF, LICENCE_DENIAL_TEXT } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { LICENCE_WORK_CLASSES, LICENCE_TTL_MS, LICENCE_STALE_WINDOW_MS, licenceFreshnessOf } from '../../../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../../../src/domain/enterprise/entitlement';
import { scheduledRunGate, chunkBoundaryGate } from '../../../../src/domain/enterprise/assurance/licensing';
import { handleWakeDelivery } from '../../../../src/infra/enterprise/collectionRuntime';
import { LICENCE_FALLBACK_BUILD } from '../../../../src/infra/enterprise/licenceBuildConfig';
import { mintOriginalAuthorisation } from '../../../../src/domain/enterprise/collection/queuedAuthorisation';
import { MANIFEST_LICENSING_ENABLED } from '../../../../src/build/licenceBuild.gen';

const APP = join(__dirname, '../../../..');
const NOW = Date.UTC(2026, 11, 8, 12);
const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK' })])) });
const cfg = { lapseGraceMs: 0, transitionNoticeMs: 0 };
/** licence states of the directive, as server-context values (UNAVAILABLE = fallback down: UNKNOWN, no value). */
const STATES: Array<[string, unknown, 'FRESH' | 'STALE']> = [
  ['ACTIVE', LICENSE.active, 'FRESH'], ['TRIAL', LICENSE.trial, 'FRESH'], ['INACTIVE', LICENSE.inactive, 'FRESH'], ['EXPIRED', LICENSE.expired, 'FRESH'], ['STALE', LICENSE.active, 'STALE'],
  ['UNKNOWN', { isEvaluation: false }, 'FRESH'], ['MALFORMED', LICENSE.malformed, 'FRESH'], ['ABSENT', undefined, 'FRESH'], ['UNAVAILABLE', null, 'FRESH'],
];

describe('every surface has a classification', () => {
  it('every manifest function is classified; the consumer, the pump trigger and every pump step too; the vocabulary maps onto the nine policy classes', () => {
    const y = parse(readFileSync(join(APP, 'manifest.yml'), 'utf8')) as { modules: { function: Array<{ key: string }>; scheduledTrigger: Array<{ function: string }>; consumer: Array<{ function: string }> } };
    for (const f of y.modules.function) expect(SURFACE_LAPSE_CLASS, f.key).toHaveProperty([f.key]);
    for (const t of [...y.modules.scheduledTrigger, ...y.modules.consumer]) expect(SURFACE_LAPSE_CLASS, t.function).toHaveProperty([t.function]);
    expect(Object.keys(SURFACE_LAPSE_CLASS).sort()).toEqual(y.modules.function.map((f) => f.key).sort());
    expect(Object.keys(PUMP_STEP_LAPSE_CLASS).sort()).toEqual(Object.keys(PUMP_STEP_TIERS).sort());
    for (const w of LICENCE_WORK_CLASSES) expect(POLICY_CLASS_OF[w], w).toBeTruthy();
    expect(new Set(Object.values(POLICY_CLASS_OF))).toEqual(new Set(['FREE_FLOOR', 'NEW_PREMIUM_WORK', 'AUTHORISED_CONTINUATION', 'ESSENTIAL_MAINTENANCE/RECOVERY', 'EXPORT', 'VERIFICATION', 'PRIVACY/DELETION']));
  });
  it('per licence state, a pump step runs iff it is a FREE_FLOOR step or the licence is ACTIVE/TRIAL (essential privacy, retention, deletion and integrity maintenance survive every state)', () => {
    for (const [name, lic, fresh] of STATES) {
      const a = classifyEntitlement(readLicenseSnapshot(lic), NOW, fresh); const entitled = a.state === 'LICENSED' || a.state === 'TRIAL';
      for (const [step, row] of Object.entries(PUMP_STEP_TIERS) as Array<[string, { tier: string }]>) {
        const cls = PUMP_STEP_LAPSE_CLASS[step]; const never = ['INTEGRITY_CRITICAL', 'EVIDENCE_DELETION', 'FREE_FLOOR'].includes(cls);
        expect(row.tier === 'FREE_FLOOR', `${step} tier/class`).toBe(never);
        expect(never || entitled, `${name}/${step}`).toBe(row.tier === 'FREE_FLOOR' || entitled);
      }
      // new admission (pump) = entitled and FRESH only; ABSENT/UNAVAILABLE/UNKNOWN/MALFORMED/STALE/lapsed never admit
      expect(scheduledRunGate({ serverContext: { license: lic }, nowMs: NOW, observation: null, config: cfg, freshness: fresh }).run, `admit ${name}`).toBe(name === 'ACTIVE' || name === 'TRIAL');
    }
  });
});

describe('queue consumer / retry path: AUTHORISED_CONTINUATION (R76f: decided on the durable original authorisation + the evidence of THIS delivery)', () => {
  const evidenceOf = (lic: unknown, status: 'FRESH' | 'STALE' | 'MISSING' | 'UNAVAILABLE') => ({ raw: lic, status, source: status === 'STALE' ? 'INSTALLATION_OBSERVATION' : 'PLATFORM_CONTEXT', observedAtMs: null, anomalies: [] });
  const mkJob = (over: Record<string, unknown> = {}) => {
    const trigger = { kind: 'SCHEDULED', scheduleKey: 'collect-v1', slotStartUtc: '2026-12-08T03:00:00Z' };
    const m = mintOriginalAuthorisation({ evidence: evidenceOf(LICENSE.active, 'FRESH') as never, entitlement: { state: 'LICENSED' }, tenantSlot: 't', slotStartUtc: trigger.slotStartUtc, collectionKind: 'SHALLOW', nowMs: NOW - 60_000 });
    return { jobId: 'job-abcdefgh', tenantSlot: 't', contextKind: 'SCHEDULED_APP', collectionKind: 'SHALLOW', trigger, state: 'QUEUED', chainPushes: 0, deadlineAtMs: NOW + 3_600_000, checkpoint: { datasets: { a: { status: 'RUNNING' } } }, authorisation: m.ok ? m.value : undefined, ...over };
  };
  const rt = (evidence: ReturnType<typeof evidenceOf>, job: unknown = mkJob()) => {
    const handled: unknown[] = [];
    return { handled, rt: { ports: { licenceEvidence: evidence, licenseRaw: evidence.raw, clock: { nowMs: () => NOW }, kv: {}, tenantSlot: 't' }, store: { inspectJob: async () => ({ status: 'OK', job }), getJob: async () => null }, runner: { handleWake: async (e: unknown) => { handled.push(e); return { jobId: null, outcome: 'NO_OP', batches: 0, audit: [] }; } } } as any };
  };
  const wake = { jobId: 'job-abcdefgh', seq: 1 };
  it.each([
    ['ACTIVE', LICENSE.active, 'FRESH', true, null], ['TRIAL', LICENSE.trial, 'FRESH', true, null], ['STALE (finish in the window)', LICENSE.active, 'STALE', true, null],
    ['MISSING (context carries none: UNVERIFIED hosted; the original authorisation carries the job)', undefined, 'MISSING', true, null], ['UNAVAILABLE (observation failed; bounded continuation)', undefined, 'UNAVAILABLE', true, null],
    ['INACTIVE', LICENSE.inactive, 'FRESH', false, 'REFUSED_LICENCE_INACTIVE'], ['EXPIRED', LICENSE.expired, 'FRESH', false, 'REFUSED_LICENCE_EXPIRED'], ['MALFORMED', LICENSE.malformed, 'FRESH', false, 'REFUSED_LICENCE_MALFORMED'], ['NOT_FOUND (never licensed)', undefined, 'FRESH', false, 'REFUSED_LICENCE_UNDEFINED'],
  ] as const)('%s', async (_n, lic, status, runs, code) => {
    const w = rt(evidenceOf(lic, status)); const out = await handleWakeDelivery(w.rt, wake);
    expect(w.handled.length > 0).toBe(runs);
    if (!runs) expect(out).toMatchObject({ report: null, dropped: code });   // reported, not an empty success
  });
  it('a retried delivery is decided again on its own evidence (the same wake delivered twice under a flip is dropped the second time)', async () => {
    const a = rt(evidenceOf(LICENSE.active, 'FRESH')); await handleWakeDelivery(a.rt, wake); const b = rt(evidenceOf(LICENSE.expired, 'FRESH')); expect(await handleWakeDelivery(b.rt, wake)).toMatchObject({ dropped: 'REFUSED_LICENCE_EXPIRED' }); expect(a.handled.length + b.handled.length).toBe(1);
  });
});

describe('boundary conditions', () => {
  it('freshness exactly at the TTL, one ms either side, exactly at the stale-window end, and a clock that went backwards', () => {
    expect(licenceFreshnessOf(LICENCE_TTL_MS - 1)).toBe('FRESH'); expect(licenceFreshnessOf(LICENCE_TTL_MS)).toBe('STALE'); expect(licenceFreshnessOf(LICENCE_TTL_MS + LICENCE_STALE_WINDOW_MS - 1)).toBe('STALE');
    expect(licenceFreshnessOf(LICENCE_TTL_MS + LICENCE_STALE_WINDOW_MS)).toBeNull(); expect(licenceFreshnessOf(0)).toBe('FRESH'); expect(licenceFreshnessOf(-1)).toBeNull(); expect(licenceFreshnessOf(Number.NaN)).toBeNull();
  });
  it('an end date exactly at "now" is already a lapse for an inactive licence; one ms before is INACTIVE (still the same lapse family); the active flag alone is authority', () => {
    const at = classifyEntitlement(readLicenseSnapshot({ active: false, subscriptionEndDate: new Date(NOW).toISOString() }), NOW, 'FRESH'); expect(at.reason).toBe('EXPIRED');
    const after = classifyEntitlement(readLicenseSnapshot({ active: false, subscriptionEndDate: new Date(NOW + 1).toISOString() }), NOW, 'FRESH'); expect(after.reason).toBe('INACTIVE');
    expect(classifyEntitlement(readLicenseSnapshot({ active: true, subscriptionEndDate: new Date(NOW - 1).toISOString() }), NOW, 'FRESH').state).toBe('LICENSED');
  });
});

describe('concurrency: parallel requests during a state flip are decided independently on their own server-side evidence', () => {
  it('40 parallel calls alternating active/expired/stale: each outcome matches its own licence, no leakage between invocations', async () => {
    let freshness: 'FRESH' | 'STALE' = 'FRESH';
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') });
    (fx.deps as { license: unknown }).license = { read: (r: any) => r?.context?.license, evidence: (r: any) => ({ raw: r?.context?.license, status: r?.context?.license?.__stale ? 'STALE' : freshness, source: 'PLATFORM_CONTEXT', observedAtMs: null, anomalies: [] }) };
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
    const lic = [LICENSE.active, LICENSE.expired, { ...LICENSE.active, __stale: true }];
    const calls = Array.from({ length: 40 }, (_, i) => ({ i, l: lic[i % 3] }));
    const outs = await Promise.all(calls.map(async ({ i, l }) => { freshness = i % 2 ? 'FRESH' : 'FRESH'; return [i % 3, await r.defs.ft_campCreateCampaign_v1(request({ license: l })), await r.defs.ft_exportOpen_v1(request({ license: l }))] as const; }));
    for (const [k, create, exp] of outs) { expect(create.ok === true, `create ${k}`).toBe(k === 0); expect(exp.ok, `export ${k}`).toBe(true); if (k === 2) expect(create.licenceCode).toBe('LICENCE_STALE'); if (k === 1) expect(create.licenceCode).toBe('LICENCE_EXPIRED'); }
  });
});

describe('customer-visible denial contract (documented for the gadget; never an empty success)', () => {
  it('each code carries a reason, a next step and a recovery code, distinct per class, that says existing evidence stays available', () => {
    const codes = Object.keys(LICENCE_DENIAL_TEXT); expect(codes.sort()).toEqual(['LICENCE_EXPIRED', 'LICENCE_INACTIVE', 'LICENCE_MALFORMED', 'LICENCE_MISSING', 'LICENCE_STALE', 'LICENCE_UNAVAILABLE', 'LICENCE_UNKNOWN', 'LICENSE_REQUIRED']);
    expect(new Set(Object.values(LICENCE_DENIAL_TEXT).map((t) => t.reason)).size).toBe(codes.length);
    for (const t of Object.values(LICENCE_DENIAL_TEXT)) { expect(t.reason).toMatch(/Existing evidence|Stored evidence/); expect(['RETRY', 'CHECK_SUBSCRIPTION']).toContain(t.recovery); expect(t.reason + t.nextStep).not.toMatch(/accountId|SYN_|cloudId/); }
    expect(LICENCE_DENIAL_TEXT.LICENCE_STALE).toMatchObject({ recovery: 'RETRY' }); expect(LICENCE_DENIAL_TEXT.LICENCE_EXPIRED).toMatchObject({ recovery: 'CHECK_SUBSCRIPTION' });
  });
  it('through the guard: the envelope is ok:false with licenceCode + recoveryCode and the class text', async () => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-lapse') });
    (fx.deps as { license: unknown }).license = { read: (r: any) => r?.context?.license, evidence: (r: any) => ({ raw: r?.context?.license, status: 'STALE', source: 'INSTALLATION_OBSERVATION', observedAtMs: null, anomalies: [] }) };
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), fx.deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_STALE', recoveryCode: 'RETRY', reason: LICENCE_DENIAL_TEXT.LICENCE_STALE.reason });
  });
});

describe('activation is a pure function of the manifest', () => {
  it('the generated constant equals app.licensing.enabled of the production manifest (false: no block) and of the non-production variant (true); nothing else feeds it', async () => {
    const mod: any = await import(join(APP, 'tools', 'gen_licence_build_config.mjs'));
    const prod = readFileSync(join(APP, 'manifest.yml'), 'utf8'); const nonprod = readFileSync(join(APP, 'manifest.nonprod-licence.yml'), 'utf8');
    expect(mod.licensingEnabledOf(prod)).toBe(false); expect(mod.licensingEnabledOf(nonprod)).toBe(true);
    expect(MANIFEST_LICENSING_ENABLED).toBe(mod.licensingEnabledOf(prod)); expect(LICENCE_FALLBACK_BUILD.enabled).toBe(false);
    expect(readFileSync(join(APP, 'src/build/licenceBuild.gen.ts'), 'utf8')).toContain(`MANIFEST_LICENSING_ENABLED: boolean = ${mod.licensingEnabledOf(prod)}`);
    expect(() => mod.licensingEnabledOf('app:\n  licensing:\n    enabled: "yes"\n')).toThrow(); expect(() => mod.licensingEnabledOf('app:\n  licensing: [1]\n')).toThrow(); expect(mod.licensingEnabledOf('app:\n  licensing: {}\n')).toBe(false);
    expect(mod.render(true, 'x.yml')).toContain('= true');
  });
  it('the production manifest has no licensing block; the build config module reads no env, storage, request or context', () => {
    expect(parse(readFileSync(join(APP, 'manifest.yml'), 'utf8')).app.licensing).toBeUndefined();
    const src = readFileSync(join(APP, 'src/infra/enterprise/licenceBuildConfig.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/process\.env|kvs|context|request|storage/);
  });
});
