/**
 * Review campaign detail panel (R77 WS5 mount of the campaign read keys and the two campaign writes that had no gadget caller). RENDER AND CALL ONLY over six existing resolver keys of
 * src/resolvers/enterprise/modules/campaigns.ts: ft_campList_v1 (choose a campaign), ft_campGet_v1 (summary), ft_campProgress_v1 (counts), ft_campCompletion_v1 (completion criteria),
 * ft_campVerifyIntegrity_v1 (re-check of the stored records) and, as conditional writes, ft_campRevise_v1 and ft_campAdvanceRecurrence_v1. Authority, licence, identity approval, which state
 * may follow which and every validation are the server's; this file shows the server's data and sentences and asks for an explicit confirmation before a write. Nothing is requested until the
 * administrator presses a button; no timers; text is always set as text. Creating a campaign, changing its state and assigning items stay in the campaigns section (campaignsView.ts).
 *
 * Visible states (data-ft-state): list IDLE, LOADING, READY, EMPTY, PARTIAL, LICENCE, UNAUTHORISED, ERROR; each detail part LOADING, READY, NOT_FOUND, LICENCE, UNAUTHORISED, ERROR;
 * the integrity check on [data-ft-verify-state]: IDLE, WORKING, CONSISTENT, PROBLEMS, LICENCE, UNAUTHORISED, NOT_FOUND, ERROR; writes on [data-ft-write-state]: IDLE, WORKING, APPLIED, REPLAY,
 * NO_CHANGE, LICENCE, IDENTITY, STALE, REFUSED, ERROR. A state is always a word on screen, never colour alone.
 */
import { BTN, BTN_PRIMARY, FIELD, INPUT, confirmAction, dateOnly, el, explain, keyHolder, shortId, stateOf, str, type GovInvoke } from './common';

export type CampListState = 'IDLE' | 'LOADING' | 'READY' | 'EMPTY' | 'PARTIAL' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
export type CampPartState = 'LOADING' | 'READY' | 'NOT_FOUND' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
export type CampVerifyState = 'IDLE' | 'WORKING' | 'CONSISTENT' | 'PROBLEMS' | 'LICENCE' | 'UNAUTHORISED' | 'NOT_FOUND' | 'ERROR';
export type CampWriteState = 'IDLE' | 'WORKING' | 'APPLIED' | 'REPLAY' | 'NO_CHANGE' | 'LICENCE' | 'IDENTITY' | 'STALE' | 'REFUSED' | 'ERROR';

