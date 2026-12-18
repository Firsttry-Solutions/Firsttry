// @vitest-environment jsdom
/** R77 WS2 CFG-CMP: the comparison panel is render + call only. Every state is reachable and distinct; nothing is requested until asked; server text stays text; NOT_COMPARABLE is never shown as "no change". */
import { describe, it, expect, vi } from 'vitest';
import { mountConfigComparisonPanel } from '../../../../src/gadget-ui/src/governance/configComparisonPanel';
import { compareExtendedCaptures, comparisonDisplay, comparisonFreshness, type Capture } from '../../../../src/domain/enterprise/inventory/extendedComparison';
import { evaluateConfigHealthRules, healthRulesDisplay } from '../../../../src/domain/enterprise/inventory/configHealthRules';

const NOW = Date.parse('2026-12-10T00:00:00.000Z');
const cap = (items: unknown[], state: Capture['state'] = 'COMPLETE', at = '2026-12-09T00:00:00.000Z'): Capture => ({ collectedAtUtc: at, state, reason: null, items });
const w = (i: string, n: string) => ({ i, n, a: 1, b: 1, c: null });
/** A real server-shaped answer built with the production domain functions (no hand-made display). */
function answer(caps: Parameters<typeof compareExtendedCaptures>[0], only: Parameters<typeof compareExtendedCaptures>[1], now = NOW) {
  const comparison = compareExtendedCaptures(caps, only); const freshness = comparisonFreshness(comparison, now);
  const current: any = {}; for (const [k, v] of Object.entries(caps)) current[k] = v!.after;
  const healthRules = evaluateConfigHealthRules({ current, comparison });
  return { ok: true, data: { status: comparison.status, comparison, freshness, healthRules, display: comparisonDisplay(comparison, freshness), healthDisplay: healthRulesDisplay(healthRules) } };
}
const mount = (invoke: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountConfigComparisonPanel(host, invoke); return host; };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const state = (r: ParentNode) => q(r, '[data-ft-cfgcmp-result]').getAttribute('data-ft-state');
const click = async (r: ParentNode) => { q<HTMLButtonElement>(r, '[data-ft-cfgcmp-run]').click(); await new Promise((x) => setTimeout(x, 0)); };

