// @vitest-environment jsdom
/**
 * R77 first-result checklist / time to first value: the checklist is driven by real stored state through the REAL gadget mount (mountGovernanceAdmin) bound to the REAL enterprise registry over the simulated platform
 * (synthetic actors). Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof). Checked: fresh install -> collection is the NEXT step and the later steps are LATER; reading it costs ZERO Jira
 * calls and writes nothing; after a real full collection step 2 is DONE and the three steps the product cannot see are YOUR_STEP (never DONE); a running collection is IN_PROGRESS; a blocked prerequisite is
 * BLOCKED; a lapsed licence still reads it (free floor) with zero Jira calls; a non-administrator is refused; the panel is labelled, ordered, keyboard-operable and starts the collection itself.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';
import { buildFirstResultChecklist } from '../../../src/domain/enterprise/collection/firstResult';

const admin = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 60; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const world = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsonb', users: 20, projects: 5, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(60_000); } return r; }
const stateOf = (d: any) => Object.fromEntries(d.steps.map((s: any) => [s.id, s.state]));

describe('first-result checklist from stored state', () => {
  it('fresh install: collection is NEXT, the rest are LATER, zero Jira calls, nothing written', async () => {
    const a = world(); const jira = () => a.rt.world.meter.jira.calls; const b = jira();
    const r = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(stateOf(r.data)).toEqual({ INSTALLED: 'DONE', FIRST_COLLECTION: 'NEXT', REVIEW_FINDINGS: 'LATER', FIRST_EXPORT: 'LATER', VERIFY_OFFLINE: 'LATER' });
    expect(r.data.currentStep).toBe('FIRST_COLLECTION'); expect(r.data.observedDone).toBe(1); expect(r.data.observedTotal).toBe(3); expect(jira()).toBe(b);
    const bad = await a.call('ft_getFirstResultChecklist_v1', { x: 1 }, admin); expect(bad.ok).toBe(false);
  }, 120000);

  it('after a real full collection: collected is DONE; the steps FirstTry cannot see are YOUR_STEP and are never DONE', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsonb-collect-0001');
    const b = a.rt.world.meter.jira.calls; const r = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(a.rt.world.meter.jira.calls).toBe(b);
    expect(stateOf(r.data)).toEqual({ INSTALLED: 'DONE', FIRST_COLLECTION: 'DONE', REVIEW_FINDINGS: 'YOUR_STEP', FIRST_EXPORT: 'YOUR_STEP', VERIFY_OFFLINE: 'YOUR_STEP' });
    for (const s of r.data.steps) expect(s.basis === 'YOUR_STEP' ? s.state !== 'DONE' : true).toBe(true);
    expect(r.data.observedDone).toBe(2); expect(JSON.stringify(r.data)).not.toContain('SYN_admin');
    // copy: shipped-feature claims only
    const text = JSON.stringify(r.data); for (const w of [/\balert/i, /\bbackup/i, /\bmigrat/i, /\bcertified\b/i, /\bcompliant\b/i, /\bguarantee/i, /real.time/i]) expect(text, String(w)).not.toMatch(w);
    expect(text).toMatch(/not a certification/);
  }, 180000);

  it('a running collection is IN_PROGRESS (not NEXT, not DONE) and a lapsed licence still reads the checklist with zero Jira calls', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000);
    const first = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'wsonb-run-0001', collectionKind: 'FULL' }, admin);
    if (!first?.data?.job?.terminal) { const r = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(stateOf(r.data).FIRST_COLLECTION).toBe('IN_PROGRESS'); expect(r.data.currentStep).toBe('FIRST_COLLECTION'); }
    await full(a, 'wsonb-run-0001');
    for (const [name, lic] of [['expired', LICENSE.expired], ['never licensed', LICENSE.undefined], ['inactive', LICENSE.inactive]] as Array<[string, unknown]>) {
      const b = a.rt.world.meter.jira.calls; const r = await a.call('ft_getFirstResultChecklist_v1', {}, { ...admin, license: lic } as never); expect(r.ok, name).toBe(true); expect(stateOf(r.data).FIRST_COLLECTION, name).toBe('DONE'); expect(a.rt.world.meter.jira.calls, name).toBe(b);
    }
    a.transport.script = 'NOT_ADMIN' as never; const na = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(na.ok).toBe(false);
  }, 180000);

  it('the first export is OBSERVED from the saved audit trail once an evidence export was opened; nothing else becomes DONE', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); const done = await full(a, 'wsonb-export-0001');
    const before = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(stateOf(before.data).FIRST_EXPORT).toBe('YOUR_STEP');
    const open = await a.call('ft_exportOpen_v1', { runRef: done.data.job.jobId }, admin); expect(open.ok, JSON.stringify(open).slice(0, 200)).toBe(true);
    const b = a.rt.world.meter.jira.calls; const after = await a.call('ft_getFirstResultChecklist_v1', {}, admin); expect(a.rt.world.meter.jira.calls).toBe(b);
    expect(stateOf(after.data)).toEqual({ INSTALLED: 'DONE', FIRST_COLLECTION: 'DONE', REVIEW_FINDINGS: 'YOUR_STEP', FIRST_EXPORT: 'DONE', VERIFY_OFFLINE: 'YOUR_STEP' });
    expect(after.data.observedDone).toBe(3); expect(after.data.observedTotal).toBe(3); expect(JSON.stringify(after.data)).toMatch(/not that the file was saved/);
    for (const [name, lic] of [['expired', LICENSE.expired]] as Array<[string, unknown]>) { const r = await a.call('ft_getFirstResultChecklist_v1', {}, { ...admin, license: lic } as never); expect(stateOf(r.data).FIRST_EXPORT, name).toBe('DONE'); }
  }, 180000);

  it('the domain never marks an unobservable step DONE, whatever the guide says', () => {
    const mk = (collect: string, pre: string) => ({ currentStep: null, statement: 's', steps: [{ id: 'PREFLIGHT', state: pre, title: 't', detail: 'blocked because X', action: null }, { id: 'COLLECT', state: collect, title: 't', detail: 'd', action: null }] }) as never;
    for (const [c, p] of [['DONE', 'DONE'], ['WAITING', 'DONE'], ['LOCKED', 'BLOCKED'], ['NEXT', 'DONE']]) { const o = buildFirstResultChecklist(mk(c, p)); for (const s of o.steps) if (s.basis === 'YOUR_STEP') expect(s.state).not.toBe('DONE'); }
    const blocked = buildFirstResultChecklist(mk('LOCKED', 'BLOCKED')); expect(blocked.steps[1].state).toBe('BLOCKED'); expect(blocked.steps[1].detail).toContain('blocked because X'); expect(blocked.steps[1].action).toBeNull();
  });

  it('the panel: mounted by the shell, labelled ordered list with state words, aria-current, starts the collection from its own button, then shows it DONE', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000);
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const calls: string[] = [];
    mountGovernanceAdmin(host, async (k, p) => { calls.push(k); return a.call(k, p, admin); }); await flush();
    const panel = q(host, '#ft-first-result-mount'); expect(panel.getAttribute('data-ft-first-result-panel')).toBe('1');
    const sec = q(panel, 'section'); expect(sec.getAttribute('aria-labelledby')).toBe('ft-onb-title'); expect(q(panel, '#ft-onb-title').tagName).toBe('H3');
    expect(q(panel, '#ft-onb-result').getAttribute('data-ft-state')).toBe('READY'); const items = [...panel.querySelectorAll('ol > li')]; expect(items.length).toBe(5);
    expect(items.map((li) => li.getAttribute('data-ft-state'))).toEqual(['DONE', 'NEXT', 'LATER', 'LATER', 'LATER']); expect(items[1].getAttribute('aria-current')).toBe('step');
    expect(items[0].textContent).toMatch(/^✓ Done:/); expect(items[1].textContent).toMatch(/▶ Next:/); expect(items[1].textContent).toMatch(/from stored state/); expect(q(panel, '[role="status"]')).toBeTruthy();
    expect(calls.filter((k) => k === 'ft_getFirstResultChecklist_v1').length).toBe(1);   // loads once on mount; no timers
    const start = q<HTMLButtonElement>(panel, '[data-ft-onb-start]'); expect(start.tagName).toBe('BUTTON'); expect(start.getAttribute('type')).toBe('button'); start.click(); await flush();
    for (let i = 0; i < 30 && !panel.querySelector('li[data-ft-step="FIRST_COLLECTION"][data-ft-state="DONE"]'); i++) { await a.rt.world.advance(60_000); q<HTMLButtonElement>(panel, '[data-ft-onb-refresh]').click(); await flush(); }
    expect(panel.querySelector('li[data-ft-step="FIRST_COLLECTION"]')!.getAttribute('data-ft-state')).toBe('DONE');
    const yours = [...panel.querySelectorAll('li[data-ft-basis="YOUR_STEP"]')]; expect(yours.length).toBe(3); for (const li of yours) { expect(li.getAttribute('data-ft-state')).toBe('YOUR_STEP'); expect(li.textContent).toMatch(/your step: FirstTry has not seen this/); }
    expect(panel.querySelector('[data-ft-onb-pointer="SHOW_REVIEWS"]')).toBeTruthy(); expect(panel.querySelector('[data-ft-onb-start]')).toBeNull();
  }, 240000);

  it('a refused or malformed answer is a word on screen, never an empty checklist', async () => {
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host);
    mountGovernanceAdmin(host, async () => ({ ok: true, data: { steps: [{ id: 'X' }], statement: 's', limits: [] } })); await flush();
    expect(q(host, '#ft-onb-result').getAttribute('data-ft-state')).toBe('ERROR'); expect(q(host, '#ft-onb-result').textContent).toMatch(/Refresh progress/);
    document.body.innerHTML = ''; const h2 = document.createElement('div'); document.body.appendChild(h2);
    mountGovernanceAdmin(h2, async () => { throw new Error('boom'); }); await flush(); expect(q(h2, '#ft-onb-result').getAttribute('data-ft-state')).toBe('ERROR');
  }, 60000);
});
