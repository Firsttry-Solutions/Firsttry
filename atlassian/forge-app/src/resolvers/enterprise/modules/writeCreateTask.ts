/**
 * writeCreateTaskModule (R77 WC-C1; docs/enterprise/WRITE_CAPABILITY_CREATE_TASK_R77.md). Administrator keys over the governed create-one-corrective-task workflow in domain/enterprise/writes/createTask.ts
 * (propose -> independent approval -> dry run -> confirmed execution -> read-back, duplicate protection by marker label, UNKNOWN_OUTCOME reconciliation, daily cap). No second task engine: every step is the existing workflow.
 * DEFAULT OFF and NOT WIRED IN PRODUCTION: the Jira port (variants/write-create-task/, needs write:issue:jira which exists only in a non-shipped manifest variant) and the change store arrive through the optional
 * `deps.writeCreateTask`, which the Forge shell does not set; without it every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. The flag ENTERPRISE_WRITE_CREATE_TASK (exact `true`) and the
 * installation kill switch are checked by the workflow on every call.
 * Link to the finding: `Link` hands the created issue to the EXISTING remediation correlation (ft_remConfirmLink_v1: a human confirms, the issue must be visible to the confirmer, a second link is refused).
 * A created or linked task is NEVER proof of remediation: this module records no verification and no outcome; resolution still needs fresh read evidence (remediation refresh).
 */
import { isSameActor } from '../../../domain/enterprise/actorRef';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { MAX_TASKS_PER_DAY, TASK_DISCLOSURE, TASK_LAPSE_CLASS, TASK_SCOPES, WRITE_CAPABILITY_CREATE_TASK, WRITE_FLAG_CREATE_TASK, approveTask, cancelTask, executeTask, getTask, proposeTask, reconcileTask, type TaskRefusal, type TaskResult } from '../../../domain/enterprise/writes/createTask';
import { writeFlagEnabled, type WriteContext } from '../../../domain/enterprise/writes/writePort';
import { remediationModule } from './remediation';

type Json = Record<string, unknown>;
type W = NonNullable<EnterpriseCall['deps']['writeCreateTask']>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? (v as unknown[]).map(String) : []);
const REVIEW_ITEM = /^rvw_[0-9a-f]{32}$/;

function contextOf(call: EnterpriseCall): WriteContext | null {
  const tenantId = call.auth?.tenantId; const attr = call.attribution;
  if (!tenantId || !attr || !attr.persistable || attr.storedActor.kind !== 'PSEUDONYM' || !call.authz) return null;
  return { tenantId, actor: attr.storedActor, administrator: call.authz.adminCheck === 'VERIFIED_ADMIN', entitlement: { state: 'LICENSED', reason: 'ACTIVE' } };
}
const depsOf = (w: W, call: EnterpriseCall) => ({
  store: w.store, port: w.port(), audit: { append: async (i: Parameters<NonNullable<EnterpriseCall['deps']['audit']>['append']>[0]) => { if (!call.deps.audit) throw new Error('AUDIT_UNAVAILABLE'); await call.deps.audit.append(i); } },
  nowMs: () => call.deps.clock.nowMs(), env: () => call.deps.flagEnv?.() ?? {}, killSwitchAllows: w.killSwitchAllows,
});
const refusalOf = (c: EnterpriseCall, f: TaskRefusal) => ({ ok: false as const, code: f.code, message: f.code, reasons: f.detail ? [String(f.detail).slice(0, 80)] : [], licenceCode: f.licenceCode, retryAfterSeconds: f.retryAfterSec, generatedAtUtc: at(c) });

const run = (allowed: readonly string[], fn: (p: Json, ctx: WriteContext, w: W, call: EnterpriseCall) => Promise<TaskResult<unknown>>): EnterpriseHandler => async (request, call) => {
  const w = call.deps.writeCreateTask; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  const r = await fn(p, ctx, w, call);
  return r.ok === true ? { ok: true as const, generatedAtUtc: at(call), data: r } : refusalOf(call, r as TaskRefusal);
};

const switchHandler = (enable: boolean): EnterpriseHandler => async (request, call) => {
  const w = call.deps.writeCreateTask; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (!contextOf(call)) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  if (!writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_CREATE_TASK)) return bad(call, 'WRITE_DISABLED');
  return { ok: true as const, generatedAtUtc: at(call), data: { switchOn: await w.setSwitch(enable) } };
};

export const WRITE_CREATE_TASK_LAPSE_CLASS = Object.freeze({ ...TASK_LAPSE_CLASS, ft_writeCreateTaskEnable_v1: 'NEW_PAID_WORK', ft_writeCreateTaskDisable_v1: 'FREE_FLOOR', ft_writeCreateTaskLink_v1: 'CONTINUE_AUTHORISED_WORK' } as const);
export const WRITE_CREATE_TASK_KEYS: readonly string[] = Object.freeze(Object.keys(WRITE_CREATE_TASK_LAPSE_CLASS));

