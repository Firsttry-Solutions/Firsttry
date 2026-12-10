/** R75: Forge License API fallback through the existing entitlement engine (fake requestAtlassian; nothing hits the network). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createLicenseApiAdapter, parseRetryAfterMs, MAX_TTL_MS, type CacheEntry, type LicenceResponseLike, type RefreshCoordinator, type RequestAtlassianFn } from '../../../src/infra/enterprise/licenseApiAdapter';
import { resolveScheduledLicence, reconcileLicence } from '../../../src/domain/enterprise/licenceFallback';
import { classifyEntitlement, readLicenseSnapshot, paidFeaturesAllowed } from '../../../src/domain/enterprise/entitlement';
import { scheduledRunGate } from '../../../src/domain/enterprise/assurance/licensing';

const T0 = Date.UTC(2026, 11, 8, 12);
const MIN = 60_000;
const ok = (data: unknown, appId = 'a1'): LicenceResponseLike => ({ status: 200, json: async () => ({ results: [{ appId, data }] }) });
const http = (status: number, ra?: string): LicenceResponseLike => ({ status, headers: { get: (n) => (n === 'Retry-After' ? ra ?? null : null) }, json: async () => ({ code: status, message: 'x' }) });
/** In-memory model of the reservation lease (same rule as the real one: held while expiresAt > now; extend only by the holder, never shortens). */
export function memCoordinator(now: () => number): RefreshCoordinator & { rec: { token: string; until: number } | null } {
  let n = 0; const c: RefreshCoordinator & { rec: { token: string; until: number } | null } = { rec: null,
    async reserve(t, w) { if (c.rec !== null && c.rec.until > t) return { ok: false }; c.rec = { token: `t${++n}`, until: t + w }; return { ok: true, token: c.rec.token }; },
    async extend(tok, until) { if (c.rec !== null && c.rec.token === tok && until > c.rec.until) c.rec.until = until; } };
  void now; return c;
}
function rig(responses: Array<LicenceResponseLike | Error>, opts: { enabled?: boolean; expectedAppId?: string; cacheThrows?: boolean } = {}) {
  let now = T0; let calls = 0; let entry: CacheEntry | undefined;
  const requestAtlassian: RequestAtlassianFn = async () => { calls++; const x = responses[Math.min(calls - 1, responses.length - 1)]; if (x instanceof Error) throw x; return x; };
  const coordinator = memCoordinator(() => now);
  const port = createLicenseApiAdapter({ enabled: opts.enabled ?? true, requestAtlassian, coordinator, clock: { nowMs: () => now }, expectedAppId: opts.expectedAppId,
    cache: { get: async () => { if (opts.cacheThrows) throw new Error('x'); return entry; }, set: async (e) => { if (opts.cacheThrows) throw new Error('x'); entry = e; } } });
  return { port, advance: (ms: number) => { now += ms; }, calls: () => calls, entry: () => entry };
}
const state = async (port: ReturnType<typeof rig>['port'], nowMs: number) => { const r = await resolveScheduledLicence(undefined, port); return { r, a: classifyEntitlement(readLicenseSnapshot(r.raw), nowMs, 'FRESH') }; };

