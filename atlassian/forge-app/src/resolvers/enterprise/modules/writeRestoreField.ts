/**
 * writeRestoreFieldModule (R77, WRITE capability C2; docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_R77.md). Five administrator keys over the governed workflow in domain/enterprise/writes/restoreField.ts.
 * DEFAULT OFF and NOT WIRED IN PRODUCTION: the Jira port (variants/write-restore-field/, needs the write scope that exists only in a manifest variant) and the change store are supplied through the optional
 * `deps.writeRestore` member, which the Forge shell does not set; without it every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. The flag ENTERPRISE_WRITE_RESTORE_FIELD (exact `true`)
 * is checked by the workflow on every call. The central guard has already decided administrator, licence class (KEY_LAPSE_CLASS) and persistable attribution; the workflow re-checks them (defence in depth).
 */
import { isSameActor } from '../../../domain/enterprise/actorRef';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { EFFECTS_HASH, RESTORE_EFFECTS, SCOPES_REQUIRED, WRITE_DISCLOSURE, approveRestore, cancelRestore, executeRestore, getRestore, proposeRestore, type Refusal, type Result } from '../../../domain/enterprise/writes/restoreField';
import { WRITE_FLAG_RESTORE_FIELD, WRITE_RESOLVER_LAPSE_CLASS, MAX_ITEMS_PER_DAY, MAX_ITEMS_PER_EXECUTION, writeFlagEnabled, type WriteContext } from '../../../domain/enterprise/writes/writePort';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });

function contextOf(call: EnterpriseCall): WriteContext | null {
  const tenantId = call.auth?.tenantId; const attr = call.attribution;
  if (!tenantId || !attr || !attr.persistable || attr.storedActor.kind !== 'PSEUDONYM' || !call.authz) return null;   // no attributable, verified administrator: nothing happens
  // The central guard enforced the licence class of THIS key (KEY_LAPSE_CLASS); it only lets an allowed state through, so the workflow sees an allowed entitlement. Doubles without the guard get none.
  return { tenantId, actor: attr.storedActor, administrator: call.authz.adminCheck === 'VERIFIED_ADMIN', entitlement: { state: 'LICENSED', reason: 'ACTIVE' } };
}

const run = (allowed: readonly string[], fn: (p: Json, ctx: WriteContext, w: NonNullable<EnterpriseCall['deps']['writeRestore']>, call: EnterpriseCall) => Promise<Result<unknown>>): EnterpriseHandler => async (request, call) => {
  const w = call.deps.writeRestore; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  const p = payloadOf(request); const extra = Object.keys(p).filter((k) => !allowed.includes(k)); if (extra.length) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  const r = await fn(p, ctx, w, call);
  if (r.ok === true) return { ok: true as const, generatedAtUtc: at(call), data: r };
  const f = r as Refusal;
  return { ok: false as const, code: f.code, message: f.code, reasons: f.detail ? [String(f.detail).slice(0, 80)] : [], licenceCode: f.licenceCode, retryAfterSeconds: f.retryAfterSec, generatedAtUtc: at(call) };
};
const depsOf = (w: NonNullable<EnterpriseCall['deps']['writeRestore']>, call: EnterpriseCall) => ({
  store: w.store, port: w.port(), audit: { append: async (i: Parameters<NonNullable<EnterpriseCall['deps']['audit']>['append']>[0]) => { if (!call.deps.audit) throw new Error('AUDIT_UNAVAILABLE'); await call.deps.audit.append(i); } },
  nowMs: () => call.deps.clock.nowMs(), env: () => call.deps.flagEnv?.() ?? {}, killSwitchAllows: w.killSwitchAllows,
});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const switchHandler = (enable: boolean): EnterpriseHandler => async (request, call) => {
  const w = call.deps.writeRestore; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  if (!writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_RESTORE_FIELD)) return bad(call, 'WRITE_DISABLED');   // the deployment flag is the outer gate; the switch cannot override it
  return { ok: true as const, generatedAtUtc: at(call), data: { switchOn: await w.setSwitch(enable) } };
};

