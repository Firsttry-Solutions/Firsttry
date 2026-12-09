import { describe, it, expect } from 'vitest';
import { canonicalJsonV2, sha256HexV2, legacyCanonicalJsonV1, checkVersionedHash, HASH_VERSION_V2, LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';

describe('hv:2 canonical form', () => {
  it('covers nested fields (v1 does not)', () => {
    const a = { id: 'x', inner: { name: 'a', n: 1 } }, b = { id: 'x', inner: { name: 'b', n: 2 } };
    expect(legacyCanonicalJsonV1(a)).toBe(legacyCanonicalJsonV1(b));
    expect(sha256HexV2(a)).not.toBe(sha256HexV2(b));
  });
  it('is byte-identical to v1 for flat primitive objects (flat records keep their hashes)', () => {
    const f = { z: 1, a: 'x', m: true, n: null };
    expect(canonicalJsonV2(f)).toBe(legacyCanonicalJsonV1(f));
  });
  it('sorts keys at every depth and keeps array order', () => {
    expect(canonicalJsonV2({ b: [{ y: 1, x: 2 }, 3], a: 0 })).toBe('{"a":0,"b":[{"x":2,"y":1},3]}');
  });
  it('refuses values that cannot be canonicalised', () => {
    const c: any = {}; c.self = c;
    expect(() => canonicalJsonV2(c)).toThrow('CANONICAL_V2_CYCLE');
    expect(() => canonicalJsonV2({ n: NaN })).toThrow('CANONICAL_V2_NON_FINITE');
    expect(() => canonicalJsonV2({ n: 1n })).toThrow('CANONICAL_V2_UNSUPPORTED_TYPE');
  });
  it('version check: v2 verified as v2, legacy labelled, unknown refused, no v1 fallback for a v2 record', () => {
    const rec = { id: 'x', inner: { v: 1 } };
    const h2 = sha256HexV2(rec);
    const v1 = () => 'v1-hash', v2 = () => h2;
    expect(checkVersionedHash(HASH_VERSION_V2, h2, v2, v1)).toMatchObject({ ok: true, version: 'hv:2', label: null });
    expect(checkVersionedHash(undefined, 'v1-hash', v2, v1)).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
    expect(checkVersionedHash(HASH_VERSION_V2, 'v1-hash', v2, v1).ok).toBe(false);   // a v1 hash cannot satisfy a v2-tagged record
    expect(checkVersionedHash(undefined, h2, v2, v1).ok).toBe(false);                // a v2 hash with the tag stripped fails the legacy recomputation
    expect(checkVersionedHash('hv:3', h2, v2, v1).version).toBe('UNKNOWN');
  });
});
