/**
 * Generic governed WRITE engine for capabilities C5..C9 (R77). PURE domain logic over injected ports (writePort.ts types): no I/O, no clock, no @forge import. Nothing in the shipped app calls this module.
 * Definition source: docs/enterprise/WRITE_CAPABILITIES_DESIGN_R77.md section 1 (rows C5..C9). Every capability here needs a Jira write scope that is NOT in manifest.yml, so each is
 * BLOCKED_BY_PERMISSION_DECISION: this engine plus a capability spec is the domain/planning layer only. There is NO Jira adapter, NO variant manifest, NO resolver, NO UI.
 *
 * Same flow as C2/C3 (restoreField.ts, trashField.ts), written ONCE here instead of once per capability:
 *   propose (administrator, live images, hash-bound plan)  ->  approve (a DIFFERENT administrator, bound to planHash)  ->  execute (the approver; DRY RUN by default; a real run needs the exact confirmation
 *   naming every target)  ->  per-item read-back verification  ->  audit at every step. Honest partial failure, 429 pauses, ambiguous outcomes are reconciled by a read (never a blind retry), kill switch is read before every write.
 * A capability spec supplies only what differs: input validation, the live-state read, the single write, the applied-predicate, the inverse description and the effects list.
 * Person data: images, targets and changes must not contain account ids or e-mail addresses (checked on every plan); a capability that would need them refuses them (privacy decision pending), it never stores them.
 */
import { planBindingBroken } from '../identitySeal';
import { canonicalJson, sha256Hex } from '../canonical';
import { platformWrites, type PlatformDisclosure, type PlatformInverseStep } from '../../../shared/writeAdapter';
import { containsDirectIdentifier, isSameActor, type ActorRef } from '../actorRef';
import { scopeDigestOf, validateAuditInput, type AuditAppendInput, type AuditOutcome } from '../auditEvent';
import { licenceWorkDecision, type LicenceWorkClass } from '../licenceFreshness';
import {
  APPROVAL_TTL_MS, DEFAULT_PAUSE_SEC, EXECUTION_LEASE_MS, MAX_PAUSE_SEC, PLAN_TTL_MS, writeFlagEnabled,
  type PortOutcome, type StoredChange, type WriteAuditPort, type WriteChangeStore, type WriteContext,
  bestEffortReplace, errorClassOf,
} from './writePort';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export const BLOCKED_BY_PERMISSION_DECISION = 'BLOCKED_BY_PERMISSION_DECISION' as const;

/** A normalised target: `ref` names the Jira object (configuration ids only), `change` is the exact non-person change. `label` is display text only: the plan records the LIVE name read from Jira (bounded, identifier-shaped text redacted), never the input's. */
export interface TargetItem { readonly ref: string; readonly change: Json; readonly label: string }
/** What a read of the live object returns. `image` is configuration only; person data must be reduced to counts by the adapter. */
export interface TargetImage { readonly exists: boolean; readonly label: string; readonly image: Json }
/** The described inverse of one change; the platform names its wire keys and texts (src/domain/platform/adapters/writes.ts). */
export type InverseStep = PlatformInverseStep;
export interface Effect { readonly code: string; readonly status: 'VERIFIED' | 'UNKNOWN'; readonly source: string | null; readonly text: string }
export type Normalised = { readonly ok: true; readonly items: readonly TargetItem[]; readonly context?: Json } | { readonly ok: false; readonly code: string; readonly detail?: string };

export const LAPSE_VERBS = ['Propose', 'Approve', 'Execute', 'Cancel', 'Get'] as const;
export type LapseVerb = typeof LAPSE_VERBS[number];
const LAPSE_BY_VERB: Readonly<Record<LapseVerb, LicenceWorkClass>> = Object.freeze({ Propose: 'NEW_PAID_WORK', Approve: 'CONTINUE_AUTHORISED_WORK', Execute: 'NEW_PAID_WORK', Cancel: 'FREE_FLOOR', Get: 'EVIDENCE_ACCESS' });
/** Lapse classes of the (not registered) resolver keys, same table as C2/C3: new paid work never runs in the stale window, reducing and reading always work. */
export const lapseTableFor = (keyStem: string): Readonly<Record<string, LicenceWorkClass>> => Object.freeze(Object.fromEntries(LAPSE_VERBS.map((v) => [`ft_write${keyStem}${v}_v1`, LAPSE_BY_VERB[v]])));

