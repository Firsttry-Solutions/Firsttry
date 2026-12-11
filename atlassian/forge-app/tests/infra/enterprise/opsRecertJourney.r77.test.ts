/** OPS-RECERT (R77): the access recertification workflow (campaign state machine -> revoke through the governed REMOVAL engine -> verified only by a LATER COMPLETE observation) through the REAL resolver handlers over a SYNTHETIC Jira. */
import { describe, it, expect } from 'vitest';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { opsRecertModule, OPS_RECERT_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsRecert';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { restoreWorld, GRANT_CHANGE, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const EFF = accessRemovalEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('recert', `ft_opsRecert${k}_v1`, p, who);
const KEY = 'ent_contractors_browse';
const day = (n: number) => new Date(Date.parse('2026-12-10T10:00:00Z') + n * 86_400_000).toISOString();
function seedCampaign(w: RestoreWorld, change: Record<string, string> | null = GRANT_CHANGE, events: any[] | null = null) {
  w.recert.data = { entitlements: [{ key: KEY, label: 'Contractors can browse', change }, { key: 'ent_other', label: 'Other', change: null }], events: events ?? [{ key: KEY, outcome: 'REVOKE_REQUESTED', decidedAtUtc: day(-1), approved: true }], observations: [] };
}
async function planned(w: RestoreWorld) {
  seedCampaign(w); const p = await inv(w, 'Propose', { key: KEY, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { changeId: p.data.view.changeId as string, recId: p.data.recommendation.recId as string, view: a.data.view };
}
const run = (w: RestoreWorld, j: { changeId: string; recId: string; view: any }) => inv(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view) }, 2);
const ver = (w: RestoreWorld, j: { changeId: string; recId: string }) => inv(w, 'Verify', { changeId: j.changeId, recId: j.recId }, 1);
const recOf = async (w: RestoreWorld, recId: string) => (await inv(w, 'Get', { recId })).data.recommendation;
const has = (w: RestoreWorld) => w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors');
/** a complete observation taken after the clock's current time */
const observe = (w: RestoreWorld, present: boolean | null, complete = true, afterMs = 5000) => w.recert.obs.set(KEY, { present, complete, observedAtUtc: new Date(w.clock.t + afterMs).toISOString() });

describe('ops recertification journey', () => {
  it('collect evaluates the campaign state machine and says what it cannot know; changes nothing', async () => {
    const w = restoreWorld(); seedCampaign(w); const c = await inv(w, 'Collect', {}); expect(c.ok, JSON.stringify(c)).toBe(true);
    expect(c.data.rows.find((r: any) => r.key === KEY).state).toBe('REVOKE_PENDING'); expect(c.data.limitations.join(' ')).toMatch(/later COMPLETE observation/); expect(w.jira.calls).toHaveLength(0); expect(w.stores.opsRecert.rows.size).toBe(0);
    const n = restoreWorld(); expect(await inv(n, 'Collect', {})).toMatchObject({ ok: false, code: 'RECERT_DATA_UNAVAILABLE' });
  });
  it('full path: revoke requested -> propose -> approve (different admin) -> confirmed removal -> independent read -> LATER COMPLETE observation -> proven -> monitor', async () => {
    const w = restoreWorld(); const j = await planned(w); expect((await recOf(w, j.recId)).kind).toBe('RECERT_REVOKE');
    expect(await inv(w, 'Approve', { changeId: j.changeId, planHash: j.view.planHash, recId: j.recId }, 2)).toMatchObject({ ok: false });   // already approved
    const x = await run(w, j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(has(w)).toBe(false); expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false });
    observe(w, false); const v = await ver(w, j); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.evidence.laterCompleteObservation).toMatchObject({ present: false }); expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true });
    const m = await inv(w, 'Monitor', { recId: j.recId }, 1); expect(m.data.recurrence.status).toBe('HOLDS'); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors');
    expect((await inv(w, 'Monitor', { recId: j.recId }, 1)).data.recurrence.status).toBe('REGRESSED'); expect(w.jira.deletes).toHaveLength(1);
  });
  it('an incomplete, unevaluated, missing or not-later observation verifies NOTHING and records nothing; a "still present" observation fails verification', async () => {
    const w = restoreWorld(); const j = await planned(w); await run(w, j);
    for (const set of [() => w.recert.obs.delete(KEY), () => observe(w, false, false), () => observe(w, null, true), () => observe(w, false, true, -3_600_000)]) {
      set(); expect(await ver(w, j)).toMatchObject({ ok: false, code: 'OBSERVATION_NOT_COMPLETE' }); expect((await recOf(w, j.recId)).state).toBe('EXECUTED_UNVERIFIED');
    }
    observe(w, true); const v = await ver(w, j); expect(v.data.verified).toBe(false); expect(v.data.recommendation).toMatchObject({ state: 'VERIFICATION_FAILED', countsAsRemediation: false });
  });
  it('a later complete observation does not replace the independent read: a grant that is back verifies nothing even if the observation says absent', async () => {
    const w = restoreWorld(); const j = await planned(w); await run(w, j); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors'); observe(w, false); const v = await ver(w, j); expect(v.data.verified).toBe(false); expect(v.data.recommendation.countsAsRemediation).toBe(false);
  });
  it('proposal refusals: no revoke request, unknown entitlement, no exact change (review item), unreadable data, missing key', async () => {
    const a = restoreWorld(); seedCampaign(a, GRANT_CHANGE, []); expect(await inv(a, 'Propose', { key: KEY, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REVOCATION_NOT_REQUESTED' });
    expect(await inv(a, 'Propose', { key: 'nope', acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'ENTITLEMENT_UNKNOWN' }); expect(await inv(a, 'Propose', { acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const b = restoreWorld(); seedCampaign(b, null); expect((await inv(b, 'Propose', { key: KEY, acknowledgeEffects: EFF })).ok).toBe(false);
    const c = restoreWorld(); expect(await inv(c, 'Propose', { key: KEY, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'RECERT_DATA_UNAVAILABLE' });
    const d = restoreWorld(); seedCampaign(d, { ...GRANT_CHANGE, holderType: 'anyone' }); expect((await inv(d, 'Propose', { key: KEY, acknowledgeEffects: EFF })).ok).toBe(false);
    expect(a.jira.deletes.length + b.jira.deletes.length + d.jira.deletes.length).toBe(0); expect(a.stores.opsRecert.rows.size + b.stores.opsRecert.rows.size).toBe(0);
  });
  it('kill switch and drift: off before the run sends nothing; a grant that changed after approval is not removed; a DELETE that changed nothing is not a revocation', async () => {
    const w = restoreWorld(); const j = await planned(w); w.kill.allow = false; expect(await run(w, j)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(w.jira.deletes).toHaveLength(0); expect((await recOf(w, j.recId)).state).toBe('APPROVED');
    const d = restoreWorld(); const jd = await planned(d); d.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'newcomers'); await run(d, jd); expect(d.jira.deletes).toHaveLength(0); expect(has(d)).toBe(true);
    const n = restoreWorld(); const jn = await planned(n); n.jira.deleteNoop = true; await run(n, jn); observe(n, false); expect(await ver(n, jn)).toMatchObject({ ok: false }); expect((await recOf(n, jn.recId)).countsAsRemediation).toBe(false);
  });
  it('unwired (the shipped shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED; missing attribution is refused; licence table equals KEY_LAPSE_CLASS; the module validates', async () => {
    const w = restoreWorld({ wired: false }); for (const k of Object.keys(opsRecertModule.resolvers)) expect(await inv(w, k.replace(/^ft_opsRecert|_v1$/g, ''), {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.jira.calls).toHaveLength(0);
    const v = restoreWorld(); seedCampaign(v); const c = v.call(1); c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; expect(await opsRecertModule.resolvers.ft_opsRecertPropose_v1({ payload: { key: KEY, acknowledgeEffects: EFF } }, c)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect(v.jira.calls).toHaveLength(0);
    for (const [k, cls] of Object.entries(OPS_RECERT_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(cls); expect(Object.keys(OPS_RECERT_LAPSE_CLASS).sort()).toEqual(Object.keys(opsRecertModule.resolvers).sort());
    expect(validateEnterpriseModules([declareWiring(opsRecertModule)])).toEqual([]);
  });
});