export const writeRestoreFieldModule: EnterpriseResolverModule = {
  name: 'write-restore-field',
  resolvers: {
    ft_writeRestoreFieldPropose_v1: run(['fieldIds', 'acknowledgeEffects'], (p, ctx, w, c) => proposeRestore(depsOf(w, c), ctx, { fieldIds: Array.isArray(p.fieldIds) ? (p.fieldIds as unknown[]).map(String) : [], acknowledgeEffects: str(p.acknowledgeEffects) })),
    ft_writeRestoreFieldApprove_v1: run(['changeId', 'planHash'], (p, ctx, w, c) => approveRestore(depsOf(w, c), ctx, { changeId: str(p.changeId), planHash: str(p.planHash) })),
    ft_writeRestoreFieldExecute_v1: run(['changeId', 'mode', 'confirm'], (p, ctx, w, c) => {
      const cf = plain(p.confirm);
      return executeRestore(depsOf(w, c), ctx, { changeId: str(p.changeId), ...(p.mode === 'EXECUTE' || p.mode === 'DRY_RUN' ? { mode: p.mode } : p.mode === undefined ? {} : { mode: 'INVALID' as never }), ...(cf ? { confirm: { planHash: str(cf.planHash), effectsHash: str(cf.effectsHash), actions: Array.isArray(cf.actions) ? (cf.actions as unknown[]).map(String) : [], itemCount: typeof cf.itemCount === 'number' ? cf.itemCount : -1 } } : {}) });
    }),
    ft_writeRestoreFieldCancel_v1: run(['changeId'], (p, ctx, w, c) => cancelRestore(depsOf(w, c), ctx, { changeId: str(p.changeId) })),
    // Without a changeId: the capability STATUS (flag, installation switch, the effects list the operator must acknowledge). With one: the stored change.
    ft_writeRestoreFieldGet_v1: async (request, call) => {
      const w = call.deps.writeRestore; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
      if (payloadOf(request).changeId !== undefined) return run(['changeId'], (p, ctx, w2, c) => getRestore(depsOf(w2, c), ctx, { changeId: str(p.changeId) }))(request, call);
      if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      const flagOn = writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_RESTORE_FIELD); const switchOn = flagOn ? await w.killSwitchAllows() : false;
      return { ok: true as const, generatedAtUtc: at(call), data: { status: !flagOn ? 'DISABLED_BY_DEPLOYMENT' : !switchOn ? 'SWITCHED_OFF' : 'AVAILABLE', flagEnabled: flagOn, switchOn, effects: RESTORE_EFFECTS, effectsHash: EFFECTS_HASH, scopes: SCOPES_REQUIRED, disclosure: WRITE_DISCLOSURE, caps: { perExecution: MAX_ITEMS_PER_EXECUTION, perDay: MAX_ITEMS_PER_DAY }, statement: 'Restoring a trashed field is a change to your Jira configuration. It is not a backup and not an undo; its effects on access are partly UNKNOWN (listed). Nothing happens unless two different administrators approve and the approver confirms.' } };
    },
    ft_writeRestoreFieldEnable_v1: switchHandler(true),
    ft_writeRestoreFieldDisable_v1: switchHandler(false),
  },
  separation: {
    // Central rule for APPROVE: the approver must differ from the recorded proposer; anything unreadable is UNKNOWN (refused). The workflow enforces the same rule again on the stored record.
    ft_writeRestoreFieldApprove_v1: async ({ request, actor, deps }) => {
      const id = payloadOf(request).changeId; const w = deps.writeRestore; if (!w || typeof id !== 'string') return 'UNKNOWN';
      let proposer: Awaited<ReturnType<typeof w.proposerOf>>; try { proposer = await w.proposerOf(id); } catch (e) { void e; return 'UNKNOWN'; }   // unreadable record: refused (UNKNOWN), never guessed
      if (!proposer || proposer.kind !== 'PSEUDONYM' || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      return isSameActor(actor, proposer) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
    },
  },
  classification: {
    ft_writeRestoreFieldPropose_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeRestoreFieldApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_writeRestoreFieldExecute_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeRestoreFieldEnable_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_writeRestoreFieldDisable_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_writeRestoreFieldCancel_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_writeRestoreFieldGet_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
export const WRITE_RESTORE_KEYS: readonly string[] = Object.freeze(Object.keys(WRITE_RESOLVER_LAPSE_CLASS));
