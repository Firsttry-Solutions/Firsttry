/**
 * Collection job record (SCALE 1.2 and 1.5): the single durable source of truth of one collection. Queue events and scheduled triggers are wake-ups only.
 *
 *  - jobId is DERIVED from (tenant slot, trigger kind, schedule slot or client request id, dataset plan): the same inputs always give the same id, so a
 *    duplicate scheduled invocation or a double click maps to the same record and a create-only write collides.
 *  - `seq` increases on EVERY transition; every write is conditional on it (compare-and-set).
 *  - The lease lives inside the record: lease holder, fencing generation and expiry are changed by the same conditional write as the state, so a stale holder
 *    can never write after a takeover. `leaseGeneration` only ever grows.
 *  - The record stores control data only: counters, cursors, hashes, codes. No evidence, no account identifiers, no project names.
 * Times are epoch milliseconds (integers up to 2^53: storage attributes must be float, not 32-bit integer).
 */
import { HEX64, byteLength, canonicalJson, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, sha256Hex, type Validation } from '../canonical';
import { JOB_STATES, TERMINAL_JOB_STATES, type JobStateName } from '../sharedContracts';
import type { CollectionContext } from '../evidenceRef';
import { validateCheckpoint, PROGRESS_KEYS, type Checkpoint, type ProgressKey } from './checkpoint';
import { COLLECTION_POLICY } from './policy';
import { classifyStoredVersion, versionOf, VERSION_INVALID_ERROR } from './storedVersion';
import { authorisationSchema, type QueuedAuthorisation } from './queuedAuthorisation';

export { JOB_STATES, TERMINAL_JOB_STATES };
export type { JobStateName };
export const JOB_SCHEMA_VERSION = 1 as const;
export const COLLECTION_KINDS = ['SHALLOW', 'FULL'] as const;
export type CollectionKind = typeof COLLECTION_KINDS[number];

export type JobTrigger =
  | { readonly kind: 'SCHEDULED'; readonly scheduleKey: string; readonly slotStartUtc: string }
  | { readonly kind: 'MANUAL'; readonly clientRequestId: string };

export interface JobLease { readonly holderId: string; readonly generation: number; readonly expiresAtMs: number }
export interface JobPlan { readonly datasets: readonly ProgressKey[]; readonly notAttempted: ReadonlyArray<{ readonly kind: ProgressKey; readonly reason: string }>; readonly planHash: string }

export const ABANDON_REASONS = ['KILL_SWITCH', 'DELETION', 'SUPERSEDED', 'EXPIRED', 'ADMINISTRATOR', 'LICENSE_LOST'] as const;
export type AbandonReason = typeof ABANDON_REASONS[number];
export const TERMINAL_REASON_CODES = ['COMPLETE', 'PARTIAL_COMMITTED', 'DEADLINE_EXCEEDED', 'ATTEMPTS_EXHAUSTED', 'MAX_WAITS_EXCEEDED', 'NOTHING_SEALED', 'INTEGRITY_FAILURE', 'NON_RETRYABLE_ERROR', ...ABANDON_REASONS] as const;

export interface JobRecord {
  readonly schemaVersion: typeof JOB_SCHEMA_VERSION;
  readonly jobId: string;
  readonly tenantSlot: string;
  readonly contextKind: CollectionContext;
  readonly collectionKind: CollectionKind;
  readonly trigger: JobTrigger;
  readonly plan: JobPlan;
  readonly state: JobStateName;
  readonly seq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly deadlineAtMs: number;
  readonly lease: JobLease | null;
  /** Highest fencing generation ever issued for this job. Never decreases; a takeover increments it. */
  readonly leaseGeneration: number;
  readonly takeovers: number;
  readonly attempts: number;
  readonly waits: number;
  readonly chainPushes: number;
  readonly resumeAfterMs: number | null;
  readonly lastProgressAtMs: number;
  /** Start of the refusals of OUR store in a row (the first refusal, the short one too). Absent when none is running: progress, a retry or any other wait clears it. The end of a job that cannot be saved counts from here, not from the last progress. */
  readonly storeRefusedSinceMs?: number;
  readonly lastErrorCode: string | null;
  readonly terminalReason: string | null;
  readonly lineageId: string;
  /** Points this job spent per UTC hour key (bounded to the last 6 hours). */
  readonly pointsByWindow: { readonly [hourKey: string]: number };
  readonly checkpoint: Checkpoint;
  /** Ids of the last commands applied (duplicate-command protection). */
  readonly appliedCommands: readonly string[];
  /** R76f: the durable scoped ORIGINAL authorisation of a premium scheduled job (queuedAuthorisation.ts). Absent on a job that predates it: such a job can only be recovered (committed), never continued. */
  readonly authorisation?: QueuedAuthorisation;
}

