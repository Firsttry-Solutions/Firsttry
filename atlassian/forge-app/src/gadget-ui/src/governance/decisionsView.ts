/**
 * Item workspace (R76f, workflow W6): one review item at a time. Shows the item's stored governance state (ft_getItemStatus_v1, ft_getOutcomeEvidenceRow_v1) and offers the writes the server allows:
 * record a decision with its justification, record an approval (approve, reject, escalate), request / renew / revoke an exception. RENDER AND CALL ONLY: who may decide, separation of duties,
 * the evidence the decision binds to, the expiry maximum, the identity-persistence refusal and the licence check are all decided server-side and shown here as the server's sentence. Every write
 * asks for confirmation, is single-flight and carries one idempotency key per distinct request (a double press or a retry is a replay). The head version the write expects comes from the read.
 */
import { BTN, BTN_PRIMARY, FIELD, INPUT, confirmAction, dateOnly, el, explain, guardSubmit, keyHolder, resultLine, shortId, showState, stateOf, formKind, str, type GovBus, type GovInvoke, type ItemSelection } from './common';

const OUTCOMES: ReadonlyArray<[string, string]> = [['CONFIRM_ACCESS', 'Confirm the access is intended'], ['REVOKE_REQUESTED', 'Request that the access is revoked'], ['ACCEPT_RISK', 'Accept the risk until an expiry date'], ['REMEDIATION_PLANNED', 'Remediation planned'], ['FALSE_POSITIVE', 'False positive'], ['DEFER', 'Defer (not a completed review)']];
const APPROVALS: ReadonlyArray<[string, string]> = [['APPROVED', 'Approve this decision'], ['REJECTED', 'Reject this decision'], ['ESCALATED', 'Escalate']];
const ESCALATIONS: ReadonlyArray<[string, string]> = [['NO_SEPARATE_APPROVER', 'No separate approver is available'], ['DISAGREEMENT', 'Reviewer and approver disagree'], ['OVERDUE', 'The review is overdue'], ['POLICY_QUESTION', 'A policy question']];
const REVOKE_REASONS: ReadonlyArray<[string, string]> = [['NO_LONGER_NEEDED', 'No longer needed'], ['RISK_REMEDIATED', 'The risk was fixed'], ['CREATED_IN_ERROR', 'Created in error']];
const ITEM = /^rvw_[0-9a-f]{32}$/;

