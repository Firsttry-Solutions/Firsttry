/** LMR-02: UI-local proof markers: bounded, allowlisted, sanitised, no network. */
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { recordUiProofMarker, getUiProofMarkers, resetUiProofMarkersForTest, UI_PROOF_MAX_ENTRIES } from '../../src/gadget-ui/src/ui_proof_markers';

beforeEach(() => { resetUiProofMarkersForTest(); document.body.innerHTML = ''; });

describe('recordUiProofMarker', () => {
  it('records an allowlisted marker into the hidden DOM node and nowhere else', () => {
    const f = vi.fn(); (globalThis as any).fetch = f;
    expect(recordUiProofMarker('[FT_PROOF_UI_BUILD_IDENTITY]', { uiShort: 'abc1234', uiBuildTimeUtc: '2026-01-01T00:00:00Z' })).toBe(true);
    const el = document.getElementById('ft-ui-markers')!;
    expect(el.className).toBe('ft-hidden');
    expect(JSON.parse(el.textContent!)[0]).toMatchObject({ marker: '[FT_PROOF_UI_BUILD_IDENTITY]', seq: 1, data: { uiShort: 'abc1234' } });
    expect(f).not.toHaveBeenCalled();
  });
  it('drops unknown markers', () => { expect(recordUiProofMarker('EVIL', { a: 1 })).toBe(false); expect(getUiProofMarkers()).toHaveLength(0); });
  it('sanitises: nested objects/arrays/functions dropped, strings capped, bad keys dropped, field count capped', () => {
    const extra: any = { ok: 'x'.repeat(500), nested: { a: 1 }, arr: [1], fn: () => 1, 'bad key': 'v', '__proto__x': 1, n: NaN, b: true, z: null };
    for (let i = 0; i < 40; i++) extra['k' + i] = i;
    recordUiProofMarker('L0_DASHBOARD_RENDERED', extra);
    const d = getUiProofMarkers()[0].data;
    expect((d.ok as string).length).toBe(80);
    expect(d).not.toHaveProperty('nested'); expect(d).not.toHaveProperty('arr'); expect(d).not.toHaveProperty('fn'); expect(d).not.toHaveProperty('bad key');
    expect(d.n).toBeNull(); expect(d.b).toBe(true);
    expect(Object.keys(d).length).toBeLessThanOrEqual(16);
  });
  it('is bounded (ring) and monotonic', () => {
    for (let i = 0; i < UI_PROOF_MAX_ENTRIES + 20; i++) recordUiProofMarker('[FT_PROOF_UI_FOOTER_STATE]', { footerWarningPresent: false });
    const m = getUiProofMarkers(); expect(m).toHaveLength(UI_PROOF_MAX_ENTRIES); expect(m[m.length - 1].seq).toBe(UI_PROOF_MAX_ENTRIES + 20);
  });
  it('never throws on non-object extra', () => { expect(() => { recordUiProofMarker('L0_DASHBOARD_RENDERED', 'str'); recordUiProofMarker('L0_DASHBOARD_RENDERED', null); recordUiProofMarker('L0_DASHBOARD_RENDERED', [1]); }).not.toThrow(); });
});
