/**
 * Administrator screens of the governed "restore trashed custom fields" workflow (R77 WRITE C2). Presentation only: every decision (flag, installation switch, administrator, licence, separation of duties,
 * plan hash, confirmation, drift, verification) is made by the resolvers ft_writeRestoreField*_v1; this module builds DOM with textContent, keeps nothing in the browser, uses no timers, and makes one awaited
 * call per click. The section is a closed <details>: nothing is requested until an administrator opens it. It never says "restored" unless the server reports the item as RESTORED_VERIFIED (a fresh read-back),
 * shows the VERIFIED and the UNKNOWN effects of a restore before anything can be proposed, and requires the typed words RESTORE <n> FIELDS before a real run. The deployment flag is OFF by default, and the
 * resolvers are not wired in this build: in that case the section says the capability is not available and offers no control.
 */
import { compensationRefusalText } from './cardExplain';
export type WriteRestoreInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const T = (n: number): string => `RESTORE ${n} FIELDS`;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); return c ? `${fallback} (${c.slice(0, 60)})` : fallback; };

export function wireWriteRestore(invoke: WriteRestoreInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-wrf-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: restore trashed custom fields (off by default; changes your Jira configuration)'));
  const status = mk('p', '', { id: 'ft-wrf-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-wrf-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null; let view: any = null;
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; open the change again to see its state.')).finally(() => { b.disabled = false; }); }); return b; };
  const field = (label: string, id: string, tag: 'input' | 'textarea' = 'input', ph = '') => { const w = mk('div'); w.appendChild(mk('label', label, { for: id })); const i = mk(tag, undefined, { id, autocomplete: 'off', ...(ph ? { placeholder: ph } : {}) }); w.appendChild(i); return { w, i: i as HTMLInputElement }; };

  const renderEffects = (parent: HTMLElement) => {
    const h = mk('div', undefined, { 'data-ft-wrf-effects': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); h.appendChild(mk('strong', 'What restoring a field does, and what is NOT known'));
    const ul = mk('ul'); for (const e of (st?.effects ?? [])) { const li = mk('li'); li.appendChild(mk('strong', `${e.status === 'VERIFIED' ? 'Documented' : 'UNKNOWN'}: `)); li.appendChild(doc.createTextNode(String(e.text))); ul.appendChild(li); } h.appendChild(ul);
    h.appendChild(mk('p', 'A restore may re-expose data and may re-activate access rules that depend on the field. FirstTry cannot undo it by itself.')); parent.appendChild(h);
  };
  const renderView = (parent: HTMLElement, v: any) => {
    const box = mk('div', undefined, { 'data-ft-wrf-change': '1' }); parent.appendChild(box);
    box.appendChild(mk('p', `Change ${String(v.changeId)}: ${String(v.state)}${v.reason ? ` (${String(v.reason)})` : ''}. Plan hash ${String(v.planHash).slice(0, 16)}. Proposed by ${String(v.proposer)}${v.approver ? `, approved by ${String(v.approver)}` : ', not yet approved'}.`));
    const ul = mk('ul'); for (const it of v.items ?? []) {
      const ex = it.exposureChange; const x = ex ? ` Exposure change after restore: contexts ${ex.contexts ?? 'UNKNOWN'}, projects ${ex.projects ?? 'UNKNOWN'}, screens ${ex.screens ?? 'UNKNOWN'}.` : '';
      const as = (l: unknown) => (Array.isArray(l) ? String(l.length) : 'UNKNOWN');
      ul.appendChild(mk('li', `${String(it.fieldId)} "${String(it.name)}": ${it.status === 'RESTORED_VERIFIED' ? 'restored and confirmed by reading it back' : String(it.status)}${it.detail ? ` (${String(it.detail)})` : ''}. Before: contexts ${as(it.before?.contextIds)}, projects ${as(it.before?.projectIds)}, screens ${as(it.before?.screenIds)}.${x}`));
      if (v.state === 'COMPLETED' && it.status === 'RESTORED_VERIFIED') {
        const li = ul.lastElementChild as HTMLElement; const out = mk('span', '', { 'data-ft-wrf-comp-out': String(it.fieldId), role: 'status' });
        li.append(' ', btn('Propose compensating clean-up', `ft-wrf-comp-${String(it.fieldId)}`, async () => {
          const j = await invoke('ft_opsJourneyGet_v1', {});   // the clean-up journey's own status gives the effects hash the proposal must acknowledge
          if (!j?.ok || !j.data?.effectsHash) { out.textContent = compensationRefusalText(j?.code ?? 'ENTERPRISE_ADAPTER_NOT_WIRED'); return; }
          const r = await invoke('ft_opsJourneyPropose_v1', { fieldId: it.fieldId, acknowledgeEffects: j.data.effectsHash, compensates: { restoreChangeId: v.changeId, restorePlanHash: v.planHash } });
          if (!r?.ok) { out.textContent = compensationRefusalText(r?.code); return; }
          out.textContent = `Proposed: ${String(it.fieldId)} is proposed for the Jira trash. This is not an automatic rollback and nothing has been changed in Jira. It needs a different administrator's approval, the usual checks and a typed confirmation in the clean-up journey (change ${String(r.data?.view?.changeId)}, recommendation ${String(r.data?.recommendation?.recId)}).`;
        }), out);
      }
    } box.appendChild(ul);
    if (v.state === 'PLANNED') box.appendChild(mk('p', 'A DIFFERENT administrator must approve this plan. You cannot approve your own proposal.'));
    if (v.state === 'APPROVED' || v.state === 'PAUSED') box.appendChild(mk('p', 'Only the approving administrator can run it. Check what a dry run would do first; a real run needs the typed confirmation.'));
    const steps = v.rollback?.steps ?? []; if (steps.length > 0) box.appendChild(mk('p', `Reversal (manual, FirstTry does not run it): ${steps.map((s: any) => `trash ${String(s.fieldId)} again in Jira (Settings > Issues > Custom fields)`).join('; ')}.`));
    box.appendChild(mk('p', 'Nothing here proves access was not widened: compare the exposure change and check the field in Jira.'));
  };
  const load = async (changeId: string) => { const r = await invoke('ft_writeRestoreFieldGet_v1', { changeId }); if (!r?.ok || !r.data?.view) { say(reason(r, 'The change could not be read.')); return null; } view = r.data.view; return view; };
  const show = (v: any) => { const hold = doc.getElementById('ft-wrf-change-host'); if (!hold) return; hold.textContent = ''; renderView(hold, v); };

  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', String(st.statement)));
    body.appendChild(mk('p', `State: ${st.status === 'AVAILABLE' ? 'available' : st.status === 'SWITCHED_OFF' ? 'switched off for this installation' : 'not enabled in this deployment'}. At most ${st.caps?.perExecution} fields per change and ${st.caps?.perDay} per day.`));
    renderEffects(body);
    if (st.status === 'DISABLED_BY_DEPLOYMENT') { body.appendChild(mk('p', 'This capability is not enabled in this deployment. Nothing can be proposed or changed.')); return; }
    const sw = mk('div'); sw.append(btn('Switch ON for this installation', 'ft-wrf-on', async () => { const r = await invoke('ft_writeRestoreFieldEnable_v1', {}); say(r?.ok ? 'Switched on. Every change still needs two administrators.' : reason(r, 'Could not switch on.')); await refresh(); }), btn('Switch OFF now (kill switch)', 'ft-wrf-off', async () => { const r = await invoke('ft_writeRestoreFieldDisable_v1', {}); say(r?.ok ? 'Switched off. Running changes stop before their next field.' : reason(r, 'Could not switch off.')); await refresh(); })); body.appendChild(sw);
    if (st.status !== 'AVAILABLE') return;
    const ids = field('1. Custom field ids to restore (one per line, at most 10; for example customfield_10001)', 'ft-wrf-ids', 'textarea'); const ack = mk('input', undefined, { type: 'checkbox', id: 'ft-wrf-ack' }); const ackL = mk('label', ' I have read the effects above, including every one marked UNKNOWN.', { for: 'ft-wrf-ack' });
    body.append(ids.w, ack, ackL, btn('Propose (reads Jira, changes nothing)', 'ft-wrf-propose', async () => {
      if (!(ack as HTMLInputElement).checked) { say('Tick the acknowledgement of the effects first.'); return; }
      const list = ids.i.value.split(/\s+/).map((x) => x.trim()).filter(Boolean); const r = await invoke('ft_writeRestoreFieldPropose_v1', { fieldIds: list, acknowledgeEffects: st.effectsHash });
      if (!r?.ok || !r.data?.view) { say(reason(r, 'The plan was refused. Nothing was changed.')); return; } view = r.data.view; (doc.getElementById('ft-wrf-cid') as HTMLInputElement).value = view.changeId; show(view); say('Plan created. Nothing has been changed in Jira. A different administrator must approve it.');
    }));
    const cid = field('2. Change id (a second administrator pastes the id of the proposal)', 'ft-wrf-cid'); const hold = mk('div', undefined, { id: 'ft-wrf-change-host' });
    const typed = field('3. Type the confirmation shown in the plan: RESTORE <number of fields> FIELDS', 'ft-wrf-typed');
    body.append(cid.w, btn('Show change', 'ft-wrf-show', async () => { const v = await load(cid.i.value.trim()); if (v) { show(v); say('Change shown.'); } }),
      btn('Approve (different administrator)', 'ft-wrf-approve', async () => { const v = await load(cid.i.value.trim()); if (!v) return; const r = await invoke('ft_writeRestoreFieldApprove_v1', { changeId: v.changeId, planHash: v.planHash }); if (!r?.ok) { say(reason(r, 'Not approved.')); return; } show(r.data.view); say('Approved. Only you can now run it.'); }),
      btn('Dry run (reads Jira, changes nothing)', 'ft-wrf-dry', async () => { const r = await invoke('ft_writeRestoreFieldExecute_v1', { changeId: cid.i.value.trim() }); if (!r?.ok) { say(reason(r, 'The dry run was refused, possibly because the field changed since the plan.')); return; } show(r.data.view); say(`Dry run: ${(r.data.wouldRestore ?? []).length} field(s) would be restored. Nothing was changed.`); }),
      typed.w, btn('Restore now (changes Jira)', 'ft-wrf-run', async () => {
        const v = await load(cid.i.value.trim()); if (!v) return; const n = (v.items ?? []).length;
        if (typed.i.value.trim() !== T(n)) { say(`Type exactly "${T(n)}" to run.`); return; }
        const r = await invoke('ft_writeRestoreFieldExecute_v1', { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: st.effectsHash, actions: ['RESTORE_FIELD'], itemCount: n } });
        if (!r?.ok) { say(reason(r, 'The run was refused. Nothing further was changed.')); return; } show(r.data.view); say(r.data.view.state === 'COMPLETED' ? 'All fields were restored and each was confirmed by reading it back. Review the exposure change.' : `The run ended as ${r.data.view.state}. Fields not shown as confirmed were NOT confirmed restored.`);
      }),
      btn('Cancel this change', 'ft-wrf-cancel', async () => { const r = await invoke('ft_writeRestoreFieldCancel_v1', { changeId: cid.i.value.trim() }); if (!r?.ok) { say(reason(r, 'Not cancelled.')); return; } show(r.data.view); say('Cancelled. Fields already restored stay restored; the reversal is listed.'); }), hold);
  };
  const refresh = async () => { const r = await invoke('ft_writeRestoreFieldGet_v1', {}); st = r?.ok && r.data?.effects ? r.data : null; if (!st) say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? 'Restoring trashed fields is not available in this installation.' : reason(r, 'The status could not be read.')); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The status could not be read.')); } });
  return root;
}
