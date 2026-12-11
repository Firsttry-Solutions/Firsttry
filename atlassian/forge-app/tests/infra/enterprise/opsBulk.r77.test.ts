/**
 * OPS-JOURNEY 2 BULK clean-up (R77) through the REAL resolver handlers, the REAL stored-inventory identification (the shipped collector over a synthetic read-only port), the OPEXEC bulk coordinator, the governed trash
 * workflow and the variant adapter, over a SYNTHETIC Jira. Hostile cases: no confirmation, unapproved chunk, self-approval, failure mid-run, kill switch between chunks, non-closed selection, replay, unwired build.
 */
import { describe, it, expect } from 'vitest';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { opsBulkModule, OPS_BULK_LAPSE_CLASS, MAX_BULK_FIELDS } from '../../../src/resolvers/enterprise/modules/opsBulk';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { journeyWorld, type World } from '../../support/r77/journeyWorld.mts';
import { JourneyJira } from '../../support/r77/journeyJira.mts';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { opsJourneyModule } from '../../../src/resolvers/enterprise/modules/opsJourney';
import { opsInboxModule } from '../../../src/resolvers/enterprise/modules/opsInbox';

const ids = (a: number, n: number) => Array.from({ length: n }, (_, i) => `customfield_${a + i}`);
/** 12 unused fields (3 chunks: 5, 5, 2), 1 used field, a name-triple (two unused + one used) */
function bulkJira(): JourneyJira { const j = new JourneyJira(); for (let i = 0; i < 12; i++) j.add(50001 + i, `Old ${i + 1}`, 'text'); j.add(50100, 'Live', 'select', { contexts: ['1'], projects: ['10000'], screens: ['5'] });
  j.add(50201, 'Tri', 'text'); j.add(50202, 'Tri', 'text'); j.add(50203, 'Tri', 'text', { contexts: ['1'], projects: ['10000'], screens: ['5'] }); return j; }
const confirmOf = (v: any) => ({ planHash: v.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: v.items.length, fieldIds: v.items.map((i: any) => i.fieldId) });
async function proposed(w: World, sel = ids(50001, 12)) { const r = await w.invoke('ft_opsBulkPropose_v1', { fieldIds: sel, acknowledgeEffects: EFFECTS_HASH }, 1); expect(r.ok, JSON.stringify(r)).toBe(true); return r.data; }
const approveAll = async (w: World, d: any, who = 2) => { const out: any[] = []; for (const c of d.chunks) { const a = await w.invoke('ft_opsBulkApprove_v1', { changeId: c.changeId, planHash: c.planHash }, who); expect(a.ok, JSON.stringify(a)).toBe(true); out.push(a.data.view); } return out; };
const execBody = (views: any[], mode: 'EXECUTE' | 'DRY_RUN' = 'EXECUTE') => ({ mode, chunks: views.map((v) => v.changeId), confirmations: views.map((v) => ({ changeId: v.changeId, confirm: confirmOf(v) })) });
const states = (w: World, sel: string[]) => sel.map((id) => w.jira.stateOf(id));

