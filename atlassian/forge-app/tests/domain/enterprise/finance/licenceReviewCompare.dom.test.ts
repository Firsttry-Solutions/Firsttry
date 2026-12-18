// @vitest-environment jsdom
/** R77 WS4 XP09: the compare section of the licence review panel is render + wiring only. It offers only the collections the server listed, sends exactly what was chosen, validates before calling, keeps nothing between requests. */
import { describe, it, expect, vi } from 'vitest';
import { mountLicenceReview } from '../../../../src/gadget-ui/src/licenceReview';

const display = { id: 'licencereview', title: 'T', statement: 's', sections: [{ heading: 'H', rows: [{ state: 'OBSERVED', label: '<b>x</b>', detail: 'd' }] }] };
const COLL = [{ runId: 'run-before-0001', collectedAtUtc: '2026-11-01T00:00:00.000Z', coverage: 'COMPLETE' }, { runId: 'run-after--0002', collectedAtUtc: '2026-12-01T00:00:00.000Z', coverage: 'PARTIAL' }];
const mount = (invoke: any, download?: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); return mountLicenceReview(host, invoke, { download }).root; };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (r: ParentNode, t: string) => [...r.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
const tick = () => new Promise((r) => setTimeout(r, 0));
const setv = (r: ParentNode, s: string, v: string) => { q<HTMLInputElement>(r, s).value = v; };
const answer = (extra: Record<string, unknown> = {}) => ({ ok: true, data: { display, accounts: { state: 'COMPLETE' }, licence: { state: 'COMPLETE' }, collections: COLL, ...extra } });

describe('licence review panel: compare two collections', () => {
  it('is labelled, offers nothing to choose before the server has listed collections, and compares nothing on mount', () => {
    const invoke = vi.fn(); const r = mount(invoke);
    for (const id of ['ft-lr-before', 'ft-lr-after', 'ft-lr-hold2']) expect(r.querySelector(`label[for="${id}"]`), id).toBeTruthy();
    expect(q<HTMLSelectElement>(r, '#ft-lr-before').options.length).toBe(1); expect(invoke).not.toHaveBeenCalled(); for (const b of r.querySelectorAll('button')) expect(b.type).toBe('button');
    expect(r.textContent).toMatch(/only when both are complete/);
  });
  it('refuses before calling: nothing chosen, same collection twice, seat assumption without a price', async () => {
    const invoke = vi.fn(async () => answer()); const r = mount(invoke);
    btn(r, 'Compare the two collections').click(); await tick(); expect(invoke).not.toHaveBeenCalled(); expect(q(r, '[data-ft-lr-status]').textContent).toMatch(/Choose both/);
    btn(r, 'Show licence review').click(); await tick(); expect(invoke).toHaveBeenCalledTimes(1);
    q<HTMLSelectElement>(r, '#ft-lr-before').value = 'run-before-0001'; q<HTMLSelectElement>(r, '#ft-lr-after').value = 'run-before-0001';
    btn(r, 'Compare the two collections').click(); await tick(); expect(invoke).toHaveBeenCalledTimes(1); expect(q(r, '#ft-lr-after').getAttribute('aria-invalid')).toBe('true');
    q<HTMLSelectElement>(r, '#ft-lr-after').value = 'run-after--0002'; q<HTMLInputElement>(r, '#ft-lr-hold2').checked = true;
    btn(r, 'Compare the two collections').click(); await tick(); expect(invoke).toHaveBeenCalledTimes(1); expect(q(r, '[data-ft-lr-status]').textContent).toMatch(/needs a price/);
  });
  it('the options are exactly the server-listed collections (text only); a hostile id never becomes markup', async () => {
    const evil = [{ runId: 'run-before-0001', collectedAtUtc: '<img src=x onerror=alert(1)>', coverage: 'COMPLETE' }, { runId: 5, collectedAtUtc: 'x' }, null, { runId: 'run-after--0002', collectedAtUtc: '2026-12-01T00:00:00.000Z', coverage: '<b>' }];
    const r = mount(vi.fn(async () => answer({ collections: evil }))); btn(r, 'Show licence review').click(); await tick();
    const opts = [...q<HTMLSelectElement>(r, '#ft-lr-before').options].map((o) => o.value); expect(opts).toEqual(['', 'run-before-0001', 'run-after--0002']); expect(r.querySelector('img')).toBeNull(); expect(r.querySelector('b')).toBeNull();
  });
  it('sends exactly the chosen ids (and the typed price and ticked assumption only when present); the price stays only in the request', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return answer(); }); const r = mount(invoke);
    btn(r, 'Show licence review').click(); await tick();
    q<HTMLSelectElement>(r, '#ft-lr-before').value = 'run-before-0001'; q<HTMLSelectElement>(r, '#ft-lr-after').value = 'run-after--0002';
    btn(r, 'Compare the two collections').click(); await tick(); expect(calls[1]).toEqual(['ft_getLicenceReview_v1', { compare: { beforeRunId: 'run-before-0001', afterRunId: 'run-after--0002' } }]);
    setv(r, '#ft-lr-amount', '9.5'); setv(r, '#ft-lr-cur', 'eur'); q<HTMLInputElement>(r, '#ft-lr-hold2').checked = true; btn(r, 'Compare the two collections').click(); await tick();
    expect(calls[2][1]).toEqual({ price: { amount: '9.5', currency: 'EUR', period: 'MONTH' }, compare: { beforeRunId: 'run-before-0001', afterRunId: 'run-after--0002' }, assumeActiveHoldSeats: true });
    btn(r, 'Show licence review').click(); await tick(); expect(calls[3][1]).toEqual({ price: { amount: '9.5', currency: 'EUR', period: 'MONTH' } });   // plain show: no comparison, no seat assumption
  });
  it('a download repeats the last COMPARED view only while that view is the last one shown', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_exportLicenceReview_v1' ? { ok: true, data: { csv: 'a\r\n', filename: 'f' } } : answer(); }); const r = mount(invoke, vi.fn());
    btn(r, 'Show licence review').click(); await tick(); q<HTMLSelectElement>(r, '#ft-lr-before').value = 'run-before-0001'; q<HTMLSelectElement>(r, '#ft-lr-after').value = 'run-after--0002';
    btn(r, 'Compare the two collections').click(); await tick(); btn(r, 'Download (CSV)').click(); await tick();
    expect(calls.at(-1)).toEqual(['ft_exportLicenceReview_v1', { format: 'CSV', compare: { beforeRunId: 'run-before-0001', afterRunId: 'run-after--0002' } }]);
    btn(r, 'Show licence review').click(); await tick(); btn(r, 'Download (CSV)').click(); await tick(); expect(calls.at(-1)).toEqual(['ft_exportLicenceReview_v1', { format: 'CSV' }]);
  });
  it('a refused comparison uses the server words and keeps the other states reachable', async () => {
    let n = 0; const invoke = vi.fn(async () => { n++; if (n === 1) return answer(); return { ok: false, code: 'REQUEST_INVALID', message: 'REQUEST_INVALID', reasons: ['COMPARE_SAME_RUN'] }; }); const r = mount(invoke);
    btn(r, 'Show licence review').click(); await tick(); q<HTMLSelectElement>(r, '#ft-lr-before').value = 'run-before-0001'; q<HTMLSelectElement>(r, '#ft-lr-after').value = 'run-after--0002';
    btn(r, 'Compare the two collections').click(); await tick(); expect(q(r, '[data-ft-state]:not(p)').getAttribute('data-ft-state')).toBe('UNAUTHORISED_OR_REFUSED'); expect(r.textContent).toMatch(/COMPARE_SAME_RUN/);
  });
});
