// @vitest-environment jsdom
/** OPS-JOURNEY gadget screens (R77): the whole journey driven by clicks in jsdom; the fake invoke is the REAL resolver module over the variant adapter and a SYNTHETIC Jira. Presentation only; every decision is the resolver's. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wireOpsJourney } from '../../../../src/gadget-ui/src/governance/opsJourney';
import { journeyWorld, type World } from '../../../support/r77/journeyWorld.mts';

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function ui(who: { n: number }, over: Parameters<typeof journeyWorld>[0] = {}) {
  const w = journeyWorld(over); document.body.innerHTML = ''; const root = wireOpsJourney((k, p) => w.invoke(k, p, who.n), document)!;
  return { w, root, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T, text: () => document.body.textContent ?? '' };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const set = (el: HTMLElement, v: string) => { (el as HTMLInputElement).value = v; };
async function toApproved(u: ReturnType<typeof ui>, who: { n: number }) {
  await click(u.q('ft-oj-find')); await click(u.q('ft-oj-pick-customfield_10001')); (u.q('ft-oj-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oj-propose'));
  who.n = 2; await click(u.q('ft-oj-approve'));
}

describe('ops journey screens', () => {
  it('requests nothing until opened; unwired build says "not available" and offers no control', async () => {
    const who = { n: 1 }; const u = ui(who, { wired: false }); expect(u.w.jira.calls).toHaveLength(0); await open(u.root); expect(u.q('ft-oj-status').textContent).toMatch(/not available in this installation/i); expect([...document.querySelectorAll('button')].map((b) => b.id)).toEqual(['ft-oj-find']); expect(u.root.querySelector('#ft-oj-propose')).toBeNull(); expect(u.root.querySelector('#ft-oj-run')).toBeNull();
    await click(u.q('ft-oj-find')); expect(u.root.querySelectorAll('[data-ft-oj-candidate]')).toHaveLength(2); expect(u.root.querySelector('[data-ft-oj-snapshot]')!.textContent).toMatch(/complete/); expect(u.root.querySelector('[data-ft-oj-limits]')).not.toBeNull(); expect(u.w.jira.calls).toHaveLength(0); expect(u.w.jira.posts).toHaveLength(0);
  });
  it('flag off: states it is not enabled and offers no propose control', async () => {
    const who = { n: 1 }; const u = ui(who); u.w.env.ENTERPRISE_WRITE_TRASH_FIELD = undefined; await open(u.root); expect(u.root.textContent).toMatch(/not enabled in this deployment/); expect(u.root.querySelector('#ft-oj-propose')).toBeNull();
  });
  it('the complete journey by clicks: finding WITH coverage limits -> impact -> second admin approves -> typed confirmation -> run -> independent verification -> monitoring; "cleaned up" only after verification', async () => {
    const who = { n: 1 }; const u = ui(who); await open(u.root); expect(u.root.querySelector('[data-ft-oj-effects]')!.textContent).toMatch(/UNKNOWN/);
    await click(u.q('ft-oj-find')); expect(u.root.querySelector('[data-ft-oj-identification]')!.textContent).toMatch(/identification only: nothing has been cleaned up/); expect(u.root.querySelector('[data-ft-oj-limits]')!.textContent).toMatch(/does NOT cover[\s\S]*VALUES_STORED_ON_ISSUES_ARE_NOT_READ/);
    expect(u.root.querySelectorAll('[data-ft-oj-candidate]')).toHaveLength(2); expect(u.text()).toMatch(/Left out, with the reason/); expect(u.w.jira.posts).toHaveLength(0);
    await click(u.q('ft-oj-pick-customfield_10001')); await click(u.q('ft-oj-propose')); expect(u.q('ft-oj-status').textContent).toMatch(/acknowledgement/i); expect(u.w.store.rows.size).toBe(0);
    (u.q('ft-oj-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oj-propose')); expect(u.q('ft-oj-status').textContent).toMatch(/Nothing has been changed in Jira/); expect(u.root.querySelector('[data-ft-oj-impact]')!.textContent).toMatch(/NO_OBSERVED_DEPENDENCY[\s\S]*NOT proof/);
    expect(u.q('ft-oj-change-host').textContent).toMatch(/PLANNED/); expect(u.root.querySelector('[data-ft-oj-rec]')!.textContent).toMatch(/PROPOSED[\s\S]*Counts as a clean-up: no/);
    await click(u.q('ft-oj-approve')); expect(u.q('ft-oj-status').textContent).toMatch(/SELF_APPROVAL|REFUSED/); who.n = 2; await click(u.q('ft-oj-approve')); expect(u.q('ft-oj-status').textContent).toMatch(/Approved/);
    await click(u.q('ft-oj-dry')); expect(u.q('ft-oj-status').textContent).toMatch(/1 field\(s\) would be moved to the trash\. Nothing was changed/); expect(u.w.jira.posts).toHaveLength(0);
    await click(u.q('ft-oj-run')); expect(u.q('ft-oj-status').textContent).toMatch(/Type exactly "TRASH customfield_10001"/); expect(u.w.jira.posts).toHaveLength(0);
    set(u.q('ft-oj-typed'), 'trash customfield_10001'); await click(u.q('ft-oj-run')); expect(u.w.jira.posts).toHaveLength(0);
    set(u.q('ft-oj-typed'), 'TRASH customfield_10001'); await click(u.q('ft-oj-run')); expect(u.w.jira.trashPosts).toHaveLength(1); expect(u.q('ft-oj-status').textContent).toMatch(/NOT yet counted as cleaned up/); expect(u.root.querySelector('[data-ft-oj-rec]')!.textContent).toMatch(/EXECUTED_UNVERIFIED[\s\S]*Counts as a clean-up: no/);
    await click(u.q('ft-oj-verify')); expect(u.root.querySelector('[data-ft-oj-verified]')!.getAttribute('data-ft-oj-verified')).toBe('yes'); expect(u.text()).toMatch(/separate read shows customfield_10001 in the trash/); expect(u.q('ft-oj-status').textContent).toMatch(/Verified and counted/);
    await click(u.q('ft-oj-monitor')); expect(u.root.querySelector('[data-ft-oj-monitor]')!.getAttribute('data-ft-oj-monitor')).toBe('HOLDS'); expect(u.q('ft-oj-status').textContent).toMatch(/no recurrence/);
    u.w.jira.fields.get('customfield_10001')!.state = 'ACTIVE'; await click(u.q('ft-oj-monitor')); expect(u.q('ft-oj-status').textContent).toMatch(/active again/); expect(u.text()).toMatch(/REGRESSED_FIELD_ACTIVE_AGAIN\. Counts as a clean-up now: no/);
  });
  it('failure paths are never described as success: a 204 that changed nothing, a restored field at verification, and the kill-switch button', async () => {
    const who = { n: 1 }; const u = ui(who); await open(u.root); await toApproved(u, who); u.w.jira.trashNoop = true; set(u.q('ft-oj-typed'), 'TRASH customfield_10001'); await click(u.q('ft-oj-run'));
    expect(u.q('ft-oj-change-host').textContent).not.toMatch(/in the trash, confirmed/); expect(u.q('ft-oj-status').textContent).not.toMatch(/Verified and counted/); expect(u.q('ft-oj-status').textContent).toMatch(/NOT confirmed|ended as/); await click(u.q('ft-oj-verify')); expect(u.q('ft-oj-status').textContent).toMatch(/Not verified/);
    const w2 = { n: 1 }; const v = ui(w2); await open(v.root); await toApproved(v, w2); set(v.q('ft-oj-typed'), 'TRASH customfield_10001'); await click(v.q('ft-oj-run')); v.w.jira.fields.get('customfield_10001')!.state = 'ACTIVE'; await click(v.q('ft-oj-verify'));
    expect(v.root.querySelector('[data-ft-oj-verified]')!.getAttribute('data-ft-oj-verified')).toBe('no'); expect(v.q('ft-oj-status').textContent).toMatch(/Not verified/); expect(v.q('ft-oj-status').textContent).not.toMatch(/Verified and counted/);
    const w3 = { n: 1 }; const k = ui(w3); await open(k.root); await toApproved(k, w3); await click(k.q('ft-oj-off')); expect(k.w.kill.allow).toBe(false); expect(k.q('ft-oj-status').textContent).toMatch(/Switched off/);
    expect(k.root.querySelector('#ft-oj-run')).toBeNull(); expect(k.w.jira.posts).toHaveLength(0);
  });
  it('an unreadable inventory shows an error and no finding; a field in use cannot be proposed', async () => {
    const who = { n: 1 }; const u = ui(who, { autoCollect: false }); await open(u.root); await click(u.q('ft-oj-find')); expect(u.q('ft-oj-status').textContent).toMatch(/No inventory has been collected yet/); expect(u.root.querySelectorAll('[data-ft-oj-candidate]')).toHaveLength(0);
    await u.w.collect(); await click(u.q('ft-oj-find')); set(u.q('ft-oj-fid'), 'customfield_10002'); (u.q('ft-oj-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oj-propose')); expect(u.q('ft-oj-status').textContent).toMatch(/FIELD_NOT_A_CANDIDATE[\s\S]*IN_USE|Used by at least one/); expect(u.w.store.rows.size).toBe(0);
  });
  it('source: text only (no innerHTML), no timers, no browser storage, only the ten registered keys', () => {
    const src = readFileSync(join(__dirname, '../../../../src/gadget-ui/src/governance/opsJourney.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''); expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setTimeout|setInterval|localStorage|sessionStorage|eval\(|fetch\(/);
    expect([...new Set([...src.matchAll(/'(ft_[A-Za-z]+_v1)'/g)].map((m) => m[1]))].sort()).toEqual(['ft_opsJourneyApprove_v1', 'ft_opsJourneyCancel_v1', 'ft_opsJourneyCollect_v1', 'ft_opsJourneyDisable_v1', 'ft_opsJourneyEnable_v1', 'ft_opsJourneyExecute_v1', 'ft_opsJourneyGet_v1', 'ft_opsJourneyMonitor_v1', 'ft_opsJourneyPropose_v1', 'ft_opsJourneyVerify_v1']);
  });
});
