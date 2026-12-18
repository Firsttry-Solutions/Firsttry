/**
 * Audit-trail retention card of the gadget (R76 AUDIT3). Presentation only: the resolver ft_auditRetention_v1 validates, enforces the bounds, decides reduction versus increase (an increase needs an entitlement and the cost
 * acknowledgement), audits the change and COMPUTES the effective retention. This card never states a retention itself: it shows what the server returned (as text nodes), including the customer-visible TRUNCATION WARNING
 * when events were already dropped or the next drop is projected soon. A reduction is always available in every licence state. No timers; one awaited call per click; nothing is stored by the browser.
 */
export type RetentionInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reasonOf = (r: any, fallback: string): string => String((r && (r.message || r.reason)) || fallback).slice(0, 400);
const fmtBytes = (n: number): string => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function wireAuditRetention(invoke: RetentionInvoke, doc: Document = document): void {
  const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const stateEl = el<HTMLElement>('ft-art-state'), warnEl = el<HTMLElement>('ft-art-warning'), ttl = el<HTMLInputElement>('ft-art-ttl'), cap = el<HTMLInputElement>('ft-art-cap'), costEl = el<HTMLElement>('ft-art-cost');
  const ack = el<HTMLInputElement>('ft-art-ack'), ackRow = el<HTMLElement>('ft-art-ack-row'), previewBtn = el<HTMLButtonElement>('ft-art-preview-btn'), saveBtn = el<HTMLButtonElement>('ft-art-save-btn'), statusEl = el<HTMLElement>('ft-art-status');
  if (!stateEl || !warnEl || !ttl || !cap || !costEl || !ack || !ackRow || !previewBtn || !saveBtn || !statusEl) return;
  let seq = 0; let change: string = 'UNCHANGED';
  const say = (t: string) => { statusEl.textContent = t.slice(0, 700); };
  const costText = (c: any): string => c && typeof c === 'object' ? `Projected at most ${Number(c.retainedEventsMax).toLocaleString('en-US')} events, about ${fmtBytes(Number(c.storedBytesMax))} stored${c.kvsWritesPerDay === null ? ' (worst case: not enough history to estimate the rate yet)' : `, about ${c.kvsWritesPerDay} storage writes and ${c.kvsReadsPerDay} reads per day`}.` : '';
  const render = (d: any) => {
    const rt = d?.retention; seq = Number.isInteger(d?.seq) ? d.seq : seq;
    if (d?.settings) { ttl.value = String(d.settings.ttlDays); cap.value = String(d.settings.cap); }
    if (rt && typeof rt === 'object') {
      const eff = `${rt.effectiveIsUpperBound ? 'at most ' : 'about '}${rt.effectiveRetentionDays} days`;
      stateEl.textContent = `Configured: age limit ${rt.ttlDays} days, cap ${Number(rt.cap).toLocaleString('en-US')} events. Effective retention: ${eff}${rt.eventsPerDay === null ? ' (the event rate cannot be estimated yet)' : ` at about ${rt.eventsPerDay} events per day`}. ${rt.retainedEvents} events kept.`;
      warnEl.textContent = rt.warning && typeof rt.warningText === 'string' ? `Truncation warning: ${rt.warningText}` : ''; warnEl.hidden = !rt.warning;
      costEl.textContent = costText(rt.cost);
    }
  };
  const load = async () => {
    try { const r = await invoke('ft_auditRetention_v1', { action: 'GET' }); if (r?.ok && r.data) render(r.data); else { stateEl.textContent = 'Unavailable.'; say(reasonOf(r, 'Only Jira administrators can view this setting.')); } }
    catch { stateEl.textContent = 'Unavailable.'; say('The setting could not be loaded. Try again.'); }
  };
  const body = (action: string): Record<string, unknown> => ({ action, ttlDays: Number(ttl.value), cap: Number(cap.value), ...(action === 'SET' ? { expectedSeq: seq, acknowledgeProjectedCost: ack.checked } : {}) });
  previewBtn.addEventListener('click', async () => {
    if (previewBtn.disabled) return; previewBtn.disabled = true;
    try {
      const r = await invoke('ft_auditRetention_v1', body('PREVIEW'));
      if (r?.ok && r.data?.proposal) { const p = r.data.proposal; change = String(p.change); ackRow.hidden = change !== 'INCREASE'; costEl.textContent = costText(p.cost);
        say(change === 'UNCHANGED' ? 'No change.' : change === 'REDUCTION' ? 'A reduction: it takes effect at once and removes the oldest events beyond the new limits. It is always allowed.' : 'An increase: it needs an active licence or trial, and stores and trims more data. Confirm the projected cost, then save.'); }
      else say(reasonOf(r, 'The proposal could not be checked.'));
    } catch { say('The request could not be completed. Nothing was changed.'); } finally { previewBtn.disabled = false; }
  });
  saveBtn.addEventListener('click', async () => {
    if (saveBtn.disabled) return; saveBtn.disabled = true;
    try {
      const r = await invoke('ft_auditRetention_v1', body('SET'));
      if (r?.ok && r.data) { if (r.data.status === 'APPLIED') { render({ ...r.data, retention: r.data.retention }); ack.checked = false; ackRow.hidden = true; say('Saved. The change was recorded in the audit log.'); } else say('Nothing changed.'); }
      else { say(reasonOf(r, 'The setting could not be saved. Nothing was changed.')); if (r?.code === 'STALE_VIEW') void load(); }
    } catch { say('The request could not be completed. Nothing was changed. Try again.'); } finally { saveBtn.disabled = false; }
  });
  void load();
}
