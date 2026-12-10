// @vitest-environment jsdom
/**
 * R77 WS5 (G11 / P10 mount): the attestation ledger panel is render + call only. Reached from the gadget shell through governance/index.ts. Every state is a distinct WORD (never colour alone), nothing is requested
 * until asked, every write needs an explicit confirmation, and the copy makes no certification, signature or verification claim the ledger does not carry.
 */
import { describe, it, expect, vi } from 'vitest';
import { mountAttestationPanel } from '../../../../src/gadget-ui/src/governance/attestationPanel';
import { mountGovernanceAdmin } from '../../../../src/gadget-ui/src/governance/index';
import { attestationDisplay } from '../../../../src/domain/enterprise/attestation/display';

const flush = () => new Promise((x) => setTimeout(x, 0));
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const mount = (invoke: any, deps: any = {}) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountAttestationPanel(host, invoke, deps); return host; };
const state = (h: ParentNode) => q(h, '[data-ft-att-result]').getAttribute('data-ft-state');
const wstate = (h: ParentNode) => q(h, '[data-ft-write-state]').getAttribute('data-ft-write-state');
const show = async (h: ParentNode) => { q<HTMLButtonElement>(h, '[data-ft-att-run]').click(); await flush(); await flush(); };
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const seal = (seq: number, state = 'OPEN') => ({ sealSeq: seq, runId: `job_${seq}`, runContentHash: 'a'.repeat(64), policy: { policyId: 'p', policyVersion: 1, source: 'DEFAULT', policyContentHash: 'b'.repeat(64) }, sealedAtUtc: '2026-12-09T00:00:00.000Z', runAnchorStateAtSeal: 'ANCHOR_VERIFIED', anchorAssurance: 'VERIFIED', decisionAnchorState: null, decisionAssurance: null, decidedAtUtc: null, decisionSeq: null, state, bindingNow: state === 'OPEN' ? { runReadable: true, runHashMatches: true, policyReadable: true, policyHashMatches: true } : null });
const ledger = (seals: any[], total = seals.length, ok = true) => ({ ok: true, data: { status: !ok ? 'LEDGER_INVALID' : total === 0 ? 'EMPTY' : 'OK', total, seals, display: attestationDisplay({ ledgerOk: ok, reasons: ok ? [] : ['HASH_LINK_BROKEN'], headSeq: total, total, seals }) } });

