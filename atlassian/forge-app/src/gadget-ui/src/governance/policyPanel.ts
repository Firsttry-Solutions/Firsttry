/**
 * Evaluation policy (R76 final closure, GOVB): which risk rules the scheduled evaluation applies, as immutable versions, and which version is selected. Reads with ft_getEvaluationPolicy_v1 and
 * ft_listPolicyVersions_v1, writes with ft_createPolicyVersion_v1 (a NEW hash-linked version; nothing is edited) and ft_selectEvaluationPolicy_v1 (a NEW hash-linked selection). The server validates rule
 * ids and versions, parameters, optimistic concurrency (`expectedVersion` / `expectedSelection`) and licence; this panel only offers the known rules, requires review-then-confirm and an identical repeat is a REPLAY on the server (same content, same version), never a second version. A selection is a significant change and the panel says so: the next committed run is evaluated under the new policy, earlier evaluations are never rewritten.
 * The rule catalogue below mirrors RISK_RULE_IDS / RISK_RULE_VERSION (a test pins equality); the domain module is not imported because it hashes with node:crypto, which the browser bundle does not carry.
 */
import { BTN, CELL, SECTION, TABLE, arr, el, field, isTransient, refuseNote, refusalText, renderConfirm, stateNote, str, type GovInvoke } from './adminCommon';

export const UI_RISK_RULE_IDS = ['ANY_LOGGED_IN_BROWSE', 'DIRECT_USER_GRANTS', 'GROUP_PROJECT_ADMINISTRATION', 'OPEN_PROJECT_ADMINISTRATION', 'PUBLIC_PROJECT_ACCESS', 'TEAM_MANAGED_INDICATIVE'] as const;
export const UI_RISK_RULE_VERSION = 1;
const RULE_TEXT: Readonly<Record<string, string>> = {
  ANY_LOGGED_IN_BROWSE: 'Any logged-in user can browse a project', DIRECT_USER_GRANTS: 'Individual users granted permissions directly (threshold below)', GROUP_PROJECT_ADMINISTRATION: 'A group holds project administration',
  OPEN_PROJECT_ADMINISTRATION: 'Project administration open to everyone', PUBLIC_PROJECT_ACCESS: 'A project is open to anonymous access', TEAM_MANAGED_INDICATIVE: 'Team-managed project (indicative only)',
};
const POLICY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REASON_TEXT: Readonly<Record<string, string>> = {
  CONFLICT: 'Someone changed this policy while you were working. Nothing was changed; the current state was reloaded, review it and try again.', NO_CHANGE: 'That version is already the selected one; nothing changed.',
  POLICY_VERSION_NOT_FOUND: 'That policy version does not exist.', POLICY_ID_RESERVED: 'That policy id is reserved (the verification policy has its own editor).', PREVIOUS_VERSION_NOT_FOUND: 'The previous version could not be read. Reload and try again.',
};
const textOf = (r: any, fallback: string): string => { const hit = [r && r.code, ...(r && Array.isArray(r.reasons) ? r.reasons : [])].find((x) => typeof x === 'string' && REASON_TEXT[x]); return (hit && REASON_TEXT[hit]) || refusalText(r, fallback); };

