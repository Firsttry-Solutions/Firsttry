// @vitest-environment jsdom
/**
 * R77 WS5 (campaign detail mount): the campaign detail panel is render + call only over ft_campList_v1 / Get / Progress / Completion / VerifyIntegrity (reads) and ft_campRevise_v1 /
 * ft_campAdvanceRecurrence_v1 (conditional writes). Every state is a distinct WORD (never colour alone), nothing is requested until asked, every write needs an explicit confirmation, a late answer for a
 * campaign that is no longer open is ignored, and the copy makes no certification, signature or completion claim the records do not carry.
 */
import { describe, it, expect, vi } from 'vitest';
import { mountCampaignDetailPanel } from '../../../../src/gadget-ui/src/governance/campaignDetailPanel';
import { mountGovernanceAdmin } from '../../../../src/gadget-ui/src/governance/index';

const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const ID = (n: number) => `cmp_${n.toString(16).padStart(32, '0')}`;
const HASH = 'ab'.repeat(32);
const mount = (invoke: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const api = mountCampaignDetailPanel(host, invoke); return { host, api }; };
const lstate = (h: ParentNode) => q(h, '[data-ft-cd-list]').getAttribute('data-ft-state');
const wstate = (h: ParentNode) => q(h, '[data-ft-write-state]').getAttribute('data-ft-write-state');
const vstate = (h: ParentNode) => q(h, '[data-ft-verify-state]').getAttribute('data-ft-verify-state');
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const confirmYes = async (h: ParentNode) => { q<HTMLButtonElement>(h, '[data-ft-confirm-yes]').click(); await flush(); };

const summary = (over: Record<string, any> = {}) => ({ campaignId: ID(1), campaignKey: 'q4-review', revision: 1, status: 'ACTIVE', version: 3, template: { templateId: 'quarterly', version: 1 }, period: { startUtc: '2026-12-01T00:00:00.000Z', endUtc: '2027-03-01T00:00:00.000Z', dueAtUtc: '2026-12-15T00:00:00.000Z' }, isPastDue: false, series: null, evidence: { snapshotId: 's', contentHash: HASH, collectedAtUtc: '2026-12-09T10:00:00.000Z', coverageOverall: 'COMPLETE', legacy: false, collectionContext: 'x' }, counts: { itemCount: 4, reviewableCount: 3, notReviewableCount: 1, materialized: 4 }, rebasedFromCampaignId: null, attributionGuarantee: 'NO_PERSON_REFERENCES', ...over });
const progress = (over: Record<string, any> = {}) => ({ campaignId: ID(1), status: 'ACTIVE', version: 3, asOfUtc: '2026-12-10T00:00:00.000Z', itemCount: 4, itemsRead: 4, byStatus: { NOT_REVIEWABLE: 1, UNASSIGNED: 1, ASSIGNED: 1, DECIDED_AWAITING_APPROVAL: 0, DEFERRED: 0, COMPLETE: 1 }, overdueCount: 0, completion: { met: false, unmet: ['ITEMS_NOT_COMPLETE:2'] }, detail: { byAssignee: [{ assignee: { kind: 'ROLE_SLOT', ref: 'REVIEWER' }, assigned: 2, complete: 1, awaitingApproval: 0, deferred: 0, overdue: 0 }], overdueItemIds: [] }, ...over });
const completion = (met: boolean, unmet: string[] = []) => ({ campaignId: ID(1), status: 'ACTIVE', version: 3, asOfUtc: '2026-12-10T00:00:00.000Z', itemCount: 4, completion: { met, unmet } });
const okList = (items: any[], nextCursor: string | null = null) => ({ ok: true, data: { items, nextCursor, total: null, truncated: nextCursor !== null } });
const row = (n: number, over: Record<string, any> = {}) => summary({ campaignId: ID(n), campaignKey: `camp-${n}`, ...over });

