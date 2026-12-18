/**
 * Administrator screens of the guided "unused custom field" journey (R77 OPS-JOURNEY): find -> finding AND what is not covered -> propose with dependency/impact assessment -> a DIFFERENT administrator approves
 * -> typed confirmation -> run -> independent verification -> monitor recurrence. Presentation only: every decision (flag, installation switch, administrator, licence, separation of duties, plan hash,
 * confirmation, drift, verification) is made by the resolvers ft_opsJourney*_v1; this module builds DOM with textContent, keeps nothing in the browser, uses no timers, and makes one awaited call per click.
 * The section is a closed <details>: nothing is requested until an administrator opens it. It never says a field was cleaned up unless the server reports `verified: true` (a separate fresh read showed it in the
 * trash); a finding is always shown WITH its coverage limitations; the capability is OFF by default and not wired in this build, in which case the section says so and offers no control.
 */
export type OpsJourneyInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };

export function wireOpsJourney(invoke: OpsJourneyInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-oj-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: find and clean up unused custom fields (guided, off by default; changes your Jira configuration)'));
  const status = mk('p', '', { id: 'ft-oj-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-oj-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null;
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; reopen the change to see its state.')).finally(() => { b.disabled = false; }); }); return b; };
  const field = (label: string, id: string, tag: 'input' | 'textarea' = 'input') => { const w = mk('div'); w.appendChild(mk('label', label, { for: id })); const i = mk(tag, undefined, { id, autocomplete: 'off' }); w.appendChild(i); return { w, i: i as HTMLInputElement }; };
  const val = (id: string): string => (doc.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
  const setVal = (id: string, v: string) => { const e = doc.getElementById(id) as HTMLInputElement | null; if (e) e.value = v; };
  const hold = (id: string): HTMLElement | null => doc.getElementById(id);
  const list = (parent: HTMLElement, items: readonly string[]) => { const ul = mk('ul'); for (const t of items) ul.appendChild(mk('li', t)); parent.appendChild(ul); };

  const renderFinding = (f: any) => {
    const h = hold('ft-oj-finding'); if (!h) return; h.textContent = '';
    h.appendChild(mk('p', `Read ${String(f.fieldsRead)} custom field(s). ${String((f.candidates ?? []).length)} look unused. This is identification only: nothing has been cleaned up and nothing has been changed.`, { 'data-ft-oj-identification': '1' }));
    const lim = mk('div', undefined, { 'data-ft-oj-limits': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); lim.appendChild(mk('strong', 'What this finding does NOT cover')); list(lim, (f.coverageLimitations ?? []).map(String)); h.appendChild(lim);
    for (const c of f.candidates ?? []) { const row = mk('div', undefined, { 'data-ft-oj-candidate': String(c.fieldId) }); row.appendChild(mk('p', `${String(c.fieldId)} "${String(c.name)}" (${String(c.fieldType)}): ${String(c.explanation)}`)); row.appendChild(btn(`Use ${String(c.fieldId)}`, `ft-oj-pick-${String(c.fieldId)}`, async () => { setVal('ft-oj-fid', String(c.fieldId)); say(`${String(c.fieldId)} chosen. Read the effects, tick the acknowledgement, then propose.`); })); h.appendChild(row); }
    const by = Object.entries(f.excludedByReason ?? {}); if (by.length) { h.appendChild(mk('p', 'Left out, with the reason:')); list(h, by.map(([k, n]) => `${String(n)} field(s): ${(f.excluded ?? []).find((e: any) => e.reason === k)?.explanation ?? k}`)); }
  };
  const renderView = (v: any, extra?: { impact?: any; recommendation?: any }) => {
    const h = hold('ft-oj-change-host'); if (!h) return; h.textContent = '';
    h.appendChild(mk('p', `Change ${String(v.changeId)}: ${String(v.state)}${v.reason ? ` (${String(v.reason)})` : ''}. Plan hash ${String(v.planHash).slice(0, 16)}. Proposed by ${String(v.proposer)}${v.approver ? `, approved by ${String(v.approver)}` : ', not yet approved'}.`));
    const ul = mk('ul'); for (const it of v.items ?? []) ul.appendChild(mk('li', `${String(it.fieldId)} "${String(it.name)}": ${it.status === 'TRASHED_VERIFIED' ? 'in the trash, confirmed by reading it back' : String(it.status)}${it.detail ? ` (${String(it.detail)})` : ''}.`)); h.appendChild(ul);
    if (extra?.impact) { const i = extra.impact; h.appendChild(mk('p', `Dependency and impact: ${String(i.verdict)}. Contexts ${i.observed.contexts ?? 'UNKNOWN'}, projects ${i.observed.projects ?? 'UNKNOWN'}, screens ${i.observed.screens ?? 'UNKNOWN'}, saved filters you can see ${i.savedFilters?.referencing ?? 'UNKNOWN'}. ${String(i.statement)}`, { 'data-ft-oj-impact': '1' })); list(h, (i.notRead ?? []).map((x: string) => `Not read: ${x}`)); }
    if (extra?.recommendation) h.appendChild(mk('p', `Recommendation ${String(extra.recommendation.recId)} is ${String(extra.recommendation.state)}. Counts as a clean-up: ${extra.recommendation.countsAsRemediation ? 'yes' : 'no'}.`, { 'data-ft-oj-rec': '1' }));
    if (v.state === 'PLANNED') h.appendChild(mk('p', 'A DIFFERENT administrator must approve this plan. You cannot approve your own proposal.'));
    if (v.state === 'APPROVED' || v.state === 'PAUSED') h.appendChild(mk('p', 'Only the approving administrator can run it. Check what a dry run would do first; a real run needs the typed confirmation.'));
    const steps = v.rollback?.steps ?? []; if (steps.length > 0) h.appendChild(mk('p', `Reversal (manual, FirstTry does not run it): ${steps.map((s: any) => `restore ${String(s.fieldId)} in Jira (Settings > Issues > Custom fields > Trash)`).join('; ')}.`));
  };
  const renderSnap = (sn: any) => { const h = hold('ft-oj-finding'); if (!h || !sn) return; h.insertBefore(mk('p', `Stored inventory ${String(sn.seq)} taken ${String(sn.createdAtUtc)}${sn.ageDays === null ? '' : ` (${String(sn.ageDays)} day(s) ago)`}: ${sn.complete ? 'complete' : `INCOMPLETE (${String(sn.incompleteReason)}); no candidate is offered`}${sn.stale ? '. It is stale: collect the inventory again.' : '.'}`, { 'data-ft-oj-snapshot': '1' }), h.firstChild); };
  const typedWord = (fid: string): string => `TRASH ${fid}`;
  const ids = () => ({ changeId: val('ft-oj-cid'), recId: val('ft-oj-rid') });

  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', String(st.statement)));
    const finding = mk('div', undefined, { id: 'ft-oj-finding' });
    body.append(btn('1. Find unused fields (reads the stored inventory, changes nothing)', 'ft-oj-find', async () => { const r = await invoke('ft_opsJourneyCollect_v1', {}); if (!r?.ok || !r.data?.finding) { say(r?.code === 'NO_INVENTORY_SNAPSHOT' ? `No inventory has been collected yet. ${String(r.nextStep ?? '')}` : reason(r, 'The fields could not be read. Nothing was assumed.')); return; } renderFinding(r.data.finding); renderSnap(r.data.snapshot); say('Finding shown with what it does not cover. Nothing has been changed.'); }), finding);
    if (!st.effects) { body.appendChild(mk('p', 'Moving a field to the trash is not available in this installation. Identification and the recommendation list are.', { id: 'ft-oj-no-exec' })); return; }
    body.appendChild(mk('p', `State: ${st.status === 'AVAILABLE' ? 'available' : st.status === 'SWITCHED_OFF' ? 'switched off for this installation' : 'not enabled in this deployment'}. One field per change, at most ${st.caps?.perDay} per day.`));
    const eff = mk('div', undefined, { 'data-ft-oj-effects': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); eff.appendChild(mk('strong', 'What moving a field to the trash does, and what is NOT known'));
    const ul = mk('ul'); for (const e of (st.effects ?? [])) { const li = mk('li'); li.appendChild(mk('strong', `${e.status === 'VERIFIED' ? 'Documented' : 'UNKNOWN'}: `)); li.appendChild(doc.createTextNode(String(e.text))); ul.appendChild(li); } eff.appendChild(ul); body.appendChild(eff);
    if (st.status === 'DISABLED_BY_DEPLOYMENT') { body.appendChild(mk('p', 'This capability is not enabled in this deployment. Nothing can be proposed or changed.')); return; }
    body.append(btn('Switch ON for this installation', 'ft-oj-on', async () => { const r = await invoke('ft_opsJourneyEnable_v1', {}); say(r?.ok ? 'Switched on. Every change still needs two administrators.' : reason(r, 'Could not switch on.')); await refresh(); }),
      btn('Switch OFF now (kill switch)', 'ft-oj-off', async () => { const r = await invoke('ft_opsJourneyDisable_v1', {}); say(r?.ok ? 'Switched off. Nothing more will be changed.' : reason(r, 'Could not switch off.')); await refresh(); }));
    if (st.status !== 'AVAILABLE') return;
    const fid = field('2. Field to propose (for example customfield_10001)', 'ft-oj-fid'); const ack = mk('input', undefined, { type: 'checkbox', id: 'ft-oj-ack' }); const ackL = mk('label', ' I have read the effects above, including every one marked UNKNOWN.', { for: 'ft-oj-ack' });
    const cid = field('Change id (a second administrator pastes it)', 'ft-oj-cid'); const rid = field('Recommendation id', 'ft-oj-rid'); const typed = field('Type the confirmation shown in the plan: TRASH <field id>', 'ft-oj-typed'); const host2 = mk('div', undefined, { id: 'ft-oj-change-host' }); const proof = mk('div', undefined, { id: 'ft-oj-proof' });
    body.append(fid.w, ack, ackL, btn('Propose (reads Jira, changes nothing)', 'ft-oj-propose', async () => {
      if (!(ack as HTMLInputElement).checked) { say('Tick the acknowledgement of the effects first.'); return; }
      const r = await invoke('ft_opsJourneyPropose_v1', { fieldId: val('ft-oj-fid'), acknowledgeEffects: st.effectsHash });
      if (!r?.ok || !r.data?.view) { say(r?.explanation ? `${reason(r, 'Not proposed.')} ${String(r.explanation).slice(0, 200)}` : reason(r, 'The plan was refused. Nothing was changed.')); return; }
      setVal('ft-oj-cid', r.data.view.changeId); setVal('ft-oj-rid', r.data.recommendation.recId); renderView(r.data.view, { impact: r.data.impact, recommendation: r.data.recommendation }); say('Plan created with its impact assessment. Nothing has been changed in Jira. A different administrator must approve it.');
    }), cid.w, rid.w,
    btn('Show change', 'ft-oj-show', async () => { const r = await invoke('ft_opsJourneyGet_v1', ids()); if (!r?.ok) { say(reason(r, 'The change could not be read.')); return; } if (r.data.view) renderView(r.data.view, { recommendation: r.data.recommendation }); say('Change shown.'); }),
    btn('3. Approve (different administrator)', 'ft-oj-approve', async () => { const g = await invoke('ft_opsJourneyGet_v1', ids()); if (!g?.ok || !g.data.view) { say(reason(g, 'The change could not be read.')); return; } const r = await invoke('ft_opsJourneyApprove_v1', { ...ids(), planHash: g.data.view.planHash }); if (!r?.ok) { say(reason(r, 'Not approved.')); return; } renderView(r.data.view, { recommendation: r.data.recommendation }); say('Approved. Only you can now run it.'); }),
    btn('Dry run (reads Jira, changes nothing)', 'ft-oj-dry', async () => { const r = await invoke('ft_opsJourneyExecute_v1', ids()); if (!r?.ok) { say(reason(r, 'The dry run was refused, possibly because the field changed since the plan.')); return; } renderView(r.data.view); say(`Dry run: ${(r.data.wouldTrash ?? []).length} field(s) would be moved to the trash. Nothing was changed.`); }),
    typed.w, btn('4. Move to trash now (changes Jira)', 'ft-oj-run', async () => {
      const g = await invoke('ft_opsJourneyGet_v1', ids()); if (!g?.ok || !g.data.view) { say(reason(g, 'The change could not be read.')); return; } const v = g.data.view; const one = String(v.items?.[0]?.fieldId ?? '');
      if (typed.i.value.trim() !== typedWord(one)) { say(`Type exactly "${typedWord(one)}" to run.`); return; }
      const r = await invoke('ft_opsJourneyExecute_v1', { ...ids(), mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: st.effectsHash, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: [one] } });
      if (!r?.ok) { say(reason(r, 'The run was refused. Nothing further was changed.')); return; } renderView(r.data.view, { recommendation: r.data.recommendation });
      say(r.data.view.state === 'COMPLETED' ? 'The write was sent and the workflow read it back. It is NOT yet counted as cleaned up: run the independent verification.' : `The run ended as ${r.data.view.state}. Fields not shown as confirmed were NOT confirmed in the trash.`);
    }),
    btn('5. Verify independently (reads Jira, changes nothing)', 'ft-oj-verify', async () => {
      const r = await invoke('ft_opsJourneyVerify_v1', ids()); if (!r?.ok) { say(reason(r, 'Not verified. Nothing was counted as cleaned up.')); return; }
      const p = hold('ft-oj-proof'); if (p) { p.textContent = ''; p.appendChild(mk('p', r.data.verified === true ? `Verified: a separate read shows ${String(r.data.evidence.fieldId)} in the trash. Evidence: read-back ${String(r.data.evidence.readBackHash).slice(0, 16)}, plan ${String(r.data.evidence.planHash).slice(0, 16)}, audit chain ${String(r.data.evidence.auditChainRef)}.` : `NOT verified: ${String(r.data.statement)}`, { 'data-ft-oj-verified': r.data.verified === true ? 'yes' : 'no' })); }
      renderView((await invoke('ft_opsJourneyGet_v1', ids()))?.data?.view ?? { changeId: '', state: 'UNKNOWN', planHash: '', items: [] }, { recommendation: r.data.recommendation }); say(r.data.verified === true ? 'Verified and counted as a clean-up.' : 'Not verified. This is not counted as a clean-up.');
    }),
    btn('6. Check for recurrence (reads Jira, changes nothing)', 'ft-oj-monitor', async () => { const r = await invoke('ft_opsJourneyMonitor_v1', { recId: val('ft-oj-rid') }); if (!r?.ok) { say(reason(r, 'Monitoring could not run.')); return; } say(String(r.data.recurrence.statement)); const p = hold('ft-oj-proof'); if (p) p.appendChild(mk('p', `Monitoring: ${String(r.data.recurrence.status)}. Counts as a clean-up now: ${r.data.recommendation.countsAsRemediation ? 'yes' : 'no'}.`, { 'data-ft-oj-monitor': String(r.data.recurrence.status) })); }),
    btn('Cancel this change', 'ft-oj-cancel', async () => { const r = await invoke('ft_opsJourneyCancel_v1', ids()); if (!r?.ok) { say(reason(r, 'Not cancelled.')); return; } renderView(r.data.view); say('Cancelled. A field already in the trash stays there; the reversal is listed.'); }), host2, proof);
  };
  const refresh = async () => { const r = await invoke('ft_opsJourneyGet_v1', {}); st = r?.ok && r.data?.statement ? r.data : null; if (st && !st.effects) say('Moving a field to the trash is not available in this installation. You can still see what looks unused.'); else if (!st) say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? 'The unused-field clean-up is not available in this installation.' : reason(r, 'The status could not be read.')); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The status could not be read.')); } });
  return root;
}
