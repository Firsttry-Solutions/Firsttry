/**
 * Administrator screens of the governed "create one corrective Jira task for a finding" workflow (R77 WC-C1). Presentation only: every decision (flag, installation switch, administrator, licence, separation of duties,
 * plan hash, confirmation, duplicate protection, verification) is made by the resolvers ft_writeCreateTask*_v1; this module builds DOM with textContent, keeps nothing in the browser, uses no timers, and makes one awaited
 * call per click. The section is a closed <details>: nothing is requested until an administrator opens it. It never says "created" unless the server reports state COMPLETED (the issue was read back with its marker),
 * and it never says a finding is resolved: a created or linked task is NOT evidence of remediation. The deployment flag is OFF by default and the resolvers are not wired in this build: then the section says the
 * capability is not available and offers no control.
 */
export type WriteTaskInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const TYPED = 'CREATE 1 TASK';
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); return c ? `${fallback} (${c.slice(0, 60)})` : fallback; };

export function wireWriteTask(invoke: WriteTaskInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-wct-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: create a corrective Jira task for a finding (off by default; creates a Jira issue)'));
  const status = mk('p', '', { id: 'ft-wct-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-wct-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null;
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; open the change again to see its state.')).finally(() => { b.disabled = false; }); }); return b; };
  const field = (label: string, id: string, tag: 'input' | 'textarea' = 'input') => { const w = mk('div'); w.appendChild(mk('label', label, { for: id })); const i = mk(tag, undefined, { id, autocomplete: 'off' }); w.appendChild(i); return { w, i: i as HTMLInputElement }; };
  const val = (id: string): string => ((doc.getElementById(id) as HTMLInputElement | null)?.value ?? '').trim();

  const renderView = (parent: HTMLElement, v: any) => {
    const box = mk('div', undefined, { 'data-ft-wct-change': '1' }); parent.appendChild(box); const rq = v.request ?? {};
    box.appendChild(mk('p', `Change ${String(v.changeId)}: ${String(v.state)}${v.reason ? ` (${String(v.reason)})` : ''}. Plan hash ${String(v.planHash).slice(0, 16)}.`));
    box.appendChild(mk('p', `Request: project ${String(rq.projectKey)}, issue type ${String(rq.issueTypeId)}, summary "${String(rq.summary)}", finding ${String(rq.findingRef)}, marker ${String(rq.marker)}.`));
    if (v.state === 'COMPLETED' && v.createdKey) box.appendChild(mk('p', `Issue ${String(v.createdKey)} was created and confirmed by reading it back with its marker label. This is NOT evidence that the finding is resolved.`));
    else if (v.state === 'UNKNOWN_OUTCOME') box.appendChild(mk('p', 'It is not known whether the issue was created. Nothing was retried. Use Reconcile to adopt the one issue that carries the marker; Jira search can lag, so wait before declaring that none exists.'));
    else if (v.state === 'PLANNED') box.appendChild(mk('p', 'A DIFFERENT administrator must approve this plan. You cannot approve your own proposal.'));
    else if (v.state === 'APPROVED' || v.state === 'PAUSED') box.appendChild(mk('p', 'Only the approving administrator can run it. Check what a dry run would do first; a real run needs the typed confirmation.'));
    box.appendChild(mk('p', String(v.rollback ?? '')));
  };
  const load = async (changeId: string) => { const r = await invoke('ft_writeCreateTaskGet_v1', { changeId }); if (!r?.ok || !r.data?.view) { say(reason(r, 'The change could not be read.')); return null; } return r.data.view; };
  const show = (v: any) => { const hold = doc.getElementById('ft-wct-change-host'); if (!hold) return; hold.textContent = ''; renderView(hold, v); };

  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', String(st.statement)));
    body.appendChild(mk('p', `State: ${st.status === 'AVAILABLE' ? 'available' : st.status === 'SWITCHED_OFF' ? 'switched off for this installation' : 'not enabled in this deployment'}. At most ${st.caps?.perDay} tasks per day, one per change.`));
    const d = st.disclosure ?? {}; const ul = mk('ul'); for (const k of ['actor', 'atlassianRecords', 'firstTryRecords', 'notProof', 'rollback']) if (d[k]) ul.appendChild(mk('li', String(d[k]))); body.appendChild(ul);
    if (st.status === 'DISABLED_BY_DEPLOYMENT') { body.appendChild(mk('p', 'This capability is not enabled in this deployment. Nothing can be proposed or changed.')); return; }
    body.append(btn('Switch ON for this installation', 'ft-wct-on', async () => { const r = await invoke('ft_writeCreateTaskEnable_v1', {}); say(r?.ok ? 'Switched on. Every task still needs two administrators.' : reason(r, 'Could not switch on.')); await refresh(); }),
      btn('Switch OFF now (kill switch)', 'ft-wct-off', async () => { const r = await invoke('ft_writeCreateTaskDisable_v1', {}); say(r?.ok ? 'Switched off. No task can be created.' : reason(r, 'Could not switch off.')); await refresh(); }));
    if (st.status !== 'AVAILABLE') return;
    const pk = field('1. Jira project key (for example OPS)', 'ft-wct-project'), it = field('Issue type id (numeric)', 'ft-wct-type'), sm = field('Summary', 'ft-wct-summary'), ds = field('Description', 'ft-wct-desc', 'textarea'), fr = field('Finding (review item id, for example rvw_...)', 'ft-wct-finding');
    body.append(pk.w, it.w, sm.w, ds.w, fr.w, btn('Propose (reads Jira, creates nothing)', 'ft-wct-propose', async () => {
      const r = await invoke('ft_writeCreateTaskPropose_v1', { projectKey: val('ft-wct-project'), issueTypeId: val('ft-wct-type'), summary: val('ft-wct-summary'), description: val('ft-wct-desc'), findingRef: val('ft-wct-finding') });
      if (!r?.ok || !r.data?.view) { say(reason(r, 'The plan was refused. Nothing was created.')); return; } (doc.getElementById('ft-wct-cid') as HTMLInputElement).value = r.data.view.changeId; show(r.data.view);
      say(r.data.created === false ? 'The same plan already exists; shown below.' : 'Plan created. Nothing has been created in Jira. A different administrator must approve it.');
    }));
    const cid = field('2. Change id (a second administrator pastes the id of the proposal)', 'ft-wct-cid'); const typed = field(`3. Type the confirmation: ${TYPED}`, 'ft-wct-typed'); const none = mk('input', undefined, { type: 'checkbox', id: 'ft-wct-none' }); const noneL = mk('label', ' Reconcile: I confirm that no issue with the marker exists (only allowed after the waiting period).', { for: 'ft-wct-none' });
    const hold = mk('div', undefined, { id: 'ft-wct-change-host' });
    body.append(cid.w, btn('Show change', 'ft-wct-show', async () => { const v = await load(val('ft-wct-cid')); if (v) { show(v); say('Change shown.'); } }),
      btn('Approve (different administrator)', 'ft-wct-approve', async () => { const v = await load(val('ft-wct-cid')); if (!v) return; const r = await invoke('ft_writeCreateTaskApprove_v1', { changeId: v.changeId, planHash: v.planHash }); if (!r?.ok) { say(reason(r, 'Not approved.')); return; } show(r.data.view); say('Approved. Only you can now run it.'); }),
      btn('Dry run (reads Jira, creates nothing)', 'ft-wct-dry', async () => { const r = await invoke('ft_writeCreateTaskExecute_v1', { changeId: val('ft-wct-cid') }); if (!r?.ok) { say(reason(r, 'The dry run was refused.')); return; } show(r.data.view); say('Dry run complete. Nothing was created.'); }),
      typed.w, btn('Create task now (creates a Jira issue)', 'ft-wct-run', async () => {
        const v = await load(val('ft-wct-cid')); if (!v) return; if (val('ft-wct-typed') !== TYPED) { say(`Type exactly "${TYPED}" to run.`); return; }
        const r = await invoke('ft_writeCreateTaskExecute_v1', { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, actions: ['CREATE_TASK'], itemCount: 1 } });
        if (!r?.ok) { say(reason(r, 'The run was refused. Nothing was created.')); return; } show(r.data.view);
        say(r.data.view.state === 'COMPLETED' ? 'The issue was created and confirmed by reading it back. This does not mean the finding is resolved.' : `The run ended as ${r.data.view.state}. Treat the issue as NOT confirmed.`);
      }),
      none, noneL, btn('Reconcile an unknown outcome', 'ft-wct-reconcile', async () => { const r = await invoke('ft_writeCreateTaskReconcile_v1', { changeId: val('ft-wct-cid'), declareNoneExists: (none as HTMLInputElement).checked }); if (!r?.ok) { say(reason(r, 'Not reconciled.')); return; } show(r.data.view); say(`Reconciled: ${String(r.data.view.state)}.`); }),
      btn('Link the created task to its finding (human confirmation)', 'ft-wct-link', async () => { const r = await invoke('ft_writeCreateTaskLink_v1', { changeId: val('ft-wct-cid') }); say(r?.ok ? 'Linked through the existing remediation confirmation. The finding is NOT counted as remediated: that needs fresh evidence.' : reason(r, 'Not linked.')); }),
      btn('Cancel this change', 'ft-wct-cancel', async () => { const r = await invoke('ft_writeCreateTaskCancel_v1', { changeId: val('ft-wct-cid') }); if (!r?.ok) { say(reason(r, 'Not cancelled.')); return; } show(r.data.view); say('Cancelled.'); }), hold);
  };
  const refresh = async () => { const r = await invoke('ft_writeCreateTaskGet_v1', {}); st = r?.ok && r.data?.capability ? r.data : null; if (!st) say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? 'Creating corrective tasks is not available in this installation.' : reason(r, 'The status could not be read.')); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The status could not be read.')); } });
  return root;
}
