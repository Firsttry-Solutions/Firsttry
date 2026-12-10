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
const handlers = () => ({ onLoad: vi.fn(), onFind: vi.fn(), onRefresh: vi.fn(), onConfirm: vi.fn(), onReject: vi.fn() });
beforeEach(() => { document.body.innerHTML = ''; });

describe('RemediationSection', () => {
  it('has a labelled region, a polite status line and NO review item id input; rows load on their own and pagination is a native button', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    expect(s.root.getAttribute('aria-labelledby')).toBe('ft-rem-title'); expect(s.root.querySelector('h3')!.textContent).toBe('Existing corrective tasks');
    expect(s.root.querySelector('input')).toBeNull(); expect(s.root.querySelector('form')).toBeNull();
    expect(s.status.getAttribute('role')).toBe('status'); expect(s.status.getAttribute('aria-live')).toBe('polite');
    const row = (n: string, checked: string, extra: object = {}) => { const v = { ...base, reviewItemId: `rvw_${n.repeat(32)}` }; return { ...v, display: buildRemediationDisplay(v), severity: 'HIGH', projectId: '10001', checked, suggestionCount: 2, decisionNeeded: 'CONFIRM_TASK', evidenceRef: { snapshotId: '100', collectedAtUtc: 'T', contentHash: 'h' }, ...extra }; };
    s.showList({ rows: [row('1', 'SUGGESTIONS'), row('2', 'FULL')], nextCursor: '2', total: 4 }, false);
    expect(s.root.querySelectorAll('[data-item]')).toHaveLength(2); expect(s.root.textContent).toMatch(/2 possible task\(s\) found/); expect(s.root.textContent).toMatch(/A person should confirm/);
    const check = [...s.root.querySelectorAll('button')].filter((b) => b.textContent === 'Check this finding'); expect(check).toHaveLength(1);
    check[0].click(); expect(h.onFind).toHaveBeenCalledWith(`rvw_${'1'.repeat(32)}`);
    [...s.root.querySelectorAll('button')].find((b) => b.textContent === 'Show more findings')!.click(); expect(h.onLoad).toHaveBeenCalledWith('2');
    s.showList({ rows: [row('3', 'LINKED'), { ...row('1', 'FULL') }], nextCursor: null, total: 4 }, true);   // append: a duplicate row is never drawn twice
    expect(s.root.querySelectorAll('[data-item]')).toHaveLength(3); expect(s.root.textContent).not.toMatch(/Show more findings/);
    s.showList({ rows: [], nextCursor: null, total: 0 }, false); expect(s.status.textContent).toMatch(/No findings/);
    s.showList({ nope: 1 }, false); expect(s.status.textContent).toMatch(/could not be listed/);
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
    expect(s.root.textContent).toMatch(/A corrective task may exist that you cannot see/); expect([...s.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([]);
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
  it('R75: rows are drawn under the SERVER-supplied sections in the server order, appended across pages, with the list coverage sentence and per-finding coverage limits; sentences are text, never markup', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root);
    const sections = [{ id: 'HUMAN_DECISION_NEEDED', heading: 'Needs your decision', detail: 'A person must choose.' }, { id: 'ACTIONABLE_DEFICIENCY', heading: 'Needs corrective work', detail: 'Start corrective work.' }, { id: 'INSUFFICIENT_EVIDENCE', heading: '<b>Not enough evidence</b>', detail: 'No decision is needed from you.' }];
    const row = (n: string, section: string, extra: object = {}) => { const v = { ...base, reviewItemId: `rvw_${n.repeat(32)}` }; return { ...v, display: buildRemediationDisplay(v), severity: 'HIGH', projectId: '10001', checked: 'FULL', suggestionCount: 0, decisionNeeded: null, evidenceRef: { snapshotId: '1', contentHash: 'h', collectedAtUtc: 'x' }, section, coverageNotes: [], ...extra }; };
    s.showList({ rows: [row('1', 'INSUFFICIENT_EVIDENCE', { coverageNotes: ['The evidence comes from an older collection format.'] }), row('2', 'HUMAN_DECISION_NEEDED')], sections, coverageNote: '2 of 2 findings in this campaign are listed.', nextCursor: 'abc' }, false);
    const heads = [...s.root.querySelectorAll('[data-section] > h4')].map((h) => h.textContent); expect(heads).toEqual(['Needs your decision', '<b>Not enough evidence</b>']); expect(s.root.querySelector('b')).toBeNull();
    expect(s.root.querySelector('[data-ft-coverage]')!.textContent).toBe('2 of 2 findings in this campaign are listed.'); expect(s.root.textContent).toMatch(/Coverage limit: The evidence comes from an older collection format\./);
    expect(s.root.querySelector('[data-section="INSUFFICIENT_EVIDENCE"] [data-item]')).not.toBeNull(); expect(s.root.querySelector('[data-section="HUMAN_DECISION_NEEDED"]')!.getAttribute('aria-labelledby')).toBeTruthy();
    s.showList({ rows: [row('3', 'ACTIONABLE_DEFICIENCY'), row('4', 'HUMAN_DECISION_NEEDED')], sections, coverageNote: 'x', nextCursor: null }, true);   // append: a missing section is inserted in the server order; an existing one grows
    expect([...s.root.querySelectorAll('[data-section]')].map((x) => x.getAttribute('data-section'))).toEqual(['HUMAN_DECISION_NEEDED', 'ACTIONABLE_DEFICIENCY', 'INSUFFICIENT_EVIDENCE']);
    expect(s.root.querySelectorAll('[data-section="HUMAN_DECISION_NEEDED"] [data-item]')).toHaveLength(2);
    s.showList({ rows: [row('5', 'not a section')], sections, nextCursor: null }, true); expect(s.root.querySelector('[data-section="UNSORTED"] > h4')!.textContent).toBe('Findings'); expect(s.root.querySelectorAll('[data-item]')).toHaveLength(5);   // never dropped
    expect(s.status.getAttribute('aria-live')).toBe('polite');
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
