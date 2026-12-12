/**
 * Administrator section "Policies" (R77 item 14: automated policy enforcement). Presentation only: every decision (administrator, licence, separation of duties, exception expiry, complete-or-UNKNOWN evaluation,
 * what may be proposed) is made by the resolvers ft_policyEnforce*_v1 and the pump evaluation; this module builds DOM with textContent, keeps nothing in the browser, uses no timers, and makes one awaited
 * call per click. The section is a closed <details>: nothing is requested until an administrator opens it. Wording never says a violation was fixed: "enforcement" here is detect + propose, and a violation
 * is handed to the SAME guided journey (its own section) where a DIFFERENT administrator approves and the change is verified by an independent read.
 */
import { explainLines } from './cardExplain';
export type PolicyEnforceInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const RULE_TITLE: Record<string, string> = { PE_BASELINE_DRIFT: 'No drift from the designated baseline inventory', PE_FIELD_HYGIENE: 'Custom fields: duplicate and unowned (no screen) limits', PE_NO_PUBLIC_GRANTS: 'No public or "anyone" access grants', PE_STALE_FIELD: 'No stale custom fields' };
const MODE_TEXT: Record<string, string> = { EVALUATION_ONLY: 'evaluation only (report, raise nothing)', ENFORCE_WITH_APPROVAL: 'enforce with approval (raise recommendations; every change still needs a second administrator)' };
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };

