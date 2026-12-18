// @vitest-environment jsdom
/** OPS-DEPLOY gadget screen (R77): the journey driven by clicks in jsdom; the fake invoke is the REAL resolver module over the variant adapter and a SYNTHETIC target site. Presentation only; every decision is the resolver's. */
import { describe, it, expect } from 'vitest';
import { wireOpsDeployJourney, wireOpsRestoreJourneys } from '../../../../src/gadget-ui/src/governance/opsRestoreJourney';
import { deployWorld, GRANT_MAPPING } from '../../../support/r77/deployWorld.mts';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function ui(who: { n: number }, over: Parameters<typeof deployWorld>[0] = {}) {
  const w = deployWorld(over); document.body.innerHTML = '';
  const roots = wireOpsDeployJourney((k, p) => w.invoke(k, p, who.n), document);
  return { w, roots, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const set = (el: HTMLElement, v: string) => { (el as HTMLInputElement).value = v; };
const fill = (u: ReturnType<typeof ui>, m: any = GRANT_MAPPING) => { set(u.q('ft-od-in-snapshotId'), u.w.snap.snapshotId); set(u.q('ft-od-in-snapshotDigest'), u.w.snap.snapshotDigest); set(u.q('ft-od-in-component'), m.component); set(u.q('ft-od-in-source'), JSON.stringify(m.source)); set(u.q('ft-od-in-target'), JSON.stringify(m.target)); };

describe('ops deploy screen', () => {
  it('one closed section, separate from the three same-site sections; nothing is requested until opened; an unwired build says "not available" and offers no control', async () => {
    const who = { n: 1 }; const u = ui(who, { wired: false }); expect(u.roots).toHaveLength(1); expect(u.w.jira.calls).toHaveLength(0); expect(wireOpsRestoreJourneys(() => Promise.resolve({}), document)).toHaveLength(3);
    document.body.innerHTML = ''; const v = ui(who, { wired: false }); await open(v.roots[0]); expect(v.q('ft-od-status').textContent).toMatch(/not available in this installation/i); expect(v.roots[0].querySelectorAll('button')).toHaveLength(0); expect(v.w.jira.calls).toHaveLength(0);
  });
  it('shows the supported and UNSUPPORTED lists and the two statements; "comparison is not migration" and the unverified native-sandbox note are visible before anything can be proposed', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); expect(r.textContent).toMatch(/Comparison is not migration/); expect(r.textContent).toMatch(/sandbox deployment may cover part of this/i); expect(r.textContent).toMatch(/UNVERIFIED/);
    await click(u.q('ft-od-find')); const un = r.querySelector('[data-ft-unsupported]')!.textContent!; for (const w of [/Custom fields: not deployed/, /Removals and deletions: never deployed/, /People: no person grant/, /Workflows/, /Not atomic/]) expect(un).toMatch(w);
    expect(r.querySelectorAll('[data-ft-notice]').length).toBe(3); expect(u.w.jira.posts).toHaveLength(0);
  });
  it('by clicks: explicit mapping -> preview reads the TARGET -> propose -> second administrator approves -> typed confirmation -> run -> independent verification -> monitor; "deployed" only after the independent read', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); fill(u);
    await click(u.q('ft-od-preview')); expect(r.querySelector('[data-ft-target-state]')!.getAttribute('data-ft-target-state')).toBe('ABSENT'); expect(r.textContent).toMatch(/source .*restored-group.* -> target TARGET:C5_PERMISSION:permissionscheme:20000/);
    await click(u.q('ft-od-propose')); expect(u.q('ft-od-status').textContent).toMatch(/acknowledgement/i); expect(u.w.store.rows.size).toBe(0);
    (u.q('ft-od-ack') as HTMLInputElement).checked = true; await click(u.q('ft-od-propose')); expect(u.q('ft-od-status').textContent).toMatch(/Plan created/); expect(u.q('ft-od-change-host').textContent).toMatch(/PLANNED/);
    await click(u.q('ft-od-approve')); expect(u.q('ft-od-status').textContent).toMatch(/Not approved/); who.n = 2; await click(u.q('ft-od-approve')); expect(u.q('ft-od-status').textContent).toMatch(/Approved/);
    await click(u.q('ft-od-dry')); expect(u.q('ft-od-status').textContent).toMatch(/Dry run complete/); expect(u.w.jira.posts).toHaveLength(0);
    const ref = u.q('ft-od-change-host').querySelector('[data-ft-item]')!.getAttribute('data-ft-item')!; expect(ref).toMatch(/^TARGET:C5_PERMISSION:/);
    set(u.q('ft-od-typed'), `deploy ${ref}`); await click(u.q('ft-od-run')); expect(u.w.jira.posts).toHaveLength(0); set(u.q('ft-od-typed'), `DEPLOY ${ref}`); await click(u.q('ft-od-run')); expect(u.w.jira.posts).toHaveLength(1); expect(u.q('ft-od-status').textContent).toMatch(/NOT yet counted/);
    await click(u.q('ft-od-verify')); expect(r.querySelector('[data-ft-verified]')!.getAttribute('data-ft-verified')).toBe('yes'); expect(u.q('ft-od-status').textContent).toMatch(/Verified and counted/);
    await click(u.q('ft-od-monitor')); expect(r.querySelector('[data-ft-monitor]')!.getAttribute('data-ft-monitor')).toBe('HOLDS');
  });
  it('invalid JSON is never sent; an unreadable target is shown as UNKNOWN, not absent; a refused mapping creates no plan; the kill switch removes the run control', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); fill(u); set(u.q('ft-od-in-target'), '{not json'); await click(u.q('ft-od-preview')); expect(u.q('ft-od-status').textContent).toMatch(/not valid JSON/);
    (u.q('ft-od-ack') as HTMLInputElement).checked = true; await click(u.q('ft-od-propose')); expect(u.q('ft-od-status').textContent).toMatch(/not valid JSON/); expect(u.w.store.rows.size).toBe(0);
    fill(u); (u.w.port.permissions as any).readScheme = async () => ({ status: 'ERROR', transient: true }); await click(u.q('ft-od-preview')); expect(r.querySelector('[data-ft-target-state]')!.getAttribute('data-ft-target-state')).toBe('UNKNOWN'); await click(u.q('ft-od-propose')); expect(u.q('ft-od-status').textContent).toMatch(/TARGET_STATE_UNKNOWN/); expect(u.w.store.rows.size).toBe(0);
    await click(u.q('ft-od-off')); expect(u.w.kill.allow).toBe(false); expect(u.q('ft-od-status').textContent).toMatch(/Switched off/); expect(r.querySelector('#ft-od-run')).toBeNull();
  });
  it('the markup is built with textContent only (no innerHTML of server text): hostile object names are inert text', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); fill(u, { ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, holder: { type: 'group', parameter: '<img src=x onerror=alert(1)>' } } }); await click(u.q('ft-od-preview')); expect(r.querySelector('img')).toBeNull();
  });
});

