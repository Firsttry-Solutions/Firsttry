/**
 * Governed WRITE workflow C1: create ONE corrective task (R77; docs/enterprise/WRITE_CAPABILITY_CREATE_TASK_R77.md). PURE domain logic over injected ports: no I/O, no clock, no @forge import. Nothing in the shipped
 * app calls it (no resolver, no storage family, no UI yet: section "Not done" of the document).
 *
 *   propose (administrator A; one finding, one task; exact request preview bound to planHash) -> approve (a DIFFERENT administrator) -> execute (the approver; DRY RUN by default; typed confirmation) -> verify by reading the
 *   created issue back (marker label, project, summary) -> audit at every step. A created issue is NEVER proof that the finding is resolved (design doc rule 10).
 *
 * Duplicate prevention: the marker label `ft-<24 hex of the idempotency key>` is part of the plan and of the request. Before the call a marker search must find NOTHING; after an ambiguous outcome (timeout, 5xx,
 * unreadable answer) the workflow NEVER retries by itself: Jira search lags behind writes, so "not found" proves nothing. The state becomes UNKNOWN_OUTCOME and only an administrator can reconcile (adopt the one
 * issue the marker finds, or declare that none exists after the wait). Rollback is compensation only: the app does not delete, edit or transition an issue; a human closes it.
 */
import { planBindingBroken } from '../identitySeal';
import { canonicalJson, sha256Hex } from '../canonical';
import { containsDirectIdentifier, isSameActor, type ActorRef } from '../actorRef';
import { scopeDigestOf, validateAuditInput, type AuditAppendInput, type AuditOutcome } from '../auditEvent';
import { licenceWorkDecision, type LicenceWorkClass } from '../licenceFreshness';
import { platformWrites } from '../../../shared/writeAdapter';
import { APPROVAL_TTL_MS, DEFAULT_PAUSE_SEC, EXECUTION_LEASE_MS, MAX_PAUSE_SEC, PLAN_TTL_MS, writeFlagEnabled, type PortOutcome, type WriteAuditPort, type WriteChangeStore, type WriteContext } from './writePort';

export const WRITE_CAPABILITY_CREATE_TASK = 'CREATE_TASK' as const;
export const WRITE_FLAG_CREATE_TASK = 'ENTERPRISE_WRITE_CREATE_TASK' as const;
export const MAX_TASKS_PER_DAY = 10;
/** Quiet period before an administrator may DECLARE that no issue exists. Elapsed time is a courtesy to a lagging index, NEVER evidence of absence. */
export const UNKNOWN_WAIT_MS = 10 * 60_000;
/** Durable bound on creation attempts per change: the original plus exactly one new attempt after an explicit administrator declaration. Persisted in the record (`attempts`) and enforced by the state machine. */
export const MAX_CREATE_ATTEMPTS = 2;
export const TASK_SCOPES = Object.freeze(platformWrites.createTask.scopes);
export const TASK_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({ ft_writeCreateTaskPropose_v1: 'NEW_PAID_WORK', ft_writeCreateTaskApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeCreateTaskExecute_v1: 'NEW_PAID_WORK', ft_writeCreateTaskReconcile_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeCreateTaskCancel_v1: 'FREE_FLOOR', ft_writeCreateTaskGet_v1: 'EVIDENCE_ACCESS' });
export const TASK_DISCLOSURE = platformWrites.createTask.disclosure;

