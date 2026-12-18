/**
 * Independent verification (R76f, workflow W5 human step): the corrections FirstTry observed in stored evidence that still need a person who did not make the decision to attest them. One item at a
 * time: read why independence is needed and who cannot review it, confirm, submit. RENDER AND CALL ONLY: whether the item still needs verification, whether this viewer may attest (identity
 * persisted, not the decision maker, not erased or unknown), whether the evidence is stale, recurred or already decided, the licence and the administrator check are the server's
 * (ft_remDiscover_v1 list mode, ft_submitVerification_v1, both re-authorised per call). A refusal is shown in the server's sentence; nothing is recorded on a refusal.
 */
import { BTN, BTN_PRIMARY, confirmAction, el, explain, guardSubmit, keyHolder, resultLine, shortId, showState, stateOf, formKind, str, type GovInvoke } from './common';

const SNAP = /^[A-Za-z0-9:._-]{1,200}$/;

export function mountVerification(host: HTMLElement, invoke: GovInvoke): { reload(): void } {
  host.setAttribute('data-ft-verification', '1');
  const root = el('section', { 'aria-labelledby': 'ft-ver-title', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-ver-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Independent verification'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'FirstTry observed these corrections in stored evidence. A machine observation is not an independent attestation: a person who did not make the decision records it here.'));
  const refresh = el('button', { type: 'button', style: BTN }, 'Refresh list'); const body = el('div', { 'aria-live': 'polite' }); root.append(refresh, body); host.appendChild(root);
  const keys = new Map<string, ReturnType<typeof keyHolder>>();

  const load = async (message?: { kind: 'OK' | 'STALE' | 'ERROR' | 'UNAVAILABLE' | 'UNAUTHORISED'; text: string }): Promise<void> => {
    if (!message) showState(body, 'LOADING', 'Loading decisions that await independent verification...');
    const r = await invoke('ft_remDiscover_v1', { list: true });
    const hv = r && r.ok && r.data && r.data.humanVerification && Array.isArray(r.data.humanVerification.items) ? r.data.humanVerification : null;
    if (!hv) { showState(body, stateOf(r), explain(r, 'The list could not be loaded.'), () => { void load(); }); return; }
    body.replaceChildren();
    if (message) { const m = el('div'); body.appendChild(m); resultLine(m, message.kind, message.text); }
    const items = (hv.items as Array<Record<string, any>>).filter((x) => /^rvw_[0-9a-f]{32}$/.test(str(x.reviewItemId)));
    if (hv.incomplete === true) body.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;' }, `Partial: ${str(hv.note, 300) || 'this list may be incomplete.'}`));
    if (items.length === 0) { body.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: no decision currently awaits independent verification.')); return; }
    const ul = el('ul', { style: 'list-style:none;padding:0;margin:4px 0;' }); body.appendChild(ul);
    for (const it of items) ul.appendChild(row(it));
  };

  const row = (it: Record<string, any>): HTMLElement => {
    const id = str(it.reviewItemId), li = el('li', { 'data-item': id, 'data-ft-stale': (it.state === 'STALE_EVIDENCE' || it.stale === true) ? '1' : '0', style: 'margin:8px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
    const ev = it.evidence && typeof it.evidence === 'object' ? it.evidence : null; const stale = it.state === 'STALE_EVIDENCE' || it.stale === true;
    li.appendChild(el('h5', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${str(it.priority) || 'Unprioritised'} · ${str(it.findingId)} · project ${str(it.projectId)} · item ${shortId(id)}`));
    li.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `${ev ? `Prepared evidence: snapshot ${shortId(ev.snapshotId)}, collected ${str(ev.collectedAtUtc)}. ` : ''}${str(it.remainingDecision)}`));
    if (stale) li.appendChild(el('p', { 'data-ft-state': 'STALE', role: 'alert', style: 'margin:0 0 4px 0;font-size:12px;' }, 'Out of date: the prepared evidence is no longer current. Collect again; the list updates by itself.'));
    for (const [k, v] of [['why', it.whyIndependent], ['who', it.whoCannotReview]] as const) if (str(v)) li.appendChild(el('p', { [`data-ft-ver-${k}`]: '1', style: 'margin:0 0 4px 0;font-size:12px;' }, str(v, 500)));
    const rv = it.reviewer && typeof it.reviewer === 'object' ? it.reviewer : null;
    if (rv && str(rv.text)) li.appendChild(el('p', { 'data-ft-ver-you': str(rv.state), style: 'margin:0 0 4px 0;font-size:12px;font-weight:600;' }, str(rv.text, 400)));
    const out = el('div'); const head = Number(it.headVersion); const snap = ev ? str(ev.snapshotId) : '';
    if (ev && SNAP.test(snap) && Number.isInteger(head) && head >= 0 && !stale && !(rv && rv.canAttest === false)) {
      const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-submit-verification': '1' }, 'Record my independent verification');
      const kh = keys.get(id) ?? keyHolder('ver'); keys.set(id, kh);
      guardSubmit(go, async () => {
        const ok = await confirmAction(li, { title: `Record your independent verification of ${str(it.findingId)} in project ${str(it.projectId)}?`, lines: ['You attest, on the prepared evidence, that the correction is in place. You are recorded as the verifier.', 'The server refuses if you made the decision, if recording people is switched off for this installation, or if the evidence is out of date. Nothing is recorded on a refusal.'], confirmLabel: 'Record verification' });
        if (!ok) { resultLine(out, 'INVALID', 'Cancelled. Nothing was recorded.'); return; }
        const payload = { reviewItemId: id, candidateSnapshotId: snap, expectedHeadVersion: head };
        const r = await invoke('ft_submitVerification_v1', { ...payload, idempotencyKey: kh.keyFor(payload) });
        if (r && r.ok) { kh.clear(); await load({ kind: 'OK', text: r.data && r.data.status === 'REPLAY' ? 'This verification was already recorded; nothing new was written.' : `Verification recorded${r.data && r.data.primaryRecordId ? '' : ''}. The item list was reloaded.` }); return; }
        const sv = stateOf(r);
        if (sv === 'STALE') { await load({ kind: 'STALE', text: explain(r, 'The item changed since you opened it.') }); return; }
        resultLine(out, sv, explain(r, 'The verification could not be recorded. Nothing was recorded.'));
      }, out);
      li.appendChild(go);
    } else if (!stale && rv && rv.canAttest === false) li.appendChild(el('p', { 'data-ft-ver-cannot': '1', style: 'font-size:12px;margin:0;' }, 'You cannot record this verification; see the reason above. Another independent person can.'));
    else if (!stale) li.appendChild(el('p', { style: 'font-size:12px;margin:0;' }, 'This item cannot be verified from here right now (the prepared evidence is missing).'));
    li.appendChild(out); return li;
  };
  refresh.addEventListener('click', () => { void load().catch(() => showState(body, 'ERROR', 'The list could not be loaded.', () => { void load(); })); });
  void load().catch(() => showState(body, 'ERROR', 'The list could not be loaded.', () => { void load(); }));
  return { reload: () => { void load().catch(() => showState(body, 'ERROR', 'The list could not be loaded.', () => { void load(); })); } };
}
