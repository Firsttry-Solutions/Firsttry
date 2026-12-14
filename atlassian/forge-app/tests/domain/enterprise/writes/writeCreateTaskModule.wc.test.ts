/**
 * WC-C1 resolver module over the existing create-task workflow: two administrators, dry run, confirmed execution, duplicate protection, UNKNOWN_OUTCOME reconciliation, an unreadable marker search stopping the
 * run, lapse-table equality, link to the finding through the EXISTING remediation confirmation (never proof of remediation), not wired, default OFF.
 */
import { describe, it, expect } from 'vitest';
import { writeCreateTaskModule, createWriteCreateTaskModule, WRITE_CREATE_TASK_KEYS, WRITE_CREATE_TASK_LAPSE_CLASS } from '../../../../src/resolvers/enterprise/modules/writeCreateTask';
import { KEY_LAPSE_CLASS } from '../../../../src/domain/enterprise/licenceLapsePolicy';
import { MANDATORY_AUDIT_KEYS as AUDITED_KEYS } from '../../../../src/domain/enterprise/auditedKeys';
import { WRITE_FLAG_CREATE_TASK } from '../../../../src/domain/enterprise/writes/createTask';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { actorOf, makeTaskDeps } from '../../../support/r77/writeFakes.mts';

const FINDING = `rvw_${'a'.repeat(32)}`;
const SUMMARY = { projectKey: 'OPS', issueTypeId: '10002', summary: 'Remove the unused field', description: 'Details', findingRef: FINDING };
type H = ReturnType<typeof makeTaskDeps>;
const linkCalls: any[] = [];
const MOD = createWriteCreateTaskModule(async (req: any) => { linkCalls.push(req); return { ok: true, data: { status: 'OK', issueKey: 'OPS-101' } }; });
const R = MOD.resolvers;
function callOf(h: H, who: number, over: Record<string, unknown> = {}, wired = true) {
  const proposerOf = async (id: string) => (h.store.rows.get(`${scopeDigestOf('tenant-A')}|${id}`)?.record.proposer as any) ?? null;
  return { key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { clock: { nowMs: () => h.clock.t }, flagEnv: () => h.env, audit: { append: (i: any) => h.audit.append(i) }, ...(wired ? { writeCreateTask: { store: h.store, port: () => h.port, killSwitchAllows: async () => h.kill.allow, setSwitch: async (on: boolean) => { h.kill.allow = on; return on; }, proposerOf } } : {}) }, ...over } as any;
}
const req = (payload: object) => ({ payload });
async function planned(h: H) { const p: any = await R.ft_writeCreateTaskPropose_v1(req(SUMMARY), callOf(h, 1)); expect(p.ok, JSON.stringify(p)).toBe(true); return p.data.view; }
async function approved(h: H) { const v = await planned(h); const a: any = await R.ft_writeCreateTaskApprove_v1(req({ changeId: v.changeId, planHash: v.planHash }), callOf(h, 2)); expect(a.ok, JSON.stringify(a)).toBe(true); return v; }
const confirm = (v: any) => ({ planHash: v.planHash, actions: ['CREATE_TASK'], itemCount: 1 });

