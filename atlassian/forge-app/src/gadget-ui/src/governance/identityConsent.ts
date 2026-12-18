/**
 * Identity-persistence consent card of the gadget (R76 IDENT). Presentation only: the resolvers decide who may change the setting (administrators), serve the consent TEXT (purpose, consequences, safeguards) and
 * its hash, validate the acknowledgements, store a versioned record and audit it. Default OFF; a licence never turns it on; turning it off is always possible. This card never composes the consent text: it shows
 * what the server returned (as text nodes) and sends back the hash it displayed, so a changed text must be read again. Nothing is persisted by the browser. No timers; one awaited resolver call per click.
 */
export type ConsentInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const MSG_DENIED = 'Only Jira administrators can change this setting.';
const reasonOf = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : r.message || r.reason)) || fallback).slice(0, 400);
const REASON_TEXT: Record<string, string> = {
  NEVER_ENABLED: 'Off. Actions that need an accountable person are refused until you turn this on.',
  DISABLED: 'Off. Actions that need an accountable person are refused; earlier records stay as evidence.',
  TEXT_VERSION_SUPERSEDED: 'Off. The consent text changed since you turned this on, so it must be read and confirmed again.',
  RECORD_UNREADABLE: 'Off. The stored setting could not be read, so it is treated as off.',
};

export function wireIdentityConsent(invoke: ConsentInvoke, doc: Document = document): void {
  const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const stateEl = el<HTMLElement>('ft-idc-state'), purposeEl = el<HTMLElement>('ft-idc-purpose'), listEl = el<HTMLElement>('ft-idc-consequences'), box = el<HTMLElement>('ft-idc-enable-box');
  const ackP = el<HTMLInputElement>('ft-idc-ack-purpose'), ackC = el<HTMLInputElement>('ft-idc-ack-consequences'), typed = el<HTMLInputElement>('ft-idc-confirm');
  const enableBtn = el<HTMLButtonElement>('ft-idc-enable-btn'), disableBtn = el<HTMLButtonElement>('ft-idc-disable-btn'), statusEl = el<HTMLElement>('ft-idc-status');
  if (!stateEl || !purposeEl || !listEl || !box || !ackP || !ackC || !typed || !enableBtn || !disableBtn || !statusEl) return;
  let textHash = '';
  const say = (t: string) => { statusEl.textContent = t.slice(0, 700); };
  const resetAck = () => { ackP.checked = false; ackC.checked = false; typed.value = ''; };

  const render = (d: any) => {
    const enabled = d?.enabled === true;
    textHash = typeof d?.textHash === 'string' ? d.textHash : '';
    stateEl.textContent = enabled ? 'On. Material actions are attributed to the accountable person (a pseudonymous reference, never a name or e-mail address).' : (REASON_TEXT[String(d?.reason)] ?? 'Off.');
    const t = d?.text;
    if (t && typeof t.purpose === 'string') {
      purposeEl.textContent = `Purpose: ${t.purpose}`; purposeEl.hidden = false;
      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
      for (const line of [...(Array.isArray(t.consequences) ? t.consequences : []), ...(Array.isArray(t.safeguards) ? t.safeguards : [])]) { const li = doc.createElement('li'); li.textContent = String(line); listEl.appendChild(li); }
      listEl.hidden = false;
    }
    box.hidden = enabled || textHash === '';
    disableBtn.hidden = !enabled;
    if (enabled) resetAck();
  };
  const load = async () => {
    try { const r = await invoke('ft_identityConsentGet_v1', {}); if (r?.ok && r.data) render(r.data); else { stateEl.textContent = 'Off.'; say(reasonOf(r, MSG_DENIED)); } }
    catch { stateEl.textContent = 'Off.'; say('The setting could not be loaded. Try again.'); }
  };

  enableBtn.addEventListener('click', async () => {
    if (enableBtn.disabled) return;
    if (textHash === '') { say('The consent text is not loaded yet. Reload and try again.'); return; }
    enableBtn.disabled = true;
    try {
      const r = await invoke('ft_identityConsentSet_v1', { action: 'ENABLE', acknowledgedTextHash: textHash, acknowledgePurpose: ackP.checked, acknowledgeConsequences: ackC.checked, typedConfirmation: typed.value.trim() });
      if (r?.ok && r.data) { render(r.data); say(r.data.status === 'UNCHANGED' ? 'It was already on. Nothing changed.' : 'Turned on. The change was recorded in the audit log.'); }
      else { say(reasonOf(r, MSG_DENIED)); if (r?.code === 'CONSENT_TEXT_MISMATCH') void load(); }
    } catch { say('The request could not be completed. Nothing was changed. Try again.'); } finally { enableBtn.disabled = false; }
  });
  disableBtn.addEventListener('click', async () => {
    if (disableBtn.disabled) return;
    disableBtn.disabled = true;
    try {
      const r = await invoke('ft_identityConsentSet_v1', { action: 'DISABLE' });
      if (r?.ok && r.data) { render(r.data); say('Turned off. New actions that need an accountable person are refused; earlier records stay as evidence. The change was recorded in the audit log.'); }
      else say(reasonOf(r, MSG_DENIED));
    } catch { say('The request could not be completed. Try again.'); } finally { disableBtn.disabled = false; }
  });
  void load();
}
