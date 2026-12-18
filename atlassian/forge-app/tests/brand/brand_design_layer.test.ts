// @vitest-environment jsdom
/** R77 brand design layer: palette, contrast (computed), single state vocabulary, theme handling, naming, class-only new components. LOCAL jsdom evidence; no hosted claim. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { BRAND, contrast, PRODUCT_NAME } from '../../src/gadget-ui/src/brand/palette';
import { EVIDENCE_STATES, VOCABULARY, evidenceState, stateBadge, isMappedState } from '../../src/gadget-ui/src/brand/evidenceStates';
import { initTheme, modeFromMedia } from '../../src/gadget-ui/src/brand/theme';
import { renderBrandHeader, renderEmptyState, classForStyle } from '../../src/gadget-ui/src/brand/ui';
import { STATE_WORDS } from '../../src/gadget-ui/src/components/stateExplain';

const ui = resolve(__dirname, '../../src/gadget-ui');
const css = readFileSync(join(ui, 'src/styles/brand.css'), 'utf8');
const AA = 4.5;

describe('brand palette', () => {
  it('CSS custom properties mirror the TypeScript palette exactly', () => {
    const v = (n: string) => new RegExp(`--ft-${n}:\\s*(#[0-9A-Fa-f]{6})`).exec(css)?.[1]?.toUpperCase();
    expect(v('navy')).toBe(BRAND.navy); expect(v('gold')).toBe(BRAND.gold); expect(v('slate')).toBe(BRAND.slate);
    expect(v('bg')).toBe(BRAND.lightBackground); expect(v('white')).toBe(BRAND.white); expect(v('brand-border')).toBe(BRAND.border);
  });
  it('brand pairs used for TEXT meet WCAG AA 4.5:1 (computed)', () => {
    const pairs: Array<[string, string, string]> = [
      ['white on navy (header, primary button)', BRAND.white, BRAND.navy], ['navy on gold (dark-mode button)', BRAND.navy, BRAND.gold], ['navy on white', BRAND.navy, BRAND.white],
      ['navy on light background', BRAND.navy, BRAND.lightBackground], ['slate on white', BRAND.slate, BRAND.white], ['slate on light background', BRAND.slate, BRAND.lightBackground], ['gold on navy', BRAND.gold, BRAND.navy],
    ];
    for (const [n, a, b] of pairs) expect(contrast(a, b), n).toBeGreaterThanOrEqual(AA);
  });
  it('gold is never used as text or a boundary on white or light background (it fails): documented by computation', () => {
    expect(contrast(BRAND.gold, BRAND.white)).toBeLessThan(3); expect(contrast(BRAND.gold, BRAND.lightBackground)).toBeLessThan(3);
  });
  it('fallback semantic colours meet AA on their surfaces in light and dark', () => {
    const get = (block: string, n: string) => new RegExp(`--ft-fb-${n}:\\s*(#[0-9A-Fa-f]{6})`).exec(block)![1];
    const light = /:root \{[\s\S]*?color-scheme: light;/.exec(css)![0]; const dark = /:root\[data-color-mode="dark"\] \{[\s\S]*?color-scheme: dark;/.exec(css)![0];
    for (const [blk, mode] of [[light, 'light'], [dark, 'dark']] as const) {
      const surf = get(blk, 'surface'), sub = get(blk, 'surface-subtle');
      for (const t of ['text', 'text-muted', 'link', 'danger', 'success', 'warning', 'info']) { expect(contrast(get(blk, t), surf), `${mode} ${t} on surface`).toBeGreaterThanOrEqual(AA); expect(contrast(get(blk, t), sub), `${mode} ${t} on sunken`).toBeGreaterThanOrEqual(AA); }
      for (const [t, bg] of [['danger', 'danger-bg'], ['success', 'success-bg'], ['warning', 'warning-bg'], ['info', 'info-bg']]) expect(contrast(get(blk, t), get(blk, bg)), `${mode} ${t} on ${bg}`).toBeGreaterThanOrEqual(AA);
      expect(contrast(get(blk, 'border-strong'), surf), `${mode} border-strong non-text 3:1`).toBeGreaterThanOrEqual(3);
    }
  });
  it('focus ring colour contrasts with its surface (3:1) in both modes', () => { expect(contrast(BRAND.navy, BRAND.white)).toBeGreaterThanOrEqual(3); expect(contrast(BRAND.gold, '#1D2125')).toBeGreaterThanOrEqual(3); });
  it('stylesheet defines light, dark (data-color-mode), prefers-color-scheme fallback, focus-visible, forced-colors, narrow layout, reduced motion', () => {
    for (const s of [':root[data-color-mode="dark"]', 'prefers-color-scheme: dark', ':focus-visible', 'forced-colors: active', 'max-width: 480px', 'prefers-reduced-motion', 'var(--ds-text,', 'var(--ds-border,']) expect(css).toContain(s);
  });
});

describe('single evidence-state vocabulary', () => {
  const WORDS = ['Available', 'Not collected', 'Partial', 'Not permitted', 'Not comparable', 'Unverified', 'Conditional on licence', 'Conditional on permissions', 'Unavailable', 'Verified'];
  it('is exactly the ten agreed words and each has a distinct glyph and a meaning', () => {
    expect([...VOCABULARY].sort()).toEqual([...WORDS].sort());
    const g = Object.values(EVIDENCE_STATES).map((s) => s.glyph); expect(new Set(g).size).toBe(10);
    for (const s of Object.values(EVIDENCE_STATES)) expect(s.meaning.length).toBeGreaterThan(20);
  });
  it('existing typed states map into it and unknown input fails closed to Unverified', () => {
    expect(evidenceState('OBSERVED').label).toBe('Available'); expect(evidenceState('NOT_AVAILABLE').label).toBe('Not collected'); expect(evidenceState('PARTIAL').label).toBe('Partial');
    expect(evidenceState('NOT_PERMITTED').label).toBe('Not permitted'); expect(evidenceState('UNKNOWN').label).toBe('Unverified'); expect(evidenceState('ERROR').label).toBe('Unavailable');
    expect(evidenceState('LICENSE_REQUIRED').label).toBe('Conditional on licence'); expect(evidenceState('EMPTY').label).toBe('Not collected');
    for (const bad of ['GREEN', '', null, undefined, 3, '__proto__', 'constructor']) { expect(evidenceState(bad).label).toBe('Unverified'); expect(isMappedState(bad)).toBe(false); }
  });
  it('the legacy STATE_WORDS table uses only vocabulary words', () => { for (const w of Object.values(STATE_WORDS)) expect(WORDS).toContain(w.text); });
  it('badge shows glyph AND text, glyph hidden from assistive tech, never colour only', () => {
    for (const id of Object.keys(EVIDENCE_STATES)) {
      const b = stateBadge(id); document.body.appendChild(b); const s = EVIDENCE_STATES[id as keyof typeof EVIDENCE_STATES];
      expect(b.textContent).toBe(`${s.glyph}${s.label}`); expect(b.querySelector('[aria-hidden="true"]')!.textContent).toBe(s.glyph); expect(b.getAttribute('style')).toBeNull();
    }
  });
});

describe('theme handling', () => {
  it('uses view.theme.enable when present and reports forge', async () => {
    document.documentElement.removeAttribute('data-color-mode'); let called = 0;
    const r = await initTheme({ view: { theme: { enable: async () => { called++; document.documentElement.setAttribute('data-color-mode', 'dark'); } } }, matchMedia: null });
    expect(r).toBe('forge'); expect(called).toBe(1); expect(document.documentElement.getAttribute('data-color-mode')).toBe('dark');
  });
  it('falls back to the browser colour scheme and never throws when the host refuses', async () => {
    document.documentElement.removeAttribute('data-color-mode');
    const mm = (q: string) => ({ matches: q.includes('dark'), addEventListener: () => undefined });
    expect(await initTheme({ view: { theme: { enable: async () => { throw new Error('no'); } } }, matchMedia: mm })).toBe('media');
    expect(document.documentElement.getAttribute('data-color-mode')).toBe('dark'); expect(modeFromMedia(null)).toBe('light');
    document.documentElement.removeAttribute('data-color-mode'); expect(await initTheme({ view: null, matchMedia: null })).toBe('default'); expect(document.documentElement.getAttribute('data-color-mode')).toBe('light');
  });
});

describe('shared components and naming', () => {
  it('header carries the one product name; empty state is class based with no inline style', () => {
    const h = renderBrandHeader({ context: 'Evidence overview' }); expect(h.querySelector('[data-ft-wordmark]')!.textContent).toBe('FirstTry Evidence'); expect(PRODUCT_NAME).toBe('FirstTry Evidence');
    const e = renderEmptyState('Nothing collected yet', 'Select Refresh now to collect.'); expect(e.getAttribute('style')).toBeNull(); expect(e.querySelector('h3')!.textContent).toBe('Nothing collected yet');
  });
  it('legacy shared style strings map to classes', () => {
    expect(classForStyle('padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-btn-bg);color:var(--ft-btn-text);border-radius:3px;')).toBe('ft-btn ft-btn--primary');
    expect(classForStyle('color:red')).toBeNull();
  });
  it('user-visible source and static shell never spell the product "Firsttry:" or "Firsttry " (capital F, lower t)', () => {
    const files: string[] = []; const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (n === 'node_modules' || n === 'dist' || n === '__tests__') continue; if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|css|html)$/.test(n) && !n.endsWith('.test.ts')) files.push(p); } };
    walk(join(ui, 'src')); files.push(join(ui, 'index.html'));
    const bad = files.filter((f) => /\bFirsttry\b(?![-_/.])/.test(readFileSync(f, 'utf8')));
    expect(bad.map((f) => f.replace(ui, ''))).toEqual([]);
  });
  it('the shared layer files contain no inline style attribute', () => {
    for (const f of ['src/brand/ui.ts', 'src/brand/evidenceStates.ts', 'src/brand/theme.ts']) expect(readFileSync(join(ui, f), 'utf8')).not.toMatch(/setAttribute\(\s*['"]style['"]|\bstyle:\s*['"]/);
  });
  it('index.html links the design layer and standardises the title', () => {
    const h = readFileSync(join(ui, 'index.html'), 'utf8'); expect(h).toContain('brand.css'); expect(h).toContain('<title>FirstTry Evidence</title>'); expect(h).toContain('ft-skip');
  });
});
