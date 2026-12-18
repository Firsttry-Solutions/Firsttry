/**
 * R77 mutation triage: normaliseLicenceEvidence is the single gate over whatever an evidence port returns. Kills the `||`->`&&` mutant of the non-object/array guard
 * (null would throw instead of being classified MALFORMED; an array carrying status/source fields would be accepted) and the `===`->`!==` mutant that drops observedAtMs.
 */
import { describe, it, expect } from 'vitest';
import { normaliseLicenceEvidence, resolveLicenceEvidence } from '../../../../src/domain/enterprise/licenceFreshness';

const MALFORMED = { status: 'UNAVAILABLE', source: 'NONE', raw: undefined, observedAtMs: null, anomalies: ['LICENCE_EVIDENCE_MALFORMED'] };

describe('normaliseLicenceEvidence', () => {
  it('null is MALFORMED and never throws (so the anomaly is MALFORMED, not a port failure)', () => {
    expect(() => normaliseLicenceEvidence(null)).not.toThrow();
    expect(normaliseLicenceEvidence(null)).toEqual(MALFORMED);
  });
  it.each([[undefined], ['FRESH'], [7], [true]])('non-object %j is MALFORMED', (v) => { expect(normaliseLicenceEvidence(v)).toEqual(MALFORMED); });
  it('an array is MALFORMED even when it carries valid-looking status and source properties', () => {
    const arr = Object.assign([], { status: 'FRESH', source: 'PLATFORM_CONTEXT', raw: { active: true } });
    expect(normaliseLicenceEvidence(arr)).toEqual(MALFORMED);
  });
  it('a numeric observedAtMs is preserved exactly; an absent or null one is null', () => {
    const base = { raw: { active: true }, status: 'FRESH', source: 'INSTALLATION_OBSERVATION', anomalies: [] };
    expect(normaliseLicenceEvidence({ ...base, observedAtMs: 1_765_000_000_000 }).observedAtMs).toBe(1_765_000_000_000);
    expect(normaliseLicenceEvidence({ ...base, observedAtMs: 0 }).observedAtMs).toBe(0);
    expect(normaliseLicenceEvidence({ ...base, observedAtMs: null }).observedAtMs).toBeNull();
    expect(normaliseLicenceEvidence(base).observedAtMs).toBeNull();
  });
  it('a null answer from the port surfaces as MALFORMED through resolveLicenceEvidence, not as PORT_FAILED', async () => {
    expect(await resolveLicenceEvidence({ evidence: async () => null }, {})).toEqual(MALFORMED);
  });
});