export interface CapabilitySpec<P> {
  readonly capability: string;            // e.g. PERMISSION_SCHEME
  readonly keyStem: string;               // e.g. PermissionScheme -> ft_writePermissionSchemePropose_v1
  readonly flag: string;                  // kill-switch environment variable, default OFF
  readonly auditPrefix: string;           // e.g. WRITE_PERMISSION_SCHEME
  readonly nounPlural: string;
  readonly risk: 'HIGH' | 'CRITICAL';
  readonly capPerExecution: number;
  readonly capPerDay: number;
  readonly effects: readonly Effect[];
  readonly scopes: { readonly status: typeof BLOCKED_BY_PERMISSION_DECISION; readonly write: readonly string[]; readonly read: readonly string[]; readonly rejectedClassic: readonly string[]; readonly note: string };
  readonly rollbackStatement: string;
  normalise(raw: unknown): Normalised;
  read(port: P, item: TargetItem): Promise<PortOutcome<TargetImage>>;
  /** Refusal code when the live state does not allow the planned change (checked at proposal), else null. */
  precondition(item: TargetItem, live: TargetImage): string | null;
  /** True when the live state already shows the planned change (verification, and reconciliation after an unknown outcome). */
  isApplied(item: TargetItem, live: TargetImage): boolean;
  apply(port: P, item: TargetItem, idempotencyKey: string): Promise<PortOutcome<null>>;
  /** The exact inverse as a described (never automatically executed) step, or null when FirstTry offers none. */
  inverse(item: TargetItem): InverseStep | null;
  /** Optional async verification of the plan context against external provenance (C9: the stored snapshot). Runs after normalisation and BEFORE any Jira read at proposal, and again before any drift read at execution
   *  (dry run included); a refusal stops the plan. Returns the context to record; at execution it must equal the recorded context exactly (CONTEXT_CHANGED otherwise). Absent = nothing to verify (C5-C8). */
  verifyContext?(port: P, tenantId: string, nowMs: number, context: Json, items: readonly TargetItem[]): Promise<{ readonly ok: true; readonly context: Json } | { readonly ok: false; readonly code: string; readonly detail?: string }>;
}

export type ChangeState = 'PLANNED' | 'APPROVED' | 'EXECUTING' | 'PAUSED' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'STOPPED' | 'STALE' | 'EXPIRED' | 'CANCELLED';
export const TERMINAL_STATES: readonly ChangeState[] = Object.freeze(['COMPLETED', 'PARTIAL', 'FAILED', 'STOPPED', 'STALE', 'EXPIRED', 'CANCELLED']);
export type ItemStatus = 'PENDING' | 'ATTEMPTING' | 'APPLIED_VERIFIED' | 'FAILED' | 'NOT_ATTEMPTED' | 'UNKNOWN_OUTCOME';
export interface PlanItem { readonly seq: number; readonly ref: string; readonly label: string; readonly labelDigest: string; readonly change: Json; readonly preDigest: string }
export interface PlanBody { readonly schema: string; readonly capability: string; readonly scope: string; readonly proposer: string; readonly snapshotHash: string; readonly effectsHash: string; readonly context: Json; readonly items: readonly PlanItem[] }
export interface ItemRecord { readonly seq: number; readonly ref: string; readonly idempotencyKey: string; readonly status: ItemStatus; readonly detail: string | null }
export interface RollbackPlan { readonly schema: string; readonly basedOnPlanHash: string; readonly automated: false; readonly statement: string; readonly steps: readonly (InverseStep & { readonly seq: number; readonly ref: string })[]; readonly notReversible: readonly number[]; readonly rollbackHash: string }
export interface ChangeRecord {
  readonly schema: string; readonly changeId: string; readonly state: ChangeState; readonly reason: string | null; readonly plan: PlanBody; readonly planHash: string;
  readonly proposer: ActorRef; readonly approver: ActorRef | null; readonly createdAtMs: number; readonly planExpiresAtMs: number; readonly approvedAtMs: number | null; readonly approvalExpiresAtMs: number | null;
  readonly leaseUntilMs: number | null; readonly resumeAfterMs: number | null; readonly dailyReserved: boolean; readonly items: readonly ItemRecord[]; readonly rollback: RollbackPlan | null;
  /** Set in the SAME write that records a terminal state and cleared once its final audit event is appended: while set, the outcome is recorded but the final audit event is missing (repaired by the next execute call). */
  readonly finalAuditPending?: ChangeState;
}
export type Refusal = { readonly ok: false; readonly code: string; readonly detail?: string; readonly licenceCode?: string; readonly retryAfterSec?: number };
export type Ok<T> = { readonly ok: true } & T;
export type Result<T> = Ok<T> | Refusal;
export interface PlanView {
  readonly changeId: string; readonly state: ChangeState; readonly reason: string | null; readonly planHash: string; readonly capability: string; readonly risk: 'HIGH' | 'CRITICAL';
  readonly blastRadius: { readonly objects: number; readonly capPerExecution: number; readonly capPerDay: number };
  readonly items: readonly { readonly seq: number; readonly ref: string; readonly label: string; readonly change: Json; readonly status: ItemStatus; readonly detail: string | null }[];
  readonly context: Json; readonly effects: readonly Effect[]; readonly effectsHash: string; readonly mode: 'DRY_RUN_DEFAULT'; readonly separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER';
  readonly scopes: CapabilitySpec<unknown>['scopes']; readonly disclosure: PlatformDisclosure; readonly rollback: RollbackPlan;
  readonly proposer: string; readonly approver: string | null; readonly planExpiresAtMs: number; readonly approvalExpiresAtMs: number | null; readonly resumeAfterMs: number | null;
}
export interface EngineDeps<P> {
  readonly store: WriteChangeStore<ChangeRecord>; readonly port: P; readonly audit: WriteAuditPort; readonly nowMs: () => number; readonly env: () => Readonly<Record<string, string | undefined>>;
  /** Installation-level administrator switch, read before EVERY port call of a batch. true = writes allowed. */
  readonly killSwitchAllows: () => Promise<boolean>;
}
export interface ProposeInput { readonly items: readonly unknown[]; readonly context?: unknown; readonly acknowledgeEffects: string }
export interface ExecuteInput { readonly changeId: string; readonly mode?: 'DRY_RUN' | 'EXECUTE'; readonly confirm?: { readonly effectsHash: string; readonly planHash: string; readonly actions: readonly string[]; readonly itemCount: number; readonly refs: readonly string[] } }
export type ExecuteResult = { readonly mode: 'DRY_RUN'; readonly wouldApply: readonly string[]; readonly view: PlanView } | { readonly mode: 'EXECUTE'; readonly replayed: boolean; readonly view: PlanView };