describe('bulk clean-up: the governed path in chunks', () => {
  it('propose splits 12 fields into chunks of 5/5/2, each its own plan; one recommendation per field; nothing is written; limits and the not-inspected list are shown', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w);
    expect(d.chunks.map((c: any) => c.fieldIds.length)).toEqual([5, 5, 2]); expect(new Set(d.chunks.map((c: any) => c.changeId)).size).toBe(3); expect(d.chunks.every((c: any) => c.status === 'PROPOSED')).toBe(true);
    expect(d.recommendations).toHaveLength(12); expect(d.recommendations.every((r: any) => r.state === 'PROPOSED' && r.countsAsRemediation === false)).toBe(true); expect(d.atomic).toBe(false);
    expect(d.notInspected.join(' ')).toMatch(/PRIVATE_FILTERS_OF_OTHER_USERS/); expect(d.limitations.join(' ')).toMatch(/VALUES_STORED_ON_ISSUES_ARE_NOT_READ/); expect(d.snapshot.complete).toBe(true);
    expect(w.jira.posts).toHaveLength(0); expect(w.store.rows.size).toBe(3);
  });
  it('each chunk is approved ON ITS OWN by a different administrator (own plan hash); self-approval is refused; approving chunk 1 does not approve chunk 2; a wrong plan hash is refused', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w); const [c1, c2] = d.chunks;
    expect(await w.invoke('ft_opsBulkApprove_v1', { changeId: c1.changeId, planHash: c1.planHash }, 1)).toMatchObject({ ok: false }); expect(await w.invoke('ft_opsBulkApprove_v1', { changeId: c1.changeId, planHash: c2.planHash }, 2)).toMatchObject({ ok: false });
    const a = await w.invoke('ft_opsBulkApprove_v1', { changeId: c1.changeId, planHash: c1.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true); expect(a.data.view.state).toBe('APPROVED'); expect(a.data.recommendations).toHaveLength(5); expect(a.data.recommendations.every((r: any) => r.state === 'APPROVED')).toBe(true);
    const g2 = await w.invoke('ft_opsJourneyGet_v1', { changeId: c2.changeId }, 1); expect(g2.data.view.state).toBe('PLANNED'); expect(w.jira.posts).toHaveLength(0);
  });
  it('EXECUTE needs a confirmation for EVERY named chunk and every chunk approved: otherwise nothing is written at all', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w); const views = await approveAll(w, d); const body = execBody(views);
    expect(await w.invoke('ft_opsBulkExecute_v1', { ...body, confirmations: body.confirmations.slice(0, 2) }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING', nothingChanged: true }); expect(w.jira.posts).toHaveLength(0);
    const w2 = journeyWorld({ jira: bulkJira() }); const d2 = await proposed(w2); const a1 = await w2.invoke('ft_opsBulkApprove_v1', { changeId: d2.chunks[0].changeId, planHash: d2.chunks[0].planHash }, 2); const g = await w2.invoke('ft_opsJourneyGet_v1', { changeId: d2.chunks[1].changeId }, 1);
    expect(await w2.invoke('ft_opsBulkExecute_v1', execBody([a1.data.view, g.data.view]), 2)).toMatchObject({ ok: false, code: 'CHUNK_NOT_APPROVED' }); expect(w2.jira.posts).toHaveLength(0);
    expect(await w.invoke('ft_opsBulkExecute_v1', { ...body, confirmations: body.confirmations.map((c: any) => ({ ...c, confirm: { ...c.confirm, planHash: 'f'.repeat(64) } })) }, 2)).toMatchObject({ ok: true, data: { run: { stoppedBecause: 'CHUNK_NOT_COMPLETED' } } }); expect(w.jira.posts).toHaveLength(0);   // a wrong confirmation is refused by the workflow: nothing sent
  });
  it('dry run changes nothing; the confirmed run trashes 12 fields in order; recommendations are EXECUTED_UNVERIFIED (not remediation) until each chunk is verified by an independent read; replay sends no second write', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w); const views = await approveAll(w, d);
    const dry = await w.invoke('ft_opsBulkExecute_v1', { chunks: views.map((v) => v.changeId) }, 2); expect(dry).toMatchObject({ ok: true, data: { mode: 'DRY_RUN' } }); expect(w.jira.posts).toHaveLength(0);
    const x = await w.invoke('ft_opsBulkExecute_v1', execBody(views), 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(x.data.run.stoppedBecause).toBeNull(); expect(x.data.run.chunks.map((c: any) => c.status)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED']); expect(x.data.summary).toMatchObject({ itemsVerified: 12, atomic: false }); expect(w.jira.trashPosts).toHaveLength(12);
    const list = (await w.invoke('ft_opsInboxList_v1', {}, 1)).data; expect(list.summary).toMatchObject({ identified: 12, executedUnverified: 12, remediatedVerified: 0 });
    const again = await w.invoke('ft_opsBulkExecute_v1', execBody(views), 2); expect(again.ok).toBe(true); expect(w.jira.trashPosts).toHaveLength(12);
    for (const c of d.chunks) { const v = await w.invoke('ft_opsBulkVerify_v1', { changeId: c.changeId }, 1); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verifiedCount).toBe(c.fieldIds.length); expect(v.data.fields.every((f: any) => f.recommendation.state === 'PROVEN' && f.recommendation.countsAsRemediation)).toBe(true); }
    expect((await w.invoke('ft_opsInboxList_v1', {}, 1)).data.summary.remediatedVerified).toBe(12);
  });
  it('STOP ON FIRST FAILURE: a refused write in chunk 2 stops the run; chunk 3 is NOT_ATTEMPTED and its fields stay active; chunk 1 stays done; the failed field is not counted', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w); const views = await approveAll(w, d); w.jira.script = (c) => (c.method === 'POST' && c.path.includes('customfield_50007/') ? { status: 403 } : undefined);
    const x = await w.invoke('ft_opsBulkExecute_v1', execBody(views), 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(x.data.run.stoppedBecause).toBe('CHUNK_NOT_COMPLETED'); const st = x.data.run.chunks.map((c: any) => c.status); expect(st[0]).toBe('COMPLETED'); expect(st[1]).not.toBe('COMPLETED'); expect(st[2]).toBe('NOT_ATTEMPTED');
    expect(states(w, ids(50001, 5)).every((s) => s === 'TRASHED')).toBe(true); expect(states(w, ids(50011, 2))).toEqual(['ACTIVE', 'ACTIVE']); expect(w.jira.stateOf('customfield_50007')).toBe('ACTIVE'); expect(x.data.summary.verdict).not.toBe('ALL_VERIFIED');
    const list = (await w.invoke('ft_opsInboxList_v1', {}, 1)).data; expect(list.summary.remediatedVerified).toBe(0); expect(list.summary.executedUnverified).toBeLessThan(12);
  });
  it('KILL SWITCH between chunks: switching off while chunk 1 runs stops before chunk 2; nothing else is sent; later chunks are NOT_ATTEMPTED with KILL_SWITCH_OFF', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w); const views = await approveAll(w, d); w.jira.script = (c) => { if (c.method === 'POST' && c.path.includes('customfield_50005/')) w.kill.allow = false; return undefined; };
    const x = await w.invoke('ft_opsBulkExecute_v1', execBody(views), 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(x.data.run.stoppedBecause).toBe('KILL_SWITCH_OFF'); expect(x.data.run.chunks[1].status).toBe('NOT_ATTEMPTED'); expect(x.data.run.chunks[2].status).toBe('NOT_ATTEMPTED'); expect(w.jira.trashPosts.length).toBeLessThanOrEqual(5);
    expect(states(w, ids(50006, 7)).every((s) => s === 'ACTIVE')).toBe(true);
  });
});

