/**
 * Remediation plans (R76 final closure, GOVB): the plan of a finding that a review decided to fix: owner slot, priority, deadline, instructions key and status, and where the plan stands now. Lists with
 * ft_listRemediation_v1 (paged, filter by derived state; an invalid ledger is a visible row, never dropped) and saves with ft_saveRemediation_v1. The linked Jira task is confirmed or rejected in the
 * existing Remediation section (ft_remConfirmLink_v1 / ft_remRejectLink_v1); this panel says so and never writes Jira. The server decides everything that matters: a first plan needs a recorded
 * "remediation planned" decision, VERIFIED and FAILED_VERIFICATION are set only by verification, deadlines have severity ceilings, OVERDUE is derived, and the owner slot is a role label (a person's name or
 * email is refused). The head version for the optimistic-concurrency check is read from the item's status just before the write; a plan that changed meanwhile is refused as a conflict.
 * Idempotent submit: one key per unchanged content. Another panel may open a plan for an item by dispatching the DOM event `ft-plan-remediation` ({detail:{reviewItemId}}) on the host.
 */
import { BTN, CELL, SECTION, SubmissionKey, TABLE, el, field, isTransient, refuseNote, refusalText, renderConfirm, stateNote, str, type GovInvoke } from './adminCommon';

const ITEM = /^rvw_[0-9a-f]{32}$/, OWNER = /^[a-z][a-z0-9_-]{1,40}$/, INSTR = /^[a-z][a-z0-9._-]{2,80}$/, STATE = /^[A-Z_]{3,30}$/;
export const PLAN_STATUSES = ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION'] as const;
export const PLAN_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const FILTERS = ['', 'OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION', 'VERIFIED', 'FAILED_VERIFICATION', 'OVERDUE'] as const;
const STATE_TEXT: Readonly<Record<string, string>> = { OPEN: 'Open', IN_PROGRESS: 'In progress', PENDING_VERIFICATION: 'Waiting for independent verification', VERIFIED: 'Verified fixed', FAILED_VERIFICATION: 'Verification failed', OVERDUE: 'Overdue' };
const REASON_TEXT: Readonly<Record<string, string>> = {
  REMEDIATION_REQUIRES_PLANNED_DECISION: 'This item has no "remediation planned" decision yet. Record that decision for the item first; nothing was saved.',
  REMEDIATION_INITIAL_STATUS_MUST_BE_OPEN: 'A first plan must start as Open.', REMEDIATION_NO_CHANGE: 'Nothing differs from the current plan, so nothing was saved.', REMEDIATION_ALREADY_VERIFIED: 'This correction is already verified; the plan cannot be changed.',
  REMEDIATION_TRANSITION_NOT_ALLOWED: 'That status change is not allowed from the current status (verification results are set only by independent verification).', DEADLINE_IN_PAST: 'The deadline must be in the future.',
  DEADLINE_EXCEEDS_MAXIMUM: 'The deadline is further away than the maximum allowed.', DEADLINE_EXCEEDS_SEVERITY_MAXIMUM: 'The deadline is further away than the maximum for this priority.', OWNER_SLOT_INVALID: 'The owner must be a team or role label (lower case letters, digits, - or _), not a person\'s name or email.',
  VERSION_CONFLICT: 'The item changed while you were working. Nothing was saved; the current state was reloaded, review it and try again.', IDENTITY_PERSISTENCE_NOT_APPROVED: 'Saving a plan records who is accountable, so identity persistence must be approved for this installation first. Nothing was saved.',
};
const textOf = (r: any, fallback: string): string => {
  const hit = [r && r.code, ...(r && Array.isArray(r.reasons) ? r.reasons : [])].find((x) => typeof x === 'string' && REASON_TEXT[x]);
  return (hit && REASON_TEXT[hit]) || refusalText(r, fallback);
};