const LEAD: Readonly<Record<string, string>> = { LOADING: 'Loading: ', EMPTY: 'Nothing here yet: ', PARTIAL: 'Partial: ', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', NOT_FOUND: 'Not found: ', ERROR: 'Error: ' };
const CAMPAIGN_ID = /^cmp_[0-9a-f]{32}$/, HASH = /^[0-9a-f]{64}$/;
const STATUS_WORD: Readonly<Record<string, string>> = { NOT_REVIEWABLE: 'Not reviewable', UNASSIGNED: 'Unassigned', ASSIGNED: 'Assigned', DECIDED_AWAITING_APPROVAL: 'Decided, awaiting approval', DEFERRED: 'Deferred', COMPLETE: 'Complete' };
const UNMET: Readonly<Record<string, string>> = { ITEMS_INCOMPLETE_READ: 'Not every item could be read, so the criteria cannot be judged yet.', MINIMUM_REVIEWABLE_ITEMS_NOT_MET: 'Fewer reviewable items than the template requires.', NOT_REVIEWABLE_ITEMS_PRESENT: 'The template requires every item to be reviewable, and some are not.' };
const PROBLEM: Readonly<Record<string, string>> = {
  VERSION_RECORD_MISSING_OR_CORRUPT: 'A stored version of the campaign is missing or cannot be read.', ITEM_RECORD_MISSING: 'A review item that the campaign lists is missing.', ITEM_RECORD_INVALID: 'A review item record is not valid.',
  IMMUTABLE_CORE_CHANGED: 'A field that must never change differs between versions.', EVIDENCE_BINDING_CHANGED: 'The evidence binding differs between versions.', VERSIONS_NOT_CONSECUTIVE: 'The version numbers are not consecutive.',
  VERSION_NOT_CHAINED_TO_PREVIOUS: 'A version is not linked to the one before it.', ROOT_RECORD_MISMATCH: 'The first version does not match the campaign id.', NOT_A_CAMPAIGN_INSTANCE: 'A stored record is not a campaign.',
  ITEM_EVIDENCE_HASH_DIFFERS_FROM_CAMPAIGN: 'An item is bound to different evidence than the campaign.', ITEM_BELONGS_TO_OTHER_CAMPAIGN: 'An item belongs to another campaign.', ITEM_NOT_IN_CAMPAIGN_ITEM_LIST: 'An item is not in the campaign item list.', NOT_A_REVIEW_ITEM: 'A listed item is not a review item.',
  BOUND_EVIDENCE_DIFFERS_FROM_EXPECTED: 'The evidence this campaign is bound to is not the evidence hash you entered.',
};
const GUARANTEE: Readonly<Record<string, string>> = { KEYED_COMMITMENT_V2: 'Person references are stored as keyed commitments.', LEGACY_UNKEYED_V1: 'Stored before the keyed format: person references are pseudonyms with a weaker protection.', NO_PERSON_REFERENCES: 'No person is recorded in this campaign.' };
const IDENTITY_CODES: ReadonlySet<string> = new Set(['IDENTITY_PERSISTENCE_NOT_APPROVED', 'IDENTITY_SECRET_UNAVAILABLE']);
const STALE_CODES: ReadonlySet<string> = new Set(['VERSION_CONFLICT', 'CONFLICT', 'CAMPAIGN_NOT_FOUND', 'IDEMPOTENCY_KEY_CONFLICT', 'ITEM_SEQUENCE_CONFLICT']);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});

