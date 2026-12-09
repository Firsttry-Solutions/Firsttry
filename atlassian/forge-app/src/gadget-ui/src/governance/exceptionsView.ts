/**
 * Exception register (R76f, workflow W6): every accepted-risk exception of the installation with its lifecycle (in force, not yet in force, expired, revoked), when it expires, who must review it
 * and whether the risk is open again. READ ONLY here; "Manage" opens the item workspace where an exception is requested, renewed or revoked (each write is re-authorised, confirmed and idempotent
 * there). The list is the server's (ft_getExceptionRegister_v1: bounded scan; an unfinished scan, an unreadable ledger and an empty register are each shown as what they are).
 */
import { BTN, el, explain, showState, shortId, stateOf, str, dateOnly, type GovInvoke } from './common';

const LABEL: Readonly<Record<string, string>> = { ACTIVE: 'In force', NOT_YET_IN_FORCE: 'Not yet in force', EXPIRED: 'Expired (risk resolved)', ACCEPTED_EXPIRED_OPEN: 'Expired: the risk is open again', REVOKED: 'Revoked' };

export function mountExceptionRegister(host: HTMLElement, invoke: GovInvoke, onManage: (reviewItemId: string) => void): { reload(): void } {
  host.setAttribute('data-ft-exception-register', '1');
  const root = el('section', { 'aria-labelledby': 'ft-exr-title', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-exr-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Exception register'));
  const refresh = el('button', { type: 'button', style: BTN }, 'Refresh register'); const body = el('div', { 'aria-live': 'polite' });
  root.append(refresh, body); host.appendChild(root);
  let cursor: string | null = null;
  const load = async (append: boolean): Promise<void> => {
    if (!append) { cursor = null; showState(body, 'LOADING', 'Loading the exception register...'); }
    const r = await invoke('ft_getExceptionRegister_v1', append && cursor ? { limit: 25, cursor } : { limit: 25 });
    const page = r && r.ok && r.data && r.data.page && Array.isArray(r.data.page.items) ? r.data.page : null;
    if (!page) { showState(body, stateOf(r), explain(r, 'The exception register could not be loaded.'), () => { void load(false); }); return; }
    const rows: Array<Record<string, any>> = page.items; const scan = (r.data.scan || {}) as Record<string, any>;
    if (!append) body.replaceChildren();
    body.querySelectorAll('[data-ft-more],[data-ft-scan]').forEach((n) => n.remove());
    if (rows.length === 0 && !append && scan.complete === true) { body.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: no exception has been requested. Record a decision and an approval for an item, then request an exception for it.')); return; }
    const list = body.querySelector('ul') ?? body.appendChild(el('ul', { style: 'margin:4px 0;padding-left:18px;' }));
    for (const x of rows) {
      if (x.ledgerStatus === 'INVALID') { list.appendChild(el('li', { 'data-ft-state': 'PARTIAL', 'data-item': str(x.reviewItemId) }, `Partial: the record of item ${shortId(x.reviewItemId)} could not be verified (${str(x.code, 60)}). It is not hidden; contact support if it persists.`)); continue; }
      const li = el('li', { 'data-item': str(x.reviewItemId), 'data-ft-exception-state': str(x.state), style: 'margin:6px 0;font-size:12px;' });
      li.appendChild(el('strong', {}, `${LABEL[str(x.state)] ?? str(x.state)} · ${str(x.findingId)} · project ${str(x.projectId)}`));
      li.appendChild(el('div', {}, `Expires ${dateOnly(x.expiresAtUtc)}, review by ${dateOnly(x.reviewByUtc)}. Approval: ${str(x.approvalOutcome) || 'none'}${x.independentApprovalEstablished ? ' (independent)' : ''}. Renewed ${Number(x.renewalCount) || 0} time(s). Risk: ${str(x.riskStatus)}.${x.expiredBySystem ? ' Expired automatically by the system.' : ''}${x.revokeReasonCode ? ` Revoked: ${str(x.revokeReasonCode, 60)}.` : ''}`));
      const b = el('button', { type: 'button', style: BTN, 'data-ft-manage-exception': '1' }, 'Manage'); b.addEventListener('click', () => onManage(str(x.reviewItemId, 80))); li.appendChild(b);
      list.appendChild(li);
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null;
    if (scan.complete !== true || cursor || Number(scan.invalidLedgers) > 0) {
      const w = el('div', { 'data-ft-scan': '1' }); w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;' }, `Partial: ${Number(scan.itemsScanned) || 0} item(s) were checked${scan.complete === true ? '' : '; more exist'}${Number(scan.invalidLedgers) > 0 ? `; ${Number(scan.invalidLedgers)} record(s) could not be verified` : ''}.`));
      if (cursor) { const m = el('button', { type: 'button', style: BTN, 'data-ft-more': '1' }, 'Check more items'); m.addEventListener('click', () => { void load(true); }); w.appendChild(m); }
      body.appendChild(w);
    }
  };
  refresh.addEventListener('click', () => { void load(false).catch(() => showState(body, 'ERROR', 'The exception register could not be loaded.', () => { void load(false); })); });
  void load(false).catch(() => showState(body, 'ERROR', 'The exception register could not be loaded.', () => { void load(false); }));
  return { reload: () => { void load(false).catch(() => showState(body, 'ERROR', 'The exception register could not be loaded.', () => { void load(false); })); } };
}
