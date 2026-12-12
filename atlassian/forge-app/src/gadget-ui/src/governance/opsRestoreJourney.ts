/**
 * Administrator screens of the guided configuration-RESTORATION, access-REMOVAL and access-RECERTIFICATION journeys (R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT): find -> propose (with the effects and what is NOT known) -> a DIFFERENT
 * administrator approves -> typed confirmation -> run -> independent verification -> monitor. Presentation only: every decision (flag, installation switch, administrator, licence, separation of duties, plan hash, confirmation,
 * drift, current authorisation, verification, later complete observation) is made by the resolvers ft_opsRestore*, ft_opsAccess* and ft_opsRecert*; this module builds DOM with textContent, keeps nothing in the browser, uses
 * no timers, and makes one awaited call per click. Each section is a closed <details>: nothing is requested until an administrator opens it. A change is never described as restored, removed or revoked unless the server
 * reports `verified: true` (a separate fresh read, and for recertification a later complete observation); the capability is OFF by default and not wired in this build, in which case the section says so and offers no control.
 */
export type OpsRestoreInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
interface Cfg {
  readonly id: string; readonly title: string; readonly verb: string; readonly action: string; readonly unavailable: string; readonly findLabel: string;
  readonly keys: { readonly collect: string; readonly propose: string; readonly approve: string; readonly execute: string; readonly verify: string; readonly monitor: string; readonly cancel: string; readonly get: string; readonly enable: string; readonly disable: string };
  readonly inputs: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  /** cross-environment deployment: the inputs `component`, `source` (JSON) and `target` (JSON) form one EXPLICIT mapping, previewed against the target before proposing */
  readonly mapping?: boolean;
}
const RESTORE_CONFIGS: readonly Cfg[] = [
  { id: 'ft-or', title: 'Administrators: restore configuration from a signed snapshot (guided, off by default; changes your Jira configuration)', verb: 'RESTORE', action: 'CONFIG_RESTORE', unavailable: 'Configuration restoration is not available in this installation.', findLabel: '1. Find restorable drift (reads stored findings, changes nothing)',
    keys: { collect: 'ft_opsRestoreCollect_v1', propose: 'ft_opsRestorePropose_v1', approve: 'ft_opsRestoreApprove_v1', execute: 'ft_opsRestoreExecute_v1', verify: 'ft_opsRestoreVerify_v1', monitor: 'ft_opsRestoreMonitor_v1', cancel: 'ft_opsRestoreCancel_v1', get: 'ft_opsRestoreGet_v1', enable: 'ft_opsRestoreEnable_v1', disable: 'ft_opsRestoreDisable_v1' },
    inputs: [{ name: 'recId', label: 'Recommendation id (leave empty to restore one explicit item)' }, { name: 'snapshotId', label: 'Signed snapshot id' }, { name: 'snapshotDigest', label: 'Snapshot digest (64 hex characters)' }, { name: 'item', label: 'Explicit item as JSON (only when no recommendation id)' }] },
  { id: 'ft-oa', title: 'Administrators: remove a permission grant or role actor (guided, off by default; REDUCES access in your Jira)', verb: 'REMOVE', action: 'ACCESS_REMOVAL', unavailable: 'Access removal is not available in this installation.', findLabel: '1. Find removable access recommendations (reads stored findings, changes nothing)',
    keys: { collect: 'ft_opsAccessCollect_v1', propose: 'ft_opsAccessPropose_v1', approve: 'ft_opsAccessApprove_v1', execute: 'ft_opsAccessExecute_v1', verify: 'ft_opsAccessVerify_v1', monitor: 'ft_opsAccessMonitor_v1', cancel: 'ft_opsAccessCancel_v1', get: 'ft_opsAccessGet_v1', enable: 'ft_opsAccessEnable_v1', disable: 'ft_opsAccessDisable_v1' },
    inputs: [{ name: 'recId', label: 'Recommendation id' }] },
  { id: 'ft-oc', title: 'Administrators: access recertification (guided, off by default; a revocation reduces access in your Jira)', verb: 'REVOKE', action: 'ACCESS_REMOVAL', unavailable: 'Access recertification is not available in this installation.', findLabel: '1. Evaluate the review campaign (reads stored decisions, changes nothing)',
    keys: { collect: 'ft_opsRecertCollect_v1', propose: 'ft_opsRecertPropose_v1', approve: 'ft_opsRecertApprove_v1', execute: 'ft_opsRecertExecute_v1', verify: 'ft_opsRecertVerify_v1', monitor: 'ft_opsRecertMonitor_v1', cancel: 'ft_opsRecertCancel_v1', get: 'ft_opsRecertGet_v1', enable: 'ft_opsRecertEnable_v1', disable: 'ft_opsRecertDisable_v1' },
    inputs: [{ name: 'key', label: 'Entitlement key whose revocation was requested' }] },
];
const DEPLOY_CONFIGS: readonly Cfg[] = [
  { id: 'ft-od', title: 'Administrators: deploy ONE item from another site\'s signed snapshot to THIS site (guided, off by default; changes your Jira configuration)', verb: 'DEPLOY', action: 'TARGET_CHANGE', unavailable: 'Cross-environment deployment is not available in this installation.', findLabel: '1. Show what this journey supports and does NOT support (reads stored records, changes nothing)', mapping: true,
    keys: { collect: 'ft_opsDeployCollect_v1', propose: 'ft_opsDeployPropose_v1', approve: 'ft_opsDeployApprove_v1', execute: 'ft_opsDeployExecute_v1', verify: 'ft_opsDeployVerify_v1', monitor: 'ft_opsDeployMonitor_v1', cancel: 'ft_opsDeployCancel_v1', get: 'ft_opsDeployGet_v1', enable: 'ft_opsDeployEnable_v1', disable: 'ft_opsDeployDisable_v1' },
    inputs: [{ name: 'snapshotId', label: 'Signed snapshot id of the SOURCE site' }, { name: 'snapshotDigest', label: 'Snapshot digest (64 hex characters)' }, { name: 'component', label: 'Object kind: C5_PERMISSION (one grant) or C6_ROLE_ACTOR (one group actor)' }, { name: 'source', label: 'SOURCE object as recorded, as JSON' }, { name: 'target', label: 'TARGET object as it must exist on this site, as JSON (mapped explicitly; never matched by name)' }] },
];
/** Cross-environment deployment: the three snapshot IMPORT keys of the section (R77 OPS-DEPLOY): import one sealed signed snapshot document of another site, list the imports with their provenance, revoke one. */
const IMPORT_KEYS: Readonly<Record<string, { readonly imp: string; readonly list: string; readonly revoke: string }>> = { 'ft-od': { imp: 'ft_opsDeployImport_v1', list: 'ft_opsDeployImports_v1', revoke: 'ft_opsDeployImportRevoke_v1' } };
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x})` : fallback; };

function wireOne(cfg: Cfg, invoke: OpsRestoreInvoke, doc: Document, host: HTMLElement): HTMLElement {
  const p = cfg.id; const K = cfg.keys;
  const mk = <T extends keyof HTMLElementTagNameMap>(tag: T, text?: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[T] => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: `${p}-root`, style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', cfg.title));
  const status = mk('p', '', { id: `${p}-status`, role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: `${p}-body` }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  let st: any = null;
  const btn = (label: string, id: string, on: () => Promise<void>) => { const b = mk('button', label, { type: 'button', id: `${p}-${id}` }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed. Nothing was assumed; reopen the change to see its state.')).finally(() => { b.disabled = false; }); }); return b; };
  const field = (label: string, id: string) => { const w = mk('div'); w.appendChild(mk('label', label, { for: `${p}-${id}` })); const i = mk('input', undefined, { id: `${p}-${id}`, autocomplete: 'off' }); w.appendChild(i); return { w, i }; };
  const val = (id: string): string => (doc.getElementById(`${p}-${id}`) as HTMLInputElement | null)?.value.trim() ?? '';
  const setVal = (id: string, v: string) => { const e = doc.getElementById(`${p}-${id}`) as HTMLInputElement | null; if (e) e.value = v; };
  const hold = (id: string): HTMLElement | null => doc.getElementById(`${p}-${id}`);
  const list = (parent: HTMLElement, items: readonly string[]) => { const ul = mk('ul'); for (const t of items) ul.appendChild(mk('li', t)); parent.appendChild(ul); };
  const ids = () => ({ changeId: val('cid'), recId: val('rid') });
  const typedWord = (v: any): string => `${cfg.verb} ${String(v?.items?.[0]?.ref ?? '')}`;

  const renderView = (v: any, rec?: any) => {
    const h = hold('change-host'); if (!h) return; h.textContent = '';
    h.appendChild(mk('p', `Change ${String(v.changeId)}: ${String(v.state)}${v.reason ? ` (${String(v.reason)})` : ''}. Plan hash ${String(v.planHash).slice(0, 16)}. Proposed by ${String(v.proposer)}${v.approver ? `, approved by ${String(v.approver)}` : ', not yet approved'}.`));
    const ul = mk('ul'); for (const it of v.items ?? []) ul.appendChild(mk('li', `${String(it.ref)}: ${String(it.status)}${it.detail ? ` (${String(it.detail).slice(0, 80)})` : ''}.`, { 'data-ft-item': String(it.ref) })); h.appendChild(ul);
    if (rec) h.appendChild(mk('p', `Recommendation ${String(rec.recId)} is ${String(rec.state)}. Counts as remediation: ${rec.countsAsRemediation ? 'yes' : 'no'}.`, { 'data-ft-rec': '1' }));
    if (v.state === 'PLANNED') h.appendChild(mk('p', 'A DIFFERENT administrator must approve this plan. You cannot approve your own proposal.'));
    if (v.state === 'APPROVED' || v.state === 'PAUSED') h.appendChild(mk('p', 'Only the approving administrator can run it. Check what a dry run would do first; a real run needs the typed confirmation.'));
    const rb = v.rollback; if (rb && Array.isArray(rb.steps) && rb.steps.length > 0) h.appendChild(mk('p', `Reversal (described only, FirstTry does not run it, and it is not a universal rollback): ${String(rb.steps.length)} compensating step(s) would be a new governed plan.`));
  };
  const buildImport = (ik: { imp: string; list: string; revoke: string }) => {
    const box = mk('div', undefined, { id: `${p}-import`, 'data-ft-import': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' });
    box.appendChild(mk('strong', 'Import the signed snapshot of the SOURCE site'));
    box.appendChild(mk('p', 'Paste the sealed snapshot document exported from the other site. It is checked against the source site and trust policy your owner configured; without them every import is refused. An import is provenance only: it cannot be restored here and authorises nothing. It expires with the source snapshot and you can revoke it.'));
    const ta = mk('textarea', undefined, { id: `${p}-imp-doc`, rows: '5', maxlength: '150000', autocomplete: 'off', 'aria-label': 'Sealed source snapshot document (JSON)' }); const out = mk('div', undefined, { id: `${p}-imp-list` });
    const showList = async () => {
      const r = await invoke(ik.list, {}); out.textContent = ''; if (!r?.ok || !r.data) { say(reason(r, 'The imports could not be read.')); return; }
      if (!r.data.configured) out.appendChild(mk('p', String(r.data.note ?? 'No source site and trust policy are configured: every import is refused.'), { 'data-ft-import-unconfigured': '1' }));
      for (const m of (r.data.imports ?? []) as any[]) {
        const pv = m.provenance ?? {}; const row = mk('div', undefined, { 'data-ft-import-row': String(m.snapshotId) });
        row.appendChild(mk('p', `Snapshot ${String(m.snapshotId)}: ${String(m.state)}. Source tenant reference ${String(pv.sourceTenantRef)}. Signature format ${pv.signatureFormat === 'V2_GENERATION_AUTHENTICATED' ? 'v2, generation authenticated' : String(pv.signatureFormat)}; signer ${String(pv.signerKeyId)} (${String(pv.keyStanding)}); environment ${String(pv.environment)}. Collected ${String(pv.collectedAtUtc)}, imported ${String(m.importedAtUtc)}, expires ${String(m.expiresAtUtc)}. ${String(m.objectCount)} object(s). Digest ${String(pv.digest).slice(0, 16)}.`, { 'data-ft-provenance': '1' }));
        row.appendChild(btn('Revoke this import', `imp-revoke-${String(m.snapshotId)}`, async () => { const x = await invoke(ik.revoke, { snapshotId: m.snapshotId, sourceTenantRef: pv.sourceTenantRef }); say(x?.ok ? 'Import revoked. It can no longer be used.' : reason(x, 'Not revoked.')); await showList(); }));
        out.appendChild(row);
      }
      if (r.data.copy) { for (const t of Object.values(r.data.copy)) out.appendChild(mk('p', String(t), { 'data-ft-notice': '1' })); }
    };
    box.append(ta, btn('Import this source snapshot (stores it; changes nothing in Jira)', 'imp-go', async () => {
      const doc0 = (hold('imp-doc') as HTMLTextAreaElement | null)?.value ?? ''; if (doc0.trim() === '') { say('Paste the sealed snapshot document first. Nothing was sent.'); return; }
      const r = await invoke(ik.imp, { document: doc0 }); say(r?.ok ? 'Imported. It is provenance only and expires as shown below.' : reason(r, 'The import was refused. Nothing was stored.')); if (r?.ok) { const t = hold('imp-doc') as HTMLTextAreaElement | null; if (t) t.value = ''; } await showList();
    }), btn('Show imports', 'imp-list-go', showList), out);
    body.appendChild(box);
  };
  const build = () => {
    body.textContent = '';
    if (!st) { body.appendChild(mk('p', 'Not available in this installation.')); return; }
    body.appendChild(mk('p', String(st.statement)));
    body.appendChild(mk('p', `State: ${st.status === 'AVAILABLE' ? 'available' : st.status === 'SWITCHED_OFF' ? 'switched off for this installation' : 'not enabled in this deployment'}. One item per change, at most ${st.caps?.perDay} per day.`));
    const eff = mk('div', undefined, { 'data-ft-effects': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); eff.appendChild(mk('strong', 'What applying this does, and what is NOT known'));
    const ul = mk('ul'); for (const e of (st.effects ?? [])) { const li = mk('li'); li.appendChild(mk('strong', `${e.status === 'VERIFIED' ? 'Documented' : 'UNKNOWN'}: `)); li.appendChild(doc.createTextNode(String(e.text))); ul.appendChild(li); } eff.appendChild(ul); body.appendChild(eff);
    if (st.status === 'DISABLED_BY_DEPLOYMENT') { body.appendChild(mk('p', 'This capability is not enabled in this deployment. Nothing can be proposed or changed.')); return; }
    body.append(btn('Switch ON for this installation', 'on', async () => { const r = await invoke(K.enable, {}); say(r?.ok ? 'Switched on. Every change still needs two administrators.' : reason(r, 'Could not switch on.')); await refresh(); }),
      btn('Switch OFF now (kill switch)', 'off', async () => { const r = await invoke(K.disable, {}); say(r?.ok ? 'Switched off. Nothing more will be changed.' : reason(r, 'Could not switch off.')); await refresh(); }));
    const ik = IMPORT_KEYS[cfg.id]; if (ik) buildImport(ik);
    if (cfg.id === 'ft-od') {
      const out = mk('div', undefined, { id: `${p}-postcheck`, 'data-ft-postcheck': '1' });
      body.append(btn('Post-migration check: do the items deployed here still hold? (reads Jira, changes nothing)', 'postcheck-go', async () => {
        const r = await invoke('ft_opsDeployPostCheck_v1', {}); out.textContent = ''; if (!r?.ok || !r.data) { say(reason(r, 'The check could not run. Nothing was assumed.')); return; }
        const sm = r.data.summary ?? {}; out.appendChild(mk('p', `${String(sm.checked)} item(s) re-read: ${String(sm.holds)} still hold, ${String(sm.regressed)} no longer shown, ${String(sm.unknown)} UNKNOWN (not fully read), ${String(sm.notDeployed)} not deployed.`, { 'data-ft-postcheck-summary': '1' }));
        for (const i of (r.data.items ?? []) as any[]) out.appendChild(mk('p', `${String(i.recId)}: ${String(i.result)}${i.targetRef ? ` (${String(i.targetRef)})` : ''}${i.reason ? ` ${String(i.reason).slice(0, 60)}` : ''}`, { 'data-ft-postcheck-item': String(i.result) }));
        const lim = mk('div', undefined, { 'data-ft-limits': '1' }); lim.appendChild(mk('strong', 'What this check does NOT cover')); list(lim, (r.data.notCovered ?? []).map(String)); out.appendChild(lim); out.appendChild(mk('p', String(r.data.statement ?? ''), { 'data-ft-notice': '1' }));
        say('Check complete. Nothing was changed.');
      }), out);
    }
    if (st.status !== 'AVAILABLE') return;
    const finding = mk('div', undefined, { id: `${p}-finding` });
    body.append(btn(cfg.findLabel, 'find', async () => {
      const r = await invoke(K.collect, {}); if (!r?.ok || !r.data) { say(reason(r, 'Nothing could be read. Nothing was assumed.')); return; }
      const h = hold('finding'); if (!h) return; h.textContent = ''; const n = Array.isArray(r.data.eligible) ? r.data.eligible.length : Array.isArray(r.data.rows) ? r.data.rows.length : 0;
      h.appendChild(mk('p', `${String(n)} item(s) found. This is identification only: nothing has been changed.`, { 'data-ft-identification': '1' }));
      const lim = mk('div', undefined, { 'data-ft-limits': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); lim.appendChild(mk('strong', 'What this finding does NOT cover')); list(lim, (r.data.limitations ?? []).map(String)); h.appendChild(lim);
      if (r.data.copy) { for (const t of Object.values(r.data.copy)) h.appendChild(mk('p', String(t), { 'data-ft-notice': '1' })); }
      if (Array.isArray(r.data.unsupported)) { const un = mk('div', undefined, { 'data-ft-unsupported': '1', style: 'border:1px solid var(--ft-danger);padding:6px 10px;margin:6px 0;' }); un.appendChild(mk('strong', 'NOT supported (refused, never attempted)')); list(un, r.data.unsupported.map((u: any) => String(u.text))); h.appendChild(un); }
      for (const e of r.data.eligible ?? []) h.appendChild(mk('p', `${String(e.recId)}: ${String(e.operation ?? '')} ${String(e.ref ?? '')}`, { 'data-ft-candidate': String(e.recId) }));
      for (const e of r.data.rows ?? []) h.appendChild(mk('p', `${String(e.key)}: ${String(e.state)}`, { 'data-ft-candidate': String(e.key) }));
      say('Finding shown with what it does not cover. Nothing has been changed.');
    }), finding);
    const fields = cfg.inputs.map((i) => field(i.label, `in-${i.name}`)); for (const f of fields) body.appendChild(f.w);
    const mapOf = (): Record<string, unknown> | null => { const m: Record<string, unknown> = {}; for (const n of ['component', 'source', 'target']) { const v = val(`in-${n}`); if (v === '') continue; if (n === 'component') m.component = v; else { try { m[n] = JSON.parse(v); } catch (e) { void e; return null; } } } return m; };
    if (cfg.mapping) body.appendChild(btn('1b. Preview the mapping and read the TARGET now (reads Jira, changes nothing)', 'preview', async () => {
      const m = mapOf(); if (!m) { say('The source or target object is not valid JSON. Nothing was sent.'); return; }
      const r = await invoke(K.collect, { mapping: m }); if (!r?.ok || !r.data?.preview) { say(reason(r, 'The mapping was refused. Nothing was assumed.')); return; }
      const h = hold('finding'); if (!h) return; const pv = r.data.preview;
      h.appendChild(mk('p', `Mapping: source ${JSON.stringify(pv.sourceObject)} -> target ${String(pv.targetRef)}. Target state now: ${String(pv.targetState?.status)}${pv.targetState?.reason ? ` (${String(pv.targetState.reason).slice(0, 60)})` : ''}. ${String(pv.meaning)}`, { 'data-ft-target-state': String(pv.targetState?.status) }));
      say('Mapping previewed against the target. Nothing has been changed.');
    }));
    const ack = mk('input', undefined, { type: 'checkbox', id: `${p}-ack` }); const ackL = mk('label', ' I have read the effects above, including every one marked UNKNOWN.', { for: `${p}-ack` });
    const cid = field('Change id (a second administrator pastes it)', 'cid'); const rid = field('Recommendation id', 'rid'); const typed = field(`Type the confirmation shown in the plan: ${cfg.verb} <item reference>`, 'typed'); const host2 = mk('div', undefined, { id: `${p}-change-host` }); const proof = mk('div', undefined, { id: `${p}-proof` });
    body.append(ack, ackL, btn('2. Propose (reads Jira, changes nothing)', 'propose', async () => {
      if (!(ack as HTMLInputElement).checked) { say('Tick the acknowledgement of the effects first.'); return; }
      const payload: Record<string, unknown> = { acknowledgeEffects: st.effectsHash };
      const map: Record<string, unknown> = {};
      for (const i of cfg.inputs) { const v = val(`in-${i.name}`); if (v === '') continue; if (cfg.mapping && (i.name === 'component' || i.name === 'source' || i.name === 'target')) { if (i.name === 'component') { map.component = v; continue; } try { map[i.name] = JSON.parse(v); } catch (e) { void e; say(`The ${i.name} object is not valid JSON. Nothing was sent.`); return; } continue; } if (i.name === 'item') { try { payload.item = JSON.parse(v); } catch (e) { void e; say('The explicit item is not valid JSON. Nothing was sent.'); return; } } else payload[i.name] = v; }
      if (cfg.mapping) payload.mapping = map;
      const r = await invoke(K.propose, payload); if (!r?.ok || !r.data?.view) { say(reason(r, 'The plan was refused. Nothing was changed.')); return; }
      setVal('cid', r.data.view.changeId); setVal('rid', r.data.recommendation.recId); renderView(r.data.view, r.data.recommendation); say('Plan created. Nothing has been changed in Jira. A different administrator must approve it.');
    }), cid.w, rid.w,
    btn('Show change', 'show', async () => { const r = await invoke(K.get, ids()); if (!r?.ok) { say(reason(r, 'The change could not be read.')); return; } if (r.data.view) renderView(r.data.view, r.data.recommendation); say('Change shown.'); }),
    btn('3. Approve (different administrator)', 'approve', async () => { const g = await invoke(K.get, ids()); if (!g?.ok || !g.data.view) { say(reason(g, 'The change could not be read.')); return; } const r = await invoke(K.approve, { ...ids(), planHash: g.data.view.planHash }); if (!r?.ok) { say(reason(r, 'Not approved.')); return; } renderView(r.data.view, r.data.recommendation); say('Approved. Only you, the approving administrator, can run it.'); }),
    btn('Dry run (reads Jira, changes nothing)', 'dry', async () => { const r = await invoke(K.execute, ids()); if (!r?.ok) { say(reason(r, 'The dry run was refused, possibly because the configuration changed since the plan.')); return; } if (r.data.view) renderView(r.data.view); say('Dry run complete. Nothing was changed.'); }),
    typed.w, btn('4. Apply now (changes Jira)', 'run', async () => {
      const g = await invoke(K.get, ids()); if (!g?.ok || !g.data.view) { say(reason(g, 'The change could not be read.')); return; } const v = g.data.view;
      if (typed.i.value.trim() !== typedWord(v)) { say(`Type exactly "${typedWord(v)}" to run.`); return; }
      const r = await invoke(K.execute, { ...ids(), mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: st.effectsHash, actions: [cfg.action], itemCount: (v.items ?? []).length, refs: (v.items ?? []).map((i: any) => i.ref) } });
      if (!r?.ok) { say(reason(r, 'The run was refused. Nothing further was changed.')); return; } renderView(r.data.view, r.data.recommendation);
      say(r.data.view.state === 'COMPLETED' ? 'The write was sent and the workflow read it back. It is NOT yet counted: run the independent verification.' : `The run ended as ${r.data.view.state}. Items not shown as confirmed were NOT confirmed.`);
    }),
    btn('5. Verify independently (reads Jira, changes nothing)', 'verify', async () => {
      const r = await invoke(K.verify, ids()); if (!r?.ok) { say(reason(r, 'Not verified. Nothing was counted.')); return; }
      const pr = hold('proof'); if (pr) { pr.textContent = ''; pr.appendChild(mk('p', r.data.verified === true ? `Verified by a separate read. Evidence: read-back ${String(r.data.evidence?.readBackHash).slice(0, 16)}, plan ${String(r.data.evidence?.planHash).slice(0, 16)}. ${String(r.data.statement)}` : String(r.data.statement), { 'data-ft-verified': r.data.verified === true ? 'yes' : 'no' })); }
      const g = await invoke(K.get, ids()); if (g?.ok && g.data.view) renderView(g.data.view, r.data.recommendation); say(r.data.verified === true ? 'Verified and counted.' : 'Not verified. This is not counted.');
    }),
    btn('6. Check for recurrence (reads Jira, changes nothing)', 'monitor', async () => { const r = await invoke(K.monitor, { recId: val('rid') }); if (!r?.ok) { say(reason(r, 'Monitoring could not run.')); return; } say(String(r.data.statement)); const pr = hold('proof'); if (pr) pr.appendChild(mk('p', `Monitoring: ${String(r.data.recurrence.status)}. Counts as remediation now: ${r.data.recommendation.countsAsRemediation ? 'yes' : 'no'}.`, { 'data-ft-monitor': String(r.data.recurrence.status) })); }),
    btn('Cancel this change', 'cancel', async () => { const r = await invoke(K.cancel, ids()); if (!r?.ok) { say(reason(r, 'Not cancelled.')); return; } renderView(r.data.view); say('Cancelled. Anything already applied stays applied; the compensating action is described, never run automatically.'); }), host2, proof);
  };
  const refresh = async () => { const r = await invoke(K.get, {}); st = r?.ok && r.data?.effects ? r.data : null; if (!st) say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? cfg.unavailable : reason(r, 'The status could not be read.')); build(); };
  let opened = false; root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void refresh().catch(() => say('The status could not be read.')); } });
  return root;
}

/** Adds the three closed sections; returns them in order (restore, access, recertification), or an empty list without a host. */
export function wireOpsRestoreJourneys(invoke: OpsRestoreInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement[] {
  if (!host) return [];
  return RESTORE_CONFIGS.map((c) => wireOne(c, invoke, doc, host));
}

/** Adds the one closed cross-environment deployment section (R77 OPS-DEPLOY); same rules as the others: nothing is requested until it is opened, nothing is kept in the browser. */
export function wireOpsDeployJourney(invoke: OpsRestoreInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement[] {
  if (!host) return [];
  return DEPLOY_CONFIGS.map((c) => wireOne(c, invoke, doc, host));
}
