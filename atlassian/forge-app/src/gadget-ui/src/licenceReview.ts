/**
 * Licence and seat review panel of the administrator gadget (R77 FEAT-FIN). Render and wiring only: every title, state word, figure and disclosure is the server's (`display`); nothing is computed or claimed here and text is
 * always set as text. The price is typed by the administrator for ONE request: it is sent, never stored, never defaulted, and never kept by this panel after the request. Input is checked only to save a round trip; the server validates again.
 * States of the output area (data-ft-state): IDLE, LOADING, READY, NOT_AVAILABLE, UNAUTHORISED_OR_REFUSED, ERROR (with retry). Nothing is requested until the administrator asks; no timers.
 */
import { renderReview } from './components/ReviewPanel';

export type LrInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export interface LrDeps { readonly doc?: Document; readonly download?: (name: string, text: string, type: string) => void }
type State = 'IDLE' | 'LOADING' | 'READY' | 'NOT_AVAILABLE' | 'UNAUTHORISED_OR_REFUSED' | 'ERROR';
const LEAD: Readonly<Record<State, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', NOT_AVAILABLE: 'Not available: ', UNAUTHORISED_OR_REFUSED: 'Not available to you: ', ERROR: 'Error: ' };
const AMOUNT_RE = /^\d{1,7}(\.\d{1,2})?$/;
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 8px 4px 0;';
const say = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : (r.reasons && r.reasons[0]) || r.code))) || fallback).slice(0, 400);

