/**
 * Configuration comparison and health panel (R77 WS2; CFG-CMP, XP01/XP02/XP05/XP06, D09). READ-ONLY screen over ONE existing key: ft_compareExtendedDatasets_v1 (previous versus current stored capture of the
 * extended configuration datasets, plus the freshness of the current capture and the deterministic health rules). RENDER AND CALL ONLY: every title, state word, count and sentence is the server's (`display`,
 * `healthDisplay`); nothing is computed or claimed here. The only decision made here is which visible state to show, and it is a mapping of fields the server sent (status, comparison counts, freshness).
 * Nothing is requested until the administrator asks; there are no timers; the call writes nothing and reads nothing from Jira. Text is always set as text, never as HTML.
 *
 * Visible states (data-ft-state on the result area):
 *   IDLE, LOADING, DISABLED (flag off), LICENCE (subscription needed), UNAUTHORISED (not an administrator), ERROR (with retry),
 *   NOT_COMPARABLE (nothing could be compared: no capture, or none COMPLETE on both sides: never read as "no change"),
 *   STALE (a compared current capture is older than the server's limit), PARTIAL (some datasets compared, others not), READY (every requested dataset compared and fresh).
 * `data-ft-flags` lists every applicable condition (e.g. "STALE PARTIAL") when more than one applies; the state shown first is the most restrictive.
 */
import { BTN_PRIMARY, el, explain, stateOf, str, type GovInvoke } from './common';
import { renderReview } from '../components/ReviewPanel';

export type CmpState = 'IDLE' | 'LOADING' | 'DISABLED' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR' | 'NOT_COMPARABLE' | 'STALE' | 'PARTIAL' | 'READY';
const LEAD: Readonly<Record<CmpState, string>> = { IDLE: '', LOADING: 'Loading: ', DISABLED: 'Switched off: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', ERROR: 'Error: ', NOT_COMPARABLE: 'Not comparable: ', STALE: 'Out of date: ', PARTIAL: 'Partial: ', READY: '' };
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

export function mountConfigComparisonPanel(host: HTMLElement, invoke: GovInvoke): { run(): void } {
  host.setAttribute('data-ft-config-comparison-panel', '1');
  const root = el('section', { 'aria-labelledby': 'ft-cfgcmp-title', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-cfgcmp-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Configuration comparison and health'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'Read-only. Compares the previous and the current stored capture of the configuration datasets (workflows, schemes, screens, contexts) of this installation, and applies fixed health rules to what was read. Nothing is read from Jira now and nothing is changed. A dataset that was not read in full is shown as not comparable or unknown, never as unchanged, unused or healthy.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-cfgcmp-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', 'data-ft-cfgcmp-result': '1' });

  const setState = (state: CmpState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.removeAttribute('data-ft-flags'); out.replaceChildren(p);
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;' }, 'Try again'); b.addEventListener('click', () => { setState('LOADING', 'Reading the stored captures...'); retry(); }); out.appendChild(b); }
  };

  const run = (): void => {
    const again = (): void => { run(); };
    setState('LOADING', 'Reading the stored captures...'); status.textContent = '';
    void (async () => {
      let r: any;
      try { r = await invoke('ft_compareExtendedDatasets_v1', {}); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
      if (r && r.ok === false) {
        if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { setState('LICENCE', explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.')); return; }
        const s = stateOf(r);
        if (s === 'UNAUTHORISED') setState('UNAUTHORISED', explain(r, 'Jira administrator permission is required.'));
        else if (s === 'ERROR') setState('ERROR', explain(r, 'The request could not be completed.'), again);
        else setState('ERROR', explain(r, 'The request could not be completed.'), s === 'UNAVAILABLE' ? undefined : again);
        return;
      }
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null;
      if (!d) { setState('ERROR', 'The answer could not be read.', again); return; }
      if (d.status === 'DISABLED') { setState('DISABLED', 'configuration comparison is switched off for this installation (default). An administrator of the app can switch it on in the app settings. Nothing was compared and nothing is kept.'); return; }
      const cmp = d.comparison && typeof d.comparison === 'object' ? d.comparison : null;
      const main = renderReview(d.display);
      if (!cmp || !main) { setState('ERROR', 'The answer could not be read.', again); return; }
      const compared = num(cmp.compared), notComparable = num(cmp.notComparable);
      const stale = !!d.freshness && d.freshness.state === 'STALE';
      const flags: CmpState[] = [];
      if (compared === 0) flags.push('NOT_COMPARABLE'); if (stale) flags.push('STALE'); if (compared > 0 && notComparable > 0) flags.push('PARTIAL');
      const state: CmpState = flags[0] ?? 'READY';
      out.setAttribute('data-ft-state', state); if (flags.length > 1) out.setAttribute('data-ft-flags', flags.join(' ')); else out.removeAttribute('data-ft-flags');
      out.replaceChildren();
      const headline = state === 'NOT_COMPARABLE' ? (cmp.status === 'NO_DATA' ? 'Not comparable: no capture is stored yet. Collect the configuration datasets first; a comparison needs a previous and a current capture of each dataset.' : 'Not comparable: no dataset has a COMPLETE previous and current capture. This is not a statement that nothing changed.')
        : state === 'STALE' ? `Out of date: ${str(d.freshness && d.freshness.statement, 400)}` : state === 'PARTIAL' ? `Partial: ${compared} dataset(s) compared, ${notComparable} not comparable. The others are not reported as unchanged.` : 'Compared. "No change" applies to the compared datasets only.';
      out.appendChild(el('p', { role: 'status', 'data-ft-headline': '1', style: 'font-size:13px;font-weight:600;margin:4px 0;' }, headline));
      out.appendChild(main);
      const health = d.healthDisplay ? renderReview(d.healthDisplay) : null;
      if (health) out.appendChild(health);
      status.textContent = 'Shown below. A read of stored captures: not a certification, and not a statement about anything that was not read.';
    })();
  };

  const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-cfgcmp-run': '1' }, 'Compare previous and current capture'); go.addEventListener('click', run);
  root.append(go, status, out); host.appendChild(root);
  return { run };
}
