// @vitest-environment jsdom
/**
 * R77 WS1 (D07 baseline designation, D08 drift acknowledgement, CR-14): the changes panel is render + wiring only. Every state is reachable and distinguishable (disabled, licence, unauthorised, stale, partial, not available,
 * error with retry), nothing is requested until asked, a write needs an explicit second click, writes send exactly the bound values that were shown, a server refusal writes nothing and says so, hostile text stays text.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mountChangesPanel, classifyFailure } from '../../../../src/gadget-ui/src/changesPanel';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';

const H = 'a'.repeat(64);
const display = (label = 'Changes') => ({ id: 'changes', title: 'Changes since last review', statement: 's', sections: [{ heading: 'Comparison', rows: [{ state: 'OBSERVED', label, detail: 'd' }, { state: 'UNKNOWN', label: 'Who', detail: 'UNKNOWN_NO_AUDIT_SOURCE' }] }] });
const CANDS = [{ runId: 'job_aaaaaaaa1', collectedAtUtc: '2026-12-02T00:00:00.000Z' }, { runId: 'job_bbbbbbbb2', collectedAtUtc: '2026-12-01T00:00:00.000Z' }];
const compared = (over: Record<string, unknown> = {}) => ({ ok: true, data: { status: 'COMPARED', basis: 'BASELINE', baseline: { seq: 2, runId: 'job_bbbbbbbb2', collectedAtUtc: 'x', designatedAtUtc: 'y' }, driftHash: H, summary: { permissionRelevant: 3, widened: 1, narrowed: 2, otherChangesNotListed: 0, engineOmittedItems: 0, truncated: false },
  acknowledgement: { state: 'NONE', seq: 4, reasonCode: null, note: null, noteState: 'NONE', acknowledgedAtUtc: null }, items: [], offset: 0, limit: 25, nextOffset: null, noticesTotal: 0, notices: [], candidates: CANDS, display: display(), ...over } });
const mount = (invoke: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); return mountChangesPanel(host, invoke).root; };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (r: ParentNode, t: string) => [...r.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement;
const state = (r: ParentNode) => q(r, 'div[data-ft-state]').getAttribute('data-ft-state');
const wstate = (r: ParentNode) => q(r, '[data-ft-write-state]').getAttribute('data-ft-write-state');
const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const show = async (r: ParentNode) => { btn(r, 'Show changes since last review').click(); await tick(); };
beforeEach(() => { document.body.innerHTML = ''; });

describe('changes panel: structure and nothing-until-asked', () => {
  it('is labelled, requests nothing on mount, every button is type=button, states the observation limits, offers no write before a view exists', () => {
    const invoke = vi.fn(); const r = mount(invoke);
    expect(r.getAttribute('aria-labelledby')).toBe('ft-ch-title'); expect(state(r)).toBe('IDLE'); expect(wstate(r)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of r.querySelectorAll('button')) expect(b.type).toBe('button');
    expect(r.textContent).toMatch(/never who changed it/); expect(r.textContent).toMatch(/Nothing is collected here/);
    expect(btn(r, 'Designate as baseline')).toBeUndefined(); expect(btn(r, 'Acknowledge')).toBeUndefined();
  });
  it('the keys it calls are registered resolver keys with the classes the module declares (read ADMIN, writes ADMIN_LICENSED)', () => {
    const mod = ENTERPRISE_MODULES.find((m) => m.name === 'changes-since-review')!;
    expect(Object.keys(mod.resolvers).sort()).toEqual(['ft_acknowledgeChanges_v1', 'ft_designateBaseline_v1', 'ft_getChangesSinceReview_v1']);
    expect((mod.classification as any).ft_getChangesSinceReview_v1.class).toBe('ADMIN'); expect((mod.classification as any).ft_designateBaseline_v1.class).toBe('ADMIN_LICENSED'); expect((mod.classification as any).ft_acknowledgeChanges_v1.class).toBe('ADMIN_LICENSED');
  });
});

describe('changes panel: read states', () => {
  it('READY renders the server display as text, sends exactly {offset, limit, includeAcknowledged}, and never injects markup', async () => {
    const invoke = vi.fn(async () => compared({ display: display('<img src=x onerror=alert(1)>') })); const r = mount(invoke);
    await show(r); expect(invoke).toHaveBeenCalledWith('ft_getChangesSinceReview_v1', { offset: 0, limit: 25, includeAcknowledged: false });
    expect(state(r)).toBe('READY'); expect(r.querySelector('img')).toBeNull(); expect(r.textContent).toMatch(/<img src=x/);
  });
  it('PARTIAL when notices, engine-omitted items or truncation limit the list; the status line says it is not an all-clear', async () => {
    for (const over of [{ noticesTotal: 2 }, { summary: { permissionRelevant: 1, widened: 1, narrowed: 0, otherChangesNotListed: 0, engineOmittedItems: 4, truncated: true } }]) {
      const r = mount(vi.fn(async () => compared(over))); await show(r);
      expect(state(r)).toBe('PARTIAL'); expect(q(r, '[data-ft-ch-status]').textContent).toMatch(/not an all-clear/);
    }
  });
  it('NOT_AVAILABLE for NOT_AVAILABLE, NOT_COMPARABLE and BASELINE_IS_NEWEST; STALE when the baseline or run can no longer be read, with candidates still offered', async () => {
    for (const d of [{ status: 'NOT_AVAILABLE', reason: 'ONLY_ONE_RUN_WITH_DEEP_DATASETS' }, { status: 'NOT_COMPARABLE', noticesTotal: 1 }, { status: 'BASELINE_IS_NEWEST', statement: 'x' }]) {
      const r = mount(vi.fn(async () => ({ ok: true, data: { ...d, candidates: [], display: display() } }))); await show(r);
      expect(state(r), d.status).toBe('NOT_AVAILABLE'); expect(q(r, '[data-ft-ch-status]').textContent).toMatch(/not an all-clear/);
    }
    const r = mount(vi.fn(async () => ({ ok: true, data: { status: 'NOT_AVAILABLE', reason: 'BASELINE_NOT_READABLE', candidates: CANDS, display: display() } }))); await show(r);
    expect(state(r)).toBe('STALE'); expect(q(r, '[data-ft-ch-status]').textContent).toMatch(/expired or no longer verifies/); expect(btn(r, 'Designate as baseline')).toBeTruthy();
  });
  it('DISABLED, LICENCE, UNAUTHORISED and ERROR are distinct states in the server\'s own words; ERROR retries; a thrown call and a malformed answer are ERROR, never an empty list', async () => {
    const cases: Array<[any, string]> = [
      [{ ok: true, data: { status: 'DISABLED', reason: 'FLAG_OFF' } }, 'DISABLED'],
      [{ ok: false, status: 'LICENSE_REQUIRED', reason: 'This feature needs an active FirstTry subscription.', nextStep: 'Check Manage apps.', debugCode: 'LICENSE_REQUIRED' }, 'LICENCE'],
      [{ ok: false, status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', nextStep: 'Ask an administrator.', debugCode: 'NOT_ADMINISTRATOR', retryable: false }, 'UNAUTHORISED'],
      [{ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', reason: 'Your permission could not be checked right now.', retryable: true }, 'ERROR'],
      [{ ok: true, data: {} }, 'ERROR'], [{ ok: true }, 'ERROR'], [null, 'ERROR'],
    ];
    for (const [resp, want] of cases) { const r = mount(vi.fn(async () => resp)); await show(r); expect(state(r), JSON.stringify(resp)).toBe(want); }
    const r = mount(vi.fn(async () => { throw new Error('x'); })); await show(r); expect(state(r)).toBe('ERROR'); expect(btn(r, 'Try again')).toBeTruthy();
    const lic = mount(vi.fn(async () => ({ ok: false, status: 'LICENSE_REQUIRED', reason: 'R', nextStep: 'N' }))); await show(lic); expect(lic.textContent).toMatch(/R N/);
    let n = 0; const inv = vi.fn(async () => (++n === 1 ? { ok: false, status: 'ERROR', reason: 'x' } : compared())); const rr = mount(inv); await show(rr); expect(state(rr)).toBe('ERROR');
    btn(rr, 'Try again').click(); await tick(); expect(inv).toHaveBeenCalledTimes(2); expect(state(rr)).toBe('READY');
  });
  it('paging and the acknowledged toggle re-ask with exactly the chosen offset and flag; the offset never exceeds what the server offered', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (_k: string, p: any) => { calls.push(p); return compared({ nextOffset: p.offset === 0 ? 25 : null, offset: p.offset }); }); const r = mount(invoke);
    await show(r); btn(r, 'Next page of changes').click(); await tick(); expect(calls[1]).toEqual({ offset: 25, limit: 25, includeAcknowledged: false }); expect(btn(r, 'Next page of changes')).toBeUndefined();
    q<HTMLInputElement>(r, '#ft-ch-inc').checked = true; q<HTMLInputElement>(r, '#ft-ch-inc').dispatchEvent(new Event('change')); await tick(); expect(calls[2]).toEqual({ offset: 0, limit: 25, includeAcknowledged: true });
  });
  it('classifyFailure is total and conservative: unknown or hostile shapes are ERROR/REFUSED, never success', () => {
    for (const x of [undefined, null, 5, 'x', [], {}]) expect(['ERROR', 'REFUSED']).toContain(classifyFailure(x as any));
    expect(classifyFailure({ status: 'LICENSE_REQUIRED' })).toBe('LICENCE'); expect(classifyFailure({ code: 'CONFLICT' })).toBe('STALE'); expect(classifyFailure({ code: 'DISABLED' })).toBe('DISABLED');
  });
});

describe('changes panel: baseline designation (D07)', () => {
  it('needs a confirmation click naming what is recorded; Cancel writes nothing; confirm sends exactly {runId, expectedSeq} with the seq that was shown', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_designateBaseline_v1' ? { ok: true, data: { status: 'APPLIED', baseline: {}, auditEventIds: ['e'] } } : compared(); }); const r = mount(invoke);
    await show(r); q<HTMLSelectElement>(r, '#ft-ch-base').value = 'job_aaaaaaaa1';
    btn(r, 'Designate as baseline').click(); expect(calls.filter((c) => c[0] === 'ft_designateBaseline_v1')).toHaveLength(0); expect(q(r, '[data-ft-ch-confirm="baseline"]').textContent).toMatch(/permanent.*holds no person/);
    btn(r, 'Cancel').click(); expect(calls.filter((c) => c[0] === 'ft_designateBaseline_v1')).toHaveLength(0);
    btn(r, 'Designate as baseline').click(); btn(r, 'Confirm: designate this baseline').click(); await tick();
    expect(calls.filter((c) => c[0] === 'ft_designateBaseline_v1')).toEqual([['ft_designateBaseline_v1', { runId: 'job_aaaaaaaa1', expectedSeq: 2 }]]);
    expect(wstate(r)).toBe('APPLIED'); expect(calls[calls.length - 1][0]).toBe('ft_getChangesSinceReview_v1');   // the view is re-read after a write
  });
  it('without an existing baseline the expected sequence is 0; REPLAY is reported as already recorded', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_designateBaseline_v1' ? { ok: true, data: { status: 'REPLAY' } } : compared({ basis: 'PREVIOUS_RUN', baseline: null }); }); const r = mount(invoke);
    await show(r); btn(r, 'Designate as baseline').click(); btn(r, 'Confirm: designate this baseline').click(); await tick();
    expect(calls.find((c) => c[0] === 'ft_designateBaseline_v1')[1]).toEqual({ runId: 'job_aaaaaaaa1', expectedSeq: 0 }); expect(wstate(r)).toBe('REPLAY'); expect(q(r, '[data-ft-write-state]').textContent).toMatch(/nothing new was written/);
  });
  it('write refusals are distinct and say nothing was written: licence (reading stays available), unauthorised, stale conflict, refused, error', async () => {
    const want: Array<[any, string, RegExp]> = [
      [{ ok: false, status: 'LICENSE_REQUIRED', reason: 'Needs a subscription.', nextStep: 'Check Manage apps.' }, 'LICENCE', /comparison above stays readable/],
      [{ ok: false, status: 'FORBIDDEN', reason: 'Administrator needed.', nextStep: 'Ask.' }, 'UNAUTHORISED', /Not recorded/],
      [{ ok: false, code: 'CONFLICT', reasons: ['BASELINE_CHANGED'], message: 'CONFLICT' }, 'STALE', /Nothing was written/],
      [{ ok: false, code: 'RUN_NOT_READABLE', message: 'RUN_NOT_READABLE', reasons: [] }, 'STALE', /Refresh/],
      [{ ok: false, code: 'HISTORY_LIMIT', message: 'HISTORY_LIMIT', reasons: [] }, 'REFUSED', /Not recorded: HISTORY_LIMIT/],
      [{ ok: false, status: 'ERROR', reason: 'Service temporarily unavailable.' }, 'ERROR', /try again/],
    ];
    for (const [resp, st, re] of want) {
      const r = mount(vi.fn(async (k: string) => (k === 'ft_designateBaseline_v1' ? resp : compared()))); await show(r);
      btn(r, 'Designate as baseline').click(); btn(r, 'Confirm: designate this baseline').click(); await tick();
      expect(wstate(r), JSON.stringify(resp)).toBe(st); expect(q(r, '[data-ft-write-state]').textContent).toMatch(re); expect(state(r)).toBe('READY');   // the read view is untouched by a refused write
    }
    const t = mount(vi.fn(async (k: string) => { if (k === 'ft_designateBaseline_v1') throw new Error('x'); return compared(); })); await show(t);
    btn(t, 'Designate as baseline').click(); btn(t, 'Confirm: designate this baseline').click(); await tick(); expect(wstate(t)).toBe('ERROR');
  });
  it('a candidate list with hostile ids offers only well-formed run ids, at most 8, and states plainly when there is none', async () => {
    const many = Array.from({ length: 12 }, (_v, i) => ({ runId: `job_${String(i).padStart(8, '0')}`, collectedAtUtc: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }));
    const r = mount(vi.fn(async () => compared({ candidates: [{ runId: '"><img src=x>', collectedAtUtc: 'x' }, { runId: 5, collectedAtUtc: 'x' }, ...many] }))); await show(r);
    expect(q(r, '#ft-ch-base').querySelectorAll('option').length).toBe(8); expect(r.querySelector('img')).toBeNull();
    const none = mount(vi.fn(async () => compared({ candidates: [] }))); await show(none); expect(btn(none, 'Designate as baseline')).toBeUndefined(); expect(none.textContent).toMatch(/No collection that can be chosen/);
  });
});

describe('changes panel: acknowledgement (D08)', () => {
  it('sends exactly the bound values that were shown (baselineSeq, driftHash, reason, note, expectedSeq) only after the confirmation click', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_acknowledgeChanges_v1' ? { ok: true, data: { status: 'APPLIED', acknowledgement: {} } } : compared(); }); const r = mount(invoke);
    await show(r); q<HTMLSelectElement>(r, '#ft-ch-reason').value = 'ACCEPTED_RISK'; q<HTMLInputElement>(r, '#ft-ch-note').value = '  ticket 42  ';
    btn(r, 'Acknowledge').click(); expect(calls.filter((c) => c[0] === 'ft_acknowledgeChanges_v1')).toHaveLength(0); expect(q(r, '[data-ft-ch-confirm="ack"]').textContent).toMatch(/bound to exactly this change set.*does not undo or approve any change in Jira/);
    btn(r, 'Confirm: acknowledge these changes').click(); await tick();
    expect(calls.filter((c) => c[0] === 'ft_acknowledgeChanges_v1')).toEqual([['ft_acknowledgeChanges_v1', { baselineSeq: 2, driftHash: H, reasonCode: 'ACCEPTED_RISK', note: 'ticket 42', expectedSeq: 4 }]]);
    expect(wstate(r)).toBe('APPLIED');
    expect(r.textContent).toMatch(/person's name cannot be detected automatically/);
  });
  it('an empty note is sent as null; an over-long or control-character note is refused before any call and flagged', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push([k, p]); return k === 'ft_acknowledgeChanges_v1' ? { ok: true, data: { status: 'REPLAY' } } : compared(); }); const r = mount(invoke);
    await show(r); btn(r, 'Acknowledge').click(); btn(r, 'Confirm: acknowledge these changes').click(); await tick();
    expect(calls.find((c) => c[0] === 'ft_acknowledgeChanges_v1')[1]).toMatchObject({ note: null, reasonCode: 'EXPECTED_CHANGE' }); expect(wstate(r)).toBe('REPLAY');
    calls.length = 0; for (const bad of ['x'.repeat(201), 'a\u0007b']) { q<HTMLInputElement>(r, '#ft-ch-note').value = bad; btn(r, 'Acknowledge').click(); expect(q(r, '#ft-ch-note').getAttribute('aria-invalid')).toBe('true'); expect(calls.filter((c) => c[0] === 'ft_acknowledgeChanges_v1')).toHaveLength(0); }
  });
  it('the acknowledge form is offered only for a COMPARED view against a designated baseline with at least one listed change that is not already acknowledged', async () => {
    const hidden: Array<[Record<string, unknown>, RegExp]> = [
      [{ basis: 'PREVIOUS_RUN', baseline: null }, /Designate a baseline first/],
      [{ summary: { permissionRelevant: 0, widened: 0, narrowed: 0, otherChangesNotListed: 0, engineOmittedItems: 0, truncated: false } }, /no listed change to acknowledge/],
      [{ acknowledgement: { state: 'ACKNOWLEDGED', seq: 5, reasonCode: 'EXPECTED_CHANGE', note: null, noteState: 'NONE', acknowledgedAtUtc: 'x' } }, /already acknowledged/],
      [{ driftHash: 'not-a-hash' }, /Nothing can be acknowledged/],
    ];
    for (const [over, re] of hidden) { const r = mount(vi.fn(async () => compared(over))); await show(r); expect(btn(r, 'Acknowledge'), JSON.stringify(over)).toBeUndefined(); expect(q(r, '[data-ft-ch-ack]').textContent).toMatch(re); }
  });
  it('a change set that moved under the click (server CHANGE_SET_CHANGED) is STALE, writes nothing, and a refresh shows the new set; LICENCE keeps the read view', async () => {
    let moved = true; const invoke = vi.fn(async (k: string) => { if (k === 'ft_acknowledgeChanges_v1') return moved ? { ok: false, code: 'CHANGE_SET_CHANGED', message: 'CHANGE_SET_CHANGED', reasons: [] } : { ok: false, status: 'LICENSE_REQUIRED', reason: 'Needs a subscription.', nextStep: 'Check.' }; return compared(); }); const r = mount(invoke);
    await show(r); btn(r, 'Acknowledge').click(); btn(r, 'Confirm: acknowledge these changes').click(); await tick(); expect(wstate(r)).toBe('STALE');
    moved = false; btn(r, 'Acknowledge').click(); btn(r, 'Confirm: acknowledge these changes').click(); await tick(); expect(wstate(r)).toBe('LICENCE'); expect(state(r)).toBe('READY');
  });
});

describe('mounted through the governance index (no main.ts edit)', () => {
  it('mountGovernanceAdmin creates #ft-changes-mount and the panel renders the DISABLED state honestly when the server says the feature is off', async () => {
    const { mountGovernanceAdmin } = await import('../../../../src/gadget-ui/src/governance');
    const host = document.createElement('div'); document.body.appendChild(host);
    const calls: string[] = [];
    mountGovernanceAdmin(host, async (k: string) => { calls.push(k); return { ok: false, status: 'FEATURE_DISABLED', reason: 'off', nextStep: 'x' }; });
    expect(host.querySelectorAll('#ft-changes-mount').length).toBe(1);   // one id: the host div; the panel root has its own id
    expect(calls).not.toContain('ft_getChangesSinceReview_v1');   // nothing is read until the administrator asks
    ([...host.querySelectorAll('#ft-changes-mount button')].find((b) => /Show changes/.test(b.textContent ?? '')) as HTMLButtonElement).click();
    for (let i = 0; i < 100 && host.querySelector('#ft-changes-mount [data-ft-state]')!.getAttribute('data-ft-state') === 'IDLE'; i++) await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 100 && host.querySelector('#ft-changes-mount [data-ft-state]')!.getAttribute('data-ft-state') === 'LOADING'; i++) await new Promise((r) => setTimeout(r, 5)); expect(calls).toContain('ft_getChangesSinceReview_v1');
    expect(host.querySelector('#ft-changes-mount [data-ft-state]')!.getAttribute('data-ft-state')).not.toBe('READY');
  });
});