export function mountItemWorkspace(host: HTMLElement, invoke: GovInvoke, bus: GovBus): { open(reviewItemId: string): void } {
  host.setAttribute('data-ft-item-workspace', '1');
  const root = el('section', { 'aria-labelledby': 'ft-ws-title', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-ws-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Decisions, approvals and exceptions'));
  const body = el('div', { 'aria-live': 'polite', 'data-ft-ws-body': '1' }); root.appendChild(body); host.appendChild(root);
  showState(body, 'EMPTY', 'Choose "Review this item" on a campaign item, or "Manage" on an exception, to record a decision, an approval or an exception here.');
  let current = '';

  const load = async (id: string, message?: { kind: 'OK' | 'STALE'; text: string }): Promise<void> => {
    current = id; showState(body, 'LOADING', 'Loading the item...');
    const [st, row] = await Promise.all([invoke('ft_getItemStatus_v1', { reviewItemId: id }), invoke('ft_getOutcomeEvidenceRow_v1', { reviewItemId: id })]);
    if (!(st && st.ok && st.data)) { showState(body, stateOf(st), explain(st, 'The item could not be loaded.'), () => { void load(id); }); return; }
    const status = st.data as Record<string, any>; const ev = row && row.ok && row.data ? (row.data as Record<string, any>) : null;
    const wrap = el('div', { 'data-ft-ws-item': id }); body.replaceChildren(wrap);
    if (message) { const m = el('div'); wrap.appendChild(m); resultLine(m, message.kind, message.text); }
    if (!ev) wrap.appendChild(el('p', { 'data-ft-state': 'PARTIAL', style: 'font-size:12px;' }, `Partial: the evidence row for this item could not be read (${explain(row, 'unavailable')}). Forms that need it are hidden.`));
    summary(wrap, status, ev);
    const head = Number(status.headVersion); const reload = (m: { kind: 'OK' | 'STALE'; text: string }): Promise<void> => load(id, m);
    if (ev) {
      decisionForm(wrap, status, ev, head, reload);
      if (status.decision) approvalForm(wrap, status, ev, head, reload);
      if (status.decision && ev.approval) exceptionForm(wrap, status, ev, head, reload);
      if (status.exception) revokeForm(wrap, status, head, reload);
    }
  };

  const summary = (wrap: HTMLElement, s: Record<string, any>, ev: Record<string, any> | null): void => {
    const d = el('div', { 'data-ft-ws-summary': '1', style: 'border:1px solid var(--ft-border);border-radius:3px;padding:6px;margin:6px 0;' });
    d.appendChild(el('h4', { style: 'margin:0 0 4px 0;font-size:14px;' }, `${str(s.findingId)} · project ${str(s.projectId)} · item ${shortId(s.reviewItemId)}`));
    const line = (t: string): void => { d.appendChild(el('p', { style: 'margin:2px 0;font-size:12px;' }, t)); };
    line(`Risk status: ${str(s.riskStatus)}${Array.isArray(s.riskReasons) && s.riskReasons.length > 0 ? ` (${s.riskReasons.filter((x: unknown) => typeof x === 'string').slice(0, 4).join(', ')})` : ''}. As of ${str(s.asOfUtc)}.`);
    line(s.decision ? `Decision: ${str(s.decision.outcome)} (${str(s.decision.state)}).` : 'No decision is recorded yet.');
    if (ev && ev.approval) line(`Approval: ${str(ev.approval.outcome)}${ev.independentApprovalEstablished ? ', independent' : ''}.`); else if (s.decision) line('No approval is recorded yet.');
    if (s.exception) line(`Exception: ${str(s.exception.lifecycle)}, starts ${dateOnly(s.exception.startsAtUtc)}, expires ${dateOnly(s.exception.expiresAtUtc)}, review by ${dateOnly(s.exception.reviewByUtc)}.`);
    if (s.remediation) line(`Remediation: ${str(s.remediation.state)}, owner slot ${str(s.remediation.ownerSlot)}, due ${dateOnly(s.remediation.deadlineUtc)}.`);
    if (s.verification) line(`Verification: ${str(s.verification.outcome)} (${str(s.verification.modeLabel)}).`);
    if (ev && ev.baselineEvidence) line(`Evidence: snapshot ${shortId(ev.baselineEvidence.snapshotId)}, collected ${str(ev.baselineEvidence.collectedAtUtc)}.`);
    wrap.appendChild(d);
  };

  const form = (wrap: HTMLElement, title: string, id: string): { f: HTMLFormElement; out: HTMLElement } => {
    const box = el('div', { 'data-ft-ws-form': id, style: 'margin:10px 0;' }); box.appendChild(el('h4', { style: 'margin:0 0 2px 0;font-size:14px;' }, title));
    const f = el('form', { novalidate: 'novalidate' }); f.addEventListener('submit', (e) => e.preventDefault()); const out = el('div'); box.append(f, out); wrap.appendChild(box); return { f, out };
  };
  const field = (label: string, input: HTMLElement): HTMLElement => { const l = el('label', { style: FIELD }); l.append(label, input); return l; };
  const select = (id: string, opts: ReadonlyArray<[string, string]>): HTMLSelectElement => { const s = el('select', { id, style: INPUT }); for (const [v, l] of opts) s.appendChild(el('option', { value: v }, l)); return s; };
  /** Shared tail of every write: ask, send with the idempotency key, show the outcome, reload on success or on a stale conflict. */
  const run = async (o: { out: HTMLElement; wrap: HTMLElement; keys: ReturnType<typeof keyHolder>; key: string; payload: Record<string, unknown>; confirm: { title: string; lines: string[]; label: string }; done: string; reload: (m: { kind: 'OK' | 'STALE'; text: string }) => Promise<void> }): Promise<void> => {
    const ok = await confirmAction(o.wrap, { title: o.confirm.title, lines: o.confirm.lines, confirmLabel: o.confirm.label });
    if (!ok) { resultLine(o.out, 'INVALID', 'Cancelled. Nothing was changed.'); return; }
    const r = await invoke(o.key, { ...o.payload, idempotencyKey: o.keys.keyFor(o.payload) });
    if (r && r.ok && r.data) {
      o.keys.clear(); bus.changed();
      const warn = Array.isArray(r.data.warnings) && r.data.warnings.includes('JUSTIFICATION_MAY_CONTAIN_PERSONAL_DATA') ? ' Warning: the justification may contain personal data; check it.' : '';
      await o.reload({ kind: 'OK', text: `${r.data.status === 'REPLAY' ? 'This was already recorded; nothing new was written.' : o.done}${warn}` }); return;
    }
    const sv = stateOf(r);
    if (sv === 'STALE') { bus.changed(); await o.reload({ kind: 'STALE', text: explain(r, 'The item changed since you opened it.') }); return; }
    resultLine(o.out, formKind(r), explain(r, 'Nothing was changed.'));
  };

  // ---- decision ----------------------------------------------------------------------------------------------------------------------------------
  const decisionForm = (wrap: HTMLElement, s: Record<string, any>, ev: Record<string, any>, head: number, reload: (m: { kind: 'OK' | 'STALE'; text: string }) => Promise<void>): void => {
    const { f, out } = form(wrap, s.decision ? 'Record a new decision (it replaces the current one; the history is kept)' : 'Record a decision', 'decision'); const keys = keyHolder('dec');
    const outcome = select('ft-dec-outcome', OUTCOMES), why = el('textarea', { id: 'ft-dec-why', rows: '3', maxlength: '2000', style: INPUT }), exp = el('input', { id: 'ft-dec-expiry', type: 'date', style: INPUT });
    const expL = field('Accepted until (needed to accept a risk)', exp); const sync = (): void => { expL.hidden = outcome.value !== 'ACCEPT_RISK'; }; outcome.addEventListener('change', sync); sync();
    const go = el('button', { type: 'submit', id: 'ft-dec-submit', style: BTN_PRIMARY }, 'Record decision');
    f.append(field('Decision', outcome), field('Justification (at least 10 characters; do not name people or paste account ids)', why), expL, go);
    guardSubmit(go, async () => {
      if (why.value.trim().length < 10) { resultLine(out, 'INVALID', 'Describe the reason in at least 10 characters.'); return; }
      if (outcome.value === 'ACCEPT_RISK' && !exp.value) { resultLine(out, 'INVALID', 'Accepting a risk needs an expiry date.'); return; }
      const payload: Record<string, unknown> = { reviewItemId: s.reviewItemId, findingId: s.findingId, projectId: s.projectId, outcome: outcome.value, justification: why.value.trim(), expectedEvidenceContentHash: ev.baselineEvidence && ev.baselineEvidence.contentHash, expectedHeadVersion: head };
      if (outcome.value === 'ACCEPT_RISK') payload.proposedExpiresAtUtc = `${exp.value}T00:00:00.000Z`;
      await run({ out, wrap, keys, key: 'ft_recordDecision_v1', payload, confirm: { title: `Record the decision "${outcome.selectedOptions[0].textContent}"?`, lines: ['It is recorded against the evidence shown above, with your justification, and is part of the audit trail.', 'You are recorded as the reviewer. If recording people is switched off for this installation, the server refuses and nothing is changed.'], label: 'Record decision' }, done: 'Decision recorded.', reload });
    }, out);
  };

  // ---- approval ------------------------------------------------------------------------------------------------------------------------------------
  const approvalForm = (wrap: HTMLElement, s: Record<string, any>, ev: Record<string, any>, head: number, reload: (m: { kind: 'OK' | 'STALE'; text: string }) => Promise<void>): void => {
    if (!ev.decision) return;
    const { f, out } = form(wrap, 'Approve, reject or escalate the current decision', 'approval'); const keys = keyHolder('apr');
    const outcome = select('ft-apr-outcome', APPROVALS), why = el('textarea', { id: 'ft-apr-why', rows: '2', maxlength: '2000', style: INPUT }), esc = select('ft-apr-escalation', ESCALATIONS);
    const whyL = field('Reason for rejecting (at least 10 characters)', why), escL = field('Reason for escalating', esc);
    const sync = (): void => { whyL.hidden = outcome.value !== 'REJECTED'; escL.hidden = outcome.value !== 'ESCALATED'; }; outcome.addEventListener('change', sync); sync();
    const go = el('button', { type: 'submit', id: 'ft-apr-submit', style: BTN_PRIMARY }, 'Record approval');
    f.append(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'The approver must be a different person than the reviewer. The server enforces this and says so if it is not the case.'), field('Outcome', outcome), whyL, escL, go);
    guardSubmit(go, async () => {
      if (outcome.value === 'REJECTED' && why.value.trim().length < 10) { resultLine(out, 'INVALID', 'Describe why you reject it in at least 10 characters.'); return; }
      const payload: Record<string, unknown> = { subjectKind: 'ITEM', subjectId: s.reviewItemId, targetRecordId: ev.decision.recordId, targetContentHash: ev.decision.contentHash, outcome: outcome.value, expectedHeadVersion: head };
      if (outcome.value === 'REJECTED') payload.reason = why.value.trim(); if (outcome.value === 'ESCALATED') payload.reasonCode = esc.value;
      await run({ out, wrap, keys, key: 'ft_recordApproval_v1', payload, confirm: { title: `${outcome.selectedOptions[0].textContent}?`, lines: [`The decision "${str(ev.decision.outcome)}" is the one that will be ${outcome.value === 'APPROVED' ? 'approved' : outcome.value === 'REJECTED' ? 'rejected' : 'escalated'}.`, 'You are recorded as the approver. An approval of a decision you prepared yourself is refused.'], label: 'Record approval' }, done: `Recorded: ${outcome.value.toLowerCase()}.`, reload });
    }, out);
  };

  // ---- exception (request / renew) -------------------------------------------------------------------------------------------------------------------
  const exceptionForm = (wrap: HTMLElement, s: Record<string, any>, ev: Record<string, any>, head: number, reload: (m: { kind: 'OK' | 'STALE'; text: string }) => Promise<void>): void => {
    const renewing = !!(s.exception && ev.exception && ev.exception.recordId);
    const { f, out } = form(wrap, renewing ? 'Renew the exception' : 'Request an exception (time-boxed acceptance)', 'exception'); const keys = keyHolder('exc');
    const why = el('textarea', { id: 'ft-exc-why', rows: '2', maxlength: '2000', style: INPUT }), exp = el('input', { id: 'ft-exc-expiry', type: 'date', style: INPUT }), by = el('input', { id: 'ft-exc-reviewby', type: 'date', style: INPUT });
    const go = el('button', { type: 'submit', id: 'ft-exc-submit', style: BTN_PRIMARY }, renewing ? 'Renew exception' : 'Request exception');
    f.append(field('Why the exception is needed (at least 10 characters)', why), field('Expires on (the system expires it automatically)', exp), field('Review by', by), go);
    guardSubmit(go, async () => {
      if (why.value.trim().length < 10) { resultLine(out, 'INVALID', 'Describe why the exception is needed in at least 10 characters.'); return; }
      if (!exp.value || !by.value) { resultLine(out, 'INVALID', 'Set the expiry date and the review-by date.'); return; }
      const payload: Record<string, unknown> = { reviewItemId: s.reviewItemId, decisionRecordId: ev.decision.recordId, approvalRecordId: ev.approval.recordId, justification: why.value.trim(), expiresAtUtc: `${exp.value}T00:00:00.000Z`, reviewByUtc: `${by.value}T00:00:00.000Z`, expectedHeadVersion: head };
      if (renewing) payload.renewsExceptionRecordId = ev.exception.recordId;
      await run({ out, wrap, keys, key: renewing ? 'ft_renewException_v1' : 'ft_createException_v1', payload, confirm: { title: `${renewing ? 'Renew' : 'Create'} the exception until ${exp.value}?`, lines: ['While it is in force the risk is shown as accepted. When it expires the risk shows as open again.', 'The maximum period and the approval requirement are enforced by the server.'], label: renewing ? 'Renew exception' : 'Create exception' }, done: renewing ? 'Exception renewed.' : 'Exception recorded.', reload });
    }, out);
  };

  const revokeForm = (wrap: HTMLElement, s: Record<string, any>, head: number, reload: (m: { kind: 'OK' | 'STALE'; text: string }) => Promise<void>): void => {
    const { f, out } = form(wrap, 'Revoke the exception', 'revoke'); const keys = keyHolder('rev');
    const why = select('ft-rev-reason', REVOKE_REASONS); const go = el('button', { type: 'submit', id: 'ft-rev-submit', style: BTN }, 'Revoke exception');
    f.append(field('Reason', why), go);
    guardSubmit(go, async () => {
      const payload = { reviewItemId: s.reviewItemId, exceptionRecordId: s.exception.recordId, reasonCode: why.value, expectedHeadVersion: head };
      await run({ out, wrap, keys, key: 'ft_revokeException_v1', payload, confirm: { title: 'Revoke this exception?', lines: ['The accepted risk becomes open again immediately. The exception and its history are kept.'], label: 'Revoke exception' }, done: 'Exception revoked.', reload });
    }, out);
  };

  return { open: (id: string) => { if (!ITEM.test(id)) { showState(body, 'ERROR', 'That item id is not valid.'); return; } void load(id).catch(() => showState(body, 'ERROR', 'The item could not be loaded.', () => { void load(current); })); } };
}

export const selectionItemId = (s: ItemSelection): string => str(s.item && s.item.itemId, 80);
