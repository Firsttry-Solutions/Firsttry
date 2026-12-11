/** OPS-RESTORE (R77): the configuration-restoration customer journey through the REAL resolver handlers, the real C9 restore engine and the variant adapter over a SYNTHETIC Jira, bound to a signed snapshot, including the restore-access safety checks. */
import { describe, it, expect } from 'vitest';
import { configRestoreEngine } from '../../../src/domain/enterprise/writes/configRestore';
import { opsRestoreModule, OPS_RESTORE_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsRestore';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { restoreWorld, RESTORE_ACTOR_ITEM, RESTORE_GRANT_ITEM, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const EFF = configRestoreEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['CONFIG_RESTORE'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('restore', `ft_opsRestore${k}_v1`, p, who);
const proposeItem = (w: RestoreWorld, item: unknown = RESTORE_GRANT_ITEM, who = 1, ctx: any = w.snapshotContext) => inv(w, 'Propose', { item, ...ctx, acknowledgeEffects: EFF }, who);
async function planned(w: RestoreWorld, item: unknown = RESTORE_GRANT_ITEM) {
  const p = await proposeItem(w, item); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { changeId: p.data.view.changeId as string, recId: p.data.recommendation.recId as string, view: a.data.view };
}
const run = (w: RestoreWorld, j: { changeId: string; recId: string; view: any }, who = 2) => inv(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view) }, who);
const recOf = async (w: RestoreWorld, recId: string) => (await inv(w, 'Get', { recId })).data.recommendation;
const stateOf = (x: any) => (x.ok === true ? x.data.recommendation?.state ?? x.data.view?.state : x.code);

describe('ops restore journey: the complete path', () => {
  it('explicit grant: propose (snapshot-bound, access-safety checked) -> approve (different admin) -> dry run -> confirmed run -> independent verify -> monitor', async () => {
    const w = restoreWorld(); const p = await proposeItem(w); expect(p.ok, JSON.stringify(p)).toBe(true); expect(p.data.recommendation).toMatchObject({ state: 'PROPOSED', kind: 'DRIFT_RESTORE' }); expect(w.jira.posts).toHaveLength(0);
    const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
    expect(await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false });   // the proposer cannot approve
    const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true); expect(a.data.recommendation.state).toBe('APPROVED');
    const dry = await inv(w, 'Execute', ids, 2); expect(dry.ok, JSON.stringify(dry)).toBe(true); expect(w.jira.posts).toHaveLength(0); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(false);
    expect(await inv(w, 'Execute', { ...ids, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.posts).toHaveLength(0);
    expect(await inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: { ...confirm(a.data.view), planHash: 'f'.repeat(64) } }, 2)).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0);
    const x = await run(w, { ...ids, view: a.data.view }); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(true);
    expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false }); expect(x.data.statement).toMatch(/NOT yet verified/);
    const v = await inv(w, 'Verify', ids, 1); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true, proofRef: ids.changeId });
    expect(v.data.evidence).toMatchObject({ observedPresent: true, changeId: ids.changeId }); expect(v.data.statement).toMatch(/not a universal rollback/);
    const m = await inv(w, 'Monitor', { recId: ids.recId }, 1); expect(m.data.recurrence.status).toBe('HOLDS'); expect(m.data.recommendation).toMatchObject({ state: 'MONITORING', countsAsRemediation: true });
    w.jira.schemes.get('10000')!.grants = w.jira.schemes.get('10000')!.grants.filter((g: any) => g.holder.parameter !== 'restored-group');   // someone removes it again
    const r = await inv(w, 'Monitor', { recId: ids.recId }, 1); expect(r.data.recurrence.status).toBe('REGRESSED'); expect(r.data.recommendation).toMatchObject({ state: 'REGRESSED', countsAsRemediation: false });
    expect(w.audit.kinds().join()).toMatch(/CONFIG_RESTORE/);
  });
  it('explicit role actor from the same signed snapshot', async () => {
    const w = restoreWorld(); const j = await planned(w, RESTORE_ACTOR_ITEM); const x = await run(w, j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.hasGroupActor('OPS', '10002', 'restored-actors')).toBe(true);
    const v = await inv(w, 'Verify', { changeId: j.changeId, recId: j.recId }, 1); expect(v.data.verified).toBe(true); expect(v.data.recommendation.countsAsRemediation).toBe(true);
  });
  it('a stored DRIFT_RESTORE recommendation (missing custom field, restorable from the trash) is restored from the snapshot and verified by an independent read', async () => {
    const w = restoreWorld(); const rec = await w.seed('DRIFT_RESTORE', 'RESTORE', null, 'customfield_10001', 'INVENTORY_DRIFT');
    const c = await inv(w, 'Collect', {}); expect(c.ok).toBe(true); expect(c.data.eligible.map((e: any) => e.recId)).toEqual([rec.recId]); expect(c.data.limitations.join(' ')).toMatch(/snapshot/i);
    const p = await inv(w, 'Propose', { recId: rec.recId, ...w.snapshotContext, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
    const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
    const x = await run(w, { changeId: p.data.view.changeId, recId: rec.recId, view: a.data.view }); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.fields.get('customfield_10001')!.state).toBe('ACTIVE');
    const v = await inv(w, 'Verify', { recId: rec.recId, changeId: p.data.view.changeId }, 1); expect(v.data.verified).toBe(true); expect(v.data.recommendation.state).toBe('PROVEN');
    expect((await inv(w, 'Get', {})).data.summary.remediatedVerified).toBe(1);
  });
  it('collect lists only restorable drift items and names what stays review-only; changes nothing', async () => {
    const w = restoreWorld(); await w.seed('DRIFT_RESTORE', 'RESTORE', { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holderType: 'anyone', holderParameter: 'x' }, 'pg_anyone', 'INVENTORY_DRIFT');
    const c = await inv(w, 'Collect', {}); expect(c.ok).toBe(true); expect(c.data.eligible).toEqual([]); expect(c.data.unsupportedByReason).toMatchObject({ HOLDER_TYPE_NOT_SUPPORTED: 1 }); expect(w.jira.calls).toHaveLength(0); expect(w.stores.opsRestore.rows.size).toBe(0);
  });
});