const CODE = '^[A-Z0-9_:]{1,100}$';
const ID = '^[A-Za-z0-9._:-]{1,128}$';
const triggerSchema = {
  anyOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'scheduleKey', 'slotStartUtc'], properties: { kind: { const: 'SCHEDULED' }, scheduleKey: { type: 'string', pattern: ID }, slotStartUtc: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$' } } },
    { type: 'object', additionalProperties: false, required: ['kind', 'clientRequestId'], properties: { kind: { const: 'MANUAL' }, clientRequestId: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' } } },
  ],
};
const MS = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const schema = {
  type: 'object', additionalProperties: false,
  required: ['schemaVersion', 'jobId', 'tenantSlot', 'contextKind', 'collectionKind', 'trigger', 'plan', 'state', 'seq', 'createdAtMs', 'updatedAtMs', 'deadlineAtMs', 'lease', 'leaseGeneration', 'takeovers', 'attempts', 'waits', 'chainPushes', 'resumeAfterMs', 'lastProgressAtMs', 'lastErrorCode', 'terminalReason', 'lineageId', 'pointsByWindow', 'checkpoint', 'appliedCommands'],
  properties: {
    schemaVersion: { const: JOB_SCHEMA_VERSION },
    jobId: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }, tenantSlot: { type: 'string', pattern: ID },
    contextKind: { enum: ['ADMIN_INITIATED', 'SCHEDULED_APP'] }, collectionKind: { enum: [...COLLECTION_KINDS] },
    trigger: triggerSchema,
    plan: { type: 'object', additionalProperties: false, required: ['datasets', 'notAttempted', 'planHash'], properties: {
      datasets: { type: 'array', maxItems: PROGRESS_KEYS.length, items: { enum: [...PROGRESS_KEYS] } },
      notAttempted: { type: 'array', maxItems: PROGRESS_KEYS.length, items: { type: 'object', additionalProperties: false, required: ['kind', 'reason'], properties: { kind: { enum: [...PROGRESS_KEYS] }, reason: { type: 'string', pattern: CODE } } } },
      planHash: { type: 'string', pattern: HEX64.source } } },
    state: { enum: [...JOB_STATES] }, seq: MS, createdAtMs: MS, updatedAtMs: MS, deadlineAtMs: MS,
    lease: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['holderId', 'generation', 'expiresAtMs'], properties: { holderId: { type: 'string', pattern: ID }, generation: { type: 'integer', minimum: 1 }, expiresAtMs: MS } }] },
    leaseGeneration: MS, takeovers: MS, attempts: MS, waits: MS, chainPushes: MS,
    resumeAfterMs: { anyOf: [{ type: 'null' }, MS] }, lastProgressAtMs: MS, storeRefusedSinceMs: MS,
    lastErrorCode: { anyOf: [{ type: 'null' }, { type: 'string', pattern: CODE }] }, terminalReason: { anyOf: [{ type: 'null' }, { type: 'string', pattern: CODE }] },
    lineageId: { type: 'string', pattern: ID },
    pointsByWindow: { type: 'object', maxProperties: 8, additionalProperties: { type: 'integer', minimum: 0 } },
    checkpoint: { type: 'object' },
    appliedCommands: { type: 'array', maxItems: COLLECTION_POLICY.appliedCommandRing, items: { type: 'string', pattern: '^[0-9a-f]{32}$' } },
    authorisation: authorisationSchema,
  },
};
const checkSchema = compileStrict(schema);

export const isTerminalState = (s: JobStateName): boolean => TERMINAL_JOB_STATES.includes(s);
export const isActiveState = (s: JobStateName): boolean => !isTerminalState(s);
export const contextOfTrigger = (t: JobTrigger): CollectionContext => (t.kind === 'SCHEDULED' ? 'SCHEDULED_APP' : 'ADMIN_INITIATED');

