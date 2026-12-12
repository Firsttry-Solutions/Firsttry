/**
 * Administrator screen of the OPERATIONAL RECOMMENDATION INBOX (R77 OPS-JOURNEY 2): the drift and clean-up recommendations held by the control engine, with approve / reject / cancel. Presentation only: every decision (administrator,
 * licence, separation of duties, expiry, plan match) is the resolver's (ft_opsInbox*_v1). DOM via textContent, no timers, one awaited call per click. Closed <details>: nothing is requested until opened. It never presents identification or an
 * approval as a clean-up: only the server's `countsAsRemediation` (an independent read-back) is shown as one.
 */
export type OpsInboxInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };

/** Fixed plain-language guidance per intent: what to do, what it could disturb, how it is verified. No estimates and no promises; the live plan and the independent read-back are the authority. */
const GUIDE: Readonly<Record<string, { todo: string; risk: string; verify: string }>> = Object.freeze({
  CLEAN_UP: { todo: 'Review the item, then use the guided clean-up: it plans moving the configuration item to the trash and a different administrator approves it.', risk: 'Anything still using the item (screens, workflows, saved filters) may be affected; the plan lists the effects it can see and says which it cannot.', verify: 'Counted as fixed only after an independent re-read of the configuration shows the change.' },
  REVIEW_ONLY: { todo: 'Review by hand in your Jira administration; this app has no governed change for this item.', risk: 'Not applicable: nothing is changed by this app.', verify: 'Not counted as fixed until a later stored snapshot shows the condition gone.' },
  RESTORE: { todo: 'Restore the configuration to the saved state through the guided restore.', risk: 'Work done since the change may rely on the new configuration.', verify: 'Counted as fixed only after an independent re-read matches the saved state.' },
  REVERT: { todo: 'Revert the change through the guided revert.', risk: 'Work done since the change may rely on the new configuration.', verify: 'Counted as fixed only after an independent re-read confirms the revert.' },
  NARROW_ACCESS: { todo: 'Narrow the access by hand in your Jira administration after reviewing who relies on it.', risk: 'Narrowing can remove access people currently use; check with the project owner first.', verify: 'Not counted as fixed until a later stored snapshot shows the access narrowed.' },
  REVOKE_ACCESS: { todo: 'Revoke the access after the recertification decision, with a different administrator approving.', risk: 'The person loses access that may be in use.', verify: 'Counted as fixed only after an independent re-read shows the access gone.' },
});
export function wireOpsInbox(invoke: OpsInboxInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-oi-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: recommendation inbox (drift and clean-up recommendations; approve, reject or cancel)'));
  const status = mk('p', '', { id: 'ft-oi-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-oi-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; refresh the inbox.')).finally(() => { b.disabled = false; }); }); return b; };
  const render = (d: any) => {
    body.textContent = '';
    const s = d.summary ?? {}; body.appendChild(mk('p', `${String(s.identified ?? 0)} identified, ${String(s.approved ?? 0)} approved, ${String(s.executedUnverified ?? 0)} executed but not verified, ${String(s.remediatedVerified ?? 0)} verified as cleaned up. ${String(d.statement ?? '')}`, { 'data-ft-oi-summary': '1' }));
    if ((d.invalidRecords ?? 0) > 0) body.appendChild(mk('p', `${String(d.invalidRecords)} stored record(s) failed their integrity check and are NOT shown.`));
    if (d.truncated) body.appendChild(mk('p', 'The list is cut at the read limit; older items are not shown.'));
    if ((d.items ?? []).length === 0) { body.appendChild(mk('p', 'No recommendations. Nothing is pending.', { id: 'ft-oi-empty' })); }
    for (const it of d.items ?? []) {
      const row = mk('div', undefined, { 'data-ft-oi-item': String(it.recId), style: 'border:1px solid var(--ft-border);padding:6px 10px;margin:6px 0;' });
      row.appendChild(mk('p', `${String(it.kind)} ${String(it.subject?.id ?? '')}${it.subject?.name ? ` "${String(it.subject.name)}"` : ''}: ${String(it.state)}. Counts as a clean-up: ${it.countsAsRemediation ? 'yes (verified)' : 'no'}.`));
      const why = String(it.rationale ?? '').trim(); row.appendChild(mk('p', why ? `Why this was raised: ${why.slice(0, 200)}` : 'Why this was raised: no reason was recorded for this item, so treat it as a lead to look at, not a finding.', { 'data-ft-oi-why': '1' }));
      const g = GUIDE[String(it.intent)] ?? GUIDE.REVIEW_ONLY; const eh = String(it.evidenceHash ?? '');
      row.appendChild(mk('p', `Evidence: stored inventory evidence ${/^[0-9a-f]{64}$/.test(eh) ? eh.slice(0, 12) : 'not recorded'}, ${Number(it.evidenceRefs) || 0} reference(s).`, { 'data-ft-oi-evidence': '1' }));
      row.appendChild(mk('p', `What to do: ${g.todo}`, { 'data-ft-oi-todo': '1' })); row.appendChild(mk('p', `Dependencies and disruption: ${g.risk}`, { 'data-ft-oi-risk': '1' })); row.appendChild(mk('p', `How it is verified: ${g.verify}`, { 'data-ft-oi-verify': '1' }));
      row.appendChild(mk('p', (it.limitations ?? []).length ? `Not covered: ${(it.limitations as string[]).slice(0, 3).join('; ').slice(0, 300)}` : 'Not covered: no limit was recorded for this item. It rests on stored evidence only, so anything not stored was not checked.', { 'data-ft-oi-notcovered': '1' }));
      const acts: string[] = it.actions ?? [];
      if (acts.includes('APPROVE')) row.appendChild(btn('Approve (records the decision; changes nothing in Jira)', `ft-oi-approve-${String(it.recId)}`, async () => { const r = await invoke('ft_opsInboxApprove_v1', { recId: it.recId }); say(r?.ok ? String(r.data.statement) : reason(r, 'Not approved.')); await refresh(); }));
      if (acts.includes('REJECT')) row.appendChild(btn('Reject', `ft-oi-reject-${String(it.recId)}`, async () => { const r = await invoke('ft_opsInboxReject_v1', { recId: it.recId }); say(r?.ok ? String(r.data.statement) : reason(r, 'Not rejected.')); await refresh(); }));
      if (acts.includes('CANCEL')) { const cid = mk('input', undefined, { id: `ft-oi-cid-${String(it.recId)}`, autocomplete: 'off', placeholder: 'Change id of the plan' }); row.append(cid, btn('Cancel the plan and this recommendation', `ft-oi-cancel-${String(it.recId)}`, async () => { const r = await invoke('ft_opsInboxCancel_v1', { recId: it.recId, changeId: cid.value.trim() }); say(r?.ok ? String(r.data.statement) : reason(r, 'Not cancelled. Nothing else was touched.')); await refresh(); })); }
      if (it.hasPlan && it.state === 'PROPOSED') row.appendChild(mk('p', 'This clean-up is approved together with its plan by a different administrator, in the clean-up screens.'));
      body.appendChild(row);
    }
  };
  const refresh = async () => { const r = await invoke('ft_opsInboxList_v1', {}); if (!r?.ok) { body.textContent = ''; say(reason(r, 'The inbox could not be read.')); return; } render(r.data); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The inbox could not be read.')); } });
  return root;
}
