/**
 * Installation control record (one per installation; storage is already per installation, so there is NO tenant id in it): the control-plane facts that
 * span jobs and that must change atomically with a version compare-and-set.
 *
 *  - `active`: at most ONE non-terminal job per (installation, context kind) (SCALE 1.2.3). Claimed BEFORE the job record is created, released after the job
 *    reached a terminal state. A claim whose job record does not exist, or is terminal, is dangling and may be replaced (recovery of a crash between the two writes).
 *  - `exec`: the single collection execution slot (single collection lease): a scheduled and a manual job may exist together as queued or waiting but never both
 *    RUNNING. Same expiry/takeover/fencing idea as the job lease; the generation only grows.
 *  - `quota`: the installation's quota ledger and pause (shared by manual and scheduled collection; SCALE AC2/AC8): the hourly points, the global stop time
 *    and the current concurrency level.
 *  - `lastManualFullAtMs`: for the manual-full cooldown (SCALE 3.4 item 4).
 * All functions here are pure; the store applies a result with a compare-and-set on `version`.
 */
import { cloneJson, compileStrict, deepFreeze, fail, type Validation } from '../canonical';
import { utcHourKey } from './policy';
import { classifyStoredVersion, versionOf, VERSION_INVALID_ERROR } from './storedVersion';

export interface ExecSlot { readonly jobId: string; readonly holderId: string; readonly generation: number; readonly expiresAtMs: number }
export interface QuotaState {
  readonly windowKey: string;
  readonly pointsSpent: number;
  /** All requests stop until this time (global or tenant quota exhaustion). 0 = no stop. */
  readonly stopUntilMs: number;
  readonly concurrency: number;
  readonly lastStopReason: string | null;
  /** Test ceiling only: the UTC hour in which a near-limit signal or a quota/burst 429 was seen; for the rest of that hour the governor falls back to its baseline cap. Absent = none. */
  readonly nearLimitWindowKey?: string;
}
export interface InstallationControl {
  readonly schemaVersion: 1;
  readonly version: number;
  readonly active: { readonly ADMIN_INITIATED: string | null; readonly SCHEDULED_APP: string | null };
  readonly exec: ExecSlot | null;
  readonly execGeneration: number;
  readonly quota: QuotaState;
  readonly lastManualFullAtMs: number | null;
}

const MS = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const JOBID = { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }] };
const schema = {
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'version', 'active', 'exec', 'execGeneration', 'quota', 'lastManualFullAtMs'],
  properties: {
    schemaVersion: { const: 1 }, version: MS,
    active: { type: 'object', additionalProperties: false, required: ['ADMIN_INITIATED', 'SCHEDULED_APP'], properties: { ADMIN_INITIATED: JOBID, SCHEDULED_APP: JOBID } },
    exec: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['jobId', 'holderId', 'generation', 'expiresAtMs'], properties: { jobId: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }, holderId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' }, generation: { type: 'integer', minimum: 1 }, expiresAtMs: MS } }] },
    execGeneration: MS,
    quota: { type: 'object', additionalProperties: false, required: ['windowKey', 'pointsSpent', 'stopUntilMs', 'concurrency', 'lastStopReason'], properties: { windowKey: { type: 'string', maxLength: 16 }, pointsSpent: MS, stopUntilMs: MS, concurrency: { type: 'integer', minimum: 1, maximum: 64 }, lastStopReason: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[A-Za-z0-9_:-]{1,100}$' }] }, nearLimitWindowKey: { type: 'string', maxLength: 16 } } },
    lastManualFullAtMs: { anyOf: [{ type: 'null' }, MS] },
  },
};
const check = compileStrict(schema);

export const initialControl = (defaultConcurrency: number): InstallationControl => deepFreeze({
  schemaVersion: 1 as const, version: 0, active: { ADMIN_INITIATED: null, SCHEDULED_APP: null }, exec: null, execGeneration: 0,
  quota: { windowKey: '', pointsSpent: 0, stopUntilMs: 0, concurrency: defaultConcurrency, lastStopReason: null }, lastManualFullAtMs: null,
});

export function validateControl(input: unknown): Validation<InstallationControl> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('CONTROL_INVALID_SHAPE');
  if (classifyStoredVersion(versionOf(input)) === 'INVALID') return fail(VERSION_INVALID_ERROR);   // REL-24: a number that is present but not usable (no number at all is left to the schema check: damaged)
  const errors = check(input);
  if (errors.length > 0) return fail(...errors);
  const c = cloneJson(input) as InstallationControl;
  if (c.exec && c.exec.generation > c.execGeneration) return fail('EXEC_GENERATION_AHEAD');
  return { ok: true, value: deepFreeze(c) };
}