describe('write-create-task module: registration', () => {
  it('registers exactly the nine keys; classification and lapse table agree with the central tables; every write key is audited; separation hook on approve', () => {
    expect(Object.keys(R).sort()).toEqual([...WRITE_CREATE_TASK_KEYS].sort()); expect(Object.keys(MOD.classification).sort()).toEqual([...WRITE_CREATE_TASK_KEYS].sort()); expect(WRITE_CREATE_TASK_KEYS).toHaveLength(9);
    for (const [k, c] of Object.entries(WRITE_CREATE_TASK_LAPSE_CLASS)) expect(KEY_LAPSE_CLASS[k], k).toBe(c);
    expect(WRITE_CREATE_TASK_LAPSE_CLASS).toMatchObject({ ft_writeCreateTaskPropose_v1: 'NEW_PAID_WORK', ft_writeCreateTaskExecute_v1: 'NEW_PAID_WORK', ft_writeCreateTaskApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeCreateTaskCancel_v1: 'FREE_FLOOR', ft_writeCreateTaskDisable_v1: 'FREE_FLOOR', ft_writeCreateTaskGet_v1: 'EVIDENCE_ACCESS' });
    for (const k of WRITE_CREATE_TASK_KEYS.filter((x) => !/Get_v1$/.test(x))) expect(Object.keys(AUDITED_KEYS), k).toContain(k);
    expect(typeof MOD.separation!.ft_writeCreateTaskApprove_v1).toBe('function'); expect(writeCreateTaskModule.name).toBe('write-create-task');
  });
  it('not wired: every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing runs', async () => {
    const h = makeTaskDeps(); for (const k of WRITE_CREATE_TASK_KEYS) expect(await R[k](req({}), callOf(h, 1, {}, false)), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(h.port.calls).toHaveLength(0);
  });
  it('default OFF: with the deployment flag absent the status says so and a proposal is refused before any Jira read', async () => {
    const h = makeTaskDeps({ env: {} }); const st: any = await R.ft_writeCreateTaskGet_v1(req({}), callOf(h, 1)); expect(st.data).toMatchObject({ status: 'DISABLED_BY_DEPLOYMENT', flagEnabled: false });
    expect(await R.ft_writeCreateTaskPropose_v1(req(SUMMARY), callOf(h, 1))).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(h.port.calls).toHaveLength(0);
  });
});

describe('write-create-task module: the governed path', () => {
  it('two administrators: self-approval refused, dry run creates nothing, a real run needs the confirmation, then one issue is created and read back', async () => {
    const h = makeTaskDeps(); const v = await planned(h);
    const sep = MOD.separation!.ft_writeCreateTaskApprove_v1;
    expect(await sep({ request: req({ changeId: v.changeId }), actor: actorOf(1), deps: callOf(h, 1).deps })).toBe('SAME_ACTOR'); expect(await sep({ request: req({ changeId: v.changeId }), actor: actorOf(2), deps: callOf(h, 2).deps })).toBe('DIFFERENT_ACTOR'); expect(await sep({ request: req({ changeId: 'wt_missing' }), actor: actorOf(2), deps: callOf(h, 2).deps })).toBe('UNKNOWN');
    expect(await R.ft_writeCreateTaskApprove_v1(req({ changeId: v.changeId, planHash: v.planHash }), callOf(h, 1))).toMatchObject({ ok: false, code: 'SELF_APPROVAL_PROHIBITED' });
    expect((await R.ft_writeCreateTaskApprove_v1(req({ changeId: v.changeId, planHash: v.planHash }), callOf(h, 2)) as any).ok).toBe(true);
    expect(await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId }), callOf(h, 3))).toMatchObject({ ok: false, code: 'EXECUTOR_NOT_APPROVER' });
    const dry: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId }), callOf(h, 2)); expect(dry.data.mode).toBe('DRY_RUN'); expect(h.port.createCalls).toHaveLength(0);
    expect(await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE' }), callOf(h, 2))).toMatchObject({ ok: false, code: 'CONFIRMATION_REQUIRED' }); expect(h.port.createCalls).toHaveLength(0);
    const done: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2)); expect(done.data.view.state).toBe('COMPLETED'); expect(done.data.view.createdKey).toMatch(/^OPS-\d+$/); expect(h.port.createCalls).toHaveLength(1);
    expect(h.audit.kinds()).toEqual(expect.arrayContaining(['WRITE_CREATE_TASK_PROPOSED', 'WRITE_CREATE_TASK_STARTED', 'WRITE_CREATE_TASK_FINISHED']));
    const again: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2)); expect(again.data.replayed).toBe(true); expect(h.port.createCalls).toHaveLength(1);
    expect(await R.ft_writeCreateTaskPropose_v1(req(SUMMARY), callOf(h, 1))).toMatchObject({ ok: false, code: 'ALREADY_EXISTS' }); expect(h.port.createCalls).toHaveLength(1);
  });
  it('unknown fields, missing persistable attribution, flag OFF and kill switch OFF are refused', async () => {
    const h = makeTaskDeps();
    expect(await R.ft_writeCreateTaskPropose_v1(req({ ...SUMMARY, extra: 1 }), callOf(h, 1))).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await R.ft_writeCreateTaskPropose_v1(req(SUMMARY), callOf(h, 1, { attribution: { state: 'IDENTITY_PERSISTENCE_NOT_APPROVED', persistable: false, storedActor: actorOf(1) } }))).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    h.kill.allow = false; expect(await R.ft_writeCreateTaskPropose_v1(req(SUMMARY), callOf(h, 1))).toMatchObject({ code: 'KILL_SWITCH_OFF' });
    expect((await R.ft_writeCreateTaskEnable_v1(req({}), callOf(h, 1)) as any).data.switchOn).toBe(true); expect((await R.ft_writeCreateTaskDisable_v1(req({}), callOf(h, 1)) as any).data.switchOn).toBe(false);
    h.env[WRITE_FLAG_CREATE_TASK] = undefined; expect(await R.ft_writeCreateTaskEnable_v1(req({}), callOf(h, 1))).toMatchObject({ code: 'WRITE_DISABLED' });
  });
  it('an unreadable marker search at execution stops the run: no issue is created and the change stays approved', async () => {
    const h = makeTaskDeps(); const v = await approved(h);
    h.port.script = (op) => (op === 'find' ? { status: 'ERROR', transient: true } : undefined);
    const r: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2)); expect(r.ok).toBe(false); expect(h.port.createCalls).toHaveLength(0);
    h.port.script = null; expect(((await R.ft_writeCreateTaskGet_v1(req({ changeId: v.changeId }), callOf(h, 3))) as any).data.view.state).toBe('APPROVED');
  });
  it('an ambiguous create ends as UNKNOWN_OUTCOME, is never retried, and only reconciliation adopts the one marked issue; an unreadable marker search cannot be reconciled', async () => {
    const h = makeTaskDeps(); h.port.applyThenError = true; const v = await approved(h);
    const r: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2)); expect(r.data.view.state).toBe('UNKNOWN_OUTCOME'); expect(h.port.createCalls).toHaveLength(1);
    expect(await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2))).toMatchObject({ ok: false, code: 'OUTCOME_UNKNOWN_RECONCILE_REQUIRED' }); expect(h.port.createCalls).toHaveLength(1);
    h.port.script = (op) => (op === 'find' ? { status: 'ERROR', transient: true } : undefined); expect((await R.ft_writeCreateTaskReconcile_v1(req({ changeId: v.changeId }), callOf(h, 2)) as any).ok).toBe(false); h.port.script = null;
    const rec: any = await R.ft_writeCreateTaskReconcile_v1(req({ changeId: v.changeId }), callOf(h, 2)); expect(rec.ok, JSON.stringify(rec)).toBe(true); expect(rec.data.view.state).toBe('COMPLETED'); expect(h.port.createCalls).toHaveLength(1);
  });
  it('a lagging search that finds nothing is not proof of absence: declaring none before the wait is refused', async () => {
    const h = makeTaskDeps(); h.port.applyThenError = true; h.port.hideFromSearch = true; const v = await approved(h);
    await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2));
    expect(await R.ft_writeCreateTaskReconcile_v1(req({ changeId: v.changeId }), callOf(h, 2))).toMatchObject({ ok: false, code: 'NOT_FOUND_YET' });
    expect(await R.ft_writeCreateTaskReconcile_v1(req({ changeId: v.changeId, declareNoneExists: true }), callOf(h, 2))).toMatchObject({ ok: false, code: 'WAIT_BEFORE_DECLARING' });
  });
  it('the daily cap bounds creation', async () => {
    const h = makeTaskDeps(); const v = await approved(h); (h.store as any).daily.set(`${scopeDigestOf('tenant-A')}|${new Date(h.clock.t).toISOString().slice(0, 10)}`, 10);
    expect(await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2))).toMatchObject({ ok: false, code: 'DAILY_CAP_EXCEEDED' }); expect(h.port.createCalls).toHaveLength(0);
  });
});

