/**
 * Administrator screens of the BULK clean-up of unused custom fields (R77 OPS-JOURNEY 2): choose fields from the finding -> propose (the server splits them into chunks of at most 5; every chunk is its own plan) -> a DIFFERENT
 * administrator approves EACH chunk -> a typed confirmation for EACH chunk -> run (stops at the first chunk that does not complete; the kill switch is read before each) -> independent verification per chunk.
 * Presentation only: every decision (flag, switch, administrator, licence, separation, plan hash, confirmation, drift, verification) is made by the resolvers ft_opsBulk*_v1 / ft_opsJourney*_v1. DOM via textContent, nothing kept in the
 * browser beyond the visible chunk list, no timers, one awaited call per click. Closed <details>: nothing is requested until opened. Where the execution adapter is not wired (the shipped build) it says so and offers no control.
 */
export type OpsBulkInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };
interface Chunk { index: number; fieldIds: string[]; changeId: string | null; status: string; code?: string | null }

export function wireOpsBulk(invoke: OpsBulkInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement | null {
  if (!host) return null;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: 'ft-ob-root', style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', 'Administrators: clean up several unused custom fields at once (chunks of 5, each approved and confirmed on its own; off by default; changes your Jira configuration)'));
  const status = mk('p', '', { id: 'ft-ob-status', role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: 'ft-ob-body' }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null; let chunks: Chunk[] = [];
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; refresh the chunks to see their state.')).finally(() => { b.disabled = false; }); }); return b; };
  const typedWord = (c: Chunk): string => `TRASH ${c.fieldIds.join(' ')}`;
  const hold = (id: string): HTMLElement | null => doc.getElementById(id);
  const typedOf = (i: number): string => (doc.getElementById(`ft-ob-typed-${i}`) as HTMLInputElement | null)?.value.trim() ?? '';
  const viewOf = async (c: Chunk): Promise<any | null> => { if (!c.changeId) return null; const g = await invoke('ft_opsJourneyGet_v1', { changeId: c.changeId }); return g?.ok ? g.data.view ?? null : null; };

  const renderChunks = () => {
    const h = hold('ft-ob-chunks'); if (!h) return; h.textContent = '';
    for (const c of chunks) {
      const row = mk('div', undefined, { 'data-ft-ob-chunk': String(c.index), style: 'border:1px solid var(--ft-border);padding:6px 10px;margin:6px 0;' });
      row.appendChild(mk('p', `Chunk ${c.index + 1}: ${c.fieldIds.join(', ')}. State: ${c.status}${c.code ? ` (${c.code})` : ''}${c.changeId ? `. Change ${c.changeId}` : ''}.`));
      if (c.changeId && (c.status === 'PROPOSED' || c.status === 'PLANNED')) row.appendChild(mk('p', 'A DIFFERENT administrator must approve this chunk. You cannot approve your own proposal.'));
      if (c.changeId) {
        row.appendChild(btn(`Approve chunk ${c.index + 1} (different administrator)`, `ft-ob-approve-${c.index}`, async () => { const v = await viewOf(c); if (!v) { say('The chunk could not be read.'); return; } const r = await invoke('ft_opsBulkApprove_v1', { changeId: c.changeId, planHash: v.planHash }); if (!r?.ok) { say(reason(r, `Chunk ${c.index + 1} was not approved.`)); return; } c.status = 'APPROVED'; renderChunks(); say(`Chunk ${c.index + 1} approved. It still needs its own typed confirmation.`); }));
        row.appendChild(mk('label', `Type "${typedWord(c)}" to confirm chunk ${c.index + 1}`, { for: `ft-ob-typed-${c.index}` })); row.appendChild(mk('input', undefined, { id: `ft-ob-typed-${c.index}`, autocomplete: 'off' }));
        row.appendChild(btn(`Verify chunk ${c.index + 1} independently`, `ft-ob-verify-${c.index}`, async () => { const r = await invoke('ft_opsBulkVerify_v1', { changeId: c.changeId }); if (!r?.ok) { say(reason(r, 'Not verified. Nothing was counted as cleaned up.')); return; } const d = mk('p', `${String(r.data.verifiedCount)} of ${String(r.data.verifiedCount + r.data.notVerifiedCount)} field(s) verified: ${r.data.fields.map((f: any) => `${String(f.fieldId)} ${f.verified ? 'in the trash (read back)' : `NOT verified${f.reason ? ` (${String(f.reason)})` : ''}`}`).join('; ')}.`, { 'data-ft-ob-verified': String(c.index) }); row.appendChild(d); say(String(r.data.statement)); }));
      }
      h.appendChild(row);
    }
  };

  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', 'Moves several custom fields that look unused to the Jira trash, in chunks. Every chunk is its own plan: a second administrator approves it and you confirm it. A bulk run is not atomic and has no automatic undo.'));
    if (!st.effects) { body.appendChild(mk('p', 'Bulk clean-up is not available in this installation.', { id: 'ft-ob-no-exec' })); return; }
    if (st.status !== 'AVAILABLE') { body.appendChild(mk('p', st.status === 'SWITCHED_OFF' ? 'Switched off for this installation. Nothing can be proposed or changed.' : 'Not enabled in this deployment. Nothing can be proposed or changed.', { id: 'ft-ob-off' })); return; }
    const pick = mk('div', undefined, { id: 'ft-ob-pick' }); const ack = mk('input', undefined, { type: 'checkbox', id: 'ft-ob-ack' });
    body.append(btn('1. Load candidates (reads the stored inventory, changes nothing)', 'ft-ob-load', async () => {
      const r = await invoke('ft_opsJourneyCollect_v1', {}); if (!r?.ok || !r.data?.finding) { say(r?.code === 'NO_INVENTORY_SNAPSHOT' ? `No inventory has been collected yet. ${String(r.nextStep ?? '')}` : reason(r, 'The candidates could not be read.')); return; }
      pick.textContent = ''; const f = r.data.finding; pick.appendChild(mk('p', `${String((f.candidates ?? []).length)} field(s) look unused. This is identification only; nothing is cleaned up.`)); const lim = mk('ul'); for (const l of f.coverageLimitations ?? []) lim.appendChild(mk('li', String(l))); pick.appendChild(lim);
      for (const c of f.candidates ?? []) { const w = mk('div'); const cb = mk('input', undefined, { type: 'checkbox', id: `ft-ob-sel-${String(c.fieldId)}`, 'data-ft-ob-candidate': String(c.fieldId) }); w.append(cb, mk('label', ` ${String(c.fieldId)} "${String(c.name)}" (${String(c.fieldType)})`, { for: `ft-ob-sel-${String(c.fieldId)}` })); pick.appendChild(w); }
      say('Candidates shown with what they do not cover. Nothing has been changed.');
    }), pick, ack, mk('label', ' I have read the effects of moving a field to the trash, including every one marked UNKNOWN.', { for: 'ft-ob-ack' }),
    btn('2. Propose chunks (reads Jira, changes nothing)', 'ft-ob-propose', async () => {
      if (!(ack as HTMLInputElement).checked) { say('Tick the acknowledgement of the effects first.'); return; }
      const ids = [...doc.querySelectorAll('[data-ft-ob-candidate]')].filter((e) => (e as HTMLInputElement).checked).map((e) => String(e.getAttribute('data-ft-ob-candidate'))); if (ids.length === 0) { say('Choose at least one field.'); return; }
      const r = await invoke('ft_opsBulkPropose_v1', { fieldIds: ids, acknowledgeEffects: st.effectsHash }); if (!r?.ok) { say(r?.explanation ? `${reason(r, 'Not proposed.')} ${String(r.explanation).slice(0, 200)}` : reason(r, 'The plan was refused. Nothing was changed.')); return; }
      chunks = (r.data.chunks ?? []).map((c: any) => ({ index: c.index, fieldIds: c.fieldIds, changeId: c.changeId, status: c.status, code: c.code })); renderChunks();
      const d = (r.data.dropped ?? []).length; say(`${chunks.length} chunk(s) planned${d ? `; ${d} field(s) were left out after the live re-check` : ''}. Nothing has been changed in Jira.`);
    }), mk('div', undefined, { id: 'ft-ob-chunks' }),
    btn('Dry run all chunks (reads Jira, changes nothing)', 'ft-ob-dry', async () => { const ids = chunks.filter((c) => c.changeId).map((c) => c.changeId as string); if (!ids.length) { say('Propose first.'); return; } const r = await invoke('ft_opsBulkExecute_v1', { chunks: ids }); say(r?.ok ? 'Dry run finished. Nothing was changed.' : reason(r, 'The dry run was refused.')); }),
    btn('3. Run the confirmed chunks (changes Jira; stops at the first chunk that does not complete)', 'ft-ob-run', async () => {
      const sel = chunks.filter((c) => c.changeId && typedOf(c.index) !== ''); if (!sel.length) { say('Type the confirmation of each chunk you want to run.'); return; }
      for (const c of sel) if (typedOf(c.index) !== typedWord(c)) { say(`Type exactly "${typedWord(c)}" for chunk ${c.index + 1}.`); return; }
      const confirmations: Array<Record<string, unknown>> = [];
      for (const c of sel) { const v = await viewOf(c); if (!v) { say(`Chunk ${c.index + 1} could not be read; nothing was run.`); return; } confirmations.push({ changeId: c.changeId, confirm: { planHash: v.planHash, effectsHash: st.effectsHash, actions: ['TRASH_FIELD'], itemCount: c.fieldIds.length, fieldIds: c.fieldIds } }); }
      const r = await invoke('ft_opsBulkExecute_v1', { mode: 'EXECUTE', chunks: sel.map((c) => c.changeId), confirmations }); if (!r?.ok) { say(reason(r, 'The run was refused before anything was changed.')); return; }
      for (const rc of r.data.run.chunks) { const c = chunks.find((x) => x.changeId === rc.changeId); if (c) { c.status = rc.status; c.code = rc.code; } } renderChunks();
      const sp = hold('ft-ob-summary'); if (sp) { sp.textContent = ''; sp.appendChild(mk('p', `${String(r.data.summary.verdict)}: ${String(r.data.summary.itemsVerified)} field(s) confirmed by the engine's read-back, ${String(r.data.summary.itemsNotVerified)} not.${r.data.run.stoppedBecause ? ` Stopped: ${String(r.data.run.stoppedBecause)}; later chunks were not attempted.` : ''} Not yet counted as cleaned up: verify each chunk.`, { 'data-ft-ob-summary': '1' })); }
      say(String(r.data.statement));
    }), mk('div', undefined, { id: 'ft-ob-summary' }),
    btn('Kill switch: switch OFF now', 'ft-ob-off-btn', async () => { const r = await invoke('ft_opsJourneyDisable_v1', {}); say(r?.ok ? 'Switched off. Nothing more will be changed.' : reason(r, 'Could not switch off.')); }));
  };
  const refresh = async () => { const r = await invoke('ft_opsJourneyGet_v1', {}); st = r?.ok && r.data?.statement ? r.data : null; if (!st) say(reason(r, 'The status could not be read.')); else if (!st.effects) say('Bulk clean-up is not available in this installation.'); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The status could not be read.')); } });
  return root;
}
