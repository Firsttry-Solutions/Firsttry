import { describe, it, expect } from 'vitest';
import { runGovernedSuite, crossCapabilityCheck } from '../../../support/r77/governedHarness.mts';
import { FIXTURES } from '../../../support/r77/governedFixtures.mts';

for (const fx of FIXTURES) runGovernedSuite(fx);

describe('hostile: cross-capability confusion in the shared change family (C5..C9 against each other)', () => {
  it('a record of one capability is invisible to every other capability engine', async () => {
    for (const a of FIXTURES) for (const b of FIXTURES) if (a !== b) await crossCapabilityCheck(a, b);
    expect(FIXTURES).toHaveLength(5);
  });
});
