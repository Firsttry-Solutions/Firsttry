// @vitest-environment jsdom
/** R68 batch: the review toolbar is render-only and accessible: labelled controls, built-in and saved views, handlers receive exactly what the user chose, malformed models render nothing, text is never markup. */
import { describe, it, expect, vi } from 'vitest';
import { renderReviewToolbar } from '../../../../src/gadget-ui/src/components/ReviewToolbar';

const model = { seq: 3, builtIn: [{ name: 'Overview', reviews: [{ id: 'health', key: 'ft_getHealthQueue_v1', title: 'Health work queue' }] }], saved: [{ name: '<img src=x onerror=alert(1)>', reviews: [{ id: 'drift', key: 'ft_getDriftMonitor_v1', title: 'Change' }] }], catalogue: [{ id: 'health', title: 'Health work queue' }, { id: 'drift', title: 'Change between collections' }] };
const handlers = () => ({ onShow: vi.fn(), onSave: vi.fn(), onDownloadSnapshot: vi.fn(), onDownloadReport: vi.fn(), onCompareFile: vi.fn(), onPlan: vi.fn(), onProject: vi.fn(), onSupport: vi.fn(), onReport: vi.fn(), onSearch: vi.fn(), onDocumentation: vi.fn() });
describe('review toolbar', () => {
  it('labels every control, offers built-in and saved views, and passes the chosen view, name, checked reviews and version to the handlers', () => {
    const h = handlers(); const t = renderReviewToolbar(model, h)!; document.body.appendChild(t.root);
    expect(t.root.tagName).toBe('FIELDSET'); expect(t.root.querySelector('legend')!.textContent).toBe('Administrator reviews');
    expect(t.root.querySelector('label[for="ft-rt-view"]')).not.toBeNull(); expect(t.root.querySelector('label[for="ft-rt-name"]')).not.toBeNull(); expect(t.root.querySelector('label[for="ft-rt-file"]')).not.toBeNull();
    const opts = [...t.root.querySelectorAll('#ft-rt-view option')].map((o) => o.textContent); expect(opts).toEqual(['Overview', '<img src=x onerror=alert(1)> (saved)']); expect(t.root.querySelector('img')).toBeNull();
    const select = t.root.querySelector('select')!; select.value = '1';
    (t.root.querySelectorAll('button')[0] as HTMLButtonElement).click(); expect(h.onShow).toHaveBeenCalledWith(model.saved[0]);
    (t.root.querySelector('#ft-rt-name') as HTMLInputElement).value = '  Weekly  '; (t.root.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
    const save = [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Save view') as HTMLButtonElement; save.click(); expect(h.onSave).toHaveBeenCalledWith('Weekly', ['drift'], 3);
    [...t.root.querySelectorAll('button')].find((b) => /inventory file/.test(b.textContent!))!.dispatchEvent(new Event('click')); expect(h.onDownloadSnapshot).toHaveBeenCalledTimes(1);
    [...t.root.querySelectorAll('button')].find((b) => /before\/after/.test(b.textContent!))!.dispatchEvent(new Event('click')); expect(h.onDownloadReport).toHaveBeenCalledTimes(1);
    (t.root.querySelector('#ft-rt-pkind') as HTMLSelectElement).value = 'FIELD'; (t.root.querySelector('#ft-rt-pname') as HTMLInputElement).value = ' Team '; (t.root.querySelector('#ft-rt-pact') as HTMLSelectElement).value = 'REMOVE';
    [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Show plan')!.dispatchEvent(new Event('click')); expect(h.onPlan).toHaveBeenCalledWith('FIELD', 'Team', 'REMOVE'); expect(t.root.textContent).toMatch(/dry run, nothing is changed/);
    // project picker: labelled, validated before any call, keyboard (Enter) and text download
    const pk = t.root.querySelector('#ft-rt-pkey') as HTMLInputElement; expect(t.root.querySelector('label[for="ft-rt-pkey"]')).toBeTruthy(); expect(pk.getAttribute('aria-describedby')).toBe('ft-rt-pkey-help');
    pk.value = '1x'; pk.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); expect(h.onProject).not.toHaveBeenCalled(); expect(pk.getAttribute('aria-invalid')).toBe('true'); expect(t.status.textContent).toMatch(/starts with a letter/);
    pk.value = ' abc '; pk.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); expect(h.onProject).toHaveBeenLastCalledWith('abc', false); expect(pk.hasAttribute('aria-invalid')).toBe(false);
    [...t.root.querySelectorAll('button')].find((b) => /Download project review/.test(b.textContent!))!.dispatchEvent(new Event('click')); expect(h.onProject).toHaveBeenLastCalledWith('abc', true);
    [...t.root.querySelectorAll('button')].find((b) => /Download support details/.test(b.textContent!))!.dispatchEvent(new Event('click')); expect(h.onSupport).toHaveBeenCalledTimes(1);
    const sq = t.root.querySelector('#ft-rt-search') as HTMLInputElement; expect(t.root.querySelector('label[for="ft-rt-search"]')).toBeTruthy();
    sq.value = 'a'; sq.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); expect(h.onSearch).not.toHaveBeenCalled(); expect(sq.getAttribute('aria-invalid')).toBe('true');
    sq.value = ' Team '; [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Search')!.dispatchEvent(new Event('click')); expect(h.onSearch).toHaveBeenLastCalledWith('Team'); expect(sq.hasAttribute('aria-invalid')).toBe(false);
    [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Download configuration documentation (JSON)')!.dispatchEvent(new Event('click')); expect(h.onDocumentation).toHaveBeenLastCalledWith(true);
    [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Download configuration documentation (text)')!.dispatchEvent(new Event('click')); expect(h.onDocumentation).toHaveBeenLastCalledWith(false);
    const rk = t.root.querySelector('#ft-rt-rkeys') as HTMLInputElement; expect(t.root.querySelector('label[for="ft-rt-rkeys"]')).toBeTruthy();
    rk.value = 'ABC, DEF'; [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Download review report (JSON)')!.dispatchEvent(new Event('click')); expect(h.onReport).toHaveBeenLastCalledWith(true, ['ABC', 'DEF']);
    rk.value = '9x'; [...t.root.querySelectorAll('button')].find((b) => b.textContent === 'Download review report (text)')!.dispatchEvent(new Event('click')); expect(h.onReport).toHaveBeenCalledTimes(1); expect(rk.getAttribute('aria-invalid')).toBe('true');
    for (const b of t.root.querySelectorAll('button')) expect((b as HTMLButtonElement).type).toBe('button');
    expect(t.status.getAttribute('role')).toBe('status'); expect(t.status.getAttribute('aria-live')).toBe('polite');
  });
  it('malformed or hostile models render nothing', () => {
    for (const bad of [null, {}, { ...model, builtIn: [] }, { ...model, saved: [{ name: 1, reviews: [] }] }, { ...model, catalogue: [{ id: 1 }] }, { ...model, seq: 'x' }, { ...model, builtIn: [{ name: 'a', reviews: [{ id: 'x', key: 1, title: 't' }] }] }]) expect(renderReviewToolbar(bad, handlers())).toBeNull();
  });
});
