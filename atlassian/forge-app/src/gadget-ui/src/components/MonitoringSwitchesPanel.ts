/**
 * Monitoring switches panel (R76): the administrator's scheduled-monitoring opt-in, the per-feature switches and the pump's failure status. RENDER ONLY: every sentence, every switch state and every
 * step status arrives from the server (`monitoring` of ft_getCollectionStatus_v1); a change is sent to ft_setCollectionFlags_v1, which re-authorises the administrator, validates, compares the version, audits
 * and applies it; the panel then shows what the server answered (a refusal is the server's sentence). It decides nothing about authority and holds no timer. Text is set as text, never markup.
 * Accessibility: a labelled region, native checkboxes with visible labels and descriptions (keyboard reachable), a polite live status, failures described in words (never colour alone).
 */
export interface MonitoringData {
  readonly masterEnabled: boolean; readonly masterDetail: string; readonly essentialNote: string;
  readonly features: ReadonlyArray<{ key: string; label: string; detail: string; enabled: boolean }>;
  readonly steps: ReadonlyArray<{ step: string; essential: boolean; state: string; code: string | null; failures: number; lastSuccessAtUtc: string | null; lastFailedAtUtc: string | null }>;
  readonly health?: MonitoringHealthData;
}
/** R76f: the server-built health block (state, last successful collection, blockage reason, next action, unresolved conditions). Optional so an older server answer still renders. */
export interface MonitoringHealthDimensionsData { readonly licenceAvailability: string; readonly entitlement: string; readonly configuration: string; readonly schedulerExecution: string; readonly collectionCompletion: string; readonly evidenceFreshness: string }
export interface MonitoringHealthData {
  readonly dimensions?: MonitoringHealthDimensionsData;
  readonly state: string; readonly healthy: boolean; readonly lastSuccessfulCollectionAtUtc: string | null; readonly nextExpectedSlotUtc: string | null; readonly blockageCode: string | null; readonly blockageReason: string | null; readonly nextAction: string;
  readonly conditions: ReadonlyArray<{ step: string; code: string; count: number; firstSeenUtc: string | null; lastSeenUtc: string | null; essential: boolean }>;
}
const HEALTH_LABEL: Readonly<Record<string, string>> = Object.freeze({ DISABLED: 'Switched off', NEVER_OPTED_IN: 'Not switched on', UNLICENSED: 'Paused: licence not active', LICENCE_UNAVAILABLE: 'Paused: licence could not be confirmed', FAILING: 'Needs attention: failing', OVERDUE: 'Needs attention: overdue', STALE: 'Needs attention: results are stale', PARTIAL: 'Partly collected', AWAITING_FIRST_RUN: 'Waiting for the first run', HEALTHY: 'Healthy' });
const isHealth = (h: unknown): h is MonitoringHealthData => !!h && typeof h === 'object' && typeof (h as MonitoringHealthData).state === 'string' && typeof (h as MonitoringHealthData).healthy === 'boolean' && Array.isArray((h as MonitoringHealthData).conditions);
export interface MonitoringHandlers { onChange(patch: { scheduleEnabled?: boolean; features?: Record<string, boolean> }): void }
const KEY = /^[A-Za-z]{3,40}$/;
const CODE = /^[A-Z0-9_:.-]{1,60}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const str = (v: unknown, n = 300): string => (typeof v === 'string' ? v.slice(0, n) : '');
const isData = (d: unknown): d is MonitoringData => !!d && typeof d === 'object' && typeof (d as MonitoringData).masterEnabled === 'boolean' && Array.isArray((d as MonitoringData).features) && Array.isArray((d as MonitoringData).steps);

