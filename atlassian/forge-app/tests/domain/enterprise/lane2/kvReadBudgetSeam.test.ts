/** The storage read budget cannot be raised: the test seam only lowers it, and the production wiring never passes it. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { effectiveKvReadBudget } from '../../../../src/infra/enterprise/collectionExecutor';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';

describe('kvReadBudgetPerMinute cannot be raised', () => {
  it('seam values above the policy, non-finite, zero and negative values give the policy value; lower values are honoured', () => {
    const P = COLLECTION_POLICY.kvReadBudgetPerMinute;
    expect(P).toBeLessThan(4_000);
    for (const v of [undefined, 1e9, P + 1, Infinity, NaN, 0, -5, '9999' as never]) expect(effectiveKvReadBudget(v as never)).toBe(P);
    expect(effectiveKvReadBudget(1)).toBe(1); expect(effectiveKvReadBudget(P)).toBe(P); expect(effectiveKvReadBudget(100.9)).toBe(100);
  });
  it('the production Forge wiring and the manifest never set the seam (no env/config path to it)', () => {
    const forge = readFileSync('src/infra/enterprise/collectionForge.ts', 'utf8');
    expect(forge).not.toMatch(/kvReadBudgetPerMinute/);
    for (const f of ['src/infra/enterprise/collectionRuntime.ts', 'src/infra/enterprise/collectionExecutor.ts']) expect(readFileSync(f, 'utf8')).not.toMatch(/process\.env[^;\n]*(KV|READ_BUDGET)/i);
  });
});
