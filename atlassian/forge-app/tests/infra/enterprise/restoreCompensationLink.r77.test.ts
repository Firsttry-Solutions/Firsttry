/**
 * WC-C2 -> WC-C3 compensation link (R77): a COMPLETED restore (real restore workflow, synthetic Jira) is reversed only by a SEPARATELY proposed clean-up through the real ops-journey handlers.
 * The restore's plan hash and exact field travel in the recommendation; every ordinary clean-up control still applies (live checks, dependency scan, a different approver, confirmation, independent read-back). Refusals carry fixed codes. LOCAL_PROVEN only.
 */
import { describe, it, expect } from 'vitest';
import { journeyWorld, fixtureJira, type World } from '../../support/r77/journeyWorld.mts';
import { ctxOf } from '../../support/r77/writeFakes.mts';
import { approveRestore, executeRestore, proposeRestore, EFFECTS_HASH as RESTORE_HASH, type WorkflowDeps } from '../../../src/domain/enterprise/writes/restoreField';
import { WRITE_CAPABILITY_RESTORE_FIELD, WRITE_FLAG_RESTORE_FIELD } from '../../../src/domain/enterprise/writes/writePort';
import { loadRecommendation } from '../../../src/infra/enterprise/opintelStore';
import { EFFECTS_HASH as TRASH_HASH } from '../../../src/domain/enterprise/writes/trashField';

const port = (w: World) => ({
  async readField(id: string) { const f = w.jira.fields.get(id); return { status: 'OK' as const, value: f ? { state: f.state, name: f.name } : { state: 'ABSENT' as const, name: '' } }; },
  async readAssociations(id: string) { const f = w.jira.fields.get(id); return { status: 'OK' as const, value: { contextIds: f ? [...f.contexts] : [], projectIds: f ? [...f.projects] : [], screenIds: f ? [...f.screens] : [] } }; },
  async restoreField(id: string) { const f = w.jira.fields.get(id); if (!f || f.state !== 'TRASHED') return { status: 'NOT_FOUND' as const }; f.state = 'ACTIVE'; return { status: 'OK' as const, value: null }; },
});
const rdeps = (w: World): WorkflowDeps => ({ store: w.store as never, port: port(w) as never, audit: w.audit as never, nowMs: () => w.clock.t, env: () => ({ ...w.env, [WRITE_FLAG_RESTORE_FIELD]: 'true' }), killSwitchAllows: async () => true });
/** a completed restore of `id` by two administrators; returns the stored plan hash and change id */
async function restored(w: World, id: string) {
  const d = rdeps(w); const p = await proposeRestore(d, ctxOf(1), { fieldIds: [id], acknowledgeEffects: RESTORE_HASH }); expect(p.ok, JSON.stringify(p)).toBe(true); const v = (p as any).view;
  expect((await approveRestore(d, ctxOf(2), { changeId: v.changeId, planHash: v.planHash })).ok).toBe(true);
  const x = await executeRestore(d, ctxOf(2), { changeId: v.changeId, mode: 'EXECUTE', confirm: { effectsHash: RESTORE_HASH, planHash: v.planHash, actions: [WRITE_CAPABILITY_RESTORE_FIELD], itemCount: 1 } }); expect(x.ok, JSON.stringify(x)).toBe(true); expect((x as any).view.state).toBe('COMPLETED');
  return { restoreChangeId: v.changeId as string, restorePlanHash: v.planHash as string };
}
const world = () => journeyWorld({ jira: fixtureJira().add(10010, 'Revived', 'text', {}, 'TRASHED').add(10011, 'Revived used', 'select', { contexts: ['7'], projects: ['10000'], screens: ['5'] }, 'TRASHED') });
const propose = (w: World, id: string, compensates: unknown, who = 1) => w.invoke('ft_opsJourneyPropose_v1', { fieldId: id, acknowledgeEffects: TRASH_HASH, compensates }, who);

