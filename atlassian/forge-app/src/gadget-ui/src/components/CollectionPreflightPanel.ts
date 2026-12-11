/**
 * First-run preflight panel (R68 objective 4000, UX-002): renders the server-built checklist of ft_getCollectionPreflight_v1. RENDER ONLY: states, titles, details, next steps and the
 * statement arrive from the server (domain/collection/preflight); nothing is decided or claimed here. Text is set as text. Accessibility: labelled region, ordered list of checks,
 * each with a text state label plus a symbol (never colour alone), a polite live summary, native keyboard-reachable refresh button.
 */
export interface PreflightCheckView { readonly id: string; readonly state: string; readonly title: string; readonly detail: string; readonly nextStep: string | null }
export interface PreflightView { readonly canStart: boolean; readonly checks: readonly PreflightCheckView[]; readonly statement: string }
export interface PreflightHandlers { onRefresh?: () => void }

const LABEL: Readonly<Record<string, { text: string; symbol: string }>> = {
  READY: { text: 'Ready', symbol: '✓' }, ACTION_REQUIRED: { text: 'Action required', symbol: '✕' }, UNKNOWN: { text: 'Not established', symbol: '?' },
};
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
  const root = el('section', { 'aria-labelledby': 'ft-pf-title', style: 'margin:12px 0;border:2px solid #8993a4;border-left-width:6px;border-radius:6px;padding:12px 14px;' });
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
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;color:#42526e;' }, v.statement));
  if (h.onRefresh) { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;' }, 'Re-check'); b.addEventListener('click', () => h.onRefresh!()); root.appendChild(b); }
  return root;
}
