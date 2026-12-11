/**
 * Identity-erasure control state (R76 continuation B). Pure and platform-free: the shape, validation and transitions of the ONE control cell (family ERASURE_JOB) that holds, per installation,
 *  - at most one pending CONFIRMATION (a hash binding the single-use token to the administrator, an absolute expiry, the target KIND and, for a listed actor, an opaque SELECTOR),
 *  - at most one open JOB (resumable cursor, counters, short lease, and the pseudonym being erased until the job is closed),
 *  - the LAST completed job as a count-only tombstone (so a replayed confirmation is recognised without any identity).
 * The cell is written only by compare-and-set on its version, so two erasures cannot both win. NO account id, name or e-mail is ever stored; the pseudonym of the target is held ONLY inside an open job
 * (needed to resume) and the cell is rewritten without it the moment the job closes. Counts and codes only; nothing here reads storage.
 */
import { sha256Hex } from './canonical';
import { ACTOR_REF_PATTERN } from './actorRef';

export const ERASURE_STATE_VERSION = 1 as const;
export const CONFIRMATION_TTL_MS = 10 * 60_000;
export const STEP_LEASE_MS = 60_000;
export const MAX_VERIFY_ROUNDS = 3;
export const CONFIRM_WORD = 'ERASE';
export const TOKEN_RE = /^[0-9a-f]{32}$/;
export const SELECTOR_RE = /^sel_[0-9a-f]{16}$/;

/** Kinds an ADMINISTRATOR may request. */
export const TARGET_KINDS = ['SELF', 'LISTED', 'ALL'] as const;
/** CLOSED_ACCOUNT is opened only by the platform's personal-data report (default-off port, never an administrator input). */
export const JOB_TARGET_KINDS = [...TARGET_KINDS, 'CLOSED_ACCOUNT'] as const;
export type TargetKind = typeof TARGET_KINDS[number];
export type JobTargetKind = typeof JOB_TARGET_KINDS[number];
export type JobPhase = 'LEDGER' | 'RECORDS' | 'LINKS' | 'VERIFY';
export type JobOutcome = 'VERIFIED' | 'INCOMPLETE' | 'NOT_FULLY_ENUMERATED';

export interface PendingConfirmation { readonly bind: string; readonly expiresAtMs: number; readonly targetKind: TargetKind; readonly selector: string | null }
export interface JobCounters { ledgerCellsScrubbed: number; recordsUnattributed: number; linksRemoved: number; conflicts: number; steps: number }
export interface OpenJob {
  readonly jobId: string; readonly confirmationId: string; readonly targetKind: JobTargetKind;
  /** The pseudonym being erased (null = every pseudonym). Present ONLY while the job is open. */
  readonly targetRef: string | null;
  readonly phase: JobPhase; readonly kindIndex: number; readonly listCursor: string | null; readonly round: number;
  readonly startedAtMs: number; readonly leaseUntilMs: number; readonly counters: JobCounters;
}
export interface Tombstone { readonly confirmationId: string; readonly finishedAtMs: number; readonly outcome: JobOutcome; readonly counters: JobCounters }
export interface ErasureState { readonly v: typeof ERASURE_STATE_VERSION; readonly confirmation: PendingConfirmation | null; readonly job: OpenJob | null; readonly last: Tombstone | null }
export const EMPTY_ERASURE_STATE: ErasureState = Object.freeze({ v: ERASURE_STATE_VERSION, confirmation: null, job: null, last: null });
export const ZERO_COUNTERS: JobCounters = Object.freeze({ ledgerCellsScrubbed: 0, recordsUnattributed: 0, linksRemoved: 0, conflicts: 0, steps: 0 });

const isInt = (n: unknown, max = Number.MAX_SAFE_INTEGER): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
const hex = (v: unknown, n: number): v is string => typeof v === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(v);
const counters = (c: unknown): c is JobCounters => !!c && typeof c === 'object' && ['ledgerCellsScrubbed', 'recordsUnattributed', 'linksRemoved', 'conflicts', 'steps'].every((k) => isInt((c as Record<string, unknown>)[k]));

