/**
 * Changes / baseline / acknowledge panel of the administrator gadget (R77 CR-14, A9 = D07, A10 = D08). Render and wiring only: every call goes through the injected invoke (the gadget's safeInvoke), every title, state word,
 * change row and disclosure is the server's (`display`), nothing is computed or claimed here, and text is always set as text. Nothing is requested until the administrator asks; no timers.
 *
 * States of the output area (data-ft-state): IDLE, LOADING, READY (compared, full), PARTIAL (compared, but notices / omitted items / a capped list limit what the list can say), STALE (the stored baseline or run can no longer be
 * read, or the change set moved under a write), NOT_AVAILABLE (nothing comparable is stored), DISABLED (server switch off), LICENCE (the licence refused), UNAUTHORISED (administrator permission or role refused), ERROR (with retry).
 * Writes (designate baseline, acknowledge) keep their own state on [data-ft-write-state]: IDLE, WORKING, APPLIED, REPLAY, STALE (conflict: nothing was written, refresh), LICENCE (reading stays available), UNAUTHORISED, REFUSED, ERROR.
 * A write needs a second click on an explicit confirmation button that names exactly what will be recorded; the acknowledgement is bound to the change-set hash that was shown and a person-name cannot be detected in the note.
 */
import { renderReview } from './components/ReviewPanel';

export type ChInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export interface ChDeps { readonly doc?: Document }
export type ChState = 'IDLE' | 'LOADING' | 'READY' | 'PARTIAL' | 'STALE' | 'NOT_AVAILABLE' | 'DISABLED' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
export type ChWriteState = 'IDLE' | 'WORKING' | 'APPLIED' | 'REPLAY' | 'STALE' | 'LICENCE' | 'UNAUTHORISED' | 'REFUSED' | 'ERROR';
const LEAD: Readonly<Record<ChState, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', PARTIAL: '', STALE: 'Out of date: ', NOT_AVAILABLE: 'Not available: ', DISABLED: 'Switched off: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', ERROR: 'Error: ' };
const REASONS: ReadonlyArray<readonly [string, string]> = [['EXPECTED_CHANGE', 'Expected change'], ['CHANGE_APPROVED_ELSEWHERE', 'Change approved elsewhere'], ['ACCEPTED_RISK', 'Accepted risk'], ['NOT_PERMISSION_RELEVANT', 'Not permission relevant']];
const RUN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const NOTE_MAX = 200;
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 8px 4px 0;';
const say = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : (r.reasons && r.reasons[0]) || r.code || r.reason))) || fallback).slice(0, 400);
/** Server codes that mean "what you were looking at moved": nothing was written and the view must be refreshed. */
const STALE_CODES: ReadonlySet<string> = new Set(['CONFLICT', 'CHANGE_SET_CHANGED', 'RUN_NOT_ELIGIBLE', 'RUN_NOT_READABLE', 'BASELINE_CHANGED', 'NOTHING_COMPARED', 'NO_BASELINE_DESIGNATED']);
const STALE_REASONS: ReadonlySet<string> = new Set(['BASELINE_NOT_READABLE', 'RUN_NOT_READABLE']);

/** Maps a failed envelope onto one panel state. Unknown failures are ERROR or UNAUTHORISED, never an empty success. */
export function classifyFailure(r: any): 'DISABLED' | 'LICENCE' | 'UNAUTHORISED' | 'STALE' | 'ERROR' | 'REFUSED' {
  if (!r || typeof r !== 'object') return 'ERROR';
  const code = String(r.code ?? ''), status = String(r.status ?? '');
  if (status === 'DISABLED' || code === 'DISABLED' || code === 'FEATURE_DISABLED') return 'DISABLED';
  if (status === 'LICENSE_REQUIRED') return 'LICENCE';
  if (status === 'FORBIDDEN' || status === 'SELF_APPROVAL_PROHIBITED' || status === 'UNKNOWN_CAPABILITY') return 'UNAUTHORISED';
  if (STALE_CODES.has(code) || status === 'STALE_AUTHORITY') return 'STALE';
  if (r.retryable === true || status === 'ERROR' || status === 'PERMISSION_CHECK_UNAVAILABLE') return 'ERROR';
  return 'REFUSED';
}

