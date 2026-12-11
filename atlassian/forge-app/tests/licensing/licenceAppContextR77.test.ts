/**
 * R77 getAppContext() licence source (LOCAL_PROVEN on the SIMULATED platform; the hosted shape of getAppContext in a scheduled trigger is UNVERIFIED, see docs/enterprise/LICENCE_APPCONTEXT_R77.md).
 * One resolver (licenceEvidence.obtainLicenceEvidence) with the precedence (1) context.license, (2) getAppContext().license, (3) cache with an explicit TTL, (4) License API fallback (build switch only).
 * Part A: precedence, states and typed reasons of the resolver itself. Part B: injected test source restricted to non-production by environmentType. Part C: static pins (one binding, no production injection, free build never asks).
 * The state x entry-point matrix (scheduled, resolver, queue, retention, deletion) is in licenceAppContextMatrixR77.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import YAML from 'yaml';
import { MemKv } from '../support/r77/fakes.mts';
import { obtainLicenceEvidence, TEST_SOURCE_ENVIRONMENTS, type AppContextLicenceView, type LicenceEvidenceDeps } from '../../src/infra/enterprise/licenceEvidence';
import { licenceStateOf } from '../../src/domain/enterprise/licenceState';
import { licenceCacheKey } from '../../src/domain/enterprise/storageKeys';
import { LICENCE_TTL_MS, LICENCE_STALE_WINDOW_MS } from '../../src/domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../src/domain/enterprise/entitlement';
import { mintOriginalAuthorisation } from '../../src/domain/enterprise/collection/queuedAuthorisation';

const NOW = Date.UTC(2026, 11, 11, 12); const MIN = 60_000;
const ACTIVE = { active: true, isEvaluation: false, type: 'COMMERCIAL' }; const TRIAL = { active: true, isEvaluation: true, trialEndDate: '2027-01-05T00:00:00Z' };
const INACTIVE = { active: false }; const EXPIRED = { active: false, subscriptionEndDate: '2026-11-01T00:00:00Z' };
const ok = (data: unknown) => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data }] }) });
const http = (status: number) => ({ status, headers: { get: () => null }, json: async () => ({}) });

function rig(o: { enabled?: boolean; ctx?: () => AppContextLicenceView; api?: unknown[]; testSource?: () => unknown; kv?: MemKv } = {}) {
  const kv = o.kv ?? new MemKv(); let now = NOW; let apiCalls = 0; let appCalls = 0; let until = 0;
  const responses = o.api ?? [];
  const d: LicenceEvidenceDeps = {
    build: { enabled: o.enabled ?? true }, clock: { nowMs: () => now }, kv: () => kv,
    ...(o.ctx ? { appContext: () => { appCalls++; return o.ctx!(); } } : {}),
    ...(o.api ? { requestAtlassian: (async () => { apiCalls++; const r = responses[Math.min(apiCalls - 1, responses.length - 1)]; if (r instanceof Error) throw r; return r; }) as never } : {}),
    coordinator: { reserve: async (n: number, w: number) => { if (n < until) return { ok: false as const }; until = n + w; return { ok: true as const, token: 't' }; }, extend: async () => undefined },
    ...(o.testSource ? { testSource: o.testSource } : {}),
  };
  return { d, kv, api: () => apiCalls, app: () => appCalls, advance: (ms: number) => { now += ms; }, now: () => now };
}
const view = (license: unknown, environmentType: unknown = 'PRODUCTION') => () => ({ license, environmentType });
const state = (r: ReturnType<typeof rig>, e: Awaited<ReturnType<typeof obtainLicenceEvidence>>) => licenceStateOf(r.d.build.enabled, e, r.now());

describe('A. precedence: (1) context.license > (2) getAppContext().license > (3) cache (explicit TTL) > (4) License API', () => {
  it('(1) a present context.license wins: getAppContext, cache and API are not consulted', async () => {
    const r = rig({ ctx: view(INACTIVE), api: [ok(INACTIVE)] }); const e = await obtainLicenceEvidence(ACTIVE, 'ASYNC', r.d);
    expect(e).toMatchObject({ raw: ACTIVE, status: 'FRESH', source: 'PLATFORM_CONTEXT' }); expect(r.app()).toBe(0); expect(r.api()).toBe(0); expect(r.kv.m.size).toBe(0);
  });
  it.each([['active', ACTIVE, 'ACTIVE'], ['trial', TRIAL, 'TRIAL'], ['inactive', INACTIVE, 'INACTIVE'], ['expired', EXPIRED, 'EXPIRED']] as const)('(2) %s from getAppContext: FRESH, source APP_CONTEXT, no API call, written through to the cache', async (_n, lic, st) => {
    for (const kind of ['ASYNC', 'RESOLVER'] as const) {
      const r = rig({ ctx: view(lic), api: [http(500)] }); const e = await obtainLicenceEvidence(undefined, kind, r.d);
      expect(e).toMatchObject({ raw: lic, status: 'FRESH', source: 'APP_CONTEXT' }); expect(r.api()).toBe(0);
      expect(state(r, e)).toMatchObject({ state: st, premiumAllowed: st === 'ACTIVE' || st === 'TRIAL' });
      expect((r.kv.m.get(licenceCacheKey()) as any)).toMatchObject({ outcome: 'OK', raw: expect.objectContaining({ active: lic.active }) });
    }
  });
  it('(2) beats a conflicting License API / cache: an inactive getAppContext licence is not overridden by a cached active one', async () => {
    const r = rig({ ctx: view(INACTIVE), api: [ok(ACTIVE)] });
    r.kv.m.set(licenceCacheKey(), { fetchedAtMs: NOW - MIN, outcome: 'OK', raw: { active: true } });
    expect(state(r, await obtainLicenceEvidence(undefined, 'ASYNC', r.d)).state).toBe('INACTIVE');
  });
  it('(3) getAppContext throws, cache FRESH: served (typed CACHE_SERVED), no API call; the explicit TTL is the documented one-hour window', async () => {
    const seed = rig({ ctx: view(ACTIVE) }); await obtainLicenceEvidence(undefined, 'ASYNC', seed.d);
    const r = rig({ kv: seed.kv, ctx: () => { throw new Error('no runtime'); }, api: [http(500)] }); r.advance(59 * MIN);
    const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(e).toMatchObject({ raw: { active: true }, status: 'FRESH', source: 'INSTALLATION_OBSERVATION' }); expect(e.anomalies).toContain('LICENCE_APPCONTEXT_THREW'); expect(r.api()).toBe(0);
    expect(LICENCE_TTL_MS).toBe(60 * MIN); expect(LICENCE_STALE_WINDOW_MS).toBe(30 * MIN);
  });
  it('(3) past the TTL with no way to refresh: STALE (never active), explicit; past TTL + 30 min: nothing is served (RETRIEVAL_FAILURE)', async () => {
    const seed = rig({ ctx: view(ACTIVE) }); await obtainLicenceEvidence(undefined, 'ASYNC', seed.d);
    const r = rig({ kv: seed.kv, ctx: () => { throw new Error('x'); } });
    r.advance(65 * MIN); const stale = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(stale.status).toBe('STALE'); expect(classifyEntitlement(readLicenseSnapshot(stale.raw), r.now(), stale.status)).toMatchObject({ state: 'UNKNOWN', reason: 'LICENCE_STALE' }); expect(state(r, stale).state).toBe('STALE');
    r.advance(30 * MIN); const gone = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(gone.status).toBe('UNAVAILABLE'); expect(gone.anomalies).toContain('LICENCE_APPCONTEXT_THREW'); expect(state(r, gone).state).toBe('RETRIEVAL_FAILURE');
  });
  it('(4) getAppContext carries no licence and nothing is cached: the License API answers (ACTIVE, NOT_FOUND = never licensed); one call for many invocations (reservation)', async () => {
    const r = rig({ ctx: view(undefined), api: [ok(ACTIVE)] });
    for (let i = 0; i < 5; i++) expect(state(r, await obtainLicenceEvidence(undefined, 'ASYNC', r.d)).state).toBe('ACTIVE');
    expect(r.api()).toBe(1);
    const n = rig({ ctx: view(undefined), api: [{ status: 200, json: async () => ({ results: [{ appId: 'a1', error: { type: 'NOT_FOUND' } }] }) }] });
    expect(state(n, await obtainLicenceEvidence(undefined, 'ASYNC', n.d)).state).toBe('NO_LICENCE');
  });
  it('(4) rate limit: a 429 / 500 with no cache is a typed RETRIEVAL_FAILURE (never active, never unlicensed-by-default); recovery when the API answers', async () => {
    const r = rig({ ctx: view(undefined), api: [http(429), ok(TRIAL)] });
    const e1 = await obtainLicenceEvidence(undefined, 'ASYNC', r.d); expect(e1.status).toBe('UNAVAILABLE'); expect(e1.anomalies).toContain('LICENCE_FALLBACK_RATE_LIMITED'); expect(state(r, e1).state).toBe('RETRIEVAL_FAILURE');
    r.advance(2 * MIN); expect((await obtainLicenceEvidence(undefined, 'ASYNC', r.d)).status).toBe('UNAVAILABLE'); expect(r.api()).toBe(1);   // inside the 5 minute reservation: no second request
    r.advance(6 * MIN); expect(state(r, await obtainLicenceEvidence(undefined, 'ASYNC', r.d)).state).toBe('TRIAL'); expect(r.api()).toBe(2);
  });
  it('missing: getAppContext not wired / no licence, no API wired, no cache = MISSING (typed), never permission; getAppContext throwing with nothing else = RETRIEVAL_FAILURE', async () => {
    const m = rig({ ctx: view(undefined) }); const em = await obtainLicenceEvidence(undefined, 'ASYNC', m.d); expect(em.status).toBe('MISSING'); expect(state(m, em).state).toBe('MISSING');
    const t = rig({ ctx: () => { throw new Error('x'); } }); const et = await obtainLicenceEvidence(undefined, 'ASYNC', t.d); expect(et.status).toBe('UNAVAILABLE'); expect(state(t, et).state).toBe('RETRIEVAL_FAILURE');
    expect(classifyEntitlement(readLicenseSnapshot(em.raw), NOW, em.status).state).toBe('UNKNOWN');
  });
  it('a malformed getAppContext licence is an untrusted answer: classified UNKNOWN (RETRIEVAL_FAILURE), never cached, never premium', async () => {
    const r = rig({ ctx: view({ active: 'yes' }) }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(state(r, e)).toMatchObject({ state: 'RETRIEVAL_FAILURE', premiumAllowed: false }); expect(r.kv.m.size).toBe(0);
  });
  it('an unusable getAppContext answer (null / primitive) is a typed failure, not a licence', async () => {
    const r = rig({ ctx: (() => null) as never }); expect((await obtainLicenceEvidence(undefined, 'ASYNC', r.d)).status).toBe('UNAVAILABLE');
  });
  it('the durable queue authorisation records provenance APP_CONTEXT and is minted only from FRESH active evidence', async () => {
    const r = rig({ ctx: view(ACTIVE) }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d); const a = classifyEntitlement(readLicenseSnapshot(e.raw), r.now(), e.status);
    const m: any = mintOriginalAuthorisation({ evidence: e, entitlement: a, tenantSlot: 't', slotStartUtc: '2026-12-11T03:00:00Z', collectionKind: 'FULL', nowMs: r.now() });
    expect(m.ok).toBe(true); expect(m.value.evidenceSource).toBe('APP_CONTEXT');
    const ri = rig({ ctx: view(INACTIVE) }); const ei = await obtainLicenceEvidence(undefined, 'ASYNC', ri.d);
    expect(mintOriginalAuthorisation({ evidence: ei, entitlement: classifyEntitlement(readLicenseSnapshot(ei.raw), ri.now(), ei.status), tenantSlot: 't', slotStartUtc: 's', collectionKind: 'FULL', nowMs: 1 })).toMatchObject({ ok: false, reason: 'NOT_ENTITLED' });
  });
});

describe('A2. FREE build (no licensing block): nothing about the licence changes and getAppContext is never asked', () => {
  it.each([['RESOLVER'], ['ASYNC']] as const)('%s: getAppContext / API / cache untouched; resolver = documented "no licence object", async = MISSING (unchanged R76f behaviour)', async (kind) => {
    const r = rig({ enabled: false, ctx: view(ACTIVE), api: [ok(ACTIVE)] }); const e = await obtainLicenceEvidence(undefined, kind, r.d);
    expect(r.app()).toBe(0); expect(r.api()).toBe(0); expect(r.kv.m.size).toBe(0);
    expect(e.status).toBe(kind === 'RESOLVER' ? 'FRESH' : 'MISSING'); expect(e.raw).toBeUndefined(); expect(licenceStateOf(false, e, NOW)).toEqual({ state: 'FREE_BUILD', premiumAllowed: false, reasons: [] });
  });
  it('a context licence in the free build is still honoured exactly as before', async () => {
    const r = rig({ enabled: false }); expect(await obtainLicenceEvidence(ACTIVE, 'ASYNC', r.d)).toMatchObject({ raw: ACTIVE, source: 'PLATFORM_CONTEXT' });
  });
});

describe('B. injected test source: honoured only in an authorised non-production context (getAppContext().environmentType)', () => {
  it('authorised environments are exactly DEVELOPMENT and STAGING', () => { expect([...TEST_SOURCE_ENVIRONMENTS]).toEqual(['DEVELOPMENT', 'STAGING']); });
  it.each([['DEVELOPMENT'], ['STAGING'], ['staging']])('%s: honoured (source TEST_INJECTION, typed LICENCE_TEST_SOURCE_ACTIVE), in the paid build and in the free build', async (env) => {
    for (const enabled of [true, false]) {
      const r = rig({ enabled, ctx: view(undefined, env), testSource: () => ACTIVE }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
      expect(e).toMatchObject({ raw: ACTIVE, status: 'FRESH', source: 'TEST_INJECTION' }); expect(e.anomalies).toContain('LICENCE_TEST_SOURCE_ACTIVE');
    }
  });
  it('PRODUCTION refuses the injection (typed LICENCE_TEST_SOURCE_REFUSED_PRODUCTION): the real sources decide, in both builds', async () => {
    const paid = rig({ ctx: view(undefined, 'PRODUCTION'), testSource: () => ACTIVE, api: [http(500)] }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', paid.d);
    expect(e.source).not.toBe('TEST_INJECTION'); expect(e.anomalies).toContain('LICENCE_TEST_SOURCE_REFUSED_PRODUCTION'); expect(state(paid, e).premiumAllowed).toBe(false);
    const free = rig({ enabled: false, ctx: view(undefined, 'PRODUCTION'), testSource: () => ACTIVE }); const ef = await obtainLicenceEvidence(undefined, 'RESOLVER', free.d);
    expect(ef.raw).toBeUndefined(); expect(ef.source).toBe('PLATFORM_CONTEXT'); expect(ef.anomalies).toContain('LICENCE_TEST_SOURCE_REFUSED_PRODUCTION');
  });
  it.each([['no environmentType', null], ['empty', ''], ['a number', 7], ['unknown name', 'PREVIEW'], ['getAppContext throws', 'THROW'], ['getAppContext not wired', 'NOWIRE']])('%s: refused (ENVIRONMENT_UNKNOWN), fail closed', async (_n, env) => {
    const r = rig({ ...(env === 'NOWIRE' ? {} : { ctx: env === 'THROW' ? () => { throw new Error('x'); } : view(undefined, env) }), testSource: () => ACTIVE, api: [http(500)] });
    const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(e.source).not.toBe('TEST_INJECTION'); expect(e.anomalies).toContain('LICENCE_TEST_SOURCE_REFUSED_ENVIRONMENT_UNKNOWN'); expect(state(r, e).premiumAllowed).toBe(false);
  });
  it('an injected source never replaces a real platform value: context.license and getAppContext().license win even in STAGING', async () => {
    const c = rig({ ctx: view(undefined, 'STAGING'), testSource: () => ACTIVE }); expect((await obtainLicenceEvidence(INACTIVE, 'ASYNC', c.d)).source).toBe('PLATFORM_CONTEXT');
    const a = rig({ ctx: view(INACTIVE, 'STAGING'), testSource: () => ACTIVE }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', a.d);
    expect(e.source).toBe('APP_CONTEXT'); expect(state(a, e).state).toBe('INACTIVE');
  });
  it('an injected licence never mints a durable queue authorisation', async () => {
    const r = rig({ ctx: view(undefined, 'STAGING'), testSource: () => ACTIVE }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(mintOriginalAuthorisation({ evidence: e, entitlement: { state: 'LICENSED' }, tenantSlot: 't', slotStartUtc: 's', collectionKind: 'FULL', nowMs: 1 })).toEqual({ ok: false, reason: 'EVIDENCE_SOURCE_TEST' });
  });
  it('a throwing test source cannot grant: the invocation is UNAVAILABLE', async () => {
    const r = rig({ ctx: view(undefined, 'STAGING'), testSource: () => { throw new Error('boom'); } }); const e = await obtainLicenceEvidence(undefined, 'ASYNC', r.d);
    expect(e.status).toBe('UNAVAILABLE'); expect(state(r, e).premiumAllowed).toBe(false);
  });
});

describe('C. static pins', () => {
  const SRC = join(__dirname, '../../src');
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'gadget-ui' || n === '__tests__' ? [] : walk(p)) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []; });
  const files = walk(SRC);
  it('getAppContext is referenced in exactly one shipped file (the binding, licenceForge.ts); no shipped file reads it for anything but license and environmentType', () => {
    const users = files.filter((f) => /getAppContext/.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))).map((f) => relative(SRC, f));
    expect(users).toEqual(['infra/enterprise/licenceForge.ts']);
    const t = readFileSync(join(SRC, 'infra/enterprise/licenceForge.ts'), 'utf8'); expect(t).toMatch(/license: c\.license, environmentType: c\.environmentType/); expect(t.slice(t.indexOf('forgeAppContextView'))).not.toMatch(/installation|permissions|invocationId/);
  });
  it('production wiring never supplies a test source (forgeRuntime, scheduled, consumer, composition callers), and no env var or request value can', () => {
    for (const f of ['infra/enterprise/forgeRuntime.ts', 'enterprise/scheduled.ts', 'enterprise/consumer.ts']) expect(readFileSync(join(SRC, f), 'utf8'), f).not.toMatch(/testSource|licenceTestSource/);
    const ev = readFileSync(join(SRC, 'infra/enterprise/licenceEvidence.ts'), 'utf8'); expect(ev).not.toMatch(/process\.env/);
    const users = files.filter((f) => /testSource|licenceTestSource/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f)).sort();
    expect(users).toEqual(['infra/enterprise/deps.ts', 'infra/enterprise/licenceComposition.ts', 'infra/enterprise/licenceEvidence.ts']);
  });
  it('the shipped manifest still carries no licensing block and the scheduled trigger has no appIsLicensed filter (entitlement is enforced in code: the pump also does mandatory maintenance)', () => {
    const m: any = YAML.parse(readFileSync(join(__dirname, '../../manifest.yml'), 'utf8')); expect(m.app.licensing ?? null).toBeNull();
    for (const t of m.modules.scheduledTrigger ?? []) expect(t.filter?.appIsLicensed).toBeUndefined();
  });
});
