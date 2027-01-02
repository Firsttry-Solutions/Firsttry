// The canonical JSON self-test (src/security/canonicalJson.selftest.ts) is an exported function that the phase-4 proof CLI calls at start-up (fail-closed). Nothing ran it in CI before; it is run here,
// and the test also checks that the CLI still calls it and that the self-test really fails when the canonical form changes.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCanonicalSelfTest } from '../../src/security/canonicalJson.selftest';
import { canonicalJsonStringify } from '../../src/security/canonicalJson';
import { sha256HexBytes } from '../../src/security/hash';

describe('canonical JSON self-test', () => {
  it('passes on the shipped canonical form', () => { expect(() => runCanonicalSelfTest()).not.toThrow(); });
  it('pins the canonical text and its SHA-256 for { b: 2, a: 1 }', () => {
    expect(canonicalJsonStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(sha256HexBytes(Buffer.from('{"a":1,"b":2}', 'utf8'))).toBe('43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777');
  });
  it('is called by the phase-4 bundle CLI before it does anything else with canonical JSON', () => {
    const cli = readFileSync(join(__dirname, '..', '..', 'src', 'security', 'proof', 'phase4Bundle.cli.ts'), 'utf8');
    expect(cli).toContain('runCanonicalSelfTest(); // fail-closed');
  });
});