export function mountChangesPanel(host: HTMLElement, invoke: ChInvoke, deps: ChDeps = {}): { root: HTMLElement } {
  const doc = deps.doc ?? document;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
  const btn = (text: string, on: () => void): HTMLButtonElement => { const b = el('button', { type: 'button', style: BTN }, text); b.addEventListener('click', on); return b; };

  const root = el('section', { id: 'ft-changes-panel', 'aria-labelledby': 'ft-ch-title', 'data-ft-changes': '1', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;' });
  root.appendChild(el('h3', { id: 'ft-ch-title', style: 'margin:0 0 4px 0;font-size:15px;' }, 'Changes since last review'));
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;color:var(--ft-text-muted);' }, 'Read from the collections FirstTry has already stored. Nothing is collected here and nothing in Jira is changed. FirstTry sees that permission-relevant configuration changed between two collections, never who changed it. Group membership, nested groups and issue-level security are not read.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:4px 0;font-size:12px;', 'data-ft-ch-status': '1' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite' });
  const actions = el('div', { 'data-ft-ch-actions': '1' });
  const writeOut = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-write-state': 'IDLE', style: 'font-size:12px;margin:4px 0;' });

  let view: any = null; let offset = 0; let includeAck = false;
  const incL = el('label', { for: 'ft-ch-inc', style: 'margin-left:4px;' }, ' Also show change sets that were acknowledged'); const inc = el('input', { id: 'ft-ch-inc', type: 'checkbox' }); incL.prepend(inc);

  const setState = (state: ChState, text: string, retry?: () => void): void => {
    const p = el('p', { role: state === 'LOADING' ? 'status' : 'alert', 'data-ft-state': state, style: 'font-size:12px;margin:4px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p); actions.replaceChildren();
    if (retry && state === 'ERROR') out.appendChild(btn('Try again', () => { setState('LOADING', 'Loading...'); retry(); }));
  };
  const setWrite = (s: ChWriteState, text: string): void => { writeOut.setAttribute('data-ft-write-state', s); writeOut.textContent = text; };

  // ---- the read ----
  const load = async (): Promise<void> => {
    const again = () => { void load(); };
    setState('LOADING', 'Reading the stored collections...');
    let r: any;
    try { r = await invoke('ft_getChangesSinceReview_v1', { offset, limit: 25, includeAcknowledged: includeAck }); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
    if (r && r.ok === false) { const k = classifyFailure(r); setState(k === 'REFUSED' ? 'UNAUTHORISED' : k, say(r, 'The request was refused.'), k === 'ERROR' ? again : undefined); return; }
    const data = r && r.ok && r.data && typeof r.data === 'object' ? r.data : null;
    if (data && data.status === 'DISABLED') { setState('DISABLED', 'This view is switched off for this installation. Nothing was compared.'); return; }
    const node = data ? renderReview(data.display) : null;
    if (!data || !node) { setState('ERROR', 'The answer could not be read.', again); return; }
    view = data;
    const st = String(data.status);
    if (st === 'NOT_AVAILABLE' || st === 'NOT_COMPARABLE' || st === 'BASELINE_IS_NEWEST') {
      const stale = st === 'NOT_AVAILABLE' && STALE_REASONS.has(String(data.reason));
      out.setAttribute('data-ft-state', stale ? 'STALE' : 'NOT_AVAILABLE'); out.replaceChildren(node);
      status.textContent = stale ? 'The stored evidence behind the baseline can no longer be read (it expired or no longer verifies). Choose a newer collection as the baseline below.' : 'Nothing can be compared yet. See the reasons below. This is not an all-clear.';
      renderActions(); return;
    }
    const s = data.summary ?? {};
    const partial = st === 'COMPARED' && (s.truncated === true || (Number(s.engineOmittedItems) || 0) > 0 || (Number(data.noticesTotal) || 0) > 0);
    out.setAttribute('data-ft-state', st === 'COMPARED' ? (partial ? 'PARTIAL' : 'READY') : 'ERROR'); out.replaceChildren(node);
    status.textContent = partial ? 'Shown below, but part of the configuration could not be compared or the list is capped. The list is not an all-clear.' : 'Shown below. It is an observation between two collection times, not a certification.';
    if (st !== 'COMPARED') { setState('ERROR', 'The answer could not be read.', again); return; }
    renderActions();
  };

  // ---- writes: explicit second click, bound to what was shown ----
  const finishWrite = (r: any, doneText: string): void => {
    if (r && r.ok === true && r.data && (r.data.status === 'APPLIED' || r.data.status === 'REPLAY')) {
      setWrite(r.data.status === 'APPLIED' ? 'APPLIED' : 'REPLAY', r.data.status === 'APPLIED' ? doneText : `${doneText} It was already recorded; nothing new was written.`);
      offset = 0; void load(); return;
    }
    const k = classifyFailure(r);
    if (k === 'LICENCE') setWrite('LICENCE', `Not recorded: ${say(r, 'an active subscription is needed to record this.')} The comparison above stays readable.`);
    else if (k === 'UNAUTHORISED') setWrite('UNAUTHORISED', `Not recorded: ${say(r, 'not permitted')}`);
    else if (k === 'STALE') setWrite('STALE', `Not recorded: what you were looking at changed (${say(r, 'out of date')}). Nothing was written. Refresh the view and check it again.`);
    else if (k === 'DISABLED') setWrite('REFUSED', 'Not recorded: this action is switched off for this installation.');
    else if (k === 'ERROR') setWrite('ERROR', `Not recorded: ${say(r, 'the request could not be completed.')} You can try again.`);
    else setWrite('REFUSED', `Not recorded: ${say(r, 'the request was refused.')}`);
  };
  const send = (key: string, payload: Record<string, unknown>, doneText: string): void => {
    setWrite('WORKING', 'Recording...');
    void (async () => { let r: any; try { r = await invoke(key, payload); } catch { setWrite('ERROR', 'Not recorded: the request could not be completed. You can try again.'); return; } finishWrite(r, doneText); })();
  };

  const renderActions = (): void => {
    actions.replaceChildren();
    const v = view; if (!v) return;
    // paging + acknowledged toggle
    if (v.status === 'COMPARED') {
      if (Number.isInteger(v.nextOffset)) actions.appendChild(btn('Next page of changes', () => { offset = Number(v.nextOffset); void load(); }));
      if (offset > 0) actions.appendChild(btn('First page', () => { offset = 0; void load(); }));
    }
    actions.appendChild(incL);
    // baseline designation (A9 / D07)
    const cands = Array.isArray(v.candidates) ? (v.candidates as any[]).filter((c) => c && typeof c.runId === 'string' && RUN_RE.test(c.runId) && typeof c.collectedAtUtc === 'string').slice(0, 8) : [];
    const baseSeq: number = v.baseline && Number.isInteger(v.baseline.seq) ? v.baseline.seq : 0;
    const fs = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-ch-baseline': '1' });
    fs.appendChild(el('legend', {}, 'Baseline (the collection you reviewed and accepted)'));
    if (cands.length === 0) fs.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'No collection that can be chosen as a baseline is stored yet.'));
    else {
      const selL = el('label', { for: 'ft-ch-base' }, 'Collection: '); const sel = el('select', { id: 'ft-ch-base' });
      for (const c of cands) sel.appendChild(el('option', { value: c.runId }, `${c.collectedAtUtc} (${String(c.runId).slice(0, 8)})`));
      const confirmBase = el('div', { 'data-ft-ch-confirm': 'baseline' });
      const ask = btn('Designate as baseline', () => {
        const runId = sel.value; if (!RUN_RE.test(runId)) { status.textContent = 'Choose a collection first.'; return; }
        const chosen = cands.find((c) => c.runId === runId);
        confirmBase.replaceChildren(el('p', { style: 'font-size:12px;margin:4px 0;' }, `This records the collection from ${chosen ? chosen.collectedAtUtc : runId} as the reviewed baseline. Later comparisons are made against it. The record is permanent (a later designation adds a new version) and holds no person.`),
          btn('Confirm: designate this baseline', () => { confirmBase.replaceChildren(); send('ft_designateBaseline_v1', { runId, expectedSeq: baseSeq }, 'Baseline designated.'); }), btn('Cancel', () => confirmBase.replaceChildren()));
      });
      fs.append(selL, sel, ask, confirmBase);
    }
    actions.appendChild(fs);
    // acknowledgement (A10 / D08): only for a compared change set against a designated baseline
    const ackState = v.acknowledgement && typeof v.acknowledgement === 'object' ? v.acknowledgement : null;
    const canAck = v.status === 'COMPARED' && v.basis === 'BASELINE' && v.baseline && Number.isInteger(v.baseline.seq) && typeof v.driftHash === 'string' && HEX64.test(v.driftHash) && v.summary && v.summary.permissionRelevant >= 1 && ackState && Number.isInteger(ackState.seq);
    const af = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-ch-ack': '1' });
    af.appendChild(el('legend', {}, 'Acknowledge this change set'));
    if (!canAck) af.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, v.status === 'COMPARED' && v.basis !== 'BASELINE' ? 'Designate a baseline first: an acknowledgement is recorded against a baseline.' : v.status === 'COMPARED' && v.summary && v.summary.permissionRelevant < 1 ? 'There is no listed change to acknowledge.' : 'Nothing can be acknowledged for this view.'));
    else if (ackState.state === 'ACKNOWLEDGED') af.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'This change set is already acknowledged. It reappears if the configuration changes again.'));
    else {
      const rL = el('label', { for: 'ft-ch-reason' }, 'Reason: '); const reason = el('select', { id: 'ft-ch-reason' }); for (const [k, t] of REASONS) reason.appendChild(el('option', { value: k }, t));
      const nL = el('label', { for: 'ft-ch-note', style: 'margin-left:8px;' }, 'Note (optional, up to 200 characters): '); const note = el('input', { id: 'ft-ch-note', type: 'text', maxlength: String(NOTE_MAX), autocomplete: 'off', 'aria-describedby': 'ft-ch-note-help' });
      const nH = el('span', { id: 'ft-ch-note-help', style: 'font-size:12px;margin-left:6px;' }, 'Do not enter names, e-mail addresses or account ids. A person\'s name cannot be detected automatically, so it is your responsibility to leave names out.');
      const confirmAck = el('div', { 'data-ft-ch-confirm': 'ack' });
      const ask = btn('Acknowledge', () => {
        note.removeAttribute('aria-invalid');
        const n = note.value.trim();
        if (n.length > NOTE_MAX || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(n)) { note.setAttribute('aria-invalid', 'true'); status.textContent = 'The note is too long or holds control characters.'; note.focus(); return; }
        const body: Record<string, unknown> = { baselineSeq: v.baseline.seq, driftHash: v.driftHash, reasonCode: reason.value, note: n === '' ? null : n, expectedSeq: ackState.seq };
        confirmAck.replaceChildren(el('p', { style: 'font-size:12px;margin:4px 0;' }, `This records that you reviewed the ${v.summary.permissionRelevant} permission-relevant change(s) shown (reason: ${REASONS.find(([k]) => k === reason.value)?.[1] ?? reason.value}). It is bound to exactly this change set: if the configuration changes again the changes reappear. It does not undo or approve any change in Jira.`),
          btn('Confirm: acknowledge these changes', () => { confirmAck.replaceChildren(); send('ft_acknowledgeChanges_v1', body, 'Change set acknowledged.'); }), btn('Cancel', () => confirmAck.replaceChildren()));
      });
      af.append(rL, reason, nL, note, nH, ask, confirmAck);
    }
    actions.appendChild(af);
    actions.appendChild(btn('Refresh', () => { offset = 0; void load(); }));
  };

  inc.addEventListener('change', () => { includeAck = inc.checked; offset = 0; void load(); });
  root.append(btn('Show changes since last review', () => { offset = 0; void load(); }), status, out, actions, writeOut);
  host.appendChild(root);
  return { root };
}
