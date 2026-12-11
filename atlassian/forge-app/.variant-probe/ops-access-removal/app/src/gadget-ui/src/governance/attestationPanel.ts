/**
 * Review attestation ledger panel (R77 WS5 mount of the WS1 G11 / P10 keys). RENDER AND CALL ONLY over four existing resolver keys: ft_getAttestationLedger_v1 (read), ft_exportAttestationLedger_v1 (download),
 * ft_sealReview_v1 and ft_attestSeal_v1 (person-attributed writes). Authority, licence, identity approval, separation of duties (a DIFFERENT person attests) and the LIMITED-anchor rule are the server's: this file only
 * shows the server's `display` and sentences and asks for an explicit confirmation before a write. Nothing is requested until the administrator asks; no timers; text is always set as text.
 *
 * Visible states of the result area (data-ft-state): IDLE, LOADING, READY, EMPTY (no seal yet: not read as "nothing was reviewed"), LEDGER_INVALID (the stored ledger does not verify), LICENCE, UNAUTHORISED, ERROR (with retry).
 * Writes keep their own state on [data-ft-write-state]: IDLE, WORKING, APPLIED, REPLAY, LICENCE, IDENTITY, STALE, REFUSED, ERROR. A state is always a word on screen, never colour alone.
 */
import { BTN, BTN_PRIMARY, confirmAction, el, explain, stateOf, str, type GovInvoke } from './common';
import { renderReview } from '../components/ReviewPanel';

export type AttState = 'IDLE' | 'LOADING' | 'READY' | 'EMPTY' | 'LEDGER_INVALID' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
export type AttWriteState = 'IDLE' | 'WORKING' | 'APPLIED' | 'REPLAY' | 'LICENCE' | 'IDENTITY' | 'STALE' | 'REFUSED' | 'ERROR';
const LEAD: Readonly<Record<AttState, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', EMPTY: 'Nothing here yet: ', LEDGER_INVALID: 'Does not verify: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', ERROR: 'Error: ' };
const RUN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const STALE_CODES: ReadonlySet<string> = new Set(['CONFLICT', 'RUN_NOT_ELIGIBLE', 'RUN_NOT_READABLE', 'RUN_CHANGED_SINCE_SEAL', 'POLICY_NOT_READABLE', 'SEAL_NOT_FOUND']);

export interface AttDeps { readonly doc?: Document; readonly download?: (name: string, text: string, type: string) => void }