describe('ops restore journey: restore-access safety (a snapshot is history, not present authorisation)', () => {
  it('no current policy, a denied permission or a disallowed component refuses the plan; nothing is stored or sent', async () => {
    const a = restoreWorld({ policy: null }); expect((await proposeItem(a)).ok).toBe(false); expect(a.stores.opsRestore.rows.size).toBe(0); expect(a.jira.posts).toHaveLength(0);
    const b = restoreWorld({ policy: { version: 'p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: ['BROWSE_PROJECTS'] } as any }); expect((await proposeItem(b)).ok).toBe(false); expect(b.stores.opsRestore.rows.size).toBe(0);
    const c = restoreWorld({ policy: { version: 'p1', allowedComponents: ['C2_FIELD'], deniedPermissions: [] } as any }); expect((await proposeItem(c)).ok).toBe(false); expect(c.jira.posts).toHaveLength(0);
  });
  it('the acting administrator must hold the right NOW: lost authority refuses at proposal and, after approval, at execution (nothing sent)', async () => {
    const a = restoreWorld(); a.jira.mayAdminister = false; expect((await proposeItem(a)).ok).toBe(false); expect(a.jira.posts).toHaveLength(0);
    const w = restoreWorld(); const j = await planned(w); w.jira.mayAdminister = false; const x = await run(w, j); expect(w.jira.posts).toHaveLength(0); expect(stateOf(x)).not.toBe('COMPLETED'); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(false); expect((await recOf(w, j.recId)).countsAsRemediation).toBe(false);
  });
  it('a snapshot that is not the signed one (unknown id, wrong digest) refuses the plan', async () => {
    const w = restoreWorld(); expect((await proposeItem(w, RESTORE_GRANT_ITEM, 1, { snapshotId: 'snap_00000000deadbeef', snapshotDigest: w.snapshotContext.snapshotDigest })).ok).toBe(false);
    expect((await proposeItem(w, RESTORE_GRANT_ITEM, 1, { snapshotId: w.snapshotContext.snapshotId, snapshotDigest: 'a'.repeat(64) })).ok).toBe(false);
    expect(await inv(w, 'Propose', { item: RESTORE_GRANT_ITEM, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(w.stores.opsRestore.rows.size).toBe(0); expect(w.jira.posts).toHaveLength(0);
  });
  it('a grant that appeared after the plan (drift) is not re-created and nothing is double-applied', async () => {
    const w = restoreWorld(); const j = await planned(w); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group'); const x = await run(w, j); expect(w.jira.posts).toHaveLength(0); expect(stateOf(x)).not.toBe('PROVEN');
  });
  it('item refusals: both recId and item, neither, a non-restorable item, an unsupported holder, unknown fields', async () => {
    const w = restoreWorld(); const rec = await w.seed('DRIFT_RESTORE', 'RESTORE', null, 'customfield_10001', 'INVENTORY_DRIFT');
    expect(await inv(w, 'Propose', { recId: rec.recId, item: RESTORE_GRANT_ITEM, ...w.snapshotContext, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await inv(w, 'Propose', { ...w.snapshotContext, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await inv(w, 'Propose', { item: { component: 'C5_PERMISSION', item: { op: 'REMOVE_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'g' } } }, ...w.snapshotContext, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    expect(await inv(w, 'Propose', { item: { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'anyone', parameter: 'x' } } }, ...w.snapshotContext, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    expect(await inv(w, 'Propose', { recId: rec.recId, ...w.snapshotContext, acknowledgeEffects: EFF, extra: 1 })).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await inv(w, 'Propose', { item: RESTORE_GRANT_ITEM, ...w.snapshotContext, acknowledgeEffects: 'nope' })).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0);
  });
});

describe('ops restore journey: failure, partial and kill-switch paths', () => {
  it('kill switch: off before the run, flag off, closed inside the adapter; the recommendation stays APPROVED / does not count', async () => {
    const w = restoreWorld(); const j = await planned(w); w.kill.allow = false; expect(await run(w, j)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(w.jira.posts).toHaveLength(0); expect((await recOf(w, j.recId)).state).toBe('APPROVED');
    w.kill.allow = true; w.env.ENTERPRISE_WRITE_CONFIG_RESTORE = undefined; expect(await run(w, j)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); w.env.ENTERPRISE_WRITE_CONFIG_RESTORE = 'true';
    expect((await inv(w, 'Disable', {})).data.switchOn).toBe(false); expect(await run(w, j)).toMatchObject({ code: 'KILL_SWITCH_OFF' }); expect((await inv(w, 'Enable', {})).data.switchOn).toBe(true);
    w.adapterGate.open = false; const x = await run(w, j); expect(w.jira.posts).toHaveLength(0); expect(stateOf(x)).not.toBe('PROVEN'); expect((await recOf(w, j.recId)).countsAsRemediation).toBe(false);
  });
  it('a write answered 2xx that changed nothing is NOT a restoration; applied-then-dropped is reconciled by read; refused and rate-limited writes never count', async () => {
    const a = restoreWorld(); const ja = await planned(a); a.jira.script = (c) => (c.method === 'POST' ? { status: 204 } : undefined); const xa = await run(a, ja); expect(a.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(false); expect(stateOf(xa)).not.toBe('PROVEN'); expect((await recOf(a, ja.recId)).countsAsRemediation).toBe(false);
    expect(await inv(a, 'Verify', { changeId: ja.changeId, recId: ja.recId }, 1)).toMatchObject({ ok: false });
    const b = restoreWorld(); const jb = await planned(b); b.jira.script = (c) => (c.method === 'POST' ? 'APPLY_THEN_THROW' : undefined); await run(b, jb); expect(b.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(true); b.jira.script = null;
    expect((await inv(b, 'Verify', { changeId: jb.changeId, recId: jb.recId }, 1)).data.verified).toBe(true);
    const c = restoreWorld(); const jc = await planned(c); c.jira.script = (x) => (x.method === 'POST' ? { status: 429, headers: { 'Retry-After': '30' } } : undefined); const xc = await run(c, jc); expect(stateOf(xc)).not.toBe('PROVEN'); expect((await recOf(c, jc.recId)).countsAsRemediation).toBe(false);
    const d = restoreWorld(); const jd = await planned(d); d.jira.script = (x) => (x.method === 'POST' ? { status: 403 } : undefined); const xd = await run(d, jd); expect(stateOf(xd)).not.toBe('PROVEN');
  });
  it('verification is INDEPENDENT: an object removed after the run is NOT verified; an unreadable read-back verifies nothing; replay sends nothing more', async () => {
    const w = restoreWorld(); const j = await planned(w); await run(w, j); const sch = w.jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.parameter !== 'restored-group');
    const v = await inv(w, 'Verify', { changeId: j.changeId, recId: j.recId }, 1); expect(v.ok).toBe(true); expect(v.data.verified).toBe(false); expect(v.data.recommendation).toMatchObject({ state: 'VERIFICATION_FAILED', countsAsRemediation: false });
    const u = restoreWorld(); const ju = await planned(u); await run(u, ju); u.jira.script = (c) => (c.method === 'GET' ? { status: 500 } : undefined); expect(await inv(u, 'Verify', { changeId: ju.changeId, recId: ju.recId }, 1)).toMatchObject({ ok: false });
    u.jira.script = null; expect((await recOf(u, ju.recId)).state).toBe('EXECUTED_UNVERIFIED'); expect((await inv(u, 'Verify', { changeId: ju.changeId, recId: ju.recId }, 1)).data.verified).toBe(true);
    const r = restoreWorld(); const jr = await planned(r); await run(r, jr); const n = r.jira.posts.length; await run(r, jr); expect(r.jira.posts).toHaveLength(n);
  });
  it('a plan cannot be approved or run under another recommendation; execute needs APPROVED; cancel rejects the PROPOSED recommendation', async () => {
    const m = restoreWorld(); const p1 = await proposeItem(m); const p2 = await proposeItem(m, RESTORE_ACTOR_ITEM);
    expect(await inv(m, 'Approve', { changeId: p1.data.view.changeId, planHash: p1.data.view.planHash, recId: p2.data.recommendation.recId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_PLAN_MISMATCH' });
    expect(await inv(m, 'Execute', { changeId: p1.data.view.changeId, recId: p1.data.recommendation.recId, mode: 'EXECUTE', confirm: confirm(p1.data.view) }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_APPROVED' }); expect(m.jira.posts).toHaveLength(0);
    const c = await inv(m, 'Cancel', { changeId: p1.data.view.changeId, recId: p1.data.recommendation.recId }, 1); expect(c.ok).toBe(true); expect(c.data.recommendation.state).toBe('REJECTED'); expect(m.jira.posts).toHaveLength(0);
  });
});

describe('ops restore journey: shipped-surface compatibility and licence table', () => {
  it('unwired (the shipped shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing reads or writes Jira', async () => {
    const w = restoreWorld({ wired: false }); for (const k of Object.keys(opsRestoreModule.resolvers)) expect(await inv(w, k.replace(/^ft_opsRestore|_v1$/g, ''), {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('missing persistable attribution is refused before any read or write', async () => {
    const w = restoreWorld(); const c = w.call(1); c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; expect(await opsRestoreModule.resolvers.ft_opsRestorePropose_v1({ payload: { item: RESTORE_GRANT_ITEM, ...w.snapshotContext, acknowledgeEffects: EFF } }, c)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('licence table equals KEY_LAPSE_CLASS; the module validates against the registry', () => {
    for (const [k, c] of Object.entries(OPS_RESTORE_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c);
    expect(Object.keys(OPS_RESTORE_LAPSE_CLASS).sort()).toEqual(Object.keys(opsRestoreModule.resolvers).sort()); expect(validateEnterpriseModules([declareWiring(opsRestoreModule)])).toEqual([]);
  });
});
