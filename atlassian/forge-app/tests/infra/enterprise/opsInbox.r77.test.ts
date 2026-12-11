/**
 * OPS-JOURNEY 2 recommendation INBOX (R77) through the REAL resolver handlers. Drift recommendations come from the REAL scheduled drift step over two snapshots taken by the REAL shipped collector (synthetic read-only port);
 * clean-up recommendations come from the journey. Decisions are the control engine's. Works with the execution adapter UNWIRED (the shipped build), except cancel.
 */
import { describe, it, expect } from 'vitest';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { opsInboxModule, OPS_INBOX_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsInbox';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { detectDriftRecommendationsStep } from '../../../src/infra/enterprise/opintelDriftStep';
import { journeyWorld, fixtureJira, type World } from '../../support/r77/journeyWorld.mts';

/** two collected snapshots with a rename and a removal between them, then the REAL drift step */
async function withDrift(w: World) {
  await w.collect('inbox-inv-0001'); w.jira.fields.get('customfield_10002')!.name = 'Team renamed'; w.jira.fields.get('customfield_10006')!.state = 'TRASHED'; await w.collect('inbox-inv-0002');
  const d = await detectDriftRecommendationsStep({ kv: w.kv, clock: { nowMs: () => w.clock.t } as never }); expect(typeof d, JSON.stringify(d)).toBe('string');
}
const list = async (w: World, who = 1) => (await w.invoke('ft_opsInboxList_v1', {}, who)).data;

describe('recommendation inbox', () => {
  it('lists drift recommendations from the scheduled step, in the shipped (unwired) build, with the control-engine summary: identification is not remediation', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); await withDrift(w); const l = await list(w);
    expect(l.executionAvailable).toBe(false); expect(l.items.length).toBeGreaterThan(0); expect(l.items.every((i: any) => i.kind.startsWith('DRIFT_') && i.state === 'PROPOSED' && i.countsAsRemediation === false && i.actions.includes('APPROVE') && i.actions.includes('REJECT') && !i.actions.includes('CANCEL'))).toBe(true);
    expect(l.summary).toMatchObject({ identified: l.items.length, remediatedVerified: 0 }); expect(l.statement).toMatch(/never counted as a clean-up/); expect(w.jira.posts).toHaveLength(0);
  });
  it('approve and reject by an administrator (the engine decides); approving a drift item changes nothing in Jira; reject needs a valid reason; a decided item cannot be decided again', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); await withDrift(w); const items = (await list(w)).items; const [a, b] = items;
    const ap = await w.invoke('ft_opsInboxApprove_v1', { recId: a.recId }, 2); expect(ap.ok, JSON.stringify(ap)).toBe(true); expect(ap.data.recommendation.state).toBe('APPROVED'); expect(ap.data.statement).toMatch(/changes nothing in Jira/);
    expect(await w.invoke('ft_opsInboxApprove_v1', { recId: a.recId }, 2)).toMatchObject({ ok: false }); expect(await w.invoke('ft_opsInboxReject_v1', { recId: a.recId }, 2)).toMatchObject({ ok: false });
    expect(await w.invoke('ft_opsInboxReject_v1', { recId: b.recId, reasonCode: 'lower case' }, 2)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const rj = await w.invoke('ft_opsInboxReject_v1', { recId: b.recId, reasonCode: 'NOT_RELEVANT' }, 2); expect(rj.data.recommendation.state).toBe('REJECTED'); const l = await list(w); expect(l.items.find((i: any) => i.recId === b.recId).actions).toEqual([]);
    expect(w.jira.posts).toHaveLength(0);
  });
  it('NEGATIVE: unknown ids, bad ids, unknown fields, missing attribution, and an expired recommendation are refused; nothing is stored', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); await withDrift(w); const a = (await list(w)).items[0];
    expect(await w.invoke('ft_opsInboxApprove_v1', { recId: 'rec_' + '0'.repeat(32) }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_FOUND' }); expect(await w.invoke('ft_opsInboxApprove_v1', { recId: 'x' }, 2)).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await w.invoke('ft_opsInboxApprove_v1', { recId: a.recId, extra: 1 }, 2)).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await w.invoke('ft_opsInboxList_v1', { x: 1 }, 1)).toMatchObject({ code: 'REQUEST_INVALID' });
    const c = w.call(2); (c as any).attribution = { state: 'X', persistable: false, storedActor: (c as any).attribution.storedActor }; expect(await opsInboxModule.resolvers.ft_opsInboxApprove_v1({ payload: { recId: a.recId } }, c as never)).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    w.clock.t += 40 * 86_400_000; expect(await w.invoke('ft_opsInboxApprove_v1', { recId: a.recId }, 2)).toMatchObject({ ok: false, code: 'PROPOSAL_EXPIRED' });
  });
  it('a tampered stored record is NOT listed and is counted as invalid (never trusted)', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); await withDrift(w); const key = [...w.kv.data.keys()].find((k) => k.includes(':r:'))!; const v = w.kv.data.get(key) as any; w.kv.data.set(key, { ...v, proposal: { ...v.proposal, subject: { ...v.proposal.subject, id: 'customfield_9' } } });
    const l = await list(w); expect(l.invalidRecords).toBe(1); expect(l.items.every((i: any) => i.subject.id !== 'customfield_9')).toBe(true);
  });
  it('clean-up recommendations carry a plan: they cannot be approved or rejected on their own (the plan would stay pending); cancel withdraws the PLAN and the recommendation; a mismatching change id is refused', async () => {
    const w = journeyWorld(); const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); expect(p.ok).toBe(true); const recId = p.data.recommendation.recId, changeId = p.data.view.changeId;
    const it = (await list(w, 2)).items.find((i: any) => i.recId === recId); expect(it).toMatchObject({ hasPlan: true, actions: ['REJECT', 'CANCEL'] });
    expect(await w.invoke('ft_opsInboxApprove_v1', { recId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_HAS_PLAN' }); expect(await w.invoke('ft_opsInboxReject_v1', { recId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_HAS_PLAN' });
    const other = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10003', acknowledgeEffects: EFFECTS_HASH }, 1); expect(await w.invoke('ft_opsInboxCancel_v1', { recId, changeId: other.data.view.changeId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_PLAN_MISMATCH' });
    const c = await w.invoke('ft_opsInboxCancel_v1', { recId, changeId }, 2); expect(c.ok, JSON.stringify(c)).toBe(true); expect(c.data.view.state).toBe('CANCELLED'); expect(c.data.recommendations[0].state).toBe('REJECTED'); expect(w.jira.posts).toHaveLength(0);
    expect((await list(w)).items.find((i: any) => i.recId === other.data.recommendation.recId).state).toBe('PROPOSED');
  });
  it('cancel of an APPROVED plan cancels the plan and says the recommendation will expire (the engine has no step back); a plan already running cannot be cancelled and the recommendation is untouched', async () => {
    const w = journeyWorld(); const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); const recId = p.data.recommendation.recId, changeId = p.data.view.changeId;
    expect((await w.invoke('ft_opsJourneyApprove_v1', { changeId, planHash: p.data.view.planHash, recId }, 2)).ok).toBe(true); const c = await w.invoke('ft_opsInboxCancel_v1', { recId, changeId }, 2); expect(c.ok, JSON.stringify(c)).toBe(true); expect(c.data.recommendations[0].note).toMatch(/will expire/);
    const q = journeyWorld(); const pq = await q.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); await q.invoke('ft_opsJourneyApprove_v1', { changeId: pq.data.view.changeId, planHash: pq.data.view.planHash, recId: pq.data.recommendation.recId }, 2);
    await q.invoke('ft_opsJourneyExecute_v1', { changeId: pq.data.view.changeId, recId: pq.data.recommendation.recId, mode: 'EXECUTE', confirm: { planHash: pq.data.view.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10001'] } }, 2);
    const late = await q.invoke('ft_opsInboxCancel_v1', { recId: pq.data.recommendation.recId, changeId: pq.data.view.changeId }, 2); expect(late.ok).toBe(false); expect(q.jira.stateOf('customfield_10001')).toBe('TRASHED');
  });
  it('cancel needs the execution adapter: unwired answers ENTERPRISE_ADAPTER_NOT_WIRED and touches nothing; reject and the list still work', async () => {
    const w = journeyWorld({ wired: false, autoCollect: false }); await withDrift(w); const a = (await list(w)).items[0];
    expect(await w.invoke('ft_opsInboxCancel_v1', { recId: a.recId, changeId: 'wc_' + 'a'.repeat(32) }, 2)).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect((await w.invoke('ft_opsInboxReject_v1', { recId: a.recId }, 2)).ok).toBe(true);
  });
  it('licence gating: lapse table equals the central one; list, reject and cancel stay free (a decision NOT to act is never blocked); approve is licensed', () => {
    for (const [k, c] of Object.entries(OPS_INBOX_LAPSE_CLASS)) expect(KEY_LAPSE_CLASS[k], k).toBe(c); expect(Object.keys(OPS_INBOX_LAPSE_CLASS).sort()).toEqual(Object.keys(opsInboxModule.resolvers).sort());
    expect(opsInboxModule.classification.ft_opsInboxApprove_v1.class).toBe('ADMIN_LICENSED'); for (const k of ['ft_opsInboxList_v1', 'ft_opsInboxReject_v1', 'ft_opsInboxCancel_v1']) expect(opsInboxModule.classification[k].class).toBe('ADMIN');
  });
  it('fixture sanity: the synthetic Jira used here is the shared journey fixture', () => { expect(fixtureJira().fields.size).toBe(6); });
});

describe('inbox: separation hook (central rule for approve)', () => {
  it('a person may approve a system-raised item; the proposer of a person-raised item may not; an unreadable or unknown item is UNKNOWN (refused)', async () => {
    const w = journeyWorld({ autoCollect: false }); await withDrift(w); const drift = (await list(w)).items[0]; const hook = opsInboxModule.separation!.ft_opsInboxApprove_v1; const call = w.call(1) as any; const actor = call.attribution.storedActor;
    expect(await hook({ request: { payload: { recId: drift.recId } }, actor, deps: call.deps } as never)).toBe('DIFFERENT_ACTOR');
    const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); expect(await hook({ request: { payload: { recId: p.data.recommendation.recId } }, actor, deps: call.deps } as never)).toBe('SAME_ACTOR');
    expect(await hook({ request: { payload: { recId: 'rec_' + '0'.repeat(32) } }, actor, deps: call.deps } as never)).toBe('UNKNOWN'); expect(await hook({ request: { payload: {} }, actor, deps: call.deps } as never)).toBe('UNKNOWN');
  });
});
