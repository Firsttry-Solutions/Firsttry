/**
 * R76f installation-scoped licence observation: bounded cache, ONE refresh lease per 5 minutes per installation, 429 / Retry-After handling, stale window, no per-invocation License API call.
 * The kv is an in-memory fake with the KvStore get/set contract the cache store uses; the coordinator is an atomic in-memory lease with the RefreshCoordinator contract.
 */
import { describe, it, expect } from 'vitest';
import { obtainLicenceEvidence, createLicenceEvidenceSource } from '../../../../src/infra/enterprise/licenceEvidence';
import type { RefreshCoordinator } from '../../../../src/infra/enterprise/licenseApiAdapter';
import { licenceCacheKey } from '../../../../src/domain/enterprise/storageKeys';
import { classifyEntitlement, readLicenseSnapshot } from '../../../../src/domain/enterprise/entitlement';

const T0 = Date.UTC(2026, 11, 8, 12); const MIN = 60_000;
const ok = (data: unknown) => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data }] }) });
const http = (status: number, retryAfter: string | null = null) => ({ status, headers: { get: (n: string) => (n === 'Retry-After' ? retryAfter : null) }, json: async () => ({}) });
function rig(responses: any[], build = { enabled: true }) {
  let now = T0; let calls = 0; const store = new Map<string, unknown>(); let until = 0; let extended: number | null = null;
  const kv: any = { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v); } };
  const coordinator: RefreshCoordinator = { reserve: async (n, w) => { if (n < until) return { ok: false }; until = n + w; return { ok: true, token: 'tok' }; }, extend: async (_t, u) => { extended = u; until = Math.max(until, u); } };
  const requestAtlassian = async () => { calls++; const r = responses[Math.min(calls - 1, responses.length - 1)]; if (r instanceof Error) throw r; return r; };
  const deps = { build, clock: { nowMs: () => now }, kv: () => kv, requestAtlassian: requestAtlassian as never, coordinator };
  return { deps, calls: () => calls, advance: (ms: number) => { now += ms; }, extended: () => extended, store };
}
const assess = (e: { raw: unknown; status: any }) => classifyEntitlement(readLicenseSnapshot(e.raw), T0, e.status);

describe('provenance by source', () => {
  it('a present context licence is FRESH platform evidence and makes NO request, in both build configurations', async () => {
    for (const enabled of [true, false]) for (const kind of ['RESOLVER', 'ASYNC'] as const) {
      const r = rig([ok({ active: false })], { enabled }); const e = await obtainLicenceEvidence({ active: true }, kind, r.deps); expect(e).toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT', raw: { active: true } }); expect(r.calls()).toBe(0);
    }
  });
  it('free configuration: absent on the resolver = the documented "no licence object" (FRESH, UNLICENSED); absent on a scheduled / queue context = MISSING (never permission); no request either way', async () => {
    const r = rig([ok({ active: true })], { enabled: false });
    const a = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(a).toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT' }); expect(assess(a).reason).toBe('LICENSE_UNDEFINED');
    const b = await obtainLicenceEvidence(undefined, 'ASYNC', r.deps); expect(b.status).toBe('MISSING'); expect(assess(b).reason).toBe('LICENCE_MISSING'); expect(r.calls()).toBe(0);
  });
  it.each([[undefined], [null], ['true'], [1], [{}]])('a non-boolean-true build switch %j is the free configuration', async (v) => { const r = rig([ok({ active: true })], { enabled: v as never }); expect((await obtainLicenceEvidence(undefined, 'ASYNC', r.deps)).status).toBe('MISSING'); expect(r.calls()).toBe(0); });
  it('licensing-enabled with no License API port wired is MISSING', async () => { const r = rig([]); expect((await obtainLicenceEvidence(undefined, 'RESOLVER', { ...r.deps, requestAtlassian: undefined })).status).toBe('MISSING'); });
});