/** Parses a stored cell value. Anything malformed is `null` (the caller reports the state as UNREADABLE and refuses to start, never "empty"). */
export function parseErasureState(text: string): ErasureState | null {
  let o: any;
  try { o = JSON.parse(text); } catch {
    return null;   // AUDIT-ALLOW: not an error here, the caller reports the cell as ERASURE_STATE_UNREADABLE and refuses to start
  }
  if (!o || typeof o !== 'object' || o.v !== ERASURE_STATE_VERSION) return null;
  const c = o.confirmation, j = o.job, l = o.last;
  if (c !== null && !(c && hex(c.bind, 64) && isInt(c.expiresAtMs) && (TARGET_KINDS as readonly string[]).includes(c.targetKind) && (c.selector === null || SELECTOR_RE.test(c.selector)))) return null;
  if (j !== null && !(j && hex(j.jobId, 16) && hex(j.confirmationId, 64) && (JOB_TARGET_KINDS as readonly string[]).includes(j.targetKind) && (j.targetRef === null || ACTOR_REF_PATTERN.test(j.targetRef))
    && ['LEDGER', 'RECORDS', 'LINKS', 'VERIFY'].includes(j.phase) && isInt(j.kindIndex, 64) && (j.listCursor === null || typeof j.listCursor === 'string') && isInt(j.round, 100) && isInt(j.startedAtMs) && isInt(j.leaseUntilMs) && counters(j.counters))) return null;
  if (l !== null && !(l && hex(l.confirmationId, 64) && isInt(l.finishedAtMs) && ['VERIFIED', 'INCOMPLETE', 'NOT_FULLY_ENUMERATED'].includes(l.outcome) && counters(l.counters))) return null;
  return { v: ERASURE_STATE_VERSION, confirmation: c, job: j, last: l };
}
export const serializeErasureState = (s: ErasureState): string => JSON.stringify(s);

/** Binds the confirmation to the administrator without storing the account id: hash over the random secret AND the account id (the same construction as the evidence-deletion confirmation). */
export const bindHash = (token: string, adminId: string): string => sha256Hex(`ft-erase-binding:v1:${token}:${adminId}`);
/** Identifies a confirmation across replays WITHOUT identity: a hash of the token alone (the token is single-use and random). */
export const confirmationIdOf = (token: string): string => sha256Hex(`ft-erase-confirmation:v1:${token}`);
/** Opaque selector of a pseudonym for the actor list. It is derived from the pseudonym, never contains it, and is resolved ONLY server-side by re-scanning the population. */
export const selectorOf = (ref: string): string => `sel_${sha256Hex(`ft-erase-selector:v1:${ref}`).slice(0, 16)}`;
/** Stable display labels ("Actor 1", ...) in selector order; the label carries no identity. */
export function labelActors(refs: readonly string[]): Array<{ ref: string; selector: string; label: string }> {
  const rows = refs.map((ref) => ({ ref, selector: selectorOf(ref) })).sort((a, b) => (a.selector < b.selector ? -1 : a.selector > b.selector ? 1 : 0));
  return rows.map((r, i) => ({ ...r, label: `Actor ${i + 1}` }));
}

export const confirmationExpired = (c: PendingConfirmation, nowMs: number): boolean => nowMs >= c.expiresAtMs;
export const leaseHeld = (j: OpenJob, nowMs: number): boolean => nowMs < j.leaseUntilMs;
export function addCounters(a: JobCounters, b: Partial<JobCounters>): JobCounters {
  return { ledgerCellsScrubbed: a.ledgerCellsScrubbed + (b.ledgerCellsScrubbed ?? 0), recordsUnattributed: a.recordsUnattributed + (b.recordsUnattributed ?? 0), linksRemoved: a.linksRemoved + (b.linksRemoved ?? 0), conflicts: a.conflicts + (b.conflicts ?? 0), steps: a.steps + (b.steps ?? 0) };
}
/** The state after a job closes: the pseudonym is gone, only a count-only tombstone remains. */
export function closeJob(s: ErasureState, outcome: JobOutcome, nowMs: number): ErasureState {
  if (s.job === null) return s;
  return { v: ERASURE_STATE_VERSION, confirmation: null, job: null, last: { confirmationId: s.job.confirmationId, finishedAtMs: nowMs, outcome, counters: s.job.counters } };
}
