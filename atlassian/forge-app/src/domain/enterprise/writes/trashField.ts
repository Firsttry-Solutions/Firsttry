/**
 * Governed WRITE workflow C3: move ACTIVE custom fields to Jira's trash (R77). PURE domain logic over injected ports (writePort.ts): no I/O, no clock, no @forge import. Nothing in the shipped app calls this module.
 * Definition: docs/enterprise/WRITE_CAPABILITIES_DESIGN_R77.md section 1 row C3 ("Trash / delete a field"); this slice implements ONLY the trash half (`POST /field/{id}/trash`). Permanent deletion (`DELETE /field/{id}`) is NOT implemented and has no port method.
 *
 * Same engine and flow as C2 (restoreField.ts): propose (administrator, live pre-images, hash-bound plan)  ->  approve (a DIFFERENT administrator, bound to planHash)  ->  execute (the approver, DRY RUN by default;
 * a real run needs the exact confirmation naming every field)  ->  per-item read-back verification (the field must read TRASHED)  ->  audit at every step. Higher risk than C2 (field data becomes inaccessible), so the
 * caps are lower (TRASH_MAX_*), the confirmation must also list the field ids, and a field that is not a plain ACTIVE custom field refuses the whole plan. Rollback = the exact inverse, `POST /field/{id}/restore`
 * (capability C2, needs `write:field:jira`, within Jira's 60-day retention); the plan carries it hash-sealed but FirstTry does not run it from here: it is a new governed C2 plan.
 */
import { planBindingBroken } from '../identitySeal';
import { canonicalJson, sha256Hex } from '../canonical';
import { containsDirectIdentifier, isSameActor, type ActorRef } from '../actorRef';
import { scopeDigestOf, validateAuditInput, type AuditAppendInput, type AuditOutcome } from '../auditEvent';
import { licenceWorkDecision, type LicenceWorkClass } from '../licenceFreshness';
import { platformWrites, type PlatformOperationKeyed } from '../../../shared/writeAdapter';
import {
  APPROVAL_TTL_MS, DEFAULT_PAUSE_SEC, EXECUTION_LEASE_MS, TRASH_MAX_ITEMS_PER_DAY, TRASH_MAX_ITEMS_PER_EXECUTION, MAX_PAUSE_SEC, PLAN_TTL_MS, WRITE_CAPABILITY_TRASH_FIELD, WRITE_FLAG_TRASH_FIELD, WRITE_TRASH_RESOLVER_LAPSE_CLASS,
  writeFlagEnabled, MAX_ASSOCIATION_IDS, type FieldAssociations, type PortOutcome, type FieldState, type StoredChange, type WriteAuditPort, type WriteChangeStore, type WriteContext,
  bestEffortReplace, errorClassOf,
} from './writePort';

/** C3 port: reads (pre-image, drift, verification) plus the single write `trashField` (`POST /field/{id}/trash`). There is deliberately NO delete method: permanent deletion is not expressible. */
export interface FieldTrashWritePort {
  readField(fieldId: string): Promise<PortOutcome<FieldState>>;
  readAssociations(fieldId: string): Promise<PortOutcome<FieldAssociations>>;
  trashField(fieldId: string, idempotencyKey: string): Promise<PortOutcome<null>>;
}

export const CHANGE_SCHEMA = 'ft.writeChange.trashField@1' as const;
export const ROLLBACK_SCHEMA = 'ft.writeRollback.trashField@1' as const;
export const SCOPES_REQUIRED = Object.freeze(platformWrites.trashField.scopes);

/** What Atlassian records and what FirstTry records (shown in every plan; statements that are not verified are labelled UNVERIFIED). */
export const WRITE_DISCLOSURE = platformWrites.trashField.disclosure;

export type ChangeState = 'PLANNED' | 'APPROVED' | 'EXECUTING' | 'PAUSED' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'STOPPED' | 'STALE' | 'EXPIRED' | 'CANCELLED';
export const TERMINAL_STATES: readonly ChangeState[] = Object.freeze(['COMPLETED', 'PARTIAL', 'FAILED', 'STOPPED', 'STALE', 'EXPIRED', 'CANCELLED']);
export type ItemStatus = 'PENDING' | 'ATTEMPTING' | 'TRASHED_VERIFIED' | 'FAILED' | 'NOT_ATTEMPTED' | 'UNKNOWN_OUTCOME';

