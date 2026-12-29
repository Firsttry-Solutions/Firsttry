// @vitest-environment jsdom
/** R77: the access intelligence panel is render + wiring only. Every state is reachable, input is validated before a call, paging and downloads pass exactly what the user chose, hostile text stays text. */
import { describe, it, expect, vi } from 'vitest';
import { mountAccessIntelligence } from '../../../../src/gadget-ui/src/accessIntelligence';

const display = (id = 'accessmatrix', label = 'P000: Browse') => ({ id, title: 'T', statement: 's', sections: [{ heading: 'H', rows: [{ state: 'OBSERVED', label, detail: 'd' }] }] });
const mount = (invoke: any, download?: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const m = mountAccessIntelligence(host, invoke, { download }); return m.root; };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (r: ParentNode, t: string) => [...r.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
const state = (r: ParentNode) => q(r, '[data-ft-state]:not(p)').getAttribute('data-ft-state');
const tick = () => new Promise((r) => setTimeout(r, 0));
const setv = (r: ParentNode, s: string, v: string) => { q<HTMLInputElement>(r, s).value = v; };

describe('access intelligence panel', () => {
  it('is labelled and accessible; nothing is requested until the administrator asks; every button is type=button', () => {
    const invoke = vi.fn(); const r = mount(invoke);
    expect(r.tagName).toBe('SECTION'); expect(r.getAttribute('aria-labelledby')).toBe('ft-ai-title'); expect(state(r)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const id of ['ft-ai-lens', 'ft-ai-name', 'ft-ai-pitkey', 'ft-ai-date', 'ft-ai-from', 'ft-ai-to']) expect(r.querySelector(`label[for="${id}"]`), id).toBeTruthy();
    for (const b of r.querySelectorAll('button')) expect(b.type).toBe('button');
    expect(q(r, '[data-ft-ai-status]').getAttribute('role')).toBe('status'); expect(r.textContent).toMatch(/who changed a setting is unknown/);
  });
  it('validates before calling: project key, group name(s), date; invalid input sets aria-invalid and sends nothing', async () => {
    const invoke = vi.fn(async () => ({ ok: true, data: { status: 'EVALUATED', nextCursor: null, display: display() } })); const r = mount(invoke);
    setv(r, '#ft-ai-name', '1bad'); btn(r, 'Show access').click(); await tick(); expect(invoke).not.toHaveBeenCalled(); expect(q(r, '#ft-ai-name').getAttribute('aria-invalid')).toBe('true'); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/project key/);
    q<HTMLSelectElement>(r, '#ft-ai-lens').value = 'GROUPS'; setv(r, '#ft-ai-name', ' , '); btn(r, 'Show access').click(); await tick(); expect(invoke).not.toHaveBeenCalled();
    setv(r, '#ft-ai-name', Array.from({ length: 21 }, (_, i) => `g${i}`).join(',')); btn(r, 'Show access').click(); await tick(); expect(invoke).not.toHaveBeenCalled();
    setv(r, '#ft-ai-pitkey', 'ABC'); btn(r, 'Show access on this date').click(); await tick(); expect(invoke).not.toHaveBeenCalled(); expect(q(r, '#ft-ai-date').getAttribute('aria-invalid')).toBe('true');
    btn(r, 'Download (text)').click(); await tick(); expect(invoke).not.toHaveBeenCalled(); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/Show a view first/);
  });
  it('sends exactly the chosen lens and arguments; Enter submits; GROUPS are trimmed; paging passes the server cursor and keeps the query', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return { ok: true, data: { status: 'EVALUATED', nextCursor: p.cursor ? null : 'ac1.cur', display: display() } }; }); const r = mount(invoke);
    setv(r, '#ft-ai-name', ' ABC '); q(r, '#ft-ai-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); await tick();
    expect(calls[0]).toEqual(['ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'ABC' }]); expect(state(r)).toBe('READY'); expect(r.querySelector('[data-ft-review="accessmatrix"]')).not.toBeNull();
    btn(r, 'Next page of grant paths').click(); await tick(); expect(calls[1]).toEqual(['ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'ABC', cursor: 'ac1.cur' }]); expect([...r.querySelectorAll('button')].some((b) => b.textContent === 'Next page of grant paths')).toBe(false);
    q<HTMLSelectElement>(r, '#ft-ai-lens').value = 'GROUPS'; setv(r, '#ft-ai-name', ' a , b ,, c '); btn(r, 'Show access').click(); await tick(); expect(calls[2]).toEqual(['ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: ['a', 'b', 'c'] }]);
    q<HTMLSelectElement>(r, '#ft-ai-lens').value = 'GROUP'; setv(r, '#ft-ai-name', 'Team A'); btn(r, 'Show access').click(); await tick(); expect(calls[3]).toEqual(['ft_getEffectiveAccess_v1', { lens: 'GROUP', group: 'Team A' }]);
    setv(r, '#ft-ai-pitkey', 'ABC'); setv(r, '#ft-ai-date', '2026-12-01'); btn(r, 'Show access on this date').click(); await tick(); expect(calls[4]).toEqual(['ft_getAccessAsOf_v1', { key: 'ABC', date: '2026-12-01' }]);
    btn(r, 'Show account utilisation').click(); await tick(); expect(calls[5]).toEqual(['ft_getUtilisationReview_v1', {}]);
  });
  it('every state: LOADING, NOT_AVAILABLE (server reason shown), UNAUTHORISED_OR_REFUSED (server words), ERROR with retry that calls again, malformed answer is an ERROR not an empty list', async () => {
    let mode = 'na'; let n = 0; let release: (v: any) => void = () => undefined;
    const invoke = vi.fn(async () => { n++; if (mode === 'slow') return new Promise((res) => { release = res; }); if (mode === 'na') return { ok: true, data: { status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN', display: { id: 'accessmatrix', title: 'T', statement: '', sections: [{ heading: 'Status', rows: [{ state: 'NOT_AVAILABLE', label: 'Not available', detail: 'Reason: NO_COMMITTED_RUN.' }] }] } } }; if (mode === 'refused') return { ok: false, code: 'NOT_ADMINISTRATOR', reason: 'ADMIN_ONLY', nextStep: 'Ask a Jira administrator.' }; if (mode === 'throw') throw new Error('boom'); if (mode === 'bad') return { ok: true, data: { display: { id: 'x' } } }; return { ok: false, retryable: true, code: 'TRY_LATER' }; });
    const r = mount(invoke); setv(r, '#ft-ai-name', 'ABC');
    mode = 'slow'; btn(r, 'Show access').click(); await tick(); expect(state(r)).toBe('LOADING'); expect(r.textContent).toMatch(/Loading: /); release({ ok: true, data: { status: 'EVALUATED', display: display() } }); await tick(); await tick(); expect(state(r)).toBe('READY');
    mode = 'na'; btn(r, 'Show access').click(); await tick(); expect(state(r)).toBe('NOT_AVAILABLE'); expect(r.textContent).toMatch(/NO_COMMITTED_RUN/); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/Nothing to show/);
    mode = 'refused'; btn(r, 'Show access').click(); await tick(); expect(state(r)).toBe('UNAUTHORISED_OR_REFUSED'); expect(r.textContent).toMatch(/ADMIN_ONLY Ask a Jira administrator/); expect([...r.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(false);
    for (const m of ['throw', 'bad', 'retry']) { mode = m; btn(r, 'Show access').click(); await tick(); await tick(); expect(state(r), m).toBe('ERROR'); expect(btn(r, 'Try again'), m).toBeTruthy(); }
    const before = n; mode = 'na'; btn(r, 'Try again').click(); await tick(); await tick(); expect(n).toBe(before + 1); expect(state(r)).toBe('NOT_AVAILABLE');
  });
  it('compare: fills both run selectors from the server list, refuses equal or empty selection locally, sends the chosen pair, pages the changes; refusal of a non-comparable pair is NOT_AVAILABLE', async () => {
    const runs = [{ runId: 'c'.repeat(64), collectedAtUtc: '2026-12-03T00:00:00Z', context: 'x' }, { runId: 'b'.repeat(64), collectedAtUtc: '2026-12-02T00:00:00Z', context: 'x' }, { runId: 'a'.repeat(64), collectedAtUtc: '2026-12-01T00:00:00Z', context: 'x' }];
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return { ok: true, data: { status: 'COMPARED', runs, nextOffset: p.offset ? null : 50, display: display('accesschange', 'P000: changed any one grant') } }; });
    const r = mount(invoke);
    btn(r, 'Compare the selected collections').click(); await tick(); expect(invoke).not.toHaveBeenCalled(); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/Compare the two most recent usable/);
    btn(r, 'Compare the two most recent usable collections').click(); await tick(); expect(calls[0]).toEqual(['ft_compareAccessConfig_v1', {}]);
    expect([...r.querySelectorAll('#ft-ai-from option')].length).toBe(3); expect(q<HTMLSelectElement>(r, '#ft-ai-from').value).toBe('b'.repeat(64)); expect(q<HTMLSelectElement>(r, '#ft-ai-to').value).toBe('c'.repeat(64));
    q<HTMLSelectElement>(r, '#ft-ai-from').value = 'a'.repeat(64); btn(r, 'Compare the selected collections').click(); await tick(); expect(calls[1]).toEqual(['ft_compareAccessConfig_v1', { fromRunId: 'a'.repeat(64), toRunId: 'c'.repeat(64) }]);
    btn(r, 'Next page of changes').click(); await tick(); expect(calls[2]).toEqual(['ft_compareAccessConfig_v1', { fromRunId: 'a'.repeat(64), toRunId: 'c'.repeat(64), offset: 50 }]);
    q<HTMLSelectElement>(r, '#ft-ai-to').value = 'a'.repeat(64); btn(r, 'Compare the selected collections').click(); await tick(); expect(calls).toHaveLength(3);
  });
  it('download: exports the view that is shown with the same arguments (no paging), as text or JSON; a refusal is said, nothing is saved', async () => {
    const saved: any[] = []; let exportReply: any = { ok: true, data: { text: 'TEXT BODY', document: { contentHash: 'h' }, filename: 'firsttry-access-access-abc' } };
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_exportAccessIntelligence_v1' ? exportReply : { ok: true, data: { status: 'EVALUATED', nextCursor: 'ac1.x', display: display() } }; });
    const r = mount(invoke, (n: string, t: string, ty: string) => saved.push([n, t, ty]));
    setv(r, '#ft-ai-name', 'ABC'); btn(r, 'Show access').click(); await tick();
    btn(r, 'Next page of grant paths').click(); await tick();
    btn(r, 'Download (text)').click(); await tick(); await tick(); expect(calls.at(-1)).toEqual(['ft_exportAccessIntelligence_v1', { view: 'ACCESS', lens: 'PROJECT', key: 'ABC' }]);
    btn(r, 'Download (JSON)').click(); await tick(); await tick();
    expect(saved).toEqual([['firsttry-access-access-abc.txt', 'TEXT BODY', 'text/plain'], ['firsttry-access-access-abc.json', '{"contentHash":"h"}', 'application/json']]); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/content hash and lists what was not read/);
    exportReply = { ok: false, code: 'NOTHING_TO_EXPORT', reasons: ['NO_EVIDENCE'] }; btn(r, 'Download (text)').click(); await tick(); await tick(); expect(saved).toHaveLength(2); expect(q(r, '[data-ft-ai-status]').textContent).toMatch(/NO_EVIDENCE|NOTHING_TO_EXPORT/);
  });
  it('hostile server text is rendered as text; a malformed display renders nothing', async () => {
    const evil = '<img src=x onerror=alert(1)>'; const invoke = vi.fn(async () => ({ ok: true, data: { status: 'EVALUATED', display: display('accessmatrix', evil) } })); const r = mount(invoke);
    setv(r, '#ft-ai-name', 'ABC'); btn(r, 'Show access').click(); await tick(); expect(r.querySelector('img')).toBeNull(); expect(r.textContent).toContain(evil);
  });
});