/** Validate a stored or received job record (shape, internal consistency, embedded checkpoint). Returns a frozen copy; never echoes the rejected value. */
export function validateJobRecord(input: unknown): Validation<JobRecord> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('JOB_INVALID_SHAPE');
  if (classifyStoredVersion(versionOf(input)) === 'INVALID') return fail(VERSION_INVALID_ERROR);   // REL-24: a number that is present but not usable (no number at all is left to the schema check: damaged)
  const errors = checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const j = cloneJson(input) as JobRecord;
  const bad: string[] = [];
  const cp = validateCheckpoint(j.checkpoint);
  if (!cp.ok) bad.push(...(cp.errors ?? []).map(e => `CHECKPOINT:${e}`));
  if (j.contextKind !== contextOfTrigger(j.trigger)) bad.push('CONTEXT_TRIGGER_MISMATCH');
  if (j.updatedAtMs < j.createdAtMs) bad.push('UPDATED_BEFORE_CREATED');
  if (j.deadlineAtMs <= j.createdAtMs) bad.push('DEADLINE_NOT_AFTER_CREATION');
  if (j.state === 'RUNNING' && j.lease === null) bad.push('RUNNING_WITHOUT_LEASE');
  if (j.state !== 'RUNNING' && j.lease !== null) bad.push('LEASE_ON_NON_RUNNING_JOB');
  if (j.lease && j.lease.generation !== j.leaseGeneration) bad.push('LEASE_GENERATION_MISMATCH');
  if (isTerminalState(j.state) && j.terminalReason === null) bad.push('TERMINAL_WITHOUT_REASON');
  if (!isTerminalState(j.state) && j.terminalReason !== null) bad.push('TERMINAL_REASON_ON_ACTIVE_JOB');
  if ((j.state === 'WAITING_QUOTA' || j.state === 'RETRYING') && j.resumeAfterMs === null) bad.push('WAITING_WITHOUT_RESUME_TIME');
  if (cp.ok && (cp.value.jobId !== j.jobId || cp.value.planHash !== j.plan.planHash)) bad.push('CHECKPOINT_FOR_OTHER_JOB_OR_PLAN');
  if (new Set(j.plan.datasets).size !== j.plan.datasets.length) bad.push('PLAN_DATASETS_DUPLICATE');
  if (j.jobId !== deriveJobId({ tenantSlot: j.tenantSlot, trigger: j.trigger, planHash: j.plan.planHash })) bad.push('JOB_ID_NOT_DERIVED');
  if (j.plan.planHash !== planHashOf({ contextKind: j.contextKind, collectionKind: j.collectionKind, datasets: j.plan.datasets, notAttempted: j.plan.notAttempted })) bad.push('PLAN_HASH_MISMATCH');
  if (bad.length > 0) return fail(...bad);
  if (byteLength(canonicalJson(j)) > COLLECTION_POLICY.maxJobRecordBytes) return fail('JOB_RECORD_TOO_LARGE');
  return { ok: true, value: deepFreeze(j) };
}

/** Hash of the dataset plan: part of the idempotency key, so a changed plan is a different job. */
export function planHashOf(p: { contextKind: CollectionContext; collectionKind: CollectionKind; datasets: readonly ProgressKey[]; notAttempted: ReadonlyArray<{ kind: ProgressKey; reason: string }> }): string {
  return contentHashOf({ v: 1, contextKind: p.contextKind, collectionKind: p.collectionKind, datasets: [...p.datasets].sort(), notAttempted: [...p.notAttempted].sort((a, b) => (a.kind < b.kind ? -1 : 1)) });
}

/**
 * Idempotency key of a job: sha256 over (tenant slot, trigger, plan hash). SCALE 1.5: scheduled = (scope, SCHEDULED, schedule key, slot start); manual =
 * (scope, ADMIN, client request id). The tenant slot is the OPAQUE per-installation label (a hash, never a cloud id read from a request).
 */
/** Non-throwing check of the job id inputs (the derivation throws on exactly these). */
export const jobIdInputValid = (i: { tenantSlot: string; trigger: JobTrigger; planHash: string }): boolean =>
  !!i && typeof i.tenantSlot === 'string' && new RegExp(ID).test(i.tenantSlot) && !!i.trigger && (i.trigger.kind === 'SCHEDULED' || i.trigger.kind === 'MANUAL') && HEX64.test(String(i.planHash));

