/**
 * Administrator screen of ACCESS RECERTIFICATION (R77 OPINTEL / OPS-JOURNEY 3): observation completeness, the state of each entitlement across review cycles, a decision per entitlement (attributed) and the
 * second-person approval of a risk acceptance. Presentation only: every decision (administrator, licence, separation of duties, hash binding, completeness) is the resolver's (ft_recert*_v1). DOM via
 * textContent, no timers, one awaited call per click, closed <details> (nothing is requested until opened). It never presents a revocation REQUEST as a revocation: only the server's REVOKE_VERIFIED state
 * (a later COMPLETE observation shows the entitlement absent) is shown as done; an incomplete observation is shown as UNKNOWN.
 */
export type OpsRecertInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };
export const STATE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  NEVER_CERTIFIED: 'Never certified', CERTIFIED: 'Certified', DUE: 'Due for review', OVERDUE: 'Overdue', REVOKE_PENDING: 'Revocation requested, NOT yet observed removed', REVOKE_VERIFIED: 'Revocation VERIFIED (a later complete observation shows it absent)',
  REVOKE_NOT_EFFECTIVE: 'Revocation requested but STILL PRESENT after the grace period', DEFERRED: 'Deferred', RISK_ACCEPTED: 'Risk accepted (approved by a second person)', NO_LONGER_PRESENT: 'No longer observed',
});
const OUTCOMES: ReadonlyArray<[string, string]> = [['CONFIRM_ACCESS', 'Confirm access is still needed'], ['REVOKE_REQUESTED', 'Request revocation'], ['ACCEPT_RISK', 'Accept the risk (needs a second person)'], ['DEFER', 'Defer']];

export function wireOpsRecert(invoke: OpsRecertInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-rc-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: access recertification (observation, decisions, second-person risk approval)'));
  const status = mk('p', '', { id: 'ft-rc-status', role: 'status', 'aria-live': 'polite' }); const head = mk('div', undefined, { id: 'ft-rc-head' }); const body = mk('div', undefined, { id: 'ft-rc-body' }); root.append(status, head, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed.')).finally(() => { b.disabled = false; }); }); return b; };
  const render = (d: any) => {
    head.textContent = ''; body.textContent = '';
    const o = d.observation;
    head.appendChild(mk('p', o ? `Latest observation ${String(o.observedAtUtc)}: ${o.complete ? 'COMPLETE (every project evaluated, so an entitlement not listed is observed absent)' : `INCOMPLETE (${(o.reasons ?? []).join(', ')}): an entitlement not listed is UNKNOWN, never treated as absent`}. ${String(o.entitlements)} entitlement(s), ${String(o.projectsEvaluated)} project(s) evaluated, ${String(o.projectsNotEvaluated)} not evaluated.` : 'No observation yet.', { id: 'ft-rc-observation' }));
    const bs = d.byState ?? {}; head.appendChild(mk('p', `${Object.keys(bs).length === 0 ? 'No entitlements.' : Object.entries(bs).map(([k, n]) => `${String(STATE_TEXT[k] ?? k)}: ${String(n)}`).join('; ')}. Revocations verified: ${String(d.revokeVerified ?? 0)}. Next review cycle due: ${String(d.nextCycleDueUtc ?? 'none scheduled')}. ${d.complete ? '' : 'This view is NOT complete (incomplete observation, unreadable or truncated records).'}`, { id: 'ft-rc-summary' }));
    if ((d.invalidRecords ?? 0) > 0) head.appendChild(mk('p', `${String(d.invalidRecords)} stored record(s) failed their integrity check and are NOT used.`));
    head.appendChild(btn('Observe now (reads the stored evidence of a complete collection (the result names it and any more recent collection that was passed over); changes nothing in Jira)', 'ft-rc-observe', async () => { const r = await invoke('ft_recertObserve_v1', {}); say(r?.ok ? String(r.data.statement) : reason(r, 'Not observed.')); await refresh(); }));
    const decisions = new Map<string, any>((d.decisions ?? []).map((x: any) => [x.key, x]));
    const rows: any[] = d.rows ?? []; if (rows.length === 0) body.appendChild(mk('p', 'No entitlements to show.', { id: 'ft-rc-empty' }));
    for (const [i, r] of rows.slice(0, 100).entries()) {
      const row = mk('div', undefined, { 'data-ft-rc-row': String(r.key), style: 'border:1px solid var(--ft-border);padding:6px 10px;margin:6px 0;' });
      row.appendChild(mk('p', `${String(r.key)}: ${String(STATE_TEXT[r.state] ?? r.state)}${r.nextDueUtc ? `; due ${String(r.nextDueUtc)}` : ''}${(r.reasons ?? []).length ? ` (${(r.reasons as string[]).slice(0, 2).join(', ')})` : ''}`));
      const sel = mk('select', undefined, { id: `ft-rc-outcome-${String(i)}` }); for (const [v, t] of OUTCOMES) sel.appendChild(mk('option', t, { value: v }));
      row.append(sel, btn('Record decision', `ft-rc-decide-${String(i)}`, async () => { const r2 = await invoke('ft_recertDecide_v1', { key: r.key, outcome: sel.value }); say(r2?.ok ? String(r2.data.statement) : reason(r2, 'Not recorded.')); await refresh(); }));
      const dec = decisions.get(r.key);
      if (dec?.canApprove) row.appendChild(btn('Approve this risk acceptance (you are a different administrator than the decider)', `ft-rc-approve-${String(i)}`, async () => { const r2 = await invoke('ft_recertApproveRisk_v1', { key: r.key, seq: dec.seq }); say(r2?.ok ? String(r2.data.statement) : reason(r2, 'Not approved.')); await refresh(); }));
      else if (dec && dec.outcome === 'ACCEPT_RISK' && !dec.approved) row.appendChild(mk('p', 'Risk acceptance is waiting for a second administrator to approve it.'));
      body.appendChild(row);
    }
    if (rows.length > 100) body.appendChild(mk('p', `Showing 100 of ${String(rows.length)} entitlements.`));
  };
  const refresh = async () => { const r = await invoke('ft_recertStatus_v1', {}); if (!r?.ok) { head.textContent = ''; body.textContent = ''; say(reason(r, 'Recertification could not be read.')); return; }
    if (r.data.status === 'UNKNOWN') { body.textContent = ''; head.textContent = ''; head.appendChild(mk('p', 'No observation is stored yet; the state is UNKNOWN, not "nothing to recertify".', { id: 'ft-rc-unknown' })); head.appendChild(btn('Observe now', 'ft-rc-observe', async () => { const o = await invoke('ft_recertObserve_v1', {}); say(o?.ok ? String(o.data.statement) : reason(o, 'Not observed.')); await refresh(); })); return; }
    render(r.data); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('Recertification could not be read.')); } });
  return root;
}
