/** R77 mutation triage (packCoverage): hex predicate strictness and the files digest exclusion list. */
import { describe, it, expect } from 'vitest';
import { isHex, filesDigestOf, COVERAGE_MANIFEST_PATH, COVERAGE_SIGNATURE_PATH, declareSections } from '../../../../src/domain/enterprise/reporting/packCoverage';

const f = (path: string, n = 1) => ({ path, bytes: n, sha256: 'ab'.repeat(32) });
describe('packCoverage', () => {
  it('isHex accepts exactly 64 lowercase hex characters and nothing else', () => {
    expect(isHex('ab'.repeat(32))).toBe(true);
    for (const bad of ['zz', 'AB'.repeat(32), 'ab'.repeat(31), 5, null, undefined, {}]) expect(isHex(bad), String(bad)).toBe(false);
  });
  it('the files digest ignores exactly the manifest, signature and manifest.json entries and covers every other file', () => {
    const base = [f('a.json'), f('b.json', 2)];
    const d = filesDigestOf(base);
    expect(filesDigestOf([...base, f(COVERAGE_MANIFEST_PATH, 9), f(COVERAGE_SIGNATURE_PATH, 9), f('manifest.json', 9)])).toBe(d);
    expect(filesDigestOf([...base, f('c.json')])).not.toBe(d);
    expect(filesDigestOf([...base, f(COVERAGE_MANIFEST_PATH)].reverse())).toBe(d);
    for (const p of [COVERAGE_MANIFEST_PATH, COVERAGE_SIGNATURE_PATH, 'manifest.json']) expect(filesDigestOf([...base, f(p)]), p).toBe(d);
  });
  it('a present scalar section counts as 1, an array by length, and an absent one is ABSENT with count 0', () => {
    const s = declareSections({ policyVersions: { v: 1 }, decisions: [1, 2, 3], datasets: [] }, 'cd'.repeat(32));
    expect(s.find((x) => x.id === 'policyVersions')).toMatchObject({ status: 'PRESENT', count: 1 });
    expect(s.find((x) => x.id === 'decisions')).toMatchObject({ status: 'PRESENT', count: 3 });
    expect(s.find((x) => x.id === 'approvals')).toMatchObject({ status: 'ABSENT', count: 0, digest: null });
  });
});
