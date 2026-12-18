/**
 * Alerts panel of the gadget (LMR-03). RENDER + WIRING ONLY: the resolvers ft_alertInbox_v1, ft_alertConfig_v1 and ft_alertConfigClear_v1 authorise every call (administrator, licence, flag, URL rules).
 * - Inbox (default, no egress): alerts raised inside the product from the briefing, the escalation ledger and drift; acknowledge one at a time.
 * - Destination (optional external delivery): shown as OFF with the server's sentence unless the server reports egress AVAILABLE (flag on and adapter deployed, which the shipped build never is). The webhook address
 *   is typed into a password field, sent once, never displayed again: only the server's masked host is shown. Removal is always offered and needs an explicit confirmation.
 * Text is always set as text; no timers; one awaited call per action; nothing is stored in the browser.
 */
import { alertExplainLine } from './cardExplain';
import { BTN, SECTION, TABLE, CELL, arr, el, refuseNote, refusalText, stateNote, str, type GovInvoke } from './adminCommon';

const KIND_TEXT: Readonly<Record<string, string>> = Object.freeze({ BRIEFING_READY: 'A briefing is ready', ESCALATION_RAISED: 'Findings were escalated', DRIFT_DETECTED: 'Changes were detected', REVIEW_REMINDER: 'Reviews are waiting for a reviewer', REVIEW_REMINDER_LIMIT: 'Reminders could not be calculated' });
const EGRESS_TEXT: Readonly<Record<string, string>> = Object.freeze({
  OFF: 'External delivery is switched off. Alerts stay in this inbox and nothing is sent anywhere.',
  NO_ADAPTER: 'External delivery is not part of this deployment. Alerts stay in this inbox and nothing is sent anywhere.',
  AVAILABLE: 'External delivery is available. A destination you save here receives counts and ids only, never names, e-mail addresses or issue text.',
});