/** Returns null when the value is not well formed (nothing is rendered rather than something invented). */
export function renderMonitoringSwitches(data: unknown, h: MonitoringHandlers): { root: HTMLElement; status: HTMLElement } | null {
  if (!isData(data)) return null;
  const root = el('section', { 'aria-labelledby': 'ft-mon-title', 'data-ft-monitoring': '1', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-mon-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Scheduled monitoring'));
  if (isHealth(data.health)) {
    const hh = data.health; const box = el('div', { 'data-ft-mon-health': hh.state, role: 'group', 'aria-label': 'Monitoring health', style: 'margin:6px 0 10px 0;padding:8px 10px;border-left:4px solid var(--ft-border-strong);' });
    box.appendChild(el('p', { style: 'margin:0;font-size:13px;font-weight:700;' }, `Monitoring status: ${HEALTH_LABEL[hh.state] ?? 'Unknown'}`));
    if (hh.blockageReason) box.appendChild(el('p', { 'data-ft-mon-blockage': '1', style: 'margin:2px 0;font-size:12px;' }, `Why: ${str(hh.blockageReason, 400)}`));
    box.appendChild(el('p', { style: 'margin:2px 0;font-size:12px;' }, `Last successful collection: ${hh.lastSuccessfulCollectionAtUtc ? str(hh.lastSuccessfulCollectionAtUtc, 40) : 'none recorded'}${hh.nextExpectedSlotUtc ? `; next expected: ${str(hh.nextExpectedSlotUtc, 40)}` : ''}`));
    if (hh.dimensions && typeof hh.dimensions === 'object') {
      const d = hh.dimensions; const dl = el('ul', { 'data-ft-mon-dimensions': '1', 'aria-label': 'Monitoring health facts, each reported separately', style: 'font-size:12px;margin:2px 0 2px 18px;' });
      const word = (v: unknown): string => (v === 'NOT_VALID' ? 'no active paid licence' : typeof v === 'string' && /^[A-Z_]{1,30}$/.test(v) ? v.toLowerCase().replace(/_/g, ' ') : 'unknown');
      for (const [k, label] of [['licenceAvailability', 'Licence information'], ['entitlement', 'Paid licence (needed only for scheduled monitoring; manual collection and export do not need it)'], ['configuration', 'Monitoring set up'], ['schedulerExecution', 'Scheduler runs'], ['collectionCompletion', 'Newest collection'], ['evidenceFreshness', 'Evidence freshness']] as const) dl.appendChild(el('li', { 'data-ft-mon-dim': k }, `${label}: ${word((d as unknown as Record<string, unknown>)[k])}`));
      box.appendChild(dl);
    }
    box.appendChild(el('p', { 'data-ft-mon-next': '1', style: 'margin:2px 0;font-size:12px;' }, `Next action: ${str(hh.nextAction, 400)}`));
    if (hh.conditions.length > 0) {
      box.appendChild(el('p', { style: 'margin:4px 0 0 0;font-size:12px;font-weight:600;' }, `Unresolved conditions: ${hh.conditions.length} (they stay listed until a recovery is recorded)`));
      const cl = el('ul', { 'data-ft-mon-conditions': '1', style: 'font-size:12px;margin:0 0 0 18px;' });
      for (const c of hh.conditions.slice(0, 24)) cl.appendChild(el('li', {}, `${str(c.step, 60)}: ${CODE.test(String(c.code)) ? String(c.code) : 'UNKNOWN'}; first seen ${c.firstSeenUtc ? str(c.firstSeenUtc, 40) : 'unknown'}, last seen ${c.lastSeenUtc ? str(c.lastSeenUtc, 40) : 'unknown'}, recorded ${Number.isInteger(c.count) ? c.count : 0} time(s).`));
      box.appendChild(cl);
    }
    root.appendChild(box);
  }
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-mon-status': '1', style: 'font-size:12px;margin:4px 0;' });
  const row = (id: string, label: string, detail: string, checked: boolean, onToggle: (v: boolean) => void): HTMLElement => {
    const box = el('div', { style: 'margin:8px 0;' });
    const cb = el('input', { type: 'checkbox', id, style: 'margin-right:6px;' }); cb.checked = checked;
    cb.addEventListener('change', () => onToggle(cb.checked));
    const lab = el('label', { for: id, style: 'font-weight:600;font-size:13px;' }, label);
    box.append(cb, lab, el('p', { id: `${id}-d`, style: 'margin:2px 0 0 22px;font-size:12px;' }, detail)); cb.setAttribute('aria-describedby', `${id}-d`);
    return box;
  };
  root.appendChild(row('ft-mon-master', 'Collect from Jira on a schedule', str(data.masterDetail), data.masterEnabled, (v) => h.onChange({ scheduleEnabled: v })));
  const group = el('div', { role: 'group', 'aria-label': 'Optional scheduled features', style: 'margin-left:12px;' });
  for (const f of data.features) { if (!KEY.test(String(f.key))) continue; group.appendChild(row(`ft-mon-${f.key}`, str(f.label, 80), str(f.detail), f.enabled === true, (v) => h.onChange({ features: { [f.key]: v } }))); }
  root.appendChild(group);
  root.appendChild(el('p', { style: 'font-size:12px;margin:6px 0;' }, str(data.essentialNote)));
  const failing = data.steps.filter((s) => s.state === 'FAILING');
  const list = el('div', { 'data-ft-mon-steps': '1', 'aria-live': 'polite' });
  if (failing.length === 0) list.appendChild(el('p', { style: 'font-size:12px;margin:4px 0;' }, 'Background steps: no failures recorded.'));
  else {
    list.appendChild(el('p', { style: 'font-size:12px;margin:4px 0;font-weight:600;' }, `Background steps with a recorded failure: ${failing.length}`));
    const ul = el('ul', { style: 'font-size:12px;margin:0 0 4px 18px;' });
    for (const s of failing) ul.appendChild(el('li', {}, `${str(s.step, 60)} (${s.essential ? 'essential' : 'optional'}): failed ${Number.isInteger(s.failures) ? s.failures : 0} time(s) in a row, code ${CODE.test(String(s.code)) ? String(s.code) : 'UNKNOWN'}; last success ${s.lastSuccessAtUtc ? str(s.lastSuccessAtUtc, 40) : 'never recorded'}. It is retried on the next scheduled run.`));
    list.appendChild(ul);
  }
  root.append(status, list);
  return { root, status };
}