describe('installation-scoped observation (licensing-enabled build, no context licence)', () => {
  it('fresh ACTIVE answer: FRESH installation observation with its observation time; the second invocation within the TTL reads the cache (no request)', async () => {
    const r = rig([ok({ active: true, isEvaluation: false })]);
    const a = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(a).toMatchObject({ status: 'FRESH', source: 'INSTALLATION_OBSERVATION', observedAtMs: T0 }); expect(assess(a).state).toBe('LICENSED');
    r.advance(10 * MIN); const b = await obtainLicenceEvidence(undefined, 'ASYNC', r.deps); expect(b).toMatchObject({ status: 'FRESH', observedAtMs: T0 }); expect(r.calls()).toBe(1);
  });
  it('NEVER one License API call per invocation: 200 parallel invocations over an empty cache make exactly ONE request (one lease holder); the others get UNAVAILABLE, never FRESH', async () => {
    const r = rig([ok({ active: true })]);
    const outs = await Promise.all(Array.from({ length: 200 }, (_, i) => obtainLicenceEvidence(undefined, i % 2 ? 'RESOLVER' : 'ASYNC', r.deps)));
    expect(r.calls()).toBe(1); expect(outs.filter((o) => o.status === 'FRESH').length).toBeGreaterThanOrEqual(1);
    for (const o of outs) if (o.status !== 'FRESH') expect(o).toMatchObject({ status: 'UNAVAILABLE', raw: undefined });
  });
  it('1000 invocations spread over 59 minutes make at most one request per 5-minute lease window (and one per TTL, since the cache is served)', async () => {
    const r = rig([ok({ active: true })]); for (let i = 0; i < 1000; i++) { await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); r.advance(3_540); }
    expect(r.calls()).toBeLessThanOrEqual(2);
  });
  it('429 with no cache: UNAVAILABLE; the lease is extended to Retry-After (capped at 1 h) so no further request is made; recovery after it: FRESH', async () => {
    const r = rig([http(429, '900'), ok({ active: true })]);
    expect((await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).status).toBe('UNAVAILABLE'); expect(r.extended()).toBe(T0 + 900_000);
    r.advance(6 * MIN); expect((await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).status).toBe('UNAVAILABLE'); expect(r.calls()).toBe(1);
    r.advance(10 * MIN); expect(await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).toMatchObject({ status: 'FRESH', source: 'INSTALLATION_OBSERVATION' }); expect(r.calls()).toBe(2);
  });
  it('past the TTL with the API failing: STALE (never active, flagged) inside the 30 min window, UNAVAILABLE beyond it', async () => {
    const r = rig([ok({ active: true }), http(500)]);
    await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); r.advance(65 * MIN);
    const stale = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(stale).toMatchObject({ status: 'STALE', source: 'INSTALLATION_OBSERVATION' }); expect(assess(stale)).toMatchObject({ state: 'UNKNOWN', reason: 'LICENCE_STALE' });
    r.advance(40 * MIN); const gone = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(gone.status).toBe('UNAVAILABLE'); expect(assess(gone).state).toBe('UNKNOWN');
  });
  it('recovery: a successful refresh after unavailability returns FRESH and replaces the cache', async () => {
    const r = rig([http(500), ok({ active: false })]); expect((await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).status).toBe('UNAVAILABLE');
    r.advance(6 * MIN); const e = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(e.status).toBe('FRESH'); expect(assess(e).reason).toBe('INACTIVE');
  });
  it.each([['a thrown request', new Error('net')], ['HTTP 503', http(503)], ['a wrong body shape', { status: 200, json: async () => ({ nope: 1 }) }], ['a malformed licence value', ok({ active: 'yes' })]])('%s with no cache is UNAVAILABLE, never FRESH, never an active licence', async (_n, resp) => {
    const r = rig([resp]); const e = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(e.status).toBe('UNAVAILABLE'); expect(assess(e)).toMatchObject({ state: 'UNKNOWN' });
  });
  it('documented "no licence" (NOT_FOUND) is FRESH and undefined (UNLICENSED), distinct from unavailable', async () => {
    const r = rig([{ status: 200, json: async () => ({ results: [{ appId: 'a1', error: { type: 'NOT_FOUND' } }] }) }]); const e = await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps); expect(e).toMatchObject({ status: 'FRESH', raw: undefined }); expect(assess(e).reason).toBe('LICENSE_UNDEFINED');
  });
  it('an unreadable cache is a miss (fail closed), a poisoned cache entry is a miss', async () => {
    const r = rig([http(500)]); r.deps.kv = () => ({ get: async () => { throw new Error('kv down'); }, set: async () => { throw new Error('kv down'); } }) as never; expect((await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).status).toBe('UNAVAILABLE');
    const p = rig([http(500)]); p.store.set(licenceCacheKey(), { fetchedAtMs: T0, outcome: 'OK', raw: { active: 'yes' } }); expect((await obtainLicenceEvidence(undefined, 'RESOLVER', p.deps)).status).toBe('UNAVAILABLE');
  });
  it('a coordinator that throws is no reservation: no request, UNAVAILABLE', async () => { const r = rig([ok({ active: true })]); r.deps.coordinator = { reserve: async () => { throw new Error('lease store down'); }, extend: async () => undefined }; expect((await obtainLicenceEvidence(undefined, 'RESOLVER', r.deps)).status).toBe('UNAVAILABLE'); expect(r.calls()).toBe(0); });
});

describe('resolver port: server context only, memoised per request', () => {
  it('only request.context.license is read (payload, top-level fields and client values are ignored); one evidence per request object', async () => {
    const r = rig([ok({ active: true })]); const src = createLicenceEvidenceSource(r.deps);
    const req = { context: {}, payload: { license: { active: true } }, license: { active: true } };
    expect(src.read(req)).toBeUndefined(); const a = await src.evidence(req); const b = await src.evidence(req); expect(a).toBe(b); expect(r.calls()).toBe(1);
    const withCtx = { context: { license: { active: false } } }; expect(await src.evidence(withCtx)).toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT', raw: { active: false } });
  });
});