export function mountLicenceReview(host: HTMLElement, invoke: LrInvoke, deps: LrDeps = {}): { root: HTMLElement } {
  const doc = deps.doc ?? document;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
  const btn = (text: string, on: () => void): HTMLButtonElement => { const b = el('button', { type: 'button', style: BTN }, text); b.addEventListener('click', on); return b; };

  const root = el('section', { id: 'ft-licence-review-mount', 'aria-labelledby': 'ft-lr-title', 'data-ft-licence-review': '1', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;' });
  root.appendChild(el('h3', { id: 'ft-lr-title', style: 'margin:0 0 4px 0;font-size:15px;' }, 'Licence and seat review'));
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;color:var(--ft-text-muted);' }, 'Read from the collections FirstTry has already stored. Nothing is collected or changed. Last-active dates are not read, so an active account may be unused. If you enter a price, the figure is only arithmetic on your price: potential and unverified, not a saving.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:4px 0;font-size:12px;', 'data-ft-lr-status': '1' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite' });

  const fs = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); fs.appendChild(el('legend', {}, 'Your price per seat (optional; used for this request only, never stored)'));
  const amountL = el('label', { for: 'ft-lr-amount', style: 'margin-right:4px;' }, 'Price per seat: '); const amount = el('input', { id: 'ft-lr-amount', type: 'text', inputmode: 'decimal', autocomplete: 'off', maxlength: '10', 'aria-describedby': 'ft-lr-amount-help' });
  const amountHelp = el('span', { id: 'ft-lr-amount-help', style: 'font-size:12px;margin-left:6px;' }, 'Digits with up to 2 decimals, e.g. 12.50. Leave empty for no cost figure.');
  const curL = el('label', { for: 'ft-lr-cur', style: 'margin-left:8px;' }, 'Currency (3 letters): '); const cur = el('input', { id: 'ft-lr-cur', type: 'text', autocomplete: 'off', maxlength: '3', size: '4' });
  const perL = el('label', { for: 'ft-lr-per', style: 'margin-left:8px;' }, 'Per: '); const per = el('select', { id: 'ft-lr-per' });
  per.appendChild(el('option', { value: 'MONTH' }, 'month')); per.appendChild(el('option', { value: 'YEAR' }, 'year'));
  const hold = el('input', { id: 'ft-lr-hold', type: 'checkbox' }); const holdL = el('label', { for: 'ft-lr-hold', style: 'display:block;margin-top:4px;' }, ' I assume deactivated Atlassian-type accounts still hold a paid seat (FirstTry cannot confirm this)');
  fs.append(amountL, amount, amountHelp, curL, cur, perL, per, holdL); holdL.prepend(hold);

  // XP09: compare two committed collections (before / after). The choices come from the server's answer; nothing is computed here.
  const cmp = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-lr-compare': '1' }); cmp.appendChild(el('legend', {}, 'Compare two collections (optional)'));
  cmp.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, 'Shows the change in active Atlassian-type accounts between two committed collections. Choose them after "Show licence review" has listed them. A change is shown only when both are complete. A currency figure needs your price and your assumption below.'));
  const bL = el('label', { for: 'ft-lr-before' }, 'Before: '); const before = el('select', { id: 'ft-lr-before' });
  const aL = el('label', { for: 'ft-lr-after', style: 'margin-left:8px;' }, 'After: '); const after = el('select', { id: 'ft-lr-after' });
  const hold2 = el('input', { id: 'ft-lr-hold2', type: 'checkbox' }); const hold2L = el('label', { for: 'ft-lr-hold2', style: 'display:block;margin-top:4px;' }, ' I assume each active Atlassian-type account holds one billed seat (FirstTry cannot confirm this)');
  cmp.append(bL, before, aL, after, hold2L); hold2L.prepend(hold2);
  const fill = (cs: unknown): void => {
    const list = Array.isArray(cs) ? cs.filter((c: any) => c && typeof c.runId === 'string' && typeof c.collectedAtUtc === 'string').slice(0, 50) : [];
    for (const sel of [before, after]) { const keep = (sel as HTMLSelectElement).value; sel.replaceChildren(el('option', { value: '' }, '(choose)')); for (const c of list as any[]) { const o = el('option', { value: c.runId }, `${c.collectedAtUtc} (${String(c.coverage)})`); sel.appendChild(o); } (sel as HTMLSelectElement).value = list.some((c: any) => c.runId === keep) ? keep : ''; }
  };
  fill([]);

  const setState = (state: State, text: string, retry?: () => void): void => {
    const p = el('p', { role: state === 'LOADING' ? 'status' : 'alert', 'data-ft-state': state, style: 'font-size:12px;margin:4px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p);
    if (retry && state === 'ERROR') out.appendChild(btn('Try again', () => { setState('LOADING', 'Loading...'); retry(); }));
  };
  const bad = (i: HTMLElement, t: string): void => { status.textContent = t; i.setAttribute('aria-invalid', 'true'); i.focus(); };
  /** Builds the request exactly as typed; returns null (after naming the problem) when the input cannot be valid. */
  const args = (): Record<string, unknown> | null => {
    for (const i of [amount, cur]) i.removeAttribute('aria-invalid');
    const a = amount.value.trim();
    if (a === '') { if (hold.checked) { bad(hold, 'The assumption about held seats needs a price. Enter a price or clear the box.'); return null; } return {}; }
    if (!AMOUNT_RE.test(a) || Number(a) <= 0) { bad(amount, 'Enter the price as digits with up to 2 decimals, greater than 0, for example 12.50.'); return null; }
    const c = cur.value.trim().toUpperCase(); if (!/^[A-Z]{3}$/.test(c)) { bad(cur, 'Enter a 3-letter currency code, for example EUR.'); return null; }
    return { price: { amount: a, currency: c, period: per.value }, ...(hold.checked ? { assumeInactiveHoldSeats: true } : {}) };
  };
  /** Adds the comparison exactly as chosen; returns null (after naming the problem) when it cannot be valid. */
  const withCompare = (a: Record<string, unknown>): Record<string, unknown> | null => {
    for (const i of [before, after]) i.removeAttribute('aria-invalid');
    const b = (before as HTMLSelectElement).value, f = (after as HTMLSelectElement).value;
    if (b === '' || f === '') { bad(b === '' ? before : after, 'Choose both collections. They are listed after "Show licence review".'); return null; }
    if (b === f) { bad(after, 'Choose two different collections.'); return null; }
    if (hold2.checked && a.price === undefined) { bad(hold2, 'The seat assumption needs a price. Enter a price or clear the box.'); return null; }
    return { ...a, compare: { beforeRunId: b, afterRunId: f }, ...(hold2.checked ? { assumeActiveHoldSeats: true } : {}) };
  };
  const show = (compareMode = false): void => {
    let a = args(); if (a === null) return;
    if (compareMode) { a = withCompare(a); if (a === null) return; }
    cmp.setAttribute('data-ft-lr-armed', compareMode ? '1' : '0');   // a download repeats the last shown view, comparison included
    const again = () => { show(compareMode); };
    setState('LOADING', 'Reading the stored collections...');
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getLicenceReview_v1', a); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
      if (r && r.ok === false) { if (r.retryable === true || r.status === 'ERROR') setState('ERROR', say(r, 'The request could not be completed.'), again); else setState('UNAUTHORISED_OR_REFUSED', say(r, 'The request was refused.')); return; }
      const node = r && r.ok && r.data ? renderReview(r.data.display) : null;
      if (!node) { setState('ERROR', 'The answer could not be read.', again); return; }
      const na = r.data.accounts && r.data.accounts.state === 'NOT_AVAILABLE' && r.data.licence && !['COMPLETE', 'PARTIAL'].includes(String(r.data.licence.state));
      out.setAttribute('data-ft-state', na ? 'NOT_AVAILABLE' : 'READY'); out.replaceChildren(node); fill(r.data.collections);
      status.textContent = na ? 'Nothing is stored yet to review. See the reasons below.' : 'Shown below. It is a read of stored collections, not a certification and not a verified saving.';
    })();
  };
  const download = (text: string, name: string, type: string): void => { if (deps.download) deps.download(name, text, type); else { const url = URL.createObjectURL(new Blob([text], { type })); const a = el('a', { href: url, download: name }); doc.body.appendChild(a); a.click(); doc.body.removeChild(a); URL.revokeObjectURL(url); } };
  const doExport = (format: 'JSON' | 'CSV'): void => { void (async () => {
    let a = args(); if (a === null) return;
    if (cmp.getAttribute('data-ft-lr-armed') === '1') { a = withCompare(a); if (a === null) return; }
    let r: any; try { r = await invoke('ft_exportLicenceReview_v1', { format, ...a }); } catch { status.textContent = 'The download could not be prepared.'; return; }
    const okJson = r && r.ok && r.data && r.data.document && typeof r.data.text === 'string', okCsv = r && r.ok && r.data && typeof r.data.csv === 'string';
    if (!(format === 'JSON' ? okJson : okCsv)) { status.textContent = say(r, 'The download could not be prepared.'); return; }
    if (format === 'JSON') download(JSON.stringify(r.data.document), `${String(r.data.filename)}.json`, 'application/json'); else download(String(r.data.csv), `${String(r.data.filename)}.csv`, 'text/csv');
    status.textContent = 'Downloaded. The file is unsigned: its content hash only helps detect accidental change and does not show who produced it. Figures are potential and unverified.';
  })(); };
  root.append(fs, cmp, btn('Show licence review', () => show(false)), btn('Compare the two collections', () => show(true)), btn('Download (JSON)', () => doExport('JSON')), btn('Download (CSV)', () => doExport('CSV')), status, out);
  host.appendChild(root);
  return { root };
}
