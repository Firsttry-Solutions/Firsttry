/**
 * Deep effective-access panel (R77 EFFCOV-DEEPER). RENDER AND CALL ONLY over three enterprise keys: ft_getGroupMembers_v1 (members of one group beside the grants naming it), ft_getPersonAccess_v1 (the grant paths that reach one person through the groups Jira reports for them) and
 * ft_getIssueSecurityOverview_v1 (the issue security levels visible per project). Every title, state word and sentence is the server's `display`; text is always set as text. Nothing is requested until the
 * administrator asks; no timers; the account identifier is sent once and is never kept in the page after the answer. Nothing is written in Jira or in FirstTry. A refused, partial or unreadable read is shown
 * with its word and is never worded as "no access".
 *
 * Visible states of each result area (data-ft-state): IDLE, LOADING, READY, PARTIAL, NOT_AVAILABLE, LICENCE, UNAUTHORISED, INVALID, ERROR.
 */
import { BTN, BTN_PRIMARY, FIELD, INPUT, el, explain, stateOf, type GovInvoke } from './common';
import { renderReview } from '../components/ReviewPanel';

export type DeepState = 'IDLE' | 'LOADING' | 'READY' | 'PARTIAL' | 'NOT_AVAILABLE' | 'LICENCE' | 'UNAUTHORISED' | 'INVALID' | 'ERROR';
const LEAD: Readonly<Record<DeepState, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', PARTIAL: 'Partial: ', NOT_AVAILABLE: 'Not available: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', INVALID: 'Check the input: ', ERROR: 'Error: ' };
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const validGroup = (v: string): boolean => v.length >= 1 && v.length <= 255 && [...v].every((c) => { const k = c.charCodeAt(0); return k > 31 && k !== 127 && c !== '<' && c !== '>' && c !== '"' && c !== '\\'; });
const KEY = /^[A-Za-z][A-Za-z0-9_]{1,9}$/;

