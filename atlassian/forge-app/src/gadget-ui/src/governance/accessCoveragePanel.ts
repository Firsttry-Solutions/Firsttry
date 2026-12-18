/**
 * Effective-access coverage panel (R77 XP07 / F03 / F06 / G17). RENDER AND CALL ONLY over two existing-module keys: ft_getAccessCoverage_v1 (read) and ft_exportAccessIntelligence_v1 {view:'COVERAGE'} (download).
 * It states which layers of "who can reach what" were evaluated, partly read, not collected or not read, and whether the retained collections can be compared. Every title, state word and sentence is the server's
 * `display`; nothing is computed or claimed here, and text is always set as text. Nothing is requested until the administrator asks; no timers. Reads need no write and nothing in Jira is changed.
 *
 * Visible states of the result area (data-ft-state): IDLE, LOADING, PARTIAL (some layer is not fully evaluated: the usual answer, and never worded as "no access"), READY (every layer evaluated),
 * NOT_AVAILABLE (no stored collection), LICENCE, UNAUTHORISED, ERROR (with retry). A state is always a word on screen, never colour alone.
 */
import { BTN, BTN_PRIMARY, el, explain, stateOf, type GovInvoke } from './common';
import { renderReview } from '../components/ReviewPanel';

export type CovState = 'IDLE' | 'LOADING' | 'READY' | 'PARTIAL' | 'NOT_AVAILABLE' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
const LEAD: Readonly<Record<CovState, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', PARTIAL: 'Partial: ', NOT_AVAILABLE: 'Not available: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', ERROR: 'Error: ' };
export interface CovDeps { readonly doc?: Document; readonly download?: (name: string, text: string, type: string) => void }

export function mountAccessCoveragePanel(host: HTMLElement, invoke: GovInvoke, deps: CovDeps = {}): { root: HTMLElement; load(): void } {
  host.setAttribute('data-ft-access-coverage-panel', '1');
  const root = el('section', { id: 'ft-access-coverage-panel', 'aria-labelledby': 'ft-cov-title', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-cov-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Effective-access coverage and history'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'Shows what FirstTry has and has not read about who can reach your projects, and whether the stored collections can be compared. Evaluated, partly read, not collected, not permitted, not read and unreadable are different states; none of them means that nobody has access. Group membership, nested groups, issue-level security, app permissions and the access of one person are not read. It is a read of stored collections, not a certification. Nothing is collected from Jira and nothing in Jira is changed.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-cov-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', 'data-ft-cov-result': '1' });
  const actions = el('div', { 'data-ft-cov-actions': '1' });

  const setState = (state: CovState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p); actions.replaceChildren();
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', () => { setState('LOADING', 'Reading the stored collections...'); retry(); }); out.appendChild(b); }
  };
  const download = (name: string, text: string): void => {
    if (deps.download) { deps.download(name, text, 'application/json'); return; }
    const d = deps.doc ?? document; const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = d.createElement('a'); a.setAttribute('href', url); a.setAttribute('download', name); d.body.appendChild(a); a.click(); d.body.removeChild(a); URL.revokeObjectURL(url);
  };
  const exportDoc = (): void => {
    status.textContent = 'Preparing the coverage document...';
    void (async () => {
      let r: any; try { r = await invoke('ft_exportAccessIntelligence_v1', { view: 'COVERAGE' }); } catch { status.textContent = 'The coverage document could not be prepared.'; return; }
      const d = r && r.ok === true && r.data && r.data.document && typeof r.data.filename === 'string' ? r.data : null;
      if (!d) { status.textContent = r && r.code === 'NOTHING_TO_EXPORT' ? 'There is nothing to export: no stored collection holds the permission datasets.' : explain(r, 'The coverage document could not be prepared.'); return; }
      const name = `${String(d.filename).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}.json`;
      download(name, JSON.stringify(d.document)); status.textContent = `Downloaded ${name}. It carries a content hash and the list of what was not read. It is not a certification or a backup.`;
    })();
  };

  const load = (offset = 0): void => {
    const again = (): void => { load(offset); };
    setState('LOADING', 'Reading the stored collections...'); status.textContent = '';
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getAccessCoverage_v1', offset > 0 ? { offset } : {}); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
      if (r && r.ok === false) {
        if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { setState('LICENCE', explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.')); return; }
        if (stateOf(r) === 'UNAUTHORISED') setState('UNAUTHORISED', explain(r, 'Jira administrator permission is required.'));
        else setState('ERROR', explain(r, 'The request could not be completed.'), again);
        return;
      }
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null;
      const node = d ? renderReview(d.display) : null;
      if (!d || !node || (d.status !== 'OK' && d.status !== 'NOT_AVAILABLE')) { setState('ERROR', 'The answer could not be read.', again); return; }
      // The word on screen follows the server's overall coverage; anything but COMPLETE is PARTIAL, so an unknown shape can never read as complete.
      const st: CovState = d.status === 'NOT_AVAILABLE' ? 'NOT_AVAILABLE' : d.overall === 'COMPLETE' && d.fullCoverage === true ? 'READY' : 'PARTIAL';
      out.setAttribute('data-ft-state', st); out.replaceChildren(node); actions.replaceChildren();
      status.textContent = st === 'NOT_AVAILABLE' ? 'No stored collection holds the permission datasets. Run a full collection first; nothing here says that nobody has access.' : st === 'PARTIAL' ? 'Shown below. Some layers were not evaluated completely: effective access is not fully known.' : 'Shown below. A read of stored collections: not a certification.';
      if (d.status === 'OK') { const dl = el('button', { type: 'button', style: BTN, 'data-ft-cov-export': '1' }, 'Download coverage document (JSON)'); dl.addEventListener('click', exportDoc); actions.appendChild(dl); }
      const w = d.historyWindow;   // EFFCOV-HIST: older collections are read in bounded windows; the window says what it analysed and what remains
      if (w && typeof w.statement === 'string') { const note = el('div', { style: 'margin-top:6px;font-size:12px;', 'data-ft-cov-window': '1' }, w.statement); actions.appendChild(note); }
      if (w && Number.isInteger(w.nextOffset) && w.nextOffset > 0) { const older = el('button', { type: 'button', style: BTN, 'data-ft-cov-older': '1' }, 'Read older collections'); older.addEventListener('click', () => load(w.nextOffset)); actions.appendChild(older); }
      if (offset > 0) { const newest = el('button', { type: 'button', style: BTN, 'data-ft-cov-newest': '1' }, 'Back to newest'); newest.addEventListener('click', () => load(0)); actions.appendChild(newest); }
      const rf = el('button', { type: 'button', style: BTN }, 'Refresh'); rf.addEventListener('click', () => load(offset)); actions.appendChild(rf);
    })();
  };

  const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-cov-run': '1' }, 'Show access coverage'); go.addEventListener('click', () => load());
  root.append(go, status, out, actions); host.appendChild(root);
  return { root, load };
}
