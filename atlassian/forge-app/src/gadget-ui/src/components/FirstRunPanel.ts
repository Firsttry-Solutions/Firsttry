/**
 * First-run panel (R68 objective 4000, XP18): renders the server-built guide from install to the first trustworthy result (check, collect, review, export). RENDER ONLY: step states, titles and
 * sentences arrive from the server (domain/enterprise/collection/firstRun); the only behaviour is calling an injected handler for the action the server names. Accessibility: labelled region, an
 * ordered list, each step led by a state word plus a symbol (never colour alone), the current step marked with aria-current, a polite live status for progress, native buttons.
 */
export interface GuideStepView { readonly id: string; readonly state: string; readonly title: string; readonly detail: string; readonly action: string | null }
export interface GuideView { readonly currentStep: string | null; readonly steps: readonly GuideStepView[]; readonly statement: string }
export interface GuideHandlers { readonly START_COLLECTION?: () => void; readonly SHOW_REVIEWS?: () => void; readonly TAKE_SNAPSHOT?: () => void; readonly EXPORT_EVIDENCE?: () => void }

const STATE: Readonly<Record<string, { text: string; symbol: string }>> = {
  DONE: { text: 'Done', symbol: '✓' }, NEXT: { text: 'Next', symbol: '▶' }, WAITING: { text: 'In progress', symbol: '…' }, BLOCKED: { text: 'Blocked', symbol: '✕' },
  LOCKED: { text: 'Later', symbol: '–' }, OPTIONAL: { text: 'Optional', symbol: '+' }, NOT_IN_THIS_BUILD: { text: 'Not in this build', symbol: '–' },
};
const LABEL: Readonly<Record<string, string>> = { START_COLLECTION: 'Start full collection', SHOW_REVIEWS: 'Show administrator reviews', TAKE_SNAPSHOT: 'Take field inventory snapshot', EXPORT_EVIDENCE: 'Download evidence pack (format 5)' };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isStep = (s: unknown): s is GuideStepView => !!s && typeof s === 'object' && ['id', 'state', 'title', 'detail'].every((k) => typeof (s as Record<string, unknown>)[k] === 'string') && (s as GuideStepView).state in STATE
  && ((s as GuideStepView).action === null || (typeof (s as GuideStepView).action === 'string' && (s as GuideStepView).action! in LABEL));
const isView = (v: unknown): v is GuideView => !!v && typeof v === 'object' && Array.isArray((v as GuideView).steps) && (v as GuideView).steps.length > 0 && (v as GuideView).steps.every(isStep) && typeof (v as GuideView).statement === 'string';

/** Returns null for a malformed guide: nothing is rendered rather than something invented. `status` is the element the caller updates with progress text. */
export function renderFirstRun(v: unknown, h: GuideHandlers = {}): { root: HTMLElement; status: HTMLElement } | null {
  if (!isView(v)) return null;
  const root = el('section', { 'aria-labelledby': 'ft-fr-title', 'data-ft-first-run': '1', style: 'margin:12px 0;border:2px solid #8993a4;border-left-width:6px;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-fr-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Getting started'));
  const ol = el('ol', { style: 'margin:0 0 8px 18px;padding:0;' });
  for (const s of v.steps) {
    const li = el('li', { 'data-ft-step': s.id, 'data-ft-state': s.state, style: 'margin:0 0 6px 0;' }); if (s.id === v.currentStep) li.setAttribute('aria-current', 'step');
    const st = STATE[s.state];
    li.appendChild(el('strong', {}, `${st.symbol} ${st.text}: ${s.title}`)); li.appendChild(el('div', { style: 'font-size:12px;' }, s.detail));
    const fn = s.action ? (h as Record<string, (() => void) | undefined>)[s.action] : undefined;
    if (s.action && fn && (s.state === 'NEXT' || s.state === 'OPTIONAL')) { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin-top:4px;' }, LABEL[s.action]); b.addEventListener('click', () => fn()); li.appendChild(b); }
    ol.appendChild(li);
  }
  root.appendChild(ol);
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:0 0 6px 0;font-size:12px;' });
  root.appendChild(status);
  root.appendChild(el('p', { style: 'margin:0;font-size:12px;color:#42526e;' }, v.statement));
  return { root, status };
}
