import { describe, it, expect } from 'vitest';
import { writeRestoreFieldModule, WRITE_RESTORE_KEYS } from '../../../../src/resolvers/enterprise/modules/writeRestoreField';
import { EFFECTS_HASH } from '../../../../src/domain/enterprise/writes/restoreField';
import { WRITE_FLAG_RESTORE_FIELD } from '../../../../src/domain/enterprise/writes/writePort';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, makeDeps } from '../../../support/r77/writeFakes.mts';

const H = writeRestoreFieldModule.resolvers;
function callOf(h: ReturnType<typeof makeDeps>, who: number, over: Record<string, unknown> = {}, wired = true) {
  const proposers = async (id: string) => (h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null;
  return { key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { clock: { nowMs: () => h.clock.t }, flagEnv: () => h.env, audit: { append: (i: any) => h.audit.append(i) }, ...(wired ? { writeRestore: { store: h.store, port: () => h.port, killSwitchAllows: async () => h.kill.allow, setSwitch: async (on: boolean) => { h.kill.allow = on; return on; }, proposerOf: proposers } } : {}) }, ...over } as any;
}
const req = (payload: object) => ({ payload });

describe('write-restore-field resolver module (default OFF, not wired in production)', () => {
  it('registers exactly the seven keys with the lapse classes of the table; approve has a separation hook', () => {
    expect(Object.keys(H).sort()).toEqual([...WRITE_RESTORE_KEYS].sort()); expect(Object.keys(writeRestoreFieldModule.classification).sort()).toEqual([...WRITE_RESTORE_KEYS].sort()); expect(typeof writeRestoreFieldModule.separation!.ft_writeRestoreFieldApprove_v1).toBe('function');
  });
  it('without the shell-supplied adapters every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing runs', async () => {
    const h = makeDeps(); for (const k of WRITE_RESTORE_KEYS) expect(await H[k](req({}), callOf(h, 1, {}, false))).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(h.port.calls).toHaveLength(0);
  });
  it('full path through the handlers with two administrators; unknown request fields, missing persistable attribution and flag OFF are refused', async () => {
    const h = makeDeps(); const ids = ['customfield_10001', 'customfield_10002'];
    expect(await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ids, acknowledgeEffects: EFFECTS_HASH, extra: 1 }), callOf(h, 1))).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ids, acknowledgeEffects: EFFECTS_HASH }), callOf(h, 1, { attribution: { state: 'IDENTITY_PERSISTENCE_NOT_APPROVED', persistable: false, storedActor: actorOf(1) } }))).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    const p: any = await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ids, acknowledgeEffects: EFFECTS_HASH }), callOf(h, 1)); expect(p.ok).toBe(true); const v = p.data.view;
    const sep = writeRestoreFieldModule.separation!.ft_writeRestoreFieldApprove_v1; const depsOf = (w: number) => callOf(h, w).deps;
    expect(await sep({ request: req({ changeId: v.changeId }), actor: actorOf(1), deps: depsOf(1) })).toBe('SAME_ACTOR'); expect(await sep({ request: req({ changeId: v.changeId }), actor: actorOf(2), deps: depsOf(2) })).toBe('DIFFERENT_ACTOR'); expect(await sep({ request: req({ changeId: 'x' }), actor: actorOf(2), deps: depsOf(2) })).toBe('UNKNOWN');
    expect(await H.ft_writeRestoreFieldApprove_v1(req({ changeId: v.changeId, planHash: v.planHash }), callOf(h, 1))).toMatchObject({ ok: false, code: 'SELF_APPROVAL_PROHIBITED' });
    expect((await H.ft_writeRestoreFieldApprove_v1(req({ changeId: v.changeId, planHash: v.planHash }), callOf(h, 2)) as any).ok).toBe(true);
    const confirm = { planHash: v.planHash, effectsHash: EFFECTS_HASH, actions: ['RESTORE_FIELD'], itemCount: 2 };
    const dry: any = await H.ft_writeRestoreFieldExecute_v1(req({ changeId: v.changeId }), callOf(h, 2)); expect(dry.data.mode).toBe('DRY_RUN'); expect(h.port.restoreCalls).toHaveLength(0);
    const done: any = await H.ft_writeRestoreFieldExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm }), callOf(h, 2)); expect(done.data.view.state).toBe('COMPLETED'); expect(h.port.restoreCalls).toHaveLength(2);
    expect((await H.ft_writeRestoreFieldGet_v1(req({ changeId: v.changeId }), callOf(h, 3)) as any).data.view.state).toBe('COMPLETED');
    expect(await H.ft_writeRestoreFieldExecute_v1(req({ changeId: v.changeId, mode: 'BOGUS' }), callOf(h, 2))).toMatchObject({ ok: false });
    h.env[WRITE_FLAG_RESTORE_FIELD] = 'false'; expect(await H.ft_writeRestoreFieldGet_v1(req({ changeId: v.changeId }), callOf(h, 3))).toMatchObject({ ok: true });
    expect(await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ids, acknowledgeEffects: EFFECTS_HASH }), callOf(h, 1))).toMatchObject({ ok: false, code: 'WRITE_DISABLED' });
    expect(await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ids, acknowledgeEffects: EFFECTS_HASH }), callOf(h, 1, { authz: undefined }))).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
  });
  it('status (Get without a change id) lists the effects and the effects hash and states the flag and switch; Enable needs the deployment flag; Disable is the kill switch and the workflow stops', async () => {
    const h = makeDeps(); const st: any = await H.ft_writeRestoreFieldGet_v1(req({}), callOf(h, 1)); expect(st.data).toMatchObject({ status: 'AVAILABLE', flagEnabled: true, switchOn: true, effectsHash: EFFECTS_HASH }); expect(st.data.effects.some((e: any) => e.status === 'UNKNOWN')).toBe(true);
    expect(await H.ft_writeRestoreFieldGet_v1(req({ junk: 1 }), callOf(h, 1))).toMatchObject({ code: 'REQUEST_INVALID' });
    expect((await H.ft_writeRestoreFieldDisable_v1(req({}), callOf(h, 1)) as any).data.switchOn).toBe(false); expect(((await H.ft_writeRestoreFieldGet_v1(req({}), callOf(h, 1))) as any).data.status).toBe('SWITCHED_OFF');
    expect(await H.ft_writeRestoreFieldPropose_v1(req({ fieldIds: ['customfield_10001'], acknowledgeEffects: EFFECTS_HASH }), callOf(h, 1))).toMatchObject({ code: 'KILL_SWITCH_OFF' });
    expect((await H.ft_writeRestoreFieldEnable_v1(req({}), callOf(h, 1)) as any).data.switchOn).toBe(true);
    h.env[WRITE_FLAG_RESTORE_FIELD] = undefined; expect(await H.ft_writeRestoreFieldEnable_v1(req({}), callOf(h, 1))).toMatchObject({ code: 'WRITE_DISABLED' }); expect(((await H.ft_writeRestoreFieldGet_v1(req({}), callOf(h, 1))) as any).data.status).toBe('DISABLED_BY_DEPLOYMENT');
    expect(await H.ft_writeRestoreFieldEnable_v1(req({}), callOf(h, 1, {}, false))).toMatchObject({ code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
  });
});
