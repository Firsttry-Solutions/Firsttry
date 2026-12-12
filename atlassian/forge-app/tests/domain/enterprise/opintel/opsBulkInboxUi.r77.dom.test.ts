// @vitest-environment jsdom
/** OPS-JOURNEY 2 gadget screens (R77): bulk clean-up by chunks and the recommendation inbox, driven by clicks in jsdom; the fake invoke is the REAL resolver modules over the variant adapter and a SYNTHETIC Jira. Presentation only; every decision is the resolver's. */
import { describe, it, expect } from 'vitest';
import { wireOpsBulk } from '../../../../src/gadget-ui/src/governance/opsBulk';
import { wireOpsInbox } from '../../../../src/gadget-ui/src/governance/opsInbox';
import { journeyWorld } from '../../../support/r77/journeyWorld.mts';
import { JourneyJira } from '../../../support/r77/journeyJira.mts';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const set = (id: string, v: string) => { (q(id) as HTMLInputElement).value = v; };
function jira(n = 7): JourneyJira { const j = new JourneyJira(); for (let i = 0; i < n; i++) j.add(50001 + i, `Old ${i + 1}`, 'text'); j.add(50100, 'Live', 'select', { contexts: ['1'], projects: ['10000'], screens: ['5'] }); return j; }

describe('bulk clean-up screens', () => {
  it('unwired build: says it is not available and offers no control; requests nothing from Jira', async () => {
    const w = journeyWorld({ wired: false, jira: jira() }); document.body.innerHTML = ''; const root = wireOpsBulk((k, p) => w.invoke(k, p, 1), document)!; expect(w.jira.calls).toHaveLength(0); await open(root);
    expect(q('ft-ob-status').textContent).toMatch(/not available in this installation/i); expect(document.querySelectorAll('#ft-ob-body button')).toHaveLength(0); expect(w.jira.calls).toHaveLength(0);
  });
  it('the whole bulk path by clicks: choose fields, propose chunks, each chunk approved by a second administrator and typed on its own, run stops at the first failure, kill switch', async () => {
    const who = { n: 1 }; const w = journeyWorld({ jira: jira(), autoCollect: false }); await w.collect(); document.body.innerHTML = ''; const root = wireOpsBulk((k, p) => w.invoke(k, p, who.n), document)!; await open(root);
    await click(q('ft-ob-load')); expect(document.querySelectorAll('[data-ft-ob-candidate]')).toHaveLength(7); expect(q('ft-ob-pick').textContent).toMatch(/identification only/);
    await click(q('ft-ob-propose')); expect(q('ft-ob-status').textContent).toMatch(/acknowledgement/i); for (const e of document.querySelectorAll('[data-ft-ob-candidate]')) (e as HTMLInputElement).checked = true; await click(q('ft-ob-propose')); expect(q('ft-ob-status').textContent).toMatch(/Choose at least one|acknowledgement/);
    (q('ft-ob-ack') as HTMLInputElement).checked = true; await click(q('ft-ob-propose')); expect(q('ft-ob-status').textContent).toMatch(/2 chunk\(s\) planned.*Nothing has been changed/); expect(document.querySelectorAll('[data-ft-ob-chunk]')).toHaveLength(2); expect(w.jira.posts).toHaveLength(0);
    await click(q('ft-ob-approve-0')); expect(q('ft-ob-status').textContent).toMatch(/SELF_APPROVAL|REFUSED|not approved/i); who.n = 2; await click(q('ft-ob-approve-0')); expect(q('ft-ob-status').textContent).toMatch(/Chunk 1 approved/);
    await click(q('ft-ob-run')); expect(q('ft-ob-status').textContent).toMatch(/Type the confirmation of each chunk/); expect(w.jira.posts).toHaveLength(0);
    set('ft-ob-typed-0', 'trash wrong'); await click(q('ft-ob-run')); expect(q('ft-ob-status').textContent).toMatch(/Type exactly "TRASH customfield_50001 customfield_50002/); expect(w.jira.posts).toHaveLength(0);
    // chunk 2 is NOT approved: running it is refused as a whole (nothing is sent for chunk 1 either)
    set('ft-ob-typed-0', `TRASH ${['50001', '50002', '50003', '50004', '50005'].map((n) => `customfield_${n}`).join(' ')}`); set('ft-ob-typed-1', 'TRASH customfield_50006 customfield_50007'); await click(q('ft-ob-run')); expect(q('ft-ob-status').textContent).toMatch(/CHUNK_NOT_APPROVED/); expect(w.jira.posts).toHaveLength(0);
    await click(q('ft-ob-approve-1')); expect(q('ft-ob-status').textContent).toMatch(/Chunk 2 approved/); expect((q('ft-ob-typed-0') as HTMLInputElement).value).toBe('');   // a re-render clears every typed confirmation: each must be typed again
    set('ft-ob-typed-0', `TRASH ${['50001', '50002', '50003', '50004', '50005'].map((n) => `customfield_${n}`).join(' ')}`); set('ft-ob-typed-1', 'TRASH customfield_50006 customfield_50007'); w.jira.script = (c) => (c.method === 'POST' && c.path.includes('customfield_50006/') ? { status: 403 } : undefined);
    await click(q('ft-ob-run')); expect(document.querySelector('[data-ft-ob-summary]')!.textContent).toMatch(/Stopped: CHUNK_NOT_COMPLETED|confirmed by the engine/); expect(w.jira.trashPosts.length).toBeGreaterThanOrEqual(5); expect(w.jira.stateOf('customfield_50006')).toBe('ACTIVE'); expect(w.jira.stateOf('customfield_50001')).toBe('TRASHED');
    await click(q('ft-ob-verify-0')); expect(document.querySelector('[data-ft-ob-verified="0"]')!.textContent).toMatch(/5 of 5 field\(s\) verified/);
    await click(q('ft-ob-off-btn')); expect(q('ft-ob-status').textContent).toMatch(/Switched off/); expect(w.kill.allow).toBe(false);
  });
  it('no inventory yet: the screen says so and proposes nothing', async () => {
    const w = journeyWorld({ jira: jira(), autoCollect: false }); document.body.innerHTML = ''; const root = wireOpsBulk((k, p) => w.invoke(k, p, 1), document)!; await open(root); await click(q('ft-ob-load')); expect(q('ft-ob-status').textContent).toMatch(/No inventory has been collected yet/); expect(w.store.rows.size).toBe(0);
  });
});

describe('recommendation inbox screen', () => {
  it('lists, approves, rejects and cancels by clicks; shows the summary where only a verified change counts', async () => {
    const who = { n: 1 }; const w = journeyWorld({ jira: jira(3) }); const { EFFECTS_HASH } = await import('../../../../src/domain/enterprise/writes/trashField');
    const a = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_50001', acknowledgeEffects: EFFECTS_HASH }, 1); const b = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_50002', acknowledgeEffects: EFFECTS_HASH }, 1);
    document.body.innerHTML = ''; const root = wireOpsInbox((k, p) => w.invoke(k, p, who.n), document)!; expect(w.jira.calls.length).toBeGreaterThan(0); const before = w.jira.calls.length; await open(root);
    expect(document.querySelectorAll('[data-ft-oi-item]')).toHaveLength(2); for (const c of document.querySelectorAll('[data-ft-oi-item]')) { expect(c.querySelector('[data-ft-oi-why]')!.textContent).toMatch(/^Why this was raised: \S/); expect(c.querySelector('[data-ft-oi-notcovered]')!.textContent).toMatch(/^Not covered: \S/); expect(c.querySelector('[data-ft-oi-evidence]')!.textContent).toMatch(/^Evidence: stored inventory evidence [0-9a-f]{12}, \d+ reference/); for (const a of ['todo', 'risk', 'verify']) expect(c.querySelector(`[data-ft-oi-${a}]`)!.textContent).toMatch(/: .{30,}/); expect(c.textContent).not.toMatch(/Jira task|confidence|\d+%/i); }   // every card says why and what was not checked
    expect(document.querySelector('[data-ft-oi-summary]')!.textContent).toMatch(/2 identified.*0 verified as cleaned up/); expect(w.jira.calls.length).toBe(before);
    expect(root.textContent).toMatch(/approved together with its plan by a different administrator/); expect(document.querySelectorAll('[id^="ft-oi-approve-"]')).toHaveLength(0);
    set(`ft-oi-cid-${a.data.recommendation.recId}`, b.data.view.changeId); await click(q(`ft-oi-cancel-${a.data.recommendation.recId}`)); expect(q('ft-oi-status').textContent).toMatch(/Not cancelled|RECOMMENDATION_PLAN_MISMATCH/);
    set(`ft-oi-cid-${a.data.recommendation.recId}`, a.data.view.changeId); await click(q(`ft-oi-cancel-${a.data.recommendation.recId}`)); expect(q('ft-oi-status').textContent).toMatch(/plan is cancelled/); expect(w.jira.posts).toHaveLength(0);
    expect(document.querySelector(`[data-ft-oi-item="${a.data.recommendation.recId}"]`)!.textContent).toMatch(/REJECTED/);
  });
  it('drift items can be approved (records a decision only) or rejected; the empty inbox says nothing is pending; an unreadable inbox says so', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); document.body.innerHTML = ''; const root = wireOpsInbox((k, p) => w.invoke(k, p, 2), document)!; await open(root); expect(q('ft-oi-empty').textContent).toMatch(/Nothing is pending/);
    const { detectDriftRecommendationsStep } = await import('../../../../src/infra/enterprise/opintelDriftStep'); await w.collect('ui-inv-0001'); w.jira.fields.get('customfield_10002')!.name = 'Renamed'; await w.collect('ui-inv-0002'); await detectDriftRecommendationsStep({ kv: w.kv, clock: { nowMs: () => w.clock.t } as never });
    document.body.innerHTML = ''; const r2 = wireOpsInbox((k, p) => w.invoke(k, p, 2), document)!; await open(r2); const ap = document.querySelector('[id^="ft-oi-approve-"]') as HTMLElement; expect(ap).not.toBeNull(); await click(ap); expect(q('ft-oi-status').textContent).toMatch(/changes nothing in Jira/);
    const rj = document.querySelector('[id^="ft-oi-reject-"]') as HTMLElement | null; if (rj) { await click(rj); expect(q('ft-oi-status').textContent).toMatch(/Rejected/); }
    document.body.innerHTML = ''; const r3 = wireOpsInbox(async () => ({ ok: false, code: 'X' }), document)!; await open(r3); expect(q('ft-oi-status').textContent).toMatch(/could not be read/);
  });
});
