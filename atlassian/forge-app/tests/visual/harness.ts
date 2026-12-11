/** LOCAL-BROWSER SYNTHETIC harness: renders the REAL shared components with synthetic input. Not hosted. Not a customer environment. */
import '../../src/gadget-ui/src/styles/main.css';
import '../../src/gadget-ui/src/styles.css';
import '../../src/gadget-ui/src/styles/brand.css';
import { initTheme } from '../../src/gadget-ui/src/brand/theme';
import { renderBrandHeader, renderEmptyState } from '../../src/gadget-ui/src/brand/ui';
import { EVIDENCE_STATES, stateBadge } from '../../src/gadget-ui/src/brand/evidenceStates';
import { renderReview } from '../../src/gadget-ui/src/components/ReviewPanel';
import { renderUnavailable } from '../../src/gadget-ui/src/components/stateExplain';
import { renderFirstRun } from '../../src/gadget-ui/src/components/FirstRunPanel';
import { showState, explain, el, BTN, BTN_PRIMARY, INPUT, FIELD } from '../../src/gadget-ui/src/governance/common';

const q = new URLSearchParams(location.search); const scenario = q.get('state') ?? 'all';
void initTheme();
const doc = document; const body = doc.body;
const mount = (n: Node): void => { main.appendChild(n); };
body.appendChild(renderBrandHeader({ context: 'Audit evidence for Jira' }));
const main = el('main', { id: 'main', class: 'container' }); body.appendChild(main);
const nav = el('nav', { 'aria-label': 'Sections' }); const ul = el('ul', { class: 'ft-nav' });
for (const [t, cur] of [['Evidence overview', true], ['Access intelligence', false], ['Findings', false], ['Review campaigns', false], ['Backup and recovery', false]] as const) { const li = el('li'); const a = el('a', { href: '#', ...(cur ? { 'aria-current': 'page' } : {}) }, t); li.appendChild(a); ul.appendChild(li); }
nav.appendChild(ul); mount(nav);
mount(el('h1', {}, 'Evidence overview'));

const view = (rows: Array<{ state: string; label: string; detail: string }>) => ({ id: 'access', title: 'Effective access', statement: 'Read with the permissions the app holds.', sections: [{ heading: 'Administrators', rows }] });
const card = (title: string, ...kids: Node[]): HTMLElement => { const c = el('section', { class: 'ft-card', 'aria-label': title }); c.appendChild(el('h2', {}, title)); kids.forEach((k) => c.appendChild(k)); return c; };
const host = (fn: (h: HTMLElement) => void): HTMLElement => { const h = el('div'); fn(h); return h; };

const S: Record<string, () => HTMLElement> = {
  loading: () => card('Loading', host((h) => showState(h, 'LOADING', 'Reading the latest stored evidence...'))),
  empty: () => card('Empty', renderEmptyState('Nothing collected yet', 'No evidence has been collected. A Jira administrator can select Refresh now to collect it.'), host((h) => showState(h, 'EMPTY', 'No findings stored for this period.'))),
  partial: () => card('Partial', renderReview(view([{ state: 'PARTIAL', label: 'Group membership', detail: 'Only the first 1000 members were read.' }, { state: 'OBSERVED', label: 'Project roles', detail: 'Read at collection time.' }]))!, host((h) => showState(h, 'PARTIAL', 'Some sections were not read.'))),
  success: () => card('Success', renderReview(view([{ state: 'OBSERVED', label: 'Jira administrators', detail: '4 accounts read.' }, { state: 'NOT_AVAILABLE', label: 'Automation rules', detail: 'Not collected in this run.' }, { state: 'UNKNOWN', label: 'Guest access', detail: 'Could not be established.' }]))!),
  failed: () => card('Failed', host((h) => showState(h, 'ERROR', 'The request did not complete.', () => undefined))),
  'licence-expired': () => card('Licence expired', stateBadge('CONDITIONAL_LICENCE'), host((h) => showState(h, 'UNAVAILABLE', explain({ code: 'LICENSE_REQUIRED' }, 'x')))),
  'permission-refused': () => card('Permission refused', renderUnavailable('Project permissions', 'NOT_PERMITTED', 'The app could not read project permissions.', 'Ask a Jira administrator to review app access.'), host((h) => showState(h, 'UNAUTHORISED', explain({ code: 'ROLE_NOT_ASSIGNED' }, 'x')))),
  vocabulary: () => card('Evidence status vocabulary', host((h) => { for (const id of Object.keys(EVIDENCE_STATES)) { const p = el('p'); p.appendChild(stateBadge(id)); h.appendChild(p); } })),
  controls: () => card('Controls', host((h) => {
    const f = el('div', { class: 'ft-field' }); f.append(el('label', { for: 'nm' }, 'Campaign name'), el('input', { id: 'nm', class: 'ft-input', type: 'text' })); h.appendChild(f);
    h.append(el('button', { type: 'button', style: BTN_PRIMARY }, 'Create campaign'), el('button', { type: 'button', style: BTN }, 'Cancel'));
    const w = el('div', { class: 'ft-table-wrap' }); const t = el('table', { class: 'ft-table' }); const th = el('thead'); const tr = el('tr'); for (const c of ['Item', 'Status', 'Last read']) tr.appendChild(el('th', { scope: 'col' }, c)); th.appendChild(tr); t.appendChild(th);
    const tb = el('tbody'); for (const [a, b, c] of [['Administrators', 'OBSERVED', '2026-12-01'], ['Guests', 'UNKNOWN', '2026-12-01'], ['Automation', 'NOT_AVAILABLE', '2026-12-01']]) { const r = el('tr'); r.appendChild(el('td', {}, a)); const s = el('td'); s.appendChild(stateBadge(b)); r.appendChild(s); r.appendChild(el('td', {}, c)); tb.appendChild(r); } t.appendChild(tb); w.appendChild(t); h.appendChild(w);
    void INPUT; void FIELD;
  })),
  onboarding: () => card('First run', renderFirstRun({ currentStep: 'collect', statement: 'Nothing is collected until an administrator starts it.', steps: [{ id: 'check', state: 'DONE', title: 'Check access', detail: 'Done.', action: null }, { id: 'collect', state: 'NEXT', title: 'Collect evidence', detail: 'Reads Jira with the app permissions.', action: 'START_COLLECTION' }, { id: 'export', state: 'LOCKED', title: 'Export', detail: 'After a collection.', action: null }] }, { START_COLLECTION: () => undefined })!.root),
};
const names = scenario === 'all' ? Object.keys(S) : [scenario];
for (const n of names) if (S[n]) mount(S[n]());
body.setAttribute('data-ft-harness-ready', '1');