export function mountAlertsPanel(host: HTMLElement, invoke: GovInvoke, doc: Document = document): void {
  host.setAttribute('data-ft-alerts-panel', '1');
  const box = el(doc, 'section', { style: SECTION, 'aria-labelledby': 'ft-alerts-h' });
  const h = el(doc, 'h3', { id: 'ft-alerts-h', style: 'margin:0 0 6px;font-size:14px;' }, 'Alerts');
  const intro = el(doc, 'p', { style: 'font-size:12px;margin:4px 0;' }, 'Alerts raised by FirstTry about briefings, escalations and detected changes. They are kept in this app; nothing leaves Jira unless an external destination is switched on below.');
  const inboxHost = el(doc, 'div', { 'data-ft-alerts-inbox': '1' }); const destHost = el(doc, 'div', { 'data-ft-alerts-destination': '1' });
  box.append(h, intro, inboxHost, destHost); host.appendChild(box);
  let seq = 0;

  const loadInbox = async (): Promise<void> => {
    stateNote(doc, inboxHost, 'Loading alerts...', 'LOADING');
    let r: any; try { r = await invoke('ft_alertInbox_v1', { action: 'LIST', limit: 20 }); } catch { r = null; }
    if (!r?.ok || !r.data) { refuseNote(doc, inboxHost, r, 'The alerts could not be loaded.', () => { void loadInbox(); }); return; }
    const items = arr(r.data.items);
    inboxHost.replaceChildren();
    inboxHost.setAttribute('data-ft-state', items.length ? 'READY' : 'EMPTY');
    inboxHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:6px 0;', 'data-ft-alerts-count': '1' }, items.length ? `${Number(r.data.unacknowledged) || 0} unacknowledged of ${Number(r.data.total) || items.length} alerts.` : 'No alerts yet. When a briefing is ready or findings are escalated, an alert appears here.'));
    const groups = arr(r.data.groups);
    if (groups.length) {
      inboxHost.appendChild(el(doc, 'h4', { style: 'margin:8px 0 4px;font-size:13px;' }, 'Grouped alerts'));
      const gl = el(doc, 'ul', { style: 'font-size:12px;margin:4px 0;padding-left:18px;', 'data-ft-alerts-groups': '1' });
      for (const g of groups) gl.appendChild(el(doc, 'li', { 'data-ft-alert-group': str(g.groupId, 40), 'data-ft-alert-suppressed': String(Number(g.suppressed) || 0) }, str(g.line, 200)));
      inboxHost.appendChild(gl);
      inboxHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;', 'data-ft-alerts-suppressed-note': '1' }, 'Repeats of an unchanged condition inside one day are grouped and not sent again. A change in severity or count is always reported at once. Repeats stay in the list below, marked; nothing is deleted.'));
    }
    if (r.data.groupsState === 'UNAVAILABLE') inboxHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;', 'data-ft-alerts-groups-unavailable': '1' }, 'The grouped view could not be loaded. The alerts below are complete.'));
    const build = (list: any[], attr: string): HTMLElement => {
    const t = el(doc, 'table', { style: TABLE }); const head = el(doc, 'tr', {}); for (const c of ['When (UTC)', 'What', 'Severity', 'Count', '']) head.appendChild(el(doc, 'th', { style: CELL, scope: 'col' }, c)); t.appendChild(head);
    for (const it of list) {
      const kind = str(it.kind, 40); const tr = el(doc, 'tr', { [attr]: str(it.alertId, 60), 'data-ft-alert-kind': kind });
      const what = (KIND_TEXT[kind] ?? 'Alert') + (it.suppressed ? ' (repeat, not sent again)' : '') + (it.changed ? ' (changed since the last alert)' : ''); const why = alertExplainLine(kind);
      const whatTd = el(doc, 'td', { style: CELL }, what); if (why) whatTd.appendChild(el(doc, 'div', { style: 'font-size:12px;margin-top:2px;', 'data-ft-alert-explain': '1' }, why));
      tr.append(el(doc, 'td', { style: CELL }, str(it.occurredAtUtc, 30)), whatTd, el(doc, 'td', { style: CELL }, str(it.severity, 10)), el(doc, 'td', { style: CELL, 'data-ft-alert-count': '1' }, why ? 'Not calculated' : String(Number(it.count) || 0)));
      const td = el(doc, 'td', { style: CELL });
      if (it.acknowledgedAtUtc) td.textContent = 'Acknowledged';
      else { const b = el(doc, 'button', { type: 'button', style: BTN, 'data-ft-alert-ack': str(it.alertId, 60) }, 'Acknowledge'); b.addEventListener('click', async () => { if (b.disabled) return; b.disabled = true; let a: any; try { a = await invoke('ft_alertInbox_v1', { action: 'ACK', alertId: it.alertId }); } catch { a = null; } if (a?.ok) void loadInbox(); else { b.disabled = false; td.appendChild(el(doc, 'span', { role: 'alert', style: 'font-size:12px;' }, refusalText(a, 'The alert could not be acknowledged. Try again.'))); } }); td.appendChild(b); }
      tr.appendChild(td); t.appendChild(tr);
    }
      return t;
    };
    const crit = arr(r.data.critical); const critN = Number(r.data.criticalUnresolved) || 0;
    if (critN > 0) {
      inboxHost.appendChild(el(doc, 'h4', { style: 'margin:8px 0 4px;font-size:13px;', 'data-ft-alerts-critical-head': String(critN) }, `${critN} critical alert${critN === 1 ? '' : 's'} not yet acknowledged`));
      inboxHost.appendChild(build(crit, 'data-ft-alert-critical'));
      if (critN > crit.length) inboxHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;', 'data-ft-alerts-critical-more': '1' }, `Showing the newest ${crit.length}. Acknowledge some to see the rest.`));
    }
    if (!items.length) return;
    inboxHost.appendChild(el(doc, 'h4', { style: 'margin:8px 0 4px;font-size:13px;' }, 'Latest alerts'));
    inboxHost.appendChild(build(items, 'data-ft-alert'));
  };

  const loadDestination = async (): Promise<void> => {
    stateNote(doc, destHost, 'Loading destination...', 'LOADING');
    let r: any; try { r = await invoke('ft_alertInbox_v1', { action: 'STATUS' }); } catch { r = null; }
    if (!r?.ok || !r.data) { refuseNote(doc, destHost, r, 'The destination could not be loaded.', () => { void loadDestination(); }); return; }
    const d = r.data; seq = Number.isInteger(d.seq) ? d.seq : 0; destHost.replaceChildren();
    destHost.setAttribute('data-ft-state', 'READY'); destHost.setAttribute('data-ft-egress', str(d.egress, 20));
    destHost.appendChild(el(doc, 'h4', { style: 'margin:10px 0 4px;font-size:13px;' }, 'External destination (optional)'));
    destHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:4px 0;', 'data-ft-alerts-egress': '1' }, EGRESS_TEXT[str(d.egress, 20)] ?? EGRESS_TEXT.OFF));
    const dest = d.destination && typeof d.destination === 'object' ? d.destination : null;
    if (dest) {
      destHost.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:4px 0;', 'data-ft-alerts-current': '1' }, `Current destination: ${str(dest.kind, 10)} at ${str(dest.maskedDestination, 80)}, ${dest.enabled ? 'enabled' : 'disabled'}, minimum severity ${str(dest.minSeverity, 10)}. The address itself is never shown. Waiting: ${d.pending ?? 'unknown'}; failed for good: ${d.deadLetters ?? 'unknown'}.`));
    }
    const note = el(doc, 'p', { role: 'status', 'aria-live': 'polite', style: 'font-size:12px;margin:4px 0;', 'data-ft-alerts-note': '1' });
    if (d.egress === 'AVAILABLE') {
      const kind = el(doc, 'select', { 'aria-label': 'Destination type', 'data-ft-alerts-kind': '1' }); for (const [v, t] of [['SLACK', 'Slack incoming webhook'], ['TEAMS', 'Microsoft Teams incoming webhook']]) kind.appendChild(el(doc, 'option', { value: v }, t));
      const url = el(doc, 'input', { type: 'password', autocomplete: 'off', 'aria-label': 'Webhook address', 'data-ft-alerts-url': '1', style: 'min-width:280px;' });
      const sev = el(doc, 'select', { 'aria-label': 'Minimum severity', 'data-ft-alerts-sev': '1' }); for (const v of ['LOW', 'MEDIUM', 'HIGH']) sev.appendChild(el(doc, 'option', { value: v }, v));
      const save = el(doc, 'button', { type: 'button', style: BTN, 'data-ft-alerts-save': '1' }, 'Save destination');
      save.addEventListener('click', async () => {
        if (save.disabled) return; save.disabled = true; const typed = (url as HTMLInputElement).value;
        let a: any; try { a = await invoke('ft_alertConfig_v1', { action: 'SET', destinationKind: (kind as HTMLSelectElement).value, webhookUrl: typed, enabled: true, minSeverity: (sev as HTMLSelectElement).value, expectedSeq: seq }); } catch { a = null; }
        (url as HTMLInputElement).value = '';   // the address is never kept in the page after the call
        if (a?.ok) { void loadDestination(); } else { note.textContent = refusalText(a, 'The destination could not be saved. Nothing was changed.'); save.disabled = false; }
      });
      destHost.append(el(doc, 'label', { style: 'font-size:12px;display:block;margin:4px 0;' }, 'Type '), kind, el(doc, 'label', { style: 'font-size:12px;display:block;margin:4px 0;' }, 'Webhook address (kept in secret storage, never shown again) '), url, el(doc, 'label', { style: 'font-size:12px;display:block;margin:4px 0;' }, 'Minimum severity '), sev, save);
    }
    if (dest || d.secretPresent) {
      const clear = el(doc, 'button', { type: 'button', style: BTN, 'data-ft-alerts-clear': '1' }, 'Remove destination');
      clear.addEventListener('click', async () => {
        if (clear.disabled) return;
        if (clear.getAttribute('data-armed') !== '1') { clear.setAttribute('data-armed', '1'); clear.textContent = 'Confirm: remove destination, address and queued alerts'; return; }
        clear.disabled = true; let a: any; try { a = await invoke('ft_alertConfigClear_v1', { expectedSeq: seq }); } catch { a = null; }
        if (a?.ok) void loadDestination(); else { note.textContent = refusalText(a, 'The destination could not be removed. Try again.'); clear.disabled = false; clear.removeAttribute('data-armed'); clear.textContent = 'Remove destination'; }
      });
      destHost.appendChild(clear);
    }
    destHost.appendChild(note);
  };

  void loadInbox(); void loadDestination();
}
