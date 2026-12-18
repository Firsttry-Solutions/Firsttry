/**
 * Role assignments (R67): the stored, server-side source of DELEGATED authority. A person who is not a Jira administrator can review, approve, manage exceptions, manage
 * remediation or audit ONLY while an administrator-granted assignment for that slot is active; the central authoriser reads the ledger at issue time (no cache), so a
 * revocation or an expiry takes effect on the very next invocation. Pure: no I/O, no ambient clock, no module-level state.
 *
 *  - ONE ledger per installation (the storage is per installation): a bounded list of assignments; a grant and a revoke are new states of the SAME ledger, written
 *    with a compare-and-set on `version` by the store (concurrency-safe), and nothing is ever deleted (a revoked or expired assignment stays as history).
 *  - Every assignment has an EXPIRY (default and maximum: the review interval, 90 days). Renewal is a NEW assignment after the old one ended or an explicit re-grant after revoke;
 *    there is no silent extension. An expired assignment grants nothing (stale authority).
 *  - Mutation idempotency: a grant and a revoke carry a requestId; the same requestId with the same content is a REPLAY (nothing changes), with different content it is refused.
 *  - Segregation: one actor cannot hold two INCOMPATIBLE slots (REVIEWER+APPROVER, EXCEPTION_MANAGER+APPROVER, REMEDIATION_MANAGER+APPROVER). The grant is refused unless the explicit
 *    single-administrator opt-in is on; and at issue time an actor who holds an incompatible pair (stored before a policy change, or opt-in switched off) is voided: no slot is
 *    returned (fail closed).
 *  - Only business-operational data: an opaque actor pseudonym, a slot, instants, the pseudonym of the granting administrator and the request ids.
 */
import { DELEGATED_CAPABILITY_ROLE, type AuthRoleSlot } from './sharedContracts';
import { parseActorRef, type ActorRef } from './actorRef';
import { checkRoleSlotSeparation, DEFAULT_SOD_CONFIG, POLICY_DEFAULTS, type SodConfig } from './policyDefaults';

const DAY_MS = 86_400_000;
export const ASSIGNABLE_SLOTS: readonly AuthRoleSlot[] = Object.freeze([...new Set(Object.values(DELEGATED_CAPABILITY_ROLE) as AuthRoleSlot[])].sort());
export const ROLE_ASSIGNMENT_MAX_DAYS = POLICY_DEFAULTS.review.intervalDays;     // 90
export const ROLE_LEDGER_MAX_ENTRIES = 300;                                    // bounded: a full ledger refuses a further grant (revoked entries are history; the cap is a stated limit)
const REQ = /^[A-Za-z0-9._:-]{8,128}$/;
const ACTOR = /^ap1_[0-9a-f]{16}$/;

export interface RoleAssignmentEntry {
  readonly assignmentId: string;           // `ra_<n>` (position in the ledger)
  readonly actor: string;                  // ap1_ pseudonym of the assignee
  readonly slot: AuthRoleSlot;
  readonly grantedAtMs: number;
  readonly expiresAtMs: number;
  readonly grantedBy: string;              // ap1_ pseudonym of the administrator
  readonly grantRequestId: string;
  readonly revokedAtMs: number | null;
  readonly revokedBy: string | null;
  readonly revokeRequestId: string | null;
}
export interface RoleLedger { readonly version: number; readonly entries: readonly RoleAssignmentEntry[] }
export const EMPTY_ROLE_LEDGER: RoleLedger = Object.freeze({ version: 0, entries: Object.freeze([]) as readonly RoleAssignmentEntry[] });

export function validateRoleLedger(v: unknown): { ok: true; value: RoleLedger } | { ok: false; errors: string[] } {
  const bad = (e: string) => ({ ok: false as const, errors: [e] });
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('LEDGER_NOT_AN_OBJECT');
  const o = v as { version?: unknown; entries?: unknown };
  if (Object.keys(o).sort().join(',') !== 'entries,version') return bad('LEDGER_FIELDS_INVALID');
  if (!Number.isInteger(o.version) || (o.version as number) < 0) return bad('LEDGER_VERSION_INVALID');
  if (!Array.isArray(o.entries) || o.entries.length > ROLE_LEDGER_MAX_ENTRIES) return bad('LEDGER_ENTRIES_INVALID');
  const seen = new Set<string>();
  for (const e of o.entries as Array<Record<string, unknown>>) {
    if (!e || typeof e !== 'object') return bad('ENTRY_NOT_AN_OBJECT');
    if (Object.keys(e).sort().join(',') !== 'actor,assignmentId,expiresAtMs,grantRequestId,grantedAtMs,grantedBy,revokeRequestId,revokedAtMs,revokedBy,slot') return bad('ENTRY_FIELDS_INVALID');
    if (typeof e.assignmentId !== 'string' || seen.has(e.assignmentId)) return bad('ENTRY_ID_INVALID'); seen.add(e.assignmentId);
    if (typeof e.actor !== 'string' || !ACTOR.test(e.actor) || typeof e.grantedBy !== 'string' || !ACTOR.test(e.grantedBy)) return bad('ENTRY_ACTOR_INVALID');
    if (!(ASSIGNABLE_SLOTS as readonly string[]).includes(e.slot as string)) return bad('ENTRY_SLOT_INVALID');
    if (!Number.isInteger(e.grantedAtMs) || !Number.isInteger(e.expiresAtMs) || (e.expiresAtMs as number) <= (e.grantedAtMs as number) || (e.expiresAtMs as number) - (e.grantedAtMs as number) > ROLE_ASSIGNMENT_MAX_DAYS * DAY_MS) return bad('ENTRY_WINDOW_INVALID');
    if (typeof e.grantRequestId !== 'string' || !REQ.test(e.grantRequestId)) return bad('ENTRY_REQUEST_INVALID');
    const revoked = e.revokedAtMs !== null;
    if (revoked ? !(Number.isInteger(e.revokedAtMs) && typeof e.revokedBy === 'string' && ACTOR.test(e.revokedBy) && typeof e.revokeRequestId === 'string' && REQ.test(e.revokeRequestId)) : !(e.revokedBy === null && e.revokeRequestId === null)) return bad('ENTRY_REVOCATION_INVALID');
  }
  return { ok: true, value: v as RoleLedger };
}