/** `confirmLink` is the EXISTING remediation confirmation handler (ft_remConfirmLink_v1); injectable only so a test can supply a remediation module with a fake Jira reader. */
export function createWriteCreateTaskModule(confirmLink: EnterpriseHandler = (req, call) => remediationModule.resolvers.ft_remConfirmLink_v1(req, call)): EnterpriseResolverModule {
  return {
  name: 'write-create-task',
  resolvers: {
    ft_writeCreateTaskPropose_v1: run(['projectKey', 'issueTypeId', 'summary', 'description', 'labels', 'findingRef'], (p, ctx, w, c) => proposeTask(depsOf(w, c), ctx, { projectKey: str(p.projectKey), issueTypeId: str(p.issueTypeId), summary: str(p.summary), description: str(p.description), labels: strs(p.labels), findingRef: str(p.findingRef) })),
    ft_writeCreateTaskApprove_v1: run(['changeId', 'planHash'], (p, ctx, w, c) => approveTask(depsOf(w, c), ctx, { changeId: str(p.changeId), planHash: str(p.planHash) })),
    ft_writeCreateTaskExecute_v1: run(['changeId', 'mode', 'confirm'], (p, ctx, w, c) => {
      const cf = plain(p.confirm);
      return executeTask(depsOf(w, c), ctx, { changeId: str(p.changeId), ...(p.mode === 'EXECUTE' || p.mode === 'DRY_RUN' ? { mode: p.mode } : p.mode === undefined ? {} : { mode: 'INVALID' as never }), ...(cf ? { confirm: { planHash: str(cf.planHash), actions: strs(cf.actions), itemCount: typeof cf.itemCount === 'number' ? cf.itemCount : -1 } } : {}) });
    }),
    ft_writeCreateTaskReconcile_v1: run(['changeId', 'declareNoneExists'], (p, ctx, w, c) => reconcileTask(depsOf(w, c), ctx, { changeId: str(p.changeId), declareNoneExists: p.declareNoneExists === true })),
    ft_writeCreateTaskCancel_v1: run(['changeId'], (p, ctx, w, c) => cancelTask(depsOf(w, c), ctx, { changeId: str(p.changeId) })),
    // Without a changeId: the capability STATUS (flag, installation switch, scopes, disclosure, caps). With one: the stored change.
    ft_writeCreateTaskGet_v1: async (request, call) => {
      const w = call.deps.writeCreateTask; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
      if (payloadOf(request).changeId !== undefined) return run(['changeId'], (p, ctx, w2, c) => getTask(depsOf(w2, c), ctx, { changeId: str(p.changeId) }))(request, call);
      if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      const flagOn = writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_CREATE_TASK); const switchOn = flagOn ? await w.killSwitchAllows() : false;
      return { ok: true as const, generatedAtUtc: at(call), data: { status: !flagOn ? 'DISABLED_BY_DEPLOYMENT' : !switchOn ? 'SWITCHED_OFF' : 'AVAILABLE', flagEnabled: flagOn, switchOn, capability: WRITE_CAPABILITY_CREATE_TASK, scopes: TASK_SCOPES, disclosure: TASK_DISCLOSURE, caps: { perExecution: 1, perDay: MAX_TASKS_PER_DAY },
        statement: 'Creates one Jira task for one finding after a second administrator approves. A created task is not evidence that the finding is resolved.' } };
    },
    ft_writeCreateTaskEnable_v1: switchHandler(true),
    ft_writeCreateTaskDisable_v1: switchHandler(false),
    // Hands the COMPLETED task to the existing remediation correlation (human confirmation by the invoking administrator). Records no verification and no outcome.
    ft_writeCreateTaskLink_v1: async (request, call) => {
      const w = call.deps.writeCreateTask; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
      const p = payloadOf(request); if (Object.keys(p).some((k) => k !== 'changeId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
      const d = depsOf(w, call); const got = await getTask(d, ctx, { changeId: str(p.changeId) }); if (got.ok !== true) return refusalOf(call, got as TaskRefusal);
      const v = got.view; if (v.state !== 'COMPLETED' || !v.createdKey) return bad(call, 'TASK_NOT_COMPLETED', [v.state]);
      if (!REVIEW_ITEM.test(v.request.findingRef)) return bad(call, 'FINDING_NOT_LINKABLE', ['FINDING_REF_IS_NOT_A_REVIEW_ITEM']);
      const back = await d.port.readIssue(v.createdKey);
      if (back.status !== 'OK') return bad(call, 'TASK_READ_UNAVAILABLE', [back.status]);
      if (!back.value || !back.value.labels.includes(v.request.marker) || typeof back.value.id !== 'string') return bad(call, 'TASK_READ_BACK_MISMATCH');
      const r = await confirmLink({ payload: { reviewItemId: v.request.findingRef, issueId: back.value.id, idempotencyKey: `wtlink:${v.changeId}` } }, call) as Json;
      if (r.ok !== true) return r;
      return { ok: true as const, generatedAtUtc: at(call), data: { linked: true, issueKey: v.createdKey, remediation: r.data ?? null, countsAsRemediation: false, notProof: TASK_DISCLOSURE.notProof } };
    },
  },
  separation: {
    ft_writeCreateTaskApprove_v1: async ({ request, actor, deps }) => {
      const id = payloadOf(request).changeId; const w = deps.writeCreateTask; if (!w || typeof id !== 'string') return 'UNKNOWN';
      let proposer: Awaited<ReturnType<typeof w.proposerOf>>; try { proposer = await w.proposerOf(id); } catch (e) { void e; return 'UNKNOWN'; }
      if (!proposer || proposer.kind !== 'PSEUDONYM' || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      return isSameActor(actor, proposer) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
    },
  },
  classification: {
    ft_writeCreateTaskPropose_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeCreateTaskApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_writeCreateTaskExecute_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeCreateTaskReconcile_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeCreateTaskEnable_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeCreateTaskLink_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION', feature: 'REMEDIATION_TRACKING' },
    ft_writeCreateTaskDisable_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_writeCreateTaskCancel_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_writeCreateTaskGet_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
}
export const writeCreateTaskModule: EnterpriseResolverModule = createWriteCreateTaskModule();
