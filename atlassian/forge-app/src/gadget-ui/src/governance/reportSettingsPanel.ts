/**
 * Report options panel (R77 P08 / P12). RENDER AND CALL ONLY over `ft_reportSettings_v1` {GET|SET}. Two installation-wide options, both OFF until an administrator turns them on:
 * the expected review cadence (so a report can say which periods have no review) and whether the report lists decisions. The server decides, validates, versions and audits;
 * this panel never computes. Text is always set as text. Nothing is requested until the administrator asks; no timers.
 */
import { BTN, BTN_PRIMARY, el, explain, stateOf, type GovInvoke } from './common';

const CADENCES: ReadonlyArray<[string, string]> = [['', 'Not set (no periods are expected)'], ['DAILY', 'Every day'], ['WEEKLY', 'Every week'], ['MONTHLY', 'Every month']];

export function mountReportSettingsPanel(host: HTMLElement, invoke: GovInvoke): { root: HTMLElement; load(): void } {
  host.setAttribute('data-ft-report-settings-panel', '1');
  const root = el('section', { id: 'ft-report-settings-panel', 'aria-labelledby': 'ft-rs-title', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-rs-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Report options'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'Both options are off until you turn them on. Each change is saved as a new version and recorded in the audit trail. They change what reports say, not what is collected.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-rs-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const form = el('div', { 'data-ft-state': 'IDLE', 'data-ft-rs-form': '1' });

  const render = (d: any): void => {
    const sel = el('select', { id: 'ft-rs-cadence', 'data-ft-rs-cadence': '1' });
    for (const [v, t] of CADENCES) { const o = el('option', { value: v }, t); sel.appendChild(o); }
    const cur = d.periodCadence === null || d.periodCadence === undefined ? '' : String(d.periodCadence);
    if (!CADENCES.some(([v]) => v === cur)) sel.appendChild(el('option', { value: cur }, `Every ${cur} hours`));
    sel.value = cur;
    const cb = el('input', { type: 'checkbox', id: 'ft-rs-decisions', 'data-ft-rs-decisions': '1' }) as HTMLInputElement; cb.checked = d.listDecisionsInReport === true;
    const l1 = el('label', { for: 'ft-rs-cadence', style: 'display:block;margin:6px 0;font-size:13px;' }, 'Expected review cadence '); l1.appendChild(sel);
    const l2 = el('label', { for: 'ft-rs-decisions', style: 'display:block;margin:6px 0;font-size:13px;' }); l2.append(cb, document.createTextNode(' List decisions in the report'));
    const cb2 = el('input', { type: 'checkbox', id: 'ft-rs-drift', 'data-ft-rs-drift': '1' }) as HTMLInputElement; cb2.checked = d.driftEvidenceInPack === true;
    const l3 = el('label', { for: 'ft-rs-drift', style: 'display:block;margin:6px 0;font-size:13px;' }); l3.append(cb2, document.createTextNode(' Include drift evidence in the pack (lets the offline verifier recompute the comparison)'));
    const save = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-rs-save': '1' }, 'Save options');
    save.addEventListener('click', () => {
      const cad = sel.value === '' ? null : (/^\d+$/.test(sel.value) ? Number(sel.value) : sel.value);
      status.textContent = 'Saving...';
      void (async () => {
        let r: any; try { r = await invoke('ft_reportSettings_v1', { action: 'SET', expectedSeq: d.seq, periodCadence: cad, listDecisionsInReport: cb.checked, driftEvidenceInPack: cb2.checked }); } catch { status.textContent = 'The options could not be saved.'; return; }
        if (r && r.ok === true && r.data && (r.data.status === 'APPLIED' || r.data.status === 'UNCHANGED')) { render(r.data); status.textContent = r.data.status === 'APPLIED' ? `Saved as version ${String(r.data.seq)}.` : 'No change: these options were already in place.'; return; }
        if (r && r.code === 'CONFLICT') { status.textContent = 'The options changed since you opened them. They were reloaded; check them and save again.'; load(status.textContent); return; }
        status.textContent = explain(r, 'The options could not be saved.');
      })();
    });
    form.setAttribute('data-ft-state', 'READY'); form.replaceChildren(l1, l2, l3, save, el('p', { style: 'font-size:12px;margin:6px 0;' }, d.seq === 0 ? 'Nothing has been saved yet: both options are off.' : `Current version: ${String(d.seq)}.`));
  };

  const load = (keep?: string): void => {
    status.textContent = keep ?? 'Loading: reading the report options...';
    void (async () => {
      let r: any; try { r = await invoke('ft_reportSettings_v1', { action: 'GET' }); } catch { status.textContent = 'Error: the options could not be read.'; form.replaceChildren(); return; }
      if (r && r.ok === true && r.data) { status.textContent = keep ?? ''; render(r.data); return; }
      form.setAttribute('data-ft-state', stateOf(r) === 'UNAUTHORISED' ? 'UNAUTHORISED' : 'ERROR'); form.replaceChildren();
      status.textContent = stateOf(r) === 'UNAUTHORISED' ? explain(r, 'Jira administrator permission is required.') : explain(r, 'The options could not be read.');
      const retry = el('button', { type: 'button', style: BTN }, 'Try again'); retry.addEventListener('click', () => load()); form.appendChild(retry);
    })();
  };
  const go = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-rs-open': '1' }, 'Show report options'); go.addEventListener('click', () => load());
  root.append(go, status, form); host.appendChild(root);
  return { root, load };
}