export type RolePlan = { status: 'PLANNED'; ledger: RoleLedger; entry: RoleAssignmentEntry } | { status: 'REPLAY'; entry: RoleAssignmentEntry } | { status: 'REFUSED'; code: string };
const refuse = (code: string): RolePlan => ({ status: 'REFUSED', code });
const actorOf = (a: ActorRef): string | null => { const p = parseActorRef(a); return p.ok && p.value.kind === 'PSEUDONYM' ? (p.value.ref as string) : null; };

const live = (e: RoleAssignmentEntry, nowMs: number): boolean => e.revokedAtMs === null && e.grantedAtMs <= nowMs && nowMs < e.expiresAtMs;

export interface GrantRequest { readonly requestId: string; readonly actor: ActorRef; readonly slot: unknown; readonly durationDays?: unknown }
/** Plan a grant. Pure: returns the next ledger (version + 1) for the store to write with a compare-and-set. */
export function planGrant(ledger: RoleLedger, req: GrantRequest, grantedBy: ActorRef, nowMs: number, sod: SodConfig = DEFAULT_SOD_CONFIG): RolePlan {
  if (!req || typeof req.requestId !== 'string' || !REQ.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  const target = actorOf(req.actor), by = actorOf(grantedBy);
  if (target === null) return refuse('ASSIGNEE_INVALID');
  if (by === null) return refuse('GRANTOR_NOT_ATTRIBUTED');
  if (!Number.isInteger(nowMs) || nowMs < 0) return refuse('NOW_INVALID');
  if (typeof req.slot !== 'string' || !(ASSIGNABLE_SLOTS as readonly string[]).includes(req.slot)) return refuse('SLOT_INVALID');
  const days = req.durationDays === undefined ? ROLE_ASSIGNMENT_MAX_DAYS : req.durationDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > ROLE_ASSIGNMENT_MAX_DAYS) return refuse('DURATION_INVALID');
  const prior = ledger.entries.find((e) => e.grantRequestId === req.requestId);
  if (prior) return prior.actor === target && prior.slot === req.slot && prior.grantedBy === by ? { status: 'REPLAY', entry: prior } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT');
  if (ledger.entries.length >= ROLE_LEDGER_MAX_ENTRIES) return refuse('LEDGER_FULL');
  if (ledger.entries.some((e) => e.actor === target && e.slot === req.slot && live(e, nowMs))) return refuse('ALREADY_ASSIGNED');
  const held = ledger.entries.filter((e) => e.actor === target && live(e, nowMs)).map((e) => ({ roleSlot: e.slot as string, actor: req.actor }));
  const sep = checkRoleSlotSeparation([...held, { roleSlot: req.slot, actor: req.actor }], sod);
  if (sep.ok === false) return refuse(sep.reason);
  const entry: RoleAssignmentEntry = Object.freeze({
    assignmentId: `ra_${ledger.entries.length + 1}`, actor: target, slot: req.slot as AuthRoleSlot, grantedAtMs: nowMs, expiresAtMs: nowMs + days * DAY_MS, grantedBy: by, grantRequestId: req.requestId,
    revokedAtMs: null, revokedBy: null, revokeRequestId: null,
  });
  return { status: 'PLANNED', entry, ledger: Object.freeze({ version: ledger.version + 1, entries: Object.freeze([...ledger.entries, entry]) }) };
}

