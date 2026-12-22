/**
 * S1: authority-labelled collection contract (pure, no I/O, no @forge import).
 *
 * A label records WHICH PRINCIPAL a stored observation was collected under. It is EVIDENCE METADATA, never an authorisation grant: reading, exporting or aggregating a
 * privileged observation always needs its own server-side decision (`disclosureDecision` never returns allow because of a label alone).
 *
 * Labels are DERIVED from trusted server-side facts only: the job's stored `contextKind` (set at admission by the administrator start-job resolver or the scheduler) and
 * the dataset identity the planner fixes for that context. There is no input through which a caller can supply a label; a stored or received label is re-validated by
 * `parseAuthority` and anything malformed becomes LEGACY_UNKNOWN (fail closed). No identifier of a person is part of a label.
 */
import type { CoverageState } from '../../../resolvers/coverage';

/** How an observation was collected. Exhaustive; LEGACY_UNKNOWN is the only value that may be assigned to evidence lacking provenance. */
export const COLLECTION_AUTHORITIES = ['APP_SCHEDULED', 'APP_IN_ADMIN_RUN', 'ADMIN_INITIATED_USER', 'INVOKING_USER_UNVERIFIED', 'LEGACY_UNKNOWN'] as const;
export type CollectionAuthority = (typeof COLLECTION_AUTHORITIES)[number];
export type DatasetIdentity = 'asApp' | 'asUser';

/** Outcome of ONE collection attempt. HTTP success alone is never VERIFIED. */
export const COLLECTION_OUTCOMES = ['VERIFIED', 'PARTIAL', 'INACCESSIBLE', 'UNSUPPORTED', 'INDETERMINATE'] as const;
export type CollectionOutcome = (typeof COLLECTION_OUTCOMES)[number];
/** Typed exception classes (the infra layer maps real @forge/api classes by instanceof; a look-alike name never classifies). */
export type CollectionException = 'AUTH_REQUIRED' | 'PLATFORM_REJECTED' | 'NOT_ALLOWED' | 'NETWORK' | 'UNCLASSIFIED';

const isContext = (c: unknown): boolean => c === 'ADMIN_INITIATED' || c === 'SCHEDULED_APP';

/** Identity of a SEALED dataset by context and kind. Mirrors the planner (pinned by a test): administrator FULL deep datasets are read as the administrator; everything else as the app. */
export function identityOfSealedDataset(context: unknown, kind: unknown): DatasetIdentity | null {
  if (typeof context !== 'string' || !isContext(context) || typeof kind !== 'string') return null;
  if (context === 'ADMIN_INITIATED' && (kind === 'permissionSchemes' || kind === 'projectSchemeMapping' || kind === 'projectRoles')) return 'asUser';
  if (kind === 'accounts' || kind === 'projects' || kind === 'permissionSchemes' || kind === 'projectSchemeMapping' || kind === 'projectRoles' || kind === 'globalAdminGroups') return 'asApp';
  return null;
}

export interface AuthorityInput {
  /** The stored context of the run/job (never taken from a request payload). */
  readonly contextKind: unknown;
  readonly identity: unknown;
  /** True only when the administrator gate of the ADMIN_INITIATED path was passed for this job (server-set). Anything else is unverified. */
  readonly adminGateVerified?: unknown;
}
export function deriveAuthority(i: AuthorityInput): CollectionAuthority {
  if (!i || typeof i !== 'object') return 'LEGACY_UNKNOWN';
  const c = i.contextKind, id = i.identity;
  if (c === 'SCHEDULED_APP') return id === 'asApp' ? 'APP_SCHEDULED' : 'LEGACY_UNKNOWN';   // a scheduled run has no user: asUser is impossible, so it is not trusted
  if (c === 'ADMIN_INITIATED') {
    if (id === 'asApp') return 'APP_IN_ADMIN_RUN';
    if (id === 'asUser') return i.adminGateVerified === true ? 'ADMIN_INITIATED_USER' : 'INVOKING_USER_UNVERIFIED';
  }
  return 'LEGACY_UNKNOWN';
}

/** Re-validate a label read from storage or received from anywhere. Anything but an exact member of the enumeration is LEGACY_UNKNOWN. */
export function parseAuthority(v: unknown): CollectionAuthority {
  return typeof v === 'string' && (COLLECTION_AUTHORITIES as readonly string[]).includes(v) ? (v as CollectionAuthority) : 'LEGACY_UNKNOWN';
}

