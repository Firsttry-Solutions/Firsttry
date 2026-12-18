/** R77 mutation triage (keyHistory): validator boundaries, one-field-at-a-time rejection, rotation retirement rules, capacity and earliest-revocation semantics. */
import { describe, it, expect } from 'vitest';
import { validateKeyHistory, recordActivation, recordRevocation, EMPTY_KEY_HISTORY, KEY_HISTORY_MAX, KEY_HISTORY_SCHEMA } from '../../../../src/domain/enterprise/keyHistory';
import { signingKeyInfo } from '../../../../src/domain/enterprise/receiptSignature';

const T1 = '2026-01-01T00:00:00.000Z', T2 = '2026-02-01T00:00:00.000Z', T3 = '2026-03-01T00:00:00.000Z';
const info = (gen: number, n = gen) => signingKeyInfo(n.toString(16).padStart(2, '0').repeat(32), gen);
const entry = (n: number, o: Record<string, unknown> = {}) => { const i = info(n, n); return { keyId: i.keyId, fingerprint: i.fingerprint, generation: n, activatedAtUtc: T1, retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false, ...o }; };
const rec = (keys: unknown[], version = 1) => ({ schema: KEY_HISTORY_SCHEMA, version, keys });

describe('validateKeyHistory', () => {
  it('accepts the empty record (version 0) and exactly KEY_HISTORY_MAX keys, rejects one more', () => {
    expect(validateKeyHistory(EMPTY_KEY_HISTORY).ok).toBe(true);
    const keys = Array.from({ length: KEY_HISTORY_MAX }, (_, i) => entry(i + 1));
    expect(validateKeyHistory(rec(keys)).ok).toBe(true);
    expect(validateKeyHistory(rec([...keys, entry(KEY_HISTORY_MAX + 1)]))).toEqual({ ok: false, errors: ['KEY_HISTORY_SHAPE'] });
    expect(validateKeyHistory(rec([], -1)).ok).toBe(false); expect(validateKeyHistory(rec([], 1.5)).ok).toBe(false);
  });
  it('each entry field invalid on its own is rejected (timestamps must be full UTC ISO, not merely parseable)', () => {
    expect(validateKeyHistory(rec([entry(1)])).ok).toBe(true);
    for (const patch of [{ activatedAtUtc: '2026-01-01' }, { retiredAtUtc: 'soon' }, { retiredAtUtc: '2026-01-01' }, { revokedAtUtc: 'x' }, { revokedAtUtc: '2026-01-01' }, { environment: 'dev' }, { revocationReason: 5 }, { revocationStrict: 'no' }, { generation: 0 }, { extra: 1 }, { keyId: 'rk_zz' }, { fingerprint: 'ab'.repeat(32) }])
      expect(validateKeyHistory(rec([entry(1, patch)])), JSON.stringify(patch)).toEqual({ ok: false, errors: ['KEY_HISTORY_ENTRY'] });
    expect(validateKeyHistory(rec([entry(1, { environment: 'staging' }), entry(2, { environment: 'production', retiredAtUtc: T2, revokedAtUtc: T3, revocationReason: 'r' })])).ok).toBe(true);
    expect(validateKeyHistory(rec([entry(1), entry(1)]))).toEqual({ ok: false, errors: ['KEY_HISTORY_DUPLICATE'] });
  });
});
describe('recordActivation', () => {
  it('rotation retires only older ACTIVE keys, keeps newer or equal generations active and never rewrites an earlier retirement', () => {
    let r = recordActivation(EMPTY_KEY_HISTORY, info(2), T1);
    r = recordActivation(r, info(1, 9), T2);                       // older generation added later: the gen-2 key must stay active
    expect(r.keys.find((k) => k.generation === 2)?.retiredAtUtc).toBeNull();
    r = recordActivation(r, info(3), T3);                         // gen 3 retires gen 1 and 2
    expect(r.keys.map((k) => k.retiredAtUtc)).toEqual([T3, T3, null]);
    const r2 = recordActivation(r, info(4), '2026-04-01T00:00:00.000Z');
    expect(r2.keys.slice(0, 2).map((k) => k.retiredAtUtc)).toEqual([T3, T3]);   // already retired: unchanged
    const same = recordActivation(recordActivation(EMPTY_KEY_HISTORY, info(5, 5), T1), info(5, 6), T2);   // same generation, different key: not retired
    expect(same.keys.map((k) => k.retiredAtUtc)).toEqual([null, null]);
  });
  it('is full at exactly KEY_HISTORY_MAX keys and rejects a bad instant or a fingerprint that does not match the key', () => {
    let r = EMPTY_KEY_HISTORY; for (let i = 1; i <= KEY_HISTORY_MAX; i++) r = recordActivation(r, info(i), T1);
    expect(r.keys.length).toBe(KEY_HISTORY_MAX);
    expect(() => recordActivation(r, info(KEY_HISTORY_MAX + 1), T2)).toThrow('KEY_HISTORY_FULL');
    expect(recordActivation(r, info(1), T2)).toBe(r);                                   // idempotent for a recorded key, even when full
    expect(() => recordActivation(EMPTY_KEY_HISTORY, info(1), '2026-01-01')).toThrow('KEY_HISTORY_INPUT_INVALID');
    expect(() => recordActivation(EMPTY_KEY_HISTORY, { ...info(1), fingerprint: 'ee'.repeat(32) }, T1)).toThrow('KEY_HISTORY_INPUT_INVALID');
  });
});
describe('recordRevocation', () => {
  const base = () => recordActivation(EMPTY_KEY_HISTORY, info(1), T1);
  it('reason length 200 is accepted, 201 and empty are rejected, an unknown key throws', () => {
    const id = info(1).keyId;
    expect(recordRevocation(base(), id, T2, 'x'.repeat(200), false).keys[0].revocationReason?.length).toBe(200);
    expect(() => recordRevocation(base(), id, T2, 'x'.repeat(201), false)).toThrow('KEY_HISTORY_INPUT_INVALID');
    expect(() => recordRevocation(base(), id, T2, '', false)).toThrow('KEY_HISTORY_INPUT_INVALID');
    expect(() => recordRevocation(base(), id, '2026-02-01', 'r', false)).toThrow('KEY_HISTORY_INPUT_INVALID');
    expect(() => recordRevocation(base(), 'rk_0000000000000000', T2, 'r', false)).toThrow('KEY_HISTORY_UNKNOWN_KEY');
  });
  it('a second revocation keeps the EARLIEST instant (and its reason), whichever order they arrive, and ORs the strict flag', () => {
    const id = info(1).keyId;
    const late = recordRevocation(base(), id, T3, 'late', false);
    const early = recordRevocation(late, id, T2, 'early', true);
    expect(early.keys[0]).toMatchObject({ revokedAtUtc: T2, revocationReason: 'early', revocationStrict: true });
    const again = recordRevocation(early, id, T3, 'later', false);
    expect(again.keys[0]).toMatchObject({ revokedAtUtc: T2, revocationReason: 'early', revocationStrict: true });
    expect(early.version).toBe(late.version + 1);
  });
});
