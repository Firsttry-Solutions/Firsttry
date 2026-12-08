/**
 * Corrective-task section (R72) of the reviews area: finds existing Jira tasks for ONE finding (review item), shows the server-built display through the existing review panel, and offers
 * the three human actions the server allows. RENDER ONLY: no permission, matching or state logic here. Which tasks appear, why, and what a button may do are decided by the server
 * (ft_remDiscover_v1 / ft_remRefresh_v1 / ft_remConfirmLink_v1 / ft_remRejectLink_v1, each re-authorised per call); a refusal is shown as the server's sentence. Text is set as text.
 * Accessibility: labelled input, native buttons, polite live region, the panel's own headings and lists.
 */
import { renderReview } from './ReviewPanel';

export interface RemediationHandlers {
  onFind(reviewItemId: string): void; onRefresh(reviewItemId: string): void; onConfirm(reviewItemId: string, issueId: string): void; onReject(reviewItemId: string): void;
}
interface Cand { issueId: string; issueKey: string }
const BTN = 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isCand = (c: unknown): c is Cand => !!c && typeof c === 'object' && typeof (c as Cand).issueId === 'string' && /^[0-9]{1,18}$/.test((c as Cand).issueId) && typeof (c as Cand).issueKey === 'string';

export function renderRemediationSection(h: RemediationHandlers): { root: HTMLElement; status: HTMLElement; show(data: unknown, reviewItemId: string): void } {
  const root = el('section', { 'aria-labelledby': 'ft-rem-title', 'data-ft-remediation': '1', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-rem-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Existing corrective tasks'));
  const form = el('form', { style: 'margin:0 0 8px 0;' });
  const label = el('label', { for: 'ft-rem-item', style: 'display:block;font-size:12px;margin:0 0 4px 0;' }, 'Review item id of the finding');
  const input = el('input', { id: 'ft-rem-item', type: 'text', autocomplete: 'off', placeholder: 'rvw_…', maxlength: '40', style: 'padding:6px;font-size:13px;min-width:280px;max-width:100%;' });
  const go = el('button', { type: 'submit', style: BTN }, 'Find existing corrective tasks');
  form.append(label, input, go);
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'font-size:12px;margin:4px 0;' });
  const out = el('div', { 'aria-live': 'polite' });
  const idOf = (): string => input.value.trim();
  form.addEventListener('submit', (e) => { e.preventDefault(); const id = idOf(); if (!/^rvw_[0-9a-f]{32}$/.test(id)) { status.textContent = 'Enter a review item id (rvw_ followed by 32 characters).'; return; } status.textContent = 'Reading Jira as you…'; h.onFind(id); });
  root.append(form, status, out);
  return {
    root, status,
    show(data, reviewItemId) {
      const d = data && typeof data === 'object' ? (data as { display?: unknown; candidates?: unknown[]; task?: unknown; linkSource?: unknown }) : null;
      const panel = d ? renderReview(d.display) : null;
      if (!panel || !d) { out.replaceChildren(); status.textContent = 'The corrective tasks could not be shown.'; return; }
      const actions = el('div', { role: 'group', 'aria-label': 'Corrective task actions' });
      for (const c of (Array.isArray(d.candidates) ? d.candidates : []).filter(isCand)) {
        const b = el('button', { type: 'button', style: BTN }, `Confirm ${c.issueKey} as the corrective task`); b.addEventListener('click', () => h.onConfirm(reviewItemId, c.issueId)); actions.appendChild(b);
      }
      if (d.task && (d.linkSource === 'AUTO_STRONG' || d.linkSource === 'HUMAN_CONFIRMED' || d.linkSource === 'EXPLICIT')) {
        const r = el('button', { type: 'button', style: BTN }, 'This is not the corrective task'); r.addEventListener('click', () => h.onReject(reviewItemId)); actions.appendChild(r);
        const f = el('button', { type: 'button', style: BTN }, 'Check progress with fresh evidence'); f.addEventListener('click', () => h.onRefresh(reviewItemId)); actions.appendChild(f);
      }
      out.replaceChildren(panel, ...(actions.childNodes.length > 0 ? [actions] : []));
      status.textContent = '';
    },
  };
}
