/**
 * R77 mutation triage: every input guard of the attribution binding must reject EACH bad input on its own (the survivors were `||` chains turned into `&&`, where a single bad
 * argument was no longer refused), and validateStoredLink must reject every malformed stored shape one field at a time.
 */
import { describe, it, expect } from 'vitest';
import { buildLink, commitmentOf, installationScopeDigest, macOf, sealLink, validateStoredLink, type SlotCtx } from '../../../../src/domain/enterprise/attributionBinding';

const K = new Uint8Array(32).fill(7);
const A = 'ap1_aaaaaaaaaaaaaaaa'; const ERASED = 'ap1_0000000000000000';
const S1 = installationScopeDigest('inst-one'); const R1 = 'cmp_' + '1'.repeat(32); const H1 = '1'.repeat(64); const NONCE = 'a'.repeat(32);
const ctx = (o: Partial<SlotCtx> = {}): SlotCtx => ({ scopeDigest: S1, recordId: R1, slotId: 'apv-0', purpose: 'campaign-approver', ...o });
const BAD_CTX: Array<[string, Partial<SlotCtx>]> = [['scope', { scopeDigest: 'zz' }], ['record', { recordId: 'nope' }], ['slot', { slotId: 'BAD SLOT' }], ['purpose', { purpose: 'other' as never }]];

describe('commitmentOf refuses each bad argument individually', () => {
  it('baseline is accepted', () => { expect(commitmentOf(ctx(), A, NONCE)).toMatch(/^[0-9a-f]{64}$/); });
  it.each(BAD_CTX)('bad ctx %s', (_n, o) => { expect(() => commitmentOf(ctx(o), A, NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
  it.each([['malformed actor', 'ap1_x'], ['erased actor', ERASED], ['empty actor', '']])('%s', (_n, actor) => { expect(() => commitmentOf(ctx(), actor, NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
  it.each([['short nonce', 'a'.repeat(31)], ['non-hex nonce', 'g'.repeat(32)], ['empty nonce', '']])('%s', (_n, nonce) => { expect(() => commitmentOf(ctx(), A, nonce)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
});

describe('macOf refuses each bad argument individually', () => {
  it('baseline is accepted', () => { expect(macOf(K, ctx(), H1, A, NONCE)).toMatch(/^[0-9a-f]{64}$/); });
  it.each([['short key', new Uint8Array(31)], ['long key', new Uint8Array(33)], ['non-bytes key', 'k' as never]])('%s', (_n, key) => { expect(() => macOf(key as Uint8Array, ctx(), H1, A, NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
  it.each(BAD_CTX)('bad ctx %s', (_n, o) => { expect(() => macOf(K, ctx(o), H1, A, NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
  it.each([['short bound hash', '1'.repeat(63)], ['upper-case hash', 'A'.repeat(64)]])('%s', (_n, h) => { expect(() => macOf(K, ctx(), h, A, NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID'); });
  it('malformed actor and malformed nonce', () => {
    expect(() => macOf(K, ctx(), H1, 'ap1_x', NONCE)).toThrow('ATTRIBUTION_INPUT_INVALID');
    expect(() => macOf(K, ctx(), H1, A, 'short')).toThrow('ATTRIBUTION_INPUT_INVALID');
  });
});

describe('validateStoredLink rejects every malformed shape one field at a time', () => {
  const good = () => { const b = buildLink(K, ctx(), A); return sealLink(K, ctx(), H1, b.link) as unknown as Record<string, unknown>; };
  it('the sealed link and an unsealed (mac null) link are accepted; so is a tombstone', () => {
    expect(validateStoredLink(good())).not.toBeNull();
    expect(validateStoredLink({ ...good(), mac: null })).not.toBeNull();
    expect(validateStoredLink({ v: 2, recordId: R1, slotId: 'apv-0', erased: true })).toEqual({ v: 2, recordId: R1, slotId: 'apv-0', erased: true });
  });
  it.each([[null], [undefined], [0], [''], [false], ['str'], [5], [[]], [[1, 2]]])('non-object %j is null (never throws, never an object)', (v) => { expect(validateStoredLink(v)).toBeNull(); });
  it.each([
    ['unknown actor ref string', { actorRef: 'x' }], ['erased-shaped but wrong-length actor', { actorRef: 'ap1_aaaa' }], ['non-string actor', { actorRef: 5 }],
    ['bad nonce string', { nonce: 'zz' }], ['non-string nonce', { nonce: 7 }],
    ['unknown purpose', { purpose: 'other' }], ['missing purpose', { purpose: undefined }],
    ['bad mac string', { mac: 'zz' }], ['non-string mac', { mac: 5 }],
    ['wrong version', { v: 1 }], ['bad record id', { recordId: 'x' }], ['bad slot id', { slotId: 'BAD SLOT' }],
  ])('%s is null', (_n, patch) => { expect(validateStoredLink({ ...good(), ...patch })).toBeNull(); });
  it('extra or missing keys are null; a tombstone must say erased === true', () => {
    expect(validateStoredLink({ ...good(), extra: 1 })).toBeNull();
    const { mac: _m, ...noMac } = good(); expect(validateStoredLink(noMac)).toBeNull();
    expect(validateStoredLink({ v: 2, recordId: R1, slotId: 'apv-0', erased: false })).toBeNull();
  });
});
