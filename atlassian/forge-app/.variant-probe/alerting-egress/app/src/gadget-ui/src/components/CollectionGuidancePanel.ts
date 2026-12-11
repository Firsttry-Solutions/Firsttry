/**
 * Collection guidance panel (R68 objective 4000, UX-001): renders the server-built `guidance` of ONE collection job (title, detail, next step, next eligible time) from
 * ft_getCollectionStatus_v1 / ft_getCollectionJobStatus_v1. RENDER ONLY: every sentence arrives from the server (domain/collection/jobGuidance); this file decides nothing about
 * state, authority or completeness and adds no claim. Text is set as text (never markup). Accessibility: a labelled region with a polite live status, a heading, a native
 * refresh button (keyboard reachable), and meaning carried by words and a symbol, never by colour alone.
 */
export interface GuidanceView { readonly code: string; readonly title: string; readonly detail: string; readonly nextStep: string; readonly nextEligibleAtMs: number | null }
export interface GuidanceHandlers { onRefresh?: () => void }

const SYMBOL: Readonly<Record<string, string>> = { RUNNING: '▶', QUEUED: '…', CHECKPOINTED: '…', WAITING_QUOTA: '⏸', RETRYING: '↻', COMMITTED: '✓', PARTIAL_COMMITTED: '◑', PARTIAL: '◑', FAILED: '✕', INTEGRITY_FAILURE: '✕', ABANDONED: '✕', DEADLINE_REACHED: '!', STATUS_UNVERIFIED: '?' };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isView = (g: unknown): g is GuidanceView => !!g && typeof g === 'object' && ['code', 'title', 'detail', 'nextStep'].every((k) => typeof (g as Record<string, unknown>)[k] === 'string')
  && ((g as GuidanceView).nextEligibleAtMs === null || Number.isSafeInteger((g as GuidanceView).nextEligibleAtMs));

/** Returns null when the value is not a well-formed guidance (nothing is rendered rather than something invented). */
export function renderCollectionGuidance(g: unknown, h: GuidanceHandlers = {}): HTMLElement | null {
  if (!isView(g)) return null;
  const root = el('section', { 'aria-labelledby': 'ft-cg-title', 'data-ft-guidance-code': g.code, style: 'margin:12px 0;border:2px solid var(--ft-border-strong);border-left-width:6px;border-radius:6px;padding:12px 14px;' });
  const title = el('h3', { id: 'ft-cg-title', style: 'margin:0 0 6px 0;font-size:15px;' });
  title.appendChild(el('span', { 'aria-hidden': 'true' }, `${SYMBOL[g.code] ?? '?'} `)); title.appendChild(document.createTextNode(g.title));
  const live = el('div', { role: 'status', 'aria-live': 'polite' });
  live.appendChild(el('p', { style: 'margin:0 0 6px 0;' }, g.detail));
  live.appendChild(el('p', { style: 'margin:0 0 6px 0;' }, `Next step: ${g.nextStep}`));
  if (g.nextEligibleAtMs !== null) {
    const iso = new Date(g.nextEligibleAtMs).toISOString();
    const p = el('p', { style: 'margin:0 0 6px 0;' }, 'Next eligible attempt: '); p.appendChild(el('time', { datetime: iso }, iso)); live.appendChild(p);
  }
  root.append(title, live);
  if (h.onRefresh) { const b = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;' }, 'Refresh collection status'); b.addEventListener('click', () => h.onRefresh!()); root.appendChild(b); }
  return root;
}
