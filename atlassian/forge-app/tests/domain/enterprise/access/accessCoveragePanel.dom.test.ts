// @vitest-environment jsdom
/**
 * R77 XP07 / F03 / F06 / G17: the effective-access coverage panel is render + call only. Every state is a WORD, nothing is requested until asked, READY is shown only when the server says every layer was evaluated
 * (any other or malformed answer is PARTIAL or ERROR, never READY), and unreadable / not collected / not read data is never shown as "no access".
 */
import { describe, it, expect, vi } from 'vitest';
import { mountAccessCoveragePanel } from '../../../../src/gadget-ui/src/governance/accessCoveragePanel';
import { mountGovernanceAdmin } from '../../../../src/gadget-ui/src/governance/index';
import { coverageOf, type RunCoverage } from '../../../../src/domain/enterprise/access/accessCoverage';
import { accessCoverageDisplay } from '../../../../src/domain/enterprise/access/display';

const flush = () => new Promise((x) => setTimeout(x, 0));
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const mount = (invoke: any, deps: any = {}) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountAccessCoveragePanel(host, invoke, deps); return host; };
const state = (h: ParentNode) => q(h, '[data-ft-cov-result]').getAttribute('data-ft-state');
const show = async (h: ParentNode) => { q<HTMLButtonElement>(h, '[data-ft-cov-run]').click(); await flush(); await flush(); };
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined;
const DS = { projects: 'COMPLETE', permissionSchemes: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE' };
const rc = (id: string, at: string, over: Partial<RunCoverage> = {}): RunCoverage => ({ runId: id.repeat(20), collectedAtUtc: at, readable: true, grantsStatus: 'EVALUATED', projectsEvaluated: 4, projectsNotEvaluated: 0, datasets: DS, ...over });
const answer = (runs: RunCoverage[]) => { const c = coverageOf({ deepRuns: runs, nonDeepRuns: 0, historyTruncated: false, groupMemberCounts: null, retentionDays: 90 }); return { ok: true, data: { ...c, display: accessCoverageDisplay(c) } }; };

describe('access coverage panel: structure, accessibility, honest copy', () => {
  it('is a labelled section with a heading, requests nothing on mount, has only type=button buttons, and states what it is not', () => {
    const invoke = vi.fn(); const h = mount(invoke);
    expect(q(h, 'section').getAttribute('aria-labelledby')).toBe('ft-cov-title'); expect(q(h, '#ft-cov-title').tagName).toBe('H3'); expect(state(h)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of h.querySelectorAll('button')) expect(b.type).toBe('button');
    const t = h.textContent ?? '';
    expect(t).toMatch(/none of them means that nobody has access/); expect(t).toMatch(/not a certification/); expect(t).toMatch(/nothing in Jira is changed/); expect(t).toMatch(/nested groups, issue-level security, app permissions and the access of one person are not read/);
    expect(t).not.toMatch(/\b(compliant|certified|guaranteed?|verified provenance)\b/i);
    expect(q(h, '[data-ft-cov-status]').getAttribute('role')).toBe('status'); expect(q(h, '[data-ft-cov-result]').getAttribute('aria-live')).toBe('polite');
  });
  it('is mounted by the governance shell in its own host and does not call anything by itself', () => {
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const keys: string[] = [];
    mountGovernanceAdmin(host, async (k) => { keys.push(k); return { ok: false, code: 'X' }; });
    expect(host.querySelector('#ft-access-coverage-mount [data-ft-access-coverage-panel], [data-ft-access-coverage-panel]')).not.toBeNull(); expect(keys).not.toContain('ft_getAccessCoverage_v1');
  });
});

describe('access coverage panel: states', () => {
  it('LOADING first, then PARTIAL for the usual answer; the call is exactly the read key with an empty payload; every row has a state word', async () => {
    let release: (v: unknown) => void = () => undefined; const invoke = vi.fn(() => new Promise((r) => { release = r; })); const h = mount(invoke);
    q<HTMLButtonElement>(h, '[data-ft-cov-run]').click(); expect(state(h)).toBe('LOADING'); expect(invoke).toHaveBeenCalledWith('ft_getAccessCoverage_v1', {});
    release(answer([rc('a', '2026-12-01T00:00:00.000Z')])); await flush(); await flush();
    expect(state(h)).toBe('PARTIAL'); expect(h.querySelector('[data-ft-review="accesscoverage"]')).not.toBeNull(); expect(h.textContent).toMatch(/Nested groups: not read/); expect(q(h, '[data-ft-cov-status]').textContent).toMatch(/not fully known/);
    for (const li of h.querySelectorAll('[data-ft-review="accesscoverage"] li')) expect(li.getAttribute('data-ft-state')).toMatch(/^(OBSERVED|ATTENTION|UNKNOWN|NOT_AVAILABLE|PARTIAL|NOT_PERMITTED)$/);
    expect(btn(h, 'Download coverage document (JSON)')).toBeDefined(); expect(btn(h, 'Refresh')).toBeDefined();
  });
  it('NEGATIVE CONTROL: READY needs overall COMPLETE and fullCoverage true; COMPLETE without fullCoverage, a missing flag, or a PARTIAL answer is never READY', async () => {
    const base: any = answer([rc('a', '2026-12-01T00:00:00.000Z')]);
    for (const patch of [{}, { overall: 'COMPLETE' }, { overall: 'COMPLETE', fullCoverage: false }, { fullCoverage: true }, { overall: 'PARTIAL', fullCoverage: true }]) {
      const h = mount(vi.fn(async () => ({ ok: true, data: { ...base.data, ...patch } }))); await show(h); expect(state(h), JSON.stringify(patch)).toBe('PARTIAL');
    }
    const h = mount(vi.fn(async () => ({ ok: true, data: { ...base.data, overall: 'COMPLETE', fullCoverage: true } }))); await show(h); expect(state(h)).toBe('READY');
  });
  it('NOT_AVAILABLE is its own state, says it is not "no access", and offers no download', async () => {
    const h = mount(vi.fn(async () => answer([]))); await show(h);
    expect(state(h)).toBe('NOT_AVAILABLE'); expect(q(h, '[data-ft-cov-status]').textContent).toMatch(/nothing here says that nobody has access/); expect(h.querySelector('[data-ft-cov-export]')).toBeNull(); expect(h.textContent).toMatch(/Permission scheme grants per project: not collected/);
  });
  it('unreadable collections and partial grants are shown as such, never as no access', async () => {
    const h = mount(vi.fn(async () => answer([rc('b', '2026-12-05T00:00:00.000Z', { readable: false, grantsStatus: null, datasets: {} }), rc('a', '2026-12-01T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 2 })]))); await show(h);
    const t = h.textContent ?? ''; expect(state(h)).toBe('PARTIAL'); expect(t).toMatch(/partly read/); expect(t).toMatch(/Not comparable: /); expect(t).toMatch(/not a statement that nothing changed/); expect(t).toMatch(/2 project\(s\) were NOT evaluated/); expect(q(h, "[data-ft-review]").textContent).not.toMatch(/nobody has access|has no access|all clear/i);
  });
  it('LICENCE, UNAUTHORISED and ERROR (thrown, transient, malformed, wrong status) are distinct words; only ERROR offers a retry', async () => {
    const h1 = mount(vi.fn(async () => ({ ok: false, code: 'LICENSE_REQUIRED' }))); await show(h1); expect(state(h1)).toBe('LICENCE'); expect(h1.textContent).toMatch(/Subscription needed/); expect(btn(h1, 'Try again')).toBeUndefined();
    const h2 = mount(vi.fn(async () => ({ ok: false, code: 'AUTH_DENIED', reasons: ['NOT_ADMINISTRATOR'] }))); await show(h2); expect(state(h2)).toBe('UNAUTHORISED'); expect(h2.textContent).toMatch(/Jira administrator permission is required/); expect(btn(h2, 'Try again')).toBeUndefined();
    let n = 0; const h3 = mount(vi.fn(async () => { n++; if (n === 1) throw new Error('x'); if (n === 2) return { ok: false, status: 'ERROR', retryable: true }; if (n === 3) return { ok: true, data: { status: 'OK', display: null } }; return { ok: true, data: { status: 'WEIRD', display: answer([]).data.display } }; }));
    await show(h3); expect(state(h3)).toBe('ERROR'); for (let i = 0; i < 3; i++) { btn(h3, 'Try again')!.click(); await flush(); await flush(); expect(state(h3)).toBe('ERROR'); }
  });
});

describe('access coverage panel: download', () => {
  it('asks only for view COVERAGE, hands the hash-bound document to the download hook and says what it is not', async () => {
    const saved: any[] = []; const calls: any[] = [];
    const h = mount(vi.fn(async (k: string, p: any) => { calls.push([k, p]); if (k === 'ft_exportAccessIntelligence_v1') return { ok: true, data: { document: { schema: 'ft.access-intelligence-export@1', contentHash: 'c'.repeat(64) }, filename: 'firsttry-access-coverage-abc123abc123' } }; return answer([rc('a', '2026-12-01T00:00:00.000Z')]); }), { download: (n: string, t: string, ty: string) => saved.push([n, t, ty]) });
    await show(h); btn(h, 'Download coverage document (JSON)')!.click(); await flush(); await flush();
    expect(calls.at(-1)).toEqual(['ft_exportAccessIntelligence_v1', { view: 'COVERAGE' }]); expect(saved).toHaveLength(1); expect(saved[0][0]).toBe('firsttry-access-coverage-abc123abc123.json'); expect(saved[0][2]).toBe('application/json');
    expect(q(h, '[data-ft-cov-status]').textContent).toMatch(/not a certification or a backup/);
  });
  it('a refused or throwing export says so and downloads nothing', async () => {
    const saved: any[] = []; let mode = 0;
    const h = mount(vi.fn(async (k: string) => { if (k !== 'ft_exportAccessIntelligence_v1') return answer([rc('a', '2026-12-01T00:00:00.000Z')]); if (mode++ === 0) return { ok: false, code: 'NOTHING_TO_EXPORT' }; throw new Error('x'); }), { download: (...a: any[]) => saved.push(a) });
    await show(h); btn(h, 'Download coverage document (JSON)')!.click(); await flush(); await flush(); expect(q(h, '[data-ft-cov-status]').textContent).toMatch(/nothing to export/);
    btn(h, 'Download coverage document (JSON)')!.click(); await flush(); await flush(); expect(q(h, '[data-ft-cov-status]').textContent).toMatch(/could not be prepared/); expect(saved).toHaveLength(0);
  });
});

describe('access coverage panel: bounded history window (EFFCOV-HIST)', () => {
  it('shows what a window analysed, offers older collections only when the server names a next offset, and asks with exactly {offset}; no control otherwise', async () => {
    const base: any = answer([rc('a', '2026-12-01T00:00:00.000Z')]);
    const win = { offset: 0, analysed: 12, totalDeepRuns: 30, remaining: 18, nextOffset: 12, listingTruncated: false, statement: 'This window analysed 12 of 30 stored deep collection(s).' };
    const invoke = vi.fn(async (_k: string, p: any) => ({ ok: true, data: { ...base.data, historyWindow: p.offset ? { ...win, offset: 12, remaining: 6, nextOffset: null } : win } }));
    const h = mount(invoke); await show(h);
    expect(q(h, '[data-ft-cov-window]').textContent).toMatch(/analysed 12 of 30/); expect(h.querySelector('[data-ft-cov-newest]')).toBeNull();
    q<HTMLButtonElement>(h, '[data-ft-cov-older]').click(); await flush(); await flush(); expect(invoke).toHaveBeenLastCalledWith('ft_getAccessCoverage_v1', { offset: 12 });
    expect(h.querySelector('[data-ft-cov-older]')).toBeNull(); expect(q(h, '[data-ft-cov-newest]')).toBeDefined();
    q<HTMLButtonElement>(h, '[data-ft-cov-newest]').click(); await flush(); await flush(); expect(invoke).toHaveBeenLastCalledWith('ft_getAccessCoverage_v1', {});
    const h2 = mount(vi.fn(async () => answer([rc('a', '2026-12-01T00:00:00.000Z')]))); await show(h2); expect(h2.querySelector('[data-ft-cov-older]')).toBeNull(); expect(h2.querySelector('[data-ft-cov-window]')).toBeNull();
  });
});
