// The shipped page runs in L0 mode (FT_L0_MODE = true): the legacy dashboard path (loadStatus and its panels) is not part of what customers get. The legacy panels' display code is checked separately,
// in a real browser, by tools/ui/hostile_browser_check.mjs (OLD page runs the hostile payloads, NEW does not); this test pins the flag in the source and in the built page, and shows the check can go red.
import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { legacyMainCopy, removeLegacyCopies } from '../support/legacy_main_copy.mts';
import { distUnavailable } from '../support/distGate.mts';

const APP = join(__dirname, '..', '..');
const MAIN = join(APP, 'src', 'gadget-ui', 'src', 'main.ts');
const decl = (text: string) => [...text.matchAll(/^\s*(?:export\s+)?const\s+FT_L0_MODE\s*=\s*([^;]+);/gm)].map((m) => m[1].trim());
const writes = (text: string) => [...text.matchAll(/\bFT_L0_MODE\s*(?:=(?!=)|\|\|=|&&=|\?\?=)/g)].length;
// markers that exist only in the legacy path (not in the L0 dashboard): their absence from the built bundle shows the legacy code was removed (the flag is a constant, so the bundler drops it)
const LEGACY_ONLY = ['config-visibility-table', 'perf-metrics-table', 'checks-table', 'Resolver Invocation Failed', 'CRITICAL: invoke() Not Available'];

describe('FT_L0_MODE in the source', () => {
  const text = readFileSync(MAIN, 'utf8');
  it('is declared once, as the constant true, and never assigned again', () => { expect(decl(text)).toEqual(['true']); expect(writes(text)).toBe(1); });
  it('the legacy path is behind `if (!FT_L0_MODE)`', () => { expect(text).toMatch(/if \(!FT_L0_MODE\) \{[\s\S]{0,200}loadStatus\(\)/); });
  it('NEGATIVE: the check goes red for false, for a second declaration, and for a reassignment', () => {
    expect(decl(text.replace('const FT_L0_MODE = true;', 'const FT_L0_MODE = false;'))).toEqual(['false']);
    expect(decl(text + '\nconst FT_L0_MODE = true;\n').length).toBe(2);
    expect(writes(text + '\nFT_L0_MODE = false;\n')).toBe(2);
  });
});
describe('the built page', () => {
  const app = join(APP, 'src', 'gadget-ui', 'dist', 'app.js');
  it('contains none of the legacy-only panels (the bundle was built with L0 mode on)', (ctx) => {
    if (!existsSync(app)) distUnavailable(ctx, 'no bundle built in this checkout (CI build produces it)');
    const js = readFileSync(app, 'utf8'); expect(LEGACY_ONLY.filter((m) => js.includes(m))).toEqual([]);
  });
  it('NEGATIVE: the marker list sees a legacy build (a copy of main.ts with the flag off contains every legacy-only marker in its source)', () => {
    const copy = legacyMainCopy(APP); const text = readFileSync(copy, 'utf8');
    expect(decl(text)).toEqual(['false']); expect(LEGACY_ONLY.filter((m) => !text.includes(m))).toEqual([]);
  });
});
afterAll(() => removeLegacyCopies(APP));
