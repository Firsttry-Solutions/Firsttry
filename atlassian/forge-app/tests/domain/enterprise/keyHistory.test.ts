import { describe, it, expect } from 'vitest';
import { EMPTY_KEY_HISTORY, recordActivation, recordRevocation, validateKeyHistory, exportKeyHistory } from '../../../src/domain/enterprise/keyHistory';
import { createInMemoryKeyHistoryStore, createEntityKeyHistoryStore, updateKeyHistory } from '../../../src/infra/enterprise/keyHistoryStore';
import { signingKeyInfo } from '../../../src/domain/enterprise/receiptSignature';
import { keyStanding } from '../../../src/domain/enterprise/reporting/packCoverage';
import { entityKeyOf } from '../../../src/infra/enterprise/entityStore';
import { controlRecordKey, familyForKey } from '../../../src/domain/enterprise/storageKeys';

const S1 = 'ab'.repeat(32), S2 = 'cd'.repeat(32); const k1 = signingKeyInfo(S1, 1), k2 = signingKeyInfo(S2, 2);
describe('key history', () => {
  it('rotation retires the older key and keeps it for verification; activation is idempotent', () => {
    let h = recordActivation(EMPTY_KEY_HISTORY, k1, '2026-01-01T00:00:00.000Z'); expect(recordActivation(h, k1, '2026-02-01T00:00:00.000Z')).toBe(h);
    h = recordActivation(h, k2, '2026-03-01T00:00:00.000Z');
    expect(h.keys.map((k) => [k.generation, k.retiredAtUtc])).toEqual([[1, '2026-03-01T00:00:00.000Z'], [2, null]]); expect(validateKeyHistory(h).ok).toBe(true);
  });
  it('revocation is append-only: earliest instant kept, strict is sticky; unknown key refused; standing follows the rule', () => {
    let h = recordActivation(EMPTY_KEY_HISTORY, k1, '2026-01-01T00:00:00.000Z');
    h = recordRevocation(h, k1.keyId, '2026-06-01T00:00:00.000Z', 'rotation', false); h = recordRevocation(h, k1.keyId, '2026-09-01T00:00:00.000Z', 'later', true);
    expect(h.keys[0]).toMatchObject({ revokedAtUtc: '2026-06-01T00:00:00.000Z', revocationReason: 'rotation', revocationStrict: true });
    expect(() => recordRevocation(h, 'rk_0000000000000000', '2026-06-01T00:00:00.000Z', 'x', false)).toThrow('KEY_HISTORY_UNKNOWN_KEY');
    expect(keyStanding(k1.keyId, '2026-05-01T00:00:00.000Z', h.keys).standing).toBe('KEY_REVOKED');       // strict
    const soft = recordRevocation(recordActivation(EMPTY_KEY_HISTORY, k1, '2026-01-01T00:00:00.000Z'), k1.keyId, '2026-06-01T00:00:00.000Z', 'retired', false).keys;
    expect(keyStanding(k1.keyId, '2026-05-01T00:00:00.000Z', soft).standing).toBe('VERIFIED_BUT_KEY_LATER_REVOKED');
    expect(keyStanding(k1.keyId, '2026-06-01T00:00:00.000Z', soft).standing).toBe('KEY_REVOKED');
    expect(exportKeyHistory(h).fingerprints).toEqual([]);
  });
  it('contains no secret material and rejects tampered records', () => {
    const h = recordActivation(EMPTY_KEY_HISTORY, k1, '2026-01-01T00:00:00.000Z'); const s = JSON.stringify(exportKeyHistory(h));
    expect(s.includes(S1)).toBe(false); expect(s.includes(k1.publicKey)).toBe(false);
    expect(validateKeyHistory({ ...h, keys: [{ ...h.keys[0], extra: 1 }] }).ok).toBe(false);
    expect(validateKeyHistory({ ...h, keys: [{ ...h.keys[0], fingerprint: '1'.repeat(64) }] }).ok).toBe(false);
    expect(validateKeyHistory({ ...h, keys: [h.keys[0], h.keys[0]] }).ok).toBe(false);
  });
  it('store: compare-and-set, lost race resolved by retry; routed as a CONTROL_RECORD entity row', async () => {
    const st = createInMemoryKeyHistoryStore();
    await Promise.all([updateKeyHistory(st, (r) => recordActivation(r, k1, '2026-01-01T00:00:00.000Z')), updateKeyHistory(st, (r) => recordActivation(r, k2, '2026-02-01T00:00:00.000Z'))]);
    expect((await st.read()).keys).toHaveLength(2);
    expect((await st.compareAndSet(0, { ...(await st.read()), version: 1 })).ok).toBe(false);
    expect(entityKeyOf(controlRecordKey('sigkeys'))).toEqual({ family: 'CONTROL_RECORD', entityKey: 'sigkeys' }); expect(familyForKey(controlRecordKey('sigkeys'))).toBe('CONTROL_RECORD');
    expect(typeof createEntityKeyHistoryStore).toBe('function');
  });
});
