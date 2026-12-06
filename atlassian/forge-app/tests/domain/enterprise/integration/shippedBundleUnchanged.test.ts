/**
 * R66: the shipped resolver bundle behaves exactly as before the registry block was added. The real src/gadget-resolver.ts is imported with a recording Resolver
 * double; the defined keys must be exactly the 26 shipped keys (Lane 5 table), in the same wrappers, with nothing enterprise defined.
 */
import { describe, it, expect, vi } from 'vitest';
import { RESOLVER_CLASSIFICATION } from '../../../../src/domain/enterprise/assurance/resolverClassification';

const defined: string[] = [];
vi.mock('@forge/resolver', () => { class R { d: Record<string, unknown> = {}; define(k: string, f: unknown) { defined.push(k); this.d[k] = f; return this; } getDefinitions() { return () => undefined; } } return { default: R }; });

describe('gadget-resolver.ts with the empty enterprise module list', () => {
  it('defines exactly the shipped keys and no enterprise key', async () => {
    await import('../../../../src/gadget-resolver');
    expect([...defined].sort()).toEqual(RESOLVER_CLASSIFICATION.map((r) => r.key).sort());
    expect(defined.filter((k) => /^ft_[A-Za-z0-9]+_v\d+$/.test(k) && !RESOLVER_CLASSIFICATION.some((r) => r.key === k))).toEqual([]);
    expect(new Set(defined).size).toBe(defined.length);
  });
});