export function mountPolicyPanel(host: HTMLElement, invoke: GovInvoke, doc: Document = document): { reload: () => Promise<void> } {
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-pol-title', 'data-ft-eval-policy': '1', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-pol-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Evaluation policy'));
  const body = el(doc, 'div', { 'data-ft-pol-body': '1' }), status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-pol-status': '1', style: 'font-size:12px;margin:4px 0;' });
  root.append(body, status); host.appendChild(root);

  async function load(message = ''): Promise<void> {
    stateNote(doc, body, 'Loading...', 'LOADING');
    let g: any; try { g = await invoke('ft_getEvaluationPolicy_v1', {}); } catch { g = null; }
    if (!g || g.ok !== true || !g.data || !POLICY_ID.test(str(g.data.policyId, 64))) { refuseNote(doc, body, g, 'The evaluation policy could not be loaded.', () => { void load(); }); return; }
    const cur = g.data; let l: any; try { l = await invoke('ft_listPolicyVersions_v1', { policyId: cur.policyId }); } catch { l = null; }
    if (!l || l.ok !== true || !l.data || !Array.isArray(l.data.versions)) { refuseNote(doc, body, l, 'The policy versions could not be loaded.', () => { void load(); }); return; }
    draw(cur, l.data); if (message) status.textContent = message;
  }
  function draw(cur: any, list: any): void {
    const wrap = el(doc, 'div', { 'data-ft-state': 'READY' });
    const src = cur.source === 'AUTHORED' ? `Selected by an administrator (selection ${Number(cur.selectionSeq) || 0})` : `FirstTry default policy${cur.fallbackReason ? ` (fallback: ${str(cur.fallbackReason, 80)})` : ''}`;
    wrap.appendChild(el(doc, 'p', { 'data-ft-pol-current': str(cur.source, 20), style: 'font-size:13px;margin:2px 0;font-weight:600;' }, `In force: ${str(cur.policyId, 64)} version ${Number(cur.policyVersion) || 0}. ${src}. Rules: ${arr(cur.ruleIds).map((x) => str(x, 40)).join(', ')}.`));
    const versions = arr(list.versions); const latest = versions.reduce((m: number, v: any) => Math.max(m, Number(v && v.version) || 0), 0);
    if (versions.length === 0) wrap.appendChild(el(doc, 'p', { style: 'font-size:13px;margin:4px 0;' }, 'No policy version of your own is stored for this policy id; the default policy applies. Create a version below to choose which rules apply.'));
    else {
      const t = el(doc, 'table', { style: TABLE, 'aria-label': 'Policy versions' }), hr = el(doc, 'tr'); for (const h of ['Version', 'Created (UTC)', 'Rules', 'Content hash', '']) hr.appendChild(el(doc, 'th', { scope: 'col', style: CELL }, h)); t.appendChild(el(doc, 'thead')).appendChild(hr);
      const tb = el(doc, 'tbody');
      for (const v of versions) {
        const n = Number(v && v.version); if (!Number.isInteger(n)) continue; const tr = el(doc, 'tr', { 'data-ft-pol-version': String(n) });
        for (const x of [String(n), str(v.createdAtUtc, 30), arr(v.ruleIds).map((r) => str(r, 40)).join(', '), str(v.contentHash, 64).slice(0, 16)]) tr.appendChild(el(doc, 'td', { style: CELL }, x));
        const td = el(doc, 'td', { style: CELL }); const inForce = cur.source === 'AUTHORED' && Number(cur.policyVersion) === n;
        if (inForce) td.textContent = 'In force'; else { const b = el(doc, 'button', { type: 'button', 'data-ft-pol-use': String(n), style: BTN }, 'Use this version'); b.addEventListener('click', () => selectFlow(cur, n)); td.appendChild(b); }
        tr.appendChild(td); tb.appendChild(tr);
      }
      t.appendChild(tb); wrap.appendChild(t);
    }
    if (list.truncated) wrap.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;font-weight:600;' }, 'More versions exist than are listed.'));
    wrap.appendChild(el(doc, 'div', { 'data-ft-pol-confirm-host': '1' }));
    wrap.appendChild(createForm(cur, latest, versions));
    body.replaceChildren(wrap);
  }
  function selectFlow(cur: any, version: number): void {
    for (const c of Array.from(body.querySelectorAll('[data-ft-confirm-host]'))) c.replaceChildren(); const host2 = body.querySelector('[data-ft-pol-confirm-host]') as HTMLElement; const expectedSelection = cur.source === 'AUTHORED' && Number.isInteger(cur.selectionSeq) ? cur.selectionSeq as number : 0;
    host2.replaceChildren(renderConfirm(doc, {
      summary: [`Use ${str(cur.policyId, 64)} version ${version} for scheduled evaluation`], consequences: ['The next committed collection run is evaluated under this version; evaluations already stored are never rewritten, and the selection is recorded in the audit trail.', 'Selecting needs an administrator and an active licence. Nothing is sent until you confirm.'],
      confirmLabel: 'Confirm and select', onCancel: () => { host2.replaceChildren(); status.textContent = 'Cancelled. Nothing was changed.'; },
      onConfirm: async () => {
        status.textContent = 'Selecting...'; let r: any; try { r = await invoke('ft_selectEvaluationPolicy_v1', { policyId: cur.policyId, policyVersion: version, expectedSelection }); } catch { r = null; }
        if (r && r.ok === true && r.data) { await load(r.data.status === 'REPLAY' ? 'This selection was already applied; nothing changed.' : `Version ${version} selected. The next committed run is evaluated under it.`); return; }
        status.textContent = `${textOf(r, 'The policy could not be selected. Nothing was changed.')}${isTransient(r) ? ' You can confirm again.' : ''}`; if (r && r.code === 'CONFLICT') await load(textOf(r, ''));
      },
    }));
  }
  function createForm(cur: any, latest: number, versions: any[]): HTMLElement {
    const f = el(doc, 'form', { 'aria-label': 'Create a policy version', 'data-ft-pol-form': '1', style: 'margin:10px 0;border-top:1px solid var(--ft-border-strong);padding-top:8px;' });
    f.appendChild(el(doc, 'h4', { style: 'margin:0 0 4px 0;font-size:14px;' }, 'Create a new policy version'));
    const id = el(doc, 'input', { type: 'text', autocomplete: 'off', maxlength: '64', name: 'policyId' }); (id as HTMLInputElement).value = str(cur.policyId, 64); field(doc, f, 'ft-pol-id', 'Policy id', id, 'A new version is added after the latest stored version of this id; nothing is overwritten.');
    const last = versions.find((v: any) => Number(v && v.version) === latest); const base = new Set<string>(last ? arr(last.ruleIds).map((x) => str(x, 40)) : UI_RISK_RULE_IDS);
    const set = el(doc, 'fieldset', { style: 'border:1px solid var(--ft-border-strong);margin:6px 0;padding:6px 10px;' }); set.appendChild(el(doc, 'legend', { style: 'font-size:13px;font-weight:600;' }, 'Rules that apply'));
    const boxes = new Map<string, HTMLInputElement>();
    for (const rid of UI_RISK_RULE_IDS) { const w = el(doc, 'div'); const cb = el(doc, 'input', { type: 'checkbox', id: `ft-pol-r-${rid}`, style: 'margin-right:6px;' }); cb.checked = base.has(rid); boxes.set(rid, cb); w.append(cb, el(doc, 'label', { for: `ft-pol-r-${rid}`, style: 'font-size:13px;' }, `${RULE_TEXT[rid]} (${rid})`)); set.appendChild(w); }
    f.appendChild(set);
    const minG = el(doc, 'input', { type: 'number', min: '1', max: '1000', step: '1', name: 'minDirectGrants' }); (minG as HTMLInputElement).value = '1'; field(doc, f, 'ft-pol-min', 'Direct user grants: report a project when at least this many users hold permissions directly', minG, 'Whole number from 1. Other rules have fixed severity and no parameters. Parameters of earlier versions are not shown, so a new version restates them here.');
    const err = el(doc, 'p', { role: 'alert', 'aria-live': 'assertive', 'data-ft-pol-error': '1', style: 'font-size:12px;margin:2px 0;' }), confirmHost = el(doc, 'div');
    f.append(el(doc, 'button', { type: 'submit', style: BTN }, 'Review new version'), err, confirmHost);
    f.addEventListener('submit', (e) => {
      e.preventDefault(); err.textContent = ''; for (const c of Array.from(body.querySelectorAll('[data-ft-confirm-host], [data-ft-pol-confirm-host]'))) c.replaceChildren();   // one review at a time
      const pid = (id as HTMLInputElement).value.trim(); const rules = UI_RISK_RULE_IDS.filter((r) => boxes.get(r)!.checked); const n = Number((minG as HTMLInputElement).value);
      if (!POLICY_ID.test(pid)) { err.textContent = 'The policy id may contain letters, digits, dot, dash and underscore (1 to 64 characters).'; return; }
      if (rules.length === 0) { err.textContent = 'Choose at least one rule.'; return; }
      if (!Number.isInteger(n) || n < 1 || n > 1000) { err.textContent = 'The direct-grant threshold must be a whole number from 1 to 1000.'; return; }
      const expectedVersion = pid === cur.policyId ? latest : 0;
      confirmHost.replaceChildren(renderConfirm(doc, {
        summary: [`New version ${expectedVersion + 1} of ${pid}`, `Rules: ${rules.join(', ')}`, `Direct-grant threshold ${n}`], consequences: ['A new version is stored (earlier versions are kept) and linked to the previous one; it changes nothing until you select it. Creating needs an administrator and an active licence. Nothing is sent until you confirm.'],
        confirmLabel: 'Confirm and create version', onCancel: () => { confirmHost.replaceChildren(); status.textContent = 'Cancelled. Nothing was created.'; },
        onConfirm: async () => {
          status.textContent = 'Creating...';
          let r: any; try { r = await invoke('ft_createPolicyVersion_v1', { policyId: pid, expectedVersion, rules: rules.map((x) => ({ ruleId: x, ruleVersion: UI_RISK_RULE_VERSION, parameters: x === 'DIRECT_USER_GRANTS' ? { minDirectGrants: n } : {} })) }); } catch { r = null; }
          if (r && r.ok === true && r.data) { await load(r.data.status === 'REPLAY' ? 'This exact version already exists; nothing changed.' : `Version ${Number(r.data.version)} created. It is not in force until you select it.`); return; }
          status.textContent = `${textOf(r, 'The version could not be created. Nothing was changed.')}${isTransient(r) ? ' You can confirm again: an identical repeat is not stored twice.' : ''}`; if (r && r.code === 'CONFLICT') await load(textOf(r, ''));
        },
      }));
    });
    return f;
  }
  void load();
  return { reload: () => load() };
}
