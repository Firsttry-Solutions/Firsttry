/** OPS-JOURNEY (R77): the first complete customer journey through the REAL resolver handlers and the variant adapter over a SYNTHETIC Jira: collect -> finding + limits -> propose + impact -> approve -> confirm -> execute -> independent verify -> monitor, plus failure, partial, kill-switch and licence-table paths. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { opsJourneyModule, OPS_JOURNEY_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsJourney';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { journeyPathAllowed } from '../../../variants/ops-journey/jiraJourneyPort';
import { journeyWorld, fixtureJira, type World } from '../../support/r77/journeyWorld.mts';
import { JourneyJira } from '../../support/r77/journeyJira.mts';

const confirm = (v: any, id: string) => ({ planHash: v.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: [id] });
/** propose (admin 1) + approve (admin 2) a clean-up of `id`; returns the ids */
async function planned(w: World, id = 'customfield_10001') {
  const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: id, acknowledgeEffects: EFFECTS_HASH }, 1); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await w.invoke('ft_opsJourneyApprove_v1', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { changeId: p.data.view.changeId as string, recId: p.data.recommendation.recId as string, view: a.data.view };
}
const run = (w: World, j: { changeId: string; recId: string; view: any }, id = 'customfield_10001', who = 2) => w.invoke('ft_opsJourneyExecute_v1', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view, id) }, who);
const recOf = async (w: World, recId: string) => (await w.invoke('ft_opsJourneyGet_v1', { recId }, 1)).data.recommendation;

describe('ops journey: the complete path', () => {
  it('collect shows candidates AND the coverage limitations; changes nothing', async () => {
    const w = journeyWorld(); const r = await w.invoke('ft_opsJourneyCollect_v1', {}); expect(r.ok).toBe(true); const f = r.data.finding;
    expect(f.candidates.map((c: any) => c.fieldId)).toEqual(['customfield_10001', 'customfield_10003']); expect(f.identification).toBe('IDENTIFICATION_ONLY_NOT_REMEDIATION');
    expect(f.excluded.find((e: any) => e.fieldId === 'customfield_10002').reason).toBe('IN_USE'); expect(f.excluded.filter((e: any) => e.reason === 'DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY').map((e: any) => e.fieldId)).toEqual(['customfield_10005', 'customfield_10006']);
    expect(f.coverageLimitations.join(' ')).toMatch(/VALUES_STORED_ON_ISSUES_ARE_NOT_READ/); expect(f.coverageLimitations.join(' ')).toMatch(/saved filters, automation rules/);
    expect(w.jira.posts).toHaveLength(0); expect(w.store.rows.size).toBe(0);
  });
  it('propose -> approve (different admin) -> dry run -> confirmed run -> independent verification -> monitor; counted as remediation ONLY after the independent read', async () => {
    const w = journeyWorld(); const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); expect(p.ok, JSON.stringify(p)).toBe(true);
    expect(p.data.impact).toMatchObject({ verdict: 'NO_OBSERVED_DEPENDENCY', observed: { contexts: 0, projects: 0, screens: 0 } }); expect(p.data.impact.statement).toMatch(/NOT proof/); expect(p.data.recommendation.state).toBe('PROPOSED'); expect(w.jira.posts).toHaveLength(0);
    const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
    expect(await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false });   // the proposer cannot approve
    expect((await recOf(w, ids.recId)).state).toBe('PROPOSED');
    const a = await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok).toBe(true); expect(a.data.recommendation.state).toBe('APPROVED');
    const dry = await w.invoke('ft_opsJourneyExecute_v1', ids, 2); expect(dry.ok).toBe(true); expect(dry.data.wouldTrash).toEqual(['customfield_10001']); expect(w.jira.posts).toHaveLength(0);
    expect(await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.posts).toHaveLength(0);
    expect(await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE', confirm: { ...confirm(a.data.view, 'customfield_10001'), planHash: 'f'.repeat(64) } }, 2)).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0);
    const x = await run(w, { ...ids, view: a.data.view }); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.trashPosts).toHaveLength(1); expect(w.jira.stateOf('customfield_10001')).toBe('TRASHED');
    expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false }); expect(x.data.statement).toMatch(/NOT yet verified/);
    const v = await w.invoke('ft_opsJourneyVerify_v1', ids, 1); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true, proofRef: ids.changeId }); expect(v.data.evidence).toMatchObject({ observedState: 'TRASHED', changeId: ids.changeId });
    expect(v.data.evidence.rollback.automated).toBe(false);
    const m = await w.invoke('ft_opsJourneyMonitor_v1', { recId: ids.recId }, 1); expect(m.data.recurrence.status).toBe('HOLDS'); expect(m.data.recommendation).toMatchObject({ state: 'MONITORING', countsAsRemediation: true });
    const s = await w.invoke('ft_opsJourneyGet_v1', {}, 1); expect(s.data.summary).toMatchObject({ identified: 1, remediatedVerified: 1 }); expect(w.audit.kinds().join()).toMatch(/WRITE_TRASH_FIELD_EXECUTION_FINISHED/);
  });
  it('monitoring: a look-alike unused field is flagged (no automatic action); the field coming back regresses the record and it stops counting', async () => {
    const w = journeyWorld(); const j = await planned(w); await run(w, j); await w.invoke('ft_opsJourneyVerify_v1', { changeId: j.changeId, recId: j.recId }, 1);
    w.jira.add(10009, 'Legacy budget', 'text'); await w.collect('journey-inv-0002'); const a = await w.invoke('ft_opsJourneyMonitor_v1', { recId: j.recId }, 1); expect(a.data.recurrence).toMatchObject({ status: 'HOLDS_BUT_NEW_LOOKALIKE_CANDIDATES', lookAlikeCandidates: ['customfield_10009'] }); expect(w.jira.trashPosts).toHaveLength(1);
    w.jira.fields.get('customfield_10001')!.state = 'ACTIVE'; await w.collect('journey-inv-0003'); const b = await w.invoke('ft_opsJourneyMonitor_v1', { recId: j.recId }, 1); expect(b.data.recurrence.status).toBe('REGRESSED_FIELD_ACTIVE_AGAIN'); expect(b.data.recommendation).toMatchObject({ state: 'REGRESSED', countsAsRemediation: false });
    expect(await w.invoke('ft_opsJourneyMonitor_v1', { recId: j.recId }, 1)).toMatchObject({ ok: false });
  });
});

