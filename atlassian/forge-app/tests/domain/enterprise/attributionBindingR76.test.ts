import { describe, it, expect } from 'vitest';
import { buildLink, commitmentOf, installationScopeDigest, macOf, nonceFor, sealLink, tombstoneOf, validateStoredLink, verifySlot, type SlotCtx } from '../../../src/domain/enterprise/attributionBinding';

const K1 = new Uint8Array(32).fill(7), K2 = new Uint8Array(32).fill(9);
const A = 'ap1_aaaaaaaaaaaaaaaa', B = 'ap1_bbbbbbbbbbbbbbbb';
const S1 = installationScopeDigest('inst-one'), S2 = installationScopeDigest('inst-two');
const R1 = 'cmp_' + '1'.repeat(32), R2 = 'cmp_' + '2'.repeat(32);
const H1 = '1'.repeat(64), H2 = '2'.repeat(64);
const ctx = (o: Partial<SlotCtx> = {}): SlotCtx => ({ scopeDigest: S1, recordId: R1, slotId: 'apv-0', purpose: 'campaign-approver', ...o });
const make = (key = K1, c = ctx(), ref = A, h = H1) => { const b = buildLink(key, c, ref); return { commitment: b.commitment, link: sealLink(key, c, h, b.link) }; };

describe('bound attribution link (C6.3)', () => {
  it('verifies and returns the identity only when commitment, binding and mac all hold', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx(), H1, commitment, link, K1)).toEqual({ state: 'ATTRIBUTED', actorRef: A, reason: null });
  });
  it('is deterministic (an interrupted create is repaired by a replay) and the nonce depends on the key', () => {
    expect(make().commitment).toBe(make().commitment);
    expect(nonceFor(K1, ctx())).not.toBe(nonceFor(K2, ctx()));
  });
  it('SUBSTITUTION: a link naming another person, or another nonce, is refused', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx(), H1, commitment, { ...link, actorRef: B }, K1).state).toBe('ATTRIBUTION_MISMATCH');
    expect(verifySlot(ctx(), H1, commitment, { ...link, nonce: '0'.repeat(32) }, K1).state).toBe('ATTRIBUTION_MISMATCH');
    // an attacker who also fabricates a consistent commitment pair but lacks the subject's key cannot mint a mac
    const b = buildLink(K2, ctx(), B); const forged = { ...b.link, mac: macOf(K2, ctx(), H1, B, b.link.nonce) };
    const v = verifySlot(ctx(), H1, b.commitment, forged, K1);   // verified under the key the installation holds for B (K1 here): wrong key
    expect(v.state).toBe('ATTRIBUTION_UNVERIFIED'); expect(v.actorRef).toBeNull();
  });
  it('a link with no mac, a wrong mac or no key is UNVERIFIED and never returns the identity', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx(), H1, commitment, { ...link, mac: null }, K1)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'LINK_NOT_SEALED' });
    expect(verifySlot(ctx(), H1, commitment, { ...link, mac: 'f'.repeat(64) }, K1)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', reason: 'MAC_INVALID' });
    expect(verifySlot(ctx(), H1, commitment, link, null)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', reason: 'BINDING_KEY_UNAVAILABLE' });
  });
  it('REPLAY of an old link on a record whose bound hash differs is refused', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx(), H2, commitment, link, K1)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', reason: 'MAC_INVALID' });
  });
  it('CROSS-RECORD reuse: the link and its commitment do not transfer to another record or slot or purpose', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx({ recordId: R2 }), H1, commitment, link, K1).state).toBe('ATTRIBUTION_UNVERIFIED');
    expect(verifySlot(ctx({ slotId: 'apv-1' }), H1, commitment, link, K1).state).toBe('ATTRIBUTION_UNVERIFIED');
    expect(verifySlot(ctx({ purpose: 'item-assignee' }), H1, commitment, link, K1).state).toBe('ATTRIBUTION_UNVERIFIED');
    // even rewriting the link's own fields to the new record fails the commitment (it commits to the original anchor)
    expect(verifySlot(ctx({ recordId: R2 }), H1, commitment, { ...link, recordId: R2 }, K1).state).toBe('ATTRIBUTION_MISMATCH');
  });
  it('CROSS-INSTALLATION reuse: same key bytes, same record ids, different installation scope => refused', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx({ scopeDigest: S2 }), H1, commitment, link, K1).state).toBe('ATTRIBUTION_MISMATCH');
    const other = make(K1, ctx({ scopeDigest: S2 }));
    expect(other.commitment).not.toBe(commitment);
    expect(verifySlot(ctx({ scopeDigest: S1 }), H1, commitment, { ...link, mac: other.link.mac }, K1).state).toBe('ATTRIBUTION_UNVERIFIED');
  });
  it('ERASURE: a tombstone (no identity) or a transformed slot (null commitment) is ATTRIBUTION_ERASED; a missing link is reported as missing, not erased', () => {
    const { commitment } = make();
    expect(verifySlot(ctx(), H1, commitment, tombstoneOf(R1, 'apv-0'), K1)).toEqual({ state: 'ATTRIBUTION_ERASED', actorRef: null, reason: 'LINK_TOMBSTONE' });
    expect(verifySlot(ctx(), H1, null, null, K1).state).toBe('ATTRIBUTION_ERASED');
    expect(verifySlot(ctx(), H1, commitment, null, K1).state).toBe('ATTRIBUTION_LINK_MISSING');
    expect(verifySlot(ctx(), H1, commitment, tombstoneOf(R1, 'apv-1'), K1).state).toBe('ATTRIBUTION_UNVERIFIED');
    expect(JSON.stringify(tombstoneOf(R1, 'apv-0'))).not.toMatch(/ap1_/);
  });
  it('after the binding key is destroyed the nonce and mac cannot be recomputed and an old link is UNVERIFIED', () => {
    const { commitment, link } = make();
    expect(verifySlot(ctx(), H1, commitment, link, null).actorRef).toBeNull();
    expect(nonceFor(K2, ctx())).not.toBe(link.nonce);
  });
  it('rejects malformed input and the erased reference; validateStoredLink is strict', () => {
    expect(() => commitmentOf(ctx(), 'ap1_0000000000000000', '0'.repeat(32))).toThrow();
    expect(() => nonceFor(new Uint8Array(5), ctx())).toThrow();
    expect(validateStoredLink({ ...make().link, extra: 1 })).toBeNull();
    expect(validateStoredLink({ v: 1 })).toBeNull();
    expect(() => installationScopeDigest('bad id')).toThrow();
  });
});