export function wirePolicyEnforce(invoke: PolicyEnforceInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-pe-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: configuration policies (detect and propose; changes still need two administrators)'));
  const status = mk('p', '', { id: 'ft-pe-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-pe-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null;
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed.')).finally(() => { b.disabled = false; }); }); return b; };
  const input = (label: string, id: string, value = '') => { const w = mk('div'); w.appendChild(mk('label', label, { for: id })); const i = mk('input', undefined, { id, autocomplete: 'off', value }); i.value = value; w.appendChild(i); return { w, i }; };
  const val = (id: string): string => (doc.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
  const list = (parent: HTMLElement, items: readonly string[]) => { const ul = mk('ul'); for (const t of items) ul.appendChild(mk('li', t)); parent.appendChild(ul); };
  const paramOf = (ruleId: string): any => (st?.policy?.rules ?? []).find((r: any) => r.ruleId === ruleId)?.parameters ?? null;

  const renderEvaluation = (h: HTMLElement) => {
    const ev = st.evaluation;
    if (!ev) { h.appendChild(mk('p', st.policy ? 'No evaluation yet. The scheduled evaluation runs after the next stored inventory snapshot; nothing has been checked.' : 'No policy is defined, so nothing is evaluated.', { 'data-ft-pe-noeval': '1' })); return; }
    h.appendChild(mk('p', `Newest evaluation: policy v${String(ev.policy?.version)} against the inventory read ${String(ev.inventoryAtUtc)}. This is identification only: nothing was changed and nothing is counted as fixed.`, { 'data-ft-pe-eval': String(ev.triple) }));
    for (const r of ev.rules ?? []) {
      const row = mk('div', undefined, { 'data-ft-pe-rule': String(r.ruleId), 'data-ft-pe-outcome': String(r.outcome), style: 'margin:4px 0;' });
      const txt = r.outcome === 'NOT_EVALUATED' ? `NOT EVALUATED (${String(r.reason)}): this rule was NOT checked, which is not the same as passing.` : r.outcome === 'PASS' ? 'no violation found in the data that was read' : `${String(r.violationTotal)} violation(s)`;
      row.appendChild(mk('strong', `${RULE_TITLE[r.ruleId] ?? String(r.ruleId)}: `)); row.appendChild(doc.createTextNode(`${txt}. Mode: ${MODE_TEXT[r.mode] ?? String(r.mode)}.`));
      if ((r.coverageLimits ?? []).length) { const lim = mk('div', undefined, { 'data-ft-pe-limits': String(r.ruleId) }); lim.appendChild(mk('em', 'What this does NOT cover:')); list(lim, (r.coverageLimits as string[]).map(String)); row.appendChild(lim); }
      h.appendChild(row);
    }
  };
  const renderRecs = (h: HTMLElement) => {
    const recs: any[] = st.recommendations ?? []; h.appendChild(mk('p', `Violations raised for approval: ${recs.length}. Fixed and verified by an independent read after the guided clean-up: ${String(st.summary?.fixedViaJourneyVerified ?? 0)}.`, { 'data-ft-pe-counts': '1' }));
    const QUEUES: Array<[string, string]> = [['REVIEW', 'Review queue: decide by hand (the app has no governed change for these)'], ['PROPOSE', 'Ready to propose to the guided clean-up'], ['IN_JOURNEY', 'In the guided clean-up'], ['EXCUSED', 'Excused by an approved exception'], ['CLOSED_VERIFIED', 'Fixed and verified'], ['CLOSED', 'Closed']];
    const ordered: any[] = []; for (const [q, title] of QUEUES) { const m = recs.filter((r) => String(r.queue) === q); if (m.length === 0) continue; h.appendChild(mk('h4', `${title} (${m.length})`, { 'data-ft-pe-queue': q })); ordered.push(...m.map((r) => ({ r, q }))); }
    for (const { r } of ordered) {
      const row = mk('div', undefined, { 'data-ft-pe-rec': String(r.recId), 'data-ft-pe-state': String(r.state), style: 'border-top:1px solid var(--ft-border,#ccc);padding:4px 0;' });
      row.appendChild(mk('p', `${String(r.rule)} on ${String(r.subject?.id)}${r.subject?.name ? ` "${String(r.subject.name)}"` : ''}: State ${String(r.state)}. Counts as fixed: ${r.journeyCountsAsRemediation ? 'yes (verified)' : 'no'}.`));
      for (const l of explainLines(r)) row.appendChild(mk('p', l.text, { [`data-ft-pe-${l.key}`]: '1' }));
      if (r.journeyRecId) row.appendChild(mk('p', `Handed to the guided clean-up journey as ${String(r.journeyRecId)} (now ${String(r.journeyState)}). Approve, run and verify it there.`, { 'data-ft-pe-promoted': String(r.journeyRecId) }));
      else if (r.excusedByException) row.appendChild(mk('p', `Excused by exception ${String(r.excusedByException)} until ${String(r.excusedUntilUtc)}; it is not proposed for change. It returns when the exception ends.`, { 'data-ft-pe-excused': String(r.excusedByException) }));
      else if (r.executable && r.state === 'PROPOSED') {
        const ack = mk('input', undefined, { type: 'checkbox', id: `ft-pe-ack-${String(r.recId)}` }); row.append(ack, mk('label', ' I have read what moving a field to the trash does (see the guided clean-up section).', { for: `ft-pe-ack-${String(r.recId)}` }));
        row.appendChild(btn('Propose to the guided clean-up (reads Jira, changes nothing)', `ft-pe-propose-${String(r.recId)}`, async () => {
          if (!(ack as HTMLInputElement).checked) { say('Tick the acknowledgement first.'); return; }
          const g = await invoke('ft_opsJourneyGet_v1', {}); const eff = g?.ok ? g.data?.effectsHash : null; if (!eff) { say(reason(g, 'The guided clean-up is not available, so nothing can be proposed.')); return; }
          const x = await invoke('ft_policyEnforcePropose_v1', { recId: r.recId, acknowledgeEffects: eff });
          if (!x?.ok) { say(x?.explanation ? `${reason(x, 'Not proposed.')} ${String(x.explanation).slice(0, 200)}` : reason(x, 'Not proposed. Nothing was changed.')); return; }
          say('Handed to the guided clean-up with its impact assessment. Nothing has been changed in Jira. A different administrator must approve it there.'); await refresh();
        }));
      } else if (!r.executable) row.appendChild(mk('p', 'Review item: the app has no governed change for this. Decide it by hand in Jira.', { 'data-ft-pe-review': '1' }));
      h.appendChild(row);
    }
  };
  const renderExceptions = (h: HTMLElement) => {
    for (const e of st.exceptions ?? []) {
      const row = mk('div', undefined, { 'data-ft-pe-exc': String(e.excId), 'data-ft-pe-exc-state': String(e.state) });
      row.appendChild(mk('p', `Exception ${String(e.excId)}: ${String(e.ruleId)} on ${String(e.subjectId)} (${String(e.reason)}), until ${String(e.expiresAtUtc)}. State ${String(e.state)}${e.state === 'PENDING_APPROVAL' ? ': excuses nothing until a different administrator approves.' : '.'}`));
      if (e.state === 'PENDING_APPROVAL') row.appendChild(btn('Approve this exception (different administrator)', `ft-pe-exc-approve-${String(e.excId)}`, async () => { const r = await invoke('ft_policyEnforceExceptionApprove_v1', { excId: e.excId }); say(r?.ok ? 'Approved. The exception ends at its expiry.' : reason(r, 'Not approved.')); if (r?.ok) await refresh(); }));
      h.appendChild(row);
    }
    if (st.invalidExceptions) h.appendChild(mk('p', `${String(st.invalidExceptions)} exception record(s) failed verification and excuse nothing.`));
  };
  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', String(st.statement)));
    body.appendChild(btn('Check again (reads stored results only)', 'ft-pe-refresh', async () => { await refresh(); say('Shown as stored. Evaluation runs on the scheduled pump, not on this button.'); }));
    body.appendChild(mk('p', st.policy ? `Policy version ${String(st.policy.version)} (hash ${String(st.policy.contentHash).slice(0, 16)}). Older versions are kept.` : 'No policy is defined yet.', { 'data-ft-pe-policy': st.policy ? String(st.policy.version) : 'none' }));
    const ev = mk('div', undefined, { id: 'ft-pe-evaluation' }); renderEvaluation(ev); body.appendChild(ev);
    const rc = mk('div', undefined, { id: 'ft-pe-recs' }); renderRecs(rc); body.appendChild(rc);
    const ex = mk('div', undefined, { id: 'ft-pe-excs' }); body.appendChild(mk('h4', 'Exceptions (expire, and need a second administrator)')); renderExceptions(ex); body.appendChild(ex);
    body.appendChild(mk('h4', 'Define or change the policy (creates a new version; nothing is changed in Jira)'));
    const form = mk('div', undefined, { id: 'ft-pe-form' });
    for (const id of st.ruleCatalogue ?? []) {
      const cur = paramOf(id); const w = mk('div', undefined, { 'data-ft-pe-def': id }); w.appendChild(mk('strong', RULE_TITLE[id] ?? id));
      const sel = mk('select', undefined, { id: `ft-pe-mode-${id}` }); for (const o of ['OFF', ...(st.modes ?? [])]) { const op = mk('option', o === 'OFF' ? 'off' : o === 'EVALUATION_ONLY' ? 'evaluation only' : 'enforce with approval', { value: o }); sel.appendChild(op); }
      (sel as HTMLSelectElement).value = cur ? String(cur.mode) : 'OFF'; w.appendChild(sel);
      if (id === 'PE_FIELD_HYGIENE') { w.appendChild(input('Max duplicate-name groups', 'ft-pe-p-dup', String(cur?.maxDuplicateGroups ?? 0)).w); w.appendChild(input('Max fields on no screen', 'ft-pe-p-none', String(cur?.maxNoScreenFields ?? 0)).w); }
      if (id === 'PE_STALE_FIELD') w.appendChild(input('Stale after (days)', 'ft-pe-p-stale', String(cur?.staleDays ?? 365)).w);
      if (id === 'PE_BASELINE_DRIFT') {
        w.appendChild(mk('label', 'Designated baseline: choose a stored inventory snapshot', { for: 'ft-pe-p-base' })); const bs = mk('select', undefined, { id: 'ft-pe-p-base' });
        const snaps: any[] = st.snapshots ?? []; const want = String(cur?.baselineContentHash ?? '');
        bs.appendChild(mk('option', snaps.length ? 'Choose a snapshot' : 'No stored inventory snapshot yet', { value: '' }));
        for (const sn of snaps) bs.appendChild(mk('option', `#${String(sn.seq)} read ${String(sn.createdAtUtc)} (hash ${String(sn.contentHash).slice(0, 16)})`, { value: String(sn.contentHash) }));
        if (want && !snaps.some((x) => x.contentHash === want)) bs.appendChild(mk('option', `Current baseline, no longer in the recent list (hash ${want.slice(0, 16)})`, { value: want }));
        (bs as HTMLSelectElement).value = want; w.appendChild(bs); const shown = (h: string) => (h ? `Selected baseline hash ${h}.` : 'No baseline selected: the rule cannot be saved without one.'); const hp = mk('p', shown(want), { 'data-ft-pe-basehash': want }); w.appendChild(hp);
        bs.addEventListener('change', () => { const h = (bs as HTMLSelectElement).value; hp.textContent = shown(h); hp.setAttribute('data-ft-pe-basehash', h); });
      }
      form.appendChild(w);
    }
    form.appendChild(btn('Save as a new policy version', 'ft-pe-define', async () => {
      const rules: any[] = []; for (const id of st.ruleCatalogue ?? []) {
        const mode = (doc.getElementById(`ft-pe-mode-${id}`) as HTMLSelectElement | null)?.value ?? 'OFF'; if (mode === 'OFF') continue;
        const parameters: Record<string, unknown> = id === 'PE_FIELD_HYGIENE' ? { maxDuplicateGroups: Number(val('ft-pe-p-dup')), maxNoScreenFields: Number(val('ft-pe-p-none')) } : id === 'PE_STALE_FIELD' ? { staleDays: Number(val('ft-pe-p-stale')) } : id === 'PE_BASELINE_DRIFT' ? { baselineContentHash: val('ft-pe-p-base') } : {};
        rules.push({ ruleId: id, mode, parameters });
      }
      const r = await invoke('ft_policyEnforceDefine_v1', { rules }); say(r?.ok ? `Policy version ${String(r.data.version)} saved. It applies at the next scheduled evaluation.` : reason(r, 'The policy was not saved.')); if (r?.ok) await refresh();
    }));
    body.appendChild(form);
    body.appendChild(mk('h4', 'Request an exception'));
    const exf = mk('div', undefined, { id: 'ft-pe-excform' });
    const rs = mk('select', undefined, { id: 'ft-pe-x-rule' }); for (const id of st.ruleCatalogue ?? []) rs.appendChild(mk('option', id, { value: id })); exf.appendChild(rs);
    exf.append(input('Subject id (or * for the whole rule)', 'ft-pe-x-subject', '*').w, input('Reason (BUSINESS_NEED, MIGRATION_IN_PROGRESS, ACCEPTED_RISK, OTHER)', 'ft-pe-x-reason', 'BUSINESS_NEED').w, input('Expires (UTC, for example 2027-01-31T00:00:00Z; a limit applies and is shown if exceeded)', 'ft-pe-x-exp').w);
    exf.appendChild(btn('Request exception', 'ft-pe-x-request', async () => { const r = await invoke('ft_policyEnforceExceptionRequest_v1', { ruleId: (rs as HTMLSelectElement).value, subjectId: val('ft-pe-x-subject'), reason: val('ft-pe-x-reason'), expiresAtUtc: val('ft-pe-x-exp') }); say(r?.ok ? 'Requested. It excuses nothing until a different administrator approves it.' : reason(r, 'The exception was refused.')); if (r?.ok) await refresh(); }));
    body.appendChild(exf);
  };
  const refresh = async () => { const r = await invoke('ft_policyEnforceGet_v1', {}); st = r?.ok && r.data ? r.data : null; if (!st) say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? 'Policies are not available in this installation.' : reason(r, 'The policies could not be read.')); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The policies could not be read.')); } });
  return root;
}
