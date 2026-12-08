// @vitest-environment jsdom
/** R72 gadget section: render-only, text never markup, server decides actions, accessible controls, and the section is wired into the existing reviews area through registered keys only. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderRemediationSection } from '../../../../src/gadget-ui/src/components/RemediationSection';
import { buildRemediationDisplay, type FindingTaskView } from '../../../../src/domain/enterprise/remediationDiscovery';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';

const ITEM = `rvw_${'1'.repeat(32)}`;
const base: FindingTaskView = { reviewItemId: ITEM, findingId: 'F', state: 'NO_LINK', confidence: 'AMBIGUOUS', requiresHumanConfirmation: true, task: null, candidates: [], hiddenTaskMayExist: false, reopenSignal: false, recurrenceOfIssueKey: null, reasons: ['MULTIPLE_PLAUSIBLE_MATCHES'], searchComplete: true, version: 0, linkSource: null, linkSignals: [] };
const cand = (id: string, key: string, summary: string) => ({ issueId: id, issueKey: key, summary, statusCategory: 'TODO', resolved: false, confidence: 'AMBIGUOUS' as const, reasons: ['RESOURCE_TERM'], score: 4, evidenceHashMatches: null });
const handlers = () => ({ onFind: vi.fn(), onRefresh: vi.fn(), onConfirm: vi.fn(), onReject: vi.fn() });
beforeEach(() => { document.body.innerHTML = ''; });

describe('RemediationSection', () => {
  it('has a labelled region, a labelled input, native buttons and a polite status line; submitting a malformed id calls nothing', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    expect(s.root.getAttribute('aria-labelledby')).toBe('ft-rem-title'); expect(s.root.querySelector('h3')!.textContent).toBe('Existing corrective tasks');
    const input = s.root.querySelector('input')!; expect(s.root.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    expect(s.status.getAttribute('role')).toBe('status'); expect(s.status.getAttribute('aria-live')).toBe('polite');
    input.value = 'not an id'; s.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); expect(h.onFind).not.toHaveBeenCalled(); expect(s.status.textContent).toMatch(/review item id/i);
    input.value = ITEM; s.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); expect(h.onFind).toHaveBeenCalledWith(ITEM);
    expect([...s.root.querySelectorAll('button')].every((b) => b.getAttribute('type') !== null)).toBe(true);
  });
  it('draws the server display through the existing review panel and one Confirm button per suggested task; clicking confirms exactly that issue id', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    const data = { ...base, candidates: [cand('11', 'SEC-11', 'Remove group A'), cand('12', 'SEC-12', 'Remove group B')] };
    s.show({ ...data, display: buildRemediationDisplay(data) }, ITEM);
    expect(s.root.querySelector('[data-ft-review="remediation"]')).not.toBeNull();
    const confirms = [...s.root.querySelectorAll('button')].filter((b) => /^Confirm /.test(b.textContent ?? ''));
    expect(confirms.map((b) => b.textContent)).toEqual(['Confirm SEC-11 as the corrective task', 'Confirm SEC-12 as the corrective task']);
    confirms[1].click(); expect(h.onConfirm).toHaveBeenCalledWith(ITEM, '12'); expect(s.root.textContent).toMatch(/Not linked: a person must confirm it/);
  });
  it('task text from Jira is set as text, never parsed as markup', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root);
    const evil = '<img src=x onerror=alert(1)><script>window.__pwned=1</script>';
    const data = { ...base, candidates: [cand('11', 'SEC-11', evil)] };
    s.show({ ...data, display: buildRemediationDisplay(data) }, ITEM);
    expect(s.root.querySelector('img')).toBeNull(); expect(s.root.querySelector('script')).toBeNull(); expect(s.root.textContent).toContain(evil); expect((window as any).__pwned).toBeUndefined();
  });
  it('a hidden task shows only the hidden sentence; the section offers no action and no identity', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root);
    const data = { ...base, state: 'TASK_NOT_VISIBLE' as const, hiddenTaskMayExist: true, confidence: 'NONE' as const, requiresHumanConfirmation: false };
    s.show({ ...data, display: buildRemediationDisplay(data) }, ITEM);
    expect(s.root.textContent).toMatch(/A corrective task may exist that you cannot see/); expect([...s.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Find existing corrective tasks']);
  });
  it('an automatic link offers reject and a fresh-evidence check; a malformed display or malformed candidate renders nothing invented', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    const data = { ...base, state: 'TASK_OPEN' as const, confidence: 'STRONG_AUTHORISED' as const, requiresHumanConfirmation: false, task: { issueKey: 'SEC-1', summary: 'Remove group', statusCategory: 'TODO', resolved: false }, linkSource: 'AUTO_STRONG' as const, linkSignals: ['RESOURCE_TERM', 'PROJECT_KEY_MENTION'], candidates: [] };
    s.show({ ...data, display: buildRemediationDisplay(data) }, ITEM);
    const labels = [...s.root.querySelectorAll('button')].map((b) => b.textContent); expect(labels).toEqual(expect.arrayContaining(['This is not the corrective task', 'Check progress with fresh evidence']));
    expect(s.root.textContent).toMatch(/Linked automatically on a strong match/); [...s.root.querySelectorAll('button')].find((b) => /not the corrective/.test(b.textContent!))!.click(); expect(h.onReject).toHaveBeenCalledWith(ITEM);
    s.show({ display: { id: 'remediation' } }, ITEM); expect(s.root.querySelector('[data-ft-review]')).toBeNull(); expect(s.status.textContent).toMatch(/could not be shown/);
    s.show({ display: buildRemediationDisplay(base), candidates: [{ issueId: "1'; x", issueKey: 'K' }, { nope: 1 }] }, ITEM); expect([...s.root.querySelectorAll('button')].filter((b) => /^Confirm/.test(b.textContent ?? ''))).toHaveLength(0);
  });
  it('wired into the existing reviews area through the four registered keys; the component holds no permission or matching logic', () => {
    const ui = readFileSync('src/gadget-ui/src/main.ts', 'utf8'); const comp = readFileSync('src/gadget-ui/src/components/RemediationSection.ts', 'utf8');
    const keys = Object.keys(ENTERPRISE_MODULES.find((m) => m.name === 'remediation')!.resolvers).sort();
    expect(keys).toEqual(['ft_remConfirmLink_v1', 'ft_remDiscover_v1', 'ft_remRefresh_v1', 'ft_remRejectLink_v1']);
    for (const k of keys) expect(ui.includes(`'${k}'`), k).toBe(true);
    expect(ui).toContain("import { renderRemediationSection } from './components/RemediationSection';");
    expect(comp).not.toMatch(/isAdmin|licen|invoke\(|fetch\(|innerHTML|\.score\s*[<>=]/);
  });
});