describe('attestation ledger panel: structure, accessibility, honest copy', () => {
  it('is a labelled section with a heading, requests nothing on mount, has only type=button buttons, and states what the ledger is not', () => {
    const invoke = vi.fn(); const h = mount(invoke);
    expect(q(h, 'section').getAttribute('aria-labelledby')).toBe('ft-att-title'); expect(q(h, '#ft-att-title').tagName).toBe('H3'); expect(state(h)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of h.querySelectorAll('button')) expect(b.type).toBe('button');
    const t = h.textContent ?? '';
    expect(t).toMatch(/not a certification, an audit opinion/); expect(t).toMatch(/not signed/); expect(t).toMatch(/Nothing is read from Jira and nothing in Jira is changed/);
    expect(t).toMatch(/Reading the ledger and downloading it need no subscription/); expect(t).toMatch(/otherwise they are refused and nothing is written/);
    expect(t).not.toMatch(/\b(compliant|certified|guarantee|tamper-proof|immutable|verified provenance)\b/i);
    expect(q(h, '[data-ft-att-status]').getAttribute('role')).toBe('status'); expect(q(h, '[data-ft-write-state]').getAttribute('role')).toBe('status');
  });
  it('reads one key with a bounded limit, shows LOADING first, then READY with a state word on every row (no colour-only meaning)', async () => {
    let release: (v: unknown) => void = () => undefined; const invoke = vi.fn(() => new Promise((r) => { release = r; })); const h = mount(invoke);
    q<HTMLButtonElement>(h, '[data-ft-att-run]').click(); expect(state(h)).toBe('LOADING'); expect(invoke).toHaveBeenCalledWith('ft_getAttestationLedger_v1', { limit: 25 });
    release(ledger([seal(1)])); await flush(); await flush();
    expect(state(h)).toBe('READY'); expect(h.querySelector('[data-ft-review="attestation"]')).not.toBeNull(); expect(h.textContent).toMatch(/Seal 1: Open, waiting for a different person/);
    expect(h.textContent).toMatch(/not a certification|It is not a certification/);
  });
  it('EMPTY is not an all-clear; LEDGER_INVALID is its own state, says do not rely, and offers no write', async () => {
    const h = mount(vi.fn(async () => ledger([], 0))); await show(h);
    expect(state(h)).toBe('EMPTY'); expect(q(h, '[data-ft-att-status]').textContent).toMatch(/says nothing about whether a review took place/); expect(h.querySelector('[data-ft-att-seal]')).not.toBeNull();
    const h2 = mount(vi.fn(async () => ledger([seal(1)], 1, false))); await show(h2);
    expect(state(h2)).toBe('LEDGER_INVALID'); expect(q(h2, '[data-ft-att-status]').textContent).toMatch(/Do not rely on it/); expect(h2.querySelector('[data-ft-att-seal]')).toBeNull(); expect(h2.querySelector('[data-ft-att-decide]')).toBeNull(); expect(h2.querySelector('[data-ft-att-export]')).not.toBeNull();
  });
  it('LICENCE, UNAUTHORISED and ERROR (thrown, transient, malformed) are distinct words; only ERROR offers a retry', async () => {
    const h1 = mount(vi.fn(async () => ({ ok: false, code: 'LICENSE_REQUIRED' }))); await show(h1); expect(state(h1)).toBe('LICENCE'); expect(h1.textContent).toMatch(/Subscription needed: .*stays readable and exportable/); expect(btn(h1, 'Try again')).toBeUndefined();
    const h2 = mount(vi.fn(async () => ({ ok: false, code: 'AUTH_DENIED', reasons: ['NOT_ADMINISTRATOR'] }))); await show(h2); expect(state(h2)).toBe('UNAUTHORISED'); expect(h2.textContent).toMatch(/Jira administrator permission is required/); expect(btn(h2, 'Try again')).toBeUndefined();
    let n = 0; const h3 = mount(vi.fn(async () => { n++; if (n === 1) throw new Error('x'); if (n === 2) return { ok: false, status: 'ERROR', retryable: true }; return { ok: true, data: { status: 'OK', display: null } }; }));
    await show(h3); expect(state(h3)).toBe('ERROR'); btn(h3, 'Try again').click(); await flush(); await flush(); expect(state(h3)).toBe('ERROR'); btn(h3, 'Try again').click(); await flush(); await flush(); expect(state(h3)).toBe('ERROR'); expect(h3.textContent).toMatch(/could not be read/);
  });
});

