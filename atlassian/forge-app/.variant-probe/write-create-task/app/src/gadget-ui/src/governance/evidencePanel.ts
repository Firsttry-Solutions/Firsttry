/**
 * Governance records (R76 final closure, GOVB): the customer-facing READS that depend on the privileged writes. They show what the decisions, exceptions, remediation plans and verifications recorded, and
 * never decide anything: exception register (ft_getExceptionRegister_v1), item record lookup (ft_getItemStatus_v1, ft_getOutcomeEvidenceRow_v1, ft_queryHistory_v1) and the control-to-evidence map
 * (ft_getControlEvidenceMap_v1). Every sentence of a limitation comes from the server; the map is NOT a certification and the panel repeats the server's statement. An empty list is said as "none recorded",
 * an invalid ledger is a visible row, an incomplete scan is disclosed and pageable. Reads of stored evidence stay available in every licence state (the server's lapse policy); any refusal is shown in the server's words.
 */
import { BTN, CELL, SECTION, TABLE, arr, el, refuseNote, refusalText, stateNote, str, type GovInvoke } from './adminCommon';

const ITEM = /^rvw_[0-9a-f]{32}$/;
const RISK_TEXT: Readonly<Record<string, string>> = { RISK_ACCEPTED_ACTIVE: 'Risk accepted (exception in force)', RISK_ACCEPTED_EXPIRED_OPEN: 'Accepted-risk exception expired and the risk is still open', RESOLVED_VERIFIED: 'Resolved and verified', OPEN: 'Open', REMEDIATION_PLANNED: 'Remediation planned', PENDING_VERIFICATION: 'Waiting for verification' };
const kv = (doc: Document, dl: HTMLElement, k: string, v: string): void => { dl.appendChild(el(doc, 'dt', { style: 'font-weight:600;font-size:12px;' }, k)); dl.appendChild(el(doc, 'dd', { style: 'margin:0 0 4px 0;font-size:13px;' }, v)); };

