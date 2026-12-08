/**
 * Corrective-task section (R72/R74) of the reviews area: lists the findings of the CURRENT campaign automatically (no review item id is ever typed), each with its existing corrective
 * task, verification state, evidence reference and any decision needed, and offers the actions the server allows. RENDER ONLY: no permission, matching, ordering or state logic here.
 * Which findings appear, in which order, which tasks, and what a button may do are decided by the server (ft_remDiscover_v1 list mode / per finding, ft_remRefresh_v1,
 * ft_remConfirmLink_v1, ft_remRejectLink_v1, each re-authorised per call); a refusal is shown as the server's sentence. Text is set as text.
 * Accessibility: labelled region, native buttons, polite live region, the panel's own headings and lists. Refresh is optional: the list loads on its own.
 */
import { renderReview } from './ReviewPanel';

export interface RemediationHandlers {
  onLoad(page: string | null): void; onFind(reviewItemId: string): void; onRefresh(reviewItemId: string): void; onConfirm(reviewItemId: string, issueId: string): void; onReject(reviewItemId: string): void;
}
interface Cand { issueId: string; issueKey: string }
const BTN = 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const ITEM = /^rvw_[0-9a-f]{32}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isCand = (c: unknown): c is Cand => !!c && typeof c === 'object' && typeof (c as Cand).issueId === 'string' && /^[0-9]{1,18}$/.test((c as Cand).issueId) && typeof (c as Cand).issueKey === 'string';
const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');
const NEED: Readonly<Record<string, string>> = { DECISION_REQUIRED: 'Decision needed', CONFIRM_TASK: 'A person should confirm the corrective task', REOPEN_REVIEW: 'Review should be reopened' };

export function renderRemediationSection(h: RemediationHandlers): { root: HTMLElement; status: HTMLElement; show(data: unknown, reviewItemId: string): void; showList(data: unknown, append: boolean): void } {
  const root = el('section', { 'aria-labelledby': 'ft-rem-title', 'data-ft-remediation': '1', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-rem-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Existing corrective tasks'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'font-size:12px;margin:4px 0;' }, 'Reading Jira as you…');
  const list = el('div', { 'aria-live': 'polite' }); const more = el('div');
  root.append(status, list, more);
  const rowOf = (id: string): HTMLElement | null => [...list.children].find((c) => c.getAttribute('data-item') === id) as HTMLElement | undefined ?? null;
  const actionsOf = (d: { candidates?: unknown[]; task?: unknown; linkSource?: unknown }, id: string, checked: boolean): HTMLElement => {
    const actions = el('div', { role: 'group', 'aria-label': 'Corrective task actions' });
    if (!checked) { const c = el('button', { type: 'button', style: BTN }, 'Check this finding'); c.addEventListener('click', () => h.onFind(id)); actions.appendChild(c); }
    for (const c of (Array.isArray(d.candidates) ? d.candidates : []).filter(isCand)) {
      const b = el('button', { type: 'button', style: BTN }, `Confirm ${c.issueKey} as the corrective task`); b.addEventListener('click', () => h.onConfirm(id, c.issueId)); actions.appendChild(b);
    }
    if (d.task && (d.linkSource === 'AUTO_STRONG' || d.linkSource === 'HUMAN_CONFIRMED' || d.linkSource === 'EXPLICIT')) {
      const r = el('button', { type: 'button', style: BTN }, 'This is not the corrective task'); r.addEventListener('click', () => h.onReject(id)); actions.appendChild(r);
      const f = el('button', { type: 'button', style: BTN }, 'Check progress with fresh evidence'); f.addEventListener('click', () => h.onRefresh(id)); actions.appendChild(f);
    }
    return actions;
  };
  const fill = (row: HTMLElement, data: unknown, id: string, checked: boolean): boolean => {
    const d = data && typeof data === 'object' ? (data as { display?: unknown; candidates?: unknown[]; task?: unknown; linkSource?: unknown }) : null;
    const panel = d ? renderReview(d.display) : null;
    if (!panel || !d) { row.querySelector('[data-ft-detail]')?.remove(); return false; }
    const actions = actionsOf(d, id, checked);
    const old = row.querySelector('[data-ft-detail]'); const detail = el('div', { 'data-ft-detail': '1' }); detail.append(panel, ...(actions.childNodes.length > 0 ? [actions] : []));
    if (old) old.replaceWith(detail); else row.appendChild(detail);
    return true;
  };
  return {
    root, status,
    show(data, id) {
      const row = rowOf(id) ?? list.appendChild(el('div', { 'data-item': id, style: 'margin:8px 0;' }));
      if (!fill(row, data, id, true)) { status.textContent = 'The corrective tasks could not be shown.'; return; }
      status.textContent = '';
    },
    showList(data, append) {
      const d = data && typeof data === 'object' ? (data as { rows?: unknown; nextCursor?: unknown; total?: unknown }) : null;
      if (!d || !Array.isArray(d.rows)) { status.textContent = 'The findings could not be listed.'; return; }
      if (!append) list.replaceChildren();
      more.replaceChildren();
      for (const r of d.rows as Array<Record<string, unknown>>) {
        const id = str(r.reviewItemId); if (!ITEM.test(id) || rowOf(id)) continue;
        const row = el('div', { 'data-item': id, style: 'margin:8px 0;padding:6px;border:1px solid #DFE1E6;border-radius:3px;' });
        row.appendChild(el('h4', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${str(r.severity)} · ${str(r.findingId)} · project ${str(r.projectId)}`));
        const ev = r.evidenceRef && typeof r.evidenceRef === 'object' ? (r.evidenceRef as Record<string, unknown>) : {};
        row.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `Evidence: snapshot ${str(ev.snapshotId)}, collected ${str(ev.collectedAtUtc)}${typeof r.decisionNeeded === 'string' && NEED[r.decisionNeeded] ? `. ${NEED[r.decisionNeeded]}.` : '.'}${Number(r.suggestionCount) > 0 && !r.task ? ` ${String(Math.min(Number(r.suggestionCount), 99))} possible task(s) found: check this finding to review them.` : ''}`));
        list.appendChild(row);
        if (!fill(row, r, id, r.checked === 'FULL' || r.checked === 'LINKED')) row.appendChild(el('p', { style: 'font-size:12px;' }, 'This finding could not be shown.'));
      }
      if (typeof d.nextCursor === 'string') { const b = el('button', { type: 'button', style: BTN }, 'Show more findings'); const c = d.nextCursor; b.addEventListener('click', () => h.onLoad(c)); more.appendChild(b); }
      status.textContent = list.children.length === 0 ? 'No findings need corrective tasks in the current campaign.' : '';
    },
  };
}
