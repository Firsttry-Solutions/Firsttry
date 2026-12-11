/**
 * Role management (R76 final closure, GOVB): who may review, approve, manage exceptions, manage remediation and audit on behalf of the administrators. Reads the ledger with ft_listRoles_v1 (history, never a
 * person's account id), grants with ft_assignRole_v1 and revokes with ft_revokeRole_v1. EVERY decision is the server's: administrator check, licence, identity persistence (a grant names a person, so it is
 * refused unless the customer has approved identity persistence), separation of duties (one person cannot hold REVIEWER/EXCEPTION_MANAGER/REMEDIATION_MANAGER and APPROVER), the 90-day maximum and the
 * ledger cap. This panel validates only the shape the server also validates (so a mistake is caught before a round trip), requires a review-then-confirm step, keeps one request id per unchanged
 * submission (a retry is a REPLAY, never a second grant) and shows the server's outcome. Revoking and reading stay available in every licence state; only granting needs the licence.
 */
import { BTN, CELL, SECTION, SubmissionKey, TABLE, arr, el, field, isTransient, refuseNote, refusalText, renderConfirm, stateNote, str, type GovInvoke } from './adminCommon';

const ACCOUNT = /^[A-Za-z0-9:_.-]{1,128}$/;
const SLOT = /^[A-Z_]{3,30}$/;
const SLOT_TEXT: Readonly<Record<string, string>> = {
  REVIEWER: 'Reviewer: records review decisions on items assigned to them.', APPROVER: 'Approver: second-person approval of a decision (a different person from the reviewer).',
  EXCEPTION_MANAGER: 'Exception manager: creates, renews and revokes time-boxed accepted-risk exceptions.', REMEDIATION_MANAGER: 'Remediation manager: records remediation plans and independent verification.',
  AUDITOR: 'Auditor: read-only access to campaigns and audit history.',
};
const REASON_TEXT: Readonly<Record<string, string>> = {
  IDENTITY_PERSISTENCE_NOT_APPROVED: 'Granting a role names a person, so it needs identity persistence to be approved for this installation. Approve it in the identity settings first; nothing was granted.',
  ALREADY_ASSIGNED: 'This person already holds this role now. Nothing was changed.',
  SAME_ACTOR_IN_INCOMPATIBLE_SLOTS: 'Separation of duties: one person cannot hold an approver role together with a reviewer, exception-manager or remediation-manager role. Nothing was granted.',
  NO_ACTIVE_ASSIGNMENT: 'This person has no active assignment of this role (it may already be revoked or expired). Nothing was changed.',
  LEDGER_FULL: 'The role ledger is full (revoked and expired entries stay as history). Nothing was granted; contact support.',
  DURATION_INVALID: 'The duration must be a whole number of days from 1 to the maximum shown.',
  ASSIGNEE_INVALID: 'The Jira account id was not accepted.',
  CONFLICT: 'The role ledger changed while you were working. Nothing was changed; the list was reloaded, review it and try again.',
};
const outcomeText = (r: any, fallback: string): string => {
  const reason = r && Array.isArray(r.reasons) ? r.reasons.find((x: unknown) => typeof x === 'string' && REASON_TEXT[x as string]) : undefined;
  return REASON_TEXT[reason as string] || (r && typeof r.code === 'string' ? REASON_TEXT[r.code] : '') || refusalText(r, fallback);
};
const STATUS: Readonly<Record<string, string>> = { ACTIVE: '+ Active', EXPIRED: '- Expired', REVOKED: 'x Revoked', NOT_STARTED: '. Not started' };