/** Where a field is exposed, as observed (ids only). A null list means UNKNOWN (not readable), never "none". */
export interface AssocSnapshot { readonly contextIds: readonly string[] | null; readonly projectIds: readonly string[] | null; readonly screenIds: readonly string[] | null; readonly truncated: boolean; readonly digest: string }
export interface PlanItem { readonly seq: number; readonly fieldId: string; readonly name: string; readonly nameDigest: string; readonly preState: 'ACTIVE'; readonly associations: AssocSnapshot }
export interface PlanBody { readonly schema: typeof CHANGE_SCHEMA; readonly capability: typeof WRITE_CAPABILITY_TRASH_FIELD; readonly scope: string; readonly proposer: string; readonly snapshotHash: string; readonly effectsHash: string; readonly items: readonly PlanItem[] }
export interface ItemRecord { readonly seq: number; readonly fieldId: string; readonly idempotencyKey: string; readonly status: ItemStatus; readonly detail: string | null; readonly after: AssocSnapshot | null }
export interface RollbackStep extends PlatformOperationKeyed { readonly seq: number; readonly fieldId: string; readonly operation: 'RESTORE_FIELD'; readonly requiresScope: string; readonly manualAlternative: string; readonly expectedEndState: 'ACTIVE'; readonly verifyBy: string }
export interface RollbackPlan { readonly schema: typeof ROLLBACK_SCHEMA; readonly basedOnPlanHash: string; readonly automated: false; readonly statement: string; readonly steps: readonly RollbackStep[]; readonly rollbackHash: string }
export interface ChangeRecord {
  readonly schema: typeof CHANGE_SCHEMA; readonly changeId: string; readonly state: ChangeState; readonly reason: string | null; readonly plan: PlanBody; readonly planHash: string;
  readonly proposer: ActorRef; readonly approver: ActorRef | null; readonly createdAtMs: number; readonly planExpiresAtMs: number; readonly approvedAtMs: number | null; readonly approvalExpiresAtMs: number | null;
  readonly leaseUntilMs: number | null; readonly resumeAfterMs: number | null; readonly dailyReserved: boolean; readonly items: readonly ItemRecord[]; readonly rollback: RollbackPlan | null;
  /** Set in the SAME write that records a terminal state and cleared once its final audit event is appended: while set, the outcome is recorded but the final audit event is missing (repaired by the next execute call). */
  readonly finalAuditPending?: ChangeState;
}

export type Refusal = { readonly ok: false; readonly code: string; readonly detail?: string; readonly licenceCode?: string; readonly retryAfterSec?: number };
export interface PlanView { readonly changeId: string; readonly state: ChangeState; readonly reason: string | null; readonly planHash: string; readonly capability: typeof WRITE_CAPABILITY_TRASH_FIELD; readonly blastRadius: { readonly objects: number; readonly capPerExecution: number; readonly capPerDay: number };
  readonly items: readonly { readonly seq: number; readonly fieldId: string; readonly name: string; readonly preState: 'ACTIVE'; readonly status: ItemStatus; readonly detail: string | null; readonly before: AssocSnapshot; readonly after: AssocSnapshot | null; readonly exposureChange: { readonly contexts: number | null; readonly projects: number | null; readonly screens: number | null } | null }[];
  readonly effects: typeof TRASH_EFFECTS; readonly effectsHash: string;
  readonly mode: 'DRY_RUN_DEFAULT'; readonly separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER'; readonly scopes: typeof SCOPES_REQUIRED; readonly disclosure: typeof WRITE_DISCLOSURE; readonly rollback: RollbackPlan;
  readonly proposer: string; readonly approver: string | null; readonly planExpiresAtMs: number; readonly approvalExpiresAtMs: number | null; readonly resumeAfterMs: number | null; readonly finalAuditPending?: ChangeState }
export type Ok<T> = { readonly ok: true } & T;
export type Result<T> = Ok<T> | Refusal;

export interface WorkflowDeps {
  readonly store: WriteChangeStore<ChangeRecord>; readonly port: FieldTrashWritePort; readonly audit: WriteAuditPort;
  readonly nowMs: () => number; readonly env: () => Readonly<Record<string, string | undefined>>;
  /** Installation-level administrator switch, read before EVERY port call of a batch. true = writes allowed. */
  readonly killSwitchAllows: () => Promise<boolean>;
}

/**
 * Effects of moving a custom field to the trash, as Atlassian documents them (read 2026-12-09) and what is NOT known. The operator must acknowledge this exact list (its hash) at proposal AND confirmation.
 * VERIFIED = stated by Atlassian documentation or the OpenAPI document; UNKNOWN = no documentation found, to be measured in the hosted proof. Trash must never be assumed harmless.
 * Sources (URLs in docs/enterprise/WRITE_CAPABILITY_TRASH_FIELD_R77.md section 3a): S1 Atlassian Jira Service Management Cloud admin guide 'Edit or delete a custom field'; S2 Atlassian Support 'Delete or restore a field';
 * S3 Jira Cloud OpenAPI v3 operations trashCustomField / deleteCustomField (scope lists, 400 text); S4 Atlassian Support KB on saved filters and deleted custom fields.
 */