/** A router over the read keys; `over` replaces any key. */
const router = (over: Record<string, any> = {}, log: any[] = []) => vi.fn(async (k: string, p: any) => {
  log.push([k, p]); const o = over[k]; if (o !== undefined) return typeof o === 'function' ? o(p) : o;
  switch (k) {
    case 'ft_campList_v1': return okList([summary()]);
    case 'ft_campGet_v1': return { ok: true, data: summary() };
    case 'ft_campProgress_v1': return { ok: true, data: progress() };
    case 'ft_campCompletion_v1': return { ok: true, data: completion(false, ['ITEMS_NOT_COMPLETE:2']) };
    case 'ft_campVerifyIntegrity_v1': return { ok: true, data: { ok: true, problems: [] } };
    default: return { ok: false, code: 'INPUT_INVALID' };
  }
});
const openFirst = async (invoke: any) => { const m = mount(invoke); q<HTMLButtonElement>(m.host, '[data-ft-cd-run]').click(); await flush(); btn(m.host, 'Show details').click(); await flush(); return m; };

describe('campaign detail panel: structure, accessibility, honest copy', () => {
  it('is a labelled section, requests nothing on mount, has only type=button buttons, and states what the reads are not', () => {
    const invoke = vi.fn(); const { host } = mount(invoke);
    expect(q(host, 'section').getAttribute('aria-labelledby')).toBe('ft-cd-title'); expect(q(host, '#ft-cd-title').tagName).toBe('H3'); expect(lstate(host)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of host.querySelectorAll('button')) expect(b.type).toBe('button');
    const t = host.textContent ?? '';
    expect(t).toMatch(/not a certification, an audit opinion or a signature/); expect(t).toMatch(/a met criterion does not complete the campaign/); expect(t).toMatch(/Reading needs no subscription/); expect(t).toMatch(/otherwise it is refused and nothing is written/); expect(t).toMatch(/Nothing is read from Jira and nothing in Jira is changed/);
    expect(t).not.toMatch(/\b(compliant|certified|guarantee|tamper-proof|immutable|verified provenance|passed)\b/i);
    expect(q(host, '[data-ft-cd-status]').getAttribute('role')).toBe('status'); expect(q(host, '[data-ft-write-state]').getAttribute('role')).toBe('status');
  });
  it('is mounted by the governance shell in its own host and a failure elsewhere does not stop it', () => {
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host);
    mountGovernanceAdmin(host, vi.fn(async () => ({ ok: false })));
    const mountHost = q(host, '#ft-campaign-detail-mount'); expect(mountHost.querySelector('[data-ft-campaign-detail-panel]') ?? mountHost.getAttribute('data-ft-campaign-detail-panel')).not.toBeNull(); expect(q(mountHost, '[data-ft-cd-run]').textContent).toBe('Show campaigns');
  });
});

