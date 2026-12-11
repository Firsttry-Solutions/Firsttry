// @vitest-environment jsdom
/** OPS-RESTORE / OPS-ACCESS / OPS-RECERT gadget screens (R77): the journeys driven by clicks in jsdom; the fake invoke is the REAL resolver modules over the variant adapters and a SYNTHETIC Jira. Presentation only; every decision is the resolver's. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wireOpsRestoreJourneys } from '../../../../src/gadget-ui/src/governance/opsRestoreJourney';
import { restoreWorld, GRANT_CHANGE, RESTORE_GRANT_ITEM } from '../../../support/r77/restoreWorld.mts';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function ui(who: { n: number }, over: Parameters<typeof restoreWorld>[0] = {}) {
  const w = restoreWorld(over); document.body.innerHTML = '';
  const journeyOf = (k: string) => (k.startsWith('ft_opsRestore') ? 'restore' : k.startsWith('ft_opsAccess') ? 'access' : 'recert') as 'restore' | 'access' | 'recert';
  const roots = wireOpsRestoreJourneys((k, p) => w.invoke(journeyOf(k), k, p, who.n), document);
  return { w, roots, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T, text: (r: HTMLElement) => r.textContent ?? '' };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const set = (el: HTMLElement, v: string) => { (el as HTMLInputElement).value = v; };

describe('ops restore / access / recert screens', () => {
  it('three closed sections; nothing is requested until opened; an unwired build says "not available" and offers no control', async () => {
    const who = { n: 1 }; const u = ui(who, { wired: false }); expect(u.roots).toHaveLength(3); expect(u.w.jira.calls).toHaveLength(0);
    for (const [i, id] of ['ft-or', 'ft-oa', 'ft-oc'].entries()) { await open(u.roots[i]); expect(u.q(`${id}-status`).textContent).toMatch(/not available in this installation/i); expect(u.roots[i].querySelectorAll('button')).toHaveLength(0); }
    expect(u.w.jira.calls).toHaveLength(0);
  });
  it('flag off: states it is not enabled and offers no propose control', async () => {
    const who = { n: 1 }; const u = ui(who); u.w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = undefined; await open(u.roots[1]); expect(u.roots[1].textContent).toMatch(/not enabled in this deployment/); expect(u.roots[1].querySelector('#ft-oa-propose')).toBeNull();
  });
  it('removal journey by clicks: effects incl. UNKNOWN -> finding with limits -> propose -> second admin approves -> typed confirmation -> run -> independent verification -> monitor; "removed" only after verification', async () => {
    const who = { n: 1 }; const u = ui(who); const rec = await u.w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const r = u.roots[1]; await open(r);
    expect(r.querySelector('[data-ft-effects]')!.textContent).toMatch(/UNKNOWN: Who loses access[\s\S]*NOT computed|UNKNOWN: Who loses access/); expect(r.querySelector('[data-ft-effects]')!.textContent).toMatch(/never run automatically/);
    await click(u.q('ft-oa-find')); expect(r.querySelector('[data-ft-identification]')!.textContent).toMatch(/identification only/); expect(r.querySelector('[data-ft-limits]')!.textContent).toMatch(/does NOT cover/); expect(r.querySelectorAll('[data-ft-candidate]')).toHaveLength(1); expect(u.w.jira.deletes).toHaveLength(0);
    set(u.q('ft-oa-in-recId'), rec.recId); await click(u.q('ft-oa-propose')); expect(u.q('ft-oa-status').textContent).toMatch(/acknowledgement/i); expect(u.w.stores.opsAccess.rows.size).toBe(0);
    (u.q('ft-oa-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oa-propose')); expect(u.q('ft-oa-status').textContent).toMatch(/Nothing has been changed in Jira/); expect(u.q('ft-oa-change-host').textContent).toMatch(/PLANNED/);
    await click(u.q('ft-oa-approve')); expect(u.q('ft-oa-status').textContent).toMatch(/Not approved/); who.n = 2; await click(u.q('ft-oa-approve')); expect(u.q('ft-oa-status').textContent).toMatch(/Approved/);
    await click(u.q('ft-oa-dry')); expect(u.q('ft-oa-status').textContent).toMatch(/Dry run complete/); expect(u.w.jira.deletes).toHaveLength(0);
    await click(u.q('ft-oa-run')); expect(u.q('ft-oa-status').textContent).toMatch(/Type exactly "REMOVE C5_PERMISSION/); expect(u.w.jira.deletes).toHaveLength(0);
    const ref = u.q('ft-oa-change-host').querySelector('[data-ft-item]')!.getAttribute('data-ft-item')!; set(u.q('ft-oa-typed'), `remove ${ref}`); await click(u.q('ft-oa-run')); expect(u.w.jira.deletes).toHaveLength(0);
    set(u.q('ft-oa-typed'), `REMOVE ${ref}`); await click(u.q('ft-oa-run')); expect(u.w.jira.deletes).toHaveLength(1); expect(u.q('ft-oa-status').textContent).toMatch(/NOT yet counted/); expect(u.q('ft-oa-change-host').textContent).toMatch(/EXECUTED_UNVERIFIED[\s\S]*Counts as remediation: no/);
    await click(u.q('ft-oa-verify')); expect(r.querySelector('[data-ft-verified]')!.getAttribute('data-ft-verified')).toBe('yes'); expect(u.q('ft-oa-status').textContent).toMatch(/Verified and counted/);
    await click(u.q('ft-oa-monitor')); expect(r.querySelector('[data-ft-monitor]')!.getAttribute('data-ft-monitor')).toBe('HOLDS');
  });
  it('failure is never described as success: a DELETE that changed nothing is not verified; the kill-switch button removes the run control', async () => {
    const who = { n: 1 }; const u = ui(who); const rec = await u.w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const r = u.roots[1]; await open(r); set(u.q('ft-oa-in-recId'), rec.recId); (u.q('ft-oa-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oa-propose')); who.n = 2; await click(u.q('ft-oa-approve'));
    u.w.jira.deleteNoop = true; await click(u.q('ft-oa-dry')); const ref = u.q('ft-oa-change-host').querySelector('[data-ft-item]')!.getAttribute('data-ft-item')!; set(u.q('ft-oa-typed'), `REMOVE ${ref}`); await click(u.q('ft-oa-run'));
    expect(u.q('ft-oa-status').textContent).not.toMatch(/Verified and counted/); await click(u.q('ft-oa-verify')); expect(u.q('ft-oa-status').textContent).toMatch(/Not verified/);
    const w2 = { n: 1 }; const k = ui(w2); await open(k.roots[1]); await click(k.q('ft-oa-off')); expect(k.w.kill.allow).toBe(false); expect(k.q('ft-oa-status').textContent).toMatch(/Switched off/); expect(k.roots[1].querySelector('#ft-oa-run')).toBeNull(); expect(k.w.jira.deletes).toHaveLength(0);
  });
  it('restore journey by clicks with an explicit item and the signed snapshot; "restored" only after the independent read', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); set(u.q('ft-or-in-snapshotId'), u.w.snapshotContext.snapshotId); set(u.q('ft-or-in-snapshotDigest'), u.w.snapshotContext.snapshotDigest); set(u.q('ft-or-in-item'), JSON.stringify(RESTORE_GRANT_ITEM));
    (u.q('ft-or-ack') as HTMLInputElement).checked = true; await click(u.q('ft-or-propose')); expect(u.q('ft-or-status').textContent).toMatch(/Plan created/); who.n = 2; await click(u.q('ft-or-approve')); expect(u.q('ft-or-status').textContent).toMatch(/Approved/);
    const ref = u.q('ft-or-change-host').querySelector('[data-ft-item]')!.getAttribute('data-ft-item')!; set(u.q('ft-or-typed'), `RESTORE ${ref}`); await click(u.q('ft-or-run')); expect(u.w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(true);
    await click(u.q('ft-or-verify')); expect(r.querySelector('[data-ft-verified]')!.getAttribute('data-ft-verified')).toBe('yes');
    set(u.q('ft-or-in-item'), '{not json'); await click(u.q('ft-or-propose')); expect(u.q('ft-or-status').textContent).toMatch(/not valid JSON/);
  });
  it('recertification section: evaluates the campaign; a revocation is shown as verified only with a later complete observation', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[2]; u.w.recert.data = { entitlements: [{ key: 'ent_1', label: 'x', change: GRANT_CHANGE }], events: [{ key: 'ent_1', outcome: 'REVOKE_REQUESTED', decidedAtUtc: '2026-12-09T10:00:00Z', approved: true }], observations: [] };
    await open(r); await click(u.q('ft-oc-find')); expect(r.querySelector('[data-ft-candidate="ent_1"]')!.textContent).toMatch(/REVOKE_PENDING/); set(u.q('ft-oc-in-key'), 'ent_1'); (u.q('ft-oc-ack') as HTMLInputElement).checked = true; await click(u.q('ft-oc-propose'));
    who.n = 2; await click(u.q('ft-oc-approve')); const ref = u.q('ft-oc-change-host').querySelector('[data-ft-item]')!.getAttribute('data-ft-item')!; set(u.q('ft-oc-typed'), `REVOKE ${ref}`); await click(u.q('ft-oc-run')); expect(u.w.jira.deletes).toHaveLength(1);
    await click(u.q('ft-oc-verify')); expect(u.q('ft-oc-status').textContent).toMatch(/OBSERVATION_NOT_COMPLETE/); expect(r.querySelector('[data-ft-verified]')).toBeNull();
    u.w.recert.obs.set('ent_1', { present: false, complete: true, observedAtUtc: new Date(u.w.clock.t + 60_000).toISOString() }); await click(u.q('ft-oc-verify')); expect(r.querySelector('[data-ft-verified]')!.getAttribute('data-ft-verified')).toBe('yes');
  });
  it('source: text only (no innerHTML), no timers, no browser storage, only the thirty registered keys', () => {
    const src = readFileSync(join(__dirname, '../../../../src/gadget-ui/src/governance/opsRestoreJourney.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''); expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setTimeout|setInterval|localStorage|sessionStorage|eval\(|fetch\(/);
    const keys = [...new Set([...src.matchAll(/'(ft_ops(?:Restore|Access|Recert)[A-Za-z]+_v1)'/g)].map((m) => m[1]))]; expect(keys).toHaveLength(30);
  });
});