export const TRASH_EFFECTS = platformWrites.trashField.effects;
export const EFFECTS_HASH: string = sha256Hex(canonicalJson(TRASH_EFFECTS));
const assocSnap = (a: FieldAssociations): AssocSnapshot => {
  const norm = (l: readonly string[] | null) => (l === null ? null : [...new Set(l.map(String))].sort());
  const c = norm(a.contextIds), p = norm(a.projectIds), sc = norm(a.screenIds); const cut = (l: string[] | null) => (l === null ? null : l.slice(0, MAX_ASSOCIATION_IDS));
  return { contextIds: cut(c), projectIds: cut(p), screenIds: cut(sc), truncated: [c, p, sc].some((l) => l !== null && l.length > MAX_ASSOCIATION_IDS), digest: sha256Hex(canonicalJson({ c, p, s: sc })).slice(0, 32) };
};
const FIELD_ID = /^customfield_[0-9]{1,10}$/;
const refuse = (code: string, extra: Partial<Refusal> = {}): Refusal => ({ ok: false, code, ...extra });
const idemKey = (planHash: string, fieldId: string): string => `ik_${sha256Hex(`ft-write:v1\n${planHash}\n${fieldId}\n${WRITE_CAPABILITY_TRASH_FIELD}`).slice(0, 32)}`;
export const changeIdOf = (scope: string, planHash: string): string => `wc_${sha256Hex(`ft-write-change:v1\n${scope}\n${planHash}`).slice(0, 32)}`;
export const planHashOf = (body: PlanBody): string => sha256Hex(canonicalJson(body));
const snapshotHashOf = (items: readonly PlanItem[]): string => sha256Hex(canonicalJson(items.map((i) => ({ fieldId: i.fieldId, nameDigest: i.nameDigest, preState: i.preState, assoc: i.associations.digest }))));
const nameDigestOf = (scope: string, raw: string): string => sha256Hex(`ft-write-name:v1:${scope}\n${raw}`).slice(0, 32);
/** Field names are configuration, but can carry a person's name or address: identifier-shaped text is replaced, the rest is bounded. */
const safeName = (raw: string): string => { const t = Array.from(String(raw ?? ''), (ch) => { const c = ch.charCodeAt(0); return c <= 0x1f || c === 0x7f ? ' ' : ch; }).join('').trim().slice(0, 120); return containsDirectIdentifier(t) ? '[REDACTED]' : t; };
const dayKeyOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const utc = (ms: number): string => new Date(ms).toISOString();
const clampPauseSec = (s: number | null): number => (s === null || !Number.isFinite(s) || s < 1 ? DEFAULT_PAUSE_SEC : Math.min(Math.floor(s), MAX_PAUSE_SEC));

export function rollbackPlanFor(planHash: string, trashed: readonly { seq: number; fieldId: string }[]): RollbackPlan {
  const steps: RollbackStep[] = [...trashed].sort((a, b) => b.seq - a.seq).map((r) => ({
    seq: r.seq, fieldId: r.fieldId, operation: 'RESTORE_FIELD' as const, ...platformWrites.trashField.restoreStep(r.fieldId), expectedEndState: 'ACTIVE' as const,
  }));
  const body = { schema: ROLLBACK_SCHEMA, basedOnPlanHash: planHash, automated: false as const, statement: platformWrites.trashField.rollbackStatement, steps };
  return { ...body, rollbackHash: sha256Hex(canonicalJson(body)) };
}

class Conflict extends Error { constructor() { super('CONCURRENT_MODIFICATION'); } }

/** Shared gate: flag, kill switch, attributed actor, administrator, then licence (read only after the administrator check). `flagRequired` false for reducing and read-only keys. */
async function gate(deps: WorkflowDeps, ctx: WriteContext, key: keyof typeof WRITE_TRASH_RESOLVER_LAPSE_CLASS, flagRequired: boolean): Promise<Refusal | null> {
  if (flagRequired) { if (!writeFlagEnabled(deps.env(), WRITE_FLAG_TRASH_FIELD)) return refuse('WRITE_DISABLED'); if (!(await deps.killSwitchAllows())) return refuse('KILL_SWITCH_OFF'); }
  if (!ctx || typeof ctx.tenantId !== 'string' || ctx.tenantId.length === 0 || !ctx.actor || ctx.actor.kind !== 'PSEUDONYM') return refuse('UNATTRIBUTED_ACTOR');
  if (ctx.administrator !== true) return refuse('NOT_ADMINISTRATOR');
  const cls: LicenceWorkClass = WRITE_TRASH_RESOLVER_LAPSE_CLASS[key];
  const d = licenceWorkDecision(ctx.entitlement, cls);
  if (!d.allowed) return refuse('LICENCE_DENIED', { licenceCode: d.code });
  return null;
}

async function audit(deps: WorkflowDeps, ctx: WriteContext, kind: string, outcome: AuditOutcome, changeId: string, operationSuffix: string, reasonCode: string | null, cls: 'MANDATORY' | 'BEST_EFFORT' = 'MANDATORY'): Promise<Refusal | null> {
  const input: AuditAppendInput = { tenantId: ctx.tenantId, class: cls, kind, outcome, subjectRef: changeId, operationId: `${changeId}:${kind}:${operationSuffix}`, attribution: ctx.actor, reasonCode, occurredAtUtc: utc(deps.nowMs()) };
  const bad = validateAuditInput(input); if (bad) return refuse('AUDIT_INVALID', { detail: bad });
  try { await deps.audit.append(input); return null; } catch { return cls === 'MANDATORY' ? refuse('AUDIT_UNAVAILABLE') : null; }
}
// A switched-off capability is invisible: nothing is audited for it. Every other refusal leaves a best-effort DENIED event.
const deniedAudit = async (deps: WorkflowDeps, ctx: WriteContext, kind: string, changeId: string, code: string): Promise<Refusal | null> => (code === 'WRITE_DISABLED' || code === 'KILL_SWITCH_OFF' ? null : audit(deps, ctx, kind, 'DENIED', changeId, `denied:${code}:${deps.nowMs()}`, code.slice(0, 64), 'BEST_EFFORT'));