export type TaskState = 'PLANNED' | 'APPROVED' | 'EXECUTING' | 'PAUSED' | 'UNKNOWN_OUTCOME' | 'COMPLETED' | 'FAILED' | 'STALE' | 'EXPIRED' | 'CANCELLED';
export interface TaskSpec { readonly projectKey: string; readonly issueTypeId: string; readonly summary: string; readonly description: string; readonly labels: readonly string[]; readonly findingRef: string }
export interface TaskPlanBody { readonly schema: 'ft.writeChange.createTask@1'; readonly capability: typeof WRITE_CAPABILITY_CREATE_TASK; readonly scope: string; readonly proposer: string; readonly spec: TaskSpec; readonly marker: string; readonly targetDigest: string }
export interface TaskRecord { readonly schema: 'ft.writeChange.createTask@1'; readonly changeId: string; readonly state: TaskState; readonly reason: string | null; readonly plan: TaskPlanBody; readonly planHash: string; readonly proposer: ActorRef; readonly approver: ActorRef | null;
  readonly createdAtMs: number; readonly planExpiresAtMs: number; readonly approvedAtMs: number | null; readonly approvalExpiresAtMs: number | null; readonly leaseUntilMs: number | null; readonly resumeAfterMs: number | null; readonly attemptedAtMs: number | null; readonly dailyReserved: boolean; readonly createdKey: string | null; /** creation attempts that reached Jira or may have (absent = 0); bounded by MAX_CREATE_ATTEMPTS */ readonly attempts?: number }
export type TaskRefusal = { readonly ok: false; readonly code: string; readonly detail?: string; readonly licenceCode?: string; readonly retryAfterSec?: number };
export type TaskResult<T> = ({ readonly ok: true } & T) | TaskRefusal;

export interface TargetInfo { readonly projectKey: string; readonly issueTypeId: string; readonly issueTypeName: string; readonly createAllowed: boolean }
export interface IssueView { readonly id?: string; readonly key: string; readonly projectKey: string; readonly summary: string; readonly labels: readonly string[] }
export interface TaskWritePort {
  /** Read: may the invoking administrator create this issue type in this project (create metadata). */
  checkTarget(projectKey: string, issueTypeId: string): Promise<PortOutcome<TargetInfo>>;
  /** Read: keys of issues carrying the marker label (Jira search lags behind writes: an empty answer is not proof of absence). */
  findByMarker(marker: string): Promise<PortOutcome<readonly string[]>>;
  /** Read by key (consistent). */
  readIssue(key: string): Promise<PortOutcome<IssueView | null>>;
  /** The ONLY write: create the issue. */
  createIssue(spec: TaskSpec, marker: string): Promise<PortOutcome<{ readonly key: string }>>;
}
export interface TaskDeps { readonly store: WriteChangeStore<TaskRecord>; readonly port: TaskWritePort; readonly audit: WriteAuditPort; readonly nowMs: () => number; readonly env: () => Readonly<Record<string, string | undefined>>; readonly killSwitchAllows: () => Promise<boolean> }

const PROJECT = /^[A-Z][A-Z0-9_]{1,9}$/, ISSUE_TYPE = /^[0-9]{1,10}$/, LABEL = /^[A-Za-z0-9_-]{1,40}$/, FINDING = /^[A-Za-z0-9_.:-]{8,128}$/;
const refuse = (code: string, extra: Partial<TaskRefusal> = {}): TaskRefusal => ({ ok: false, code, ...extra });
const text = (raw: unknown, max: number): string => { const t = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max); return containsDirectIdentifier(t) ? '[REDACTED]' : t; };
export const taskPlanHashOf = (b: TaskPlanBody): string => sha256Hex(canonicalJson(b));
export const taskChangeIdOf = (scope: string, planHash: string): string => `wt_${sha256Hex(`ft-write-task:v1\n${scope}\n${planHash}`).slice(0, 32)}`;
const markerOf = (scope: string, findingRef: string, spec: TaskSpec): string => `ft-${sha256Hex(`ft-task-marker:v1\n${scope}\n${findingRef}\n${spec.projectKey}\n${spec.summary}`).slice(0, 24)}`;
const clampPause = (s: number | null): number => (s === null || !Number.isFinite(s) || s < 1 ? DEFAULT_PAUSE_SEC : Math.min(Math.floor(s), MAX_PAUSE_SEC));
const tampered = (r: TaskRecord): boolean => planBindingBroken(r, taskPlanHashOf) || taskChangeIdOf(r.plan.scope, r.planHash) !== r.changeId || !r.plan.spec.labels.includes(r.plan.marker);