describe('attestation ledger panel: writes need an explicit confirmation and report the server outcome', () => {
  const confirmYes = async (h: ParentNode) => { q<HTMLButtonElement>(h, '[data-ft-confirm-yes]').click(); await flush(); await flush(); };
  it('seal: validates the run id locally (focus + aria-invalid), asks for confirmation naming what is recorded, sends exactly {runId, expectedSeq}, and Cancel writes nothing', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); if (k === 'ft_sealReview_v1') return { ok: true, data: { status: 'APPLIED', limited: false, limitedNote: null } }; return ledger([seal(1)], 1); });
    const h = mount(invoke); await show(h); calls.length = 0;
    const run = q<HTMLInputElement>(h, '#ft-att-run'); expect(q(h, 'label[for="ft-att-run"]')).not.toBeNull(); expect(run.getAttribute('aria-describedby')).toBe('ft-att-run-help');
    run.value = 'bad id!'; btn(h, 'Seal this run').click(); expect(run.getAttribute('aria-invalid')).toBe('true'); expect(document.activeElement).toBe(run); expect(calls.length).toBe(0);
    run.value = 'job_abc1'; btn(h, 'Seal this run').click(); await flush();
    const dlg = q(h, '[data-ft-confirm]'); expect(dlg.getAttribute('role')).toBe('alertdialog'); expect(dlg.textContent).toMatch(/permanent/); expect(dlg.textContent).toMatch(/not a certification/); expect(calls.length).toBe(0);
    expect(document.activeElement).toBe(q(h, '[data-ft-confirm-no]'));
    q<HTMLButtonElement>(h, '[data-ft-confirm-no]').click(); await flush(); expect(calls.length).toBe(0); expect(q(h, '[data-ft-att-status]').textContent).toMatch(/Nothing was recorded/);
    btn(h, 'Seal this run').click(); await flush(); await confirmYes(h);
    expect(calls[0]).toEqual(['ft_sealReview_v1', { runId: 'job_abc1', expectedSeq: 1 }]); expect(wstate(h)).toBe('APPLIED'); expect(calls.some(([k]) => k === 'ft_getAttestationLedger_v1')).toBe(true);
  });
  it('attest and reject buttons are labelled per seal, only OPEN seals get them, and each sends {sealSeq, outcome, expectedSeq} after confirmation', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_attestSeal_v1' ? { ok: true, data: { status: 'APPLIED' } } : ledger([seal(3), seal(1, 'ATTESTED')], 4); });
    const h = mount(invoke); await show(h);
    expect(h.querySelectorAll('[data-ft-att-decide] li').length).toBe(1); expect(btn(h, 'Attest').getAttribute('aria-label')).toBe('Attest seal 3'); expect(btn(h, 'Reject').getAttribute('aria-label')).toBe('Reject seal 3');
    btn(h, 'Reject').click(); await flush(); await confirmYes(h);
    expect(calls.find(([k]) => k === 'ft_attestSeal_v1')).toEqual(['ft_attestSeal_v1', { sealSeq: 3, outcome: 'REJECT', expectedSeq: 4 }]); expect(wstate(h)).toBe('APPLIED'); expect(q(h, '[data-ft-write-state]').textContent).toMatch(/Seal 3 rejected/);
    btn(h, 'Attest').click(); await flush(); expect(q(h, '[data-ft-confirm]').textContent).toMatch(/refuses it if you sealed it yourself/); await confirmYes(h);
    expect(calls.filter(([k]) => k === 'ft_attestSeal_v1').length).toBe(2);
  });
  it('every server refusal is its own written state and says nothing was written: licence, identity not approved, self-approval, stale, transient, thrown', async () => {
    const outcomes: Array<[any, string, RegExp]> = [
      [{ ok: false, code: 'LICENSE_REQUIRED' }, 'LICENCE', /Not recorded: .*subscription/],
      [{ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }, 'IDENTITY', /Not recorded: Recording who performed this action is not enabled/],
      [{ ok: false, status: 'SELF_APPROVAL_PROHIBITED' }, 'REFUSED', /Not recorded: /],
      [{ ok: false, code: 'CONFLICT', reasons: ['LEDGER_CHANGED'] }, 'STALE', /Nothing was written\. Refresh the ledger/],
      [{ ok: false, status: 'ERROR', retryable: true, message: 'busy' }, 'ERROR', /You can try again/],
    ];
    for (const [resp, st, re] of outcomes) {
      const h = mount(vi.fn(async (k: string) => (k === 'ft_getAttestationLedger_v1' ? ledger([seal(2)], 2) : resp))); await show(h);
      btn(h, 'Attest').click(); await flush(); await confirmYes(h); expect(wstate(h), JSON.stringify(resp)).toBe(st); expect(q(h, '[data-ft-write-state]').textContent).toMatch(re);
    }
    const h = mount(vi.fn(async (k: string) => { if (k === 'ft_getAttestationLedger_v1') return ledger([seal(2)], 2); throw new Error('net'); })); await show(h);
    btn(h, 'Attest').click(); await flush(); await confirmYes(h); expect(wstate(h)).toBe('ERROR'); expect(q(h, '[data-ft-write-state]').textContent).toMatch(/not known whether it was saved/);
  });
  it('a LIMITED seal result is disclosed in the outcome (provisional review, not a verified-provenance claim)', async () => {
    const h = mount(vi.fn(async (k: string) => (k === 'ft_sealReview_v1' ? { ok: true, data: { status: 'APPLIED', limited: true, limitedNote: 'LIMITED: the chain anchor of this run was not verified when sealed. This seal is a provisional review only.' } } : ledger([], 0)))); await show(h);
    q<HTMLInputElement>(h, '#ft-att-run').value = 'job_1'; btn(h, 'Seal this run').click(); await flush(); await confirmYes(h);
    expect(q(h, '[data-ft-write-state]').textContent).toMatch(/provisional review only/);
  });
});

