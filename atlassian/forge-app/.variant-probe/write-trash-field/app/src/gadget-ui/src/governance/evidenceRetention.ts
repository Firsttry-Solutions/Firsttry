/**
 * Raw-evidence retention card of the gadget (R77). Presentation only. EVERY retention statement shown is a string or number the server COMPUTED (coverage statements built by retentionCoverage.claimText); this card
 * composes no retention claim of its own. An increase asks for the cost and privacy acknowledgements the server asks for; a reduction is always available; an unsatisfiable request is shown with the truthful value
 * the server returned. No timers; one awaited call per click; nothing stored by the browser.
 */
export type EvidenceInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reasonOf = (r: any, fallback: string): string => String((r && (r.message || r.reason)) || fallback).slice(0, 500);

export function wireEvidenceRetention(invoke: EvidenceInvoke, doc: Document = document): void {
  const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const stateEl = el<HTMLElement>('ft-evr-state'), covEl = el<HTMLElement>('ft-evr-coverage'), sel = el<HTMLSelectElement>('ft-evr-days'), ackBox = el<HTMLElement>('ft-evr-ack-box'), ackCost = el<HTMLInputElement>('ft-evr-ack-cost'), ackPriv = el<HTMLInputElement>('ft-evr-ack-privacy');
  const privEl = el<HTMLElement>('ft-evr-privacy'), previewBtn = el<HTMLButtonElement>('ft-evr-preview-btn'), saveBtn = el<HTMLButtonElement>('ft-evr-save-btn'), statusEl = el<HTMLElement>('ft-evr-status');
  if (!stateEl || !covEl || !sel || !ackBox || !ackCost || !ackPriv || !privEl || !previewBtn || !saveBtn || !statusEl) return;
  let seq = 0; const say = (t: string) => { statusEl.textContent = t.slice(0, 700); };
  const lines = (host: HTMLElement, items: string[]) => { while (host.firstChild) host.removeChild(host.firstChild); for (const t of items) { const li = doc.createElement('li'); li.textContent = t; host.appendChild(li); } host.hidden = items.length === 0; };
  const render = (d: any) => {
    seq = Number.isInteger(d?.seq) ? d.seq : seq;
    if (Array.isArray(d?.options?.offered) && sel.options.length === 0) for (const n of d.options.offered) { const o = doc.createElement('option'); o.value = String(n); o.textContent = `${n} days`; sel.appendChild(o); }
    if (d?.settings) sel.value = String(d.settings.days);
    stateEl.textContent = `${d?.coverage?.evidenceText ?? ''}${d?.settingReadable === false ? ' The stored setting could not be read; the default is enforced.' : ''}`;
    lines(covEl, [...(Array.isArray(d?.coverage?.historical) ? d.coverage.historical.map((h: any) => `Collection every ${h.cadenceDays} day(s): ${h.text}`) : []), ...(d?.coverage?.platformAuditLogText ? [d.coverage.platformAuditLogText] : [])]);
    lines(privEl, Array.isArray(d?.privacy) ? d.privacy.map(String) : []);
  };
  const load = async () => { try { const r = await invoke('ft_evidenceRetention_v1', { action: 'GET' }); if (r?.ok && r.data) render(r.data); else { stateEl.textContent = 'Unavailable.'; say(reasonOf(r, 'Only Jira administrators can view this setting.')); } } catch { stateEl.textContent = 'Unavailable.'; say('The setting could not be loaded. Try again.'); } };
  previewBtn.addEventListener('click', async () => {
    if (previewBtn.disabled) return; previewBtn.disabled = true;
    try { const r = await invoke('ft_evidenceRetention_v1', { action: 'PREVIEW', days: Number(sel.value) });
      if (r?.ok && r.data?.proposal) { const p = r.data.proposal; ackBox.hidden = p.change !== 'INCREASE'; lines(covEl, p.historical.map((h: any) => `Collection every ${h.cadenceDays} day(s): ${h.text}`)); say(p.change === 'UNCHANGED' ? 'No change.' : p.change === 'REDUCTION' ? 'A reduction: always allowed; it applies to evidence collected from now on and deletes nothing early.' : `An increase: it needs an active licence or trial and both confirmations. ${p.meteringChange}`); }
      else say(reasonOf(r, 'The proposal could not be checked.'));
    } catch { say('The request could not be completed. Nothing was changed.'); } finally { previewBtn.disabled = false; }
  });
  saveBtn.addEventListener('click', async () => {
    if (saveBtn.disabled) return; saveBtn.disabled = true;
    try { const r = await invoke('ft_evidenceRetention_v1', { action: 'SET', days: Number(sel.value), expectedSeq: seq, acknowledgeProjectedCost: ackCost.checked, acknowledgePrivacy: ackPriv.checked });
      if (r?.ok && r.data) { if (r.data.status === 'APPLIED') { render(r.data); ackCost.checked = false; ackPriv.checked = false; ackBox.hidden = true; say('Saved. It applies to evidence collected from now on. The change was recorded in the audit log.'); } else say('Nothing changed.'); }
      else { say(reasonOf(r, 'The setting could not be saved. Nothing was changed.')); if (r?.code === 'STALE_VIEW') void load(); }
    } catch { say('The request could not be completed. Nothing was changed. Try again.'); } finally { saveBtn.disabled = false; }
  });
  void load();
}