async function gate(deps: TaskDeps, ctx: WriteContext, key: keyof typeof TASK_LAPSE_CLASS, flagRequired: boolean): Promise<TaskRefusal | null> {
  if (flagRequired) { if (!writeFlagEnabled(deps.env(), WRITE_FLAG_CREATE_TASK)) return refuse('WRITE_DISABLED'); if (!(await deps.killSwitchAllows())) return refuse('KILL_SWITCH_OFF'); }
  if (!ctx || typeof ctx.tenantId !== 'string' || !ctx.tenantId || !ctx.actor || ctx.actor.kind !== 'PSEUDONYM') return refuse('UNATTRIBUTED_ACTOR');
  if (ctx.administrator !== true) return refuse('NOT_ADMINISTRATOR');
  const d = licenceWorkDecision(ctx.entitlement, TASK_LAPSE_CLASS[key]); return d.allowed ? null : refuse('LICENCE_DENIED', { licenceCode: d.code });
}
async function audit(deps: TaskDeps, ctx: WriteContext, kind: string, outcome: AuditOutcome, id: string, suffix: string, reasonCode: string | null, cls: 'MANDATORY' | 'BEST_EFFORT' = 'MANDATORY'): Promise<TaskRefusal | null> {
  const input: AuditAppendInput = { tenantId: ctx.tenantId, class: cls, kind, outcome, subjectRef: id, operationId: `${id}:${kind}:${suffix}`, attribution: ctx.actor, reasonCode, occurredAtUtc: new Date(deps.nowMs()).toISOString() };
  const bad = validateAuditInput(input); if (bad) return refuse('AUDIT_INVALID', { detail: bad });
  try { await deps.audit.append(input); return null; } catch (e) { void e; return cls === 'MANDATORY' ? refuse('AUDIT_UNAVAILABLE') : null; }
}
const portRefusal = (o: Exclude<PortOutcome<unknown>, { status: 'OK' }>): TaskRefusal => (o.status === 'RATE_LIMITED' ? refuse('RATE_LIMITED', { retryAfterSec: clampPause(o.retryAfterSec) }) : o.status === 'FORBIDDEN' ? refuse(platformWrites.refusal.forbidden) : o.status === 'NOT_FOUND' ? refuse('TARGET_NOT_FOUND') : refuse(platformWrites.refusal.readFailed));