describe('write-create-task module: link to the finding is the existing remediation confirmation and never proof of remediation', () => {
  it('a COMPLETED task is handed to ft_remConfirmLink_v1 with its issue id; the answer says it does not count as remediation', async () => {
    const h = makeTaskDeps(); const v = await approved(h); const done: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2));
    h.port.issues.set(done.data.view.createdKey, { ...h.port.issues.get(done.data.view.createdKey)!, id: '10501' }); linkCalls.length = 0;
    const r: any = await R.ft_writeCreateTaskLink_v1(req({ changeId: v.changeId }), callOf(h, 2)); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data).toMatchObject({ linked: true, countsAsRemediation: false });
    expect(linkCalls).toEqual([{ payload: { reviewItemId: FINDING, issueId: '10501', idempotencyKey: `wtlink:${v.changeId}` } }]);
    expect(JSON.stringify(h.audit.events)).not.toMatch(/REMEDIAT/);
  });
  it('refused: not completed, a finding reference that is not a review item, an issue the read-back cannot match, extra fields, a remediation refusal passes through', async () => {
    const h = makeTaskDeps(); const v = await approved(h);
    expect(await R.ft_writeCreateTaskLink_v1(req({ changeId: v.changeId }), callOf(h, 2))).toMatchObject({ ok: false, code: 'TASK_NOT_COMPLETED' });
    expect(await R.ft_writeCreateTaskLink_v1(req({ changeId: v.changeId, x: 1 }), callOf(h, 2))).toMatchObject({ code: 'REQUEST_INVALID' });
    const done: any = await R.ft_writeCreateTaskExecute_v1(req({ changeId: v.changeId, mode: 'EXECUTE', confirm: confirm(v) }), callOf(h, 2)); linkCalls.length = 0;
    expect(await R.ft_writeCreateTaskLink_v1(req({ changeId: v.changeId }), callOf(h, 2))).toMatchObject({ ok: false, code: 'TASK_READ_BACK_MISMATCH' });   // the read-back carries no issue id
    h.port.issues.set(done.data.view.createdKey, { ...h.port.issues.get(done.data.view.createdKey)!, id: '10501' });
    const REFUSING = createWriteCreateTaskModule(async () => ({ ok: false, code: 'DUPLICATE_LINK_REFUSED' }));
    expect(await REFUSING.resolvers.ft_writeCreateTaskLink_v1(req({ changeId: v.changeId }), callOf(h, 2))).toMatchObject({ ok: false, code: 'DUPLICATE_LINK_REFUSED' });
    const h2 = makeTaskDeps(); const p: any = await R.ft_writeCreateTaskPropose_v1(req({ ...SUMMARY, findingRef: 'finding-without-item-id' }), callOf(h2, 1)); await R.ft_writeCreateTaskApprove_v1(req({ changeId: p.data.view.changeId, planHash: p.data.view.planHash }), callOf(h2, 2));
    await R.ft_writeCreateTaskExecute_v1(req({ changeId: p.data.view.changeId, mode: 'EXECUTE', confirm: confirm(p.data.view) }), callOf(h2, 2));
    expect(await R.ft_writeCreateTaskLink_v1(req({ changeId: p.data.view.changeId }), callOf(h2, 2))).toMatchObject({ ok: false, code: 'FINDING_NOT_LINKABLE' }); expect(linkCalls).toHaveLength(0);
  });
});