const MAX_LABEL = 120;
const REF = /^[A-Za-z0-9:_.\-/]{1,120}$/;
export const refuse = (code: string, extra: Partial<Refusal> = {}): Refusal => ({ ok: false, code, ...extra });
export const personDataIn = (v: unknown): boolean => containsDirectIdentifier(canonicalJson(v));
export const safeLabel = (raw: unknown): string => { const t = Array.from(String(raw ?? ''), (ch) => { const c = ch.charCodeAt(0); return c <= 0x1f || c === 0x7f ? ' ' : ch; }).join('').trim().slice(0, MAX_LABEL); return containsDirectIdentifier(t) ? '[REDACTED]' : t; };
const digestOf = (v: unknown): string => sha256Hex(canonicalJson(v)).slice(0, 32);
const labelDigestOf = (scope: string, raw: string): string => sha256Hex(`ft-write-label:v1:${scope}\n${raw}`).slice(0, 32);
const dayKeyOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const utc = (ms: number): string => new Date(ms).toISOString();
const clampPauseSec = (s: number | null): number => (s === null || !Number.isFinite(s) || s < 1 ? DEFAULT_PAUSE_SEC : Math.min(Math.floor(s), MAX_PAUSE_SEC));
class Conflict extends Error { constructor() { super('CONCURRENT_MODIFICATION'); } }

