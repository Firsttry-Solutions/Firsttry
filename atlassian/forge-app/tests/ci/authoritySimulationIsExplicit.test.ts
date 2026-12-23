/**
 * S1b test-integrity: production authority semantics are the DEFAULT. Simulated "established" evidence authority is an explicit, reviewed opt-in limited to isolated downstream-flow tests
 * (the remediation flows after a verification). This pin fails if another file starts simulating, or if the default stops being the real derivation.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { authorityBasisOfLoaded } from '../../src/infra/enterprise/evidenceAuthorityBasis';

const ROOT = path.resolve(__dirname, '..');
const FLAG = '__FT_SIMULATE_ESTABLISHED_AUTHORITY__';
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') || e.name.endsWith('.mts') ? [path.join(d, e.name)] : []));
const SELF = path.relative(ROOT, __filename);

/** The reviewed set: isolated downstream-flow tests. Adding a file here is a security-review decision; this list is the record. */
const SIMULATING = [
  'runtime/acceptance/02_governance.test.ts',
  'runtime/acceptance/08_sharded_lifecycle.test.ts',
  'runtime/acceptance/22_sharded_regression.test.ts',
  'runtime/acceptance/29_auto_verification.test.ts',
  'runtime/acceptance/30_human_verification_list.test.ts',
  'runtime/acceptance/31_customer_policy_store.test.ts',
  'runtime/acceptance/36_governance_workflows_r76f.test.ts',
  'runtime/decisionsLifecycle.test.ts',
];

describe('simulated evidence authority is explicit and bounded', () => {
  it('only the reviewed isolated downstream-flow tests opt in', () => {
    const found = walk(ROOT).map((f) => path.relative(ROOT, f)).filter((r) => r !== SELF && fs.readFileSync(path.join(ROOT, r), 'utf8').includes(FLAG)).sort();
    expect(found).toEqual([...SIMULATING].sort());
  });
  it('the S1b authority tests never simulate (production path)', () => {
    for (const r of ['runtime/s1bStep4VerificationAuthority.test.ts', 'runtime/acceptance/s1bStep4ShardedPending.test.ts', 'runtime/acceptance/s1bStep3AuditorAndBoundary.test.ts', 'runtime/acceptance/s1bDelegatedVerificationDisclosure.test.ts']) {
      expect(fs.readFileSync(path.join(ROOT, r), 'utf8').includes(FLAG), r).toBe(false);
    }
  });
  it('by default (flag absent) the real derivation runs: legacy and not-sharded evidence has no established basis', () => {
    expect((globalThis as Record<string, unknown>)[FLAG]).toBeUndefined();
    const legacy = authorityBasisOfLoaded(false, null);
    expect(legacy.established).toBe(false);
    expect(legacy.gaps.length).toBeGreaterThan(0);
  });
  it('the setup file does not default to simulation', () => {
    const setup = fs.readFileSync(path.resolve(ROOT, '..', 'vitest.setup.ts'), 'utf8');
    expect(setup).toContain(`${FLAG} === true ? { established: true, gaps: [] } : actual.authorityBasisOfLoaded`);
  });
});