export const isKnownAuthority = (a: CollectionAuthority): boolean => a !== 'LEGACY_UNKNOWN' && a !== 'INVOKING_USER_UNVERIFIED';
export const isPrivilegedAuthority = (a: CollectionAuthority): boolean => a === 'APP_SCHEDULED' || a === 'APP_IN_ADMIN_RUN' || a === 'ADMIN_INITIATED_USER';

export interface OutcomeInput { readonly status?: number | null; readonly exception?: CollectionException | null; readonly paginationEnded?: boolean | null; readonly coverage?: CoverageState | null }
/** HTTP success is not completeness: VERIFIED needs a 2xx, an ended listing AND COMPLETE coverage. An authentication or permission refusal is INACCESSIBLE, never a denial of a permission. */
export function classifyOutcome(i: OutcomeInput): CollectionOutcome {
  if (!i || typeof i !== 'object') return 'INDETERMINATE';
  if (i.exception) return i.exception === 'AUTH_REQUIRED' || i.exception === 'PLATFORM_REJECTED' || i.exception === 'NOT_ALLOWED' ? 'INACCESSIBLE' : 'INDETERMINATE';
  const s = i.status;
  if (typeof s !== 'number' || !Number.isInteger(s)) return 'INDETERMINATE';
  if (s === 401 || s === 403) return 'INACCESSIBLE';
  if (s === 404 || s === 405 || s === 410 || s === 501) return 'UNSUPPORTED';
  if (s >= 200 && s < 300) {
    if (i.paginationEnded === true && i.coverage === 'COMPLETE') return 'VERIFIED';
    if (i.paginationEnded === true || i.coverage === 'PARTIAL' || i.coverage === 'COMPLETE') return 'PARTIAL';
    return 'INDETERMINATE';
  }
  return 'INDETERMINATE';   // 3xx, 412 (e.g. a missing experimental opt-in header), 429, 5xx and every other 4xx: never an assurance
}

export type PermissionAssertion = 'GRANTED' | 'DENIED' | 'NOT_EVALUABLE';
/** A denial can only come from a VERIFIED structured response in which the entry is absent. Missing, refused, unsupported or indeterminate evidence is NOT_EVALUABLE. */
export function permissionAssertion(outcome: CollectionOutcome, entryPresent: boolean | null): PermissionAssertion {
  if (entryPresent === null || (outcome !== 'VERIFIED' && outcome !== 'PARTIAL')) return 'NOT_EVALUABLE';
  if (entryPresent === true) return 'GRANTED';
  return outcome === 'VERIFIED' ? 'DENIED' : 'NOT_EVALUABLE';
}

/** Complete-access assurance needs a VERIFIED outcome AND a known authority. Partial, legacy, unverified-user or refused evidence never establishes it. */
export function completeAccessAssertion(authority: CollectionAuthority, outcome: CollectionOutcome): 'ESTABLISHED' | 'NOT_ESTABLISHED' {
  return outcome === 'VERIFIED' && isKnownAuthority(authority) ? 'ESTABLISHED' : 'NOT_ESTABLISHED';
}

export type DisclosureRefusal = 'TENANT_MISMATCH' | 'AUTHORITY_UNVERIFIED' | 'READER_NOT_VERIFIED_ADMIN';
export interface DisclosureInput {
  readonly authority: CollectionAuthority;
  /** Installation slot bound to the stored observation and the slot of the reading invocation (both server-derived). */
  readonly observationSlot: string | null | undefined;
  readonly readerSlot: string | null | undefined;
  /** The central authoriser's verdict for the READER (never a payload field). Only the literal `true` counts. */
  readonly readerIsVerifiedAdmin: unknown;
  readonly sensitivity: 'SENSITIVE' | 'AGGREGATE';
}
/**
 * Metadata is not a grant: a privileged observation is disclosed only to a verified administrator of the SAME installation. Unknown authority fails closed for SENSITIVE
 * disclosure and is labelled (qualified) for aggregates. The label never converts app authority into end-user access.
 */
export function disclosureDecision(i: DisclosureInput): { readonly allow: true; readonly qualified: boolean } | { readonly allow: false; readonly reason: DisclosureRefusal } {
  if (typeof i.observationSlot !== 'string' || i.observationSlot === '' || i.observationSlot !== i.readerSlot) return { allow: false, reason: 'TENANT_MISMATCH' };
  const known = isKnownAuthority(i.authority);
  if (i.sensitivity === 'SENSITIVE' && !known) return { allow: false, reason: 'AUTHORITY_UNVERIFIED' };
  if ((isPrivilegedAuthority(i.authority) || !known) && i.readerIsVerifiedAdmin !== true) return { allow: false, reason: 'READER_NOT_VERIFIED_ADMIN' };
  return { allow: true, qualified: !known };
}