export function deriveJobId(i: { tenantSlot: string; trigger: JobTrigger; planHash: string }): string {
  if (!jobIdInputValid(i)) throw new Error('JOB_ID_INPUT_INVALID');
  return sha256Hex(canonicalJson({ v: 1, tenantSlot: i.tenantSlot, trigger: i.trigger, planHash: i.planHash }));
}

export interface NewJobInput {
  tenantSlot: string; trigger: JobTrigger; collectionKind: CollectionKind; nowMs: number;
  plan: { datasets: readonly ProgressKey[]; notAttempted: ReadonlyArray<{ kind: ProgressKey; reason: string }> };
  /** Initial checkpoint is built by the caller from the plan so that the checkpoint module owns its shape. */
  checkpoint: (jobId: string, planHash: string) => Validation<Checkpoint>;
  lineageSeed?: string;
  /** Earliest start (scheduled jobs: hashed start jitter). */
  startAfterMs?: number;
  /** R76f: the original authorisation minted by the pump (scheduled premium jobs). */
  authorisation?: QueuedAuthorisation;
}

/** Create the QUEUED job record (seq 0). Pure: the record is only returned; the store persists it with a create-only write. */
export function createJobRecord(i: NewJobInput): Validation<JobRecord> {
  if (!i || !Number.isInteger(i.nowMs) || i.nowMs < 0) return fail('JOB_INPUT_INVALID');
  if (i.startAfterMs !== undefined && (!Number.isInteger(i.startAfterMs) || i.startAfterMs < i.nowMs)) return fail('START_AFTER_INVALID');
  if (!i.plan || !Array.isArray(i.plan.datasets) || i.plan.datasets.length === 0) return fail('PLAN_EMPTY');
  const contextKind = i.trigger && (i.trigger.kind === 'SCHEDULED' || i.trigger.kind === 'MANUAL') ? contextOfTrigger(i.trigger) : null;
  if (contextKind === null || !COLLECTION_KINDS.includes(i.collectionKind)) return fail('JOB_INPUT_INVALID');
  const planCore = { contextKind, collectionKind: i.collectionKind, datasets: [...i.plan.datasets].sort() as ProgressKey[], notAttempted: [...i.plan.notAttempted].sort((a, b) => (a.kind < b.kind ? -1 : 1)) };
  const planHash = planHashOf(planCore);
  if (!jobIdInputValid({ tenantSlot: i.tenantSlot, trigger: i.trigger, planHash })) return fail('JOB_INPUT_INVALID');
  const jobId = deriveJobId({ tenantSlot: i.tenantSlot, trigger: i.trigger, planHash });
  const cp = i.checkpoint(jobId, planHash);
  if (!cp.ok) return fail(...(cp.errors ?? ['CHECKPOINT_INVALID']));
  const maxAge = contextKind === 'SCHEDULED_APP' ? COLLECTION_POLICY.scheduledMaxAgeMs : i.collectionKind === 'FULL' ? COLLECTION_POLICY.fullNoProgressMs : COLLECTION_POLICY.manualMaxAgeMs;
  const record = {
    schemaVersion: JOB_SCHEMA_VERSION, jobId, tenantSlot: i.tenantSlot, contextKind, collectionKind: i.collectionKind, trigger: i.trigger,
    plan: { datasets: planCore.datasets, notAttempted: planCore.notAttempted, planHash },
    state: 'QUEUED' as JobStateName, seq: 0, createdAtMs: i.nowMs, updatedAtMs: i.nowMs, deadlineAtMs: i.nowMs + maxAge, lease: null, leaseGeneration: 0, takeovers: 0,
    attempts: 0, waits: 0, chainPushes: 0, resumeAfterMs: i.startAfterMs === undefined ? null : i.startAfterMs, lastProgressAtMs: i.nowMs, lastErrorCode: null, terminalReason: null,
    lineageId: `l_${sha256Hex(`${jobId}|${i.lineageSeed ?? 'root'}`).slice(0, 32)}`, pointsByWindow: {}, checkpoint: cp.value, appliedCommands: [],
    ...(i.authorisation ? { authorisation: i.authorisation } : {}),
  };
  return validateJobRecord(record);
}

/** A job that has sealed at least one dataset (its sealed chunks are worth committing as a PARTIAL run). */
export const sealedCount = (j: JobRecord): number => Object.values(j.checkpoint.datasets).filter(p => p.status === 'SEALED').length;