export interface RevokeRequest { readonly requestId: string; readonly actor: ActorRef; readonly slot: unknown }
/** Plan a revocation of the live assignment of (actor, slot). The entry stays in the ledger as history. */
export function planRevoke(ledger: RoleLedger, req: RevokeRequest, revokedBy: ActorRef, nowMs: number): RolePlan {
  if (!req || typeof req.requestId !== 'string' || !REQ.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  const target = actorOf(req.actor), by = actorOf(revokedBy);
  if (target === null) return refuse('ASSIGNEE_INVALID');
  if (by === null) return refuse('REVOKER_NOT_ATTRIBUTED');
  if (typeof req.slot !== 'string' || !(ASSIGNABLE_SLOTS as readonly string[]).includes(req.slot)) return refuse('SLOT_INVALID');
  if (!Number.isInteger(nowMs) || nowMs < 0) return refuse('NOW_INVALID');
  const prior = ledger.entries.find((e) => e.revokeRequestId === req.requestId);
  if (prior) return prior.actor === target && prior.slot === req.slot ? { status: 'REPLAY', entry: prior } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_REVOCATION');
  const idx = ledger.entries.findIndex((e) => e.actor === target && e.slot === req.slot && e.revokedAtMs === null && nowMs < e.expiresAtMs);
  if (idx < 0) return refuse('NO_ACTIVE_ASSIGNMENT');
  const next: RoleAssignmentEntry = Object.freeze({ ...ledger.entries[idx], revokedAtMs: nowMs, revokedBy: by, revokeRequestId: req.requestId });
  const entries = ledger.entries.map((e, i) => (i === idx ? next : e));
  return { status: 'PLANNED', entry: next, ledger: Object.freeze({ version: ledger.version + 1, entries: Object.freeze(entries) }) };
}

export type ActiveSlots = { readonly slots: readonly AuthRoleSlot[]; readonly voidedBySeparation: boolean };
/**
 * The slots an actor holds RIGHT NOW: unrevoked, started and not expired. An actor who holds an incompatible pair (default policy) is voided entirely: the same actor cannot
 * obtain approval authority by accumulating slots (fail closed, reported).
 */
export function activeSlots(ledger: RoleLedger, actor: ActorRef, nowMs: number, sod: SodConfig = DEFAULT_SOD_CONFIG): ActiveSlots {
  const ref = actorOf(actor);
  if (ref === null || !Number.isInteger(nowMs)) return { slots: [], voidedBySeparation: false };
  const slots = [...new Set(ledger.entries.filter((e) => e.actor === ref && live(e, nowMs)).map((e) => e.slot))].sort() as AuthRoleSlot[];
  if (slots.length === 0) return { slots: [], voidedBySeparation: false };
  const sep = checkRoleSlotSeparation(slots.map((s) => ({ roleSlot: s as string, actor })), sod);
  return sep.ok ? { slots, voidedBySeparation: false } : { slots: [], voidedBySeparation: true };
}

// ---- storage port (the contract; implementations live in infra) ---------------------------------------------------------------------------------------

export type RoleCas = { ok: true } | { ok: false; current: RoleLedger };
/**
 * R76 B identity erasure: the pseudonym an erased entry carries. It matches the stored pattern but is never derived for a person (probability 2^-64), so an erased entry grants nothing to anyone and is never
 * "the same actor" as another entry. The entry itself (slot, instants, request ids) stays as history; only the three pseudonym fields are replaced. Pure.
 */
export const ERASED_ACTOR_REF = 'ap1_0000000000000000';
export function eraseActorFromRoleLedger(l: RoleLedger, ref: string | null): { ledger: RoleLedger; changed: number } {
  const hit = (v: string | null): boolean => v !== null && v !== ERASED_ACTOR_REF && (ref === null || v === ref);
  let changed = 0;
  const entries = l.entries.map((e) => {
    if (!(hit(e.actor) || hit(e.grantedBy) || hit(e.revokedBy))) return e;
    changed++;
    return { ...e, actor: hit(e.actor) ? ERASED_ACTOR_REF : e.actor, grantedBy: hit(e.grantedBy) ? ERASED_ACTOR_REF : e.grantedBy, revokedBy: e.revokedBy !== null && hit(e.revokedBy) ? ERASED_ACTOR_REF : e.revokedBy };
  });
  return { ledger: changed === 0 ? l : { version: l.version + 1, entries }, changed };
}
/** Pseudonyms named by the ledger (actor, grantedBy, revokedBy), per pseudonym: number of ENTRIES naming it. */
export function roleLedgerRefCounts(l: RoleLedger): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of l.entries) for (const r of new Set([e.actor, e.grantedBy, e.revokedBy])) if (r !== null && r !== ERASED_ACTOR_REF) m.set(r, (m.get(r) ?? 0) + 1);
  return m;
}

/** Port of the ledger store. Defined HERE (domain) so the resolver registry and the infra implementation depend on the domain only (no import cycle between them). */
export interface RoleAssignmentStore {
  /** Always a fresh read: authority is never served from a cache. A stored ledger that fails validation THROWS (fail closed: the caller turns it into PERMISSION_CHECK_FAILED). */
  read(): Promise<RoleLedger>;
  /** Writes `next` only while the stored version equals `expectedVersion` (next.version must be expectedVersion + 1). */
  compareAndSet(expectedVersion: number, next: RoleLedger): Promise<RoleCas>;
}
/** The role-slot lookup the central authoriser consumes (EnterpriseDeps.roleSlots has this shape). */
export type RoleSlotsLookup = (input: { readonly tenantId: string; readonly actor: ActorRef; readonly request: unknown }) => Promise<readonly AuthRoleSlot[]> | readonly AuthRoleSlot[];
