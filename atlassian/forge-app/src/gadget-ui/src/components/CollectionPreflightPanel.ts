/**
 * First-run preflight panel (R68 objective 4000, UX-002): renders the server-built checklist of ft_getCollectionPreflight_v1. RENDER ONLY: states, titles, details, next steps and the
 * statement arrive from the server (domain/collection/preflight); nothing is decided or claimed here. Text is set as text. Accessibility: labelled region, ordered list of checks,
 * each with a text state label plus a symbol (never colour alone), a polite live summary, native keyboard-reachable refresh button.
 */
export interface PreflightCheckView { readonly id: string; readonly state: string; readonly title: string; readonly detail: string; readonly nextStep: string | null }
export interface DatasetView { readonly kind: string; readonly label: string; readonly readability: string; readonly stale: boolean; readonly detail: string }
export interface DisclosureView { readonly reads: readonly string[]; readonly stores: readonly string[]; readonly neverDoes: readonly string[]; readonly limits: readonly string[] }
export interface PreflightView { readonly canStart: boolean; readonly checks: readonly PreflightCheckView[]; readonly statement: string; readonly datasets?: readonly DatasetView[]; readonly disclosure?: DisclosureView }
export interface PreflightHandlers { onRefresh?: () => void }

const LABEL: Readonly<Record<string, { text: string; symbol: string }>> = {
  READY: { text: 'Ready', symbol: '✓' }, ACTION_REQUIRED: { text: 'Action required', symbol: '✕' }, UNKNOWN: { text: 'Not established', symbol: '?' },
};
const READ: Readonly<Record<string, { text: string; symbol: string }>> = {
  READABLE: { text: 'Could be read', symbol: '✓' }, PARTLY_READABLE: { text: 'Partly read', symbol: '~' }, NOT_READABLE: { text: 'Could not be read', symbol: '✕' }, UNKNOWN: { text: 'Not known', symbol: '?' },
};
const strs = (a: unknown): a is string[] => Array.isArray(a) && a.every((x) => typeof x === 'string');
const isDataset = (d: unknown): d is DatasetView => !!d && typeof d === 'object' && ['kind', 'label', 'readability', 'detail'].every((k) => typeof (d as Record<string, unknown>)[k] === 'string') && typeof (d as DatasetView).stale === 'boolean' && (d as DatasetView).readability in READ;
const isDisclosure = (d: unknown): d is DisclosureView => !!d && typeof d === 'object' && (['reads', 'stores', 'neverDoes', 'limits'] as const).every((k) => strs((d as Record<string, unknown>)[k]));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isCheck = (c: unknown): c is PreflightCheckView => !!c && typeof c === 'object' && ['id', 'state', 'title', 'detail'].every((k) => typeof (c as Record<string, unknown>)[k] === 'string')
  && ((c as PreflightCheckView).nextStep === null || typeof (c as PreflightCheckView).nextStep === 'string') && (c as PreflightCheckView).state in LABEL;
const isView = (v: unknown): v is PreflightView => !!v && typeof v === 'object' && typeof (v as PreflightView).canStart === 'boolean' && typeof (v as PreflightView).statement === 'string'
  && Array.isArray((v as PreflightView).checks) && (v as PreflightView).checks.length > 0 && (v as PreflightView).checks.every(isCheck);

