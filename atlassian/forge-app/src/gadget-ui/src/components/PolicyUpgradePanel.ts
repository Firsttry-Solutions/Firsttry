/**
 * Evaluation-policy update notice (R76c) for administrators: tells an installation that explicitly selected an older evaluation policy version which security checks that version lacks,
 * previews what would change (including a clearly labelled ADVISORY projection from stored evidence), and offers an explicit, two-step confirmation or a decline. RENDER ONLY: whether a
 * notice exists, which rules are missing, what the advisory finds, whether the person may confirm and what a refusal means are all decided by the server (ft_getPolicyUpgradeNotice_v1,
 * ft_getPolicyUpgradePreview_v1, ft_acceptPolicyUpgrade_v1, ft_declinePolicyUpgrade_v1, each re-authorised per call). Text is set as text; no timers or polling; a polite live region
 * announces changes; native buttons; the advisory is a separate, labelled group that is never presented as a formal finding or counted in a formal total.
 */
export interface PolicyUpgradeHandlers {
  onPreview(): void;
  onAccept(expectedSelection: number, offeredPolicyHash: string): void;
  onDecline(expectedSelection: number, offeredPolicyHash: string): void;
}
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const BTN_PRIMARY = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-btn-bg);color:var(--ft-btn-text);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const HEX64 = /^[0-9a-f]{64}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const SEV = /^(CRITICAL|HIGH|MEDIUM|LOW|INFO)$/;
const REASON_TEXT: Readonly<Record<string, string>> = Object.freeze({
  NO_COMMITTED_RUN: 'No collection has been stored yet, so nothing can be projected.',
  NO_COMMITTED_RUN_WITH_DEEP_DATASETS: 'No stored collection holds permission data yet, so nothing can be projected. Run a collection that reads permissions.',
  NO_READABLE_COMMITTED_RUN: 'The stored collection could not be read, so nothing can be projected.',
  RUN_NOT_READABLE: 'The stored collection could not be read, so nothing can be projected.',
  EVIDENCE_UNREADABLE: 'The stored collection could not be read, so nothing can be projected.',
  ADVISORY_SWITCHED_OFF: 'The advisory projection is switched off for this installation.',
});
const short = (h: unknown): string => (typeof h === 'string' && HEX64.test(h) ? `${h.slice(0, 12)}...` : '');