export interface TaskView { readonly changeId: string; readonly state: TaskState; readonly reason: string | null; readonly planHash: string; readonly request: TaskSpec & { readonly marker: string }; readonly createdKey: string | null; readonly scopes: typeof TASK_SCOPES; readonly disclosure: typeof TASK_DISCLOSURE; readonly mode: 'DRY_RUN_DEFAULT'; readonly separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER'; readonly blastRadius: { readonly tasks: 1; readonly capPerDay: number }; readonly resumeAfterMs: number | null; readonly rollback: string }
const viewOf = (r: TaskRecord): TaskView => ({ changeId: r.changeId, state: r.state, reason: r.reason, planHash: r.planHash, request: { ...r.plan.spec, marker: r.plan.marker }, createdKey: r.createdKey, scopes: TASK_SCOPES, disclosure: TASK_DISCLOSURE, mode: 'DRY_RUN_DEFAULT', separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER', blastRadius: { tasks: 1, capPerDay: MAX_TASKS_PER_DAY }, resumeAfterMs: r.resumeAfterMs, rollback: TASK_DISCLOSURE.rollback });

export async function proposeTask(deps: TaskDeps, ctx: WriteContext, input: { readonly projectKey: string; readonly issueTypeId: string; readonly summary: string; readonly description?: string; readonly labels?: readonly string[]; readonly findingRef: string }): Promise<TaskResult<{ view: TaskView; created: boolean }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskPropose_v1', true); if (g) return g;
  if (!input || !PROJECT.test(String(input.projectKey)) || !ISSUE_TYPE.test(String(input.issueTypeId)) || !FINDING.test(String(input.findingRef))) return refuse('INPUT_INVALID');
  const summary = text(input.summary, 200); if (summary.length < 3 || summary === '[REDACTED]') return refuse('SUMMARY_INVALID');
  const labels = [...new Set((input.labels ?? []).map(String))]; if (labels.length > 3 || labels.some((l) => !LABEL.test(l) || l.startsWith('ft-'))) return refuse('LABELS_INVALID');
  const scope = scopeDigestOf(ctx.tenantId); const t = await deps.port.checkTarget(input.projectKey, input.issueTypeId); if (t.status !== 'OK') return portRefusal(t); if (!t.value.createAllowed) return refuse('CREATE_NOT_ALLOWED');
  const base = { projectKey: input.projectKey, issueTypeId: input.issueTypeId, summary, description: text(input.description, 2000), labels, findingRef: input.findingRef };
  const marker = markerOf(scope, input.findingRef, base as TaskSpec); const spec: TaskSpec = { ...base, labels: [...labels, marker] };
  const found = await deps.port.findByMarker(marker); if (found.status !== 'OK') return portRefusal(found); if (found.value.length > 0) return refuse('ALREADY_EXISTS', { detail: found.value[0] });
  const body: TaskPlanBody = { schema: 'ft.writeChange.createTask@1', capability: WRITE_CAPABILITY_CREATE_TASK, scope, proposer: ctx.actor.ref as string, spec, marker, targetDigest: sha256Hex(canonicalJson({ p: t.value.projectKey, i: t.value.issueTypeId, n: t.value.issueTypeName, c: t.value.createAllowed })).slice(0, 32) };
  const planHash = taskPlanHashOf(body); const changeId = taskChangeIdOf(scope, planHash); const now = deps.nowMs();
  const ex = await deps.store.get(scope, changeId); if (ex) return { ok: true, view: viewOf(ex.record), created: false };
  const a = await audit(deps, ctx, 'WRITE_CREATE_TASK_PROPOSED', 'ALLOWED', changeId, 'proposed', null); if (a) return a;
  const rec: TaskRecord = { schema: 'ft.writeChange.createTask@1', changeId, state: 'PLANNED', reason: null, plan: body, planHash, proposer: ctx.actor, approver: null, createdAtMs: now, planExpiresAtMs: now + PLAN_TTL_MS, approvedAtMs: null, approvalExpiresAtMs: null, leaseUntilMs: null, resumeAfterMs: null, attemptedAtMs: null, dailyReserved: false, createdKey: null };
  if (!(await deps.store.create(scope, changeId, rec))) { const again = await deps.store.get(scope, changeId); return again ? { ok: true, view: viewOf(again.record), created: false } : refuse('STORE_UNAVAILABLE'); }
  return { ok: true, view: viewOf(rec), created: true };
}

async function load(deps: TaskDeps, ctx: WriteContext, id: string) { if (typeof id !== 'string' || !/^wt_[0-9a-f]{32}$/.test(id)) return refuse('CHANGE_ID_INVALID'); const scope = scopeDigestOf(ctx.tenantId); const s = await deps.store.get(scope, id); return !s || s.record.plan.scope !== scope ? refuse('CHANGE_NOT_FOUND') : s; }
const isRefusal = (x: unknown): x is TaskRefusal => (x as TaskRefusal).ok === false;

export async function approveTask(deps: TaskDeps, ctx: WriteContext, input: { readonly changeId: string; readonly planHash: string }): Promise<TaskResult<{ view: TaskView }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskApprove_v1', true); if (g) return g;
  const s = await load(deps, ctx, input?.changeId); if (isRefusal(s)) return s; const r = s.record;
  if (tampered(r)) return refuse('PLAN_TAMPERED'); if (r.state === 'APPROVED') return refuse('ALREADY_APPROVED'); if (r.state !== 'PLANNED') return refuse('NOT_APPROVABLE', { detail: r.state });
  if (input.planHash !== r.planHash) return refuse('PLAN_HASH_MISMATCH'); const now = deps.nowMs(); if (now > r.planExpiresAtMs) return refuse('PLAN_EXPIRED');
  if (isSameActor(ctx.actor, r.proposer) || r.proposer.kind !== 'PSEUDONYM') return refuse('SELF_APPROVAL_PROHIBITED');
  const a = await audit(deps, ctx, 'WRITE_CREATE_TASK_APPROVED', 'ALLOWED', r.changeId, 'approved', null); if (a) return a;
  const next: TaskRecord = { ...r, state: 'APPROVED', approver: ctx.actor, approvedAtMs: now, approvalExpiresAtMs: now + APPROVAL_TTL_MS };
  return (await deps.store.replace(r.plan.scope, r.changeId, next, s.version)) === null ? refuse('CONCURRENT_MODIFICATION') : { ok: true, view: viewOf(next) };
}
export async function cancelTask(deps: TaskDeps, ctx: WriteContext, input: { readonly changeId: string }): Promise<TaskResult<{ view: TaskView }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskCancel_v1', false); if (g) return g; const s = await load(deps, ctx, input?.changeId); if (isRefusal(s)) return s; const r = s.record;
  if (r.state !== 'PLANNED' && r.state !== 'APPROVED' && r.state !== 'PAUSED') return refuse('NOT_CANCELLABLE', { detail: r.state });
  const a = await audit(deps, ctx, 'WRITE_CREATE_TASK_CANCELLED', 'ALLOWED', r.changeId, 'cancelled', null); if (a) return a;
  const next: TaskRecord = { ...r, state: 'CANCELLED', reason: 'CANCELLED_BY_ADMINISTRATOR' }; return (await deps.store.replace(r.plan.scope, r.changeId, next, s.version)) === null ? refuse('CONCURRENT_MODIFICATION') : { ok: true, view: viewOf(next) };
}
export async function getTask(deps: TaskDeps, ctx: WriteContext, input: { readonly changeId: string }): Promise<TaskResult<{ view: TaskView }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskGet_v1', false); if (g) return g; const s = await load(deps, ctx, input?.changeId); return isRefusal(s) ? s : { ok: true, view: viewOf(s.record) };
}