export function mountEvidencePanel(host: HTMLElement, invoke: GovInvoke, doc: Document = document): { reload: () => Promise<void>; lookup: (id: string) => Promise<void> } {
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-evd-title', 'data-ft-governance-records': '1', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-evd-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Governance records'));
  const reg = el(doc, 'div', { 'data-ft-register': '1' }), look = el(doc, 'div', { 'data-ft-lookup': '1' }), map = el(doc, 'div', { 'data-ft-controlmap': '1' }), status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-evd-status': '1', style: 'font-size:12px;margin:4px 0;' });
  root.append(reg, look, map, status); host.appendChild(root);
  let rows: Array<Record<string, any>> = []; let cursor: string | null = null;

  async function loadRegister(append = false): Promise<void> {
    if (!append) { rows = []; cursor = null; } stateNote(doc, reg, 'Loading the exception register...', 'LOADING');
    let r: any; try { r = await invoke('ft_getExceptionRegister_v1', { limit: 25, ...(cursor ? { cursor } : {}) }); } catch { r = null; }
    if (!(r && r.ok === true && r.data && r.data.page && Array.isArray(r.data.page.items))) { refuseNote(doc, reg, r, 'The exception register could not be loaded.', () => { void loadRegister(append); }); return; }
    rows = [...rows, ...r.data.page.items]; cursor = typeof r.data.page.nextCursor === 'string' ? r.data.page.nextCursor : null;
    const w = el(doc, 'div', { 'data-ft-state': rows.length === 0 ? 'EMPTY' : 'READY' }); w.appendChild(el(doc, 'h4', { style: 'margin:6px 0 2px 0;font-size:14px;' }, 'Exception register (accepted risks)'));
    if (r.data.scan && r.data.scan.complete === false) w.appendChild(el(doc, 'p', { 'data-ft-register-partial': '1', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `Partial: ${Number(r.data.scan.itemsScanned) || 0} item(s) scanned so far; load more to continue. Items not yet scanned are not counted as having no exception.`));
    if (Number(r.data.scan && r.data.scan.invalidLedgers) > 0) w.appendChild(el(doc, 'p', { style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `${Number(r.data.scan.invalidLedgers)} item record(s) failed their integrity check and are listed as invalid below.`));
    if (rows.length === 0) w.appendChild(el(doc, 'p', { style: 'font-size:13px;margin:4px 0;' }, 'No exception has been recorded. An exception is created from an approved "accept risk" decision.'));
    else {
      const t = el(doc, 'table', { style: TABLE, 'aria-label': 'Exception register' }), hr = el(doc, 'tr'); for (const h of ['Review item', 'State', 'Finding / project', 'Expires (UTC)', 'Review by', 'Renewals', 'Risk now', 'Independent approval', '']) hr.appendChild(el(doc, 'th', { scope: 'col', style: CELL }, h)); t.appendChild(el(doc, 'thead')).appendChild(hr);
      const tb = el(doc, 'tbody');
      for (const x of rows) {
        const id = str(x.reviewItemId, 50); if (!ITEM.test(id)) continue; const tr = el(doc, 'tr', { 'data-ft-state': str(x.ledgerStatus === 'INVALID' ? 'INVALID' : x.state, 30), 'data-ft-register-item': id });
        if (x.ledgerStatus === 'INVALID') { tr.appendChild(el(doc, 'td', { style: CELL }, id)); tr.appendChild(el(doc, 'td', { colspan: '8', style: CELL }, `Integrity check failed (${str(x.code, 60)}); not shown.`)); tb.appendChild(tr); continue; }
        for (const v of [id, str(x.state, 30), `${str(x.findingId, 60)} / ${str(x.projectId, 20)}`, str(x.expiresAtUtc, 30), str(x.reviewByUtc, 30), String(Number(x.renewalCount) || 0), RISK_TEXT[str(x.riskStatus, 40)] ?? str(x.riskStatus, 40), x.independentApprovalEstablished === true ? 'Established' : 'Not established']) tr.appendChild(el(doc, 'td', { style: CELL }, v));
        const td = el(doc, 'td', { style: CELL }); const b = el(doc, 'button', { type: 'button', 'data-ft-open-record': id, style: BTN }, 'Open record'); b.addEventListener('click', () => { void lookup(id); }); td.appendChild(b); tr.appendChild(td); tb.appendChild(tr);
      }
      t.appendChild(tb); w.appendChild(t);
    }
    if (cursor) { const more = el(doc, 'button', { type: 'button', 'data-ft-register-more': '1', style: BTN }, 'Load more'); more.addEventListener('click', () => { void loadRegister(true); }); w.appendChild(more); }
    reg.replaceChildren(w);
  }

  const form = el(doc, 'form', { 'aria-label': 'Look up one review item record', 'data-ft-lookup-form': '1' });
  form.appendChild(el(doc, 'h4', { style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Look up one review item'));
  const inp = el(doc, 'input', { type: 'text', id: 'ft-evd-item', autocomplete: 'off', maxlength: '40', name: 'reviewItemId', 'aria-describedby': 'ft-evd-item-h' }); const lblEl = el(doc, 'label', { for: 'ft-evd-item', style: 'display:block;font-size:13px;font-weight:600;' }, 'Review item id');
  const err = el(doc, 'p', { role: 'alert', 'aria-live': 'assertive', 'data-ft-lookup-error': '1', style: 'font-size:12px;margin:2px 0;' }); const out = el(doc, 'div', { 'data-ft-lookup-out': '1' });
  form.append(lblEl, el(doc, 'span', { id: 'ft-evd-item-h', style: 'display:block;font-size:12px;' }, 'Starts with rvw_. Shows the current decision, exception, plan and verification and the full record history.'), inp, el(doc, 'button', { type: 'submit', style: BTN }, 'Show record'), err);
  form.addEventListener('submit', (e) => { e.preventDefault(); void lookup((inp as HTMLInputElement).value.trim()); });
  look.append(form, out);
  let hist: any[] = []; let hcur: string | null = null; let histTotal: number | null = null;

  async function lookup(id: string, append = false): Promise<void> {
    err.textContent = ''; if (!ITEM.test(id)) { err.textContent = 'The review item id must look like rvw_ followed by 32 hex characters.'; return; }
    (inp as HTMLInputElement).value = id; if (!append) { hist = []; hcur = null; histTotal = null; } stateNote(doc, out, 'Loading the record...', 'LOADING');
    const call = async (k: string, p: Record<string, unknown>): Promise<any> => { try { return await invoke(k, p); } catch { return null; } };
    const [s, ev, h] = await Promise.all([call('ft_getItemStatus_v1', { reviewItemId: id }), call('ft_getOutcomeEvidenceRow_v1', { reviewItemId: id }), call('ft_queryHistory_v1', { reviewItemId: id, limit: 25, ...(hcur ? { cursor: hcur } : {}) })]);
    if (!(s && s.ok === true && s.data)) { refuseNote(doc, out, s, 'The record could not be loaded.', () => { void lookup(id); }); return; }
    if (h && h.ok === true && h.data && Array.isArray(h.data.items)) { hist = [...hist, ...h.data.items]; hcur = typeof h.data.nextCursor === 'string' ? h.data.nextCursor : null; histTotal = Number.isInteger(h.data.total) ? h.data.total : histTotal; }
    const d = s.data; const w = el(doc, 'div', { 'data-ft-state': 'READY', 'data-ft-risk': str(d.riskStatus, 40) }); const dl = el(doc, 'dl', { style: 'margin:4px 0;' });
    kv(doc, dl, 'Finding / project', `${str(d.findingId, 60)} / ${str(d.projectId, 20)}`); kv(doc, dl, 'Risk now', RISK_TEXT[str(d.riskStatus, 40)] ?? str(d.riskStatus, 40)); if (arr(d.riskReasons).length) kv(doc, dl, 'Why', arr(d.riskReasons).map((x) => str(x, 60)).join(', '));
    kv(doc, dl, 'Decision', d.decision ? `${str(d.decision.outcome, 40)} (${str(d.decision.state, 40)})` : 'None recorded');
    kv(doc, dl, 'Exception', d.exception ? `${str(d.exception.lifecycle, 30)}, expires ${str(d.exception.expiresAtUtc, 30)}, review by ${str(d.exception.reviewByUtc, 30)}` : 'None recorded');
    kv(doc, dl, 'Remediation plan', d.remediation ? `${str(d.remediation.state, 30)}, ${str(d.remediation.priority, 12)}, owner ${str(d.remediation.ownerSlot, 41)}, due ${str(d.remediation.deadlineUtc, 30)}` : 'None recorded');
    kv(doc, dl, 'Verification', d.verification ? `${str(d.verification.outcome, 30)} (${str(d.verification.modeLabel, 80)})` : 'None recorded');
    if (ev && ev.ok === true && ev.data) kv(doc, dl, 'Independent approval', ev.data.independentApprovalEstablished === true ? 'Established: every approval and exception in force was made by a person separate from the reviewer.' : 'Not established.'); else kv(doc, dl, 'Evidence row', refusalText(ev, 'The evidence row could not be loaded.'));
    w.appendChild(dl); w.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, `${Number(d.recordCount) || 0} record(s) in the history. Justification text is internal and is not part of any export.`));
    if (hist.length) {
      const t = el(doc, 'table', { style: TABLE, 'aria-label': 'Record history' }), hr = el(doc, 'tr'); for (const x of ['#', 'Kind', 'Created (UTC)', 'Outcome or status', 'By', 'Content hash']) hr.appendChild(el(doc, 'th', { scope: 'col', style: CELL }, x)); t.appendChild(el(doc, 'thead')).appendChild(hr);
      const tb = el(doc, 'tbody'); for (const x of hist) { const tr = el(doc, 'tr'); for (const v of [String(Number(x.sequence) || 0), str(x.kind, 20), str(x.createdAtUtc, 30), str((x.summary && (x.summary.outcome || x.summary.status)) || '', 40), str(x.actorLabel, 40), str(x.contentHash, 64).slice(0, 12)]) tr.appendChild(el(doc, 'td', { style: CELL }, v)); tb.appendChild(tr); }
      t.appendChild(tb); w.appendChild(t);
      if (hcur) { const more = el(doc, 'button', { type: 'button', 'data-ft-history-more': '1', style: BTN }, `Load more history${histTotal !== null ? ` (${hist.length} of ${histTotal})` : ''}`); more.addEventListener('click', () => { void lookup(id, true); }); w.appendChild(more); }
    } else if (!(h && h.ok === true)) w.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;font-weight:600;' }, refusalText(h, 'The history could not be loaded.')));
    out.replaceChildren(w);
  }

  async function loadMap(): Promise<void> {
    stateNote(doc, map, 'Loading the control evidence map...', 'LOADING');
    let r: any; try { r = await invoke('ft_getControlEvidenceMap_v1', {}); } catch { r = null; }
    if (!(r && r.ok === true && r.data && Array.isArray(r.data.objectives))) { refuseNote(doc, map, r, 'The control evidence map could not be loaded.', () => { void loadMap(); }); return; }
    const w = el(doc, 'div', { 'data-ft-state': 'READY' }); w.appendChild(el(doc, 'h4', { style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Which governance evidence exists'));
    w.appendChild(el(doc, 'p', { 'data-ft-controlmap-statement': '1', style: 'font-size:12px;margin:2px 0;font-weight:600;' }, str(r.data.statement, 700)));
    const ul = el(doc, 'ul', { style: 'margin:2px 0 2px 18px;padding:0;font-size:13px;' });
    for (const o of arr(r.data.objectives)) { const st = str(o && o.state, 30); ul.appendChild(el(doc, 'li', { 'data-ft-objective': str(o && o.objectiveId, 40), 'data-ft-state': st }, `${str(o && o.statement, 300)} ${st === 'EVIDENCE_PRESENT' ? `Evidence present (${Number(o.count) || 0} record(s) in ${str(o.evidenceSource, 40)}).` : st === 'NO_EVIDENCE' ? `No evidence recorded in ${str(o.evidenceSource, 40)}.` : `Could not be read from ${str(o.evidenceSource, 40)}; not counted as absent.`}`)); }
    w.appendChild(ul); map.replaceChildren(w);
  }
  const all = async (): Promise<void> => { await Promise.all([loadRegister(), loadMap()]); };
  void all();
  return { reload: all, lookup };
}
