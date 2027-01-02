/**
 * Privacy section of the gadget (R76 continuation B): erase person attribution (pseudonymous actor references) stored by the app. Presentation only: the resolvers decide who may erase (administrators), derive
 * the target on the server, hold the confirmation, run bounded steps and verify. The administrator never types an identity: "My own attribution" is derived from the signed-in session on the server, a listed entry
 * is an opaque label ("Actor N"), "Everyone" needs none. A job that was interrupted is resumed with "Resume erasure" (it continues only what was already confirmed). Nothing here is persisted by the browser; the
 * receipt (counts only) is offered as a download and the app keeps no copy. No timers: progress is a sequence of awaited resolver calls.
 */
import { downloadJson, receiptFingerprintText } from './receiptDisplay';
export type PrivacyInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;

const MSG_DENIED = 'Only Jira administrators can erase stored attribution.';
const reasonOf = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : r.message || r.reason)) || fallback).slice(0, 400);

export function wirePrivacyErasure(invoke: PrivacyInvoke, doc: Document = document): void {
  const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const target = el<HTMLSelectElement>('ft-erase-target'), listBtn = el<HTMLButtonElement>('ft-erase-list-btn'), previewBtn = el<HTMLButtonElement>('ft-erase-preview-btn');
  const input = el<HTMLInputElement>('ft-erase-confirm-input'), confirmBtn = el<HTMLButtonElement>('ft-erase-confirm-btn'), resumeBtn = el<HTMLButtonElement>('ft-erase-resume-btn');
  const receiptBtn = el<HTMLButtonElement>('ft-erase-receipt-btn'), statusEl = el<HTMLElement>('ft-erase-status');
  if (!target || !listBtn || !previewBtn || !input || !confirmBtn || !resumeBtn || !receiptBtn || !statusEl) return;
  let token = ''; let receipt: unknown = null;
  const say = (t: string) => { statusEl.textContent = t.slice(0, 700); };
  const resetConfirm = () => { token = ''; input.value = ''; input.hidden = true; confirmBtn.hidden = true; };
  const counts = (c: any): string => `${Number(c?.ledgerCells) || 0} remediation ledger cell(s), ${Number(c?.records) || 0} governance record(s), ${Number(c?.links) || 0} actor link(s), ${Number(c?.roleEntries) || 0} role assignment entr(ies)${Number(c?.payloadReferences) ? `, and ${Number(c.payloadReferences)} reference(s) inside hashed campaign payloads that cannot be erased` : ''}`;
  const outcomeText = (o: string): string => o === 'VERIFIED' ? 'Erasure complete and verified: a new scan of everything stored found no remaining attribution.'
    : o === 'NOT_FULLY_ENUMERATED' ? 'The erasure ran, but a complete scan could not be made, so it is NOT proven that nothing remains. Do not rely on this as proof; run it again later.'
    : 'The erasure ran, but some attribution remains (see the receipt). It is not complete.';
  const fpEl = el<HTMLElement>('ft-erase-fingerprint');
  const showReceipt = (r: any) => { if (r && typeof r === 'object') { receipt = r; receiptBtn.hidden = false; if (fpEl) { fpEl.textContent = receiptFingerprintText(r); fpEl.hidden = false; } } };

  /** Keeps asking the server to continue while it reports bounded progress (sequential awaited calls, no timers). */
  const settle = async (first: any): Promise<any> => {
    let r = first;
    for (let i = 0; i < 40 && r?.ok && r.data?.status === 'IN_PROGRESS' && !r.data?.replayed; i++) {
      say(`Erasing… step ${Number(r.data.counters?.steps) || 0} done.`);
      r = await invoke('ft_privacyEraseContinue_v1', {});
      if (!r?.ok && r?.code === 'STEP_IN_PROGRESS') break;
    }
    return r;
  };
  const show = (r: any) => {
    resumeBtn.hidden = true;
    if (r?.ok && r.data?.status === 'COMPLETED') { showReceipt(r.data.receipt); say(`${outcomeText(String(r.data.outcome))} Download the receipt now: the app keeps no copy.`); return; }
    if (r?.ok && r.data?.status === 'ALREADY_COMPLETED') { say('This erasure was already completed. The app keeps no copy of its receipt.'); return; }
    if (r?.ok && r.data?.status === 'IN_PROGRESS') { say('The erasure is still in progress. Select "Resume erasure" to continue.'); resumeBtn.hidden = false; return; }
    if (r?.code === 'STEP_IN_PROGRESS') { say(`${reasonOf(r, 'A step is still running.')}`); resumeBtn.hidden = false; return; }
    if (r?.code === 'NO_ERASURE_IN_PROGRESS') { say('There is no erasure in progress.'); return; }
    say(reasonOf(r, MSG_DENIED));
  };

  listBtn.addEventListener('click', async () => {
    if (listBtn.disabled) return; listBtn.disabled = true;
    try {
      const r = await invoke('ft_privacyEraseList_v1', {});
      if (r?.ok && r.data) {
        while (target.options.length > 2) target.remove(2);   // keep "My own attribution" and "Everyone"
        for (const a of Array.isArray(r.data.actors) ? r.data.actors : []) { const o = doc.createElement('option'); o.value = `LISTED:${String(a.selector)}`; o.textContent = `${String(a.label)}${a.isYou ? ' (you)' : ''}: ${Number(a.counts?.records) || 0} record(s)`; target.appendChild(o); }
        say(`${target.options.length - 2} actor(s) listed.${r.data.complete ? '' : ' The scan was not complete, so the list may be missing entries.'}`);
      } else say(reasonOf(r, MSG_DENIED));
    } catch { say('The list could not be loaded. Try again.'); } finally { listBtn.disabled = false; }
  });

  previewBtn.addEventListener('click', async () => {
    if (previewBtn.disabled) return; previewBtn.disabled = true;
    try {
      const v = target.value; const listed = v.startsWith('LISTED:');
      const r = await invoke('ft_privacyErasePreview_v1', listed ? { target: 'LISTED', selector: v.slice(7) } : { target: v });
      if (r?.ok && r.data?.status === 'PREVIEW' && typeof r.data.confirmationToken === 'string') {
        token = r.data.confirmationToken; input.hidden = false; confirmBtn.hidden = false; resumeBtn.hidden = true;
        say(`Will erase: ${counts(r.data.counts)}.${r.data.populationComplete ? '' : ` The stored data could not be scanned completely, so this count may be low${Number.isInteger(r.data.unreadableRecords) && r.data.unreadableRecords > 0 ? ` (${r.data.unreadableRecords} stored record${r.data.unreadableRecords === 1 ? '' : 's'} could not be read by this version)` : ''}.`} Not covered: backups kept by the platform and hashed campaign payload references. Type ${String(r.data.confirmWord)} and confirm within ${Number(r.data.expiresInMinutes)} minutes.`);
      } else if (r?.ok && (r.data?.status === 'NOTHING_FOUND' || r.data?.status === 'NOTHING_TO_ERASE')) { resetConfirm(); say(String(r.data.message)); }
      else if (r?.ok && r.data?.status === 'IN_PROGRESS') { resetConfirm(); say(String(r.data.message)); resumeBtn.hidden = false; }
      else { resetConfirm(); say(reasonOf(r, MSG_DENIED)); }
    } catch { say('The request could not be completed. Try again.'); } finally { previewBtn.disabled = false; }
  });

  confirmBtn.addEventListener('click', async () => {
    if (confirmBtn.disabled) return;
    if (token === '') { say('There is no active confirmation. Select "Review what will be erased" to start again.'); return; }
    confirmBtn.disabled = true;
    try {
      const sent = token;
      const first = await invoke('ft_privacyEraseConfirm_v1', { confirmationToken: sent, typedConfirmation: input.value.trim() });
      resetConfirm();   // spent or refused: a new review is needed
      show(await settle(first));
    } catch { say('The connection was interrupted. If you confirmed an erasure, select "Resume erasure"; it only continues an erasure that was already confirmed.'); resumeBtn.hidden = false; }
    finally { confirmBtn.disabled = false; }
  });

  resumeBtn.addEventListener('click', async () => {
    if (resumeBtn.disabled) return; resumeBtn.disabled = true;
    try { say('Resuming erasure…'); show(await settle(await invoke('ft_privacyEraseContinue_v1', {}))); }
    catch { say('The connection was interrupted. Select "Resume erasure" to try again.'); resumeBtn.hidden = false; }
    finally { resumeBtn.disabled = false; }
  });

  receiptBtn.addEventListener('click', () => {
    if (receipt === null) return;
    downloadJson(doc, 'firsttry-identity-erasure-receipt.json', receipt);
    say('Receipt downloaded. It contains counts only and a content hash; the app keeps no copy.');
  });

  // An interrupted job survives a reload: offer to resume it (read-only status call; the server decides).
  void invoke('ft_privacyEraseStatus_v1', {}).then((r) => { if (r?.ok && r.data?.open) { say('An identity erasure is in progress. Select "Resume erasure" to continue it.'); resumeBtn.hidden = false; } }).catch(() => { /* the section stays usable; Preview and Resume report their own errors */ });
}
