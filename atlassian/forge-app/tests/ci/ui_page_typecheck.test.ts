/**
 * The gadget page (src/gadget-ui/src) is not part of the root tsc run (tsconfig.json excludes it) and was never type-checked: a variable used outside the block that declared it
 * (a ReferenceError at run time, in an error handler or a timer) went unseen. This gate type-checks the page with its own tsconfig.
 *  1. Name-resolution errors (a name that is not in scope) are never allowed: they are run-time ReferenceErrors.
 *  2. Every other error is recorded per file and code in tests/ci/ui_typecheck_baseline.json; the count may not rise, and a fall must be recorded (so the number only goes down).
 *  3. A relative import that does not resolve (a generated build file that was not generated) is a failure, not a different result.
 * Regenerate the baseline after fixing errors: node tools/ci/ui_typecheck.mjs --write
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { uiTypecheck, SCOPE_CODES } from '../../tools/ci/ui_typecheck.mjs';

const APP = join(__dirname, '..', '..');
const baseline = JSON.parse(readFileSync(join(__dirname, 'ui_typecheck_baseline.json'), 'utf8')) as { errors: Record<string, Record<string, number>>; unresolvedImports: string[] };

describe('gadget page type-check', () => {
  const r = uiTypecheck(APP);
  it('no name is used outside the scope that declares it', () => { expect(r.diagnostics.filter((d: { code: number }) => SCOPE_CODES.has(d.code)).map((d: { text: string }) => d.text)).toEqual([]); });
  it('every relative import resolves (run node tools/gen_build_artifacts.mjs if a generated file is missing)', () => { expect(r.unresolved).toEqual(baseline.unresolvedImports); });
  it('the other errors match the recorded baseline exactly (no new error; a fixed one must be removed from the baseline)', () => { expect(r.counts).toEqual(baseline.errors); });
  it('NEGATIVE: the check sees a use outside its block and a new error', () => {
    const planted = uiTypecheck(APP, { extra: { 'src/__planted.ts': 'export function f() { try { const a = 1; return a; } finally { setTimeout(() => { void a; }, 1); } }\nexport const n: number = "x";\n' } });
    expect(planted.diagnostics.filter((d: { code: number }) => SCOPE_CODES.has(d.code)).length).toBeGreaterThanOrEqual(1);
    expect(planted.counts['src/__planted.ts']).toBeTruthy();
    expect(planted.counts).not.toEqual(baseline.errors);
  });
}, 600000);