const bump = (c: InstallationControl, patch: Partial<InstallationControl>): InstallationControl => deepFreeze({ ...cloneJson(c), ...cloneJson(patch), version: c.version + 1 }) as InstallationControl;

export type ControlResult = { readonly ok: true; readonly control: InstallationControl; readonly reason?: undefined; readonly heldBy?: undefined } | { readonly ok: false; readonly reason: string; readonly heldBy?: string; readonly control?: undefined };

/** Claim the active slot of a context kind for a job. `dangling` says whether the current claimant is gone or terminal (the caller looked it up). */
export function claimActive(c: InstallationControl, kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', jobId: string, dangling: boolean): ControlResult {
  const cur = c.active[kind];
  if (cur === jobId) return { ok: true, control: c };
  if (cur !== null && !dangling) return { ok: false, reason: 'ACTIVE_JOB_EXISTS', heldBy: cur };
  return { ok: true, control: bump(c, { active: { ...c.active, [kind]: jobId } as InstallationControl['active'] }) };
}
export function releaseActive(c: InstallationControl, kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', jobId: string): ControlResult {
  if (c.active[kind] !== jobId) return { ok: true, control: c };
  return { ok: true, control: bump(c, { active: { ...c.active, [kind]: null } as InstallationControl['active'] }) };
}

/** Acquire the execution slot. A live slot of another job is HELD; an expired slot is taken over with a higher generation; the same job may re-acquire. */
export function acquireExec(c: InstallationControl, jobId: string, holderId: string, nowMs: number, leaseMs: number): ControlResult & { generation?: number } {
  const cur = c.exec;
  if (cur && cur.expiresAtMs >= nowMs && cur.jobId !== jobId) return { ok: false, reason: 'EXEC_SLOT_HELD', heldBy: cur.jobId };
  if (cur && cur.expiresAtMs >= nowMs && cur.jobId === jobId && cur.holderId !== holderId) return { ok: false, reason: 'EXEC_SLOT_HELD', heldBy: cur.jobId };
  const generation = c.execGeneration + 1;
  return { ok: true, control: bump(c, { exec: { jobId, holderId, generation, expiresAtMs: nowMs + leaseMs }, execGeneration: generation }), generation };
}
/** Release only while the slot still carries this holder's generation: a delayed release by a stale holder cannot free a successor's slot. */
export function releaseExec(c: InstallationControl, holderId: string, generation: number): ControlResult {
  if (!c.exec || c.exec.holderId !== holderId || c.exec.generation !== generation) return { ok: true, control: c };
  return { ok: true, control: bump(c, { exec: null }) };
}
/** Release several stale claims in ONE version step (the compare-and-set needs exactly version + 1). Each release applies only if it still matches. */
export function releaseStale(c: InstallationControl, r: { active: ReadonlyArray<{ kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; jobId: string }>; exec: { holderId: string; generation: number } | null }): ControlResult {
  let active = { ...c.active } as { ADMIN_INITIATED: string | null; SCHEDULED_APP: string | null };
  let changed = false;
  for (const a of r.active) if (active[a.kind] === a.jobId) { active = { ...active, [a.kind]: null }; changed = true; }
  let exec = c.exec;
  if (exec && r.exec && exec.holderId === r.exec.holderId && exec.generation === r.exec.generation) { exec = null; changed = true; }
  return changed ? { ok: true, control: bump(c, { active, exec }) } : { ok: true, control: c };
}
export function setQuota(c: InstallationControl, quota: QuotaState): ControlResult {
  return { ok: true, control: bump(c, { quota }) };
}
export function noteManualFull(c: InstallationControl, atMs: number): ControlResult {
  return { ok: true, control: bump(c, { lastManualFullAtMs: Math.max(c.lastManualFullAtMs ?? 0, atMs) }) };
}

/** The quota window a state belongs to, resetting the counter at the UTC hour boundary. */
export function quotaAt(q: QuotaState, nowMs: number): QuotaState {
  const key = utcHourKey(nowMs);
  return q.windowKey === key ? q : { ...q, windowKey: key, pointsSpent: 0 };
}