describe('bulk clean-up: refusals and hostile input', () => {
  it('only current candidates can be chosen: an in-use field, an unknown field and a not-closed duplicate selection are refused WITH the reason and nothing is planned', async () => {
    const w = journeyWorld({ jira: bulkJira() });
    expect(await w.invoke('ft_opsBulkPropose_v1', { fieldIds: ['customfield_50001', 'customfield_50100'], acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'FIELD_NOT_A_CANDIDATE', fieldId: 'customfield_50100', reasons: ['IN_USE'] });
    expect(await w.invoke('ft_opsBulkPropose_v1', { fieldIds: ['customfield_99999'], acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'FIELD_NOT_A_CANDIDATE', reasons: ['NOT_IN_INVENTORY'] });
    expect(await w.invoke('ft_opsBulkPropose_v1', { fieldIds: ['customfield_50201'], acknowledgeEffects: EFFECTS_HASH })).toMatchObject({ ok: false, code: 'SELECTION_NOT_CLOSED' });
    expect((await w.invoke('ft_opsBulkPropose_v1', { fieldIds: ['customfield_50201', 'customfield_50202'], acknowledgeEffects: EFFECTS_HASH })).ok).toBe(true);
    expect(w.jira.posts).toHaveLength(0);
  });
  it('request validation: empty, duplicate, too many, malformed ids, unknown fields and a missing acknowledgement are refused before any read', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const bad = (p: object) => w.invoke('ft_opsBulkPropose_v1', p, 1);
    for (const p of [{ fieldIds: [], acknowledgeEffects: EFFECTS_HASH }, { fieldIds: ['customfield_50001', 'customfield_50001'], acknowledgeEffects: EFFECTS_HASH }, { fieldIds: ids(60000, MAX_BULK_FIELDS + 1), acknowledgeEffects: EFFECTS_HASH }, { fieldIds: ['x'], acknowledgeEffects: EFFECTS_HASH }, { fieldIds: ['customfield_50001'], acknowledgeEffects: EFFECTS_HASH, extra: 1 }, { acknowledgeEffects: EFFECTS_HASH }]) expect(await bad(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await bad({ fieldIds: ['customfield_50001'], acknowledgeEffects: 'nope' })).toMatchObject({ ok: false, code: 'EFFECTS_NOT_ACKNOWLEDGED' });
    expect(await w.invoke('ft_opsBulkExecute_v1', { chunks: [] }, 1)).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await w.invoke('ft_opsBulkExecute_v1', { chunks: ['wc_' + 'a'.repeat(32)], mode: 'MAYBE' }, 1)).toMatchObject({ code: 'MODE_INVALID' });
    expect(w.jira.posts).toHaveLength(0); expect(w.store.rows.size).toBe(0);
  });
  it('a saved filter that refers to a chosen field drops it at the live re-check (reported), the others are still planned; an unreadable scan drops all and plans nothing', async () => {
    const w = journeyWorld({ jira: bulkJira() }); w.jira.filters.push({ id: '1', name: 'Old 2 filter', jql: 'project = X AND "Old 2" > 1' });
    const d = await proposed(w, ids(50001, 3)); expect(d.dropped).toEqual([{ fieldId: 'customfield_50002', reason: 'LIVE_RECHECK_REFERENCED_BY_FILTER' }]); expect(d.chunks[0].fieldIds).toEqual(['customfield_50001', 'customfield_50003']); expect(d.recommendations).toHaveLength(2);
    const u = journeyWorld({ jira: bulkJira() }); u.jira.script = (c) => (c.path.includes('/filter/search') ? { status: 500 } : undefined); const r = await u.invoke('ft_opsBulkPropose_v1', { fieldIds: ids(50001, 2), acknowledgeEffects: EFFECTS_HASH }, 1); expect(r.ok).toBe(true); expect(r.data.chunks).toEqual([]); expect(r.data.dropped.every((x: any) => x.reason === 'LIVE_RECHECK_DEPENDENCY_UNKNOWN')).toBe(true); expect(u.store.rows.size).toBe(0);
  });
  it('a field that becomes used between plan and run is not trashed (the workflow re-checks live) and the run stops', async () => {
    const w = journeyWorld({ jira: bulkJira() }); const d = await proposed(w, ids(50001, 7)); const views = await approveAll(w, d); w.jira.fields.get('customfield_50003')!.projects.push('10000');
    const x = await w.invoke('ft_opsBulkExecute_v1', execBody(views), 2); expect(x.ok).toBe(true); expect(w.jira.stateOf('customfield_50003')).toBe('ACTIVE'); expect(x.data.run.stoppedBecause).not.toBeNull(); expect(x.data.run.chunks[1].status).toBe('NOT_ATTEMPTED');
  });
  it('unwired (the shipped shell): every bulk key answers ENTERPRISE_ADAPTER_NOT_WIRED; nothing is read or written', async () => {
    const w = journeyWorld({ wired: false, jira: bulkJira() }); for (const k of Object.keys(opsBulkModule.resolvers)) expect(await w.invoke(k, {}, 1), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('licence gating: the lapse table equals the central table; propose/execute are NEW_PAID_WORK, approve/verify continue authorised work; every key is licensed and administrator-only', () => {
    for (const [k, c] of Object.entries(OPS_BULK_LAPSE_CLASS)) expect(KEY_LAPSE_CLASS[k], k).toBe(c); expect(Object.keys(OPS_BULK_LAPSE_CLASS).sort()).toEqual(Object.keys(opsBulkModule.resolvers).sort());
    for (const k of Object.keys(opsBulkModule.classification)) expect(opsBulkModule.classification[k].class).toBe('ADMIN_LICENSED');
  });
});

describe('registration: the write keys are person-attributed when wired through the registry', () => {
  it('every state-changing journey, bulk and inbox key is PERSON_ATTRIBUTED_WRITE (the guard supplies the attribution these handlers require); reads are not; the modules validate', () => {
    const reads = new Set(['ft_opsJourneyCollect_v1', 'ft_opsJourneyGet_v1', 'ft_opsInboxList_v1']);
    for (const m of [opsJourneyModule, opsBulkModule, opsInboxModule]) { const d = declareWiring(m); expect(validateEnterpriseModules([d]), m.name).toEqual([]); for (const k of Object.keys(m.resolvers)) expect(d.classification[k].attribution, k).toBe(reads.has(k) ? 'NONE' : 'PERSON_ATTRIBUTED_WRITE'); }
  });
});
