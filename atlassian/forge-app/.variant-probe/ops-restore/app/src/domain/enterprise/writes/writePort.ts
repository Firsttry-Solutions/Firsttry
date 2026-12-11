/**
 * Platform-neutral WRITE ports (R77, WRITE capability 2 "restore a trashed custom field"; docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_R77.md). PURE types and constants: no I/O, no clock, no @forge import.
 * Nothing in the shipped app implements `FieldRestoreWritePort`: the only Jira adapter lives in `variants/write-restore-field/` (outside `src/`, not part of the build, not reachable from any resolver), and the
 * scope it needs exists only in a separate manifest variant. The domain workflow (restoreField.ts) depends on these interfaces only, so a fake port proves every behaviour without any Jira call.
 */
import type { ActorRef } from '../actorRef';
import type { AuditAppendInput } from '../auditEvent';
import type { LicenceWorkClass } from '../licenceFreshness';

export const WRITE_CAPABILITY_RESTORE_FIELD = 'RESTORE_FIELD' as const;
/** Kill-switch flag (app environment variable). Absent or any value other than the exact string `true` is OFF. */
export const WRITE_FLAG_RESTORE_FIELD = 'ENTERPRISE_WRITE_RESTORE_FIELD' as const;
/** C3 (trash a custom field). Own kill-switch flag; default OFF. */
export const WRITE_CAPABILITY_TRASH_FIELD = 'TRASH_FIELD' as const;
export const WRITE_FLAG_TRASH_FIELD = 'ENTERPRISE_WRITE_TRASH_FIELD' as const;
export const writeFlagEnabled = (env: Readonly<Record<string, string | undefined>>, flag: string = WRITE_FLAG_RESTORE_FIELD): boolean => env[flag] === 'true';

/** Blast-radius bounds (documented in the design doc, section 3 rule 6: never a site-wide wildcard). */
export const MAX_ITEMS_PER_EXECUTION = 10;
export const MAX_ITEMS_PER_DAY = 50;
/** C3 is HIGH risk (field data becomes inaccessible): caps are lower than C2's. */
export const TRASH_MAX_ITEMS_PER_EXECUTION = 5;
export const TRASH_MAX_ITEMS_PER_DAY = 20;
export const PLAN_TTL_MS = 24 * 3_600_000;
export const APPROVAL_TTL_MS = 4 * 3_600_000;
export const EXECUTION_LEASE_MS = 120_000;
export const MAX_PAUSE_SEC = 300;
export const DEFAULT_PAUSE_SEC = 60;

/** Outcome of one port call; never throws for a Jira answer. The domain never sees headers, bodies or identifiers beyond the field id and the field name. */
export type PortOutcome<T> =
  | { readonly status: 'OK'; readonly value: T }
  | { readonly status: 'FORBIDDEN' }                                            // 401/403: the invoking person may not do this
  | { readonly status: 'NOT_FOUND' }                                            // 404 (or 400 "not in trash")
  | { readonly status: 'CONFLICT' }                                             // 409 / state changed under us
  | { readonly status: 'RATE_LIMITED'; readonly retryAfterSec: number | null }  // 429, capped by the caller
  | { readonly status: 'ERROR'; readonly transient: boolean; /** optional typed reason of a READ port (e.g. the snapshot payload code); never present on a write outcome */ readonly detail?: string };                  // 5xx / timeout / malformed: the write MAY have been applied

export interface FieldState { readonly state: 'TRASHED' | 'ACTIVE' | 'ABSENT'; readonly name: string }

/** Where a field is exposed (configuration ids only, never person data). `null` = the association could not be read (UNKNOWN), which is different from an empty list. Each list is capped by the adapter (MAX_ASSOCIATION_IDS). */
export const MAX_ASSOCIATION_IDS = 100;
export interface FieldAssociations { readonly contextIds: readonly string[] | null; readonly projectIds: readonly string[] | null; readonly screenIds: readonly string[] | null }

