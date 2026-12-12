// @vitest-environment jsdom
/** R77 item 14: the "Policies" gadget section driven by CLICKS in jsdom. The invoke is the REAL resolver modules over the real stores and a SYNTHETIC Jira; presentation only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { wirePolicyEnforce } from '../../../../src/gadget-ui/src/governance/policyEnforce';
import { policyWorld } from '../../../support/r77/policyWorld.mts';

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const SNAP = '2026-12-09T00:00:00.000Z';
function ui(who: { n: number }, over: Parameters<typeof policyWorld>[0] = {}) {
  const w = policyWorld(over); document.body.innerHTML = ''; const root = wirePolicyEnforce((k, p) => w.invoke(k, p, who.n), document)!;
  return { w, root, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T, text: () => document.body.textContent ?? '' };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el, 'element missing').not.toBeNull(); el!.click(); await flush(); };
const set = (el: HTMLElement, v: string) => { (el as HTMLInputElement | HTMLSelectElement).value = v; };
const $ = (sel: string) => document.querySelector(sel) as HTMLElement | null;

describe('policies section', () => {
  it('requests nothing until opened; unwired journey does not stop viewing or defining policies', async () => {
    const who = { n: 1 }; const u = ui(who); expect(u.w.counter.sets).toBe(0); expect(u.w.jira.calls).toHaveLength(0); await open(u.root); expect(u.text()).toMatch(/No policy is defined yet/); expect(u.w.jira.calls).toHaveLength(0);
    const v = ui(who, { wired: false }); await open(v.root); expect(v.q('ft-pe-define')).not.toBeNull();
  });
  it('define by clicks -> evaluation shows complete-or-UNKNOWN per rule WITH its coverage limits -> exception needs a second administrator -> violation proposed into the guided journey -> verified', async () => {
    const who = { n: 1 }; const u = ui(who); await open(u.root);
    set(u.q('ft-pe-mode-PE_FIELD_HYGIENE'), 'ENFORCE_WITH_APPROVAL'); set(u.q('ft-pe-p-dup'), '9'); set(u.q('ft-pe-p-none'), '1'); set(u.q('ft-pe-mode-PE_NO_PUBLIC_GRANTS'), 'EVALUATION_ONLY'); set(u.q('ft-pe-mode-PE_BASELINE_DRIFT'), 'ENFORCE_WITH_APPROVAL'); set(u.q('ft-pe-p-base'), 'nothex');
    await click(u.q('ft-pe-define')); expect(u.q('ft-pe-status').textContent).toMatch(/not saved.*POLICY_REFUSED.*PE_BASELINE_DRIFT:BASELINE_HASH_INVALID/); expect(u.w.kv.data.size).toBe(0);
    set(u.q('ft-pe-mode-PE_BASELINE_DRIFT'), 'OFF'); await click(u.q('ft-pe-define')); expect(u.q('ft-pe-status').textContent).toMatch(/Policy version 1 saved/); expect($('[data-ft-pe-policy]')!.getAttribute('data-ft-pe-policy')).toBe('1');
    expect($('[data-ft-pe-noeval]')!.textContent).toMatch(/No evaluation yet/);   // nothing is evaluated by the UI: only the pump evaluates
    await u.w.seed('s1', SNAP); expect(await u.w.step()).toMatch(/fail=1 notEvaluated=1 created=4/); await click(u.q('ft-pe-refresh'));
    expect($('[data-ft-pe-rule="PE_NO_PUBLIC_GRANTS"]')!.getAttribute('data-ft-pe-outcome')).toBe('NOT_EVALUATED'); expect($('[data-ft-pe-rule="PE_NO_PUBLIC_GRANTS"]')!.textContent).toMatch(/NOT EVALUATED \(NO_STORED_ACCESS_EVIDENCE\).*not the same as passing/);
    expect($('[data-ft-pe-limits="PE_FIELD_HYGIENE"]')!.textContent).toMatch(/does NOT cover[\s\S]*lead, not proof/); expect($('[data-ft-pe-eval]')!.textContent).toMatch(/identification only: nothing was changed/);
    expect(document.querySelectorAll('[data-ft-pe-rec]')).toHaveLength(4); for (const c of document.querySelectorAll('[data-ft-pe-rec]')) { expect(c.querySelector('[data-ft-pe-why]')!.textContent).toMatch(/^Why this was raised: \S/); expect(c.querySelector('[data-ft-pe-evidence]')!.textContent).toMatch(/^Evidence: stored inventory evidence [0-9a-f]{12}, \d+ reference/); for (const a of ['todo', 'risk', 'verify', 'notcovered']) expect(c.querySelector(`[data-ft-pe-${a}]`)!.textContent).toMatch(/: .{30,}/); }   // every violation card says why, what evidence, what to do, disruption, verification and what was not covered
    expect($('[data-ft-pe-counts]')!.textContent).toMatch(/Violations raised for approval: 4\. .*: 0\./);
    // an exception: requested by one administrator, approved only by ANOTHER
    set(u.q('ft-pe-x-rule'), 'PE_FIELD_HYGIENE'); set(u.q('ft-pe-x-subject'), 'customfield_10003'); set(u.q('ft-pe-x-exp'), new Date(u.w.clock.t + 3 * 86_400_000).toISOString());
    await click(u.q('ft-pe-x-request')); const exc = $('[data-ft-pe-exc]')!; expect(exc.getAttribute('data-ft-pe-exc-state')).toBe('PENDING_APPROVAL'); expect(exc.textContent).toMatch(/excuses nothing until a different administrator approves/);
    const approveBtn = exc.querySelector('button')!; await click(approveBtn); expect(u.q('ft-pe-status').textContent).toMatch(/Not approved.*SELF_APPROVAL_REFUSED/);
    who.n = 2; await click($('[data-ft-pe-exc] button')); expect(u.q('ft-pe-status').textContent).toMatch(/Approved/); expect($('[data-ft-pe-exc]')!.getAttribute('data-ft-pe-exc-state')).toBe('ACTIVE');
    expect(await u.w.step()).toMatch(/excepted=1/); await click(u.q('ft-pe-refresh')); expect($('[data-ft-pe-rec][data-ft-pe-state] [data-ft-pe-excused]')).not.toBeNull(); expect(u.text()).toMatch(/Excused by exception pex_[0-9a-f]+ until .*; it is not proposed for change/);
    // propose a real violation into the SAME guided journey
    who.n = 1; const row = document.querySelector('[data-ft-pe-rec]:not(:has([data-ft-pe-excused])):has(button)') as HTMLElement; const rid = row.getAttribute('data-ft-pe-rec')!; expect(row.textContent).toMatch(/customfield_10001|customfield_10005|customfield_10006/);
    const target = [...document.querySelectorAll('[data-ft-pe-rec]')].find((r) => /PE_FIELD_HYGIENE on customfield_10001 /.test(r.textContent ?? '')) as HTMLElement; const tid = target.getAttribute('data-ft-pe-rec')!; void rid;
    await click(document.getElementById(`ft-pe-propose-${tid}`)); expect(u.q('ft-pe-status').textContent).toMatch(/Tick the acknowledgement/); expect(u.w.store.rows.size).toBe(0);
    (document.getElementById(`ft-pe-ack-${tid}`) as HTMLInputElement).checked = true; await click(document.getElementById(`ft-pe-propose-${tid}`)); expect(u.q('ft-pe-status').textContent).toMatch(/Nothing has been changed in Jira.*different administrator must approve it there/); expect(u.w.jira.posts).toHaveLength(0);
    const promoted = $(`[data-ft-pe-rec="${tid}"] [data-ft-pe-promoted]`)!; expect(promoted.textContent).toMatch(/Handed to the guided clean-up journey as rec_[0-9a-f]+ \(now PROPOSED\)/); expect(document.getElementById(`ft-pe-propose-${tid}`)).toBeNull();
    // the rest of the journey is the existing ft_opsJourney* path (second administrator, typed confirmation, independent read-back)
    const jr = promoted.getAttribute('data-ft-pe-promoted')!; const eff = (await u.w.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash; const stored = [...u.w.store.rows.values()][0] as any; const changeId = stored.record.changeId ?? stored.changeId;
    const view = (await u.w.invoke('ft_opsJourneyGet_v1', { changeId, recId: jr })).data.view; expect((await u.w.invoke('ft_opsJourneyApprove_v1', { changeId, planHash: view.planHash, recId: jr }, 2)).ok).toBe(true);
    expect((await u.w.invoke('ft_opsJourneyExecute_v1', { changeId, recId: jr, mode: 'EXECUTE', confirm: { planHash: view.planHash, effectsHash: eff, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10001'] } }, 2)).ok).toBe(true);
    await click(u.q('ft-pe-refresh')); expect($('[data-ft-pe-counts]')!.textContent).toMatch(/guided clean-up: 0\./);   // executed but not verified: NOT counted
    expect((await u.w.invoke('ft_opsJourneyVerify_v1', { recId: jr, changeId }, 2)).data.verified).toBe(true);
    await click(u.q('ft-pe-refresh')); expect($('[data-ft-pe-counts]')!.textContent).toMatch(/guided clean-up: 1\./); expect(u.text()).toMatch(/Counts as fixed: yes \(verified\)/);
  });
  it('NEGATIVE: a review-only violation offers no change control and says so; with the journey unavailable the propose click reports it and writes nothing', async () => {
    const who = { n: 1 }; const u = ui(who, { wired: false }); await open(u.root); set(u.q('ft-pe-mode-PE_FIELD_HYGIENE'), 'ENFORCE_WITH_APPROVAL'); set(u.q('ft-pe-p-dup'), '0'); set(u.q('ft-pe-p-none'), '9'); await click(u.q('ft-pe-define'));
    await u.w.seed('s1', SNAP); await u.w.step(); await click(u.q('ft-pe-refresh')); expect(document.querySelectorAll('[data-ft-pe-review]').length).toBeGreaterThan(0); expect(document.querySelectorAll('button[id^="ft-pe-propose-"]')).toHaveLength(0);
    const v = ui(who, { wired: false }); await open(v.root); set(v.q('ft-pe-mode-PE_FIELD_HYGIENE'), 'ENFORCE_WITH_APPROVAL'); set(v.q('ft-pe-p-dup'), '9'); set(v.q('ft-pe-p-none'), '0'); await click(v.q('ft-pe-define')); await v.w.seed('s1', SNAP); await v.w.step(); await click(v.q('ft-pe-refresh'));
    const b = document.querySelector('button[id^="ft-pe-propose-"]') as HTMLElement; const tid = b.id.slice('ft-pe-propose-'.length); (document.getElementById(`ft-pe-ack-${tid}`) as HTMLInputElement).checked = true; await click(b);
    expect(v.q('ft-pe-status').textContent).toMatch(/guided clean-up is not available, so nothing can be proposed/); expect(v.w.store.rows.size).toBe(0); expect(v.w.jira.posts).toHaveLength(0);
  });
  it('baseline picker: lists stored snapshots by id and date with the content hash, no pasting; choosing one stores exactly that hash; none chosen is refused', async () => {
    const who = { n: 1 }; const u = ui(who); await u.w.seed('s1', SNAP); await open(u.root);
    const sel = u.q<HTMLSelectElement>('ft-pe-p-base'); expect(sel.tagName).toBe('SELECT'); const real = [...sel.options].filter((o) => /^[0-9a-f]{64}$/.test(o.value)); expect(real.length).toBeGreaterThanOrEqual(1);
    expect(real[0].textContent).toMatch(/^#\d+ read .*\(hash [0-9a-f]{16}\)/); expect(document.querySelectorAll('input#ft-pe-p-base')).toHaveLength(0);
    set(u.q('ft-pe-mode-PE_BASELINE_DRIFT'), 'ENFORCE_WITH_APPROVAL'); set(sel, ''); await click(u.q('ft-pe-define')); expect(u.q('ft-pe-status').textContent).toMatch(/not saved.*BASELINE_HASH_INVALID/); expect((await u.w.invoke('ft_policyEnforceGet_v1', {}, 1)).data.policy).toBeFalsy();
    set(u.q<HTMLSelectElement>('ft-pe-p-base'), real[0].value); u.q('ft-pe-p-base').dispatchEvent(new Event('change')); await flush(); expect($('[data-ft-pe-basehash]')!.textContent).toContain(real[0].value);
    await click(u.q('ft-pe-define')); expect(u.q('ft-pe-status').textContent).toMatch(/Policy version 1 saved/);
    const g = (await u.w.invoke('ft_policyEnforceGet_v1', {}, 1)).data; expect(g.policy.rules.find((r: any) => r.ruleId === 'PE_BASELINE_DRIFT').parameters.baselineContentHash).toBe(real[0].value);
    expect((u.q<HTMLSelectElement>('ft-pe-p-base')).value).toBe(real[0].value);
  });
  it('review queue: unowned/duplicate items sit under the Review queue heading with a count; executable ones under Ready to propose; every group heading carries a count', async () => {
    const who = { n: 1 }; const u = ui(who); await open(u.root); set(u.q('ft-pe-mode-PE_FIELD_HYGIENE'), 'ENFORCE_WITH_APPROVAL'); set(u.q('ft-pe-p-dup'), '0'); set(u.q('ft-pe-p-none'), '0'); await click(u.q('ft-pe-define'));
    await u.w.seed('s1', SNAP); await u.w.step(); await click(u.q('ft-pe-refresh'));
    const heads = [...document.querySelectorAll('[data-ft-pe-queue]')].filter((e) => e.tagName === 'H4'); const byQ = (q: string) => heads.find((h) => h.getAttribute('data-ft-pe-queue') === q);
    const r = byQ('REVIEW'); const p = byQ('PROPOSE'); expect(r ?? p).toBeTruthy(); for (const h of heads) expect(h.textContent).toMatch(/\(\d+\)|\d+/);
    if (r) expect(r.textContent).toMatch(/Review queue/); if (p) expect(p.textContent).toMatch(/Ready to propose/);
    const g = (await u.w.invoke('ft_policyEnforceGet_v1', {}, 1)).data; const qs = new Set(g.recommendations.map((x: any) => x.queue)); expect([...qs].every((x) => ['REVIEW', 'PROPOSE', 'IN_JOURNEY', 'EXCUSED', 'CLOSED_VERIFIED', 'CLOSED'].includes(x as string))).toBe(true);
    expect(g.recommendations.filter((x: any) => x.queue === 'REVIEW').every((x: any) => x.executable === false)).toBe(true); expect(Array.isArray(g.snapshots)).toBe(true);
  });
  it('the section uses textContent only, no timers, no direct Jira access, and is wired in main.ts next to the guided journey', () => {
    const src = readFileSync('src/gadget-ui/src/governance/policyEnforce.ts', 'utf8'); expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|setInterval|setTimeout|fetch\(|requestJira|XMLHttpRequest/);
    expect(readFileSync('src/gadget-ui/src/main.ts', 'utf8')).toMatch(/wirePolicyEnforce\(\(k, p\) => safeInvoke\(k, p, FT_UI_REQ_ID\)\)/);
  });
});
