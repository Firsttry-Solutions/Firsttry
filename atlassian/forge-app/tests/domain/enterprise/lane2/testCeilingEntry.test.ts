import { describe, it, expect } from 'vitest';
import { platformTestCeiling } from '../../../../src/infra/enterprise/collectionForge';

const SITE = 'site-test-0001';
const env = (o: Record<string, string | undefined>) => () => o;
describe('the real platform entry for the authorised-test ceiling: anything but a named DEVELOPMENT/STAGING site keeps the production cap', () => {
  const on = { FT_TEST_POINT_CEILING: '24000', FT_TEST_CEILING_SITE: SITE };
  it('elevates only for the named site in DEVELOPMENT or STAGING', () => {
    expect(platformTestCeiling(env(on), () => ({ environmentType: 'DEVELOPMENT' }), SITE)).toBe(24000);
    expect(platformTestCeiling(env(on), () => ({ environmentType: 'STAGING' }), SITE)).toBe(24000);
  });
  it('PRODUCTION, a missing, unknown or non-string environment, with the setting at 24,000, gives null (the 3,000 baseline applies)', () => {
    for (const environmentType of ['PRODUCTION', undefined, null, '', 'UNKNOWN', 'development', 7, {}]) expect(platformTestCeiling(env(on), () => ({ environmentType }), SITE), String(environmentType)).toBeNull();
  });
  it('another site, no named site, unknown identity, or an unreadable environment/context gives null', () => {
    const dev = () => ({ environmentType: 'DEVELOPMENT' });
    expect(platformTestCeiling(env(on), dev, 'site-other')).toBeNull();
    expect(platformTestCeiling(env({ FT_TEST_POINT_CEILING: '24000' }), dev, SITE)).toBeNull();
    expect(platformTestCeiling(env(on), dev, undefined)).toBeNull();
    expect(platformTestCeiling(env(on), dev, '')).toBeNull();
    expect(platformTestCeiling(() => { throw new Error('x'); }, dev, SITE)).toBeNull();
    expect(platformTestCeiling(env(on), () => { throw new Error('x'); }, SITE)).toBeNull();
  });
});
