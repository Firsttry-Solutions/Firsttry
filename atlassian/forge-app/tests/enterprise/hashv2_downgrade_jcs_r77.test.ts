import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { canonicalJsonV2, sha256HexV2, checkVersionedHash, legacySha256HexV1, LEGACY_HASH_LABEL, HASH_ASSURANCE_NOTE, LEGACY_NO_RETRO_NOTE } from '../../src/shared/canonicalV2';
import { createChainedReviewState, verifyChainIntegrity, checkStateHash, computeStateHash } from '../../src/access-review/immutability';

describe('hv:2 canonical form is RFC 8785 (JCS) for JSON-model values', () => {
  it('RFC 8785 section 3.2.4 sample (numbers, string escaping, literals)', () => {
    const v = JSON.parse('{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000001],"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"/","literals":[null,true,false]}');
    expect(canonicalJsonV2(v)).toBe('{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-24],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}');
  });
  it('RFC 8785 section 3.2.3 key ordering by UTF-16 code units', () => {
    const v = JSON.parse('{"\\u20ac":"Euro","\\r":"CR","\\ufb33":"Dalet","1":"One","\\ud83d\\ude00":"Emoji","\\u0080":"Ctl","\\u00f6":"o-diaeresis"}');
    const out = canonicalJsonV2(v);
    const order = ['"\\r":', '"1":', '"\u0080":', '"\u00f6":', '"\u20ac":', '"\ud83d\ude00":', '"\ufb33":'].map((k) => out.indexOf(k));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('-0 serialises as 0; arrays keep order; nested objects sorted at every depth', () => {
    expect(canonicalJsonV2({ z: -0, a: [{ y: 1, x: [3, 2, 1] }] })).toBe('{"a":[{"x":[3,2,1],"y":1}],"z":0}');
  });
  it('refuses non-JSON values instead of hashing something else', () => {
    for (const bad of [NaN, Infinity, 1n, () => 1, Symbol('x'), new Map([[1, 2]]), new Set([1]), new Uint8Array(2), new (class A { x = 1; })(), '\ud800', [undefined]]) {
      expect(() => canonicalJsonV2({ v: bad })).toThrow();
    }
    expect(() => canonicalJsonV2({ '\udc00': 1 })).toThrow();
    expect(() => canonicalJsonV2(undefined)).toThrow();
  });
  it('Date is its ISO string; undefined object members are omitted (documented); __proto__ stays a key', () => {
    expect(canonicalJsonV2({ d: new Date(0), u: undefined })).toBe('{"d":"1970-01-01T00:00:00.000Z"}');
    expect(canonicalJsonV2(JSON.parse('{"__proto__":{"x":1},"a":1}'))).toBe('{"__proto__":{"x":1},"a":1}');
  });
  it('duplicate keys: JSON.parse keeps the last, and the hash is of the parsed value', () => {
    expect(canonicalJsonV2(JSON.parse('{"a":1,"a":2}'))).toBe('{"a":2}');
  });
});

describe('downgrade / upgrade protection', () => {
  const st = () => ({ reviewId: 'r', decisions: [{ item: 'a', decision: 'APPROVE' }] });
  const chain = () => { const a = createChainedReviewState('r1', 'Q', st()); const b = createChainedReviewState('r2', 'Q', st(), a.stateHash, 2); return [a, b] as const; };
  it('tag-strip on a v2 state with its stored hash kept is rejected (with and without a nested edit)', () => {
    const [a] = chain(); const t: any = JSON.parse(JSON.stringify(a)); delete t.state.hashVersion;
    expect(() => verifyChainIntegrity(t, null)).toThrow(/State hash mismatch/);
    t.state.decisions[0].decision = 'REJECT'; expect(() => verifyChainIntegrity(t, null)).toThrow(/State hash mismatch/);
  });
  it('forged tag on a legacy state is rejected; unknown tag refused', () => {
    const legacy: any = st(); const h = computeStateHash(legacy);
    expect(checkStateHash({ ...legacy, hashVersion: 'hv:2' }, h).ok).toBe(false);
    expect(checkStateHash({ ...legacy, hashVersion: 'hv:9' }, h)).toMatchObject({ ok: false, version: 'UNKNOWN', reason: 'UNKNOWN_VERSION' });
  });
  it('chain position: a legacy state after an hv:2 state is refused even if internally consistent (version is not only the editable tag)', () => {
    const [a] = chain(); const legacy: any = st(); const sh = computeStateHash(legacy);
    const forged: any = { ...JSON.parse(JSON.stringify(createChainedReviewState('r2', 'Q', st(), a.stateHash, 2))), state: legacy, stateHash: sh };
    expect(() => verifyChainIntegrity(forged, a)).toThrow(/Hash version regression/);
  });
  it('a proper v2 chain verifies', () => { const [a, b] = chain(); expect(() => { verifyChainIntegrity(a, null); verifyChainIntegrity(b, a); }).not.toThrow(); });
  it('legacy accepted before the trusted cut-over, refused at/after it, refused when the record time is unusable or requireV2', () => {
    const legacy: any = st(); const h = legacySha256HexV1(legacy);
    const pol = { legacyCutoverUtc: '2027-01-01T00:00:00Z' };
    expect(checkStateHash(legacy, h, { ...pol, recordTimeUtc: '2026-12-31T23:59:59Z' })).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL, coverage: 'TOP_LEVEL_SCALARS_ONLY' });
    expect(checkStateHash(legacy, h, { ...pol, recordTimeUtc: '2027-01-01T00:00:00Z' })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
    expect(checkStateHash(legacy, h, { ...pol, recordTimeUtc: 'garbage' })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
    expect(checkStateHash(legacy, h, { requireV2: true })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
  });
  it('a legacy result never claims full coverage and carries the no-retroactive-authentication note; v2 carries the digest note', () => {
    const legacy: any = st(); const r = checkStateHash(legacy, legacySha256HexV1(legacy));
    expect(r.note).toContain(LEGACY_NO_RETRO_NOTE); expect(r.coverage).toBe('TOP_LEVEL_SCALARS_ONLY');
    const [a] = chain(); expect(checkStateHash(a.state, a.stateHash).note).toBe(HASH_ASSURANCE_NOTE);
    expect(HASH_ASSURANCE_NOTE).toMatch(/not a signature and not independently authenticated/);
  });
  it('cross-version: a v2 hash never satisfies a legacy check and vice versa', () => {
    const o = { id: 1, n: { k: 1 } };
    expect(checkVersionedHash(undefined, sha256HexV2(o), () => sha256HexV2(o), () => legacySha256HexV1(o)).ok).toBe(false);
    expect(checkVersionedHash('hv:2', legacySha256HexV1(o), () => sha256HexV2(o), () => legacySha256HexV1(o)).ok).toBe(false);
  });
  it('malformed records: missing stored hash fails with NO_STORED_HASH', () => {
    expect(checkVersionedHash('hv:2', undefined, () => 'x', () => 'y')).toMatchObject({ ok: false, reason: 'NO_STORED_HASH' });
  });
});

describe('flat ledger: legacy and v2 hashes are identical, so the verifier must have no legacy path', () => {
  it('ledger.ts hashes payloads only through the recursive form (no array-replacer path exists to downgrade to)', () => {
    const src = fs.readFileSync('src/backbone/ledger.ts', 'utf8');
    expect(src).not.toMatch(/JSON\.stringify\([^)]*Object\.keys\([^)]*\)\.sort\(\)\)/);
    expect(src).toContain('canonicalJsonV2(obj)');
  });
  it('a nested field injected into a stored flat payload changes the hash that verification recomputes (so the injection is detected)', () => {
    const flat = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'abc', totalChanges: 1 };
    expect(sha256HexV2({ ...flat, extra: { forged: true } })).not.toBe(sha256HexV2(flat));
  });
});