describe('ops journey: refusal, failure, partial and kill-switch paths', () => {
  it('only a current candidate can be proposed (used, review-only, unknown and absent fields are refused with the reason); acknowledgement required', async () => {
    const w = journeyWorld(); for (const [id, why] of [['customfield_10002', 'IN_USE'], ['customfield_10005', 'DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY'], ['customfield_99999', 'NOT_IN_INVENTORY']] as const) expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: id, acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'FIELD_NOT_A_CANDIDATE', reasons: [why] });
    expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: 'nope' })).toMatchObject({ ok: false }); expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'x', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH, extra: 1 })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(w.jira.posts).toHaveLength(0); expect(w.store.rows.size).toBe(0);
  });
  it('saved-filter dependency: a referencing filter refuses the proposal; an incomplete or failing scan is UNKNOWN and refuses; a clean scan is recorded in the impact with its scope', async () => {
    const w = journeyWorld(); w.jira.filters.push({ id: '1', name: 'Budget filter', jql: 'cf[10001] is not EMPTY' }); expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'FIELD_REFERENCED_BY_FILTER' });
    w.jira.filters.length = 0; w.jira.filters.push({ id: '2', name: 'By name', jql: 'project = X AND "Legacy budget" > 1' }); expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ code: 'FIELD_REFERENCED_BY_FILTER' }); expect(w.store.rows.size).toBe(0); expect(w.jira.posts).toHaveLength(0);
    const b = journeyWorld(); b.jira.script = (c) => (c.path.includes('/filter/search') ? { status: 500 } : undefined); expect(await b.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'FIELD_DEPENDENCY_UNKNOWN' });
    const c = journeyWorld(); c.jira.script = (x) => (x.path.includes('/filter/search') ? { status: 200, body: { values: [], startAt: 0, maxResults: 100, total: 5, isLast: true } } : undefined); expect(await c.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ code: 'FIELD_DEPENDENCY_UNKNOWN' }); expect(c.store.rows.size).toBe(0);
    const d = journeyWorld(); const p = await d.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }); expect(p.ok).toBe(true); expect(p.data.impact.savedFilters).toEqual({ referencing: 0, scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' }); expect(p.data.impact.notRead.join(' ')).toMatch(/PRIVATE_FILTERS_OF_OTHER_USERS/);
  });
  it('hostile collector pages (malformed, short, server error) never produce a finding: the collection ends in an explicit refusal or an UNKNOWN section, and identification offers NO candidate', async () => {
    const a = journeyWorld({ autoCollect: false }); a.inv.fault = () => 'MALFORMED'; const ca = await a.collect(); expect(ca.ok === false || ca.data.fieldsState !== 'COMPLETE').toBe(true);
    const noCand = (r: any) => { if (r.ok) { expect(r.data.snapshot.complete).toBe(false); expect(r.data.finding.candidates).toEqual([]); } }; noCand(await a.invoke('ft_opsJourneyCollect_v1', {})); expect(a.jira.posts).toHaveLength(0);
    const b = journeyWorld({ autoCollect: false }); b.inv.fault = () => 'SERVER_ERROR'; const cb = await b.collect(); expect(cb.ok === false || cb.data.fieldsState !== 'COMPLETE').toBe(true); noCand(await b.invoke('ft_opsJourneyCollect_v1', {}));
    const c = journeyWorld({ autoCollect: false }); c.inv.fault = (k) => (k === 'fields' ? 'SHORT_PAGE' : null); const cc = await c.collect(); const f = await c.invoke('ft_opsJourneyCollect_v1', {});
    if (cc.ok && cc.data.seq !== undefined) { expect(f.ok).toBe(true); if (f.data.snapshot.complete === false) expect(f.data.finding.candidates).toEqual([]); } else expect(f.ok).toBe(false);
  });
  it('no stored inventory: an explicit NO_INVENTORY_SNAPSHOT with the next step; nothing is read from Jira and nothing is assumed', async () => {
    const w = journeyWorld({ autoCollect: false }); const r = await w.invoke('ft_opsJourneyCollect_v1', {}); expect(r).toMatchObject({ ok: false, code: 'NO_INVENTORY_SNAPSHOT' }); expect(r.nextStep).toMatch(/ft_collectInventory_v1/); expect(w.jira.calls).toHaveLength(0);
    expect(await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'NO_INVENTORY_SNAPSHOT' }); expect(w.store.rows.size).toBe(0);
  });
  it('the 200-field limit is gone: 620 fields are collected in resumable slices (a rate limit pauses and resumes from the checkpoint) and identification is complete over all of them', async () => {
    const big = new JourneyJira(); for (let i = 1; i <= 620; i++) big.add(30000 + i, `F${i}`, 'text', i % 2 === 0 ? { contexts: ['1'], projects: ['10000'], screens: ['5'] } : {}); const w = journeyWorld({ jira: big, autoCollect: false });
    w.inv.fault = (k, _s, n) => (k === 'fields' && n === 4 ? 'RATE_LIMIT' : null); const c = await w.collect('journey-big-0001'); expect(c.ok, JSON.stringify(c)).toBe(true); expect(c.data.fieldsState).toBe('COMPLETE'); expect(c.data.progress.fieldsRead).toBe(620);
    const f = (await w.invoke('ft_opsJourneyCollect_v1', {})).data; expect(f.snapshot.complete).toBe(true); expect(f.finding.fieldsRead).toBe(620); expect(f.finding.truncated).toBe(false); expect(f.finding.candidates).toHaveLength(310); expect(w.jira.posts).toHaveLength(0);
  });
  it('an incomplete stored field list offers NO candidate and says so (complete-or-UNKNOWN); a stale snapshot is flagged; unknown counts exclude the field; recent use, locked fields and untracked dates are never candidates', async () => {
    const w = journeyWorld({ autoCollect: false }); w.inv.fault = (k, s) => (k === 'fields' && s >= 50 ? 'SERVER_ERROR' : null); const big = w.jira; for (let i = 1; i <= 80; i++) big.add(40000 + i, `G${i}`, 'text');
    const c = await w.collect('journey-part-0001'); if (c.ok && c.data.seq !== undefined) { const f = (await w.invoke('ft_opsJourneyCollect_v1', {})).data; expect(f.snapshot.complete).toBe(false); expect(f.finding.candidates).toEqual([]); expect(f.finding.coverageLimitations.join(' ')).toMatch(/INVENTORY INCOMPLETE/); }
    const x = journeyWorld({ autoCollect: false }); x.inv.lastUsed.set('customfield_10001', { type: 'TRACKED', value: '2026-11-01T00:00:00.000+0000' }); x.inv.locked.add('customfield_10003'); await x.collect();
    const r = (await x.invoke('ft_opsJourneyCollect_v1', {})).data; expect(r.finding.candidates).toEqual([]); expect(r.finding.excluded.find((e: any) => e.fieldId === 'customfield_10001').reason).toBe('RECENT_USE_TRACKED'); expect(r.finding.excluded.find((e: any) => e.fieldId === 'customfield_10003').reason).toBe('LOCKED_FIELD');
    x.clock.t += 10 * 86_400_000; const st = (await x.invoke('ft_opsJourneyCollect_v1', {})).data; expect(st.snapshot.stale).toBe(true); expect(st.finding.coverageLimitations.join(' ')).toMatch(/older than a week/);
  });
  it('kill switch: off before the run, flag off, and an unreadable switch each send nothing; the recommendation stays APPROVED', async () => {
    const w = journeyWorld(); const j = await planned(w); w.kill.allow = false; expect(await run(w, j)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(w.jira.posts).toHaveLength(0); expect((await recOf(w, j.recId)).state).toBe('APPROVED');
    w.kill.allow = true; w.env.ENTERPRISE_WRITE_TRASH_FIELD = undefined; expect(await run(w, j)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(w.jira.posts).toHaveLength(0);
    w.env.ENTERPRISE_WRITE_TRASH_FIELD = 'true'; const off = await w.invoke('ft_opsJourneyDisable_v1', {}, 1); expect(off.data.switchOn).toBe(false); expect(await run(w, j)).toMatchObject({ code: 'KILL_SWITCH_OFF' });
    const on = await w.invoke('ft_opsJourneyEnable_v1', {}, 1); expect(on.data.switchOn).toBe(true); const x = await run(w, j); expect(x.ok).toBe(true); expect(w.jira.trashPosts).toHaveLength(1);
    const f = journeyWorld(); f.env.ENTERPRISE_WRITE_TRASH_FIELD = undefined; expect(await f.invoke('ft_opsJourneyEnable_v1', {}, 1)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect((await f.invoke('ft_opsJourneyGet_v1', {}, 1)).data.status).toBe('DISABLED_BY_DEPLOYMENT');
  });
  it('kill switch closed INSIDE the adapter after the engine passed it: no POST, the run does not count', async () => {
    const w = journeyWorld(); const j = await planned(w); w.adapter.open = false;
    const x = await run(w, j); expect(w.jira.trashPosts).toHaveLength(0); expect(w.jira.stateOf('customfield_10001')).toBe('ACTIVE'); expect(x.ok === true ? x.data.view.state : x.code).not.toBe('COMPLETED');
    const rec = (await w.invoke('ft_opsJourneyGet_v1', { recId: j.recId }, 1)).data.recommendation; expect(rec.countsAsRemediation).toBe(false);
  });
  it('a write answered 204 that changed nothing is NOT a clean-up: execution FAILED, verification refused, never counted', async () => {
    const w = journeyWorld(); const j = await planned(w); w.jira.trashNoop = true; const x = await run(w, j); expect(x.ok).toBe(true); expect(x.data.view.state).not.toBe('COMPLETED'); expect(x.data.recommendation).toMatchObject({ state: 'EXECUTION_FAILED', countsAsRemediation: false });
    expect(await w.invoke('ft_opsJourneyVerify_v1', { changeId: j.changeId, recId: j.recId }, 1)).toMatchObject({ ok: false }); expect((await w.invoke('ft_opsJourneyGet_v1', {}, 1)).data.summary.remediatedVerified).toBe(0);
  });
  it('applied-then-connection-dropped is reconciled by reading back (no second trash); partial/rate-limited runs are not recorded as executed', async () => {
    const a = journeyWorld(); const ja = await planned(a); a.jira.script = (c) => (c.method === 'POST' ? 'APPLY_THEN_THROW' : undefined); const xa = await run(a, ja); expect(a.jira.trashPosts).toHaveLength(1); expect(xa.ok).toBe(true); expect(a.jira.stateOf('customfield_10001')).toBe('TRASHED');
    a.jira.script = null; const va = await a.invoke('ft_opsJourneyVerify_v1', { changeId: ja.changeId, recId: ja.recId }, 1); expect(va.data.verified).toBe(true);
    const b = journeyWorld(); const jb = await planned(b); b.jira.script = (c) => (c.method === 'POST' ? { status: 429, headers: { 'Retry-After': '30' } } : undefined); const xb = await run(b, jb); expect(b.jira.stateOf('customfield_10001')).toBe('ACTIVE');
    expect(xb.ok === true ? xb.data.recommendation.state : 'refused').not.toBe('PROVEN'); expect((await recOf(b, jb.recId)).countsAsRemediation).toBe(false);
    const c = journeyWorld(); const jc = await planned(c); c.jira.script = (x) => (x.method === 'POST' ? { status: 403 } : undefined); const xc = await run(c, jc); expect(c.jira.stateOf('customfield_10001')).toBe('ACTIVE'); expect(xc.ok === true ? xc.data.recommendation.state : 'refused').not.toBe('PROVEN');
  });
  it('verification is INDEPENDENT: a field restored after the run is NOT verified; an unreadable read-back verifies nothing; a re-run cannot be verified twice', async () => {
    const w = journeyWorld(); const j = await planned(w); await run(w, j); w.jira.fields.get('customfield_10001')!.state = 'ACTIVE';
    const v = await w.invoke('ft_opsJourneyVerify_v1', { changeId: j.changeId, recId: j.recId }, 1); expect(v.ok).toBe(true); expect(v.data.verified).toBe(false); expect(v.data.recommendation).toMatchObject({ state: 'VERIFICATION_FAILED', countsAsRemediation: false }); expect(v.data.statement).toMatch(/NOT verified/);
    const u = journeyWorld(); const ju = await planned(u); await run(u, ju); u.jira.script = (c) => (c.path.includes('search') ? { status: 500 } : undefined); expect(await u.invoke('ft_opsJourneyVerify_v1', { changeId: ju.changeId, recId: ju.recId }, 1)).toMatchObject({ ok: false, code: 'READ_BACK_UNAVAILABLE' });
    expect((await recOf(u, ju.recId)).state).toBe('EXECUTED_UNVERIFIED'); u.jira.script = null; expect((await u.invoke('ft_opsJourneyVerify_v1', { changeId: ju.changeId, recId: ju.recId }, 1)).data.verified).toBe(true);
    expect(await u.invoke('ft_opsJourneyVerify_v1', { changeId: ju.changeId, recId: ju.recId }, 1)).toMatchObject({ ok: false });
  });
  it('a field that became used after the plan is not trashed (drift refusal); a recommendation for another plan is refused; execute needs APPROVED; replay sends nothing', async () => {
    const w = journeyWorld(); const j = await planned(w); w.jira.fields.get('customfield_10001')!.projects.push('10000'); const x = await run(w, j); expect(w.jira.trashPosts).toHaveLength(0); expect(x.ok === true ? x.data.view.state : x.code).not.toBe('COMPLETED'); expect(w.jira.stateOf('customfield_10001')).toBe('ACTIVE');
    const m = journeyWorld(); const p1 = await m.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); const p3 = await m.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10003', acknowledgeEffects: EFFECTS_HASH }, 1);
    expect(await m.invoke('ft_opsJourneyApprove_v1', { changeId: p1.data.view.changeId, planHash: p1.data.view.planHash, recId: p3.data.recommendation.recId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_PLAN_MISMATCH' });
    expect(await m.invoke('ft_opsJourneyExecute_v1', { changeId: p1.data.view.changeId, recId: p1.data.recommendation.recId, mode: 'EXECUTE', confirm: confirm(p1.data.view, 'customfield_10001') }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_APPROVED' }); expect(m.jira.posts).toHaveLength(0);
    const r = journeyWorld(); const jr = await planned(r); await run(r, jr); const again = await run(r, jr); expect(r.jira.trashPosts).toHaveLength(1); expect(again.ok === true ? again.data.replayed ?? true : true).toBeTruthy();
  });
  it('cancel rejects the PROPOSED recommendation; nothing changed', async () => {
    const w = journeyWorld(); const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); const c = await w.invoke('ft_opsJourneyCancel_v1', { changeId: p.data.view.changeId, recId: p.data.recommendation.recId }, 1);
    expect(c.ok).toBe(true); expect(c.data.recommendation.state).toBe('REJECTED'); expect(w.jira.posts).toHaveLength(0);
  });
});

describe('ops journey: shipped-surface compatibility and licence table', () => {
  it('unwired (the shipped shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing reads or writes Jira', async () => {
    const w = journeyWorld({ wired: false }); const reads = ['ft_opsJourneyCollect_v1', 'ft_opsJourneyGet_v1'];
    for (const k of Object.keys(opsJourneyModule.resolvers).filter((x) => !reads.includes(x))) expect(await w.invoke(k, {}, 1), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.jira.calls).toHaveLength(0);
    // identification and the list work WITHOUT the execution adapter (the shipped build): they need storage only, and say execution is not available
    const f = await w.invoke('ft_opsJourneyCollect_v1', {}, 1); expect(f).toMatchObject({ ok: true, data: { source: 'STORED_INVENTORY_SNAPSHOT', executionAvailable: false } }); expect(f.data.finding.candidates.map((c: any) => c.fieldId)).toEqual(['customfield_10001', 'customfield_10003']);
    expect(await w.invoke('ft_opsJourneyGet_v1', {}, 1)).toMatchObject({ ok: true, data: { executionAvailable: false, status: 'EXECUTION_NOT_AVAILABLE' } }); expect(await w.invoke('ft_opsJourneyGet_v1', { changeId: 'wc_' + 'a'.repeat(32) }, 1)).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
  });
  it('missing persistable attribution is refused before any read or write', async () => {
    const w = journeyWorld(); const c = w.call(1); c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; expect(await opsJourneyModule.resolvers.ft_opsJourneyPropose_v1({ payload: { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH } }, c)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('licence table: pinned equal to KEY_LAPSE_CLASS; free floor (collect, disable, cancel, view) is never paid; new paid work and execution are; module validates against the registry', () => {
    for (const [k, c] of Object.entries(OPS_JOURNEY_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c);
    expect(Object.keys(OPS_JOURNEY_LAPSE_CLASS).sort()).toEqual(Object.keys(opsJourneyModule.resolvers).sort());
    const cl = opsJourneyModule.classification; for (const k of ['ft_opsJourneyCollect_v1', 'ft_opsJourneyGet_v1', 'ft_opsJourneyDisable_v1', 'ft_opsJourneyCancel_v1']) expect(cl[k].class, k).toBe('ADMIN');
    for (const k of ['ft_opsJourneyPropose_v1', 'ft_opsJourneyApprove_v1', 'ft_opsJourneyExecute_v1', 'ft_opsJourneyVerify_v1', 'ft_opsJourneyMonitor_v1', 'ft_opsJourneyEnable_v1']) expect(cl[k].class, k).toBe('ADMIN_LICENSED');
    expect(validateEnterpriseModules([declareWiring(opsJourneyModule)])).toEqual([]);
  });
  it('adapter allowlist: only a paged custom-field read and the single trash POST exist; restore, delete and other paths are refused', () => {
    expect(journeyPathAllowed('POST', '/rest/api/3/field/customfield_10001/trash')).toBe(true); for (const p of ['/rest/api/3/field/customfield_10001/restore', '/rest/api/3/field/customfield_10001', '/rest/api/3/field/10001/trash', '/rest/api/3/project/ABC/role/1']) expect(journeyPathAllowed('POST', p), p).toBe(false);
    expect(journeyPathAllowed('GET', '/rest/api/3/field/search?type=custom&maxResults=50&startAt=0')).toBe(true); expect(journeyPathAllowed('GET', '/rest/api/3/myself')).toBe(false);
  });
  it('shipped manifest and shipped code: no write scope, no import of the variant adapter or the synthetic Jira anywhere under src/', () => {
    const m = readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8').replace(/^\s*#.*$/gm, ''); expect(m).not.toMatch(/write:|delete:|manage:/); expect(m).not.toMatch(/opsJourney|ops-journey/);
    const files: string[] = []; const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(p)) files.push(p); } }; walk(join(__dirname, '../../../src'));
    for (const f of files) { const t = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(t, f).not.toMatch(/variants\/ops-journey|journeyJira|syntheticJira/); }
  });
  it('source: no new silent catch; the module catches only into an explicit failure value', () => {
    const t = readFileSync(join(__dirname, '../../../src/resolvers/enterprise/modules/opsJourney.ts'), 'utf8'); expect(t).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
  });
});
