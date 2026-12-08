/**
 * Governance-by-exception view (R76d): the stored exceptions ledger as the administrator sees it. RENDER ONLY: order, severity, derived escalation state, delivery state, coverage and the
 * limitation sentences all arrive from ft_getExceptionsView_v1; nothing is scored or computed here. An absent ledger is said plainly (never an all-clear); a capped list says how many are not
 * shown; incomplete coverage is disclosed in words. Text is set as text, never markup. No timer: the only action is a reload the administrator asks for. A polite live status announces it.
 */
export interface ExceptionsHandlers { onRefresh(): void }
const SEV = /^[A-Z_]{3,20}$/, STATE = /^[A-Z_]{3,30}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const str = (v: unknown, n = 400): string => (typeof v === 'string' ? v.slice(0, n) : '');
const num = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const DELIVERY: Readonly<Record<string, string>> = { GENERATED: 'Notification prepared, not yet sent', DELIVERY_ATTEMPTED: 'Delivery attempted', DELIVERED: 'Delivered', DELIVERY_FAILED: 'Delivery failed', ACKNOWLEDGED: 'Acknowledged by a person' };

export function renderExceptionsView(data: unknown, h: ExceptionsHandlers): { root: HTMLElement; status: HTMLElement } | null {
  const d = data && typeof data === 'object' ? data as Record<string, any> : null;
  if (!d || typeof d.available !== 'boolean') return null;
  const root = el('section', { 'aria-labelledby': 'ft-exv-title', 'data-ft-exceptions': '1', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-exv-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Governance by exception'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-exv-status': '1', style: 'font-size:12px;margin:4px 0;' });
  const refresh = el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 0;' }, 'Reload exceptions');
  refresh.addEventListener('click', () => { status.textContent = 'Reloading...'; h.onRefresh(); });
  if (!d.available) { root.setAttribute('data-ft-state', 'UNAVAILABLE'); root.append(el('p', { style: 'font-size:13px;margin:4px 0;' }, str(d.text)), refresh, status); return { root, status }; }
  root.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `As of ${str(d.asOfUtc, 40) || 'an unknown time'}. ${str(d.statement)}`));
  const cov = d.coverage && typeof d.coverage === 'object' ? d.coverage : {};
  root.appendChild(el('p', { 'data-ft-exv-coverage': cov.incomplete === true ? 'INCOMPLETE' : 'COMPLETE', style: `font-size:12px;margin:2px 0;${cov.incomplete === true ? 'font-weight:600;' : ''}` }, `${cov.incomplete === true ? 'Incomplete: ' : ''}${str(cov.text)}`));
  const items = arr(d.items); root.setAttribute('data-ft-state', cov.incomplete === true ? 'PARTIAL' : items.length === 0 ? 'EMPTY' : 'READY');
  const ul = el('ul', { 'data-ft-exv-list': '1', style: 'margin:6px 0 6px 18px;padding:0;font-size:13px;' });
  for (const it of items as Array<Record<string, any>>) {
    if (!it || typeof it !== 'object' || !SEV.test(String(it.severity)) || !STATE.test(String(it.state))) continue;
    const li = el('li', { 'data-ft-severity': String(it.severity), 'data-ft-state': String(it.state), style: 'margin:0 0 8px 0;' });
    li.appendChild(el('strong', {}, `${String(it.severity)} - ${String(it.state)}${it.escalation === true ? ' - ESCALATED' : ''}`));
    li.appendChild(el('div', {}, str(it.explanation)));
    if (it.escalation === true) li.appendChild(el('div', { style: 'font-size:12px;' }, `Escalation is derived by FirstTry and stays listed while the condition lasts. Reason(s): ${arr(it.escalationReasons).map((r) => str(r, 80)).join(', ') || 'not recorded'}.`));
    const dl = it.delivery && typeof it.delivery === 'object' ? it.delivery : null;
    li.appendChild(el('div', { 'data-ft-delivery': dl ? String(dl.state) : 'NONE', style: 'font-size:12px;' }, dl ? `Notification: ${DELIVERY[String(dl.state)] ?? 'Unknown state'}${num(dl.attempts) ? `, ${num(dl.attempts)} attempt(s)` : ''}${dl.failureCode ? `, failure code ${str(dl.failureCode, 40)}` : ''}${dl.nextRetryAtUtc ? `, next retry ${str(dl.nextRetryAtUtc, 40)}` : ''}.` : (d.deliveryAvailable === false ? 'Notification state could not be read.' : 'No notification was raised for this item in the latest run.')));
    const nc = arr(it.notCovered).map((x) => str(x, 200)).filter(Boolean);
    if (nc.length) li.appendChild(el('div', { style: 'font-size:12px;' }, `Not covered: ${nc.join(' ')}`));
    ul.appendChild(li);
  }
  if (items.length === 0) root.appendChild(el('p', { style: 'font-size:13px;margin:4px 0;' }, 'No open exception needs attention in the latest evaluated run. This is limited to the coverage stated above.'));
  else root.appendChild(ul);
  if (num(d.notShown) > 0) root.appendChild(el('p', { 'data-ft-exv-notshown': '1', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `${num(d.notShown)} more open item(s) are not listed here (the list is capped).`));
  const q = d.quiet && typeof d.quiet === 'object' ? d.quiet : {};
  root.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Quiet (counted, not listed): ${num(q.unchangedNonCritical)} unchanged, ${num(q.improved)} improved, ${num(q.exceptionAccepted)} under an accepted exception, ${num(q.resolvedObserved)} observed resolved. ${str(d.passing && d.passing.coverageStatement)}`));
  root.append(refresh, status);
  return { root, status };
}