describe('attestation ledger panel: export and shell mount', () => {
  it('downloads the server document as a .json file with a sanitised name and reports its own self-check; an empty ledger is said plainly', async () => {
    const saved: any[] = []; const resp: any = { ok: true, data: { text: '{"a":1}\n', filename: 'firsttry-attestation-ledger-abc123/../x', selfCheck: { ok: true, reasons: [] } } };
    const h = mount(vi.fn(async (k: string) => (k === 'ft_exportAttestationLedger_v1' ? resp : ledger([], 0))), { download: (n: string, t: string, ty: string) => saved.push([n, t, ty]) }); await show(h);
    q<HTMLButtonElement>(h, '[data-ft-att-export]').click(); await flush(); await flush();
    expect(saved).toEqual([['firsttry-attestation-ledger-abc123_.._x.json', '{"a":1}\n', 'application/json']]); expect(q(h, '[data-ft-att-status]').textContent).toMatch(/hash-linked but not signed/);
    resp.ok = false; resp.code = 'NOTHING_TO_EXPORT'; q<HTMLButtonElement>(h, '[data-ft-att-export]').click(); await flush(); await flush(); expect(q(h, '[data-ft-att-status]').textContent).toMatch(/nothing to export/);
  });
  it('server text is set as text: markup in a run id or a note never becomes an element', async () => {
    const evil = { ...seal(1), runId: '<img src=x onerror=alert(1)>' };
    const h = mount(vi.fn(async () => ledger([evil], 1))); await show(h);
    expect(h.querySelector('img')).toBeNull(); expect(h.querySelector('[data-ft-att-decide] li')!.textContent).toContain('<img src=x');
  });
  it('is mounted by the governance index in its own host between the comparison and roles panels, and requests nothing on mount', () => {
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const invoke = vi.fn(async () => ({ ok: false, code: 'X' }));
    mountGovernanceAdmin(host, invoke as any);
    expect(host.querySelector('#ft-attestation-mount > #ft-attestation-panel')).not.toBeNull(); expect(host.querySelector('#ft-changes-mount')).not.toBeNull(); expect(host.querySelector('#ft-config-comparison-mount')).not.toBeNull();
    expect(invoke.mock.calls.map((c: any[]) => String(c[0])).filter((k: string) => /ttestation|ealReview|attestSeal/.test(k))).toEqual([]);   // other panels read on mount; this one waits to be asked
    // DOM order == focus order: the attestation panel follows the comparison panel and precedes the role panel
    const ids = [...host.children].map((c) => c.id); expect(ids.indexOf('ft-config-comparison-mount')).toBeLessThan(ids.indexOf('ft-attestation-mount')); expect(ids.indexOf('ft-attestation-mount')).toBeLessThan(ids.indexOf('ft-roles-mount'));
  });
});