export function mountRemediationPlanPanel(host: HTMLElement, invoke: GovInvoke, doc: Document = document): { reload: () => Promise<void>; open: (reviewItemId: string) => void } {
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-plan-title', 'data-ft-remediation-plans': '1', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-plan-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Remediation plans'));
  root.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, 'A plan records who owns a correction, how urgent it is and when it is due. Linking the corrective Jira task is done in the Remediation section (the task stays in Jira; FirstTry never writes to Jira). Verification of the fix is a separate, independent step.'));
  const body = el(doc, 'div', { 'data-ft-plans-body': '1' }), formHost = el(doc, 'div', { 'data-ft-plans-form': '1' }), status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-plans-status': '1', style: 'font-size:12px;margin:4px 0;' });
  root.append(body, formHost, status); host.appendChild(root);
  const key = new SubmissionKey('rem-plan'); let filter = ''; let cursor: string | null = null;
  let loaded: Array<Record<string, any>> = [];

  async function load(append = false, message = ''): Promise<void> {
    if (!append) { cursor = null; loaded = []; }
    stateNote(doc, body, 'Loading...', 'LOADING');
    let r: any; try { r = await invoke('ft_listRemediation_v1', { limit: 25, ...(cursor ? { cursor } : {}), ...(filter ? { state: filter } : {}) }); } catch { r = null; }
    const page = r && r.ok === true && r.data && r.data.page && Array.isArray(r.data.page.items) ? r.data : null;
    if (!page) { refuseNote(doc, body, r, 'The remediation plans could not be loaded.', () => { void load(append); }); return; }
    loaded = [...loaded, ...(page.page.items as Array<Record<string, any>>)]; cursor = typeof page.page.nextCursor === 'string' ? page.page.nextCursor : null;
    draw(page.scan || {}); if (message) status.textContent = message;
  }
  function draw(scan: any): void {
    const wrap = el(doc, 'div', { 'data-ft-state': loaded.length === 0 ? 'EMPTY' : 'READY' });
    const sel = el(doc, 'select', { 'aria-label': 'Filter plans by state', name: 'state' }); for (const f of FILTERS) { const o = el(doc, 'option', { value: f }, f ? (STATE_TEXT[f] ?? f) : 'All states'); if (f === filter) o.setAttribute('selected', 'selected'); sel.appendChild(o); }
    sel.addEventListener('change', () => { filter = (sel as HTMLSelectElement).value; void load(); });
    wrap.append(el(doc, 'label', { for: 'ft-plan-filter', style: 'font-size:13px;margin-right:6px;' }, 'Show'), sel); sel.id = 'ft-plan-filter';
    const nw = el(doc, 'button', { type: 'button', 'data-ft-plan-new': '1', style: BTN }, 'New plan'); nw.addEventListener('click', () => openForm(null)); wrap.appendChild(nw);
    if (loaded.length === 0) wrap.appendChild(el(doc, 'p', { style: 'font-size:13px;margin:6px 0;' }, `No remediation plan is recorded${filter ? ' in this state' : ''}. ${scan && scan.complete === false ? 'The scan did not reach every item; use "Load more".' : 'A plan can be created for an item whose review decided to plan a fix.'}`));
    else {
      const t = el(doc, 'table', { style: TABLE, 'aria-label': 'Remediation plans' }); const hr = el(doc, 'tr');
      for (const h of ['Review item', 'State', 'Priority', 'Owner', 'Due (UTC)', 'Finding / project', 'Instructions', '']) hr.appendChild(el(doc, 'th', { scope: 'col', style: CELL }, h)); t.appendChild(el(doc, 'thead')).appendChild(hr);
      const tb = el(doc, 'tbody');
      for (const row of loaded) {
        const id = str(row.reviewItemId, 50); if (!ITEM.test(id)) continue; const tr = el(doc, 'tr', { 'data-ft-plan-item': id });
        if (row.ledgerStatus === 'INVALID') { tr.setAttribute('data-ft-state', 'INVALID'); tr.appendChild(el(doc, 'td', { style: CELL }, id)); tr.appendChild(el(doc, 'td', { colspan: '7', style: CELL }, `This item's record failed its integrity check (${str(row.code, 60)}) and cannot be shown or changed here.`)); tb.appendChild(tr); continue; }
        const st = STATE.test(str(row.state, 30)) ? str(row.state, 30) : 'UNKNOWN'; tr.setAttribute('data-ft-state', st);
        for (const v of [id, STATE_TEXT[st] ?? st, str(row.priority, 12), str(row.ownerSlot, 41), str(row.deadlineUtc, 30), `${str(row.findingId, 60)} / ${str(row.projectId, 20)}`, str(row.instructionsKey, 81)]) tr.appendChild(el(doc, 'td', { style: CELL }, v));
        const td = el(doc, 'td', { style: CELL }); if (st !== 'VERIFIED') { const b = el(doc, 'button', { type: 'button', 'data-ft-plan-edit': id, style: BTN }, 'Update plan'); b.addEventListener('click', () => openForm(row)); td.appendChild(b); } tr.appendChild(td); tb.appendChild(tr);
      }
      t.appendChild(tb); wrap.appendChild(t);
    }
    if (cursor) { const more = el(doc, 'button', { type: 'button', 'data-ft-plan-more': '1', style: BTN }, 'Load more'); more.addEventListener('click', () => { void load(true); }); wrap.appendChild(more); }
    body.replaceChildren(wrap);
  }
  function openForm(row: Record<string, any> | null, itemId = ''): void {
    formHost.replaceChildren(); status.textContent = '';
    const f = el(doc, 'form', { 'aria-label': row ? 'Update remediation plan' : 'New remediation plan', 'data-ft-plan-form': row ? 'UPDATE' : 'NEW', style: 'margin:10px 0;border-top:1px solid var(--ft-border-strong);padding-top:8px;' });
    f.appendChild(el(doc, 'h4', { style: 'margin:0 0 4px 0;font-size:14px;' }, row ? 'Update remediation plan' : 'New remediation plan'));
    const item = el(doc, 'input', { type: 'text', autocomplete: 'off', maxlength: '40', name: 'reviewItemId' }); (item as HTMLInputElement).value = row ? str(row.reviewItemId, 50) : itemId; if (row) item.setAttribute('readonly', 'readonly');
    field(doc, f, 'ft-plan-item', 'Review item id', item, 'Starts with rvw_. The item must already have a "remediation planned" decision.');
    const stat = el(doc, 'select', { name: 'status' }); for (const s of PLAN_STATUSES) stat.appendChild(el(doc, 'option', { value: s }, STATE_TEXT[s])); if (row && (PLAN_STATUSES as readonly string[]).includes(str(row.storedStatus, 30))) (stat as HTMLSelectElement).value = str(row.storedStatus, 30);
    field(doc, f, 'ft-plan-status', 'Status', stat, 'Verified and Verification failed are set only by independent verification, so they are not offered here. A first plan starts as Open.');
    const owner = el(doc, 'input', { type: 'text', autocomplete: 'off', maxlength: '41', name: 'ownerSlot' }); (owner as HTMLInputElement).value = row ? str(row.ownerSlot, 41) : ''; field(doc, f, 'ft-plan-owner', 'Owner (team or role label)', owner, 'For example jira-platform. Not a person\'s name or email.');
    const pri = el(doc, 'select', { name: 'priority' }); for (const p of PLAN_PRIORITIES) pri.appendChild(el(doc, 'option', { value: p }, p)); if (row && (PLAN_PRIORITIES as readonly string[]).includes(str(row.priority, 12))) (pri as HTMLSelectElement).value = str(row.priority, 12); field(doc, f, 'ft-plan-priority', 'Priority', pri);
    const due = el(doc, 'input', { type: 'date', name: 'deadline' }); (due as HTMLInputElement).value = row ? str(row.deadlineUtc, 10) : ''; field(doc, f, 'ft-plan-due', 'Due date (end of day, UTC)', due, 'Must be in the future; the maximum depends on the priority and is checked by the server.');
    const instr = el(doc, 'input', { type: 'text', autocomplete: 'off', maxlength: '81', name: 'instructionsKey' }); (instr as HTMLInputElement).value = row ? str(row.instructionsKey, 81) : ''; field(doc, f, 'ft-plan-instr', 'Instructions key', instr, 'A short catalogue key such as access.remove-public-browse (lower case, dots allowed).');
    const err = el(doc, 'p', { role: 'alert', 'aria-live': 'assertive', 'data-ft-plan-error': '1', style: 'font-size:12px;margin:2px 0;' }), confirmHost = el(doc, 'div');
    f.append(el(doc, 'button', { type: 'submit', style: BTN }, 'Review plan'), err, confirmHost);
    f.addEventListener('submit', (e) => {
      e.preventDefault(); err.textContent = ''; confirmHost.replaceChildren();
      const v = { reviewItemId: (item as HTMLInputElement).value.trim(), status: (stat as HTMLSelectElement).value, ownerSlot: (owner as HTMLInputElement).value.trim(), priority: (pri as HTMLSelectElement).value, date: (due as HTMLInputElement).value, instructionsKey: (instr as HTMLInputElement).value.trim() };
      const problems: string[] = [];
      if (!ITEM.test(v.reviewItemId)) problems.push('The review item id must look like rvw_ followed by 32 hex characters.');
      if (!OWNER.test(v.ownerSlot) || v.ownerSlot.includes('@')) problems.push('The owner must be a team or role label: lower case letters, digits, - or _, starting with a letter (no names or emails).');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || Number.isNaN(Date.parse(`${v.date}T23:59:59.000Z`))) problems.push('Choose a due date.'); else if (Date.parse(`${v.date}T23:59:59.000Z`) <= Date.now()) problems.push('The due date must be in the future.');
      if (!INSTR.test(v.instructionsKey)) problems.push('The instructions key must be lower case letters, digits, dot, dash or underscore, 3 to 81 characters, starting with a letter.');
      if (problems.length) { err.textContent = problems.join(' '); return; }
      const deadlineUtc = `${v.date}T23:59:59.000Z`; const fp = JSON.stringify([v.reviewItemId, v.status, v.ownerSlot, v.priority, deadlineUtc, v.instructionsKey]);
      confirmHost.replaceChildren(renderConfirm(doc, {
        summary: [`Item ${v.reviewItemId}`, `Status ${STATE_TEXT[v.status]}, priority ${v.priority}`, `Owner ${v.ownerSlot}, due ${v.date} (UTC)`, `Instructions ${v.instructionsKey}`],
        consequences: ['The plan is appended to the item\'s record as you, with your pseudonymous reference; earlier versions stay in the history. If the deadline passes without verification the plan shows as Overdue.', 'Saving needs an active licence and approved identity persistence. Nothing is sent until you confirm.'],
        confirmLabel: 'Confirm and save plan', onCancel: () => { confirmHost.replaceChildren(); status.textContent = 'Cancelled. Nothing was saved.'; },
        onConfirm: async () => {
          status.textContent = 'Checking the item...';
          const known = row ? str(row.recordId, 60) : '';   // the plan record the administrator was looking at ('' = no plan yet)
          const probe = async (): Promise<{ count: number } | { fail: any; stale?: boolean }> => {
            let h: any; try { h = await invoke('ft_getItemStatus_v1', { reviewItemId: v.reviewItemId }); } catch { h = null; }
            if (!(h && h.ok === true && h.data && Number.isInteger(h.data.recordCount))) return { fail: h };
            const cur = h.data.remediation && typeof h.data.remediation.recordId === 'string' ? h.data.remediation.recordId : '';
            return cur === known ? { count: h.data.recordCount as number } : { fail: null, stale: true };
          };
          const send = (head: number): Promise<any> => invoke('ft_saveRemediation_v1', { reviewItemId: v.reviewItemId, status: v.status, ownerSlot: v.ownerSlot, deadlineUtc, priority: v.priority, instructionsKey: v.instructionsKey, expectedHeadVersion: head, idempotencyKey: key.for(fp) });
          let p = await probe();
          if ('stale' in p && p.stale) { status.textContent = REASON_TEXT.VERSION_CONFLICT; await load(); return; }
          if ('fail' in p) { status.textContent = `${textOf(p.fail, 'The item could not be read, so nothing was saved.')}${isTransient(p.fail) ? ' Confirm again to retry.' : ''}`; return; }
          status.textContent = 'Saving...';
          let r: any; try { r = await send(p.count); } catch { r = null; }
          // The ledger version counts commits, the record count counts records: when they differ the server answers VERSION_CONFLICT with the real head. Adopt it ONLY if the plan record is still the one the
          // administrator reviewed (checked again just now); any other change is a true conflict and nothing is retried.
          if (r && r.ok === false && r.code === 'VERSION_CONFLICT' && Number.isInteger(r.headVersion)) { p = await probe(); if ('count' in p) { try { r = await send(r.headVersion as number); } catch { r = null; } } else { status.textContent = REASON_TEXT.VERSION_CONFLICT; await load(); return; } }
          if (r && r.ok === true && r.data) { key.release(); formHost.replaceChildren(); await load(false, r.data.status === 'REPLAY' ? 'This exact plan was already saved; nothing changed.' : `Plan saved for ${v.reviewItemId}. It is now ${STATE_TEXT[v.status]}, due ${v.date}.`); return; }
          if (!isTransient(r) || (r && r.status === 'CONFLICT')) key.release();
          status.textContent = `${textOf(r, 'The plan could not be saved. Nothing was changed.')}${r && r.status === 'CONFLICT' ? '' : isTransient(r) ? ' Confirm again to retry: a repeat will not save twice.' : ''}`;
          if (r && r.status === 'CONFLICT') { await load(false, textOf(r, '')); }
        },
      }));
    });
    formHost.appendChild(f);
  }
  host.addEventListener('ft-plan-remediation', (e: Event) => { const id = (e as CustomEvent).detail && (e as CustomEvent).detail.reviewItemId; if (typeof id === 'string' && ITEM.test(id)) openForm(null, id); });
  void load();
  return { reload: () => load(), open: (id: string) => openForm(null, ITEM.test(id) ? id : '') };
}
