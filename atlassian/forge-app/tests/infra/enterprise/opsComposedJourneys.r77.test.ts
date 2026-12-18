/** COMPOSED enterprise variant (non-production): combined journeys through the REAL resolver modules and the REAL composition (variants/ops-composed/compose.ts) in ONE install over ONE synthetic Jira.
 * Proves per-capability enablement (one flag, one switch), that enabling or disabling one capability never authorises or stops another, cross-capability refusal, and storage namespace non-collision. Synthetic only. */
import { describe, it, expect } from 'vitest';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { KEY_FAMILIES, writeSwitchPrefix } from '../../../src/domain/enterprise/storageKeys';
import { composedWorld, FLAGS, type ComposedWorld } from '../../support/r77/composedWorld.mts';
import { GRANT_CHANGE } from '../../support/r77/restoreWorld.mts';

const EFF = accessRemovalEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const access = (w: ComposedWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('access', `ft_opsAccess${k}_v1`, p, who);
async function planned(w: ComposedWorld) {
  expect((await access(w, 'Enable', {})).data.switchOn).toBe(true);
  const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const p = await access(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await access(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { ids: { changeId: p.data.view.changeId as string, recId: rec.recId }, view: a.data.view };
}
const status = async (w: ComposedWorld, cap: 'cleanup' | 'restore' | 'access' | 'deploy') => (await w.invoke(cap, { cleanup: 'ft_opsJourneyGet_v1', restore: 'ft_opsRestoreGet_v1', access: 'ft_opsAccessGet_v1', deploy: 'ft_opsDeployGet_v1' }[cap], {})).data?.status;

describe('composed variant: only ONE capability flag on', () => {
  it('access removal runs its whole journey (second administrator, dry run, typed confirmation, read-back); every other capability stays DISABLED_BY_DEPLOYMENT and refuses WRITE_DISABLED; nothing else is written', async () => {
    const w = composedWorld(['access']); const rec0 = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE, 'pg_first');
    expect(await status(w, 'cleanup')).toBe('DISABLED_BY_DEPLOYMENT'); expect(await status(w, 'restore')).toBe('DISABLED_BY_DEPLOYMENT'); expect(await status(w, 'deploy')).toBe('DISABLED_BY_DEPLOYMENT'); expect(await status(w, 'access')).toBe('SWITCHED_OFF');
    expect(await access(w, 'Propose', { recId: rec0.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' });
    const j = await planned(w); expect(await status(w, 'access')).toBe('AVAILABLE');
    for (const [cap, key] of [['restore', 'ft_opsRestoreEnable_v1'], ['deploy', 'ft_opsDeployEnable_v1'], ['cleanup', 'ft_opsJourneyEnable_v1']] as const) expect(await w.invoke(cap, key, {}), key).toMatchObject({ ok: false, code: 'WRITE_DISABLED' });
    expect((await access(w, 'Execute', j.ids, 2)).ok).toBe(true); expect(w.jira.deletes).toHaveLength(0);   // dry run
    expect(await access(w, 'Execute', { ...j.ids, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' });
    const x = await access(w, 'Execute', { ...j.ids, mode: 'EXECUTE', confirm: confirm(j.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.deletes).toHaveLength(1); expect(w.jira.posts).toHaveLength(0);
    const v = await access(w, 'Verify', j.ids, 1); expect(v.data.verified).toBe(true);
  });
  it('restore with only the access flag on: propose and execute refuse before any request is sent', async () => {
    const w = composedWorld(['access']); const n = w.jira.calls.length;
    const r = await w.invoke('restore', 'ft_opsRestorePropose_v1', { snapshotId: 'x', snapshotDigest: 'a'.repeat(64), item: { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'g' } } }, acknowledgeEffects: 'x' });
    expect(r.ok).toBe(false); expect(w.jira.calls.length).toBe(n); expect(w.jira.posts).toHaveLength(0);
  });
});

describe('composed variant: per-capability switches', () => {
  it('Enable and Disable of one capability touch only its own switch; with two flags on, enabling access does not open restore, and disabling access leaves restore as it was', async () => {
    const w = composedWorld(['access', 'restore']);
    expect([await status(w, 'access'), await status(w, 'restore')]).toEqual(['SWITCHED_OFF', 'SWITCHED_OFF']);
    await access(w, 'Enable', {}); expect([await status(w, 'access'), await status(w, 'restore')]).toEqual(['AVAILABLE', 'SWITCHED_OFF']);
    await w.invoke('restore', 'ft_opsRestoreEnable_v1', {}); expect([await status(w, 'access'), await status(w, 'restore')]).toEqual(['AVAILABLE', 'AVAILABLE']);
    await access(w, 'Disable', {}); expect([await status(w, 'access'), await status(w, 'restore')]).toEqual(['SWITCHED_OFF', 'AVAILABLE']);
    await w.invoke('restore', 'ft_opsRestoreDisable_v1', {}); expect([await status(w, 'access'), await status(w, 'restore')]).toEqual(['SWITCHED_OFF', 'SWITCHED_OFF']);
  });
  it('a plan approved for access is NOT executable while access is switched off even though OTHER capabilities are enabled; closing the access switch closes only access', async () => {
    const w = composedWorld(['access', 'restore', 'deploy', 'cleanup']); const j = await planned(w); await access(w, 'Disable', {});
    for (const [cap, key] of [['restore', 'ft_opsRestoreEnable_v1'], ['deploy', 'ft_opsDeployEnable_v1'], ['cleanup', 'ft_opsJourneyEnable_v1']] as const) await w.invoke(cap, key, {});
    expect(await access(w, 'Execute', { ...j.ids, mode: 'EXECUTE', confirm: confirm(j.view) }, 2)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(w.jira.deletes).toHaveLength(0);
    await access(w, 'Enable', {}); expect((await access(w, 'Execute', { ...j.ids, mode: 'EXECUTE', confirm: confirm(j.view) }, 2)).ok).toBe(true); expect(w.jira.deletes).toHaveLength(1);
    await access(w, 'Disable', {}); expect([await status(w, 'restore'), await status(w, 'deploy'), await status(w, 'cleanup')]).toEqual(['AVAILABLE', 'AVAILABLE', 'AVAILABLE']);
  });
  it('removing the capability flag after approval refuses the run even with the switch on (the flag, not the switch, is the deployment decision)', async () => {
    const w = composedWorld(['access']); const j = await planned(w); w.env[FLAGS.access] = undefined;
    expect(await access(w, 'Execute', { ...j.ids, mode: 'EXECUTE', confirm: confirm(j.view) }, 2)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(w.jira.deletes).toHaveLength(0);
  });
  it('the switch is read INSIDE the access adapter before the DELETE: closing it between the engine check and the send sends nothing', async () => {
    const w = composedWorld(['access']); const j = await planned(w);
    const port = (w.wired.opsAccess as any).port(); const sw = (w.wired.opsAccess as any); await sw.setSwitch(false);
    const out = await port.permissions.removeGrant('10000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'temp-contractors' } }, 'key-1'); expect(out.status).toBe('FORBIDDEN'); expect(w.jira.deletes).toHaveLength(0); void j;
  });
});

describe('composed variant: cross-capability refusal and storage namespaces', () => {
  it('a change or recommendation of one capability cannot be used by another: wrong recommendation kind and a foreign change id are refused', async () => {
    const w = composedWorld(['access', 'restore', 'deploy', 'cleanup']); const j = await planned(w);
    expect(await w.invoke('restore', 'ft_opsRestoreApprove_v1', { changeId: j.ids.changeId, planHash: j.view.planHash, recId: j.ids.recId }, 2)).toMatchObject({ ok: false });
    expect(await w.invoke('deploy', 'ft_opsDeployExecute_v1', { changeId: j.ids.changeId, mode: 'EXECUTE', confirm: confirm(j.view) }, 2)).toMatchObject({ ok: false }); expect(w.jira.deletes).toHaveLength(0); expect(w.jira.posts).toHaveLength(0);
    expect(await w.invoke('restore', 'ft_opsRestorePropose_v1', { recId: j.ids.recId, snapshotId: 'x', snapshotDigest: 'a'.repeat(64), acknowledgeEffects: 'x' })).toMatchObject({ ok: false });
    await expect((w.wired.opsRestore as any).store.get('', j.ids.changeId)).rejects.toThrow(/STORED_CHANGE_CORRUPT/); await expect((w.wired.opsDeploy as any).store.get('', j.ids.changeId)).rejects.toThrow(/STORED_CHANGE_CORRUPT/);
  });
  it('each capability keeps its own switch chain and its own record schema inside the one WRITE_CHANGE family; the chains do not collide', async () => {
    const w = composedWorld(['access', 'restore', 'deploy', 'cleanup']); const j = await planned(w);
    for (const [cap, key] of [['access', 'ft_opsAccessEnable_v1'], ['restore', 'ft_opsRestoreEnable_v1'], ['deploy', 'ft_opsDeployEnable_v1'], ['cleanup', 'ft_opsJourneyEnable_v1']] as const) await w.invoke(cap, key, {});
    const keys = [...w.kv.data.keys()]; const fam = KEY_FAMILIES.WRITE_CHANGE.prefix;
    for (const s of ['TRASH_FIELD', 'CONFIG_RESTORE', 'ACCESS_REMOVAL', 'TARGET_CHANGE']) expect(keys.filter((k) => k.startsWith(writeSwitchPrefix(s))), s).toHaveLength(1);
    expect(keys.filter((k) => k.startsWith(writeSwitchPrefix()))).toHaveLength(0);   // the legacy installation-wide chain is never written by the composed variant
    expect(keys.every((k) => !k.startsWith(fam) || /switch:|:s:/.test(k))).toBe(true);
    const rec = w.kv.data.get(keys.find((k) => k.startsWith(fam) && k.includes(j.ids.changeId))!) as { schema: string }; expect(rec.schema).toBe('ft.writeChange.ACCESS_REMOVAL@1');
  });
  it('deploy stays default-deny without a source, and the composition wires recertification (own switch) but no alerting delivery', async () => {
    const w = composedWorld(['deploy']); expect(Object.keys(w.wired).sort()).toEqual(['opsAccess', 'opsDeploy', 'opsDeployImport', 'opsJourney', 'opsRecert', 'opsRestore', 'writeRestore']);
    expect(((w.wired.opsDeploy as any).port()).source).toBeUndefined();
  });
  it('recertification is wired with its OWN switch chain: enabling access removal leaves recertification SWITCHED_OFF and enabling recertification leaves access removal off; each chain is separate and the legacy chain is never written', async () => {
    const w = composedWorld(['access', 'recert']); const chains = () => [...w.kv.data.keys()].filter((k) => k.includes('switch:'));
    expect(chains()).toEqual([]); expect((await w.invoke('access', 'ft_opsAccessEnable_v1', {})).data.switchOn).toBe(true);
    expect(chains().every((k) => k.includes(':ACCESS_REMOVAL:'))).toBe(true); expect(chains().some((k) => k.includes('RECERT_REVOKE'))).toBe(false);
    expect((await w.invoke('recert', 'ft_opsRecertEnable_v1', {})).data.switchOn).toBe(true); expect(chains().some((k) => k.includes('RECERT_REVOKE'))).toBe(true);
    await w.invoke('recert', 'ft_opsRecertDisable_v1', {}); expect((await w.invoke('access', 'ft_opsAccessGet_v1', {})).data.status).toBe('AVAILABLE');
    expect(chains().every((k) => k.includes(':ACCESS_REMOVAL:') || k.includes(':RECERT_REVOKE:'))).toBe(true);
  });
});