export function renderPolicyUpgradePanel(h: PolicyUpgradeHandlers): { root: HTMLElement; status: HTMLElement; showNotice(data: unknown): void; showPreview(data: unknown): void; showOutcome(text: string): void } {
  const root = el('section', { 'aria-labelledby': 'ft-pu-title', 'data-ft-policy-upgrade': '1', style: 'margin:12px 0;padding:10px 12px;border:1px solid var(--ft-border);border-radius:3px;' });
  root.hidden = true;
  root.appendChild(el('h3', { id: 'ft-pu-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Evaluation policy update'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-pu-status': '1', style: 'font-size:13px;margin:4px 0;' });
  const body = el('div', { 'data-ft-pu-body': '1' }); const advisory = el('div', { 'data-ft-advisory': '1', role: 'group', 'aria-label': 'Advisory projection, not part of your selected policy' }); advisory.hidden = true;
  const confirmBox = el('div', { 'data-ft-pu-confirm': '1', role: 'group', 'aria-label': 'Confirm policy upgrade' }); confirmBox.hidden = true;
  root.append(status, body, advisory, confirmBox);
  let outcomeShown = false;
  let current: { expected: number; offered: string; canConfirm: boolean; selectedLabel: string } | null = null;

  const closeConfirm = () => { confirmBox.hidden = true; confirmBox.replaceChildren(); };
  const openConfirm = () => {
    if (!current) return; const c = current;
    confirmBox.replaceChildren(
      el('p', { style: 'margin:6px 0;font-size:13px;font-weight:600;' }, `Confirm: replace ${c.selectedLabel} with an upgraded version that adds the missing checks.`),
      el('p', { style: 'margin:0 0 6px 0;font-size:12px;' }, 'Your own settings for the checks you already have are kept. The change is recorded against your account, the earlier version and every earlier assessment stay as they are, and the next collection is assessed under the new version.'),
    );
    const yes = el('button', { type: 'button', style: BTN_PRIMARY }, 'Confirm upgrade'); const no = el('button', { type: 'button', style: BTN }, 'Cancel');
    yes.addEventListener('click', () => { yes.disabled = true; no.disabled = true; h.onAccept(c.expected, c.offered); }); no.addEventListener('click', closeConfirm);
    confirmBox.append(yes, no); confirmBox.hidden = false;
  };

  const ruleList = (rules: unknown[]): HTMLElement => {
    const ul = el('ul', { 'data-ft-pu-missing': '1', style: 'margin:4px 0 8px 18px;padding:0;font-size:13px;' });
    for (const r of rules) {
      const o = obj(r); if (!o) continue;
      const li = el('li', { style: 'margin:4px 0;', 'data-rule-id': str(o.ruleId, 80).replace(/[^A-Z0-9_]/g, '') });
      li.appendChild(el('strong', {}, `${str(o.title, 160)}`)); li.appendChild(document.createTextNode(` (${SEV.test(String(o.severity)) ? String(o.severity) : 'severity not rated'}; check ${str(o.ruleId, 80)}). ${str(o.summary, 400)}`));
      ul.appendChild(li);
    }
    return ul;
  };

  const showNotice = (data: unknown): void => {
    const d = obj(data); const sel = obj(d?.selected); const lat = obj(d?.latest);
    const state = d ? d.noticeState : null;
    if (!d || (state !== 'AVAILABLE' && state !== 'DECLINED') || !sel || !lat || !Array.isArray(d.missingRules) || typeof sel.selectionSeq !== 'number' || !HEX64.test(String(lat.contentHash))) { root.hidden = !outcomeShown; body.replaceChildren(); advisory.hidden = true; advisory.replaceChildren(); closeConfirm(); current = null; return; }
    const canConfirm = d.canConfirm === true; const label = `${str(sel.policyId, 64)} version ${Number(sel.version)}`;
    current = { expected: sel.selectionSeq, offered: String(lat.contentHash), canConfirm, selectedLabel: label };
    root.hidden = false; body.replaceChildren(); closeConfirm();
    if (state === 'DECLINED') {
      body.appendChild(el('p', { style: 'margin:4px 0;font-size:13px;' }, `You declined the available evaluation policy update${typeof d.declinedAtUtc === 'string' ? ` on ${str(d.declinedAtUtc, 40)}` : ''}. Your selected policy (${label}) is unchanged and it will be offered again only when a newer FirstTry policy is available.`));
      const again = el('button', { type: 'button', style: BTN }, 'Review the update again'); again.addEventListener('click', () => h.onPreview()); body.appendChild(again);
      return;
    }
    body.appendChild(el('p', { 'data-ft-pu-summary': '1', style: 'margin:4px 0;font-size:13px;' }, str(d.summary, 500)));
    if (d.declineRecordStatus === 'UNREADABLE') body.appendChild(el('p', { 'data-ft-pu-decline-unreadable': '1', role: 'status', style: 'margin:4px 0;font-size:12px;' }, 'An earlier decision on this update is stored but could not be read, so the update is shown again.'));
    body.appendChild(el('p', { style: 'margin:4px 0;font-size:12px;' }, `Your selected policy: ${label} (digest ${short(sel.contentHash)}). Latest FirstTry policy digest ${short(lat.contentHash)}. Security checks your selected version does not include:`));
    body.appendChild(ruleList(d.missingRules));
    const row = el('div', { role: 'group', 'aria-label': 'Policy update actions' });
    const prev = el('button', { type: 'button', style: BTN }, 'Preview what would change'); prev.addEventListener('click', () => h.onPreview());
    const up = el('button', { type: 'button', style: BTN_PRIMARY }, 'Upgrade to the latest policy'); up.disabled = !canConfirm; up.addEventListener('click', openConfirm);
    const dec = el('button', { type: 'button', style: BTN }, 'Keep my selected policy'); dec.addEventListener('click', () => { dec.disabled = true; h.onDecline(sel.selectionSeq as number, String(lat.contentHash)); });
    row.append(prev, up, dec); body.appendChild(row);
    if (!canConfirm) body.appendChild(el('p', { 'data-ft-pu-cannot': '1', style: 'margin:4px 0;font-size:12px;' }, 'Recording which person confirms a policy change is not enabled for this installation, so the upgrade cannot be confirmed here. Nothing has been changed.'));
  };

  const showPreview = (data: unknown): void => {
    const d = obj(data); const adv = obj(d?.advisory);
    if (!adv || typeof adv.label !== 'string') { advisory.hidden = true; advisory.replaceChildren(); return; }
    advisory.replaceChildren(); advisory.hidden = false;
    advisory.appendChild(el('p', { 'data-ft-advisory-label': '1', style: 'margin:6px 0 2px 0;font-size:13px;font-weight:700;' }, str(adv.label, 120)));
    advisory.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, str(adv.statement, 600)));
    const mutated = d && d.mutated === false ? 'This preview changed nothing.' : '';
    if (adv.status !== 'EVALUATED') { advisory.appendChild(el('p', { style: 'margin:2px 0;font-size:12px;' }, `${REASON_TEXT[String(adv.reason)] ?? 'The advisory projection is not available.'} ${mutated}`.trim())); return; }
    const ev = obj(adv.evidence); const total = Number(adv.findingsTotal) || 0;
    advisory.appendChild(el('p', { 'data-ft-advisory-count': '1', style: 'margin:2px 0;font-size:13px;' }, `${total} advisory finding(s) projected from the stored collection${ev ? ` of ${str(ev.collectedAtUtc, 40)}` : ''}; they are not counted in any formal total. ${mutated}`.trim()));
    const ul = el('ul', { style: 'margin:4px 0 4px 18px;padding:0;font-size:13px;' });
    for (const f of Array.isArray(adv.findings) ? adv.findings : []) {
      const o = obj(f); if (!o) continue;
      ul.appendChild(el('li', { style: 'margin:3px 0;' }, `ADVISORY ${SEV.test(String(o.severity)) ? String(o.severity) : ''}: ${str(o.title, 160)} - project ${str(o.keyLabel ?? o.projectId, 60)}`));
    }
    advisory.appendChild(ul);
    if (adv.findingsTruncated === true) advisory.appendChild(el('p', { style: 'margin:2px 0;font-size:12px;' }, 'More advisory findings exist than are listed here.'));
  };

  const showOutcome = (text: string): void => { outcomeShown = true; root.hidden = false; status.textContent = text; };
  return { root, status, showNotice, showPreview, showOutcome };
}
