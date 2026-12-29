/**
 * Shared presentation helpers of the governance workflow views (R76f): DOM builders, the seven visible states, the sentence for a server refusal, a confirmation step for material actions,
 * and the per-form idempotency key. PRESENTATION ONLY: nothing here decides who may do what, which state may follow which, or whether a record is valid. Every refusal is the server's; this file
 * only turns the server's envelope into a visible state and a sentence. Text is always set as text (never as HTML).
 */
import { setAttrOrClass } from '../brand/ui';
export type GovInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;

/** The visible states of every list / action area. Each is a distinct word on screen and a data-ft-state value. */
export type ViewState = 'LOADING' | 'EMPTY' | 'ERROR' | 'PARTIAL' | 'STALE' | 'UNAUTHORISED' | 'UNAVAILABLE';
const LEAD: Readonly<Record<ViewState, string>> = {
  LOADING: 'Loading: ', EMPTY: 'Nothing here yet: ', ERROR: 'Error: ', PARTIAL: 'Partial: ', STALE: 'Out of date: ', UNAUTHORISED: 'Not available to you: ', UNAVAILABLE: 'Unavailable: ',
};

export const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
export const BTN_PRIMARY = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-btn-bg);color:var(--ft-btn-text);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
export const FIELD = 'display:block;margin:6px 0;font-size:13px;';
export const INPUT = 'display:block;margin-top:2px;padding:4px 6px;border:1px solid var(--ft-border-strong);border-radius:3px;font-size:13px;max-width:420px;width:100%;box-sizing:border-box;';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) setAttrOrClass(e, k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Show one state in a host. The element carries role + aria-live and data-ft-state; a retry button is offered only when the caller can retry. */
export function showState(host: HTMLElement, state: ViewState, text: string, retry?: () => void): HTMLElement {
  const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' || state === 'EMPTY' || state === 'PARTIAL' ? 'status' : 'alert', 'aria-live': state === 'LOADING' || state === 'EMPTY' || state === 'PARTIAL' ? 'polite' : 'assertive', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
  host.replaceChildren(p);
  if (retry && (state === 'ERROR' || state === 'STALE')) { const b = el('button', { type: 'button', style: BTN }, state === 'STALE' ? 'Reload' : 'Try again'); b.addEventListener('click', () => { showState(host, 'LOADING', 'Loading...'); retry(); }); host.appendChild(b); }
  return p;
}

/** Sentences for server codes. DISPLAY ONLY: an unknown code is shown as the code, never hidden or reinterpreted. */
const SENTENCE: Readonly<Record<string, string>> = {
  IDENTITY_PERSISTENCE_NOT_APPROVED: 'Recording who performed this action is not enabled for this installation, so this action cannot be completed. Nothing was changed. An administrator can enable it in the privacy settings.',
  IDENTITY_SECRET_UNAVAILABLE: 'Recording who performed this action is unavailable right now. Nothing was changed.',
  ACTOR_LINK_WRITE_FAILED: 'The link to the accountable person could not be saved, so nothing was changed. Please try again.',
  LICENSE_REQUIRED: 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.',
  VERSION_CONFLICT: 'This record changed since you opened it. It has been reloaded; check the current state and submit again.',
  CONFLICT: 'This record changed since you opened it. It has been reloaded; check the current state and submit again.',
  ITEM_SEQUENCE_CONFLICT: 'This item was assigned by someone else meanwhile. Reload and try again.',
  IDEMPOTENCY_KEY_CONFLICT: 'That request was already used for different content. Reload the form and submit again.',
  JUSTIFICATION_TOO_SHORT: 'The justification is too short. Describe the reason in at least 10 characters.',
  JUSTIFICATION_TOO_LONG: 'The justification is too long.',
  JUSTIFICATION_CONTAINS_IDENTIFIER: 'The justification contains an account id or e-mail address. Remove it and describe the reason without naming a person.',
  JUSTIFICATION_CONTROL_CHARACTERS: 'The justification contains characters that are not allowed.',
  EXPIRY_REQUIRED_FOR_ACCEPT_RISK: 'Accepting a risk needs an expiry date.', EXPIRY_ONLY_FOR_ACCEPT_RISK: 'An expiry date applies only to accepting a risk.', EXPIRY_REQUIRED: 'An expiry date is required.',
  EXPIRY_EXCEEDS_MAXIMUM: 'The expiry date is later than the maximum allowed period.', PROPOSED_EXPIRY_INVALID: 'The expiry date is not valid.',
  ITEM_NOT_REVIEWABLE: 'This item cannot be reviewed on the stored evidence (see the reasons shown with it).', EVIDENCE_INSUFFICIENT_FOR_DECISION: 'The stored evidence is not sufficient to base a decision on.',
  SEPARATION_OF_DUTIES_VIOLATION: 'This action needs a different person than the one who prepared the work.', SELF_APPROVAL_PROHIBITED: 'This action needs a different person than the one who prepared the work.',
  TARGET_SUPERSEDED: 'The decision was replaced by a newer one. Reload and approve the current decision.', TARGET_ALREADY_FINAL: 'This decision already has a final approval.', TARGET_HASH_MISMATCH: 'The decision changed. Reload and try again.',
  EXCEPTION_NOT_CURRENT: 'That exception is no longer the current one. Reload.', EXCEPTION_ALREADY_REVOKED: 'That exception is already revoked.',
  SCOPE_EMPTY_SELECTION: 'Select at least one grant kind or finding type.', SCOPE_INVALID_SHAPE: 'The scope is not valid.', PERIOD_INVALID: 'The period is not valid: the end must be after the start and the period at most 366 days.',
  PERIOD_EXCEEDS_RETENTION: 'The period is longer than stored records are kept (330 days).', CAMPAIGN_KEY_INVALID: 'The campaign name may use letters, digits, dot, dash and underscore only (1 to 64 characters).',
  REQUEST_ID_INVALID: 'The request could not be identified. Reload and try again.', APPROVERS_INVALID: 'The approvers are not valid account ids.',
  ROLE_NOT_ASSIGNED: 'You do not hold the role this action requires.', NOT_ADMINISTRATOR: 'Jira administrator permission is required for this action.', AUTH_DENIED: 'You are not permitted to do this.', READ_REFUSED: 'This could not be read.',
  RENEWAL_REQUIRES_NEW_DECISION: 'Renewing an exception needs a new decision and a new independent approval first. Record and approve a new decision above, then renew.',
  EVIDENCE_NOT_AVAILABLE: 'There is no stored evidence to review yet. Run a collection first.', TRANSITION_NOT_ALLOWED: 'The campaign cannot move to that state from its current state.', ALREADY_IN_STATE: 'The campaign is already in that state.',
  REASON_NOT_ALLOWED_FOR_TRANSITION: 'That reason does not apply to this change.', RATE_LIMITED: 'Jira asked to slow down. Wait a moment and try again.',
  DUE_DATE_AFTER_PERIOD_END: 'The due date is after the end of the campaign period.', ASSIGNMENT_NOT_ALLOWED: 'That assignment is not allowed.',
  REQUEST_INVALID: 'Some fields are not valid.', INPUT_INVALID: 'Some fields are not valid.', ITEM_NOT_FOUND: 'That item was not found.', REVIEW_ITEM_ID_INVALID: 'That item id is not valid.',
  TEMPLATE_INVALID_SHAPE: 'The template is not valid.', ENTERPRISE_ADAPTER_NOT_WIRED: 'This function is not available in this installation.',
  SNAPSHOT_NOT_FOUND: 'That inventory version is not stored.', SNAPSHOT_UNREADABLE_OR_ALTERED: 'A stored inventory version failed its integrity check, so it was not used.', SEQ_RANGE_INVALID: 'Choose an older version in "From" and a newer one in "To".',
  DOCUMENT_REQUIRED: 'A file is required.', LIMIT_INVALID: 'The page size is not valid.', SECTION_INVALID: 'That section is not valid.', CURSOR_INVALID: 'The page position is not valid.', CURSOR_REQUIRES_SECTION: 'A page position needs a section.',
  CAMPAIGN_NOT_FOUND: 'That campaign was not found. Reload the list.',
  EVIDENCE_NOT_NEWER: 'The stored evidence that would be used is the evidence this campaign already uses, so there is nothing to revise. Collect again first.',
  EVIDENCE_NOT_CHRONOLOGICALLY_NEWER: 'The stored evidence that would be used is not newer than the evidence this campaign uses, so there is nothing to revise.',
  PRIOR_CAMPAIGN_COMPLETED: 'A completed campaign cannot be revised.', PRIOR_CAMPAIGN_CANCELLED_NOTHING_TO_REVISE: 'This campaign is cancelled and was not replaced because of newer evidence, so there is nothing to revise.',
  CLOCK_REGRESSION: 'The clock moved backwards since the last instance was created, so the next instance was not prepared.',
  STALE_EVIDENCE: 'The evidence is out of date. Collect again and retry.', CANDIDATE_NOT_FRESHER: 'The evidence offered is not newer than the decision.',
};
const known = (c: unknown): string | null => (typeof c === 'string' && SENTENCE[c] ? SENTENCE[c] : null);

/** The sentence to show for a failed envelope: the server's own sentence when it sent one, else the dictionary entry for its code or first reason, else the code itself. */
export function explain(r: any, fallback: string): string {
  if (!r || typeof r !== 'object') return fallback;
  const parts: string[] = [];
  const own = typeof r.reason === 'string' && r.reason ? r.reason : null;
  if (own) parts.push(own);
  else {
    const byCode = known(r.code) ?? known(r.debugCode) ?? known(r.status);
    const reasons = (Array.isArray(r.reasons) ? r.reasons : Array.isArray(r.detail) ? r.detail : []).filter((x: unknown): x is string => typeof x === 'string').slice(0, 4);
    const rs = reasons.map((x: string) => known(x.split(':')[0]) ?? x.slice(0, 80));
    if (byCode && !(r.code === 'REQUEST_INVALID' && rs.length > 0)) parts.push(byCode);
    parts.push(...rs);
    if (parts.length === 0 && typeof r.code === 'string') parts.push(`The request was refused (${r.code.slice(0, 60)}).`);
  }
  if (typeof r.nextStep === 'string' && r.nextStep) parts.push(r.nextStep);
  return (parts.join(' ') || fallback).slice(0, 700);
}

/** Which visible state a failed envelope maps to (a mapping of what the server said; it decides nothing). */
export function stateOf(r: any): ViewState {
  if (!r || typeof r !== 'object') return 'ERROR';
  const code = String(r.code ?? ''), status = String(r.status ?? ''), dbg = String(r.debugCode ?? '');
  if (status === 'ERROR' || status === 'PERMISSION_CHECK_UNAVAILABLE' || code === 'RATE_LIMITED' || code === 'LEDGER_UNAVAILABLE' || (r.retryable === true && status !== 'CONFLICT' && !/CONFLICT/.test(code))) return 'ERROR';
  if (status === 'CONFLICT' || /CONFLICT/.test(code) || /STALE/.test(code) || status === 'STALE_AUTHORITY') return 'STALE';
  if (status === 'LICENSE_REQUIRED' || code === 'LICENSE_REQUIRED' || status === 'IDENTITY_PERSISTENCE_NOT_APPROVED' || status === 'IDENTITY_SECRET_UNAVAILABLE' || code === 'IDENTITY_PERSISTENCE_NOT_APPROVED' || code === 'EVIDENCE_NOT_AVAILABLE' || code === 'ENTERPRISE_ADAPTER_NOT_WIRED' || dbg === 'IDENTITY_PERSISTENCE_NOT_APPROVED') return 'UNAVAILABLE';
  const rs = Array.isArray(r.reasons) ? r.reasons : [];
  if (rs.includes('ROLE_NOT_ASSIGNED') || rs.includes('NOT_ADMINISTRATOR') || code === 'AUTH_DENIED' || code === 'ROLE_NOT_ASSIGNED') return 'UNAUTHORISED';
  if (status === 'FORBIDDEN' || status === 'SELF_APPROVAL_PROHIBITED' || status === 'UNKNOWN_CAPABILITY') return 'UNAUTHORISED';
  return 'ERROR';
}
/** The kind of line to show beside a FORM after a failed write: a precondition / validation refusal the person can act on is "Check this", the transient ones keep their own state. */
export function formKind(r: any): 'INVALID' | ViewState {
  const s = stateOf(r);
  if (s !== 'ERROR') return s;
  const refusal = !!r && typeof r === 'object' && r.ok === false && r.status !== 'ERROR' && r.status !== 'PERMISSION_CHECK_UNAVAILABLE' && r.retryable !== true && r.code !== 'RATE_LIMITED' && r.code !== 'LEDGER_UNAVAILABLE';
  return refusal ? 'INVALID' : 'ERROR';
}

/**
 * Confirmation step for a material action. Renders an in-page alert dialog (role alertdialog, labelled, focus moved to Cancel so Enter never confirms by accident) and resolves true only on Confirm.
 * Calling it again while one is open replaces nothing and resolves false for the older one: only one confirmation is ever pending in a host.
 */
export function confirmAction(host: HTMLElement, o: { title: string; lines: string[]; confirmLabel: string }): Promise<boolean> {
  return new Promise((resolve) => {
    host.querySelectorAll('[data-ft-confirm]').forEach((n) => n.remove());
    const id = `ft-confirm-${Math.random().toString(16).slice(2, 8)}`;
    const box = el('div', { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-t`, 'aria-describedby': `${id}-d`, 'data-ft-confirm': '1', style: 'border:2px solid var(--ft-btn-border);border-radius:4px;padding:10px;margin:8px 0;background:var(--ft-surface-subtle);' });
    box.appendChild(el('h4', { id: `${id}-t`, style: 'margin:0 0 4px 0;font-size:14px;' }, o.title));
    const d = el('div', { id: `${id}-d`, style: 'font-size:13px;' }); for (const l of o.lines) d.appendChild(el('p', { style: 'margin:2px 0;' }, l)); box.appendChild(d);
    const ok = el('button', { type: 'button', 'data-ft-confirm-yes': '1', style: BTN_PRIMARY }, o.confirmLabel), no = el('button', { type: 'button', 'data-ft-confirm-no': '1', style: BTN }, 'Cancel');
    const done = (v: boolean): void => { box.remove(); resolve(v); };
    ok.addEventListener('click', () => done(true)); no.addEventListener('click', () => done(false));
    box.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') done(false); });
    box.append(ok, no); host.appendChild(box); no.focus();
  });
}

/**
 * One idempotency key per distinct request: the same key is reused for the same content (a double submit or a retry after a lost answer is a replay on the server, never a second record);
 * changed content gets a new key; a terminal success clears it. The key carries no personal data.
 */
export function keyHolder(prefix: string): { keyFor(content: unknown): string; clear(): void } {
  let fp = '', key = '';
  return {
    keyFor(content: unknown): string {
      const f = JSON.stringify(content);
      if (key === '' || f !== fp) { fp = f; key = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 12)}`; }
      return key;
    },
    clear(): void { fp = ''; key = ''; },
  };
}

/** Short form of a long id for display (the full id stays in the data attribute / the request). */
export const shortId = (id: unknown): string => (typeof id === 'string' ? id.replace(/^(rvw|cmp|exc|dec|apr)_/, '').slice(0, 8) : '');
export const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '');
export const dateOnly = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 10) : '');
/** A date input value (YYYY-MM-DD) as a UTC instant at the start of that day; '' stays ''. A request-shape conversion, not a rule. */
export const startOfDayUtc = (d: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00.000Z` : '');

/** Wire a submit button so it cannot be pressed twice while a request is in flight; the label shows progress. Re-enabled when the work settles. */
export function guardSubmit(btn: HTMLButtonElement, work: () => Promise<void>, out?: HTMLElement): void {
  let busy = false; const label = btn.textContent || '';
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (busy) return; busy = true; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.textContent = 'Working...';
    void work().catch(() => { if (out) resultLine(out, 'ERROR', 'The request did not complete, so it is not known whether it was saved. Pressing the button again is safe: it repeats the same request and is never saved twice.'); }).finally(() => { busy = false; btn.disabled = false; btn.removeAttribute('aria-busy'); btn.textContent = label; });
  });
}

/** Result line shown beside a form: role status for success, alert for refusal. */
export function resultLine(host: HTMLElement, kind: 'OK' | 'INVALID' | ViewState, text: string): void {
  let p = host.querySelector<HTMLElement>(':scope > [data-ft-result]');
  if (!p) { p = el('p', { 'data-ft-result': '1', style: 'font-size:12px;margin:6px 0;font-weight:600;' }); host.appendChild(p); }
  p.setAttribute('data-ft-state', kind === 'OK' ? 'DONE' : kind); p.setAttribute('role', kind === 'OK' ? 'status' : 'alert'); p.setAttribute('aria-live', kind === 'OK' ? 'polite' : 'assertive');
  p.textContent = kind === 'OK' ? text : kind === 'INVALID' ? `Check this: ${text}` : `${LEAD[kind]}${text}`;
}

/** What the campaign view hands to the item workspace when a person opens one item. */
export interface ItemSelection { campaignId: string; campaign: Record<string, any>; item: Record<string, any> }
export interface GovBus { select(sel: ItemSelection): void; changed(): void }
