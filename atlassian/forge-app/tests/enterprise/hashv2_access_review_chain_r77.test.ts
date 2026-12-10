import { describe, it, expect, vi } from 'vitest';
import { createChainedReviewState, verifyChainIntegrity, computeStateHash, checkStateHash } from '../../src/access-review/immutability';
import { LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';

const state = () => ({ reviewId: 'r1', siteId: 's', decisions: [{ item: 'a', decision: 'APPROVE', by: 'alice' }], progress: { reviewed: 1 } });
describe('access-review chained state hash (hv:2)', () => {
  it('new states are hv:2 and altering a nested decision fails verification', () => {
    const c = createChainedReviewState('r1', '2026Q1', state());
    expect((c.state as any).hashVersion).toBe('hv:2');
    expect(() => verifyChainIntegrity(c, null)).not.toThrow();
    const t: any = JSON.parse(JSON.stringify(c)); t.state.decisions[0].decision = 'REJECT';
    expect(() => verifyChainIntegrity(t, null)).toThrow(/State hash mismatch/);
  });
  it('legacy (untagged) records still verify as hv:1-legacy with the weaker-guarantee label', () => {
    const legacy = state(); const h = computeStateHash(legacy);
    const r = checkStateHash(legacy, h);
    expect(r).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
  });
  it('downgrade: a v2 state presented with its tag removed (and a nested edit) is rejected', () => {
    const c: any = JSON.parse(JSON.stringify(createChainedReviewState('r1', '2026Q1', state())));
    delete c.state.hashVersion; c.state.decisions[0].decision = 'REJECT';
    expect(() => verifyChainIntegrity(c, null)).toThrow(/State hash mismatch/);
  });
  it('upgrade forgery: a legacy hash with an hv:2 tag added is rejected', () => {
    const legacy: any = state(); const h = computeStateHash(legacy);
    expect(checkStateHash({ ...legacy, hashVersion: 'hv:2' }, h).ok).toBe(false);
  });
});