export function mountAttestationPanel(host: HTMLElement, invoke: GovInvoke, deps: AttDeps = {}): { root: HTMLElement; load(): void } {
  host.setAttribute('data-ft-attestation-panel', '1');
  const root = el('section', { id: 'ft-attestation-panel', 'aria-labelledby': 'ft-att-title', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-att-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Review attestation ledger'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'A record that one person sealed a stored review and a different person attested or rejected it. It is not a certification, an audit opinion or a statement that a review was adequate. The ledger is linked by hashes but it is not signed. Reading the ledger and downloading it need no subscription. Sealing and attesting need an active subscription and recording who acted must be enabled for this installation; otherwise they are refused and nothing is written. Nothing is read from Jira and nothing in Jira is changed.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-att-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', 'data-ft-att-result': '1' });
  const actions = el('div', { 'data-ft-att-actions': '1' });
  const writeOut = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-write-state': 'IDLE', style: 'font-size:12px;margin:4px 0;font-weight:600;' });
  let total = 0;   // the ledger length the person is looking at: the server refuses a write when the ledger moved (CONFLICT)

  const setState = (state: AttState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' || state === 'EMPTY' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p); actions.replaceChildren();
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', () => { setState('LOADING', 'Reading the ledger...'); retry(); }); out.appendChild(b); }
  };
  const setWrite = (s: AttWriteState, text: string): void => { writeOut.setAttribute('data-ft-write-state', s); writeOut.textContent = text; };

  const load = (): void => {
    const again = (): void => { load(); };
    setState('LOADING', 'Reading the ledger...'); status.textContent = '';
    void (async () => {
      let r: any;
      try { r = await invoke('ft_getAttestationLedger_v1', { limit: 25 }); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
      if (r && r.ok === false) {
        if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { setState('LICENCE', explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.')); return; }
        const s = stateOf(r);
        if (s === 'UNAUTHORISED') setState('UNAUTHORISED', explain(r, 'Jira administrator permission is required.'));
        else setState('ERROR', explain(r, 'The request could not be completed.'), again);
        return;
      }
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null;
      const node = d ? renderReview(d.display) : null;
      if (!d || !node) { setState('ERROR', 'The answer could not be read.', again); return; }
      total = isInt(d.total) ? d.total : 0;
      const st = String(d.status);
      if (st === 'LEDGER_INVALID') { out.setAttribute('data-ft-state', 'LEDGER_INVALID'); out.replaceChildren(node); actions.replaceChildren(); status.textContent = 'The stored ledger does not verify. Do not rely on it. Sealing and attesting are not offered while it does not verify.'; renderActions([], false); return; }
      if (st !== 'OK' && st !== 'EMPTY') { setState('ERROR', 'The answer could not be read.', again); return; }
      out.setAttribute('data-ft-state', st === 'EMPTY' ? 'EMPTY' : 'READY'); out.replaceChildren(node);
      status.textContent = st === 'EMPTY' ? 'No seal has been recorded. An empty ledger says nothing about whether a review took place.' : 'Shown below. A read of the stored ledger: not a certification.';
      renderActions(Array.isArray(d.seals) ? d.seals : [], true);
    })();
  };

  const finishWrite = (r: any, doneText: string): void => {
    if (r && r.ok === true && r.data && (r.data.status === 'APPLIED' || r.data.status === 'REPLAY')) {
      const limited = r.data.limited === true && typeof r.data.limitedNote === 'string' ? ` ${str(r.data.limitedNote, 400)}` : '';
      setWrite(r.data.status === 'APPLIED' ? 'APPLIED' : 'REPLAY', r.data.status === 'APPLIED' ? `${doneText}${limited}` : `${doneText} It was already recorded; nothing new was written.${limited}`);
      load(); return;
    }
    const s = stateOf(r); const code = r && typeof r === 'object' ? String(r.code ?? '') : '';
    if (code === 'LICENSE_REQUIRED' || (r && r.status === 'LICENSE_REQUIRED')) setWrite('LICENCE', `Not recorded: ${explain(r, 'an active subscription is needed to record this.')} The ledger above stays readable.`);
    else if (code === 'IDENTITY_PERSISTENCE_NOT_APPROVED' || code === 'IDENTITY_SECRET_UNAVAILABLE') setWrite('IDENTITY', `Not recorded: ${explain(r, 'recording who acted is not enabled.')}`);
    else if (s === 'UNAUTHORISED') setWrite('REFUSED', `Not recorded: ${explain(r, 'not permitted')}`);
    else if (STALE_CODES.has(code) || s === 'STALE') setWrite('STALE', `Not recorded: what you were looking at changed or can no longer be matched (${explain(r, 'out of date')}). Nothing was written. Refresh the ledger and check it again.`);
    else if (r && (r.retryable === true || r.status === 'ERROR')) setWrite('ERROR', `Not recorded: ${explain(r, 'the request could not be completed.')} You can try again.`);
    else setWrite('REFUSED', `Not recorded: ${explain(r, 'the request was refused.')}`);
  };
  const send = (key: string, body: Record<string, unknown>, doneText: string): void => {
    setWrite('WORKING', 'Recording...');
    void (async () => { let r: any; try { r = await invoke(key, body); } catch { setWrite('ERROR', 'Not recorded: the request could not be completed, so it is not known whether it was saved. Pressing the button again repeats the same request.'); return; } finishWrite(r, doneText); })();
  };

  const renderActions = (seals: any[], writable: boolean): void => {
    actions.replaceChildren();
    const dl = el('button', { type: 'button', style: BTN, 'data-ft-att-export': '1' }, 'Download ledger document (JSON)');
    dl.addEventListener('click', () => {
      status.textContent = 'Preparing the ledger document...';
      void (async () => {
        const r = await invoke('ft_exportAttestationLedger_v1', {});
        const d = r && r.ok === true && r.data && typeof r.data.text === 'string' && typeof r.data.filename === 'string' ? r.data : null;
        if (!d) { status.textContent = r && r.code === 'NOTHING_TO_EXPORT' ? 'There is nothing to export: no seal has been recorded.' : explain(r, 'The ledger document could not be prepared.'); return; }
        const name = `${String(d.filename).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}.json`;
        if (deps.download) deps.download(name, d.text, 'application/json');
        else { const url = URL.createObjectURL(new Blob([d.text], { type: 'application/json' })); const a = (deps.doc ?? document).createElement('a'); a.setAttribute('href', url); a.setAttribute('download', name); (deps.doc ?? document).body.appendChild(a); a.click(); (deps.doc ?? document).body.removeChild(a); URL.revokeObjectURL(url); }
        status.textContent = d.selfCheck && d.selfCheck.ok === true ? `Downloaded ${name}. It can be checked offline; the ledger is hash-linked but not signed.` : `Downloaded ${name}. Its own check reports a problem: do not rely on it.`;
      })().catch(() => { status.textContent = 'The ledger document could not be prepared.'; });
    });
    actions.appendChild(dl);
    if (!writable) return;

    // seal a run (the person asks for exactly one run; nothing is chosen for them)
    const sf = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-att-seal': '1' });
    sf.appendChild(el('legend', {}, 'Seal a stored review'));
    const rl = el('label', { for: 'ft-att-run' }, 'Run id of the stored collection to seal: ');
    const run = el('input', { id: 'ft-att-run', type: 'text', maxlength: '128', autocomplete: 'off', 'aria-describedby': 'ft-att-run-help' });
    const help = el('span', { id: 'ft-att-run-help', style: 'font-size:12px;margin-left:6px;' }, 'Letters, digits, dot, colon, dash and underscore. A seal binds that run and the evaluation policy in force; a different person must then attest or reject it.');
    const confirmBox = el('div', { 'data-ft-att-confirm': 'seal' });
    const ask = el('button', { type: 'button', style: BTN_PRIMARY }, 'Seal this run');
    ask.addEventListener('click', () => {
      run.removeAttribute('aria-invalid');
      const runId = run.value.trim();
      if (!RUN_RE.test(runId)) { run.setAttribute('aria-invalid', 'true'); status.textContent = 'Enter a run id of 1 to 128 characters (letters, digits, dot, colon, dash, underscore).'; run.focus(); return; }
      void confirmAction(confirmBox, { title: 'Seal this run?', lines: [`This records a seal of run ${runId} against the evaluation policy in force, as you. The entry is permanent and cannot be edited or deleted. It is a provisional review until a different person attests it. It is not a certification.`], confirmLabel: 'Confirm: seal' }).then((yes) => {
        if (!yes) { status.textContent = 'Cancelled. Nothing was recorded.'; return; }
        const body = { runId, expectedSeq: total }; send('ft_sealReview_v1', body, `Run ${runId} sealed. It now waits for a different person to attest or reject it.`);
      });
    });
    sf.append(rl, run, help, ask, confirmBox); actions.appendChild(sf);

    // decide an open seal (the server refuses the sealer, a stale binding and a LIMITED attestation)
    const open = seals.filter((s) => s && s.state === 'OPEN' && isInt(s.sealSeq) && s.sealSeq >= 1);
    const df = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-att-decide': '1' });
    df.appendChild(el('legend', {}, 'Attest or reject an open seal'));
    if (open.length === 0) df.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'There is no open seal waiting for a decision.'));
    else {
      df.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'The person who sealed cannot attest their own seal; the server refuses it. A seal whose chain anchor was not verified can be rejected but not attested.'));
      const ul = el('ul', { style: 'margin:4px 0;padding-left:18px;font-size:13px;' });
      for (const s of open.slice(0, 25)) {
        const li = el('li', {}, `Seal ${s.sealSeq} (run ${str(s.runId, 128)}) `);
        const decide = (outcome: 'ATTEST' | 'REJECT'): void => {
          void confirmAction(li, { title: `${outcome === 'ATTEST' ? 'Attest' : 'Reject'} seal ${s.sealSeq}?`, lines: [outcome === 'ATTEST' ? 'This records, as you, that you attest this seal. It is permanent and is not a certification or an audit opinion. The server refuses it if you sealed it yourself, if the run or the policy changed since, or if the seal is LIMITED.' : 'This records, as you, that you reject this seal. It is permanent.'], confirmLabel: outcome === 'ATTEST' ? 'Confirm: attest' : 'Confirm: reject' }).then((yes) => {
            if (!yes) { status.textContent = 'Cancelled. Nothing was recorded.'; return; }
            send('ft_attestSeal_v1', { sealSeq: s.sealSeq, outcome, expectedSeq: total }, outcome === 'ATTEST' ? `Seal ${s.sealSeq} attested.` : `Seal ${s.sealSeq} rejected.`);
          });
        };
        const a = el('button', { type: 'button', style: BTN, 'aria-label': `Attest seal ${s.sealSeq}` }, 'Attest'); a.addEventListener('click', () => decide('ATTEST'));
        const j = el('button', { type: 'button', style: BTN, 'aria-label': `Reject seal ${s.sealSeq}` }, 'Reject'); j.addEventListener('click', () => decide('REJECT'));
        li.append(a, j); ul.appendChild(li);
      }
      df.appendChild(ul);
    }
    actions.appendChild(df);
    const refresh = el('button', { type: 'button', style: BTN }, 'Refresh'); refresh.addEventListener('click', () => load()); actions.appendChild(refresh);
  };

  const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-att-run': '1' }, 'Show attestation ledger'); go.addEventListener('click', load);
  root.append(go, status, out, actions, writeOut); host.appendChild(root);
  return { root, load };
}