/** The part-state a failed read envelope maps to, with the server's sentence. */
function failure(r: any, fallback: string): { state: 'LICENCE' | 'UNAUTHORISED' | 'NOT_FOUND' | 'ERROR'; text: string } {
  const code = r && typeof r === 'object' ? String(r.code ?? '') : '';
  if (code === 'LICENSE_REQUIRED' || (r && r.status === 'LICENSE_REQUIRED')) return { state: 'LICENCE', text: explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable.') };
  if (code === 'CAMPAIGN_NOT_FOUND') return { state: 'NOT_FOUND', text: explain(r, 'That campaign was not found. Reload the list.') };
  if (code.startsWith('DENIED') || stateOf(r) === 'UNAUTHORISED') return { state: 'UNAUTHORISED', text: explain(r, 'Jira administrator permission is required.') };
  return { state: 'ERROR', text: explain(r, fallback) };
}

export function mountCampaignDetailPanel(host: HTMLElement, invoke: GovInvoke): { root: HTMLElement; load(): void; open(campaignId: string): void } {
  host.setAttribute('data-ft-campaign-detail-panel', '1');
  const root = el('section', { id: 'ft-campaign-detail-panel', 'aria-labelledby': 'ft-cd-title', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-cd-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Campaign progress and record check'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'Shows one review campaign: its summary, how many items are in each state, whether the template\'s completion criteria are met, and a re-check that the stored campaign records agree with each other. These are reads of stored records; they are not a certification, an audit opinion or a signature, and a met criterion does not complete the campaign. Reading needs no subscription. Revising a campaign on newer evidence needs an active subscription and, if people are named in it, recording who acted must be enabled; otherwise it is refused and nothing is written. Nothing is read from Jira and nothing in Jira is changed.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-cd-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const listOut = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', 'data-ft-cd-list': '1' });
  const detail = el('div', { 'data-ft-cd-detail': '1' });
  const writeOut = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-write-state': 'IDLE', style: 'font-size:12px;margin:4px 0;font-weight:600;' });
  const setW = (st: CampWriteState, text: string): void => { writeOut.setAttribute('data-ft-write-state', st); writeOut.setAttribute('role', st === 'WORKING' || st === 'APPLIED' || st === 'REPLAY' || st === 'NO_CHANGE' || st === 'IDLE' ? 'status' : 'alert'); writeOut.setAttribute('aria-live', st === 'APPLIED' || st === 'WORKING' || st === 'REPLAY' || st === 'NO_CHANGE' ? 'polite' : 'assertive'); writeOut.textContent = text; };
  let token = 0;               // a late answer for a campaign that is no longer open is ignored
  let cursor: string | null = null;

  const part = (host2: HTMLElement, state: CampPartState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
    host2.setAttribute('data-ft-state', state); host2.replaceChildren(p);
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', retry); host2.appendChild(b); }
  };

  // ---- list ----------------------------------------------------------------------------------------------------------------------------------------
  const setList = (state: CampListState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' || state === 'EMPTY' || state === 'PARTIAL' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state] ?? ''}${text}`);
    listOut.setAttribute('data-ft-state', state); listOut.replaceChildren(p);
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', retry); listOut.appendChild(b); }
  };
  const load = (append = false): void => {
    if (!append) { cursor = null; setList('LOADING', 'Reading the campaigns...'); }
    status.textContent = '';
    void (async () => {
      let r: any;
      try { r = await invoke('ft_campList_v1', append && cursor ? { limit: 25, cursor } : { limit: 25 }); } catch { setList('ERROR', 'The request could not be completed.', () => load()); return; }
      if (!(r && r.ok === true && r.data && Array.isArray(r.data.items))) {
        const f = failure(r, 'The campaigns could not be loaded.'); if (f.state === 'NOT_FOUND') { setList('ERROR', f.text, () => load()); return; }
        setList(f.state === 'ERROR' ? 'ERROR' : f.state, f.text, () => load()); return;
      }
      const rows: Array<Record<string, any>> = r.data.items; cursor = typeof r.data.nextCursor === 'string' ? r.data.nextCursor : null;
      if (rows.length === 0 && !append) { setList('EMPTY', 'no campaign has been created. An empty list says nothing about whether a review took place.'); return; }
      let ul = listOut.querySelector<HTMLElement>('ul[data-ft-cd-campaigns]');
      if (!append || !ul) { listOut.replaceChildren(); ul = el('ul', { 'data-ft-cd-campaigns': '1', 'aria-label': 'Review campaigns', style: 'margin:4px 0;padding-left:18px;font-size:13px;' }); listOut.appendChild(ul); }
      listOut.querySelectorAll('[data-ft-more]').forEach((n) => n.remove());
      listOut.setAttribute('data-ft-state', cursor ? 'PARTIAL' : 'READY');
      for (const c of rows) {
        const id = str(c.campaignId, 80); const key = str(c.campaignKey, 64);
        const li = el('li', { 'data-campaign': id, 'data-status': str(c.status, 24) }, `${key} · revision ${num(c.revision)} · ${str(c.status, 24)}${c.isPastDue ? ' · past due' : ''} `);
        const b = el('button', { type: 'button', style: BTN, 'aria-label': `Show details of campaign ${key}, revision ${num(c.revision)}, ${str(c.status, 24)}` }, 'Show details'); b.addEventListener('click', () => open(id)); li.appendChild(b); ul.appendChild(li);
      }
      if (cursor) { const w = el('div', { 'data-ft-more': '1' }); w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;' }, 'Partial: more campaigns exist than are shown.')); const m = el('button', { type: 'button', style: BTN }, 'Show more campaigns'); m.addEventListener('click', () => load(true)); w.appendChild(m); listOut.appendChild(w); }
      status.textContent = `${ul.children.length} campaign(s) shown. Choose one to see its details.`;
    })();
  };

  // ---- detail --------------------------------------------------------------------------------------------------------------------------------------
  const dl = (rows: Array<[string, string]>): HTMLElement => { const d = el('dl', { style: 'font-size:13px;margin:4px 0;' }); for (const [k, v] of rows) { d.appendChild(el('dt', { style: 'font-weight:600;float:left;clear:left;margin-right:6px;' }, `${k}:`)); d.appendChild(el('dd', { style: 'margin:0 0 2px 0;' }, v)); } return d; };

  function open(campaignId: string, keepWrite = false): void {
    const my = ++token;
    detail.replaceChildren(); if (!keepWrite) setW('IDLE', '');
    if (!CAMPAIGN_ID.test(campaignId)) { part(detail as HTMLElement, 'NOT_FOUND', 'that campaign id is not valid. Reload the list.'); return; }
    const region = el('section', { 'aria-labelledby': 'ft-cd-detail-title', tabindex: '-1', 'data-ft-cd-region': '1', style: 'margin:8px 0;padding:8px;border:1px solid var(--ft-border-strong);border-radius:4px;' });
    const h = el('h4', { id: 'ft-cd-detail-title', style: 'margin:0 0 4px 0;font-size:14px;' }, `Campaign ${shortId(campaignId)}`);
    const sum = el('div', { 'data-ft-cd-summary': '1', 'aria-live': 'polite' }), prog = el('div', { 'data-ft-cd-progress': '1', 'aria-live': 'polite' }), comp = el('div', { 'data-ft-cd-completion': '1', 'aria-live': 'polite' });
    const verify = el('div', { 'data-ft-cd-verify': '1' }), writes = el('div', { 'data-ft-cd-writes': '1' });
    region.append(h, sum, prog, comp, verify, writes); detail.appendChild(region);
    part(sum, 'LOADING', 'Reading the campaign...'); part(prog, 'LOADING', 'Reading the progress...'); part(comp, 'LOADING', 'Reading the completion criteria...');
    region.focus(); status.textContent = 'Reading the campaign...';
    let summary: Record<string, any> | null = null;
    const alive = (): boolean => my === token;
    const safe = async (k: string, p: Record<string, unknown>): Promise<any> => { try { return await invoke(k, p); } catch { return null; } };

    void (async () => {
      const [g, p, c] = await Promise.all([safe('ft_campGet_v1', { campaignId }), safe('ft_campProgress_v1', { campaignId }), safe('ft_campCompletion_v1', { campaignId })]);
      if (!alive()) return;
      // summary
      if (g && g.ok === true && g.data && typeof g.data === 'object' && typeof g.data.campaignKey === 'string') {
        summary = g.data; const s = obj(g.data); const ev = obj(s.evidence), cn = obj(s.counts), pe = obj(s.period), tp = obj(s.template), se = s.series ? obj(s.series) : null;
        h.textContent = `Campaign ${str(s.campaignKey, 64)}, revision ${num(s.revision)}`; sum.setAttribute('data-ft-state', 'READY');
        sum.replaceChildren(dl([
          ['State', `${str(s.status, 24)}${s.isPastDue ? ' (past due)' : ''}`], ['Template', `${str(tp.templateId, 60)} version ${num(tp.version)}`], ['Period', `${dateOnly(pe.startUtc)} to ${dateOnly(pe.endUtc)}`],
          ['Items', `${num(cn.itemCount)} in total: ${num(cn.reviewableCount)} reviewable, ${num(cn.notReviewableCount)} not reviewable; ${num(cn.materialized)} prepared`],
          ['Evidence', `collected ${dateOnly(ev.collectedAtUtc)}, coverage ${str(ev.coverageOverall, 24)}${ev.legacy ? ' (older format, indicative only)' : ''}`],
          ['Series', se ? `recurring series ${str(se.seriesId, 60)}, instance ${num(se.index)}` : 'not part of a recurring series'],
          ['People', GUARANTEE[str(s.attributionGuarantee, 40)] ?? 'not stated'], ...(s.rebasedFromCampaignId ? [['Revises', `an earlier revision (${shortId(s.rebasedFromCampaignId)})`] as [string, string]] : []),
        ]));
        if (typeof ev.contentHash === 'string' && HASH.test(ev.contentHash)) { const hp = el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Evidence hash: '); hp.appendChild(el('code', { 'data-ft-cd-evidence-hash': '1' }, ev.contentHash)); sum.appendChild(hp); }
        if (ev.coverageOverall && ev.coverageOverall !== 'COMPLETE') sum.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;margin:2px 0;' }, 'Partial: the evidence behind this campaign did not cover everything. Items it cannot support are listed as not reviewable.'));
      } else { const f = failure(g, 'The campaign could not be read.'); part(sum, f.state, f.text, f.state === 'ERROR' ? () => open(campaignId) : undefined); }
      // progress
      if (p && p.ok === true && p.data && typeof p.data === 'object' && p.data.byStatus && typeof p.data.byStatus === 'object') {
        const d = obj(p.data); const by = obj(d.byStatus); prog.setAttribute('data-ft-state', 'READY'); prog.replaceChildren();
        prog.appendChild(el('h5', { style: 'margin:6px 0 2px 0;font-size:13px;' }, 'Progress'));
        prog.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `As of ${str(d.asOfUtc, 30)}. ${num(d.itemsRead)} of ${num(d.itemCount)} item(s) read. ${num(d.overdueCount)} overdue.`));
        if (num(d.itemsRead) < num(d.itemCount)) prog.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;margin:2px 0;' }, 'Partial: not every item was read, so the counts below may be incomplete.'));
        const t = el('table', { style: 'font-size:13px;border-collapse:collapse;margin:4px 0;' }); t.appendChild(el('caption', { style: 'text-align:left;font-size:12px;' }, 'Items by state'));
        const head = el('tr'); for (const x of ['State', 'Items']) head.appendChild(el('th', { scope: 'col', style: 'text-align:left;padding:2px 10px 2px 0;' }, x)); const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
        const tb = el('tbody'); for (const k of Object.keys(STATUS_WORD)) { const tr = el('tr'); tr.appendChild(el('th', { scope: 'row', style: 'text-align:left;font-weight:normal;padding:2px 10px 2px 0;' }, STATUS_WORD[k])); tr.appendChild(el('td', {}, String(num(by[k])))); tb.appendChild(tr); } t.appendChild(tb); prog.appendChild(t);
        const det = d.detail ? obj(d.detail) : null;
        if (det && Array.isArray(det.byAssignee) && det.byAssignee.length > 0) {
          const t2 = el('table', { style: 'font-size:13px;border-collapse:collapse;margin:4px 0;' }); t2.appendChild(el('caption', { style: 'text-align:left;font-size:12px;' }, 'Items by assignee'));
          const h2 = el('tr'); for (const x of ['Assignee', 'Assigned', 'Complete', 'Awaiting approval', 'Deferred', 'Overdue']) h2.appendChild(el('th', { scope: 'col', style: 'text-align:left;padding:2px 10px 2px 0;' }, x)); const th2 = el('thead'); th2.appendChild(h2); t2.appendChild(th2);
          const b2 = el('tbody'); for (const a of det.byAssignee.slice(0, 50)) { const as = obj(a.assignee); const tr = el('tr'); tr.appendChild(el('th', { scope: 'row', style: 'text-align:left;font-weight:normal;padding:2px 10px 2px 0;' }, `${as.kind === 'ROLE_SLOT' ? 'Slot' : 'Person'} ${str(as.ref, 24)}`)); for (const k of ['assigned', 'complete', 'awaitingApproval', 'deferred', 'overdue']) tr.appendChild(el('td', {}, String(num(a[k])))); b2.appendChild(tr); } t2.appendChild(b2); prog.appendChild(t2);
        } else if (!det) prog.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'The per-assignee table is shown to administrators and approvers only.'));
      } else { const f = failure(p, 'The progress could not be read.'); part(prog, f.state, f.text, f.state === 'ERROR' ? () => open(campaignId) : undefined); }
      // completion
      const cd = c && c.ok === true && c.data && typeof c.data === 'object' ? obj(c.data.completion) : null;
      if (cd && typeof cd.met === 'boolean') {
        comp.setAttribute('data-ft-state', 'READY'); comp.replaceChildren(el('h5', { style: 'margin:6px 0 2px 0;font-size:13px;' }, 'Completion criteria'));
        comp.appendChild(el('p', { 'data-ft-completion': cd.met ? 'MET' : 'NOT_MET', style: 'font-size:13px;margin:2px 0;font-weight:600;' }, cd.met ? 'MET: the template\'s criteria are met on the stored records. The campaign is not completed until you mark it complete in the campaigns section.' : 'NOT MET: the template\'s criteria are not met yet.'));
        const un = Array.isArray(cd.unmet) ? cd.unmet.filter((x: unknown): x is string => typeof x === 'string').slice(0, 10) : [];
        if (un.length > 0) { const ul = el('ul', { 'aria-label': 'Criteria not met', style: 'font-size:12px;margin:2px 0;padding-left:18px;' }); for (const u of un) { const m = /^ITEMS_NOT_COMPLETE:(\d{1,7})$/.exec(u); ul.appendChild(el('li', {}, m ? `${m[1]} item(s) still need a decision and approval.` : (UNMET[u] ?? u.slice(0, 80)))); } comp.appendChild(ul); }
      } else { const f = failure(c, 'The completion criteria could not be read.'); part(comp, f.state, f.text, f.state === 'ERROR' ? () => open(campaignId) : undefined); }
      status.textContent = summary ? 'Campaign shown below. A read of stored records: not a certification.' : 'The campaign could not be shown.';
      if (summary) { renderVerify(verify, campaignId, summary, alive); renderWrites(writes, campaignId, summary, alive); }
    })();
  }

  // ---- record check (read) -------------------------------------------------------------------------------------------------------------------------
  const renderVerify = (box: HTMLElement, campaignId: string, s: Record<string, any>, alive: () => boolean): void => {
    box.replaceChildren(); const f = el('fieldset', { style: 'margin:8px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); f.appendChild(el('legend', {}, 'Check the stored records'));
    f.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Re-reads every stored version and item of this campaign and compares their links and hashes. It finds records that disagree with each other; it is not a signature and cannot show who changed storage.'));
    const lab = el('label', { for: 'ft-cd-expected', style: FIELD }, 'Expected evidence hash (optional): ');
    const exp = el('input', { id: 'ft-cd-expected', type: 'text', maxlength: '64', autocomplete: 'off', 'aria-describedby': 'ft-cd-expected-help', style: INPUT });
    lab.appendChild(exp); const help = el('span', { id: 'ft-cd-expected-help', style: 'font-size:12px;display:block;' }, '64 lower-case hexadecimal characters. If given, the check also reports whether the campaign is bound to that evidence.');
    const out = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-verify-state': 'IDLE', style: 'font-size:12px;margin:4px 0;font-weight:600;' });
    const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-cd-verify-run': '1' }, 'Check stored records');
    const setV = (st: CampVerifyState, text: string, assertive = false): void => { out.setAttribute('data-ft-verify-state', st); out.setAttribute('role', assertive ? 'alert' : 'status'); out.setAttribute('aria-live', assertive ? 'assertive' : 'polite'); out.textContent = text; };
    let busy = false;
    go.addEventListener('click', () => {
      if (busy) return; exp.removeAttribute('aria-invalid');
      const e = exp.value.trim(); if (e !== '' && !HASH.test(e)) { exp.setAttribute('aria-invalid', 'true'); setV('IDLE', 'Check this: the expected evidence hash must be 64 lower-case hexadecimal characters, or left empty.', true); exp.focus(); return; }
      busy = true; go.disabled = true; go.setAttribute('aria-busy', 'true'); setV('WORKING', 'Checking the stored records...');
      void (async () => {
        let r: any; try { r = await invoke('ft_campVerifyIntegrity_v1', e === '' ? { campaignId } : { campaignId, expectedEvidenceHash: e }); } catch { r = null; }
        if (!alive()) return;
        if (r && r.ok === true && r.data && typeof r.data.ok === 'boolean') {
          const pr = Array.isArray(r.data.problems) ? r.data.problems.filter((x: unknown): x is string => typeof x === 'string').slice(0, 20) : [];
          if (r.data.ok && pr.length === 0) setV('CONSISTENT', 'CONSISTENT: the stored records of this campaign agree with each other. This is a check of stored data, not a certification or a signature.');
          else { setV('PROBLEMS', `PROBLEMS FOUND: ${pr.length} problem(s). Do not rely on this campaign until they are explained.`, true); const ul = el('ul', { 'data-ft-cd-problems': '1', style: 'font-size:12px;margin:2px 0;padding-left:18px;font-weight:normal;' }); for (const x of pr) ul.appendChild(el('li', {}, PROBLEM[x] ?? x.slice(0, 80))); out.appendChild(ul); }
        } else if (r === null) setV('ERROR', 'The check could not be completed. Nothing was changed; you can press the button again.', true);
        else { const fl = failure(r, 'The check could not be completed.'); setV(fl.state, `${LEAD[fl.state] ?? ''}${fl.text}`, true); }
      })().finally(() => { busy = false; go.disabled = false; go.removeAttribute('aria-busy'); });
    });
    f.append(lab, help, go, out); box.appendChild(f);
  };

  // ---- conditional writes --------------------------------------------------------------------------------------------------------------------------
  const renderWrites = (box: HTMLElement, campaignId: string, s: Record<string, any>, alive: () => boolean): void => {
    box.replaceChildren(); const f = el('fieldset', { style: 'margin:8px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;', 'data-ft-cd-write-box': '1' }); f.appendChild(el('legend', {}, 'Changes (need a subscription)'));
    const confirmBox = el('div', { 'data-ft-cd-confirm': '1' });
    const failWrite = (r: any, fallback: string): void => {
      const code = r && typeof r === 'object' ? String(r.code ?? '') : '';
      if (r === null) setW('ERROR', 'Not recorded: the request could not be completed, so it is not known whether it was saved. Pressing the button again repeats the same request and is never saved twice.');
      else if (code === 'LICENSE_REQUIRED' || (r && r.status === 'LICENSE_REQUIRED')) setW('LICENCE', `Not recorded: ${explain(r, 'an active subscription is needed to record this.')} The campaign above stays readable.`);
      else if (IDENTITY_CODES.has(code) || IDENTITY_CODES.has(String(r && r.status)) || IDENTITY_CODES.has(String(r && r.debugCode))) setW('IDENTITY', `Not recorded: ${explain(r, 'recording who acted is not enabled.')}`);
      else if (STALE_CODES.has(code) || stateOf(r) === 'STALE') setW('STALE', `Not recorded: what you were looking at changed or can no longer be matched (${explain(r, 'out of date')}). Nothing was written. Reload the campaign and check it again.`);
      else if (code.startsWith('DENIED') || stateOf(r) === 'UNAUTHORISED') setW('REFUSED', `Not recorded: ${explain(r, 'not permitted')}`);
      else if (r && (r.retryable === true || r.status === 'ERROR' || code === 'RATE_LIMITED')) setW('ERROR', `Not recorded: ${explain(r, fallback)} You can try again.`);
      else setW('REFUSED', `Not recorded: ${explain(r, fallback)}`);
    };
    const reviseKeys = keyHolder('rev'), advKeys = keyHolder('adv');
    let busy = false;
    const run = (key: string, body: Record<string, unknown>, done: (r: any) => void): void => {
      if (busy) return; busy = true; setW('WORKING', 'Recording...');
      void (async () => { let r: any; try { r = await invoke(key, body); } catch { r = null; } if (!alive()) return; done(r); })().finally(() => { busy = false; });
    };

    // revise on newer evidence
    const rv = el('button', { type: 'button', style: BTN, 'data-ft-cd-revise': '1' }, 'Revise on newer evidence');
    rv.addEventListener('click', () => {
      void confirmAction(confirmBox, { title: `Revise campaign ${str(s.campaignKey, 64)} on the most recent usable stored evidence?`, lines: [
        `This creates revision ${num(s.revision) + 1} of the campaign, bound to the most recent usable stored evidence (a more recent collection that was passed over is named in the result) with the same template, scope and period, and cancels revision ${num(s.revision)} (its records are kept). It is recorded in the audit trail and cannot be undone.`,
        'The server refuses it when there is no newer evidence, when the campaign is already completed, or when your subscription is not active. Nothing is read from or changed in Jira.'], confirmLabel: 'Confirm: revise' }).then((yes) => {
        if (!yes) { setW('IDLE', 'Cancelled. Nothing was recorded.'); rv.focus(); return; }
        const body = { campaignId, requestId: reviseKeys.keyFor({ campaignId, version: s.version, hash: obj(s.evidence).contentHash }) };
        run('ft_campRevise_v1', body, (r) => {
          const d = r && r.ok === true ? obj(obj(r.data).result) : null;
          if (d && typeof d.campaignId === 'string') {
            reviseKeys.clear(); const replay = obj(r.data).replay === true;
            setW(replay ? 'REPLAY' : 'APPLIED', `${replay ? 'It was already recorded; nothing new was written. ' : ''}Revision ${num(d.revision)} was created (${shortId(d.campaignId)}). ${d.priorCancelled === true ? 'The earlier revision is cancelled and its records are kept.' : 'The earlier revision could not be cancelled yet because it changed meanwhile; repeating the request completes it.'}`);
            load(); open(d.campaignId, true); return;
          }
          if (String(r && r.code) === 'IDEMPOTENCY_KEY_CONFLICT') reviseKeys.clear();
          failWrite(r, 'The campaign could not be revised.');
        });
      });
    });
    // advance recurrence (only meaningful for a recurring series; the server answers for every other campaign)
    const isSeries = !!s.series; const ad = el('button', { type: 'button', style: BTN, 'data-ft-cd-advance': '1' }, 'Prepare the next instance');
    ad.addEventListener('click', () => {
      void confirmAction(confirmBox, { title: `Prepare the next instance of ${str(s.campaignKey, 64)}?`, lines: [
        'This creates the next draft campaign of the recurring series when it is due, bound to the most recent usable stored evidence (a more recent collection that was passed over is named in the result). A draft is not activated and nothing is assigned. Repeating it never creates a second instance.',
        'If the next instance is not due yet, or does not exist for this campaign, the server says so and nothing is written.'], confirmLabel: 'Confirm: prepare' }).then((yes) => {
        if (!yes) { setW('IDLE', 'Cancelled. Nothing was recorded.'); ad.focus(); return; }
        run('ft_campAdvanceRecurrence_v1', { campaignId }, (r) => {
          const d = r && r.ok === true ? obj(obj(r.data).result) : null;
          if (d && typeof d.status === 'string') {
            advKeys.clear();
            if (d.status === 'CREATED') { setW(obj(r.data).replay === true ? 'REPLAY' : 'APPLIED', `${obj(r.data).replay === true ? 'It was already recorded; nothing new was written. ' : ''}Instance ${num(d.index)} was created as a draft (${shortId(d.campaignId)}).`); load(); return; }
            setW('NO_CHANGE', d.status === 'NOT_A_SERIES' ? 'Nothing was written: this campaign is not part of a recurring series.' : d.status === 'NOT_YET_DUE' ? `Nothing was written: the first instance is not due until ${dateOnly(d.at)}.` : `Nothing was written: the series is up to date; the next instance starts ${dateOnly(d.at)}.`); return;
          }
          failWrite(r, 'The next instance could not be prepared.');
        });
      });
    });
    f.append(rv, ad);
    if (!isSeries) f.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'This campaign is not part of a recurring series, so preparing a next instance will write nothing.'));
    f.appendChild(confirmBox); box.appendChild(f);
  };

  const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-cd-run': '1' }, 'Show campaigns'); go.addEventListener('click', () => load());
  setList('IDLE', ''); listOut.replaceChildren();
  root.append(go, status, listOut, detail, writeOut); host.appendChild(root);
  return { root, load: () => load(), open: (id: string) => open(id) };
}