/** The one write capability of this slice. `readField` is a read (pre-image, drift check, verification); `restoreField` is the only write. */
export interface FieldRestoreWritePort {
  readField(fieldId: string): Promise<PortOutcome<FieldState>>;
  /** Read of the contexts, projects and screens the field is tied to (pre-change capture, execution-time revalidation, post-change exposure report). */
  readAssociations(fieldId: string): Promise<PortOutcome<FieldAssociations>>;
  restoreField(fieldId: string, idempotencyKey: string): Promise<PortOutcome<null>>;
}

/** Durable state of changes, per installation. CAS: `replace` succeeds only against the version last read and returns the new version (or null). */
export interface StoredChange<R> { readonly record: R; readonly version: number }
export interface WriteChangeStore<R> {
  get(scope: string, changeId: string): Promise<StoredChange<R> | null>;
  create(scope: string, changeId: string, record: R): Promise<boolean>;
  replace(scope: string, changeId: string, record: R, expectedVersion: number): Promise<number | null>;
  /** Atomically adds `n` to the day's counter if the total stays <= cap. */
  reserveDaily(scope: string, dayKey: string, n: number, cap: number): Promise<boolean>;
}
/** Privacy-safe error label: the Error class name only (identifier characters), never a message, stack, key or value. */
export const errorClassOf = (e: unknown): string => (e instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(e.name) ? e.name : 'UnknownError');
/** Bookkeeping write whose failure must not change a verified outcome (clearing `finalAuditPending`). Returns whether it was stored; the caller decides what a `false` means (the flag stays and the repair path remains available). */
export async function bestEffortReplace<R>(store: WriteChangeStore<R>, scope: string, changeId: string, record: R, expectedVersion: number): Promise<boolean> {
  try { return (await store.replace(scope, changeId, record, expectedVersion)) !== null; } catch { return false; }
}
/** Mandatory audit append (the real chain adapter would sit behind this); a throw means the action must not proceed. */
export interface WriteAuditPort { append(input: AuditAppendInput): Promise<void> }

/** Resolver keys of the capability (NOT registered in the shipped registry: at activation these rows move into KEY_LAPSE_CLASS and the registry in one reviewed change). */
export const WRITE_RESOLVER_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({
  ft_writeRestoreFieldPropose_v1: 'NEW_PAID_WORK',        // starts something new
  ft_writeRestoreFieldApprove_v1: 'CONTINUE_AUTHORISED_WORK',   // closing work already in flight (the stale window may finish an approval; a lapse may not)
  ft_writeRestoreFieldExecute_v1: 'NEW_PAID_WORK',        // a Jira write is NEW paid work even for an approved plan: never allowed in the stale window
  ft_writeRestoreFieldEnable_v1: 'NEW_PAID_WORK',         // switching the capability ON for the installation starts something new
  ft_writeRestoreFieldDisable_v1: 'FREE_FLOOR',           // the kill switch works in every licence state
  ft_writeRestoreFieldCancel_v1: 'FREE_FLOOR',            // reducing activity works in every licence state
  ft_writeRestoreFieldGet_v1: 'EVIDENCE_ACCESS',          // reads the stored record
});

/** C3 resolver keys (not registered: same status as C1; at activation these rows move into KEY_LAPSE_CLASS and the registry in one reviewed change). */
export const WRITE_TRASH_RESOLVER_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({
  ft_writeTrashFieldPropose_v1: 'NEW_PAID_WORK',
  ft_writeTrashFieldApprove_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_writeTrashFieldExecute_v1: 'NEW_PAID_WORK',
  ft_writeTrashFieldCancel_v1: 'FREE_FLOOR',
  ft_writeTrashFieldGet_v1: 'EVIDENCE_ACCESS',
});

export interface WriteContext {
  readonly tenantId: string;
  readonly actor: ActorRef;
  /** Result of the central administrator decision (the resolver layer decides; this module never decides who is an administrator). */
  readonly administrator: boolean;
  readonly entitlement: { readonly state: string; readonly reason: string };
}