describe('campaign list states', () => {
  it('LOADING then READY with one bounded read; each row is a labelled button naming the campaign and state', async () => {
    let release: (v: unknown) => void = () => undefined; const invoke = vi.fn(() => new Promise((r) => { release = r; })); const { host } = mount(invoke);
    q<HTMLButtonElement>(host, '[data-ft-cd-run]').click(); expect(lstate(host)).toBe('LOADING'); expect(invoke).toHaveBeenCalledWith('ft_campList_v1', { limit: 25 });
    release(okList([summary(), row(2, { status: 'CANCELLED', revision: 2 })])); await flush();
    expect(lstate(host)).toBe('READY'); const lis = host.querySelectorAll('[data-ft-cd-campaigns] li'); expect(lis.length).toBe(2); expect(lis[1].textContent).toMatch(/camp-2 · revision 2 · CANCELLED/);
    expect(btn(host, 'Show details').getAttribute('aria-label')).toBe('Show details of campaign q4-review, revision 1, ACTIVE'); expect(q(host, '[data-ft-cd-status]').textContent).toMatch(/2 campaign\(s\) shown/);
  });
  it('PARTIAL offers the next page with the cursor; EMPTY is not an all-clear', async () => {
    const calls: any[] = []; const invoke = vi.fn(async (k: string, p: any) => { calls.push(p); return p.cursor ? okList([row(2)]) : okList([summary()], 'c1'); }); const { host } = mount(invoke);
    q<HTMLButtonElement>(host, '[data-ft-cd-run]').click(); await flush(); expect(lstate(host)).toBe('PARTIAL'); expect(host.textContent).toMatch(/Partial: more campaigns exist than are shown/);
    btn(host, 'Show more campaigns').click(); await flush(); expect(calls[1]).toEqual({ limit: 25, cursor: 'c1' }); expect(host.querySelectorAll('[data-ft-cd-campaigns] li').length).toBe(2); expect(lstate(host)).toBe('READY');
    const h2 = mount(vi.fn(async () => okList([]))).host; q<HTMLButtonElement>(h2, '[data-ft-cd-run]').click(); await flush(); expect(lstate(h2)).toBe('EMPTY'); expect(h2.textContent).toMatch(/Nothing here yet: .*says nothing about whether a review took place/);
  });
  it('LICENCE, UNAUTHORISED and ERROR (thrown, transient) are distinct words; only ERROR offers a retry', async () => {
    const run = async (inv: any) => { const { host } = mount(inv); q<HTMLButtonElement>(host, '[data-ft-cd-run]').click(); await flush(); return host; };
    const h1 = await run(vi.fn(async () => ({ ok: false, code: 'LICENSE_REQUIRED' }))); expect(lstate(h1)).toBe('LICENCE'); expect(h1.textContent).toMatch(/Subscription needed: /); expect(btn(h1, 'Try again')).toBeUndefined();
    const h2 = await run(vi.fn(async () => ({ ok: false, code: 'AUTH_DENIED', reasons: ['NOT_ADMINISTRATOR'] }))); expect(lstate(h2)).toBe('UNAUTHORISED'); expect(h2.textContent).toMatch(/Jira administrator permission is required/); expect(btn(h2, 'Try again')).toBeUndefined();
    let n = 0; const h3 = await run(vi.fn(async () => { n++; if (n === 1) throw new Error('x'); if (n === 2) return { ok: false, status: 'ERROR', retryable: true }; return okList([summary()]); }));
    expect(lstate(h3)).toBe('ERROR'); btn(h3, 'Try again').click(); await flush(); expect(lstate(h3)).toBe('ERROR'); btn(h3, 'Try again').click(); await flush(); expect(lstate(h3)).toBe('READY');
  });
});