const diffLen = (b: readonly string[] | null, a: readonly string[] | null): number | null => (b === null || a === null ? null : a.length - b.length);
const exposureOf = (b: AssocSnapshot, a: AssocSnapshot | null) => (a === null ? null : { contexts: diffLen(b.contextIds, a.contextIds), projects: diffLen(b.projectIds, a.projectIds), screens: diffLen(b.screenIds, a.screenIds) });
const viewOf = (r: ChangeRecord): PlanView => ({
  changeId: r.changeId, state: r.state, reason: r.reason, planHash: r.planHash, capability: WRITE_CAPABILITY_TRASH_FIELD, blastRadius: { objects: r.plan.items.length, capPerExecution: TRASH_MAX_ITEMS_PER_EXECUTION, capPerDay: TRASH_MAX_ITEMS_PER_DAY },
  items: r.plan.items.map((p, i) => ({ seq: p.seq, fieldId: p.fieldId, name: p.name, preState: p.preState, status: r.items[i].status, detail: r.items[i].detail, before: p.associations, after: r.items[i].after, exposureChange: exposureOf(p.associations, r.items[i].after) })),
  effects: TRASH_EFFECTS, effectsHash: EFFECTS_HASH, mode: 'DRY_RUN_DEFAULT', separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER', scopes: SCOPES_REQUIRED, disclosure: WRITE_DISCLOSURE,
  rollback: r.rollback ?? (r.state === 'PLANNED' || r.state === 'APPROVED' ? rollbackPlanFor(r.planHash, r.plan.items) : (rollbackIfAny(r) ?? rollbackPlanFor(r.planHash, []))), proposer: r.proposer.kind === 'PSEUDONYM' ? `actor:${r.proposer.ref.slice(0, 8)}` : 'actor:none',
  approver: r.approver ? (r.approver.kind === 'PSEUDONYM' ? `actor:${r.approver.ref.slice(0, 8)}` : 'actor:none') : null, planExpiresAtMs: r.planExpiresAtMs, approvalExpiresAtMs: r.approvalExpiresAtMs, resumeAfterMs: r.resumeAfterMs, ...(r.finalAuditPending ? { finalAuditPending: r.finalAuditPending } : {}),
});

const portRefusal = (o: Exclude<PortOutcome<unknown>, { status: 'OK' }>, what: string): Refusal =>
  o.status === 'RATE_LIMITED' ? refuse('RATE_LIMITED', { retryAfterSec: clampPauseSec(o.retryAfterSec), detail: what }) : o.status === 'FORBIDDEN' ? refuse(platformWrites.refusal.forbidden, { detail: what }) : o.status === 'NOT_FOUND' ? refuse('FIELD_NOT_FOUND', { detail: what }) : refuse(platformWrites.refusal.readFailed, { detail: what });

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function proposeTrash(deps: WorkflowDeps, ctx: WriteContext, input: { readonly fieldIds: readonly string[]; readonly acknowledgeEffects: string }): Promise<Result<{ readonly view: PlanView; readonly created: boolean }>> {
  const g = await gate(deps, ctx, 'ft_writeTrashFieldPropose_v1', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'WRITE_TRASH_FIELD_PROPOSE', 'wc_denied', g.code); return g; }
  const ids = input?.fieldIds;
  if (input?.acknowledgeEffects !== EFFECTS_HASH) return refuse('EFFECTS_NOT_ACKNOWLEDGED', { detail: EFFECTS_HASH });   // the operator must have seen the verified and the UNKNOWN effects
  if (!Array.isArray(ids) || ids.length === 0) return refuse('SELECTION_EMPTY');
  if (ids.length > TRASH_MAX_ITEMS_PER_EXECUTION) return refuse('BLAST_RADIUS_EXCEEDED', { detail: `${ids.length} objects exceed the cap of ${TRASH_MAX_ITEMS_PER_EXECUTION}; split the plan.` });
  if (ids.some((i) => typeof i !== 'string' || !FIELD_ID.test(i))) return refuse('FIELD_ID_INVALID');
  if (new Set(ids).size !== ids.length) return refuse('SELECTION_DUPLICATE');
  const scope = scopeDigestOf(ctx.tenantId); const items: PlanItem[] = [];
  for (const id of ids) {
    const r = await deps.port.readField(id);
    if (r.status !== 'OK') return portRefusal(r, id);
    if (r.value.state !== 'ACTIVE') return refuse(r.value.state === 'TRASHED' ? 'ALREADY_TRASHED' : 'FIELD_NOT_FOUND', { detail: id });
    const as = await deps.port.readAssociations(id); if (as.status !== 'OK') return portRefusal(as, id);   // pre-change state capture of the associations
    items.push({ seq: items.length + 1, fieldId: id, name: safeName(r.value.name), nameDigest: nameDigestOf(scope, r.value.name), preState: 'ACTIVE', associations: assocSnap(as.value) });
  }
  const body: PlanBody = { schema: CHANGE_SCHEMA, capability: WRITE_CAPABILITY_TRASH_FIELD, scope, proposer: ctx.actor.ref as string, snapshotHash: snapshotHashOf(items), effectsHash: EFFECTS_HASH, items };
  const planHash = planHashOf(body); const changeId = changeIdOf(scope, planHash); const now = deps.nowMs();
  const existing = await deps.store.get(scope, changeId); if (existing) return { ok: true, view: viewOf(existing.record), created: false };   // same plan, same proposer: idempotent
  const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_PROPOSED', 'ALLOWED', changeId, 'proposed', null); if (a) return a;
  const record: ChangeRecord = { schema: CHANGE_SCHEMA, changeId, state: 'PLANNED', reason: null, plan: body, planHash, proposer: ctx.actor, approver: null, createdAtMs: now, planExpiresAtMs: now + PLAN_TTL_MS, approvedAtMs: null, approvalExpiresAtMs: null, leaseUntilMs: null, resumeAfterMs: null, dailyReserved: false,
    items: items.map((i) => ({ seq: i.seq, fieldId: i.fieldId, idempotencyKey: idemKey(planHash, i.fieldId), status: 'PENDING' as const, detail: null, after: null })), rollback: null };
  if (!(await deps.store.create(scope, changeId, record))) { const again = await deps.store.get(scope, changeId); if (again) return { ok: true, view: viewOf(again.record), created: false }; return refuse('STORE_UNAVAILABLE'); }
  return { ok: true, view: viewOf(record), created: true };
}