describe('configuration comparison panel', () => {
  it('is labelled, requests nothing on mount, has no timers, every button is type=button, and says nothing is read from Jira or changed', () => {
    const invoke = vi.fn(); const h = mount(invoke);
    expect(q(h, 'section').getAttribute('aria-labelledby')).toBe('ft-cfgcmp-title'); expect(q(h, '#ft-cfgcmp-title').tagName).toBe('H3'); expect(state(h)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of h.querySelectorAll('button')) expect(b.type).toBe('button');
    expect(h.textContent).toMatch(/Nothing is read from Jira now and nothing is changed/); expect(h.textContent).toMatch(/never as unchanged, unused or healthy/);
  });
  it('calls exactly ft_compareExtendedDatasets_v1 with an empty request, shows LOADING first, and READY only when every dataset compared and is fresh', async () => {
    let release: (v: unknown) => void = () => undefined; const invoke = vi.fn(() => new Promise((r) => { release = r; })); const h = mount(invoke);
    q<HTMLButtonElement>(h, '[data-ft-cfgcmp-run]').click(); expect(state(h)).toBe('LOADING'); expect(invoke).toHaveBeenCalledWith('ft_compareExtendedDatasets_v1', {});
    release(answer({ workflows: { before: cap([w('1', 'A')]), after: cap([w('1', 'A'), w('2', 'B')]) } }, ['workflows'])); await new Promise((x) => setTimeout(x, 0));
    expect(state(h)).toBe('READY'); expect(q(h, '[data-ft-headline]').textContent).toMatch(/"No change" applies to the compared datasets only/);
    expect(h.querySelector('[data-ft-review="configcomparison"]')).not.toBeNull(); expect(h.querySelector('[data-ft-review="confighealth"]')).not.toBeNull(); expect(h.textContent).toMatch(/1 added, 0 removed, 0 changed/);
    expect(h.querySelector('[data-ft-flags]')).toBeNull();
  });
  it('DISABLED: the server says the flag is off; the panel says nothing was compared and shows no data', async () => {
    const h = mount(vi.fn(async () => ({ ok: true, data: { status: 'DISABLED', reason: 'FLAG_OFF' } }))); await click(h);
    expect(state(h)).toBe('DISABLED'); expect(h.textContent).toMatch(/switched off for this installation \(default\)/); expect(h.querySelector('[data-ft-review]')).toBeNull();
  });
  it('LICENCE: a subscription refusal is its own state (server words, never read as "no change")', async () => {
    for (const r of [{ ok: false, code: 'LICENSE_REQUIRED', message: 'LICENSE_REQUIRED' }, { ok: false, status: 'LICENSE_REQUIRED' }]) { const h = mount(vi.fn(async () => r)); await click(h); expect(state(h)).toBe('LICENCE'); expect(h.textContent).toMatch(/active FirstTry subscription/); expect(h.querySelector('[data-ft-review]')).toBeNull(); }
  });
  it('UNAUTHORISED: not an administrator, in the server\'s words; no retry offered', async () => {
    const h = mount(vi.fn(async () => ({ ok: false, code: 'AUTH_DENIED', debugCode: 'NOT_ADMINISTRATOR', reasons: ['NOT_ADMINISTRATOR'] }))); await click(h);
    expect(state(h)).toBe('UNAUTHORISED'); expect(h.textContent).toMatch(/Jira administrator permission is required/); expect([...h.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(false);
  });
  it('ERROR: a thrown call, a transient refusal and a malformed answer each show ERROR; retry calls again', async () => {
    let n = 0; const invoke = vi.fn(async () => { n++; if (n === 1) throw new Error('x'); if (n === 2) return { ok: false, status: 'ERROR', retryable: true, message: 'busy' }; if (n === 3) return { ok: true, data: { status: 'CHANGES_OBSERVED' } }; return { ok: true, data: null }; });
    const h = mount(invoke); await click(h); expect(state(h)).toBe('ERROR');
    const retry = () => [...h.querySelectorAll('button')].find((b) => b.textContent === 'Try again') as HTMLButtonElement;
    retry().click(); await new Promise((x) => setTimeout(x, 0)); expect(invoke).toHaveBeenCalledTimes(2); expect(state(h)).toBe('ERROR');
    retry().click(); await new Promise((x) => setTimeout(x, 0)); expect(state(h)).toBe('ERROR'); expect(h.textContent).toMatch(/could not be read/);
    await click(h); expect(state(h)).toBe('ERROR');
  });
  it('NOT_COMPARABLE: no capture (NO_DATA), no baseline, and a permission-lost dataset are all NOT_COMPARABLE and never read as "no change"; the headline says so', async () => {
    const h1 = mount(vi.fn(async () => answer({}, ['workflows']))); await click(h1);
    expect(state(h1)).toBe('NOT_COMPARABLE'); expect(q(h1, '[data-ft-headline]').textContent).toMatch(/no capture is stored yet/);
    const h2 = mount(vi.fn(async () => answer({ workflows: { before: null, after: cap([w('1', 'A')]) } }, ['workflows']))); await click(h2);
    expect(state(h2)).toBe('NOT_COMPARABLE'); expect(q(h2, '[data-ft-headline]').textContent).toMatch(/This is not a statement that nothing changed/); expect(h2.textContent).toMatch(/not comparable/);
    const h3 = mount(vi.fn(async () => answer({ workflows: { before: cap([w('1', 'A')]), after: cap([], 'NOT_PERMITTED') } }, ['workflows']))); await click(h3);
    expect(state(h3)).toBe('NOT_COMPARABLE'); expect(h3.textContent).not.toMatch(/0 added, 0 removed, 0 changed/); expect(h3.querySelector('li[data-ft-state="NOT_AVAILABLE"]')).not.toBeNull();
    for (const h of [h1, h2, h3]) expect(h.textContent).not.toMatch(/NO_CHANGE|0 added, 0 removed, 0 changed|No change in/);
  });
  it('PARTIAL: some datasets compared and others not: PARTIAL, with the uncompared ones stated as not comparable rather than unchanged', async () => {
    const h = mount(vi.fn(async () => answer({ workflows: { before: cap([w('1', 'A')]), after: cap([w('1', 'A')]) }, screens: { before: cap([w('1', 'S')]), after: cap([w('1', 'S')], 'PARTIAL') } }, ['workflows', 'screens']))); await click(h);
    expect(state(h)).toBe('PARTIAL'); expect(q(h, '[data-ft-headline]').textContent).toMatch(/1 dataset\(s\) compared, 1 not comparable/); expect(h.textContent).toMatch(/Screens: not comparable/);
  });
  it('STALE: a compared dataset whose current capture is older than the limit is STALE (and flagged together with PARTIAL when both apply); text comes from the server', async () => {
    const stale = answer({ workflows: { before: cap([w('1', 'A')], 'COMPLETE', '2026-10-01T00:00:00.000Z'), after: cap([w('1', 'A')], 'COMPLETE', '2026-11-01T00:00:00.000Z') } }, ['workflows']);
    const h = mount(vi.fn(async () => stale)); await click(h);
    expect(state(h)).toBe('STALE'); expect(q(h, '[data-ft-headline]').textContent).toMatch(/older than 7 days/); expect(h.textContent).toMatch(/current capture is 39 days old/);
    const both = answer({ workflows: { before: cap([w('1', 'A')]), after: cap([w('1', 'A')], 'COMPLETE', '2026-11-01T00:00:00.000Z') }, screens: { before: null, after: cap([w('1', 'S')]) } }, ['workflows', 'screens']);
    const h2 = mount(vi.fn(async () => both)); await click(h2); expect(state(h2)).toBe('STALE'); expect(q(h2, '[data-ft-cfgcmp-result]').getAttribute('data-ft-flags')).toBe('STALE PARTIAL');
  });
  it('HOSTILE: markup and script in server text stay text; the health rules name unread datasets; a malformed display is an ERROR, not a guess', async () => {
    const a: any = answer({ workflows: { before: cap([w('1', '<img src=x onerror=alert(1)>')]), after: cap([w('1', '<img src=x onerror=alert(1)>'), w('2', '<script>alert(2)</script>')]) } }, ['workflows']);
    const h = mount(vi.fn(async () => a)); await click(h);
    expect(h.querySelector('img')).toBeNull(); expect(h.querySelector('script')).toBeNull(); expect(h.textContent).toMatch(/Not read, or not read in full/); expect(h.textContent).toMatch(/Issue data/);
    const bad = mount(vi.fn(async () => ({ ok: true, data: { ...a.data, display: { id: 'Bad Id', title: 1, sections: [] } } }))); await click(bad); expect(state(bad)).toBe('ERROR');
    const noCmp = mount(vi.fn(async () => ({ ok: true, data: { ...a.data, comparison: null } }))); await click(noCmp); expect(state(noCmp)).toBe('ERROR');
  });
  it('the panel file calls only the one key, builds no HTML from data and has no timers or storage access', async () => {
    const { readFileSync } = await import('node:fs'); const src = readFileSync('src/gadget-ui/src/governance/configComparisonPanel.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect([...src.matchAll(/ft_[A-Za-z]+_v1/g)].map((m) => m[0])).toEqual(['ft_compareExtendedDatasets_v1']);
    expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|setTimeout|setInterval|localStorage|sessionStorage|document\.write|fetch\(|XMLHttpRequest/);
  });
});
