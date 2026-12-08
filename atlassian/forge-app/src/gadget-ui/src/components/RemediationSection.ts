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
  /** R76: attest one correction whose absence FirstTry already observed (existing submitVerification action; the server re-authorises and re-validates). */
  onVerify?(reviewItemId: string, candidateSnapshotId: string, headVersion: number): void;
}
interface Cand { issueId: string; issueKey: string }
const BTN = 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const ITEM = /^rvw_[0-9a-f]{32}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isCand = (c: unknown): c is Cand => !!c && typeof c === 'object' && typeof (c as Cand).issueId === 'string' && /^[0-9]{1,18}$/.test((c as Cand).issueId) && typeof (c as Cand).issueKey === 'string';
const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');
const NEED: Readonly<Record<string, string>> = { DECISION_REQUIRED: 'No review decision is recorded yet', CONFIRM_TASK: 'A person should confirm the corrective task', REOPEN_REVIEW: 'Review should be reopened' };
const SECTION_ID = /^[A-Z_]{3,40}$/;
interface Sec { id: string; heading: string; detail: string }
const isSec = (s: unknown): s is Sec => !!s && typeof s === 'object' && SECTION_ID.test(String((s as Sec).id)) && typeof (s as Sec).heading === 'string' && typeof (s as Sec).detail === 'string';

