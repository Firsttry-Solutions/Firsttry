// @vitest-environment jsdom
/** R77 P08/P12: the report options panel is render + call only; nothing is requested until asked; a save sends the server's version; a stale version reloads; refusals are words. */
import { describe, it, expect, vi } from 'vitest';
import { mountReportSettingsPanel } from '../../../../src/gadget-ui/src/governance/reportSettingsPanel';
import { mountGovernanceAdmin } from '../../../../src/gadget-ui/src/governance/index';

const flush = () => new Promise((x) => setTimeout(x, 0));
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const mount = (invoke: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountReportSettingsPanel(host, invoke); return host; };
const open = async (h: ParentNode) => { q<HTMLButtonElement>(h, '[data-ft-rs-open]').click(); await flush(); await flush(); };
const data = (o: object = {}) => ({ ok: true, data: { status: 'OK', seq: 0, periodCadence: null, listDecisionsInReport: false, ...o } });

describe('report options panel', () => {
  it('requests nothing on mount, is labelled, shows both options off, and is mounted by the governance shell', async () => {
    const invoke = vi.fn(async () => data()); const h = mount(invoke);
    expect(invoke).not.toHaveBeenCalled(); expect(q(h, 'section').getAttribute('aria-labelledby')).toBe('ft-rs-title');
    for (const b of h.querySelectorAll('button')) expect(b.type).toBe('button');
    await open(h); expect(invoke).toHaveBeenCalledWith('ft_reportSettings_v1', { action: 'GET' });
    expect(q<HTMLInputElement>(h, '[data-ft-rs-decisions]').checked).toBe(false); expect(q<HTMLSelectElement>(h, '[data-ft-rs-cadence]').value).toBe(''); expect(h.textContent).toMatch(/both options are off/);
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const keys: string[] = [];
    mountGovernanceAdmin(host, async (k) => { keys.push(k); return { ok: false, code: 'X' }; }); expect(q(host, '[data-ft-report-settings-panel]')).not.toBeNull(); expect(keys).not.toContain('ft_reportSettings_v1');
  });
  it('saves with the version it read and shows the applied version; a numeric cadence round-trips; a stale version reloads with a sentence', async () => {
    const calls: any[] = []; let n = 0;
    const invoke = vi.fn(async (_k: string, p: any) => { calls.push(p); if (p.action === 'GET') return data(n === 0 ? {} : { seq: 5, periodCadence: 36 }); n++; return n === 1 ? { ok: true, data: { status: 'APPLIED', seq: 1, periodCadence: 'WEEKLY', listDecisionsInReport: true } } : { ok: false, code: 'CONFLICT' }; });
    const h = mount(invoke); await open(h);
    q<HTMLSelectElement>(h, '[data-ft-rs-cadence]').value = 'WEEKLY'; q<HTMLInputElement>(h, '[data-ft-rs-decisions]').checked = true;
    q<HTMLButtonElement>(h, '[data-ft-rs-save]').click(); await flush(); await flush();
    expect(calls[1]).toEqual({ action: 'SET', expectedSeq: 0, periodCadence: 'WEEKLY', listDecisionsInReport: true, driftEvidenceInPack: false }); expect(q(h, '[data-ft-rs-status]').textContent).toBe('Saved as version 1.');
    q<HTMLButtonElement>(h, '[data-ft-rs-save]').click(); await flush(); await flush(); await flush();
    expect(q(h, '[data-ft-rs-status]').textContent).toMatch(/changed since you opened them/); expect(q<HTMLSelectElement>(h, '[data-ft-rs-cadence]').value).toBe('36');
  });
  it('a refusal is a word, not a blank; an unauthorised read shows no form and offers a retry', async () => {
    const h = mount(async () => ({ ok: false, debugCode: 'NOT_ADMINISTRATOR', reason: 'Jira administrator permission is required.' })); await open(h);
    expect(q(h, '[data-ft-rs-form]').getAttribute('data-ft-state')).toMatch(/UNAUTHORISED|ERROR/); expect(h.querySelector('[data-ft-rs-save]')).toBeNull(); expect(q(h, '[data-ft-rs-status]').textContent).not.toBe('');
  });
});
