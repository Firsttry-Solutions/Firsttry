// @vitest-environment jsdom
// Tests the REAL ensureCorrelationId from src/gadget-ui/src/main.ts. main.ts runs the whole page when imported and does not export the function, so the function text is cut out of the file
// (from "function ensureCorrelationId" to its closing brace), its type annotations are removed, and it is run against a jsdom window. If main.ts changes the function so that it can no longer be
// cut out, the first test fails on purpose. The earlier version of this file copied the expression into each test and checked the copy, so a change in main.ts could not fail it.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAIN = readFileSync(join(__dirname, '..', '..', 'src', 'gadget-ui', 'src', 'main.ts'), 'utf8');
const m = /function ensureCorrelationId\(\): string \{[\s\S]*?\n\}\n/.exec(MAIN);
const SOURCE = m ? m[0] : '';
import { safeToken } from '../../src/gadget-ui/src/uiSafeLog';   // the real browser sanitiser the cut-out function calls
const ensureCorrelationId: () => string = SOURCE ? (new Function('window', 'console', 'safeToken', SOURCE.replace('(): string', '()').replace(/\(window as any\)/g, 'window') + '\nreturn ensureCorrelationId;')(window, console, safeToken) as () => string) : () => '';

describe('ensureCorrelationId (cut from main.ts and run)', () => {
  beforeEach(() => { delete (window as any).__FT_CORRELATION_ID; vi.spyOn(console, 'info').mockImplementation(() => {}); });

  it('is found in main.ts (a rename or change of shape must fail here)', () => { expect(SOURCE.length).toBeGreaterThan(100); expect(SOURCE).toContain('__FT_CORRELATION_ID'); });
  it('generates a correlation_<digits>_<random> id on first call and stores it on window', () => {
    const id = ensureCorrelationId();
    expect(id).toMatch(/^correlation_\d+_[a-z0-9]{8,9}$/); expect((window as any).__FT_CORRELATION_ID).toBe(id);
  });
  it('is stable across calls and reuses an id that is already set (reload pattern)', () => {
    (window as any).__FT_CORRELATION_ID = 'correlation_1_preset00';
    expect(ensureCorrelationId()).toBe('correlation_1_preset00'); expect(ensureCorrelationId()).toBe('correlation_1_preset00');
    delete (window as any).__FT_CORRELATION_ID; const a = ensureCorrelationId(); expect(ensureCorrelationId()).toBe(a);
  });
  it('replaces an empty or non-string value instead of reusing it', () => {
    for (const bad of ['', 0, null, {}, undefined]) { (window as any).__FT_CORRELATION_ID = bad; const id = ensureCorrelationId(); expect(id).toMatch(/^correlation_\d+_/); expect((window as any).__FT_CORRELATION_ID).toBe(id); }
  });
  it('gives the same id to every reader and the DevTools export reads the same value', () => {
    const base = ensureCorrelationId();
    const reads = [1, 2, 3].map(() => (window as any).__FT_CORRELATION_ID);
    expect(reads).toEqual([base, base, base]);
    expect(JSON.parse(JSON.stringify({ correlationId: (window as any).__FT_CORRELATION_ID || null })).correlationId).toBe(base);
  });
  it('logs only the id (one info line), nothing else', () => {
    const spy = vi.spyOn(console, 'info'); spy.mockClear(); const id = ensureCorrelationId();
    expect(spy).toHaveBeenCalledTimes(1); expect(spy.mock.calls[0]).toEqual(['[UI_CORRELATION_ID_SET]', { correlationId: id }]);
  });
});