export function renderRemediationSection(h: RemediationHandlers): { root: HTMLElement; status: HTMLElement; show(data: unknown, reviewItemId: string): void; showList(data: unknown, append: boolean): void } {
  const root = el('section', { 'aria-labelledby': 'ft-rem-title', 'data-ft-remediation': '1', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-rem-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Existing corrective tasks'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'font-size:12px;margin:4px 0;' }, 'Reading Jira as you…');
  const coverage = el('p', { 'data-ft-coverage': '1', style: 'font-size:12px;margin:4px 0;' });
  const list = el('div', { 'aria-live': 'polite' }); const more = el('div');
  // R76: decisions awaiting independent verification (rendered from the server's revalidated, viewer-filtered list; no logic here)
  const hv = el('section', { 'aria-labelledby': 'ft-hv-title', 'data-ft-human-verification': '1', style: 'margin:8px 0;' });
  hv.appendChild(el('h4', { id: 'ft-hv-title', style: 'margin:0 0 2px 0;font-size:14px;' }, 'Decisions awaiting independent verification'));
  const hvNote = el('p', { 'data-ft-hv-note': '1', 'aria-live': 'polite', style: 'margin:0 0 4px 0;font-size:12px;' }); const hvList = el('div', { 'data-ft-hv-list': '1' });
  hv.append(hvNote, hvList); hv.hidden = true;
  root.append(status, coverage, hv, list, more);
  let catalog: Sec[] = [];   // the server's sections, in the server's order (headings and sentences are decided there)
  const rowOf = (id: string): HTMLElement | null => (ITEM.test(id) ? list.querySelector<HTMLElement>(`[data-item="${id}"]`) : null);
  /** The container of one section, created in the server's order; its rows are appended in the order the server sent them. */
  const holderOf = (sid: string): HTMLElement => {
    const have = list.querySelector<HTMLElement>(`[data-section="${sid}"]`); if (have) return have.querySelector<HTMLElement>('[data-rows]') as HTMLElement;
    const info = catalog.find((c) => c.id === sid);
    const box = el('div', { 'data-section': sid, role: 'group', style: 'margin:12px 0;' }); const hid = `ft-rem-sec-${sid}`; box.setAttribute('aria-labelledby', hid);
    box.appendChild(el('h4', { id: hid, style: 'margin:0 0 2px 0;font-size:14px;' }, info ? info.heading : 'Findings'));
    if (info) box.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, info.detail));
    const rowsEl = el('div', { 'data-rows': '1' }); box.appendChild(rowsEl);
    const at = (x: Element): number => catalog.findIndex((c) => c.id === x.getAttribute('data-section'));
    const mine = catalog.findIndex((c) => c.id === sid); const next = mine < 0 ? null : [...list.children].find((c) => at(c) > mine) ?? null;
    list.insertBefore(box, next); return rowsEl;
  };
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
  const SNAP = /^[A-Za-z0-9:._-]{1,200}$/;
  const showHv = (data: unknown): void => {
    const d = data && typeof data === 'object' ? (data as { items?: unknown; total?: unknown; incomplete?: unknown; note?: unknown; heading?: unknown }) : null;
    hvList.replaceChildren();
    if (!d || !Array.isArray(d.items)) { hv.hidden = true; return; }
    const rows = (d.items as Array<Record<string, unknown>>).filter((r) => ITEM.test(str(r.reviewItemId)));
    if (rows.length === 0 && d.incomplete !== true) { hv.hidden = true; hvNote.textContent = ''; return; }
    hv.hidden = false;
    const n = Number(d.total); const count = Number.isFinite(n) ? Math.max(0, Math.min(n, 9999)) : rows.length;
    const pol = (d as { policy?: unknown }).policy && typeof (d as { policy?: unknown }).policy === 'object' ? ((d as { policy: { summary?: unknown } }).policy) : null;
    hvNote.textContent = `${count}${d.incomplete === true ? ' or more' : ''} item(s) await independent verification. ${pol && typeof pol.summary === 'string' ? pol.summary.slice(0, 300) + ' ' : ''}${typeof d.note === 'string' ? d.note.slice(0, 400) : ''}${d.incomplete === true ? ' This list may be incomplete.' : ''}`;
    for (const r of rows) {
      const id = str(r.reviewItemId); const ev = r.evidence && typeof r.evidence === 'object' ? (r.evidence as Record<string, unknown>) : null; const stale = r.state === 'STALE_EVIDENCE';
      const row = el('div', { 'data-item': id, 'data-hv-state': stale ? 'STALE_EVIDENCE' : 'AWAITING_ATTESTATION', style: 'margin:6px 0;padding:6px;border:1px solid #DFE1E6;border-radius:3px;' });
      row.appendChild(el('h5', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${str(r.priority) || 'Unprioritised'} · ${str(r.findingId)} · project ${str(r.projectId)}`));
      row.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `${stale ? 'Stale evidence. ' : ''}${ev ? `Prepared evidence: snapshot ${str(ev.snapshotId)}, collected ${str(ev.collectedAtUtc)}. ` : ''}${str(r.remainingDecision)}`));
      const rv = r.reviewer && typeof r.reviewer === 'object' ? (r.reviewer as Record<string, unknown>) : null;
      const why = str(r.whyIndependent); const who = str(r.whoCannotReview); const mine = rv ? str(rv.text) : '';
      if (why) row.appendChild(el('p', { 'data-ft-hv-why': '1', style: 'margin:0 0 4px 0;font-size:12px;' }, why.slice(0, 500)));
      if (who) row.appendChild(el('p', { 'data-ft-hv-who': '1', style: 'margin:0 0 4px 0;font-size:12px;' }, who.slice(0, 300)));
      if (mine) row.appendChild(el('p', { 'data-ft-hv-you': '1', 'data-hv-reviewer': str(rv && rv.state), style: 'margin:0 0 4px 0;font-size:12px;font-weight:600;' }, mine.slice(0, 400)));
      const head = Number(r.headVersion);
      if (!stale && h.onVerify && ev && SNAP.test(str(ev.snapshotId)) && Number.isInteger(head) && head >= 0 && !(rv && rv.canAttest === false)) {
        const b = el('button', { type: 'button', style: BTN }, 'Record my independent verification'); const snap = str(ev.snapshotId);
        b.addEventListener('click', () => { b.disabled = true; h.onVerify!(id, snap, head); }); row.appendChild(b);
      }
      hvList.appendChild(row);
    }
  };
  return {
    root, status,
    show(data, id) {
      const row = rowOf(id) ?? list.appendChild(el('div', { 'data-item': id, style: 'margin:8px 0;' }));
      if (!fill(row, data, id, true)) { status.textContent = 'The corrective tasks could not be shown.'; return; }
      status.textContent = '';
    },
    showList(data, append) {
      const d = data && typeof data === 'object' ? (data as { rows?: unknown; nextCursor?: unknown; total?: unknown; sections?: unknown; coverageNote?: unknown }) : null;
      if (!d || !Array.isArray(d.rows)) { status.textContent = 'The findings could not be listed.'; return; }
      if (!append) { list.replaceChildren(); showHv(d && (data as { humanVerification?: unknown }).humanVerification); }
      more.replaceChildren();
      if (Array.isArray(d.sections)) catalog = d.sections.filter(isSec);
      coverage.textContent = typeof d.coverageNote === 'string' ? d.coverageNote.slice(0, 600) : '';
      for (const r of d.rows as Array<Record<string, unknown>>) {
        const id = str(r.reviewItemId); if (!ITEM.test(id) || rowOf(id)) continue;
        const row = el('div', { 'data-item': id, style: 'margin:8px 0;padding:6px;border:1px solid #DFE1E6;border-radius:3px;' });
        row.appendChild(el('h5', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${str(r.severity)} · ${str(r.findingId)} · project ${str(r.projectId)}`));
        const ev = r.evidenceRef && typeof r.evidenceRef === 'object' ? (r.evidenceRef as Record<string, unknown>) : {};
        row.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `Evidence: snapshot ${str(ev.snapshotId)}, collected ${str(ev.collectedAtUtc)}${typeof r.decisionNeeded === 'string' && NEED[r.decisionNeeded] ? `. ${NEED[r.decisionNeeded]}.` : '.'}${Number(r.suggestionCount) > 0 && !r.task ? ` ${String(Math.min(Number(r.suggestionCount), 99))} possible task(s) found: check this finding to review them.` : ''}`));
        const notes = (Array.isArray(r.coverageNotes) ? r.coverageNotes : []).filter((n): n is string => typeof n === 'string').slice(0, 8);
        if (notes.length > 0) row.appendChild(el('p', { 'data-ft-limits': '1', style: 'margin:0 0 4px 0;font-size:12px;' }, `Coverage limit: ${notes.map((n) => n.slice(0, 200)).join(' ')}`));
        holderOf(SECTION_ID.test(str(r.section)) ? str(r.section) : 'UNSORTED').appendChild(row);
        if (!fill(row, r, id, r.checked === 'FULL' || r.checked === 'LINKED')) row.appendChild(el('p', { style: 'font-size:12px;' }, 'This finding could not be shown.'));
      }
      if (typeof d.nextCursor === 'string') { const b = el('button', { type: 'button', style: BTN }, 'Show more findings'); const c = d.nextCursor; b.addEventListener('click', () => h.onLoad(c)); more.appendChild(b); }
      status.textContent = list.children.length === 0 ? 'No findings need corrective tasks in the current campaign.' : '';
    },
  };
}
