/**
 * R77 mutation triage: the resolver-side licence source must treat any non-object request (null, undefined, primitive) as "no context" without throwing,
 * and must still answer (never reject) for such a request. Kills the `&&`->`||` mutant in ctxOf and the `||`->`&&` mutant in evidence().
 */
import { describe, it, expect } from 'vitest';
import { createLicenceEvidenceSource } from '../../../../src/infra/enterprise/licenceEvidence';

const deps = { build: { enabled: false }, clock: { nowMs: () => Date.UTC(2026, 11, 8) }, kv: () => ({ get: async () => undefined, set: async () => undefined }) as never };

describe('createLicenceEvidenceSource: non-object requests', () => {
  const src = createLicenceEvidenceSource(deps as never);
  it.each([[null], [undefined], ['str'], [42], [true]])('read(%j) is undefined and never throws', (req) => { expect(src.read(req)).toBeUndefined(); });
  it.each([[null], [undefined], ['str'], [42], [true]])('evidence(%j) resolves to the documented free-configuration answer and never rejects', async (req) => {
    await expect(src.evidence(req)).resolves.toMatchObject({ status: 'FRESH', source: 'PLATFORM_CONTEXT' });
  });
  it('read returns the trusted context licence unchanged and ignores a non-object context', () => {
    expect(src.read({ context: { license: { active: true } } })).toEqual({ active: true });
    expect(src.read({ context: null })).toBeUndefined();
    expect(src.read({ context: 'x' })).toBeUndefined();
  });
});