export interface TaskExecuteInput { readonly changeId: string; readonly mode?: 'DRY_RUN' | 'EXECUTE'; readonly confirm?: { readonly planHash: string; readonly actions: readonly string[]; readonly itemCount: number } }
export async function executeTask(deps: TaskDeps, ctx: WriteContext, input: TaskExecuteInput): Promise<TaskResult<{ mode: 'DRY_RUN' | 'EXECUTE'; replayed?: boolean; view: TaskView }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskExecute_v1', true); if (g) return g;
  const s0 = await load(deps, ctx, input?.changeId); if (isRefusal(s0)) return s0; const mode = input.mode ?? 'DRY_RUN'; if (mode !== 'DRY_RUN' && mode !== 'EXECUTE') return refuse('MODE_INVALID');
  let cur = s0; let r = cur.record; const scope = r.plan.scope; const now0 = deps.nowMs();
  if (tampered(r)) return refuse('PLAN_TAMPERED');
  if (r.state === 'COMPLETED' || r.state === 'FAILED') return { ok: true, mode, replayed: true, view: viewOf(r) };      // idempotent replay: no port call
  if (r.state === 'UNKNOWN_OUTCOME') return refuse('OUTCOME_UNKNOWN_RECONCILE_REQUIRED');
  if (['STALE', 'EXPIRED', 'CANCELLED'].includes(r.state)) return refuse('NOT_EXECUTABLE', { detail: r.state }); if (r.state === 'PLANNED') return refuse('NOT_APPROVED');
  if (!r.approver || r.approver.kind !== 'PSEUDONYM' || !isSameActor(ctx.actor, r.approver)) return refuse('EXECUTOR_NOT_APPROVER'); if (isSameActor(ctx.actor, r.proposer)) return refuse('SELF_APPROVAL_PROHIBITED');
  if (r.approvalExpiresAtMs === null || now0 > r.approvalExpiresAtMs) { await audit(deps, ctx, 'WRITE_CREATE_TASK_FINISHED', 'FAILED', r.changeId, 'expired', 'APPROVAL_EXPIRED'); await deps.store.replace(scope, r.changeId, { ...r, state: 'EXPIRED', reason: 'APPROVAL_EXPIRED' }, cur.version); return refuse('APPROVAL_EXPIRED'); }
  if (r.state === 'EXECUTING' && r.leaseUntilMs !== null && now0 < r.leaseUntilMs) return refuse('ALREADY_EXECUTING');
  if (r.state === 'EXECUTING') return refuse('OUTCOME_UNKNOWN_RECONCILE_REQUIRED');   // a crashed attempt may have created the issue: never re-send
  if ((r.attempts ?? 0) >= MAX_CREATE_ATTEMPTS) return refuse('ATTEMPT_LIMIT_REACHED', { detail: String(MAX_CREATE_ATTEMPTS) });
  if (r.state === 'PAUSED' && r.resumeAfterMs !== null && now0 < r.resumeAfterMs) return refuse('RATE_LIMITED', { retryAfterSec: Math.ceil((r.resumeAfterMs - now0) / 1000) });
  // Execution-time revalidation: the target must still allow creation (same digest) and the marker must not exist yet.
  const t = await deps.port.checkTarget(r.plan.spec.projectKey, r.plan.spec.issueTypeId); if (t.status !== 'OK') return portRefusal(t);
  const drift = sha256Hex(canonicalJson({ p: t.value.projectKey, i: t.value.issueTypeId, n: t.value.issueTypeName, c: t.value.createAllowed })).slice(0, 32) !== r.plan.targetDigest;
  const f = drift ? null : await deps.port.findByMarker(r.plan.marker); if (f && f.status !== 'OK') return portRefusal(f);
  if (drift || (f && f.status === 'OK' && f.value.length > 0)) {
    if (mode === 'EXECUTE') { const a = await audit(deps, ctx, 'WRITE_CREATE_TASK_FINISHED', 'FAILED', r.changeId, 'stale', 'STALE_SNAPSHOT'); if (a) return a; await deps.store.replace(scope, r.changeId, { ...r, state: 'STALE', reason: drift ? 'TARGET_CHANGED' : 'MARKER_ALREADY_PRESENT' }, cur.version); }
    return refuse('STALE_SNAPSHOT', { detail: drift ? 'TARGET_CHANGED' : 'MARKER_ALREADY_PRESENT' });
  }
  if (mode === 'DRY_RUN') { await audit(deps, ctx, 'WRITE_CREATE_TASK_DRY_RUN', 'ALLOWED', r.changeId, `dry:${now0}`, null, 'BEST_EFFORT'); return { ok: true, mode: 'DRY_RUN', view: viewOf(r) }; }
  const c = input.confirm; if (!c) return refuse('CONFIRMATION_REQUIRED');
  if (c.planHash !== r.planHash || c.itemCount !== 1 || !Array.isArray(c.actions) || c.actions.length !== 1 || c.actions[0] !== WRITE_CAPABILITY_CREATE_TASK) return refuse('CONFIRMATION_MISMATCH');
  const prior = r; const claimed: TaskRecord = { ...r, state: 'EXECUTING', leaseUntilMs: now0 + EXECUTION_LEASE_MS, resumeAfterMs: null, attemptedAtMs: now0, attempts: (r.attempts ?? 0) + 1 };   // intent and the attempt count are durable BEFORE the call
  let v = await deps.store.replace(scope, r.changeId, claimed, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION'); cur = { record: claimed, version: v }; r = claimed;
  const release = async () => { await deps.store.replace(scope, r.changeId, { ...prior, dailyReserved: r.dailyReserved }, cur.version); };
  if (!r.dailyReserved) { if (!(await deps.store.reserveDaily(scope, new Date(now0).toISOString().slice(0, 10), 1, MAX_TASKS_PER_DAY))) { await release(); return refuse('DAILY_CAP_EXCEEDED'); } const w: TaskRecord = { ...r, dailyReserved: true }; v = await deps.store.replace(scope, r.changeId, w, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION'); cur = { record: w, version: v }; r = w; }
  const a0 = await audit(deps, ctx, 'WRITE_CREATE_TASK_STARTED', 'ALLOWED', r.changeId, `start:${now0}`, null); if (a0) { await release(); return a0; }
  const persist = async (n: TaskRecord) => { const nv = await deps.store.replace(scope, n.changeId, n, cur.version); if (nv === null) throw new Error('CONCURRENT_MODIFICATION'); cur = { record: n, version: nv }; r = n; };
  const end = async (state: TaskState, reason: string | null, extra: Partial<TaskRecord> = {}): Promise<TaskResult<{ mode: 'EXECUTE'; replayed: boolean; view: TaskView }>> => {
    await persist({ ...r, state, reason, leaseUntilMs: null, ...extra }); const a = await audit(deps, ctx, 'WRITE_CREATE_TASK_FINISHED', state === 'COMPLETED' ? 'ALLOWED' : state === 'PAUSED' || state === 'UNKNOWN_OUTCOME' ? 'INTERRUPTED' : 'FAILED', r.changeId, `end:${state}`, reason ? reason.slice(0, 64) : null); return a ?? { ok: true, mode: 'EXECUTE', replayed: false, view: viewOf(r) };
  };
  try {
    if (!writeFlagEnabled(deps.env(), WRITE_FLAG_CREATE_TASK) || !(await deps.killSwitchAllows())) return await end('FAILED', 'KILL_SWITCH');
    const w = await deps.port.createIssue(r.plan.spec, r.plan.marker);
    if (w.status === 'RATE_LIMITED') return await end('PAUSED', 'RATE_LIMITED', { attempts: prior.attempts ?? 0, resumeAfterMs: deps.nowMs() + clampPause(w.retryAfterSec) * 1000 });
    if (w.status === 'FORBIDDEN') return await end('FAILED', platformWrites.refusal.forbidden); if (w.status === 'NOT_FOUND' || w.status === 'CONFLICT') return await end('FAILED', platformWrites.refusal.rejected);
    if (w.status === 'ERROR') return await end('UNKNOWN_OUTCOME', 'OUTCOME_UNKNOWN');   // may have been created: never retried automatically
    const back = await deps.port.readIssue(w.value.key);   // verification: the issue exists with the marker, the project and the approved summary
    if (back.status !== 'OK') return await end('UNKNOWN_OUTCOME', 'VERIFY_READ_FAILED', { createdKey: w.value.key });
    if (!back.value || back.value.projectKey !== r.plan.spec.projectKey || back.value.summary !== r.plan.spec.summary || !back.value.labels.includes(r.plan.marker)) return await end('FAILED', 'VERIFY_FAILED', { createdKey: w.value.key });
    return await end('COMPLETED', null, { createdKey: w.value.key });
  } catch (e) { if (e instanceof Error && e.message === 'CONCURRENT_MODIFICATION') return refuse('CONCURRENT_MODIFICATION'); throw e; }
}

/** Administrator reconciliation of an UNKNOWN_OUTCOME: adopt the single issue the marker finds (verified by a read), or, after the quiet period UNKNOWN_WAIT_MS and ONLY with the explicit administrator declaration that none exists (never proof of absence), reopen the approval for one new attempt within MAX_CREATE_ATTEMPTS. */
export async function reconcileTask(deps: TaskDeps, ctx: WriteContext, input: { readonly changeId: string; readonly declareNoneExists?: boolean }): Promise<TaskResult<{ view: TaskView }>> {
  const g = await gate(deps, ctx, 'ft_writeCreateTaskReconcile_v1', true); if (g) return g; const s = await load(deps, ctx, input?.changeId); if (isRefusal(s)) return s; const r = s.record;
  if (tampered(r)) return refuse('PLAN_TAMPERED'); if (r.state !== 'UNKNOWN_OUTCOME' && r.state !== 'EXECUTING') return refuse('NOT_RECONCILABLE', { detail: r.state });
  if (!r.approver || !isSameActor(ctx.actor, r.approver)) return refuse('EXECUTOR_NOT_APPROVER'); const now = deps.nowMs();
  if (r.state === 'EXECUTING' && r.leaseUntilMs !== null && now < r.leaseUntilMs) return refuse('ALREADY_EXECUTING');
  const matches = (v: IssueView | null): boolean => !!v && v.labels.includes(r.plan.marker) && v.projectKey === r.plan.spec.projectKey;
  const save = async (n: TaskRecord, kind: string, out: AuditOutcome, rc: string | null) => { const a = await audit(deps, ctx, kind, out, r.changeId, `rec:${now}`, rc); if (a) return a; return (await deps.store.replace(r.plan.scope, r.changeId, n, s.version)) === null ? refuse('CONCURRENT_MODIFICATION') : { ok: true as const, view: viewOf(n) }; };
  // A key the create response returned is read back DIRECTLY (consistent read, no search): it is the one reliable reconciliation. An unreadable or invisible key keeps the outcome UNKNOWN, and a declaration of absence is
  // refused while a created key is known.
  if (r.createdKey) {
    if (input.declareNoneExists) return refuse('CREATED_KEY_KNOWN');
    const back = await deps.port.readIssue(r.createdKey); if (back.status !== 'OK') return portRefusal(back); if (back.value === null) return refuse('KNOWN_KEY_NOT_READABLE'); if (!matches(back.value)) return refuse('ISSUE_DOES_NOT_MATCH');
    return save({ ...r, state: 'COMPLETED', reason: 'ADOPTED_AFTER_RECONCILE', leaseUntilMs: null }, 'WRITE_CREATE_TASK_RECONCILED', 'ALLOWED', 'ADOPTED');
  }
  const f = await deps.port.findByMarker(r.plan.marker); if (f.status !== 'OK') return portRefusal(f);
  if (f.value.length > 1) return save({ ...r, state: 'FAILED', reason: 'DUPLICATE_MARKERS', leaseUntilMs: null }, 'WRITE_CREATE_TASK_RECONCILED', 'FAILED', 'DUPLICATE_MARKERS');
  const key = f.value[0];
  if (key) { const back = await deps.port.readIssue(key); if (back.status !== 'OK') return portRefusal(back); if (!matches(back.value)) return refuse('ISSUE_DOES_NOT_MATCH'); return save({ ...r, state: 'COMPLETED', reason: 'ADOPTED_AFTER_RECONCILE', createdKey: key, leaseUntilMs: null }, 'WRITE_CREATE_TASK_RECONCILED', 'ALLOWED', 'ADOPTED'); }
  // Nothing found is NOT proof of absence (indexing delay, visibility). Only an explicit administrator declaration reopens one new attempt, within the durable attempt cap; elapsed time is a quiet period, never evidence.
  if (!input.declareNoneExists) return refuse('NOT_FOUND_YET', { detail: platformWrites.createTask.searchLagDetail });
  if ((r.attempts ?? 0) >= MAX_CREATE_ATTEMPTS) return refuse('ATTEMPT_LIMIT_REACHED', { detail: String(MAX_CREATE_ATTEMPTS) });
  if (r.attemptedAtMs === null || now - r.attemptedAtMs < UNKNOWN_WAIT_MS) return refuse('WAIT_BEFORE_DECLARING', { retryAfterSec: Math.ceil(((r.attemptedAtMs ?? now) + UNKNOWN_WAIT_MS - now) / 1000) });
  return save({ ...r, state: 'APPROVED', reason: 'NONE_DECLARED_BY_ADMINISTRATOR', leaseUntilMs: null, createdKey: null }, 'WRITE_CREATE_TASK_RECONCILED', 'ALLOWED', 'REOPENED');
}
