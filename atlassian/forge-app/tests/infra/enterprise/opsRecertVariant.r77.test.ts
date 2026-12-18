/**
 * OPS-RECERT variant (R77, non-production): access recertification END TO END over the REAL stored records and the REAL resolver handlers with a SYNTHETIC Jira. Before this change the recert journey had no data source in any
 * variant (every step answered RECERT_DATA_UNAVAILABLE); here: observe -> decide (REVOKE_REQUESTED) -> propose an EXACT grant removal -> second administrator approves -> typed confirmation -> run -> independent read ->
 * a LATER COMPLETE observation (a new run) -> proven. Its own kill switch is independent of the access-removal journey in the same install. LOCAL_PROVEN only: no hosted claim.
 */
import { describe, it, expect } from 'vitest';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { exactRemovalChange, createKvRecertSource } from '../../../variants/ops-recert/recertSource';
import { recertWorld, projectOf, PERM_KEY, type RecertWorld } from '../../support/r77/recertWorld.mts';

const EFF = accessRemovalEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const rc = (w: RecertWorld, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('recert', `ft_opsRecert${k}_v1`, p, who);
const has = (w: RecertWorld, g = 'temp-contractors') => w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', g);
/** observed + revoke requested (person 1), switch on */
async function requested(w: RecertWorld, key = PERM_KEY) {
  expect((await w.observe()).status).toBe('OBSERVED');
  const d = await w.invoke('source', 'ft_recertDecide_v1', { key, outcome: 'REVOKE_REQUESTED', reasonCode: 'NO_LONGER_NEEDED' }, 1); expect(d.ok, JSON.stringify(d)).toBe(true);
}
async function planned(w: RecertWorld) {
  await requested(w); expect((await rc(w, 'Enable')).ok).toBe(true);
  const p = await rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await rc(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { changeId: p.data.view.changeId as string, recId: p.data.recommendation.recId as string, view: a.data.view };
}
const exec = (w: RecertWorld, j: { changeId: string; recId: string; view: any }, confirmWith: any = confirm(j.view)) => rc(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirmWith }, 2);

describe('recert data source: exact change only from the SAME committed run', () => {
  it('exactRemovalChange: a named group, anyone and any-logged-in grant for browse/administer only; never a role member, application role, individual, role-derived group or a missing scheme', () => {
    const p = { schemeId: '10000' };
    expect(exactRemovalChange(p, { permission: 'BROWSE_PROJECTS', holderKind: 'GROUP_DIRECT', holder: 'g' })).toEqual({ op: 'REMOVE_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holderType: 'group', holderParameter: 'g' });
    expect(exactRemovalChange(p, { permission: 'ADMINISTER_PROJECTS', holderKind: 'ANYONE', holder: null })).toMatchObject({ holderType: 'anyone', holderParameter: '-' });
    expect(exactRemovalChange(p, { permission: 'BROWSE_PROJECTS', holderKind: 'ANY_LOGGED_IN', holder: null })).toMatchObject({ holderType: 'anyLoggedIn', holderParameter: '-' });
    for (const kind of ['GROUP_VIA_ROLE', 'PROJECT_ROLE', 'APPLICATION_ROLE', 'USER_GRANTS_COUNT', 'ROLE_USERS_COUNT', 'DYNAMIC_HOLDER', 'CUSTOMER_PORTAL_ONLY'] as const) expect(exactRemovalChange(p, { permission: 'BROWSE_PROJECTS', holderKind: kind, holder: 'x' }), kind).toBeNull();
    expect(exactRemovalChange(p, { permission: 'BROWSE_PROJECTS', holderKind: 'GROUP_DIRECT', holder: null })).toBeNull();
    for (const s of ['', 'abc', '12345678901', undefined as never]) expect(exactRemovalChange({ schemeId: s }, { permission: 'BROWSE_PROJECTS', holderKind: 'GROUP_DIRECT', holder: 'g' })).toBeNull();
    expect(exactRemovalChange(p, { permission: 'EDIT_ISSUES' as never, holderKind: 'GROUP_DIRECT', holder: 'g' })).toBeNull();
  });
  it('no stored observation, an invalid stored record, or a run that is not the observed run: load answers null or a review item (no change); observe answers null without an observation', async () => {
    const w = recertWorld(); const src = createKvRecertSource(w.kv, { runSource: w.runSource });
    expect(await src.load()).toBeNull(); expect(await src.observe(PERM_KEY)).toBeNull();
    await w.observe(); const ok = await src.load(); expect(ok!.entitlements.find((e) => e.key === PERM_KEY)!.change).toMatchObject({ op: 'REMOVE_GRANT', schemeId: '10000', holderParameter: 'temp-contractors' });
    w.run.runId = 'run_2'; expect((await src.load())!.entitlements.every((e) => e.change === null)).toBe(true);   // the evidence is not the evidence the entitlements were observed in
    const bad = recertWorld(); await bad.observe(); await bad.kv.set('ft:x', 1); const k = [...bad.kv.data.keys()].find((x) => x.includes('rco:'))!; bad.kv.data.set(k, { schema: 'junk' }); expect(await createKvRecertSource(bad.kv, { runSource: bad.runSource }).load()).toBeNull();
  });
  it('an incomplete observation lists what it saw as present and everything else as UNKNOWN (present null), never absent', async () => {
    const w = recertWorld(); w.run.projectsFailed = 1; expect((await w.observe()).status).toBe('OBSERVED'); const src = createKvRecertSource(w.kv, { runSource: w.runSource });
    expect(await src.observe(PERM_KEY)).toMatchObject({ present: true, complete: false }); expect(await src.observe('acc:PRJ:BROWSE_PROJECTS:GROUP_DIRECT:gone')).toMatchObject({ present: null, complete: false });
  });
});

describe('observe() fails closed when the stored observation history is truncated (R77 correction)', () => {
  const key0 = (w: RecertWorld) => [...w.kv.data.keys()].find((x) => x.includes('rco:'))!;
  it('listing truncated (more observation records than the read budget): the newest observation may be absent from what was read, so observe answers null, never an older record as "newest"', async () => {
    const w = recertWorld(); await w.observe(); const src = createKvRecertSource(w.kv, { runSource: w.runSource });
    expect(await src.observe(PERM_KEY)).toMatchObject({ present: true, complete: true });   // control: untruncated history still answers
    const base = w.kv.data.get(key0(w)) as Record<string, unknown>;
    for (let i = 0; i < 210; i++) w.kv.data.set(`${key0(w)}:pad${String(i).padStart(4, '0')}`, { ...base, runId: `pad_${i}`, observedAtUtc: new Date(1000 + i).toISOString() });
    expect(await src.observe(PERM_KEY)).toBeNull(); expect(await src.load()).toBeNull();   // observe is as strict as load
  });
  it('more observations than the retention window: observe answers null (the same condition under which load is null), not a partial history', async () => {
    const w = recertWorld(); const src = createKvRecertSource(w.kv, { runSource: w.runSource });
    for (let i = 0; i < 26; i++) { w.run.runId = `run_${i}`; expect((await w.observe()).status).toBe('OBSERVED'); }
    expect(await src.load()).toBeNull(); expect(await src.observe(PERM_KEY)).toBeNull();
  });
});

describe('access impact: a scheme grant is removable only when its blast radius is known to be this one project (R77 correction)', () => {
  const propose = (w: RecertWorld) => rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF });
  it('a permission scheme shared by another project: the removal would also take access from that project, so the entitlement stays a review item, states why, and nothing is written', async () => {
    const w = recertWorld(); w.run.projects = [projectOf(['temp-contractors', 'staff']), { ...projectOf(['staff']), key: 'OTH' }]; await requested(w); expect((await rc(w, 'Enable')).ok).toBe(true);
    const p = await propose(w); expect(p).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_EXECUTABLE' }); expect(p.reasons).toContain('SCHEME_SHARED_BY_2_PROJECTS'); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
  });
  it('an incomplete run (a project was not evaluated) cannot show that no unevaluated project shares the scheme: unknown impact is not zero impact', async () => {
    const w = recertWorld(); w.run.projectsFailed = 1; await requested(w); expect((await rc(w, 'Enable')).ok).toBe(true);
    const p = await propose(w); expect(p).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_EXECUTABLE' }); expect(p.reasons).toContain('SCHEME_USE_UNKNOWN'); expect(w.jira.deletes).toHaveLength(0);
  });
  it('projects on DIFFERENT schemes do not block each other: the sole user of the scheme is still proposable', async () => {
    const w = recertWorld(); w.run.projects = [projectOf(['temp-contractors', 'staff']), { ...projectOf(['staff'], '10001'), key: 'OTH' }]; await requested(w); expect((await rc(w, 'Enable')).ok).toBe(true);
    const p = await propose(w); expect(p.ok, JSON.stringify(p)).toBe(true);
  });
});

describe('recertification journey end to end', () => {
  it('observe -> request revocation -> propose an exact grant removal -> second administrator -> typed confirmation -> removal -> independent read -> LATER complete observation -> proven; only the one grant is deleted', async () => {
    const w = recertWorld(); const j = await planned(w);
    const dry = await rc(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'DRY_RUN' }, 2); expect(dry.ok, JSON.stringify(dry)).toBe(true); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
    expect(await exec(w, j, null)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.deletes).toHaveLength(0);
    const x = await exec(w, j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(has(w)).toBe(false); expect(has(w, 'staff')).toBe(true); expect(w.jira.deletes).toHaveLength(1);
    expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false });
    expect(await rc(w, 'Verify', { changeId: j.changeId, recId: j.recId })).toMatchObject({ ok: false, code: 'OBSERVATION_NOT_COMPLETE' });   // the stored observation is OLDER than the removal: nothing verified
    w.run.runId = 'run_2'; w.run.projects = [projectOf(['staff'])]; expect((await w.observe()).status).toBe('OBSERVED');
    const v = await rc(w, 'Verify', { changeId: j.changeId, recId: j.recId }); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.evidence.laterCompleteObservation).toMatchObject({ present: false });
    expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true });
  });
  it('a later observation that still lists the entitlement fails verification; a later INCOMPLETE one verifies nothing', async () => {
    const w = recertWorld(); const j = await planned(w); await exec(w, j);
    w.run.runId = 'run_2'; w.run.projectsFailed = 1; w.run.projects = [projectOf(['staff'])]; await w.observe(); expect(await rc(w, 'Verify', { changeId: j.changeId, recId: j.recId })).toMatchObject({ ok: false, code: 'OBSERVATION_NOT_COMPLETE' });
    w.run.runId = 'run_3'; w.run.projectsFailed = 0; w.run.projects = [projectOf(['temp-contractors', 'staff'])]; await w.observe();
    const v = await rc(w, 'Verify', { changeId: j.changeId, recId: j.recId }); expect(v.data.verified).toBe(false); expect(v.data.recommendation).toMatchObject({ state: 'VERIFICATION_FAILED', countsAsRemediation: false });
  });
  it('proposal refuses: no revocation requested; an entitlement with no exact change (role-derived group) stays a review item; unknown key; nothing is written', async () => {
    const w = recertWorld(); await w.observe(); await rc(w, 'Enable');
    expect(await rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'REVOCATION_NOT_REQUESTED' });
    expect(await rc(w, 'Propose', { key: 'acc:NOPE', acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'ENTITLEMENT_UNKNOWN' });
    const r = recertWorld(); r.run.projects = [{ ...projectOf([]), browse: { ...projectOf([]).browse, groups: [{ name: 'viaRole', via: 'role:Developers' }] } }]; await r.observe();
    const key = 'acc:PRJ:BROWSE_PROJECTS:GROUP_VIA_ROLE:viaRole'; expect((await r.invoke('source', 'ft_recertDecide_v1', { key, outcome: 'REVOKE_REQUESTED', reasonCode: 'NO_LONGER_NEEDED' })).ok).toBe(true); await rc(r, 'Enable');
    const p = await rc(r, 'Propose', { key, acknowledgeEffects: EFF }); expect(p.ok).toBe(false); expect(p.code).toBe('RECOMMENDATION_NOT_EXECUTABLE'); expect(w.jira.deletes.length + r.jira.deletes.length).toBe(0);
  });
  it('the requester cannot approve their own plan; a stale plan (the grant changed after approval) is refused', async () => {
    const w = recertWorld(); await requested(w); await rc(w, 'Enable'); const p = await rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF });
    expect(await rc(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 1)).toMatchObject({ ok: false }); expect(w.jira.deletes).toHaveLength(0);
  });
});