export function createGovernedEngine<P>(spec: CapabilitySpec<P>) {
  const CHANGE_SCHEMA = `ft.writeChange.${spec.capability}@1`; const ROLLBACK_SCHEMA = `ft.writeRollback.${spec.capability}@1`;
  const LAPSE = lapseTableFor(spec.keyStem); const lapseKey = (v: LapseVerb): string => `ft_write${spec.keyStem}${v}_v1`;
  const EFFECTS_HASH: string = sha256Hex(canonicalJson(spec.effects));
  const DISCLOSURE = Object.freeze({
    ...platformWrites.engineDisclosure,
    firstTryRecords: 'FirstTry records a tamper-evident audit event at proposal, approval, execution start, every item outcome and the end. Person references are per-installation pseudonyms; no account id, name or e-mail address is stored.',
    notABackup: spec.rollbackStatement,
  });
  const changeIdOf = (scope: string, planHash: string): string => `wc_${sha256Hex(`ft-write-change:v1\n${scope}\n${planHash}`).slice(0, 32)}`;
  const planHashOf = (b: PlanBody): string => sha256Hex(canonicalJson(b));
  const snapshotHashOf = (items: readonly PlanItem[]): string => sha256Hex(canonicalJson(items.map((i) => ({ ref: i.ref, change: i.change, labelDigest: i.labelDigest, pre: i.preDigest }))));
  const idemKey = (planHash: string, i: { ref: string; change: Json }): string => `ik_${sha256Hex(`ft-write:v1\n${planHash}\n${i.ref}\n${canonicalJson(i.change)}\n${spec.capability}`).slice(0, 32)}`;
  const itemOf = (p: PlanItem): TargetItem => ({ ref: p.ref, change: p.change, label: p.label });

  function rollbackPlanFor(planHash: string, done: readonly PlanItem[]): RollbackPlan {
    const steps: (InverseStep & { seq: number; ref: string })[] = []; const notReversible: number[] = [];
    for (const p of [...done].sort((a, b) => b.seq - a.seq)) { const inv = spec.inverse(itemOf(p)); if (inv) steps.push({ seq: p.seq, ref: p.ref, ...inv }); else notReversible.push(p.seq); }
    const body = { schema: ROLLBACK_SCHEMA, basedOnPlanHash: planHash, automated: false as const, statement: spec.rollbackStatement, steps, notReversible };
    return { ...body, rollbackHash: sha256Hex(canonicalJson(body)) };
  }
  const doneItems = (r: ChangeRecord): PlanItem[] => r.plan.items.filter((p) => r.items.some((i) => i.seq === p.seq && i.status === 'APPLIED_VERIFIED'));
  const rollbackIfAny = (r: ChangeRecord): RollbackPlan | null => { const d = doneItems(r); return d.length ? rollbackPlanFor(r.planHash, d) : null; };

  async function gate(deps: EngineDeps<P>, ctx: WriteContext, verb: LapseVerb, flagRequired: boolean): Promise<Refusal | null> {
    if (flagRequired) { if (!writeFlagEnabled(deps.env(), spec.flag)) return refuse('WRITE_DISABLED'); if (!(await deps.killSwitchAllows())) return refuse('KILL_SWITCH_OFF'); }
    if (!ctx || typeof ctx.tenantId !== 'string' || ctx.tenantId.length === 0 || !ctx.actor || ctx.actor.kind !== 'PSEUDONYM') return refuse('UNATTRIBUTED_ACTOR');
    if (ctx.administrator !== true) return refuse('NOT_ADMINISTRATOR');
    const d = licenceWorkDecision(ctx.entitlement, LAPSE[lapseKey(verb)]);
    if (!d.allowed) return refuse('LICENCE_DENIED', { licenceCode: d.code });
    return null;
  }
  async function audit(deps: EngineDeps<P>, ctx: WriteContext, verbKind: string, outcome: AuditOutcome, changeId: string, suffix: string, reasonCode: string | null, cls: 'MANDATORY' | 'BEST_EFFORT' = 'MANDATORY'): Promise<Refusal | null> {
    const kind = `${spec.auditPrefix}_${verbKind}`;
    const input: AuditAppendInput = { tenantId: ctx.tenantId, class: cls, kind, outcome, subjectRef: changeId, operationId: `${changeId}:${kind}:${suffix}`, attribution: ctx.actor, reasonCode, occurredAtUtc: utc(deps.nowMs()) };
    const bad = validateAuditInput(input); if (bad) return refuse('AUDIT_INVALID', { detail: bad });
    try { await deps.audit.append(input); return null; } catch { return cls === 'MANDATORY' ? refuse('AUDIT_UNAVAILABLE') : null; }
  }
  // A switched-off capability is invisible: nothing is audited for it. Every other refusal leaves a best-effort DENIED event.
  const deniedAudit = async (deps: EngineDeps<P>, ctx: WriteContext, verbKind: string, code: string): Promise<void> => { if (code !== 'WRITE_DISABLED' && code !== 'KILL_SWITCH_OFF') await audit(deps, ctx, verbKind, 'DENIED', 'wc_denied', `denied:${code}:${deps.nowMs()}`, code.slice(0, 64), 'BEST_EFFORT'); };
  const actorLabel = (a: ActorRef | null): string | null => (a === null ? null : a.kind === 'PSEUDONYM' ? `actor:${a.ref.slice(0, 8)}` : 'actor:none');

  const viewOf = (r: ChangeRecord): PlanView => ({
    changeId: r.changeId, state: r.state, reason: r.reason, planHash: r.planHash, capability: spec.capability, risk: spec.risk, blastRadius: { objects: r.plan.items.length, capPerExecution: spec.capPerExecution, capPerDay: spec.capPerDay },
    items: r.plan.items.map((p, i) => ({ seq: p.seq, ref: p.ref, label: p.label, change: p.change, status: r.items[i].status, detail: r.items[i].detail })), context: r.plan.context,
    effects: spec.effects, effectsHash: EFFECTS_HASH, mode: 'DRY_RUN_DEFAULT', separationOfDuties: 'APPROVER_MUST_DIFFER_FROM_PROPOSER', scopes: spec.scopes, disclosure: DISCLOSURE,
    rollback: r.rollback ?? (r.state === 'PLANNED' || r.state === 'APPROVED' ? rollbackPlanFor(r.planHash, r.plan.items) : (rollbackIfAny(r) ?? rollbackPlanFor(r.planHash, []))),
    proposer: actorLabel(r.proposer) ?? 'actor:none', approver: actorLabel(r.approver), planExpiresAtMs: r.planExpiresAtMs, approvalExpiresAtMs: r.approvalExpiresAtMs, resumeAfterMs: r.resumeAfterMs, ...(r.finalAuditPending ? { finalAuditPending: r.finalAuditPending } : {}),
  });
  const portRefusal = (o: Exclude<PortOutcome<unknown>, { status: 'OK' }>, what: string): Refusal =>
    o.status === 'RATE_LIMITED' ? refuse('RATE_LIMITED', { retryAfterSec: clampPauseSec(o.retryAfterSec), detail: what }) : o.status === 'FORBIDDEN' ? refuse(platformWrites.refusal.forbidden, { detail: what }) : o.status === 'NOT_FOUND' ? refuse('TARGET_NOT_FOUND', { detail: what }) : refuse(platformWrites.refusal.readFailed, { detail: what });
  const tampered = (r: ChangeRecord): boolean => planBindingBroken(r, planHashOf) || snapshotHashOf(r.plan.items) !== r.plan.snapshotHash || changeIdOf(r.plan.scope, r.planHash) !== r.changeId
    || r.items.length !== r.plan.items.length || r.items.some((it, i) => it.ref !== r.plan.items[i].ref || it.idempotencyKey !== idemKey(r.planHash, r.plan.items[i]));

  async function propose(deps: EngineDeps<P>, ctx: WriteContext, input: ProposeInput): Promise<Result<{ readonly view: PlanView; readonly created: boolean }>> {
    const g = await gate(deps, ctx, 'Propose', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'PROPOSE', g.code); return g; }
    if (input?.acknowledgeEffects !== EFFECTS_HASH) return refuse('EFFECTS_NOT_ACKNOWLEDGED', { detail: EFFECTS_HASH });   // the operator must have seen the verified and the UNKNOWN effects
    const raw = input?.items; if (!Array.isArray(raw) || raw.length === 0) return refuse('SELECTION_EMPTY');
    if (raw.length > spec.capPerExecution) return refuse('BLAST_RADIUS_EXCEEDED', { detail: `${raw.length} objects exceed the cap of ${spec.capPerExecution}; split the plan.` });
    const n = spec.normalise(input.context === undefined ? { items: raw } : { items: raw, context: input.context }); if ('code' in n) return refuse(n.code, n.detail ? { detail: n.detail } : {});
    const targets = n.items; const context: Json = n.context ?? null;
    if (targets.length === 0 || targets.length > spec.capPerExecution) return refuse('SELECTION_EMPTY');
    if (targets.some((t) => !REF.test(t.ref))) return refuse('TARGET_REF_INVALID');
    if (new Set(targets.map((t) => `${t.ref}\n${canonicalJson(t.change)}`)).size !== targets.length) return refuse('SELECTION_DUPLICATE');
    if (personDataIn({ targets, context })) return refuse('PERSON_DATA_REFUSED', { detail: 'plans carry configuration ids only' });
    let planContext: Json = context;
    if (spec.verifyContext) {                                                                      // fail closed: nothing is read from Jira and nothing is stored unless the context verifies
      const v = await spec.verifyContext(deps.port, ctx.tenantId, deps.nowMs(), context, targets); if ('code' in v) return refuse(v.code, v.detail ? { detail: v.detail } : {});
      if (personDataIn(v.context)) return refuse('PERSON_DATA_REFUSED', { detail: 'plans carry configuration ids only' });
      planContext = v.context;
    }
    const scope = scopeDigestOf(ctx.tenantId); const items: PlanItem[] = [];
    for (const t of targets) {
      const r = await spec.read(deps.port, t);
      if (r.status !== 'OK') return portRefusal(r, t.ref);
      if (!r.value.exists) return refuse('TARGET_NOT_FOUND', { detail: t.ref });
      if (personDataIn(r.value.image)) return refuse('PERSON_DATA_IN_IMAGE', { detail: t.ref });      // an adapter that leaks identifiers into an image is refused, never stored
      const pre = spec.precondition(t, r.value); if (pre) return refuse(pre, { detail: t.ref });
      items.push({ seq: items.length + 1, ref: t.ref, label: safeLabel(r.value.label), labelDigest: labelDigestOf(scope, r.value.label), change: t.change, preDigest: digestOf(r.value.image) });
    }
    const body: PlanBody = { schema: CHANGE_SCHEMA, capability: spec.capability, scope, proposer: ctx.actor.ref as string, snapshotHash: snapshotHashOf(items), effectsHash: EFFECTS_HASH, context: planContext, items };
    const planHash = planHashOf(body); const changeId = changeIdOf(scope, planHash); const now = deps.nowMs();
    const existing = await deps.store.get(scope, changeId); if (existing) return { ok: true, view: viewOf(existing.record), created: false };   // same plan, same proposer: idempotent
    const a = await audit(deps, ctx, 'PROPOSED', 'ALLOWED', changeId, 'proposed', null); if (a) return a;
    const record: ChangeRecord = { schema: CHANGE_SCHEMA, changeId, state: 'PLANNED', reason: null, plan: body, planHash, proposer: ctx.actor, approver: null, createdAtMs: now, planExpiresAtMs: now + PLAN_TTL_MS, approvedAtMs: null, approvalExpiresAtMs: null, leaseUntilMs: null, resumeAfterMs: null, dailyReserved: false,
      items: items.map((i) => ({ seq: i.seq, ref: i.ref, idempotencyKey: idemKey(planHash, i), status: 'PENDING' as const, detail: null })), rollback: null };
    if (!(await deps.store.create(scope, changeId, record))) { const again = await deps.store.get(scope, changeId); if (again) return { ok: true, view: viewOf(again.record), created: false }; return refuse('STORE_UNAVAILABLE'); }
    return { ok: true, view: viewOf(record), created: true };
  }

  async function load(deps: EngineDeps<P>, ctx: WriteContext, changeId: string): Promise<StoredChange<ChangeRecord> | Refusal> {
    if (typeof changeId !== 'string' || !/^wc_[0-9a-f]{32}$/.test(changeId)) return refuse('CHANGE_ID_INVALID');
    const scope = scopeDigestOf(ctx.tenantId); const s = await deps.store.get(scope, changeId);
    // another installation's record, or a record of another capability in the shared change family, is indistinguishable from none
    if (!s || s.record.plan?.scope !== scope || s.record.schema !== CHANGE_SCHEMA || s.record.plan?.capability !== spec.capability) return refuse('CHANGE_NOT_FOUND');
    return s;
  }

  async function approve(deps: EngineDeps<P>, ctx: WriteContext, input: { readonly changeId: string; readonly planHash: string }): Promise<Result<{ readonly view: PlanView }>> {
    const g = await gate(deps, ctx, 'Approve', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'APPROVE', g.code); return g; }
    const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
    const r = s.record;
    if (tampered(r)) return refuse('PLAN_TAMPERED');
    if (r.state === 'APPROVED') return refuse('ALREADY_APPROVED');                       // replayed approval
    if (r.state !== 'PLANNED') return refuse('NOT_APPROVABLE', { detail: r.state });
    if (input.planHash !== r.planHash) return refuse('PLAN_HASH_MISMATCH');
    const now = deps.nowMs(); if (now > r.planExpiresAtMs) return refuse('PLAN_EXPIRED');
    if (isSameActor(ctx.actor, r.proposer) || r.proposer.kind !== 'PSEUDONYM') return refuse('SELF_APPROVAL_PROHIBITED');
    const a = await audit(deps, ctx, 'APPROVED', 'ALLOWED', r.changeId, 'approved', null); if (a) return a;
    const next: ChangeRecord = { ...r, state: 'APPROVED', approver: ctx.actor, approvedAtMs: now, approvalExpiresAtMs: now + APPROVAL_TTL_MS };
    const v = await deps.store.replace(r.plan.scope, r.changeId, next, s.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
    return { ok: true, view: viewOf(next) };
  }

  async function cancel(deps: EngineDeps<P>, ctx: WriteContext, input: { readonly changeId: string }): Promise<Result<{ readonly view: PlanView }>> {
    const g = await gate(deps, ctx, 'Cancel', false); if (g) return g;
    const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
    const r = s.record; if (r.state !== 'PLANNED' && r.state !== 'APPROVED' && r.state !== 'PAUSED') return refuse('NOT_CANCELLABLE', { detail: r.state });
    const a = await audit(deps, ctx, 'CANCELLED', 'ALLOWED', r.changeId, 'cancelled', null); if (a) return a;
    const next: ChangeRecord = { ...r, state: 'CANCELLED', reason: 'CANCELLED_BY_ADMINISTRATOR', items: r.items.map((i) => (i.status === 'APPLIED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const })), rollback: rollbackIfAny(r) };
    const v = await deps.store.replace(r.plan.scope, r.changeId, next, s.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
    return { ok: true, view: viewOf(next) };
  }

  async function get(deps: EngineDeps<P>, ctx: WriteContext, input: { readonly changeId: string }): Promise<Result<{ readonly view: PlanView }>> {
    const g = await gate(deps, ctx, 'Get', false); if (g) return g;
    const s = await load(deps, ctx, input?.changeId); if ('ok' in s) return s;
    return { ok: true, view: viewOf(s.record) };
  }

  async function expire(deps: EngineDeps<P>, ctx: WriteContext, s: StoredChange<ChangeRecord>): Promise<void> {
    const r = s.record; await audit(deps, ctx, 'EXECUTION_FINISHED', 'FAILED', r.changeId, 'expired', 'APPROVAL_EXPIRED');
    await deps.store.replace(r.plan.scope, r.changeId, { ...r, state: 'EXPIRED', reason: 'APPROVAL_EXPIRED', leaseUntilMs: null, rollback: rollbackIfAny(r), items: r.items.map((i) => (i.status === 'APPLIED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const })) }, s.version);
  }

  async function execute(deps: EngineDeps<P>, ctx: WriteContext, input: ExecuteInput): Promise<Result<ExecuteResult>> {
    const g = await gate(deps, ctx, 'Execute', true); if (g) { if (ctx?.tenantId) await deniedAudit(deps, ctx, 'EXECUTE', g.code); return g; }
    const s0 = await load(deps, ctx, input?.changeId); if ('ok' in s0) return s0;
    const mode = input.mode ?? 'DRY_RUN'; if (mode !== 'DRY_RUN' && mode !== 'EXECUTE') return refuse('MODE_INVALID');
    let cur = s0; let r = cur.record; const scope = r.plan.scope; const now0 = deps.nowMs();
    if (tampered(r)) return refuse('PLAN_TAMPERED');
    if (r.finalAuditPending !== undefined && mode === 'EXECUTE' && (r.state === 'COMPLETED' || r.state === 'PARTIAL' || r.state === 'FAILED')) {   // audit repair: the outcome is recorded but its final audit event is missing
      const ra = await audit(deps, ctx, 'EXECUTION_FINISHED', r.state === 'COMPLETED' ? 'ALLOWED' : 'FAILED', r.changeId, `repair:${r.state}`, r.reason ? r.reason.slice(0, 64) : null);
      if (ra) return { ...ra, detail: 'FINAL_AUDIT_STILL_PENDING' };
      const { finalAuditPending: _cleared, ...clean } = r; void _cleared;
      if (await bestEffortReplace(deps.store, scope, r.changeId, clean as ChangeRecord, cur.version)) r = clean as ChangeRecord;
    }
    if (r.state === 'COMPLETED' || r.state === 'PARTIAL' || r.state === 'FAILED') return mode === 'EXECUTE' ? { ok: true, mode: 'EXECUTE', replayed: true, view: viewOf(r) } : { ok: true, mode: 'DRY_RUN', wouldApply: [], view: viewOf(r) };   // idempotent replay: no port call
    if (TERMINAL_STATES.includes(r.state)) return refuse('NOT_EXECUTABLE', { detail: r.state });
    if (r.state === 'PLANNED') return refuse('NOT_APPROVED');
    if (!r.approver || r.approver.kind !== 'PSEUDONYM' || !isSameActor(ctx.actor, r.approver)) return refuse('EXECUTOR_NOT_APPROVER');
    if (isSameActor(ctx.actor, r.proposer)) return refuse('SELF_APPROVAL_PROHIBITED');
    if (r.approvalExpiresAtMs === null || now0 > r.approvalExpiresAtMs) { await expire(deps, ctx, cur); return refuse('APPROVAL_EXPIRED'); }
    if (r.state === 'EXECUTING' && r.leaseUntilMs !== null && now0 < r.leaseUntilMs) return refuse('ALREADY_EXECUTING');
    if (r.state === 'PAUSED' && r.resumeAfterMs !== null && now0 < r.resumeAfterMs) return refuse('RATE_LIMITED', { retryAfterSec: Math.ceil((r.resumeAfterMs - now0) / 1000) });
    const todo = r.items.filter((i) => i.status !== 'APPLIED_VERIFIED');
    if (todo.length === 0 && r.state !== 'EXECUTING') return refuse('NOTHING_TO_DO');   // an EXECUTING record whose items are all verified is finalised by this call (a previous final write was lost)
    if (spec.verifyContext) {                                                                      // the snapshot is re-verified at execution: it may have expired, been deleted or replaced since approval
      const v = await spec.verifyContext(deps.port, ctx.tenantId, now0, r.plan.context, r.plan.items.map(itemOf));
      if ('code' in v) { await deniedAudit(deps, ctx, 'EXECUTE', v.code); return refuse(v.code, v.detail ? { detail: v.detail } : {}); }
      if (canonicalJson(v.context) !== canonicalJson(r.plan.context)) { await deniedAudit(deps, ctx, 'EXECUTE', 'CONTEXT_CHANGED'); return refuse('CONTEXT_CHANGED'); }
    }

    // Drift check BEFORE any write: every remaining pre-image must still hold. An item whose outcome is unknown (a previous attempt may have applied) is reconciled by the read, never re-sent blindly.
    const reconciled = new Set<number>();
    for (const it of todo) {
      const p = r.plan.items[it.seq - 1]; const rd = await spec.read(deps.port, itemOf(p));
      if (rd.status !== 'OK') return portRefusal(rd, it.ref);
      if (rd.value.exists && (it.status === 'ATTEMPTING' || it.status === 'UNKNOWN_OUTCOME') && spec.isApplied(itemOf(p), rd.value)) { reconciled.add(it.seq); continue; }
      const drift = !rd.value.exists || personDataIn(rd.value.image) || digestOf(rd.value.image) !== p.preDigest || labelDigestOf(scope, rd.value.label) !== p.labelDigest;   // the live name, configuration and associations must still be the planned ones
      if (drift) {
        if (mode === 'EXECUTE') {
          const stale: ChangeRecord = { ...r, state: r.items.some((i) => i.status === 'APPLIED_VERIFIED') ? 'PARTIAL' : 'STALE', reason: 'STALE_SNAPSHOT', items: r.items.map((i) => (i.status === 'APPLIED_VERIFIED' ? i : { ...i, status: 'NOT_ATTEMPTED' as const, detail: i.seq === it.seq ? 'DRIFT' : null })), rollback: rollbackIfAny(r) };
          const a = await audit(deps, ctx, 'EXECUTION_FINISHED', 'FAILED', r.changeId, 'stale', 'STALE_SNAPSHOT'); if (a) return a; await deps.store.replace(scope, r.changeId, stale, cur.version);
        }
        return refuse('STALE_SNAPSHOT', { detail: it.ref });
      }
    }
    if (mode === 'DRY_RUN') {
      await audit(deps, ctx, 'DRY_RUN', 'ALLOWED', r.changeId, `dry:${now0}`, null, 'BEST_EFFORT');
      return { ok: true, mode: 'DRY_RUN', wouldApply: todo.filter((i) => !reconciled.has(i.seq)).map((i) => i.ref), view: viewOf(r) };
    }
    const c = input.confirm;
    if (!c) return refuse('CONFIRMATION_REQUIRED');
    if (c.effectsHash !== EFFECTS_HASH) return refuse('EFFECTS_NOT_ACKNOWLEDGED', { detail: EFFECTS_HASH });
    if (c.planHash !== r.planHash || c.itemCount !== r.plan.items.length || !Array.isArray(c.actions) || c.actions.length !== 1 || c.actions[0] !== spec.capability) return refuse('CONFIRMATION_MISMATCH');
    if (!Array.isArray(c.refs) || [...c.refs].sort().join(',') !== r.plan.items.map((i) => i.ref).sort().join(',')) return refuse('CONFIRMATION_MISMATCH', { detail: 'refs' });   // the approver names every target being changed

    // Claim (CAS) FIRST: a concurrent execute loses here and reserves nothing. Then the per-installation daily cap, then the mandatory audit; each failure releases the claim.
    const prior = r;
    const claimed: ChangeRecord = { ...r, state: 'EXECUTING', leaseUntilMs: now0 + EXECUTION_LEASE_MS, resumeAfterMs: null };
    let v = await deps.store.replace(scope, r.changeId, claimed, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION');
    cur = { record: claimed, version: v }; r = claimed;
    const release = async (): Promise<void> => { await deps.store.replace(scope, r.changeId, prior, cur.version); };
    if (!r.dailyReserved) {
      if (!(await deps.store.reserveDaily(scope, dayKeyOf(now0), todo.length, spec.capPerDay))) { await release(); return refuse('DAILY_CAP_EXCEEDED'); }
      const withRes: ChangeRecord = { ...r, dailyReserved: true }; v = await deps.store.replace(scope, r.changeId, withRes, cur.version); if (v === null) return refuse('CONCURRENT_MODIFICATION'); cur = { record: withRes, version: v }; r = withRes;
    }
    const a0 = await audit(deps, ctx, 'EXECUTION_STARTED', 'ALLOWED', r.changeId, `start:${now0}`, null);
    if (a0) { await deps.store.replace(scope, r.changeId, { ...prior, dailyReserved: r.dailyReserved }, cur.version); return a0; }

    const persist = async (next: ChangeRecord): Promise<void> => { const nv = await deps.store.replace(scope, next.changeId, next, cur.version); if (nv === null) throw new Conflict(); cur = { record: next, version: nv }; r = next; };
    const setItem = (seq: number, status: ItemStatus, detail: string | null): ChangeRecord => ({ ...r, leaseUntilMs: deps.nowMs() + EXECUTION_LEASE_MS, items: r.items.map((i) => (i.seq === seq ? { ...i, status, detail } : i)) });
    const anyDone = (): boolean => r.items.some((i) => i.status === 'APPLIED_VERIFIED');
    const finish = async (state: ChangeState, reason: string | null, resumeAfterMs: number | null = null): Promise<Result<ExecuteResult>> => {
      const terminal = state !== 'PAUSED';
      const items = state === 'PAUSED' ? r.items : r.items.map((i) => (i.status === 'PENDING' || i.status === 'ATTEMPTING' ? { ...i, status: 'NOT_ATTEMPTED' as const } : i));
      const fin: ChangeRecord = { ...r, state, reason, items, leaseUntilMs: null, resumeAfterMs }; const withRb: ChangeRecord = { ...fin, rollback: rollbackIfAny(fin) };
      await persist(terminal ? { ...withRb, finalAuditPending: state } : withRb);
      const a = await audit(deps, ctx, 'EXECUTION_FINISHED', state === 'COMPLETED' ? 'ALLOWED' : state === 'PAUSED' ? 'INTERRUPTED' : 'FAILED', r.changeId, `end:${state}:${deps.nowMs()}`, reason ? reason.slice(0, 64) : null);
      if (a) return { ...a, detail: terminal ? 'OUTCOME_RECORDED_FINAL_AUDIT_MISSING' : a.detail };   // the outcome is recorded (see finalAuditPending); only its final audit event is missing
      if (terminal) { const { finalAuditPending: _cleared, ...clean } = r; void _cleared; if (await bestEffortReplace(deps.store, scope, r.changeId, clean as ChangeRecord, cur.version)) { cur = { record: clean as ChangeRecord, version: cur.version + 1 }; r = clean as ChangeRecord; } }
      return { ok: true, mode: 'EXECUTE', replayed: false, view: viewOf(withRb) };
    };
    // A mandatory audit failed mid-run: stop. The final status write is attempted; if it fails too, that is REPORTED in the refusal detail (never swallowed).
    const stopWith = async (a: Refusal): Promise<Refusal> => {
      try { await finish(anyDone() ? 'PARTIAL' : 'FAILED', 'AUDIT_UNAVAILABLE'); return a; }
      catch (e) { return { ...a, detail: `${a.detail ?? ''}${a.detail ? ';' : ''}FINAL_STATUS_WRITE_FAILED:${e instanceof Conflict ? 'CONCURRENT_MODIFICATION' : 'STORE_ERROR'}` }; }   // reported, never swallowed: the record keeps its lease and is reconciled by a read
    };
    const itemAudit = (seq: number, outcome: AuditOutcome, code: string): Promise<Refusal | null> => audit(deps, ctx, 'ITEM', outcome, r.changeId, `item:${seq}`, code);
    try {
      for (const it of r.items) {
        if (it.status === 'APPLIED_VERIFIED') continue;
        if (reconciled.has(it.seq)) { await persist(setItem(it.seq, 'APPLIED_VERIFIED', 'RECONCILED_BY_READ')); const a = await itemAudit(it.seq, 'ALLOWED', 'RECONCILED_BY_READ'); if (a) return await stopWith(a); continue; }
        if (!writeFlagEnabled(deps.env(), spec.flag) || !(await deps.killSwitchAllows())) return await finish('STOPPED', 'KILL_SWITCH');
        await persist(setItem(it.seq, 'ATTEMPTING', null));                                  // key + intent are durable BEFORE the call
        const target = itemOf(r.plan.items[it.seq - 1]);
        const w = await spec.apply(deps.port, target, it.idempotencyKey);
        if (w.status === 'RATE_LIMITED') { await persist(setItem(it.seq, 'PENDING', 'RATE_LIMITED')); return await finish('PAUSED', 'RATE_LIMITED', deps.nowMs() + clampPauseSec(w.retryAfterSec) * 1000); }   // a 429 pauses; it never loops
        let accepted = false;
        if (w.status === 'OK') accepted = true;
        else if (w.status !== 'ERROR') { const code = w.status === 'FORBIDDEN' ? platformWrites.refusal.forbidden : platformWrites.refusal.rejected; await persist(setItem(it.seq, 'FAILED', code)); const a = await itemAudit(it.seq, 'FAILED', code); if (a) return await stopWith(a); return await finish(anyDone() ? 'PARTIAL' : 'FAILED', code); }
        // Verification: a fresh read must show the change. After an ambiguous failure the same read decides whether the write happened (never a blind retry).
        const chk = await spec.read(deps.port, target);
        if (chk.status === 'OK' && chk.value.exists && spec.isApplied(target, chk.value)) {
          await persist(setItem(it.seq, 'APPLIED_VERIFIED', accepted ? null : 'RECOVERED_AFTER_ERROR'));
          const a = await itemAudit(it.seq, 'ALLOWED', accepted ? 'VERIFIED' : 'RECOVERED_AFTER_ERROR'); if (a) return await stopWith(a);
          continue;
        }
        if (chk.status === 'OK' || accepted) {                                               // read says not applied: the write is not proof
          const code = accepted ? 'VERIFY_FAILED' : 'WRITE_ERROR';
          await persist(setItem(it.seq, 'FAILED', code)); const a = await itemAudit(it.seq, 'FAILED', code); if (a) return await stopWith(a);
          return await finish(anyDone() ? 'PARTIAL' : 'FAILED', code);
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

  return Object.freeze({ spec, propose, approve, execute, cancel, get, effectsHash: EFFECTS_HASH, changeSchema: CHANGE_SCHEMA, lapseTable: LAPSE, disclosure: DISCLOSURE, changeIdOf, planHashOf });
}
export type GovernedEngine<P> = ReturnType<typeof createGovernedEngine<P>>;

/** Shared input guards for capability specs. */
export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const hasOnlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