export function mountRolesPanel(host: HTMLElement, invoke: GovInvoke, doc: Document = document): { reload: () => Promise<void> } {
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-roles-title', 'data-ft-roles': '1', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-roles-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Delegated roles: who may review and approve'));
  const body = el(doc, 'div', { 'data-ft-roles-body': '1' }); const status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-roles-status': '1', style: 'font-size:12px;margin:4px 0;' });
  root.append(body, status); host.appendChild(root);
  const grantKey = new SubmissionKey('role-grant'), revokeKey = new SubmissionKey('role-revoke');

  async function load(message = ''): Promise<void> {
    stateNote(doc, body, 'Loading...', 'LOADING');
    let r: any; try { r = await invoke('ft_listRoles_v1', {}); } catch { r = null; }
    if (!r || r.ok === false || !r.data || !Array.isArray(r.data.assignments)) { refuseNote(doc, body, r, 'The role list could not be loaded.', () => { void load(); }); return; }
    draw(r.data); if (message) status.textContent = message;
  }
  function draw(d: any): void {
    const wrap = el(doc, 'div', { 'data-ft-state': arr(d.assignments).length === 0 ? 'EMPTY' : 'READY' });
    wrap.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, str(d.text, 600)));
    wrap.appendChild(el(doc, 'p', { 'data-ft-roles-count': '1', style: 'font-size:12px;margin:2px 0;font-weight:600;' }, `${Number(d.active) || 0} active assignment(s); ledger version ${Number(d.ledgerVersion) || 0}; ${Number(d.capacity && d.capacity.used) || 0} of ${Number(d.capacity && d.capacity.max) || 0} ledger entries used.`));
    const slots: string[] = arr(d.catalogue && d.catalogue.slots).map((s) => str(s && s.slot, 30)).filter((s) => SLOT.test(s));
    const maxDays = Number(d.catalogue && d.catalogue.maxDurationDays) || 90;
    const pairs: string[][] = arr(d.catalogue && d.catalogue.incompatiblePairs);
    const ul = el(doc, 'ul', { 'data-ft-roles-slots': '1', style: 'margin:4px 0 4px 18px;padding:0;font-size:13px;' });
    for (const s of slots) ul.appendChild(el(doc, 'li', {}, SLOT_TEXT[s] ?? `${s}: ${arr((arr(d.catalogue.slots).find((x) => x && x.slot === s) || {}).allows).join(', ')}`));
    wrap.appendChild(ul);
    if (pairs.length) wrap.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, `Never held by the same person together: ${pairs.map((p) => `${str(p[0], 30)} + ${str(p[1], 30)}`).join('; ')}.`));
    if (arr(d.assignments).length === 0) wrap.appendChild(el(doc, 'p', { style: 'font-size:13px;margin:6px 0;' }, 'No role has been delegated. Only Jira administrators can review, approve, manage exceptions and manage remediation.'));
    else {
      const t = el(doc, 'table', { style: TABLE, 'aria-label': 'Role assignments, newest first' }); const hr = el(doc, 'tr');
      for (const h of ['Assignment', 'Role', 'Person (reference)', 'Status', 'Granted', 'Expires', 'Revoked']) hr.appendChild(el(doc, 'th', { scope: 'col', style: CELL }, h)); t.appendChild(el(doc, 'thead')).appendChild(hr);
      const tb = el(doc, 'tbody');
      for (const a of arr(d.assignments).slice(0, 100)) {
        if (!a || !SLOT.test(str(a.slot, 30))) continue; const tr = el(doc, 'tr', { 'data-ft-status': str(a.status, 20), 'data-ft-assignment': str(a.assignmentId, 20) });
        for (const v of [str(a.assignmentId, 20), str(a.slot, 30), str(a.personRef, 20), STATUS[str(a.status, 20)] ?? str(a.status, 20), str(a.grantedAtUtc, 30), str(a.expiresAtUtc, 30), a.revokedAtUtc ? str(a.revokedAtUtc, 30) : '-']) tr.appendChild(el(doc, 'td', { style: CELL }, v));
        tb.appendChild(tr);
      }
      t.appendChild(tb); wrap.appendChild(t);
      wrap.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, 'The same reference means the same person. Account ids are never stored or shown; to revoke, enter the person\'s Jira account id again below.'));
    }
    wrap.appendChild(form('grant', slots, maxDays)); wrap.appendChild(form('revoke', slots, maxDays));
    body.replaceChildren(wrap);
  }
  function form(kind: 'grant' | 'revoke', slots: string[], maxDays: number): HTMLElement {
    const f = el(doc, 'form', { 'aria-label': kind === 'grant' ? 'Grant a role' : 'Revoke a role', 'data-ft-roles-form': kind, style: 'margin:10px 0;border-top:1px solid var(--ft-border-strong);padding-top:8px;' });
    f.appendChild(el(doc, 'h4', { style: 'margin:0 0 4px 0;font-size:14px;' }, kind === 'grant' ? 'Grant a role' : 'Revoke a role'));
    const account = el(doc, 'input', { type: 'text', autocomplete: 'off', maxlength: '128', name: 'accountId' }); field(doc, f, `ft-roles-${kind}-account`, 'Jira account id of the person', account, 'Find it in the person\'s Jira profile URL. A name or email address is not accepted.');
    const slot = el(doc, 'select', { name: 'slot' }); for (const s of slots) slot.appendChild(el(doc, 'option', { value: s }, s)); field(doc, f, `ft-roles-${kind}-slot`, 'Role', slot);
    let days: HTMLInputElement | null = null;
    if (kind === 'grant') { days = el(doc, 'input', { type: 'number', min: '1', max: String(maxDays), step: '1', name: 'durationDays' }); days.value = String(maxDays); field(doc, f, 'ft-roles-grant-days', `Duration in days (1 to ${maxDays}; it ends automatically)`, days); }
    const slotOpts = (): string => (slot as HTMLSelectElement).value;
    const confirmHost = el(doc, 'div', { 'data-ft-confirm-host': '1' });
    const review = el(doc, 'button', { type: 'submit', style: BTN }, kind === 'grant' ? 'Review grant' : 'Review revocation');
    const err = el(doc, 'p', { role: 'alert', 'aria-live': 'assertive', 'data-ft-roles-error': '1', style: 'font-size:12px;margin:2px 0;' });
    f.append(review, err, confirmHost);
    f.addEventListener('submit', (e) => {
      e.preventDefault(); err.textContent = ''; for (const c of Array.from(body.querySelectorAll('[data-ft-confirm-host]'))) c.replaceChildren();   // one review at a time: a pending review of the other form is closed
      const acct = (account as HTMLInputElement).value.trim(); const s = slotOpts(); const n = days ? Number(days.value) : null;
      if (!ACCOUNT.test(acct)) { err.textContent = 'Enter the person\'s Jira account id (letters, digits, : _ . -, up to 128). A name or email address is not accepted.'; return; }
      if (!SLOT.test(s) || !slots.includes(s)) { err.textContent = 'Choose a role.'; return; }
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > maxDays)) { err.textContent = `The duration must be a whole number of days from 1 to ${maxDays}.`; return; }
      const fp = JSON.stringify([acct, s, n]); const keys = kind === 'grant' ? grantKey : revokeKey;
      const summary = kind === 'grant' ? [`Grant ${s} to Jira account ${acct}`, `For ${n} day(s); it ends by itself`] : [`Revoke ${s} from Jira account ${acct}`];
      const consequences = kind === 'grant'
        ? ['The person can use this role from their very next request. You stay accountable for the grant: it is recorded with your pseudonymous reference and shown in the audit history.', 'Granting needs an active licence and approved identity persistence. Nothing is sent until you confirm.']
        : ['The person loses this role on their very next request. The assignment stays in the history. Revoking is always available, whatever the licence state.'];
      confirmHost.replaceChildren(renderConfirm(doc, {
        summary, consequences, confirmLabel: kind === 'grant' ? 'Confirm and grant' : 'Confirm and revoke', onCancel: () => { confirmHost.replaceChildren(); status.textContent = 'Cancelled. Nothing was changed.'; },
        onConfirm: async () => {
          status.textContent = kind === 'grant' ? 'Granting...' : 'Revoking...';
          const payload: Record<string, unknown> = { requestId: keys.for(fp), accountId: acct, slot: s }; if (kind === 'grant') payload.durationDays = n;
          let r: any; try { r = await invoke(kind === 'grant' ? 'ft_assignRole_v1' : 'ft_revokeRole_v1', payload); } catch { r = null; }
          if (r && r.ok === true && r.data) {
            keys.release(); confirmHost.replaceChildren(); (account as HTMLInputElement).value = '';
            await load(r.data.status === 'REPLAY' ? 'This exact request was already applied; nothing changed.' : `${kind === 'grant' ? 'Role granted' : 'Role revoked'} (assignment ${str(r.data.assignmentId, 20)}). It takes effect on the person's next request.`);
            return;
          }
          if (!isTransient(r)) keys.release();   // a definitive refusal ends this operation; a transient failure keeps the key so a retry is a replay
          status.textContent = `${outcomeText(r, kind === 'grant' ? 'The role could not be granted. Nothing was changed.' : 'The role could not be revoked. Nothing was changed.')}${isTransient(r) ? ' You can confirm again: a repeat will not grant twice.' : ''}`;
          if (r && r.code === 'CONFLICT') await load(outcomeText(r, ''));
        },
      }));
    });
    return f;
  }
  void load();
  return { reload: () => load() };
}
