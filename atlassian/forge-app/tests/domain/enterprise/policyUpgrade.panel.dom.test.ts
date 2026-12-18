// @vitest-environment jsdom
/** R76c gadget: the evaluation-policy update notice, render-only: hidden when there is nothing to say, exact missing rules, two-step confirmation, labelled advisory, polite live region, no timers, text never parsed as markup. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderPolicyUpgradePanel } from '../../../src/gadget-ui/src/components/PolicyUpgradePanel';

const H = (c: string) => c.repeat(64);
const notice = (over: Record<string, unknown> = {}) => ({
  classification: 'EXPLICIT', noticeState: 'AVAILABLE', canConfirm: true, summary: 'Your selected evaluation policy version lacks 1 security check(s) of the latest FirstTry policy, including 1 rated CRITICAL. Nothing changes until you confirm an upgrade.',
  selected: { source: 'AUTHORED', policyId: 'cust', version: 1, contentHash: H('a'), selectionSeq: 1, selectionHash: H('b'), fallbackReason: null }, latest: { policyId: 'firsttry-default-risk', version: 1, contentHash: H('c') },
  missingRules: [{ ruleId: 'OPEN_PROJECT_ADMINISTRATION', ruleVersion: 1, severity: 'CRITICAL', title: 'Project any user can administer', summary: 'Flags projects where the Administer Projects permission is held by "Anyone".', indicative: false }], ...over,
});
const handlers = () => ({ onPreview: vi.fn(), onAccept: vi.fn(), onDecline: vi.fn() });
beforeEach(() => { document.body.innerHTML = ''; });
const mount = (h = handlers()) => { const p = renderPolicyUpgradePanel(h); document.body.appendChild(p.root); return { p, h }; };

describe('PolicyUpgradePanel', () => {
  it('is hidden until the server says a notice exists; hidden again for NONE or a malformed payload', () => {
    const { p } = mount(); expect(p.root.hidden).toBe(true);
    p.showNotice(notice({ noticeState: 'NONE' })); expect(p.root.hidden).toBe(true);
    p.showNotice('nope'); expect(p.root.hidden).toBe(true); p.showNotice(notice({ latest: { contentHash: 'bad' } })); expect(p.root.hidden).toBe(true);
    p.showNotice(notice()); expect(p.root.hidden).toBe(false); p.showNotice(notice({ noticeState: 'NONE' })); expect(p.root.hidden).toBe(true);
  });
  it('names exactly the missing check (title, severity, id, plain-language summary), both digests, in a labelled region with a polite live status', () => {
    const { p } = mount(); p.showNotice(notice());
    expect(p.root.getAttribute('aria-labelledby')).toBe('ft-pu-title'); expect(p.root.querySelector('h3')!.textContent).toBe('Evaluation policy update');
    expect(p.status.getAttribute('aria-live')).toBe('polite'); expect(p.status.getAttribute('role')).toBe('status');
    const li = p.root.querySelectorAll('[data-ft-pu-missing] li'); expect(li).toHaveLength(1);
    expect(li[0].textContent).toMatch(/Project any user can administer.*CRITICAL.*OPEN_PROJECT_ADMINISTRATION.*Administer Projects/);
    expect(p.root.querySelector('[data-ft-pu-summary]')!.textContent).toMatch(/lacks 1 security check/); expect(p.root.textContent).toContain('cust version 1'); expect(p.root.textContent).toContain(H('a').slice(0, 12)); expect(p.root.textContent).toContain(H('c').slice(0, 12));
  });
  it('upgrade is a two-step confirmation wired to the exact selection sequence and offered digest; cancel does nothing; decline and preview are wired', () => {
    const { p, h } = mount(); p.showNotice(notice());
    const btn = (t: string) => [...p.root.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
    btn('Upgrade to the latest policy').click(); expect(h.onAccept).not.toHaveBeenCalled();
    expect(p.root.querySelector('[data-ft-pu-confirm]')!.hasAttribute('hidden')).toBe(false); expect(p.root.querySelector('[data-ft-pu-confirm]')!.textContent).toMatch(/recorded against your account.*earlier assessment/s);
    btn('Cancel').click(); expect(p.root.querySelector('[data-ft-pu-confirm]')!.hasAttribute('hidden')).toBe(true); expect(h.onAccept).not.toHaveBeenCalled();
    btn('Upgrade to the latest policy').click(); const yes = btn('Confirm upgrade'); yes.click(); expect(h.onAccept).toHaveBeenCalledWith(1, H('c')); expect(h.onAccept).toHaveBeenCalledTimes(1); expect(yes.disabled).toBe(true);
    btn('Keep my selected policy').click(); expect(h.onDecline).toHaveBeenCalledWith(1, H('c'));
    btn('Preview what would change').click(); expect(h.onPreview).toHaveBeenCalledTimes(1);
  });
  it('when the server says the person cannot be recorded, the upgrade button is disabled and the reason is shown; nothing can be confirmed', () => {
    const { p, h } = mount(); p.showNotice(notice({ canConfirm: false }));
    const up = [...p.root.querySelectorAll('button')].find((b) => b.textContent === 'Upgrade to the latest policy') as HTMLButtonElement;
    expect(up.disabled).toBe(true); up.click(); expect(p.root.querySelector('[data-ft-pu-confirm]')!.hasAttribute('hidden')).toBe(true); expect(h.onAccept).not.toHaveBeenCalled();
    expect(p.root.querySelector('[data-ft-pu-cannot]')!.textContent).toMatch(/not enabled for this installation.*Nothing has been changed/);
  });
  it('a declined offer shows a quiet note (no upgrade button, no nagging) and a way to review again', () => {
    const { p, h } = mount(); p.showNotice(notice({ noticeState: 'DECLINED', declinedAtUtc: '2026-12-08T10:00:00.000Z' }));
    expect(p.root.textContent).toMatch(/You declined.*unchanged.*only when a newer FirstTry policy is available/); expect([...p.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Review the update again']);
    p.root.querySelector('button')!.click(); expect(h.onPreview).toHaveBeenCalled();
  });
  it('the advisory is a separate, labelled group: label first, statement, count "not counted in any formal total", findings prefixed ADVISORY; unavailable evidence is explained; nothing parsed as markup', () => {
    const { p } = mount(); p.showNotice(notice());
    const adv = (over: object = {}) => ({ mutated: false, advisory: { label: 'ADVISORY: not part of your selected policy version', statement: 'This advisory evaluates the rules your selected policy version does not include against evidence FirstTry has already collected.', status: 'EVALUATED', findingsTotal: 1, findings: [{ ruleId: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL', title: 'Project any user can administer', projectId: '200', keyLabel: 'AA', detail: [] }], evidence: { collectedAtUtc: '2026-12-06T10:00:00.000Z' }, ...over } });
    p.showPreview(adv()); const g = p.root.querySelector('[data-ft-advisory]') as HTMLElement;
    expect(g.hidden).toBe(false); expect(g.getAttribute('role')).toBe('group'); expect(g.querySelector('[data-ft-advisory-label]')!.textContent).toBe('ADVISORY: not part of your selected policy version');
    expect(g.querySelector('[data-ft-advisory-count]')!.textContent).toMatch(/1 advisory finding\(s\).*not counted in any formal total.*changed nothing/); expect(g.querySelector('li')!.textContent).toBe('ADVISORY CRITICAL: Project any user can administer - project AA');
    expect(g.contains(p.root.querySelector('[data-ft-pu-missing]'))).toBe(false);   // never mixed into the rule list
    p.showPreview(adv({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS', findings: [] })); expect(g.textContent).toMatch(/Run a collection that reads permissions/);
    const evil = '<img src=x onerror=alert(1)>'; p.showPreview(adv({ findings: [{ severity: 'CRITICAL', title: evil, keyLabel: evil }] })); expect(g.querySelector('img')).toBeNull(); expect(g.textContent).toContain(evil);
    p.showNotice(notice({ missingRules: [{ ruleId: 'X', title: evil, severity: 'CRITICAL', summary: evil }] })); expect(p.root.querySelector('img')).toBeNull();
    p.showPreview(null); expect(g.hidden).toBe(true);
  });
  it('an outcome stays visible after the notice disappears (the upgrade succeeded)', () => {
    const { p } = mount(); p.showNotice(notice()); p.showOutcome('Evaluation policy upgraded to version 2.'); p.showNotice(notice({ noticeState: 'NONE' }));
    expect(p.root.hidden).toBe(false); expect(p.status.textContent).toBe('Evaluation policy upgraded to version 2.'); expect(p.root.querySelector('[data-ft-pu-body]')!.children).toHaveLength(0);
  });
  it('no timers or polling in the panel; the wiring uses only the four registered keys and the panel is mounted for administrators in the existing enterprise mount', () => {
    const src = readFileSync('src/gadget-ui/src/components/PolicyUpgradePanel.ts', 'utf8'); expect(src).not.toMatch(/setInterval|setTimeout|requestAnimationFrame|innerHTML|localStorage/);
    const main = readFileSync('src/gadget-ui/src/main.ts', 'utf8');
    for (const k of ['ft_getPolicyUpgradeNotice_v1', 'ft_getPolicyUpgradePreview_v1', 'ft_acceptPolicyUpgrade_v1', 'ft_declinePolicyUpgrade_v1']) expect(main).toContain(`'${k}'`);
    expect(main).toMatch(/_ftEclMount\.insertBefore\(_pu\.root, _rvHost\)/);
  });
});