/** Returns null for a malformed view: nothing is rendered rather than something invented. */
export function renderCollectionPreflight(v: unknown, h: PreflightHandlers = {}): HTMLElement | null {
  if (!isView(v)) return null;
  const root = el('section', { 'aria-labelledby': 'ft-pf-title', style: 'margin:12px 0;border:2px solid var(--ft-border-strong);border-left-width:6px;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-pf-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Before the first collection'));
  const live = el('div', { role: 'status', 'aria-live': 'polite' });
  live.appendChild(el('p', { style: 'margin:0 0 6px 0;' }, v.canStart ? 'Nothing blocks starting a collection.' : 'Something blocks starting a collection. See the items marked Action required.'));
  root.appendChild(live);
  const ol = el('ol', { style: 'margin:0 0 8px 18px;padding:0;' });
  for (const c of v.checks) {
    const li = el('li', { 'data-ft-check': c.id, 'data-ft-state': c.state, style: 'margin:0 0 6px 0;' });
    const l = LABEL[c.state];
    li.appendChild(el('strong', {}, `${l.symbol} ${l.text}: ${c.title}`));
    li.appendChild(el('div', { style: 'font-size:12px;' }, c.detail));
    if (c.nextStep) li.appendChild(el('div', { style: 'font-size:12px;' }, `Next step: ${c.nextStep}`));
    ol.appendChild(li);
  }
  root.appendChild(ol);
  if (v.disclosure !== undefined) {
    const d = el('div', { 'data-ft-disclosure': '1' });
    if (isDisclosure(v.disclosure)) {
      d.appendChild(el('h4', { style: 'margin:8px 0 4px 0;font-size:13px;' }, 'What FirstTry reads, saves and never does'));
      for (const [head, items] of [['It reads', v.disclosure.reads], ['It saves', v.disclosure.stores], ['It never', v.disclosure.neverDoes], ['Limits', v.disclosure.limits]] as const) {
        d.appendChild(el('strong', { style: 'font-size:12px;' }, head)); const ul = el('ul', { 'aria-label': head, style: 'margin:0 0 4px 18px;padding:0;font-size:12px;' });
        for (const t of items) ul.appendChild(el('li', {}, t)); d.appendChild(ul);
      }
    } else d.appendChild(el('p', { style: 'font-size:12px;' }, 'The description of what FirstTry reads could not be shown.'));
    root.appendChild(d);
  }
  if (v.datasets !== undefined) {
    const d = el('div', { 'data-ft-readability-list': '1' });
    if (Array.isArray(v.datasets) && v.datasets.length > 0 && v.datasets.every(isDataset)) {
      d.appendChild(el('h4', { style: 'margin:8px 0 4px 0;font-size:13px;' }, 'What the last collection could read, by kind of data'));
      const ul = el('ul', { 'aria-label': 'Readability by kind of data', style: 'margin:0 0 6px 18px;padding:0;' });
      for (const x of v.datasets) { const li = el('li', { 'data-ft-dataset': x.kind, 'data-ft-readability': x.readability, style: 'margin:0 0 4px 0;' }); const l = READ[x.readability];
        li.appendChild(el('strong', {}, `${l.symbol} ${l.text}: ${x.label}`)); li.appendChild(el('div', { style: 'font-size:12px;' }, x.detail)); ul.appendChild(li); }
      d.appendChild(ul);
    } else d.appendChild(el('p', { style: 'font-size:12px;' }, 'What the last collection could read could not be shown.'));
    root.appendChild(d);
  }
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;color:var(--ft-text-muted);' }, v.statement));
  if (h.onRefresh) { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;' }, 'Re-check'); b.addEventListener('click', () => h.onRefresh!()); root.appendChild(b); }
  return root;
}

export type PreflightLoadState = 'LOADING' | 'UNAUTHORISED' | 'UNAVAILABLE';
const STATE_TEXT: Readonly<Record<PreflightLoadState, { title: string; body: string; role: 'status' | 'alert' }>> = {
  LOADING: { title: 'Checking before the first collection', body: 'Checking what can be checked without reading Jira...', role: 'status' },
  UNAUTHORISED: { title: 'Before the first collection', body: 'Only a Jira administrator can see this check. Ask a Jira administrator to open this page.', role: 'status' },
  UNAVAILABLE: { title: 'Before the first collection', body: 'The check could not be shown right now. Nothing was assumed. You can still start the collection with the button on this page.', role: 'alert' },
};
/** A non-result state of the preflight (loading, refused, unavailable). Text only; a retry button only when a handler is given and the state is UNAVAILABLE. */
export function renderPreflightState(state: PreflightLoadState, h: PreflightHandlers = {}): HTMLElement {
  const t = STATE_TEXT[state] ?? STATE_TEXT.UNAVAILABLE;
  const root = el('section', { 'aria-labelledby': 'ft-pf-title', 'data-ft-preflight-state': state, style: 'margin:12px 0;border:2px solid var(--ft-border-strong);border-left-width:6px;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-pf-title', style: 'margin:0 0 6px 0;font-size:15px;' }, t.title));
  root.appendChild(el('p', { role: t.role, 'aria-live': t.role === 'alert' ? 'assertive' : 'polite', style: 'margin:0 0 6px 0;' }, t.body));
  if (state === 'UNAVAILABLE' && h.onRefresh) { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;' }, 'Try again'); b.addEventListener('click', () => h.onRefresh!()); root.appendChild(b); }
  return root;
}
