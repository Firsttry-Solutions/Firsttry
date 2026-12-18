/**
 * Verification policy (R76d): the installation's rule for who must verify a correction. RENDER + one handler: the effective policy, its source (DEFAULT / CUSTOMER version / FALLBACK_STRICTEST with
 * the reason), the mandatory floors and the control-class table all arrive from ft_getVerificationPolicy_v1. The editor offers only what the floors allow: CRITICAL stays human and independent
 * (checked, disabled, with the reason), mandatory control classes cannot be waived (disabled, with the reason). Save sends {expectedVersion, params} to ft_setVerificationPolicy_v1, which re-authorises
 * (administrator, licence, attribution), validates and versions; the panel shows the server's sentence. Nothing here decides authority. Text only, no timer, polite live status.
 */
export interface PolicyParams { humanRequiredPriorities: string[]; independentPriorities: string[]; independentFindingIds: string[]; machineAllowedControlClasses: string[] }
export interface PolicyHandlers { onSave(expectedVersion: number, params: PolicyParams): void }
const KEY = /^[A-Z_]{3,30}$/, FID = /^[A-Za-z0-9_.-]{1,64}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const str = (v: unknown, n = 500): string => (typeof v === 'string' ? v.slice(0, n) : '');
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && KEY.test(x)) : []);
const SOURCE: Readonly<Record<string, string>> = { DEFAULT: 'FirstTry default policy (no customer version saved)', CUSTOMER: 'Your saved policy', FALLBACK_STRICTEST: 'Strictest fallback (the saved policy could not be read, so every priority needs an independent person)' };

export function renderVerificationPolicy(data: unknown, h: PolicyHandlers): { root: HTMLElement; status: HTMLElement } | null {
  const d = data && typeof data === 'object' ? data as Record<string, any> : null;
  const eff = d && d.effective && typeof d.effective === 'object' ? d.effective as Record<string, any> : null;
  if (!d || !eff || !eff.params || typeof eff.source !== 'string' || !(eff.source in SOURCE) || !d.strictestFallback || !Array.isArray(d.classification)) return null;
  const root = el('section', { 'aria-labelledby': 'ft-vp-title', 'data-ft-verification-policy': String(eff.source), style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-vp-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Verification policy'));
  root.appendChild(el('p', { style: 'font-size:13px;margin:2px 0;' }, str(d.summary)));
  root.appendChild(el('p', { 'data-ft-vp-source': String(eff.source), style: 'font-size:12px;margin:2px 0;font-weight:600;' }, `Source: ${SOURCE[eff.source]}${Number.isInteger(eff.version) ? `, version ${eff.version}` : ''}.${eff.fallbackReason ? ` Reason: ${str(eff.fallbackReason, 200)}.` : ''}`));
  root.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, str(d.statement)));
  const priorities = list(d.strictestFallback.humanRequiredPriorities); const p = eff.params as Record<string, unknown>;
  const human = new Set(list(p.humanRequiredPriorities)), indep = new Set(list(p.independentPriorities)), machine = new Set(list(p.machineAllowedControlClasses));
  const form = el('form', { 'aria-label': 'Edit verification policy', style: 'margin:8px 0;' }); form.addEventListener('submit', (e) => e.preventDefault());
  const boxes: Array<{ kind: 'H' | 'I' | 'M'; value: string; cb: HTMLInputElement }> = [];
  const row = (id: string, label: string, checked: boolean, lockedReason: string | null, kind: 'H' | 'I' | 'M', value: string): void => {
    const box = el('div', { style: 'margin:4px 0;' }); const cb = el('input', { type: 'checkbox', id, style: 'margin-right:6px;' }); cb.checked = checked; if (lockedReason) { cb.disabled = true; cb.setAttribute('aria-describedby', `${id}-d`); }
    box.append(cb, el('label', { for: id, style: 'font-size:13px;' }, label)); if (lockedReason) box.appendChild(el('span', { id: `${id}-d`, style: 'font-size:12px;margin-left:8px;' }, lockedReason));
    form.appendChild(box); boxes.push({ kind, value, cb });
  };
  form.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:6px 0 2px 0;' }, 'A person must verify corrections of priority'));
  for (const pr of priorities) row(`ft-vp-h-${pr}`, pr, human.has(pr), pr === 'CRITICAL' ? 'Fixed: CRITICAL always needs a person.' : null, 'H', pr);
  form.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:6px 0 2px 0;' }, 'The person must be independent (not involved in the correction) for priority'));
  for (const pr of priorities) row(`ft-vp-i-${pr}`, pr, indep.has(pr), pr === 'CRITICAL' ? 'Fixed: CRITICAL always needs an independent person.' : null, 'I', pr);
  form.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:6px 0 2px 0;' }, 'A machine observation may verify these control classes'));
  for (const c of d.classification as Array<Record<string, unknown>>) { const cc = String(c && c.controlClass); if (!KEY.test(cc)) continue; const mandatory = c.requirement === 'MANDATORY_INDEPENDENT'; row(`ft-vp-m-${cc}`, cc, machine.has(cc), mandatory ? 'Fixed: this class always needs an independent person.' : null, 'M', cc); }
  form.appendChild(el('label', { for: 'ft-vp-ids', style: 'display:block;font-size:13px;font-weight:600;margin:6px 0 2px 0;' }, 'Finding ids that always need an independent person (comma separated)'));
  const ids = el('input', { type: 'text', id: 'ft-vp-ids', autocomplete: 'off', style: 'width:100%;max-width:420px;' }); ids.value = (Array.isArray(p.independentFindingIds) ? p.independentFindingIds : []).filter((x): x is string => typeof x === 'string' && FID.test(x)).join(', ');
  form.appendChild(ids);
  form.appendChild(el('p', { style: 'font-size:12px;margin:6px 0;' }, 'Saving needs a Jira administrator, an active licence and a person who may be recorded as accountable. Reading is always free. The floors above apply whatever is saved.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-vp-status': '1', style: 'font-size:12px;margin:4px 0;' });
  const save = el('button', { type: 'submit', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;' }, 'Save policy');
  form.appendChild(save);
  form.addEventListener('submit', () => {
    const pick = (k: 'H' | 'I' | 'M'): string[] => boxes.filter((b) => b.kind === k && b.cb.checked).map((b) => b.value);
    const findingIds = ids.value.split(',').map((x) => x.trim()).filter(Boolean);
    if (findingIds.some((x) => !FID.test(x))) { status.textContent = 'A finding id may contain only letters, digits, dot, dash and underscore.'; return; }
    save.disabled = true; status.textContent = 'Saving...';
    h.onSave(Number.isInteger(eff.version) ? eff.version : 0, { humanRequiredPriorities: pick('H'), independentPriorities: pick('I'), independentFindingIds: findingIds, machineAllowedControlClasses: pick('M') });
  });
  root.append(form, status);
  return { root, status };
}
