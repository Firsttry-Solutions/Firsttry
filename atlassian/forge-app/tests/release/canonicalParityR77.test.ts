import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM tool
import { canonical, bind, verifyBinding, DIGEST_SCHEME } from '../../tools/release/candidate_binding.mjs';
import { canonicalJsonV2 } from '../../src/shared/canonicalV2';

describe('candidate_binding canonical form', () => {
  it('is byte-identical to src/shared/canonicalV2 on vectors (parity)', () => {
    for (const v of [{ b: 1, a: { z: [3, { y: 1, x: 2 }], k: null } }, { '€': 1, '1': 2, '\r': 3 }, { n: -0, f: 0.002, big: 1e30, s: 'a"b\\c\n' }, [1, [2, { b: 1, a: 2 }]]]) expect(canonical(v)).toBe(canonicalJsonV2(v));
  });
  it('covers nested fields (the former array replacer did not) and refuses non-JSON values', () => {
    expect(canonical({ forgeSdk: { '@forge/api': '1.0.0' } })).not.toBe(canonical({ forgeSdk: { '@forge/api': '2.0.0' } }));
    for (const bad of [NaN, 1n, new Map(), '\ud800']) expect(() => canonical({ v: bad })).toThrow();
  });
  it('a binding without digestScheme (legacy) is reported as mismatching on digestScheme and bindingDigest', () => {
    const root = process.cwd();
    const b = bind({ manifestPath: `${root}/manifest.yml`, environment: 'staging', appSha: 'a'.repeat(40) });
    expect(b.digestScheme).toBe(DIGEST_SCHEME);
    const { digestScheme, ...legacy } = b;
    const bad = verifyBinding({ ...legacy, bindingDigest: 'f'.repeat(64) }, { manifestPath: `${root}/manifest.yml`, expectEnvironment: 'staging', expectAppSha: 'a'.repeat(40) });
    expect(bad).toEqual(expect.arrayContaining(['digestScheme', 'bindingDigest']));
  });
  it('the forgeSdk versions are inside the digest: changing them changes bindingDigest', () => {
    const root = process.cwd();
    const b = bind({ manifestPath: `${root}/manifest.yml`, environment: 'staging', appSha: 'a'.repeat(40) });
    const { bindingDigest, ...body } = b;
    const alt = { ...body, forgeSdk: { ...body.forgeSdk, '@forge/api': '0.0.0-forged' } };
    expect(canonical(alt)).not.toBe(canonical(body));
  });
});