describe('ops deploy screen: post-migration check (XP12)', () => {
  it('by click: after a verified deployment the check shows it HOLDS; after the target loses it, REGRESSED; the not-covered list and "not migration" notice are shown; nothing is changed', async () => {
    const who = { n: 1 }; const u = ui(who); const r = u.roots[0]; await open(r); await u.w.planned(GRANT_MAPPING).then(async (j) => { await u.w.run(j); await u.w.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); }); const posts = u.w.jira.posts.length;
    await click(u.q('ft-od-postcheck-go')); expect(r.querySelector('[data-ft-postcheck-item]')!.getAttribute('data-ft-postcheck-item')).toBe('HOLDS'); expect(r.querySelector('[data-ft-postcheck-summary]')!.textContent).toMatch(/1 still hold/); expect(r.querySelector('#ft-od-postcheck')!.textContent).toMatch(/workflow/i); expect(r.querySelector('#ft-od-postcheck')!.textContent).toMatch(/not migration/i);
    const s = (u.w.jira as any).schemes.get('20000'); s.grants = s.grants.filter((g: any) => JSON.stringify(g).indexOf('prod-group') < 0); await click(u.q('ft-od-postcheck-go')); expect(r.querySelector('[data-ft-postcheck-item]')!.getAttribute('data-ft-postcheck-item')).toBe('REGRESSED'); expect(u.w.jira.posts).toHaveLength(posts);
  });
});