async function load(deps: WorkflowDeps, ctx: WriteContext, changeId: string): Promise<StoredChange<ChangeRecord> | Refusal> {
  if (typeof changeId !== 'string' || !/^wc_[0-9a-f]{32}$/.test(changeId)) return refuse('CHANGE_ID_INVALID');
  const scope = scopeDigestOf(ctx.tenantId); const s = await deps.store.get(scope, changeId);
  if (!s || s.record.plan.scope !== scope || s.record.schema !== CHANGE_SCHEMA || s.record.plan?.capability !== WRITE_CAPABILITY_TRASH_FIELD) return refuse('CHANGE_NOT_FOUND');   // a record of another capability in the shared change family is indistinguishable from none   // another installation's record is indistinguishable from none
  return s;
}
const tampered = (r: ChangeRecord): boolean => planBindingBroken(r, planHashOf) || snapshotHashOf(r.plan.items) !== r.plan.snapshotHash || changeIdOf(r.plan.scope, r.planHash) !== r.changeId
  || r.items.length !== r.plan.items.length || r.items.some((it, i) => it.fieldId !== r.plan.items[i].fieldId || it.idempotencyKey !== idemKey(r.planHash, it.fieldId));

export async function approveTrash(deps: WorkflowDeps, ctx: WriteContext, input: { readonly changeId: string; readonly planHash: string }): Promise<Result<{ readonly view: PlanView }>> {
  const g = await gate(deps, ctx, 'ft_writeTrashFieldApprove_v1', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'WRITE_TRASH_FIELD_APPROVE', 'wc_denied', g.code); return g; }
  const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
  const cur = s; const r = cur.record;
  if (tampered(r)) return refuse('PLAN_TAMPERED');
  if (r.state === 'APPROVED') return refuse('ALREADY_APPROVED');                       // replayed approval
  if (r.state !== 'PLANNED') return refuse('NOT_APPROVABLE', { detail: r.state });
  if (input.planHash !== r.planHash) return refuse('PLAN_HASH_MISMATCH');
  const now = deps.nowMs(); if (now > r.planExpiresAtMs) return refuse('PLAN_EXPIRED');
  if (isSameActor(ctx.actor, r.proposer) || r.proposer.kind !== 'PSEUDONYM') return refuse('SELF_APPROVAL_PROHIBITED');
  const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_APPROVED', 'ALLOWED', r.changeId, 'approved', null); if (a) return a;
  const next: ChangeRecord = { ...r, state: 'APPROVED', approver: ctx.actor, approvedAtMs: now, approvalExpiresAtMs: now + APPROVAL_TTL_MS };
  const v = await deps.store.replace(r.plan.scope, r.changeId, next, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
  return { ok: true, view: viewOf(next) };
}

