import { describe, it, expect } from 'vitest';
import { resolveTestCeiling, TEST_CEILING_MAX_POINTS } from '../../../../src/domain/enterprise/collection/testCeiling';
import { QuotaGovernor } from '../../../../src/domain/enterprise/collection/quotaGovernor';

const SITE = 'site-test-0001';
describe('authorised-test point ceiling resolution is fail-closed', () => {
  it('honours a valid value only in DEVELOPMENT or STAGING', () => {
    expect(resolveTestCeiling('24000', 'DEVELOPMENT', 3000, SITE, SITE)).toBe(24000);
    expect(resolveTestCeiling('12000', 'STAGING', 3000, SITE, SITE)).toBe(12000);
    for (const env of ['PRODUCTION', 'production', '', undefined, null, 1, 'STAGING ', 'PROD']) expect(resolveTestCeiling('24000', env, 3000, SITE, SITE), String(env)).toBeNull();
  });
  it('refuses malformed, out-of-range and non-baseline values', () => {
    for (const v of [undefined, null, 24000, '', '0', '-5', '24001', '99999', '1e4', '24000.5', ' 24000', '24000 ', '0x5dc0', 'abc', '3000', '2999', '9'.repeat(12)]) expect(resolveTestCeiling(v, 'DEVELOPMENT', 3000, SITE, SITE), String(v)).toBeNull();
    expect(TEST_CEILING_MAX_POINTS).toBe(24_000);
  });
});

describe('the ceiling applies only to the explicitly named test site', () => {
  it('no named site, unknown identity, empty values, non-strings and any mismatch give no elevation, in every environment', () => {
    for (const env of ['DEVELOPMENT', 'STAGING']) {
      for (const [named, actual] of [[undefined, SITE], [SITE, undefined], [null, SITE], [SITE, null], ['', ''], ['', SITE], [SITE, ''], [SITE, 'site-test-0002'], ['site-test-0002', SITE], [SITE, SITE + ' '], [SITE.toUpperCase(), SITE], [1, 1], [{}, {}]] as const)
        expect(resolveTestCeiling('24000', env, 3000, named, actual), `${env} ${String(named)}/${String(actual)}`).toBeNull();
    }
    expect(resolveTestCeiling('24000', 'DEVELOPMENT', 3000)).toBeNull();
    expect(resolveTestCeiling('24000', 'PRODUCTION', 3000, SITE, SITE)).toBeNull();
  });
});

describe('governor falls back to the baseline for the rest of an hour in which pressure was seen', () => {
  const clock = { nowMs: () => Date.UTC(2026, 11, 27, 10, 0, 0) };
  const mk = (extra: object = {}) => new QuotaGovernor({ clock, sleep: async () => undefined, random: () => 0.5, installationKey: 'k', hourlyPointCap: 24_000, baselineCap: 3_000, ...extra } as any);
  it('without pressure the ceiling is in force; with a stored pressure mark for this hour the baseline is', () => {
    const g = mk(); expect(g.effectiveCap()).toBe(24_000); expect(g.tryAcquire(20_000)).toEqual({ granted: true });
    const key = g.exportState().windowKey;
    const h = mk({ initialState: { ...g.exportState(), pointsSpent: 0, nearLimitWindowKey: key } });
    expect(h.effectiveCap()).toBe(3_000); expect(h.tryAcquire(3_001).granted).toBe(false); expect(h.tryAcquire(3_000).granted).toBe(true);
  });
  it('a pressure mark from an EARLIER hour does not apply', () => {
    const h = mk({ initialState: { windowKey: 'old', pointsSpent: 0, stopUntilMs: 0, concurrency: 6, lastStopReason: null, nearLimitWindowKey: 'old' } });
    expect(h.effectiveCap()).toBe(24_000);
  });
  it('no baseline configured: the cap is the configured cap', () => { expect(mk({ baselineCap: undefined }).effectiveCap()).toBe(24_000); });
});

describe('the persisted quota record carries the test-only field ONLY under an active test ceiling (rollback safety)', () => {
  const T0 = Date.UTC(2026, 11, 27, 10, 20, 0);
  const FIELDS_89D1026A = ['concurrency', 'lastStopReason', 'pointsSpent', 'stopUntilMs', 'windowKey'];
  const mk = (extra: object, t: { v: number }) => new QuotaGovernor({ clock: { nowMs: () => t.v }, sleep: async () => undefined, random: () => 0.5, installationKey: 'k', ...extra } as any);
  const r429 = () => ({ ok: false, status: 429, headers: { get: (n: string) => ({ 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '300' } as any)[n.toLowerCase()] ?? null }, json: async () => ({}) });
  const burst = () => ({ ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) });
  const near = () => ({ ok: true, status: 200, headers: { get: (n: string) => ({ 'x-ratelimit-nearlimit': 'true' } as any)[n.toLowerCase()] ?? null }, json: async () => ({}) });
  it('PRODUCTION (no test ceiling): a quota 429, a burst 429 and a near-limit signal leave a record with exactly the five fields of 89d1026a', async () => {
    for (const resp of [r429, burst, near]) {
      const t = { v: T0 }; const g = mk({ hourlyPointCap: 3000 }, t);
      await g.execute({ endpoint: 'users/search', call: async () => resp() as any });
      expect(Object.keys(g.exportState()).sort(), resp.name).toEqual(FIELDS_89D1026A);
    }
    const t = { v: T0 }; const g = mk({ hourlyPointCap: 3000, baselineCap: 3000 }, t);   // baseline equal to cap = no elevation
    await g.execute({ endpoint: 'users/search', call: async () => r429() as any });
    expect(Object.keys(g.exportState()).sort()).toEqual(FIELDS_89D1026A);
  });
  it('a stale mark left by an earlier test run never survives into a production record', () => {
    const t = { v: T0 }; const g = mk({ hourlyPointCap: 3000, initialState: { windowKey: '2026-12-27T10', pointsSpent: 5, stopUntilMs: 0, concurrency: 6, lastStopReason: null, nearLimitWindowKey: '2026-12-27T10' } }, t);
    expect(Object.keys(g.exportState()).sort()).toEqual(FIELDS_89D1026A);
  });
  it('TEST CEILING: the mark is written in the hour of the signal and is dropped once the hour has passed', async () => {
    const t = { v: T0 }; const g = mk({ hourlyPointCap: 24000, baselineCap: 3000 }, t);
    await g.execute({ endpoint: 'users/search', call: async () => r429() as any });
    const s = g.exportState(); expect(s.nearLimitWindowKey).toBe(s.windowKey); expect(g.effectiveCap()).toBe(3000);
    t.v += 2 * 3_600_000;
    expect(Object.keys(g.exportState()).sort()).toEqual(FIELDS_89D1026A); expect(g.effectiveCap()).toBe(24000);
  });
  it('the production record is byte-identical with and without the feature (same inputs, 429 included)', async () => {
    const run = async (extra: object) => { const t = { v: T0 }; const g = mk({ hourlyPointCap: 3000, ...extra }, t); await g.execute({ endpoint: 'users/search', call: async () => burst() as any }); return JSON.stringify(Object.entries(g.exportState()).sort()); };
    expect(await run({})).toBe(await run({ baselineCap: 3000 }));
  });
});