export function mountDeepAccessPanel(host: HTMLElement, invoke: GovInvoke): { root: HTMLElement } {
  host.setAttribute('data-ft-deep-access-panel', '1');
  const root = el('section', { id: 'ft-deep-access-panel', 'aria-labelledby': 'ft-deep-title', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-deep-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Access of one person or group, and issue-level security'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 6px 0;' }, 'Reads live from Jira, as you, and joins the groups of one person (or the members of one group) with the grants in the most recent usable stored collection. Issue-level security shows which projects have security levels you can see. Nothing is stored or changed. A result is never "no access": what could not be read is named.'));

  const out = (id: string): HTMLElement => el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', id });
  const show = (area: HTMLElement, state: DeepState, text: string): void => { area.setAttribute('data-ft-state', state); area.replaceChildren(el('p', { 'data-ft-state': state, role: state === 'LOADING' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`)); };
  const answer = (area: HTMLElement, r: any, okStatuses: readonly string[]): void => {
    if (r && r.ok === false) {
      if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { show(area, 'LICENCE', explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.')); return; }
      if (r.code === 'REQUEST_INVALID') { show(area, 'INVALID', 'The request was not accepted. Check the account identifier or project key.'); return; }
      if (stateOf(r) === 'UNAUTHORISED') show(area, 'UNAUTHORISED', explain(r, 'Jira administrator permission is required.')); else show(area, 'ERROR', explain(r, 'The request could not be completed.'));
      return;
    }
    const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null; const node = d ? renderReview(d.display) : null;
    if (!d || !node || typeof d.status !== 'string') { show(area, 'ERROR', 'The answer could not be read.'); return; }
    const st: DeepState = okStatuses.includes(d.status) ? 'READY' : d.status === 'PARTIAL' ? 'PARTIAL' : 'NOT_AVAILABLE';
    area.setAttribute('data-ft-state', st); area.replaceChildren(node);
  };

  // ---- one person ----
  const pArea = out('ft-deep-person-result');
  const pForm = el('div', { 'data-ft-deep-person': '1' });
  const idLabel = el('label', { style: FIELD }, 'Account identifier of the person (Jira account ID)'); const idIn = el('input', { type: 'text', id: 'ft-deep-account-id', autocomplete: 'off', maxlength: '128', style: INPUT }); idLabel.appendChild(idIn);
  const keyLabel = el('label', { style: FIELD }, 'Project key (optional; leave empty for all evaluated projects)'); const keyIn = el('input', { type: 'text', id: 'ft-deep-project-key', autocomplete: 'off', maxlength: '10', style: INPUT }); keyLabel.appendChild(keyIn);
  const pBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-deep-person-run': '1' }, 'Show access of this person');
  pBtn.addEventListener('click', () => {
    const id = idIn.value.trim(), key = keyIn.value.trim();
    if (!ACCOUNT_ID.test(id)) { show(pArea, 'INVALID', 'Enter the Jira account ID of the person (letters, digits, colon, hyphen or underscore).'); return; }
    if (key !== '' && !KEY.test(key)) { show(pArea, 'INVALID', 'A project key starts with a letter and has 2 to 10 letters, digits or underscores.'); return; }
    pBtn.disabled = true; show(pArea, 'LOADING', 'Reading the groups of this person...');
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getPersonAccess_v1', key === '' ? { accountId: id } : { accountId: id, projectKey: key }); } catch { show(pArea, 'ERROR', 'The request could not be completed.'); pBtn.disabled = false; idIn.value = ''; return; }
      answer(pArea, r, ['EVALUATED']); pBtn.disabled = false; idIn.value = '';   // the identifier is not kept in the page
    })();
  });
  pForm.append(idLabel, keyLabel, pBtn);

  // ---- issue-level security ----
  const sArea = out('ft-deep-security-result');
  const sBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-deep-security-run': '1' }, 'Show issue-level security by project');
  let offset = 0;
  const loadSecurity = (): void => {
    sBtn.disabled = true; show(sArea, 'LOADING', 'Reading the security levels of up to 25 projects...');
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getIssueSecurityOverview_v1', offset > 0 ? { offset } : {}); } catch { show(sArea, 'ERROR', 'The request could not be completed.'); sBtn.disabled = false; return; }
      answer(sArea, r, ['EVALUATED']); sBtn.disabled = false;
      const next = r && r.ok === true && r.data && Number.isInteger(r.data.nextOffset) ? (r.data.nextOffset as number) : null;
      if (next !== null) { const more = el('button', { type: 'button', style: BTN, 'data-ft-deep-security-more': '1' }, 'Read the next 25 projects'); more.addEventListener('click', () => { offset = next; loadSecurity(); }); sArea.appendChild(more); } else offset = 0;
    })();
  };
  sBtn.addEventListener('click', () => { offset = 0; loadSecurity(); });

  // ---- one group ----
  const gArea = out('ft-deep-group-result');
  const gLabel = el('label', { style: FIELD }, 'Group name (exactly as in Jira)'); const gIn = el('input', { type: 'text', id: 'ft-deep-group-name', autocomplete: 'off', maxlength: '255', style: INPUT }); gLabel.appendChild(gIn);
  const gBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-deep-group-run': '1' }, 'Show members and grants of this group');
  gBtn.addEventListener('click', () => {
    const name = gIn.value.trim();
    if (!validGroup(name)) { show(gArea, 'INVALID', 'Enter the name of one group (up to 255 characters, without quotes, angle brackets or backslashes).'); return; }
    gBtn.disabled = true; show(gArea, 'LOADING', 'Reading the members of this group (up to 500)...');
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getGroupMembers_v1', { groupName: name }); } catch { show(gArea, 'ERROR', 'The request could not be completed.'); gBtn.disabled = false; return; }
      answer(gArea, r, ['EVALUATED']); gBtn.disabled = false;
    })();
  });

  root.append(el('h4', { style: 'margin:8px 0 2px 0;font-size:13px;' }, 'One person'), pForm, pArea, el('h4', { style: 'margin:10px 0 2px 0;font-size:13px;' }, 'One group'), gLabel, gBtn, gArea, el('h4', { style: 'margin:10px 0 2px 0;font-size:13px;' }, 'Issue-level security'), sBtn, sArea);
  host.appendChild(root);
  return { root };
}