describe('restore compensation link', () => {
  it('a completed restore leads, through the ordinary clean-up path, to the field in the trash: hash carried, two administrators, confirmation, independent read-back', async () => {
    const w = world(); const c = await restored(w, 'customfield_10010'); expect(w.jira.stateOf('customfield_10010')).toBe('ACTIVE'); expect(w.jira.trashPosts).toHaveLength(0);
    const p = await propose(w, 'customfield_10010', c); expect(p.ok, JSON.stringify(p)).toBe(true); expect(w.jira.trashPosts).toHaveLength(0);   // proposing changes nothing
    expect(p.data.recommendation.change).toMatchObject({ operation: 'TRASH_FIELD', fieldId: 'customfield_10010', compensatesRestoreChange: c.restoreChangeId, restorePlanHash: c.restorePlanHash }); const stored: any = await loadRecommendation(w.kv, p.data.recommendation.recId); expect(stored.status).toBe('FOUND'); expect(stored.rec.proposal.evidence).toContain(`restore-plan:${c.restorePlanHash.slice(0, 16)}`);
    const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
    expect((await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 1)).ok).toBe(false);   // the proposer cannot approve
    const a = await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
    expect((await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE' }, 2)).code).toBe('CONFIRMATION_MISSING'); expect(w.jira.trashPosts).toHaveLength(0);
    const x = await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE', confirm: { planHash: a.data.view.planHash, effectsHash: TRASH_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10010'] } }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
    expect(x.data.recommendation.countsAsRemediation).toBe(false);   // not proven until the independent read
    const v = await w.invoke('ft_opsJourneyVerify_v1', ids, 1); expect(v.data.verified).toBe(true); expect(w.jira.stateOf('customfield_10010')).toBe('TRASHED');
  });
  const refused = async (w: World, id: string, comp: unknown, code: string) => { const r = await propose(w, id, comp); expect(r.ok, JSON.stringify(r)).toBe(false); expect(r.code).toBe(code); expect(w.jira.trashPosts).toHaveLength(0); return r; };
  it('refuses with fixed codes: plan hash mismatch, malformed link, unknown restore, field not in that restore', async () => {
    const w = world(); const c = await restored(w, 'customfield_10010');
    await refused(w, 'customfield_10010', { ...c, restorePlanHash: 'f'.repeat(64) }, 'COMPENSATION_PLAN_HASH_MISMATCH');
    await refused(w, 'customfield_10010', { ...c, extra: 1 }, 'COMPENSATION_REQUEST_INVALID'); await refused(w, 'customfield_10010', { restoreChangeId: 'nope', restorePlanHash: c.restorePlanHash }, 'COMPENSATION_REQUEST_INVALID');
    await refused(w, 'customfield_10010', { restoreChangeId: 'wc_' + '0'.repeat(32), restorePlanHash: c.restorePlanHash }, 'COMPENSATION_RESTORE_NOT_FOUND');
    await refused(w, 'customfield_10001', c, 'COMPENSATION_ITEM_NOT_IN_RESTORE');
  });
  it('refuses a restore that is not completed, and a record that is not a restore (a trash change is not a restore)', async () => {
    const w = world(); const d = rdeps(w); const p: any = await proposeRestore(d, ctxOf(1), { fieldIds: ['customfield_10010'], acknowledgeEffects: RESTORE_HASH });
    await refused(w, 'customfield_10010', { restoreChangeId: p.view.changeId, restorePlanHash: p.view.planHash }, 'COMPENSATION_RESTORE_NOT_COMPLETED');
    const t = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: TRASH_HASH }, 1); expect(t.ok).toBe(true);
    await refused(w, 'customfield_10001', { restoreChangeId: t.data.view.changeId, restorePlanHash: t.data.view.planHash }, 'COMPENSATION_RESTORE_NOT_FOUND');
  });
  it('refuses when the field changed since the restore, and when it is now in use', async () => {
    const w = world(); const c = await restored(w, 'customfield_10010'); w.jira.fields.get('customfield_10010')!.screens.push('9');
    await refused(w, 'customfield_10010', c, 'COMPENSATION_FIELD_CHANGED_SINCE_RESTORE');
    const u = world(); const cu = await restored(u, 'customfield_10011'); await refused(u, 'customfield_10011', cu, 'COMPENSATION_FIELD_NOW_IN_USE');
  });
  it('refuses when the field is no longer active (already trashed again) and when the live state cannot be read; compensation never weakens the clean-up checks (a referencing saved filter still refuses)', async () => {
    const w = world(); const c = await restored(w, 'customfield_10010'); w.jira.fields.get('customfield_10010')!.state = 'TRASHED';
    await refused(w, 'customfield_10010', c, 'COMPENSATION_FIELD_NOT_ACTIVE');
    const f = world(); const cf = await restored(f, 'customfield_10010'); f.jira.filters.push({ id: '1', name: 'Revived users', jql: 'cf[10010] is not EMPTY' });
    const r = await propose(f, 'customfield_10010', cf); expect(r.ok).toBe(false); expect(r.code).toBe('FIELD_REFERENCED_BY_FILTER'); expect(f.jira.trashPosts).toHaveLength(0);
  });
  it('without the link the clean-up proposal behaves exactly as before (no compensation fields)', async () => {
    const w = world(); const r = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: TRASH_HASH }, 1); expect(r.ok).toBe(true); expect(JSON.stringify(r.data.recommendation)).not.toMatch(/restore-plan|compensatesRestoreChange/);
  });
});
