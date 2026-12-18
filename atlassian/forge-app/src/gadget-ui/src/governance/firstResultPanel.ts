/**
 * FirstResult checklist panel (R77 time to first value). RENDER AND CALL ONLY over ft_getFirstResultChecklist_v1 (stored state, no request to the site, free) and, for the first collection step,
 * ft_startCollectionJob_v1 (the same call the Getting started list makes). Every step title, state word and sentence is the server's; text is always set as text. Each step shows HOW it is known:
 * "from stored state" or "your step" (a step the product cannot see and so never marks done). Accessibility: a labelled region, an ordered list, a state word plus a symbol on every step (never colour
 * alone), aria-current on the current step, a polite status line, native buttons reachable by keyboard. No timers; loads once on mount and again only when the administrator presses Refresh.
 *
 * Visible states (data-ft-state of the result area): LOADING, READY, UNAUTHORISED, ERROR (with retry).
 */
import { BTN, BTN_PRIMARY, el, explain, stateOf, type GovInvoke } from './common';

export type OnbState = 'LOADING' | 'READY' | 'UNAUTHORISED' | 'ERROR';
const WORD: Readonly<Record<string, { text: string; symbol: string }>> = {
  DONE: { text: 'Done', symbol: '✓' }, NEXT: { text: 'Next', symbol: '▶' }, IN_PROGRESS: { text: 'In progress', symbol: '…' }, BLOCKED: { text: 'Blocked', symbol: '✕' }, LATER: { text: 'Later', symbol: '–' }, YOUR_STEP: { text: 'Your step', symbol: '☐' },
};
const BASIS: Readonly<Record<string, string>> = { OBSERVED: 'from stored state', YOUR_STEP: 'your step: FirstTry has not seen this' };
const ACTION_LABEL: Readonly<Record<string, string>> = { START_COLLECTION: 'Start the first full collection', SHOW_REVIEWS: 'Where to find the reviews', EXPORT_EVIDENCE: 'Where to download the file' };
const POINTER: Readonly<Record<string, string>> = { SHOW_REVIEWS: 'Use "Show administrator reviews" in the Getting started list on this page.', EXPORT_EVIDENCE: 'Use "Download evidence pack" in the Getting started list on this page.' };
const isStep = (s: unknown): s is { id: string; state: string; basis: string; title: string; why: string; detail: string; limit: string; action: string | null } =>
  !!s && typeof s === 'object' && ['id', 'state', 'basis', 'title', 'why', 'detail', 'limit'].every((k) => typeof (s as Record<string, unknown>)[k] === 'string') && (s as { state: string }).state in WORD && (s as { basis: string }).basis in BASIS
  && ((s as { action: unknown }).action === null || (typeof (s as { action: unknown }).action === 'string' && (s as { action: string }).action in ACTION_LABEL));

export function mountFirstResultPanel(host: HTMLElement, invoke: GovInvoke): { root: HTMLElement; load(): Promise<void> } {
  host.setAttribute('data-ft-first-result-panel', '1');
  const root = el('section', { id: 'ft-first-result-panel', 'aria-labelledby': 'ft-onb-title', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-onb-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'First steps: from install to a first checked result'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-onb-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const out = el('div', { 'data-ft-state': 'LOADING', id: 'ft-onb-result' });
  const refresh = el('button', { type: 'button', style: BTN, 'data-ft-onb-refresh': '1' }, 'Refresh progress');
  root.append(out, status, refresh); host.appendChild(root);

  const show = (state: OnbState, text: string): void => { out.setAttribute('data-ft-state', state); out.replaceChildren(el('p', { role: state === 'LOADING' ? 'status' : 'alert', 'data-ft-state': state, style: 'font-size:12px;margin:6px 0;' }, text)); };
  const startCollection = async (btn: HTMLButtonElement): Promise<void> => {
    btn.disabled = true; const id = `onb-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    try {
      for (let n = 0; n < 40; n++) {
        const r = await invoke('ft_startCollectionJob_v1', { clientRequestId: id, collectionKind: 'FULL' });
        if (!(r && r.ok && r.data)) { status.textContent = explain(r, 'The collection could not be started.'); btn.disabled = false; return; }
        if (r.data.continuation === 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID') { status.textContent = 'Collecting... this continues by itself while this page stays open.'; continue; }
        break;
      }
    } catch { status.textContent = 'The collection could not be started.'; btn.disabled = false; return; }
    btn.disabled = false; await load();
  };
  const render = (d: any): boolean => {
    if (!d || typeof d !== 'object' || !Array.isArray(d.steps) || d.steps.length === 0 || !d.steps.every(isStep) || typeof d.statement !== 'string' || !Array.isArray(d.limits)) return false;
    const ol = el('ol', { style: 'margin:0 0 8px 18px;padding:0;' });
    for (const s of d.steps as Array<ReturnType<typeof Object>> as any[]) {
      const li = el('li', { 'data-ft-step': s.id, 'data-ft-state': s.state, 'data-ft-basis': s.basis, style: 'margin:0 0 8px 0;' }); if (s.id === d.currentStep) li.setAttribute('aria-current', 'step');
      const w = WORD[s.state];
      li.appendChild(el('strong', {}, `${w.symbol} ${w.text}: ${s.title}`)); li.appendChild(el('span', { style: 'font-size:11px;margin-left:6px;' }, `(${BASIS[s.basis]})`));
      li.appendChild(el('div', { style: 'font-size:12px;' }, s.why)); li.appendChild(el('div', { style: 'font-size:12px;' }, s.detail)); li.appendChild(el('div', { style: 'font-size:12px;color:var(--ft-text-muted);' }, `Limit: ${s.limit}`));
      if (s.action === 'START_COLLECTION' && s.state === 'NEXT') { const b = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-onb-start': '1' }, ACTION_LABEL.START_COLLECTION); b.addEventListener('click', () => { void startCollection(b); }); li.appendChild(b); }
      else if (s.action && POINTER[s.action]) li.appendChild(el('div', { style: 'font-size:12px;', 'data-ft-onb-pointer': s.action }, POINTER[s.action]));
      ol.appendChild(li);
    }
    const lim = el('ul', { style: 'margin:0 0 4px 18px;padding:0;font-size:12px;' }); for (const t of d.limits as unknown[]) if (typeof t === 'string') lim.appendChild(el('li', {}, t));
    out.setAttribute('data-ft-state', 'READY'); out.replaceChildren(ol, el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, `${(d.observedDone as number) ?? 0} of ${(d.observedTotal as number) ?? 0} steps that FirstTry can see are done.`), el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, d.statement), lim);
    return true;
  };
  async function load(): Promise<void> {
    show('LOADING', 'Loading: reading your saved state...'); status.textContent = '';
    let r: any;
    try { r = await invoke('ft_getFirstResultChecklist_v1', {}); } catch { show('ERROR', 'Error: the progress could not be read. Press Refresh progress to try again.'); return; }
    if (r && r.ok === true) { let drawn = false; try { drawn = render(r.data); } catch { drawn = false; } if (drawn) return; }
    if (r && r.ok === false) { if (stateOf(r) === 'UNAUTHORISED') show('UNAUTHORISED', `Not available to you: ${explain(r, 'Jira administrator permission is required.')}`); else show('ERROR', `Error: ${explain(r, 'The progress could not be read.')} Press Refresh progress to try again.`); return; }
    show('ERROR', 'Error: the answer could not be read. Press Refresh progress to try again.');
  }
  refresh.addEventListener('click', () => { void load(); });
  const first = load();
  return { root, load: () => first.then(() => undefined) };
}
