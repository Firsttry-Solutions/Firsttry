// Silent-failure P1 (R77): a failed cooldown extension after HTTP 429 must be visible in the result reason, not dropped.
import { describe, it, expect } from 'vitest';
import { createLicenseApiAdapter, type CacheEntry } from '../../../src/infra/enterprise/licenseApiAdapter';

const mk = (extend: () => Promise<void>) => createLicenseApiAdapter({
  enabled: true,
  clock: { nowMs: () => 1_000_000 },
  cache: { get: async (): Promise<CacheEntry | undefined> => undefined, set: async () => undefined },
  coordinator: { reserve: async () => ({ ok: true as const, token: 't' }), extend },
  requestAtlassian: async () => ({ status: 429, headers: { get: () => '600' }, json: async () => ({}) }),
});

describe('licence adapter 429 hold (SF-P1)', () => {
  it('keeps HTTP_429 when the cooldown extension succeeds', async () => {
    const res = await mk(async () => undefined).fetchLicense();
    expect(res.outcome).toBe('RATE_LIMITED');
    expect(res.reason).toBe('HTTP_429');
  });
  it('surfaces that the cooldown was NOT extended when extend throws', async () => {
    const res = await mk(async () => { throw new Error('KV_DOWN'); }).fetchLicense();
    expect(res.outcome).toBe('RATE_LIMITED');
    expect(res.reason).toBe('HTTP_429_COOLDOWN_NOT_EXTENDED');
  });
});