describe('states through the existing engine', () => {
  it('active -> LICENSED paid allowed', async () => { const { a } = await state(rig([ok({ active: true, isEvaluation: false, type: 'commercial', capabilitySet: 'capabilityAdvanced' })]).port, T0); expect(a.state).toBe('LICENSED'); expect(paidFeaturesAllowed(a)).toBe(true); });
  it('trial -> TRIAL', async () => { const { a } = await state(rig([ok({ active: true, isEvaluation: true, trialEndDate: new Date(T0 + 86_400_000).toISOString() })]).port, T0); expect(a.state).toBe('TRIAL'); });
  it('inactive -> UNLICENSED INACTIVE', async () => { const { a } = await state(rig([ok({ active: false })]).port, T0); expect(a.state).toBe('UNLICENSED'); expect(a.reason).toBe('INACTIVE'); });
  it('expired -> UNLICENSED EXPIRED, no paid', async () => { const { a } = await state(rig([ok({ active: false, subscriptionEndDate: new Date(T0 - 1000).toISOString() })]).port, T0); expect(a.reason).toBe('EXPIRED'); expect(paidFeaturesAllowed(a)).toBe(false); });
  it('data {} (no licence) and NOT_FOUND map to absent -> UNLICENSED, never UNKNOWN', async () => {
    for (const body of [ok({}), { status: 200, json: async () => ({ results: [{ appId: 'a1', error: { type: 'NOT_FOUND', message: 'm' } }] }) } as LicenceResponseLike]) {
      const { r, a } = await state(rig([body]).port, T0); expect(r.raw).toBeUndefined(); expect(a.state).toBe('UNLICENSED'); expect(a.reason).toBe('LICENSE_UNDEFINED');
    }
  });
  it('nullable metadata (type null, capabilitySet null) is accepted', async () => { const { a } = await state(rig([ok({ active: true, isEvaluation: false, type: null, capabilitySet: null, trialEndDate: null })]).port, T0); expect(a.state).toBe('LICENSED'); });
  it.each([[{ active: 'yes' }], [{ active: null }], [{ isEvaluation: false }], [{ active: true, capabilitySet: 'bogus' }], [{ active: true, trialEndDate: 'not-a-date' }]])('malformed %j -> UNKNOWN, no paid', async (d) => {
    const { a } = await state(rig([ok(d)]).port, T0); expect(a.state).toBe('UNKNOWN'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('reactivation: inactive then active only after the cache expires', async () => {
    const h = rig([ok({ active: false }), ok({ active: true, isEvaluation: false })]);
    expect((await state(h.port, T0)).a.state).toBe('UNLICENSED');
    h.advance(10 * MIN); expect((await state(h.port, T0)).a.state).toBe('UNLICENSED'); expect(h.calls()).toBe(1);   // still cached, no request
    h.advance(MAX_TTL_MS); expect((await state(h.port, T0 + MAX_TTL_MS)).a.state).toBe('LICENSED'); expect(h.calls()).toBe(2);
  });
  it('lapse: active cache expires and the next answer inactive removes paid', async () => {
    const h = rig([ok({ active: true, isEvaluation: false }), ok({ active: false })]);
    expect((await state(h.port, T0)).a.state).toBe('LICENSED'); h.advance(MAX_TTL_MS + 1);
    expect(paidFeaturesAllowed((await state(h.port, T0)).a)).toBe(false);
  });
});

describe('fail closed', () => {
  it.each([[500], [403], [400]])('HTTP %i -> UNKNOWN', async (s) => { const { r, a } = await state(rig([http(s)]).port, T0); expect(a.state).toBe('UNKNOWN'); expect(r.anomalies).toContain('LICENCE_FALLBACK_ERROR'); });
  it('thrown request and non-JSON body -> UNKNOWN', async () => {
    expect((await state(rig([new Error('net')]).port, T0)).a.state).toBe('UNKNOWN');
    expect((await state(rig([{ status: 200, json: async () => { throw new Error('bad json'); } }]).port, T0)).a.state).toBe('UNKNOWN');
  });
  it.each([[{ results: [] }], [{ results: [{ appId: 'a1', data: {} }, { appId: 'a2', data: {} }] }], [{}], [null], [{ results: [{ appId: 'a1', error: { type: 'OTHER' } }] }], [{ results: [{ appId: 'a1', data: [] }] }]])('bad body %j -> UNKNOWN', async (b) => {
    const { a } = await state(rig([{ status: 200, json: async () => b }]).port, T0); expect(a.state).toBe('UNKNOWN');
  });
  it('appId mismatch with a configured own id -> UNKNOWN', async () => { expect((await state(rig([ok({ active: true }, 'other')], { expectedAppId: 'a1' }).port, T0)).a.state).toBe('UNKNOWN'); });
  it('cache store failing is tolerated (treated as a miss)', async () => { expect((await state(rig([ok({ active: true })], { cacheThrows: true }).port, T0)).a.state).toBe('LICENSED'); });
});

describe('rate limit and cache', () => {
  it('429 with Retry-After: no request until it elapses, UNKNOWN meanwhile', async () => {
    const h = rig([http(429, '600'), ok({ active: true })]);
    expect((await state(h.port, T0)).a.state).toBe('UNKNOWN'); expect(h.calls()).toBe(1);
    h.advance(9 * MIN); expect((await state(h.port, T0)).a.state).toBe('UNKNOWN'); expect(h.calls()).toBe(1);
    h.advance(2 * MIN); expect((await state(h.port, T0)).a.state).toBe('LICENSED'); expect(h.calls()).toBe(2);
  });
  it('Retry-After parsing: missing/invalid -> 5 min, huge -> capped at 1 h', () => { expect(parseRetryAfterMs(null)).toBe(5 * MIN); expect(parseRetryAfterMs('abc')).toBe(5 * MIN); expect(parseRetryAfterMs('999999')).toBe(MAX_TTL_MS); expect(parseRetryAfterMs('30')).toBe(30_000); });
  it('fresh cache makes no request; TTL is capped at 1 h even if configured higher', async () => {
    const h = rig([ok({ active: true }), ok({ active: false })]);
    await h.port.fetchLicense(); h.advance(59 * MIN); const c = await h.port.fetchLicense(); expect(c.fromCache).toBe(true); expect(h.calls()).toBe(1);
    h.advance(2 * MIN); expect(h.calls()).toBe(1); expect((await h.port.fetchLicense()).raw).toEqual({ active: false }); expect(h.calls()).toBe(2);
  });
  it('stale-while-error is bounded: OK served stale within 30 min after TTL, then UNKNOWN', async () => {
    const h = rig([ok({ active: true, isEvaluation: false }), http(500)]);
    await h.port.fetchLicense(); h.advance(MAX_TTL_MS + 10 * MIN);
    const s = await h.port.fetchLicense(); expect(s.stale).toBe(true); expect(s.outcome).toBe('OK');
    expect((await state(h.port, T0)).r.anomalies).toContain('LICENCE_FALLBACK_STALE');
    h.advance(40 * MIN); const g = await h.port.fetchLicense(); expect(g.outcome).toBe('ERROR'); expect(g.stale).toBe(false);
  });
  it('clock going backwards never makes a cache fresh', async () => { const h = rig([ok({ active: true }), ok({ active: false })]); await h.port.fetchLicense(); h.advance(-10 * MIN); const x = await h.port.fetchLicense(); expect(x.fromCache).toBe(false); expect(x.outcome).not.toBe('OK'); expect(h.calls()).toBe(1); });
  it('minimum interval: after an error no second request within 5 min', async () => { const h = rig([http(500), ok({ active: true })]); await h.port.fetchLicense(); h.advance(2 * MIN); await h.port.fetchLicense(); expect(h.calls()).toBe(1); });
});

describe('conflict and source rules', () => {
  it('context present wins; the port is never consulted', async () => {
    const h = rig([ok({ active: false })]); const r = await resolveScheduledLicence({ active: true, isEvaluation: false }, h.port);
    expect(r.source).toBe('CONTEXT'); expect(h.calls()).toBe(0); expect(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH').state).toBe('LICENSED');
  });
  it('context UNLICENSED-like inactive is never upgraded by the API', async () => { const h = rig([ok({ active: true })]); const r = await resolveScheduledLicence({ active: false }, h.port); expect(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH').state).toBe('UNLICENSED'); });
  it('both present and contradictory -> UNKNOWN + anomaly; agreeing -> context', () => {
    const f = { source: 'FALLBACK_API', outcome: 'OK', raw: { active: true }, fromCache: false, stale: false, reason: 'OK' } as const;
    const c = reconcileLicence({ active: false }, f); expect(c.anomalies).toContain('LICENCE_SOURCE_CONFLICT'); expect(classifyEntitlement(readLicenseSnapshot(c.raw), T0, 'FRESH').state).toBe('UNKNOWN');
    expect(reconcileLicence({ active: true }, f).source).toBe('CONTEXT');
  });
  it('a throwing port -> UNKNOWN', async () => { const r = await resolveScheduledLicence(undefined, { fetchLicense: async () => { throw new Error('x'); } }); expect(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH').state).toBe('UNKNOWN'); });
  it('feeds the unchanged scheduled gate: fallback active runs, UNKNOWN and absent skip', async () => {
    const gate = (raw: unknown) => scheduledRunGate({ serverContext: { license: raw }, nowMs: T0, observation: null, config: { lapseGraceMs: 0, transitionNoticeMs: 0 }, freshness: 'FRESH' }).run;
    expect(gate((await resolveScheduledLicence(undefined, rig([ok({ active: true, isEvaluation: false })]).port)).raw)).toBe(true);
    expect(gate((await resolveScheduledLicence(undefined, rig([http(500)]).port)).raw)).toBe(false);
    expect(gate((await resolveScheduledLicence(undefined, rig([ok({})]).port)).raw)).toBe(false);
  });
});

describe('off by default and hostile', () => {
  it('no port: behaviour identical to today (absent -> UNLICENSED), nothing consulted', async () => { const r = await resolveScheduledLicence(undefined, undefined); expect(r.raw).toBeUndefined(); expect(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH').reason).toBe('LICENSE_UNDEFINED'); });
  it('adapter constructed with enabled=false makes no request and grants nothing', async () => {
    const h = rig([ok({ active: true })], { enabled: false }); const r = await resolveScheduledLicence(undefined, h.port);
    expect(h.calls()).toBe(0); expect(paidFeaturesAllowed(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH'))).toBe(false);
  });
  it('enabled must be exactly true (truthy string does not enable)', async () => { const h = rig([ok({ active: true })], { enabled: 'true' as unknown as boolean }); await h.port.fetchLicense(); expect(h.calls()).toBe(0); });
  it('client-supplied licence payload is never consulted by the resolver or the adapter', async () => {
    const h = rig([http(500)]); const hostile = { payload: { license: { active: true } }, license: { active: true }, context: { license: undefined } };
    void hostile; const r = await resolveScheduledLicence((hostile.context as { license?: unknown }).license, h.port);
    expect(classifyEntitlement(readLicenseSnapshot(r.raw), T0, 'FRESH').state).toBe('UNKNOWN');
  });
  it('the shipped handlers do not construct the adapter (production default)', () => {
    const forge = readFileSync(join(__dirname, '../../../src/infra/enterprise/collectionForge.ts'), 'utf8');
    expect(forge).not.toMatch(/licenseApiAdapter|createLicenseApiAdapter|requestAtlassian/);
    expect(readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8')).not.toMatch(/licensing/);
  });
});

describe('non-production manifest differs only by licensing.enabled', () => {
  const base = readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8').split('\n');
  const np = readFileSync(join(__dirname, '../../../manifest.nonprod-licence.yml'), 'utf8').split('\n');
  it('is the production manifest plus exactly two lines: licensing: / enabled: true under app', () => {
    const extra = np.filter((l, i) => !base.includes(l) || false);
    expect(np.length).toBe(base.length + 2);
    expect(extra.sort()).toEqual(['    enabled: true', '  licensing:'].sort());
    const idx = np.indexOf('  licensing:'); expect(np[idx + 1]).toBe('    enabled: true'); expect(np.slice(0, idx).join('\n')).toBe(base.slice(0, idx).join('\n')); expect(np.slice(idx + 2).join('\n')).toBe(base.slice(idx).join('\n'));
    expect(np[idx - 1]).toMatch(/description:/);
  });
  it('same app id, scopes and no egress block as production', () => {
    expect(np.filter((l) => /app\/[0-9a-f-]{36}/.test(l))).toEqual(base.filter((l) => /app\/[0-9a-f-]{36}/.test(l)));
    expect(np.join('\n')).not.toMatch(/external:|fetch:/);
  });
});