describe('campaign detail: summary, progress, completion', () => {
  it('reads exactly Get, Progress and Completion for the chosen campaign; every part is a labelled region with words, tables have captions and column/row headers', async () => {
    const log: any[] = []; const { host } = await openFirst(router({}, log)); const reads = log.filter(([k]) => ['ft_campGet_v1', 'ft_campProgress_v1', 'ft_campCompletion_v1'].includes(k));
    expect(reads.map(([k, p]) => [k, p])).toEqual([['ft_campGet_v1', { campaignId: ID(1) }], ['ft_campProgress_v1', { campaignId: ID(1) }], ['ft_campCompletion_v1', { campaignId: ID(1) }]]);
    const region = q(host, '[data-ft-cd-region]'); expect(region.getAttribute('aria-labelledby')).toBe('ft-cd-detail-title'); expect(document.activeElement).toBe(region); expect(q(host, '#ft-cd-detail-title').textContent).toBe('Campaign q4-review, revision 1');
    expect(q(host, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('READY'); const s = q(host, '[data-ft-cd-summary]').textContent ?? '';
    expect(s).toMatch(/State:ACTIVE/); expect(s).toMatch(/4 in total: 3 reviewable, 1 not reviewable/); expect(s).toMatch(/not part of a recurring series/); expect(s).toMatch(/No person is recorded in this campaign/); expect(q(host, '[data-ft-cd-evidence-hash]').textContent).toBe(HASH);
    expect(q(host, '[data-ft-cd-progress]').getAttribute('data-ft-state')).toBe('READY'); const tbl = host.querySelectorAll('[data-ft-cd-progress] table'); expect(tbl.length).toBe(2);
    for (const t of tbl) { expect(t.querySelector('caption')).not.toBeNull(); expect(t.querySelectorAll('th[scope="col"]').length).toBeGreaterThan(1); expect(t.querySelectorAll('tbody th[scope="row"]').length).toBeGreaterThan(0); }
    expect(q(host, '[data-ft-cd-progress]').textContent).toMatch(/Decided, awaiting approval/); expect(q(host, '[data-ft-cd-progress]').textContent).toMatch(/Slot REVIEWER/);
    expect(q(host, '[data-ft-cd-completion]').getAttribute('data-ft-state')).toBe('READY'); expect(q(host, '[data-ft-completion]').getAttribute('data-ft-completion')).toBe('NOT_MET'); expect(q(host, '[data-ft-completion]').textContent).toMatch(/^NOT MET/); expect(q(host, '[data-ft-cd-completion] ul').textContent).toMatch(/2 item\(s\) still need a decision and approval/);
  });
  it('MET is a word, and says the campaign is not completed by it; PARTIAL is said for an incomplete read and for incomplete evidence; reviewers see no per-assignee table', async () => {
    const { host } = await openFirst(router({ ft_campCompletion_v1: { ok: true, data: completion(true) }, ft_campGet_v1: { ok: true, data: summary({ evidence: { ...summary().evidence, coverageOverall: 'PARTIAL', legacy: true } }) }, ft_campProgress_v1: { ok: true, data: progress({ itemsRead: 2, detail: null }) } }));
    expect(q(host, '[data-ft-completion]').getAttribute('data-ft-completion')).toBe('MET'); expect(q(host, '[data-ft-completion]').textContent).toMatch(/not completed until you mark it complete in the campaigns section/); expect(host.querySelector('[data-ft-cd-completion] ul')).toBeNull();
    expect(q(host, '[data-ft-cd-progress] [data-ft-state="PARTIAL"]').textContent).toMatch(/^Partial: not every item was read/); expect(q(host, '[data-ft-cd-summary] [data-ft-state="PARTIAL"]').textContent).toMatch(/did not cover everything/); expect(q(host, '[data-ft-cd-summary]').textContent).toMatch(/older format, indicative only/);
    expect(host.querySelectorAll('[data-ft-cd-progress] table').length).toBe(1); expect(q(host, '[data-ft-cd-progress]').textContent).toMatch(/shown to administrators and approvers only/);
  });
  it('each part fails on its own: NOT_FOUND, LICENCE, UNAUTHORISED and ERROR (with retry) are words; the others still show', async () => {
    const { host } = await openFirst(router({ ft_campGet_v1: { ok: false, code: 'CAMPAIGN_NOT_FOUND' }, ft_campProgress_v1: { ok: false, code: 'LICENSE_REQUIRED' }, ft_campCompletion_v1: { ok: false, code: 'AUTH_DENIED', reasons: ['ROLE_NOT_ASSIGNED'] } }));
    expect(q(host, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('NOT_FOUND'); expect(q(host, '[data-ft-cd-summary]').textContent).toMatch(/^Not found: That campaign was not found/);
    expect(q(host, '[data-ft-cd-progress]').getAttribute('data-ft-state')).toBe('LICENCE'); expect(q(host, '[data-ft-cd-completion]').getAttribute('data-ft-state')).toBe('UNAUTHORISED');
    expect(host.querySelector('[data-ft-cd-verify]')?.children.length).toBe(0); expect(host.querySelector('[data-ft-cd-writes]')?.children.length).toBe(0); expect(q(host, '[data-ft-cd-status]').textContent).toBe('The campaign could not be shown.');
    let n = 0; const h2 = (await openFirst(router({ ft_campProgress_v1: () => { n++; return n === 1 ? { ok: false, status: 'ERROR', retryable: true } : { ok: true, data: progress() }; } }))).host;
    expect(q(h2, '[data-ft-cd-progress]').getAttribute('data-ft-state')).toBe('ERROR'); expect(q(h2, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('READY'); btn(h2, 'Try again').click(); await flush(); expect(q(h2, '[data-ft-cd-progress]').getAttribute('data-ft-state')).toBe('READY');
  });
  it('a thrown read is an ERROR in that part, not a crash; a late answer for a campaign that is no longer open is ignored', async () => {
    const { host } = await openFirst(router({ ft_campGet_v1: () => { throw new Error('x'); } })); expect(q(host, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('ERROR');
    const late: Array<(v: unknown) => void> = []; const inv = vi.fn(async (k: string, p: any) => { if (k === 'ft_campList_v1') return okList([row(1), row(2)]); if (k === 'ft_campGet_v1') return p.campaignId === ID(1) ? new Promise((r) => late.push(r)) : { ok: true, data: row(2) }; if (k === 'ft_campProgress_v1') return { ok: true, data: progress({ campaignId: p.campaignId }) }; if (k === 'ft_campCompletion_v1') return { ok: true, data: completion(false) }; return { ok: false }; });
    const m = mount(inv); q<HTMLButtonElement>(m.host, '[data-ft-cd-run]').click(); await flush(); const [b1, b2] = [...m.host.querySelectorAll<HTMLButtonElement>('[data-ft-cd-campaigns] button')]; b1.click(); await flush(); b2.click(); await flush();
    late[0]({ ok: true, data: row(1) }); await flush(); expect(q(m.host, '#ft-cd-detail-title').textContent).toBe('Campaign camp-2, revision 1');
  });
});

describe('record check (ft_campVerifyIntegrity_v1)', () => {
  it('is IDLE until pressed; WORKING disables the button; CONSISTENT says what it is not; sends no hash when none is entered', async () => {
    let release: (v: unknown) => void = () => undefined; const log: any[] = []; const { host } = await openFirst(router({ ft_campVerifyIntegrity_v1: () => new Promise((r) => { release = r; }) }, log));
    expect(vstate(host)).toBe('IDLE'); expect(log.some(([k]) => k === 'ft_campVerifyIntegrity_v1')).toBe(false); expect(q(host, '#ft-cd-expected').getAttribute('aria-describedby')).toBe('ft-cd-expected-help'); expect(q(host, 'label[for="ft-cd-expected"]')).not.toBeNull();
    const go = btn(host, 'Check stored records'); go.click(); expect(vstate(host)).toBe('WORKING'); expect(go.disabled).toBe(true); expect(go.getAttribute('aria-busy')).toBe('true'); go.click();
    expect(log.filter(([k]) => k === 'ft_campVerifyIntegrity_v1')).toEqual([['ft_campVerifyIntegrity_v1', { campaignId: ID(1) }]]);
    release({ ok: true, data: { ok: true, problems: [] } }); await flush(); expect(vstate(host)).toBe('CONSISTENT'); expect(q(host, '[data-ft-verify-state]').textContent).toMatch(/^CONSISTENT: .*not a certification or a signature/); expect(go.disabled).toBe(false);
  });
  it('PROBLEMS lists every problem in words (alert), and passes a valid expected hash; an invalid hash is refused locally with focus and aria-invalid', async () => {
    const log: any[] = []; const { host } = await openFirst(router({ ft_campVerifyIntegrity_v1: { ok: true, data: { ok: false, problems: ['BOUND_EVIDENCE_DIFFERS_FROM_EXPECTED', 'ITEM_RECORD_MISSING', 'SOMETHING_NEW'] } } }, log));
    const inp = q<HTMLInputElement>(host, '#ft-cd-expected'); inp.value = 'XYZ'; btn(host, 'Check stored records').click(); expect(inp.getAttribute('aria-invalid')).toBe('true'); expect(document.activeElement).toBe(inp); expect(vstate(host)).toBe('IDLE'); expect(q(host, '[data-ft-verify-state]').textContent).toMatch(/^Check this: /); expect(log.some(([k]) => k === 'ft_campVerifyIntegrity_v1')).toBe(false);
    inp.value = HASH; btn(host, 'Check stored records').click(); await flush(); expect(inp.hasAttribute('aria-invalid')).toBe(false); expect(log.find(([k]) => k === 'ft_campVerifyIntegrity_v1')[1]).toEqual({ campaignId: ID(1), expectedEvidenceHash: HASH });
    expect(vstate(host)).toBe('PROBLEMS'); expect(q(host, '[data-ft-verify-state]').getAttribute('role')).toBe('alert'); expect(q(host, '[data-ft-verify-state]').textContent).toMatch(/^PROBLEMS FOUND: 3 problem\(s\)\. Do not rely on this campaign/);
    const items = [...host.querySelectorAll('[data-ft-cd-problems] li')].map((l) => l.textContent); expect(items[0]).toMatch(/not the evidence hash you entered/); expect(items[1]).toMatch(/review item that the campaign lists is missing/); expect(items[2]).toBe('SOMETHING_NEW');
  });
  it('LICENCE, UNAUTHORISED, NOT_FOUND and ERROR (thrown) are distinct words and the button is usable again', async () => {
    const t = async (r: any) => { const { host } = await openFirst(router({ ft_campVerifyIntegrity_v1: r })); btn(host, 'Check stored records').click(); await flush(); return host; };
    expect(vstate(await t({ ok: false, code: 'LICENSE_REQUIRED' }))).toBe('LICENCE'); expect(vstate(await t({ ok: false, code: 'DENIED:ROLE_NOT_ASSIGNED' }))).toBe('UNAUTHORISED'); expect(vstate(await t({ ok: false, code: 'CAMPAIGN_NOT_FOUND' }))).toBe('NOT_FOUND');
    const h = await t(() => { throw new Error('x'); }); expect(vstate(h)).toBe('ERROR'); expect(q(h, '[data-ft-verify-state]').textContent).toMatch(/Nothing was changed/); expect(btn(h, 'Check stored records').disabled).toBe(false);
    const h2 = await t({ ok: false, status: 'ERROR', retryable: true }); expect(vstate(h2)).toBe('ERROR');
  });
});

describe('conditional writes: revise on newer evidence', () => {
  const rev = (over: any = {}) => ({ ok: true, data: { result: { campaignId: ID(9), revision: 2, priorCancelled: true }, replay: false, ...over } });
  it('asks first naming what changes; Cancel writes nothing and returns focus; Confirm sends exactly {campaignId, requestId}, then shows the new revision', async () => {
    const log: any[] = []; const { host } = await openFirst(router({ ft_campRevise_v1: rev(), ft_campGet_v1: (p: any) => ({ ok: true, data: p.campaignId === ID(9) ? summary({ campaignId: ID(9), revision: 2, rebasedFromCampaignId: ID(1) }) : summary() }) }, log));
    btn(host, 'Revise on newer evidence').click(); await flush(); const dlg = q(host, '[data-ft-confirm]'); expect(dlg.getAttribute('role')).toBe('alertdialog'); expect(dlg.textContent).toMatch(/creates revision 2 .* cancels revision 1 \(its records are kept\)/); expect(document.activeElement).toBe(q(dlg, '[data-ft-confirm-no]'));
    q<HTMLButtonElement>(dlg, '[data-ft-confirm-no]').click(); await flush(); expect(wstate(host)).toBe('IDLE'); expect(q(host, '[data-ft-write-state]').textContent).toMatch(/Cancelled\. Nothing was recorded/); expect(log.some(([k]) => k === 'ft_campRevise_v1')).toBe(false); expect(document.activeElement).toBe(btn(host, 'Revise on newer evidence'));
    btn(host, 'Revise on newer evidence').click(); await flush(); await confirmYes(host); await flush();
    const call = log.find(([k]) => k === 'ft_campRevise_v1'); expect(Object.keys(call[1]).sort()).toEqual(['campaignId', 'requestId']); expect(call[1].campaignId).toBe(ID(1)); expect(call[1].requestId).toMatch(/^rev-/);
    expect(wstate(host)).toBe('APPLIED'); expect(q(host, '[data-ft-write-state]').textContent).toMatch(/Revision 2 was created .*earlier revision is cancelled and its records are kept/); expect(q(host, '#ft-cd-detail-title').textContent).toBe('Campaign q4-review, revision 2'); expect(q(host, '[data-ft-cd-summary]').textContent).toMatch(/Revises:an earlier revision/);
  });
  it('a repeat after a lost answer reuses the same request id and is reported as a replay; a half-finished cancel is said plainly', async () => {
    const log: any[] = []; let n = 0; const { host } = await openFirst(router({ ft_campRevise_v1: () => { n++; if (n === 1) throw new Error('lost'); return rev({ replay: true }); } }, log));
    btn(host, 'Revise on newer evidence').click(); await flush(); await confirmYes(host); expect(wstate(host)).toBe('ERROR'); expect(q(host, '[data-ft-write-state]').textContent).toMatch(/not known whether it was saved/);
    btn(host, 'Revise on newer evidence').click(); await flush(); await confirmYes(host); await flush(); const ids = log.filter(([k]) => k === 'ft_campRevise_v1').map(([, p]) => p.requestId); expect(ids.length).toBe(2); expect(ids[0]).toBe(ids[1]);
    expect(wstate(host)).toBe('REPLAY'); expect(q(host, '[data-ft-write-state]').textContent).toMatch(/already recorded; nothing new was written/);
    const h2 = (await openFirst(router({ ft_campRevise_v1: rev({ result: { campaignId: ID(9), revision: 2, priorCancelled: false } }) }))).host; btn(h2, 'Revise on newer evidence').click(); await flush(); await confirmYes(h2); await flush();
    expect(q(h2, '[data-ft-write-state]').textContent).toMatch(/could not be cancelled yet .*repeating the request completes it/);
  });
  it('every refusal is a distinct word with the server sentence and states that nothing was recorded', async () => {
    const run = async (r: any) => { const { host } = await openFirst(router({ ft_campRevise_v1: r })); btn(host, 'Revise on newer evidence').click(); await flush(); await confirmYes(host); await flush(); return host; };
    const lic = await run({ ok: false, code: 'LICENSE_REQUIRED' }); expect(wstate(lic)).toBe('LICENCE'); expect(q(lic, '[data-ft-write-state]').textContent).toMatch(/^Not recorded: .*active FirstTry subscription/); expect(q(lic, '[data-ft-write-state]').getAttribute('role')).toBe('alert');
    const idn = await run({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect(wstate(idn)).toBe('IDENTITY'); expect(q(idn, '[data-ft-write-state]').textContent).toMatch(/not enabled for this installation/);
    const stale = await run({ ok: false, code: 'VERSION_CONFLICT', retryable: true }); expect(wstate(stale)).toBe('STALE'); expect(q(stale, '[data-ft-write-state]').textContent).toMatch(/Nothing was written\. Reload the campaign/);
    const nn = await run({ ok: false, code: 'EVIDENCE_NOT_NEWER' }); expect(wstate(nn)).toBe('REFUSED'); expect(q(nn, '[data-ft-write-state]').textContent).toMatch(/nothing to revise/);
    const done = await run({ ok: false, code: 'PRIOR_CAMPAIGN_COMPLETED' }); expect(wstate(done)).toBe('REFUSED'); expect(q(done, '[data-ft-write-state]').textContent).toMatch(/completed campaign cannot be revised/);
    const den = await run({ ok: false, code: 'AUTH_DENIED', reasons: ['NOT_ADMINISTRATOR'] }); expect(wstate(den)).toBe('REFUSED'); expect(q(den, '[data-ft-write-state]').textContent).toMatch(/Jira administrator permission/);
    const err = await run({ ok: false, status: 'ERROR', retryable: true }); expect(wstate(err)).toBe('ERROR'); expect(q(err, '[data-ft-write-state]').textContent).toMatch(/You can try again/);
  });
});

describe('conditional writes: prepare the next instance of a series', () => {
  const series = { seriesId: 'monthly', index: 0 };
  it('says plainly when the campaign is no series; a series asks first, sends exactly {campaignId}, and reports CREATED as a draft', async () => {
    const h0 = (await openFirst(router())).host; expect(h0.textContent).toMatch(/not part of a recurring series, so preparing a next instance will write nothing/);
    const log: any[] = []; const { host } = await openFirst(router({ ft_campGet_v1: { ok: true, data: summary({ series }) }, ft_campAdvanceRecurrence_v1: { ok: true, data: { result: { status: 'CREATED', campaignId: ID(7), index: 1, skipped: [], skippedCount: 0 }, replay: false } } }, log));
    expect(host.textContent).not.toMatch(/will write nothing/); expect(q(host, '[data-ft-cd-summary]').textContent).toMatch(/recurring series monthly, instance 0/);
    btn(host, 'Prepare the next instance').click(); await flush(); expect(q(host, '[data-ft-confirm]').textContent).toMatch(/not activated and nothing is assigned/); q<HTMLButtonElement>(host, '[data-ft-confirm-no]').click(); await flush(); expect(log.some(([k]) => k === 'ft_campAdvanceRecurrence_v1')).toBe(false);
    btn(host, 'Prepare the next instance').click(); await flush(); await confirmYes(host); await flush(); expect(log.find(([k]) => k === 'ft_campAdvanceRecurrence_v1')[1]).toEqual({ campaignId: ID(1) });
    expect(wstate(host)).toBe('APPLIED'); expect(q(host, '[data-ft-write-state]').textContent).toMatch(/Instance 1 was created as a draft/);
    expect(log.filter(([k]) => k === 'ft_campList_v1').length).toBe(2);   // the list is read again
  });
  it('NOT_A_SERIES, NOT_YET_DUE and UP_TO_DATE are NO_CHANGE in words; refusals use the same words as the other write', async () => {
    const run = async (r: any) => { const { host } = await openFirst(router({ ft_campGet_v1: { ok: true, data: summary({ series }) }, ft_campAdvanceRecurrence_v1: r })); btn(host, 'Prepare the next instance').click(); await flush(); await confirmYes(host); await flush(); return host; };
    const a = await run({ ok: true, data: { result: { status: 'NOT_A_SERIES' }, replay: false } }); expect(wstate(a)).toBe('NO_CHANGE'); expect(q(a, '[data-ft-write-state]').textContent).toMatch(/^Nothing was written: this campaign is not part of a recurring series/);
    const b = await run({ ok: true, data: { result: { status: 'NOT_YET_DUE', at: '2027-02-01T00:00:00.000Z' } } }); expect(q(b, '[data-ft-write-state]').textContent).toMatch(/not due until 2027-02-01/);
    const c = await run({ ok: true, data: { result: { status: 'UP_TO_DATE', at: '2027-03-01T00:00:00.000Z' } } }); expect(wstate(c)).toBe('NO_CHANGE'); expect(q(c, '[data-ft-write-state]').textContent).toMatch(/up to date; the next instance starts 2027-03-01/);
    expect(wstate(await run({ ok: false, code: 'LICENSE_REQUIRED' }))).toBe('LICENCE'); expect(wstate(await run({ ok: false, code: 'CLOCK_REGRESSION' }))).toBe('REFUSED'); expect(wstate(await run(() => { throw new Error('x'); }))).toBe('ERROR');
    const rp = await run({ ok: true, data: { result: { status: 'CREATED', campaignId: ID(7), index: 1, skipped: [], skippedCount: 0 }, replay: true } }); expect(wstate(rp)).toBe('REPLAY');
  });
  it('a double press while a write is in flight sends one request', async () => {
    let release: (v: unknown) => void = () => undefined; const log: any[] = []; const { host } = await openFirst(router({ ft_campGet_v1: { ok: true, data: summary({ series }) }, ft_campAdvanceRecurrence_v1: () => new Promise((r) => { release = r; }) }, log));
    btn(host, 'Prepare the next instance').click(); await flush(); await confirmYes(host); expect(wstate(host)).toBe('WORKING'); btn(host, 'Prepare the next instance').click(); await flush(); await confirmYes(host).catch(() => undefined);
    expect(log.filter(([k]) => k === 'ft_campAdvanceRecurrence_v1').length).toBe(1); release({ ok: true, data: { result: { status: 'UP_TO_DATE', at: '2027-03-01T00:00:00.000Z' } } }); await flush(); expect(wstate(host)).toBe('NO_CHANGE');
  });
});
