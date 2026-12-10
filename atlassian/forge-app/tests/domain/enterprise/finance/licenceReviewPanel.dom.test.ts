// @vitest-environment jsdom
/** R77 FEAT-FIN: the licence review panel is render + wiring only. Price input is checked before a call, nothing is requested until asked, nothing is remembered, every state is reachable, hostile text stays text. */
import { describe, it, expect, vi } from 'vitest';
import { mountLicenceReview } from '../../../../src/gadget-ui/src/licenceReview';

const display = (label = 'Seats') => ({ id: 'licencereview', title: 'T', statement: 's', sections: [{ heading: 'H', rows: [{ state: 'PARTIAL', label, detail: 'd' }, { state: 'NOT_PERMITTED', label: 'x', detail: 'd' }] }] });
const mount = (invoke: any, download?: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); return mountLicenceReview(host, invoke, { download }).root; };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (r: ParentNode, t: string) => [...r.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
const state = (r: ParentNode) => q(r, '[data-ft-state]:not(p)').getAttribute('data-ft-state');
const tick = () => new Promise((r) => setTimeout(r, 0));
const setv = (r: ParentNode, s: string, v: string) => { q<HTMLInputElement>(r, s).value = v; };

describe('licence review panel', () => {
  it('is labelled and accessible, requests nothing on mount, every button is type=button, says the figure is arithmetic on the entered price', () => {
    const invoke = vi.fn(); const r = mount(invoke);
    expect(r.getAttribute('aria-labelledby')).toBe('ft-lr-title'); expect(state(r)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const id of ['ft-lr-amount', 'ft-lr-cur', 'ft-lr-per', 'ft-lr-hold']) expect(r.querySelector(`label[for="${id}"]`), id).toBeTruthy();
    for (const b of r.querySelectorAll('button')) expect(b.type).toBe('button');
    expect(r.textContent).toMatch(/arithmetic on your price: potential and unverified, not a saving/); expect(r.textContent).toMatch(/never stored/);
  });
  it('validates before calling and flags the field; nothing is sent for invalid input or a held-seat assumption without a price', async () => {
    const invoke = vi.fn(async () => ({ ok: true, data: { display: display(), accounts: { state: 'COMPLETE' }, licence: { state: 'COMPLETE' } } })); const r = mount(invoke);
    for (const v of ['abc', '-1', '1e3', '0', '1.234', '1,5']) { setv(r, '#ft-lr-amount', v); setv(r, '#ft-lr-cur', 'EUR'); btn(r, 'Show licence review').click(); await tick(); expect(q(r, '#ft-lr-amount').getAttribute('aria-invalid'), v).toBe('true'); }
    setv(r, '#ft-lr-amount', '5'); setv(r, '#ft-lr-cur', 'EU'); btn(r, 'Show licence review').click(); await tick(); expect(q(r, '#ft-lr-cur').getAttribute('aria-invalid')).toBe('true');
    setv(r, '#ft-lr-amount', ''); q<HTMLInputElement>(r, '#ft-lr-hold').checked = true; btn(r, 'Show licence review').click(); await tick(); expect(q(r, '[data-ft-lr-status]').textContent).toMatch(/needs a price/);
    btn(r, 'Download (CSV)').click(); await tick(); expect(invoke).not.toHaveBeenCalled();
  });
  it('sends exactly what was typed (upper-cased currency, chosen period, assumption only when ticked) and nothing when no price is entered; renders PARTIAL and NOT_PERMITTED rows', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return { ok: true, data: { display: display('<img src=x onerror=alert(1)>'), accounts: { state: 'COMPLETE' }, licence: { state: 'PARTIAL' } } }; }); const r = mount(invoke);
    btn(r, 'Show licence review').click(); await tick(); expect(calls[0]).toEqual(['ft_getLicenceReview_v1', {}]); expect(state(r)).toBe('READY');
    expect(r.querySelector('img')).toBeNull(); expect(r.querySelector('li[data-ft-state="PARTIAL"]')).not.toBeNull(); expect(r.querySelector('li[data-ft-state="NOT_PERMITTED"]')).not.toBeNull();
    setv(r, '#ft-lr-amount', ' 12.50 '); setv(r, '#ft-lr-cur', 'eur'); q<HTMLSelectElement>(r, '#ft-lr-per').value = 'YEAR'; btn(r, 'Show licence review').click(); await tick();
    expect(calls[1]).toEqual(['ft_getLicenceReview_v1', { price: { amount: '12.50', currency: 'EUR', period: 'YEAR' } }]);
    q<HTMLInputElement>(r, '#ft-lr-hold').checked = true; btn(r, 'Show licence review').click(); await tick(); expect(calls[2][1]).toEqual({ price: { amount: '12.50', currency: 'EUR', period: 'YEAR' }, assumeInactiveHoldSeats: true });
  });
  it('every state: LOADING, NOT_AVAILABLE, UNAUTHORISED_OR_REFUSED (server words), ERROR with a retry that calls again, malformed answer is an ERROR', async () => {
    let n = 0; const invoke = vi.fn(async () => { n++; if (n === 1) throw new Error('x'); if (n === 2) return { ok: false, code: 'NOT_ADMINISTRATOR', message: 'You need to be a Jira administrator.' }; if (n === 3) return { ok: true, data: {} }; if (n === 4) return { ok: true, data: { display: display(), accounts: { state: 'NOT_AVAILABLE' }, licence: { state: 'DISABLED' } } }; return { ok: true, data: { display: display(), accounts: { state: 'COMPLETE' }, licence: { state: 'COMPLETE' } } }; });
    const r = mount(invoke);
    btn(r, 'Show licence review').click(); await tick(); expect(state(r)).toBe('ERROR'); btn(r, 'Try again').click(); await tick(); expect(invoke).toHaveBeenCalledTimes(2); expect(state(r)).toBe('UNAUTHORISED_OR_REFUSED'); expect(r.textContent).toMatch(/Jira administrator/);
    btn(r, 'Show licence review').click(); await tick(); expect(state(r)).toBe('ERROR'); expect(r.textContent).toMatch(/could not be read/);
    btn(r, 'Show licence review').click(); await tick(); expect(state(r)).toBe('NOT_AVAILABLE');
    btn(r, 'Show licence review').click(); await tick(); expect(state(r)).toBe('READY');
  });
  it('downloads pass exactly the chosen format and the typed price; the status states the file is unsigned and the figures potential', async () => {
    const dl = vi.fn(); const calls: any[] = [];
    const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return p.format === 'CSV' ? { ok: true, data: { csv: 'a,b\r\n', filename: 'f' } } : { ok: true, data: { document: { z: 1 }, text: 't', filename: 'f' } }; }); const r = mount(invoke, dl);
    setv(r, '#ft-lr-amount', '3'); setv(r, '#ft-lr-cur', 'USD');
    btn(r, 'Download (CSV)').click(); await tick(); expect(calls[0]).toEqual(['ft_exportLicenceReview_v1', { format: 'CSV', price: { amount: '3', currency: 'USD', period: 'MONTH' } }]); expect(dl).toHaveBeenCalledWith('f.csv', 'a,b\r\n', 'text/csv');
    btn(r, 'Download (JSON)').click(); await tick(); expect(dl).toHaveBeenCalledWith('f.json', '{"z":1}', 'application/json'); expect(q(r, '[data-ft-lr-status]').textContent).toMatch(/unsigned.*potential and unverified/);
    invoke.mockResolvedValueOnce({ ok: false, code: 'NOTHING_TO_EXPORT', message: 'NOTHING_TO_EXPORT' } as never); dl.mockClear(); btn(r, 'Download (CSV)').click(); await tick(); expect(dl).not.toHaveBeenCalled(); expect(q(r, '[data-ft-lr-status]').textContent).toMatch(/NOTHING_TO_EXPORT/);
  });
});