export async function cancelTrash(deps: WorkflowDeps, ctx: WriteContext, input: { readonly changeId: string }): Promise<Result<{ readonly view: PlanView }>> {
  const g = await gate(deps, ctx, 'ft_writeTrashFieldCancel_v1', false); if (g) return g;
  const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
  const r = s.record; if (r.state !== 'PLANNED' && r.state !== 'APPROVED' && r.state !== 'PAUSED') return refuse('NOT_CANCELLABLE', { detail: r.state });
  const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_CANCELLED', 'ALLOWED', r.changeId, 'cancelled', null); if (a) return a;
  const done = r.items.filter((i) => i.status === 'TRASHED_VERIFIED');
  const next: ChangeRecord = { ...r, state: 'CANCELLED', reason: 'CANCELLED_BY_ADMINISTRATOR', items: r.items.map((i) => (i.status === 'TRASHED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const })), rollback: done.length ? rollbackPlanFor(r.planHash, done) : null };
  const v = await deps.store.replace(r.plan.scope, r.changeId, next, s.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
  return { ok: true, view: viewOf(next) };
}

export async function getTrash(deps: WorkflowDeps, ctx: WriteContext, input: { readonly changeId: string }): Promise<Result<{ readonly view: PlanView }>> {
  const g = await gate(deps, ctx, 'ft_writeTrashFieldGet_v1', false); if (g) return g;
  const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
  return { ok: true, view: viewOf(s.record) };
}

export interface ExecuteInput { readonly changeId: string; readonly mode?: 'DRY_RUN' | 'EXECUTE'; readonly confirm?: { readonly effectsHash: string; readonly planHash: string; readonly actions: readonly string[]; readonly itemCount: number; readonly fieldIds: readonly string[] } }
export type ExecuteResult = { readonly mode: 'DRY_RUN'; readonly wouldTrash: readonly string[]; readonly view: PlanView } | { readonly mode: 'EXECUTE'; readonly replayed: boolean; readonly view: PlanView };

export async function executeTrash(deps: WorkflowDeps, ctx: WriteContext, input: ExecuteInput): Promise<Result<ExecuteResult>> {
  const g = await gate(deps, ctx, 'ft_writeTrashFieldExecute_v1', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTE', 'wc_denied', g.code); return g; }
  const s0 = await load(deps, ctx, input?.changeId); if ('ok' in s0) return s0;
  const mode = input.mode ?? 'DRY_RUN'; if (mode !== 'DRY_RUN' && mode !== 'EXECUTE') return refuse('MODE_INVALID');
  let cur = s0; let r = cur.record; const scope = r.plan.scope; const now0 = deps.nowMs();
  if (tampered(r)) return refuse('PLAN_TAMPERED');
  if (r.finalAuditPending !== undefined && mode === 'EXECUTE' && (r.state === 'COMPLETED' || r.state === 'PARTIAL' || r.state === 'FAILED')) {   // audit repair: the outcome is recorded but its final audit event is missing
    const ra = await audit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', r.state === 'COMPLETED' ? 'ALLOWED' : 'FAILED', r.changeId, `repair:${r.state}`, r.reason ? r.reason.slice(0, 64) : null);
    if (ra) return { ...ra, detail: 'FINAL_AUDIT_STILL_PENDING' };
    const { finalAuditPending: _cleared, ...clean } = r; void _cleared;
    if (await bestEffortReplace(deps.store, scope, r.changeId, clean as ChangeRecord, cur.version)) r = clean as ChangeRecord;
  }
  if (r.state === 'COMPLETED' || r.state === 'PARTIAL' || r.state === 'FAILED') return mode === 'EXECUTE' ? { ok: true, mode: 'EXECUTE', replayed: true, view: viewOf(r) } : { ok: true, mode: 'DRY_RUN', wouldTrash: [], view: viewOf(r) };   // idempotent replay: no port call
  if (TERMINAL_STATES.includes(r.state)) return refuse('NOT_EXECUTABLE', { detail: r.state });
  if (r.state === 'PLANNED') return refuse('NOT_APPROVED');
  if (!r.approver || r.approver.kind !== 'PSEUDONYM' || !isSameActor(ctx.actor, r.approver)) return refuse('EXECUTOR_NOT_APPROVER');
  if (isSameActor(ctx.actor, r.proposer)) return refuse('SELF_APPROVAL_PROHIBITED');
  if (r.approvalExpiresAtMs === null || now0 > r.approvalExpiresAtMs) { await expire(deps, ctx, cur); return refuse('APPROVAL_EXPIRED'); }
  if (r.state === 'EXECUTING' && r.leaseUntilMs !== null && now0 < r.leaseUntilMs) return refuse('ALREADY_EXECUTING');
  if (r.state === 'PAUSED' && r.resumeAfterMs !== null && now0 < r.resumeAfterMs) return refuse('RATE_LIMITED', { retryAfterSec: Math.ceil((r.resumeAfterMs - now0) / 1000) });
  const todo = r.items.filter((i) => i.status !== 'TRASHED_VERIFIED');
  if (todo.length === 0 && r.state !== 'EXECUTING') return refuse('NOTHING_TO_DO');   // an EXECUTING record whose items are all verified is finalised by this call (a previous final write was lost)

  // Drift check BEFORE any write: every remaining pre-image must still hold. An item whose outcome is unknown (a previous attempt may have applied) is reconciled by the read, never re-sent blindly.
  const reconciled = new Set<string>();
  for (const it of todo) {
    const p = r.plan.items[it.seq - 1]; const rd = await deps.port.readField(it.fieldId);
    if (rd.status !== 'OK') return portRefusal(rd, it.fieldId);
    if (rd.value.state === 'TRASHED' && (it.status === 'ATTEMPTING' || it.status === 'UNKNOWN_OUTCOME')) { reconciled.add(it.fieldId); continue; }
    // Execution-time revalidation: the field must still be ACTIVE, still carry the planned name, and still have the planned context/project/screen associations.
    let drift = rd.value.state !== 'ACTIVE' || nameDigestOf(scope, rd.value.name) !== p.nameDigest;
    if (!drift) { const as = await deps.port.readAssociations(it.fieldId); if (as.status !== 'OK') return portRefusal(as, it.fieldId); drift = assocSnap(as.value).digest !== p.associations.digest; }
    if (drift) {
      if (mode === 'EXECUTE') { const stale: ChangeRecord = { ...r, state: r.items.some((i) => i.status === 'TRASHED_VERIFIED') ? 'PARTIAL' : 'STALE', reason: 'STALE_SNAPSHOT', items: r.items.map((i) => (i.status === 'TRASHED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const, detail: i.fieldId === it.fieldId ? 'DRIFT' : null })), rollback: rollbackIfAny(r) };
        const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', 'FAILED', r.changeId, 'stale', 'STALE_SNAPSHOT'); if (a) return a; await deps.store.replace(scope, r.changeId, stale, cur.version); }
      return refuse('STALE_SNAPSHOT', { detail: it.fieldId });
    }
  }
  if (mode === 'DRY_RUN') {
    await audit(deps, ctx, 'WRITE_TRASH_FIELD_DRY_RUN', 'ALLOWED', r.changeId, `dry:${now0}`, null, 'BEST_EFFORT');
    return { ok: true, mode: 'DRY_RUN', wouldTrash: todo.filter((i) => !reconciled.has(i.fieldId)).map((i) => i.fieldId), view: viewOf(r) };
  }
  const c = input.confirm;
  if (!c) return refuse('CONFIRMATION_REQUIRED');
  if (c.effectsHash !== EFFECTS_HASH) return refuse('EFFECTS_NOT_ACKNOWLEDGED', { detail: EFFECTS_HASH });
  if (c.planHash !== r.planHash || c.itemCount !== r.plan.items.length || !Array.isArray(c.actions) || c.actions.length !== 1 || c.actions[0] !== WRITE_CAPABILITY_TRASH_FIELD) return refuse('CONFIRMATION_MISMATCH');
  if (!Array.isArray(c.fieldIds) || [...c.fieldIds].sort().join(',') !== r.plan.items.map((i) => i.fieldId).sort().join(',')) return refuse('CONFIRMATION_MISMATCH', { detail: 'fieldIds' });   // C3: the approver names every field being trashed

  // Claim (CAS) FIRST: a concurrent execute loses here and reserves nothing. Then the per-installation daily cap, then the mandatory audit; each failure releases the claim.
  const prior = r;
  const claimed: ChangeRecord = { ...r, state: 'EXECUTING', leaseUntilMs: now0 + EXECUTION_LEASE_MS, resumeAfterMs: null };
  let v = await deps.store.replace(scope, r.changeId, claimed, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
  cur = { record: claimed, version: v }; r = claimed;
  const release = async (): Promise<void> => { await deps.store.replace(scope, r.changeId, prior, cur.version); };
  if (!r.dailyReserved) {
    if (!(await deps.store.reserveDaily(scope, dayKeyOf(now0), todo.length, TRASH_MAX_ITEMS_PER_DAY))) { await release(); return refuse('DAILY_CAP_EXCEEDED'); }
    const withRes: ChangeRecord = { ...r, dailyReserved: true }; v = await deps.store.replace(scope, r.changeId, withRes, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION'); cur = { record: withRes, version: v }; r = withRes;
  }
  const a0 = await audit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTION_STARTED', 'ALLOWED', r.changeId, `start:${now0}`, null);
  if (a0) { await deps.store.replace(scope, r.changeId, { ...prior, dailyReserved: r.dailyReserved }, cur.version); return a0; }

  const persist = async (next: ChangeRecord): Promise<void> => { const nv = await deps.store.replace(scope, next.changeId, next, cur.version); if (nv === null) throw new Conflict(); cur = { record: next, version: nv }; r = next; };
  const setItem = (seq: number, status: ItemStatus, detail: string | null, after: AssocSnapshot | null = null): ChangeRecord => ({ ...r, leaseUntilMs: deps.nowMs() + EXECUTION_LEASE_MS, items: r.items.map((i) => (i.seq === seq ? { ...i, status, detail, after: after ?? i.after } : i)) });
  const finish = async (state: ChangeState, reason: string | null, resumeAfterMs: number | null = null): Promise<Result<ExecuteResult>> => {
    const done = r.items.filter((i) => i.status === 'TRASHED_VERIFIED');
    const terminal = state !== 'PAUSED';
    const items = state === 'PAUSED' ? r.items : r.items.map((i) => (i.status === 'PENDING' || i.status === 'ATTEMPTING' ? { ...i, status: 'NOT_ATTEMPTED' as const } : i));
    const fin: ChangeRecord = { ...r, state, reason, items, leaseUntilMs: null, resumeAfterMs, rollback: done.length ? rollbackPlanFor(r.planHash, done) : null };
    await persist(terminal ? { ...fin, finalAuditPending: state } : fin);
    const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', state === 'COMPLETED' ? 'ALLOWED' : state === 'PAUSED' ? 'INTERRUPTED' : 'FAILED', r.changeId, `end:${state}:${deps.nowMs()}`, reason ? reason.slice(0, 64) : null);
    if (a) return { ...a, detail: terminal ? 'OUTCOME_RECORDED_FINAL_AUDIT_MISSING' : a.detail };   // the outcome is recorded (see finalAuditPending); only its final audit event is missing
    if (terminal) { const { finalAuditPending: _cleared, ...clean } = r; void _cleared; if (await bestEffortReplace(deps.store, scope, r.changeId, clean as ChangeRecord, cur.version)) { cur = { record: clean as ChangeRecord, version: cur.version + 1 }; r = clean as ChangeRecord; } }
    return { ok: true, mode: 'EXECUTE', replayed: false, view: viewOf(fin) };
  };
  const stopWith = async (a: Refusal): Promise<Refusal> => {
    try { await finish(r.items.some((i) => i.status === 'TRASHED_VERIFIED') ? 'PARTIAL' : 'FAILED', 'AUDIT_UNAVAILABLE'); return a; }
    catch (e) { return { ...a, detail: `${a.detail ?? ''}${a.detail ? ';' : ''}FINAL_STATUS_WRITE_FAILED:${e instanceof Conflict ? 'CONCURRENT_MODIFICATION' : 'STORE_ERROR'}` }; }   // reported, never swallowed: the record keeps its lease and is reconciled by a read
  };
  try {
    for (const it of r.items) {
      if (it.status === 'TRASHED_VERIFIED') continue;
      if (reconciled.has(it.fieldId)) { await persist(setItem(it.seq, 'TRASHED_VERIFIED', 'RECONCILED_BY_READ')); const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_ITEM', 'ALLOWED', r.changeId, `item:${it.seq}`, 'RECONCILED_BY_READ'); if (a) return await stopWith(a); continue; }
      if (!writeFlagEnabled(deps.env(), WRITE_FLAG_TRASH_FIELD) || !(await deps.killSwitchAllows())) return await finish('STOPPED', 'KILL_SWITCH');
      await persist(setItem(it.seq, 'ATTEMPTING', null));                                  // key + intent are durable BEFORE the call
      const w = await deps.port.trashField(it.fieldId, it.idempotencyKey);
      if (w.status === 'RATE_LIMITED') { await persist(setItem(it.seq, 'PENDING', 'RATE_LIMITED')); return await finish('PAUSED', 'RATE_LIMITED', deps.nowMs() + clampPauseSec(w.retryAfterSec) * 1000); }   // a 429 pauses; it never loops
      let outcomeCode: string | null = null;
      if (w.status === 'OK') outcomeCode = 'WRITE_ACCEPTED';
      else if (w.status === 'ERROR') outcomeCode = 'AMBIGUOUS';
      else { await persist(setItem(it.seq, 'FAILED', w.status === 'FORBIDDEN' ? platformWrites.refusal.forbidden : platformWrites.refusal.rejected)); const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_ITEM', 'FAILED', r.changeId, `item:${it.seq}`, w.status === 'FORBIDDEN' ? platformWrites.refusal.forbidden : platformWrites.refusal.rejected); if (a) return await stopWith(a); return await finish(r.items.some((i) => i.status === 'TRASHED_VERIFIED') ? 'PARTIAL' : 'FAILED', w.status === 'FORBIDDEN' ? platformWrites.refusal.forbidden : platformWrites.refusal.rejected); }
      // Verification: a fresh read must show TRASHED. After an ambiguous failure the same read decides whether the write happened (never a blind retry).
      const chk = await deps.port.readField(it.fieldId);
      if (chk.status === 'OK' && chk.value.state === 'TRASHED') {
        await persist(setItem(it.seq, 'TRASHED_VERIFIED', outcomeCode === 'AMBIGUOUS' ? 'RECOVERED_AFTER_ERROR' : null));
        const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_ITEM', 'ALLOWED', r.changeId, `item:${it.seq}`, outcomeCode === 'AMBIGUOUS' ? 'RECOVERED_AFTER_ERROR' : 'VERIFIED'); if (a) return await stopWith(a);
        continue;
      }
      if (chk.status === 'OK' || outcomeCode === 'WRITE_ACCEPTED') {                      // read says still ACTIVE (or absent): the write is not proof
        const code = outcomeCode === 'WRITE_ACCEPTED' ? 'VERIFY_FAILED' : 'WRITE_ERROR';
        await persist(setItem(it.seq, 'FAILED', code)); const a = await audit(deps, ctx, 'WRITE_TRASH_FIELD_ITEM', 'FAILED', r.changeId, `item:${it.seq}`, code); if (a) return await stopWith(a);
        return await finish(r.items.some((i) => i.status === 'TRASHED_VERIFIED') ? 'PARTIAL' : 'FAILED', code);
      }
      await persist(setItem(it.seq, 'UNKNOWN_OUTCOME', 'OUTCOME_UNKNOWN'));   // the read failed too: resumable after a reconciling read
      return await finish('PAUSED', 'OUTCOME_UNKNOWN', deps.nowMs() + DEFAULT_PAUSE_SEC * 1000);
    }
    return await finish('COMPLETED', null);
  } catch (e) {
    if (e instanceof Conflict) return refuse('CONCURRENT_MODIFICATION', { detail: 'RECONCILE_BY_READ_IF_A_WRITE_WAS_ATTEMPTED' });
    // a store or port failure after the claim: the platform write may or may not have been applied. Never an exception, never a success: the record keeps its lease and the next call reconciles by a read.
    return refuse('NEEDS_RECONCILIATION', { detail: `RECORD_OR_PORT_ERROR:${errorClassOf(e)}` });
  }
}
const rollbackIfAny = (r: ChangeRecord): RollbackPlan | null => { const d = r.items.filter((i) => i.status === 'TRASHED_VERIFIED'); return d.length ? rollbackPlanFor(r.planHash, d) : null; };
async function expire(deps: WorkflowDeps, ctx: WriteContext, s: StoredChange<ChangeRecord>): Promise<void> {
  const r = s.record; await audit(deps, ctx, 'WRITE_TRASH_FIELD_EXECUTION_FINISHED', 'FAILED', r.changeId, 'expired', 'APPROVAL_EXPIRED');
  await deps.store.replace(r.plan.scope, r.changeId, { ...r, state: 'EXPIRED', reason: 'APPROVAL_EXPIRED', leaseUntilMs: null, rollback: rollbackIfAny(r), items: r.items.map((i) => (i.status === 'TRASHED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const })) }, s.version);
}
export type { FieldState };