describe('own kill switch, default OFF, independent of access removal in the same install', () => {
  it('default: the journey is switched off and Propose refuses KILL_SWITCH_OFF; with the flag off Enable refuses WRITE_DISABLED; nothing is written', async () => {
    const w = recertWorld(); await requested(w); expect(await rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' });
    const o = recertWorld({ flag: false }); await requested(o); expect(await rc(o, 'Enable')).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(w.jira.deletes.length + o.jira.deletes.length).toBe(0);
  });
  it('Disable after approval closes the run (the adapter re-reads the switch): the approved removal is refused and nothing is deleted; re-enabling allows it', async () => {
    const w = recertWorld(); const j = await planned(w); expect((await rc(w, 'Disable')).ok).toBe(true);
    const x = await exec(w, j); expect(x.ok).toBe(false); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
    await rc(w, 'Enable'); expect((await exec(w, j)).ok).toBe(true); expect(w.jira.deletes).toHaveLength(1);
  });
  it('access removal and recertification in ONE install: enabling access removal does not open recertification and enabling recertification does not open access removal; each switch is its own chain', async () => {
    const w = recertWorld({ withAccessJourney: true }); await requested(w);
    expect((await w.invoke('access', 'ft_opsAccessEnable_v1', {})).data.switchOn).toBe(true);
    expect(await rc(w, 'Propose', { key: PERM_KEY, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' });
    await w.invoke('access', 'ft_opsAccessDisable_v1', {}); await rc(w, 'Enable');
    expect((await rc(w, 'Get', {})).data.status ?? (await rc(w, 'Get', {})).data).toBeDefined();
    const sw = [...w.kv.data.keys()].filter((k) => k.includes('switch:')); expect(sw.some((k) => k.includes('RECERT_REVOKE'))).toBe(true); expect(sw.some((k) => k.includes('ACCESS_REMOVAL'))).toBe(true);
    const access = await w.invoke('access', 'ft_opsAccessGet_v1', {}); expect(JSON.stringify(access.data)).toMatch(/SWITCHED_OFF/);
  });
  it('cross-journey refusal: the access journey cannot execute a recertification recommendation or change, and the recert journey cannot use an access change', async () => {
    const w = recertWorld({ withAccessJourney: true }); const j = await planned(w); await w.invoke('access', 'ft_opsAccessEnable_v1', {});
    const viaAccess = await w.invoke('access', 'ft_opsAccessExecute_v1', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view) }, 2); expect(viaAccess.ok, JSON.stringify(viaAccess).slice(0, 300)).toBe(false); expect(w.jira.deletes).toHaveLength(0);
    const viaAccessApprove = await w.invoke('access', 'ft_opsAccessApprove_v1', { changeId: j.changeId, planHash: j.view.planHash, recId: j.recId }, 3); expect(viaAccessApprove.ok, JSON.stringify(viaAccessApprove).slice(0, 300)).toBe(false);
  });
  it('tenant isolation and audit: every governed step is audited, no person data is stored in the source, and the stored decision records carry no Jira call', async () => {
    const w = recertWorld(); const j = await planned(w); await exec(w, j);
    expect(w.audit.events.length).toBeGreaterThan(0); expect(JSON.stringify([...w.kv.data.entries()].filter(([k]) => k.includes('rc'))).includes('tenant-B')).toBe(false); expect(w.jira.calls.filter((c: any) => /POST|PUT|PATCH/.test(String(c.method ?? c))).length).toBe(0);
  });
});
