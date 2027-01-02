/**
 * Identity-erasure service (R76 continuation B): PREVIEW -> CONFIRM -> CONTINUE (resume) -> VERIFY -> receipt, over ports. No Forge import. Used by the administrator resolvers
 * (resolvers/enterprise/modules/privacy.ts) and by the pump's privacy step (resume of an interrupted job).
 *
 *  Target: never typed identity. SELF (the invoking administrator's own attribution: the pseudonym is derived SERVER-SIDE from the trusted context account id), LISTED (one entry of the actor list, an
 *  opaque selector re-resolved server-side), ALL (every pseudonym). A raw account id or pseudonym in the request is not an input of any action.
 *  One erasure at a time per installation: the control cell (ERASURE_JOB) is written only by compare-and-set; an open job refuses every other confirmation; a step holds a 60 s lease, so a concurrent
 *  CONTINUE is refused (STEP_IN_PROGRESS) and a killed invocation is resumable after the lease. The cursor is persisted after every page; every per-key operation is idempotent.
 *  Verification: after the cursor reaches DONE the WHOLE population is re-scanned for the erased reference; a scan that is not complete is NOT_FULLY_ENUMERATED, never clean; an erasable remainder
 *  re-runs the pass (at most MAX_VERIFY_ROUNDS) and is then reported INCOMPLETE. Occurrences inside hashed payloads are reported (HASHED_PAYLOAD_REFERENCE_NOT_ERASABLE), never hidden.
 *  The receipt (deletionReceipt.ts IDENTITY_ERASURE) is built and returned in the response of the call that closes the job; it is NOT persisted.
 */
import { timingSafeEqual } from 'node:crypto';
import { ERASURE_START, eraseActorStep, scanActorPopulation, scrubRoleLedger, scrubAuditorLedger, type ActorPopulation, type ErasureCursor, type ErasureKv } from './remediationActorErasure';
import { erasureJobKey } from '../../domain/enterprise/storageKeys';
import { sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { buildIdentityErasureReceipt, type DeletionReceipt } from '../../domain/enterprise/deletionReceipt';
import {
  CONFIRMATION_TTL_MS, CONFIRM_WORD, EMPTY_ERASURE_STATE, MAX_VERIFY_ROUNDS, SELECTOR_RE, STEP_LEASE_MS, TOKEN_RE, ZERO_COUNTERS, addCounters, bindHash, closeJob, confirmationExpired, confirmationIdOf, labelActors,
  leaseHeld, parseErasureState, selectorOf, serializeErasureState, type ErasureState, type JobCounters, type JobOutcome, type JobPhase, type OpenJob, type TargetKind,
} from '../../domain/enterprise/identityErasure';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { AuditorGrantStore } from '../../domain/enterprise/auditorGrants';
import type { RoleAssignmentStore } from '../../domain/enterprise/roleAssignments';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { AuditEvent, Clock } from '../../domain/enterprise/sharedContracts';
import type { ActorLinkStore } from './actorLinkStore';
import { redactAckNotes } from './ackNoteRedaction';
import type { TransformPorts } from './identityTransformationService';
import type { BindingKeyStore } from './attributionStore';
import { IDENTITY_RECORD_CLASSES, type ErasureState as ClassErasureState } from '../../domain/enterprise/identityRecordClasses';

export type SelfResolution = { status: 'OK'; ref: string } | { status: 'NO_SECRET' | 'UNAVAILABLE' | 'INVALID_ACCOUNT' };
export interface ErasurePorts {
  readonly store: GovernanceStore; readonly kv: ErasureKv; readonly links: ActorLinkStore; readonly clock: Clock;
  /** The delegated role-assignment ledger (pseudonyms of assignee / granting administrator). Absent: not scanned and not scrubbed, and the receipt says so. */
  readonly roles?: RoleAssignmentStore;
  /** G20: the delegated-auditor grant ledger (pseudonym of the auditor / granting administrator / revoker). Scanned with the role entries and scrubbed with them. Absent: not covered. */
  readonly auditors?: AuditorGrantStore;
  /** R76F: lineage transformation (hashed v1 campaign / review-item references). Absent: those references are reported INCOMPLETE, never erased. */
  readonly transform?: TransformPorts;
  /** R76F: per-subject attribution binding keys: the subject's key is destroyed when the erasure completes (ALL: the root). */
  readonly bindingKeys?: BindingKeyStore;
  /** R76 AUDITLOG: the persisted audit trail: its attribution links are tombstoned (one non-identifying event) and its pending intents lose their actor. `tenantId` is the server-context installation. Absent: not covered, and the audit trail keeps its links. */
  readonly audit?: { readonly store: Pick<import('./auditStore').AuditStore, 'scrubAttribution' | 'attributionPopulation'>; readonly tenantId: string };
  /** R76 PRIV3: installation scope digest (identityWiring); with bindingKeys it enables the attribution-binding migration in the maintenance step. */
  readonly scopeDigest?: string;
  /** Random bytes (confirmation token, job id). */
  readonly random: (n: number) => Uint8Array;
  /** Pages processed per invocation and wall-clock budget (defaults 20 pages, 12 s). */
  readonly maxPages?: number; readonly budgetMs?: number;
  /** Test hook: runs after each persisted page (kill injection). Production: absent. */
  readonly afterPage?: () => Promise<void> | void;
}
export interface Counts { ledgerCells: number; records: number; recordsByKind: Record<string, number>; links: number; payloadReferences: number; roleEntries: number; escalations: number; classes: Record<string, number> }
const zeroCounts = (): Counts => ({ ledgerCells: 0, records: 0, recordsByKind: {}, links: 0, payloadReferences: 0, roleEntries: 0, escalations: 0, classes: {} });
const addPop = (a: Counts, c: ActorPopulation['byRef'] extends Map<string, infer V> ? V : never): void => {
  a.ledgerCells += c.ledgerCells; a.links += c.links; a.payloadReferences += c.payloadReferences; a.roleEntries += c.roleEntries; a.escalations += c.escalations;
  for (const [k, n] of Object.entries(c.classes)) a.classes[k] = (a.classes[k] ?? 0) + n;
  for (const [k, n] of Object.entries(c.records)) { a.records += n; a.recordsByKind[k] = (a.recordsByKind[k] ?? 0) + n; }
};
const countsFor = (pop: ActorPopulation, ref: string | null): Counts => { const t = zeroCounts(); if (ref === null) { for (const c of pop.byRef.values()) addPop(t, c); } else { const c = pop.byRef.get(ref); if (c) addPop(t, c); } return t; };
const erasable = (c: Counts): number => c.ledgerCells + c.records + c.links + c.roleEntries + c.escalations;

/**
 * R76F (C6.1): the per-class erasure state reported in the receipt. A class is ERASED only when a complete re-scan found none left; a class that is still stored is NEVER reported complete:
 * hashed payload classes whose packs, briefings and views emit labels only are EXPORT_REDACTION (the identifying original is still stored); everything else still stored is NOT_PROTECTED.
 * Free-text ownerSlot cannot be recognised as a person and is reported NOT_ASSESSED (never as clean). A PENDING migration certificate makes the transformed classes incomplete.
 */
export interface ClassStateRow { readonly classId: string; readonly state: ClassErasureState | 'NOT_PROTECTED' | 'NOT_ASSESSED'; readonly remaining: number | null; readonly complete: boolean | null }
export function classStatesOf(rem: Counts | null, pendingMigrations: number): ClassStateRow[] {
  const rows: ClassStateRow[] = [];
  for (const c of IDENTITY_RECORD_CLASSES) {
    if (c.erasure === 'BY_CONSTRUCTION' || !c.reported && c.erasure !== 'NOT_DETECTABLE') continue;
    if (c.erasure === 'NOT_DETECTABLE') { if (c.reported) rows.push({ classId: c.id, state: 'NOT_ASSESSED', remaining: null, complete: null }); continue; }
    if (c.erasure === 'KEY_DELETE') continue;
    const id = c.id === 'CAMPAIGN_CREATION_FINGERPRINT_V1' ? 'CAMPAIGN_APPROVERS_V1' : c.id;
    const n = rem === null ? null : (rem.classes[id] ?? 0) + (c.id === 'ESCALATION_POLICY' || c.id === 'HUMAN_ESCALATION' ? 0 : 0);
    const hashed = c.location === 'INSIDE_HASH';
    const done = n === 0 && !(hashed && pendingMigrations > 0);
    rows.push({ classId: c.id, state: done ? 'ERASED' : hashed ? 'EXPORT_REDACTION' : 'NOT_PROTECTED', remaining: n, complete: n === null ? null : done });
  }
  return rows;
}
export const NOT_COVERED: readonly string[] = Object.freeze([
  'Pseudonyms inside hashed campaign payloads are removed by an authorised, certified TRANSFORMATION of the record (the certificate, not the original signature, vouches for the new content). Where the transformation could not run (no signing key or attribution store) they are counted and reported, not erased. A free-text owner label (ownerSlot) cannot be recognised as a person and is not assessed.',
  'Free text you typed (decision and exception justifications, rejection reasons, template names, owner labels) cannot be reliably recognised as personal data. It is not erased by this action: a pattern scan can FLAG likely e-mail addresses, account ids and @-mentions for your review, but text without such a shape, such as a name, is not detected. These fields are reported as NOT ASSESSED, never as clean. Person erasure does not rewrite them; the separate free-text redaction (privacy section, scope FLAGGED or ALL_TEXT) replaces decision / exception justifications, rejection reasons, owner labels and instruction keys by a placeholder with a signed certificate, and says what it did not assess.',
  'Backups, replicas and soft-deleted copies kept by the Atlassian platform, and evidence packs, exports or receipts you already downloaded: copies you hold cannot be recalled by FirstTry.',
  'Audit events already emitted to external log sinks.',
]);

const cellOf = async (p: ErasurePorts): Promise<{ state: ErasureState; version: number | null } | 'UNREADABLE'> => {
  const cell = await p.store.get(erasureJobKey());
  if (cell === null) return { state: EMPTY_ERASURE_STATE, version: null };
  const s = parseErasureState(cell.value); return s === null ? 'UNREADABLE' : { state: s, version: cell.version };
};
const write = async (p: ErasurePorts, version: number | null, next: ErasureState): Promise<number | null> => {
  const r = await p.store.transact([{ key: erasureJobKey(), expectVersion: version, value: serializeErasureState(next) }]);
  return r.status === 'COMMITTED' ? (version ?? 0) + 1 : null;
};
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const audit = (p: ErasurePorts, kind: string, outcome: AuditEvent['outcome'], key: string, reason: string | null): AuditEvent => ({
  eventId: `ev_${sha256Hex(`${kind}\n${key}`).slice(0, 32)}`, occurredAtUtc: new Date(p.clock.nowMs()).toISOString(), kind, actor: NO_ACTOR, capability: 'DELETE_EVIDENCE', outcome, subjectRef: null, evidenceContentHash: null, reasonCode: reason,
});

export type Fail = { ok: false; code: string; message: string; retryable?: boolean };
const fail = (code: string, message: string, retryable = false): Fail => ({ ok: false, code, message, ...(retryable ? { retryable } : {}) });

// ---- LIST / PREVIEW ----------------------------------------------------------------------------------------------------------------------------------------

export interface ActorRow { selector: string; label: string; isYou: boolean; counts: Counts }
/** The actor list: labels and selectors only (the pseudonym never leaves the server). `isYou` is true for the invoking administrator's own pseudonym. */
export async function listActors(p: ErasurePorts, self: SelfResolution): Promise<{ ok: true; complete: boolean; actors: ActorRow[]; selfStatus: SelfResolution['status'] } | Fail> {
  const pop = await scanActorPopulation(p);
  const me = self.status === 'OK' ? self.ref : null;
  const actors = labelActors([...pop.byRef.keys()]).map((r) => ({ selector: r.selector, label: r.label, isYou: r.ref === me, counts: countsFor(pop, r.ref) }));
  return { ok: true, complete: pop.complete, actors, selfStatus: self.status };
}

export async function previewErasure(p: ErasurePorts, i: { adminId: string; target: TargetKind; selector?: string; self: SelfResolution }): Promise<Fail | { ok: true; status: 'PREVIEW'; target: TargetKind; label: string | null; counts: Counts; populationComplete: boolean; unreadableRecords: number; confirmationToken: string; expiresInMinutes: number; confirmWord: string; notCovered: readonly string[] } | { ok: true; status: 'NOTHING_FOUND' | 'NOTHING_TO_ERASE'; target: TargetKind; counts: Counts; populationComplete: boolean; message: string } | { ok: true; status: 'IN_PROGRESS'; message: string }> {
  const c = await cellOf(p); if (c === 'UNREADABLE') return fail('ERASURE_STATE_UNREADABLE', 'The erasure state could not be read, so no erasure is offered. Try again shortly.', true);
  if (c.state.job !== null) return { ok: true, status: 'IN_PROGRESS', message: 'An erasure is already in progress. Resume it before starting another.' };
  let label: string | null = null; let ref: string | null = null; let selector: string | null = null;
  if (i.target === 'SELF') {
    if (i.self.status === 'NO_SECRET') return { ok: true, status: 'NOTHING_TO_ERASE', target: i.target, counts: zeroCounts(), populationComplete: true, message: 'No identity pseudonym was ever created for this installation, so none of your attribution is stored.' };
    if (i.self.status !== 'OK') return fail('SELF_NOT_RESOLVABLE', 'Your own attribution could not be determined right now. Try again shortly.', true);
    ref = i.self.ref; selector = selectorOf(ref);
  } else if (i.target === 'LISTED') {
    if (typeof i.selector !== 'string' || !SELECTOR_RE.test(i.selector)) return fail('INVALID_INPUT', 'Select an entry from the list.');
    selector = i.selector;
  }
  const pop = await scanActorPopulation(p);
  if (i.target === 'LISTED') { const hit = labelActors([...pop.byRef.keys()]).find((r) => r.selector === selector); if (!hit) return fail('TARGET_NOT_FOUND', 'That entry is no longer in the list. Refresh the list and select again.'); ref = hit.ref; label = hit.label; }
  const counts = countsFor(pop, ref);
  if (erasable(counts) + counts.payloadReferences === 0 && pop.complete) return { ok: true, status: 'NOTHING_FOUND', target: i.target, counts, populationComplete: true, message: 'No stored attribution was found for this selection.' };
  const token = hex(p.random(16));
  const now = p.clock.nowMs();
  const next: ErasureState = { ...c.state, confirmation: { bind: bindHash(token, i.adminId), expiresAtMs: now + CONFIRMATION_TTL_MS, targetKind: i.target, selector: i.target === 'ALL' ? null : selector } };
  if ((await write(p, c.version, next)) === null) return fail('CONCURRENT_OPERATION', 'Another request changed the erasure state. Try again.', true);
  return { ok: true, status: 'PREVIEW', target: i.target, label, counts, populationComplete: pop.complete, unreadableRecords: pop.unreadableCells, confirmationToken: token, expiresInMinutes: CONFIRMATION_TTL_MS / 60_000, confirmWord: CONFIRM_WORD, notCovered: NOT_COVERED };
}

// ---- CONFIRM / CONTINUE ------------------------------------------------------------------------------------------------------------------------------------

export interface RunResult {
  ok: true; status: 'IN_PROGRESS' | 'COMPLETED' | 'ALREADY_COMPLETED'; /** REL-24: stored records this version could not read while verifying: the erasure is then NOT_FULLY_ENUMERATED, never verified */ unreadableRecords?: number; phase?: JobPhase; round?: number; counters?: JobCounters; outcome?: JobOutcome;
  /** Present only in the response of the call that closed the job; never persisted. */
  receipt?: DeletionReceipt; audit?: AuditEvent[]; replayed?: boolean;
}
const sameBind = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export async function confirmErasure(p: ErasurePorts, i: { adminId: string; token: unknown; typed: unknown; self: SelfResolution }): Promise<Fail | RunResult> {
  if (typeof i.token !== 'string' || !TOKEN_RE.test(i.token) || i.typed !== CONFIRM_WORD) return fail('CONFIRMATION_REQUIRED', `Type ${CONFIRM_WORD} and use the confirmation shown by the preview.`);
  const c = await cellOf(p); if (c === 'UNREADABLE') return fail('ERASURE_STATE_UNREADABLE', 'The erasure state could not be read, so nothing was changed. Try again shortly.', true);
  const cid = confirmationIdOf(i.token);
  // IDEMPOTENCY: the same confirmation replayed (double click, lost response) never starts or re-runs anything.
  if (c.state.job !== null && c.state.job.confirmationId === cid) return { ok: true, status: 'IN_PROGRESS', phase: c.state.job.phase, round: c.state.job.round, counters: c.state.job.counters, replayed: true };
  if (c.state.job === null && c.state.last !== null && c.state.last.confirmationId === cid) return { ok: true, status: 'ALREADY_COMPLETED', outcome: c.state.last.outcome, counters: c.state.last.counters, replayed: true };
  if (c.state.job !== null) return fail('ERASURE_IN_PROGRESS', 'An erasure is already in progress. Resume it; only one erasure runs at a time.');
  const conf = c.state.confirmation;
  if (conf === null || confirmationExpired(conf, p.clock.nowMs()) || !sameBind(conf.bind, bindHash(i.token, i.adminId))) return fail('CONFIRMATION_INVALID', 'The confirmation does not match this request, has expired, or was already used. Review again to start.');
  // re-resolve the target server-side (never from the request)
  let ref: string | null = null;
  if (conf.targetKind === 'SELF') { if (i.self.status !== 'OK') return fail('SELF_NOT_RESOLVABLE', 'Your own attribution could not be determined right now. Try again shortly.', true); ref = i.self.ref; }
  else if (conf.targetKind === 'LISTED') {
    const pop = await scanActorPopulation(p); const hit = labelActors([...pop.byRef.keys()]).find((r) => r.selector === conf.selector);
    if (!hit) return fail('TARGET_NOT_FOUND', 'That entry is no longer stored. Review again.'); ref = hit.ref;
  }
  const now = p.clock.nowMs();
  const job: OpenJob = { jobId: hex(p.random(8)), confirmationId: cid, targetKind: conf.targetKind, targetRef: ref, phase: 'LEDGER', kindIndex: 0, listCursor: null, round: 0, startedAtMs: now, leaseUntilMs: now + STEP_LEASE_MS, counters: ZERO_COUNTERS };
  const v = await write(p, c.version, { v: 1, confirmation: null, job, last: c.state.last });   // the token is consumed and the job opened in ONE conditional write
  if (v === null) return fail('CONCURRENT_OPERATION', 'Another erasure was started at the same moment. Check its status.', true);
  return runJob(p, job, v, [audit(p, 'IDENTITY_ERASURE_STARTED', 'ALLOWED', job.jobId, conf.targetKind)]);
}

/**
 * Opens an erasure job for ONE pseudonym because the platform reported its account closed (default-off port; no administrator is involved, so there is no confirmation token). Refused while any job is open
 * (the caller keeps the account in its register and retries on the next pump). The job then runs through the same resumable steps and verification as an administrator's erasure.
 */
export async function startClosureErasure(p: ErasurePorts, ref: string): Promise<Fail | { ok: true; started: boolean }> {
  const c = await cellOf(p); if (c === 'UNREADABLE') return fail('ERASURE_STATE_UNREADABLE', 'The erasure state could not be read.', true);
  if (c.state.job !== null) return { ok: true, started: false };
  const now = p.clock.nowMs();
  const job: OpenJob = { jobId: hex(p.random(8)), confirmationId: sha256Hex(`ft-erase-closure:v1:${ref}:${now}`), targetKind: 'CLOSED_ACCOUNT', targetRef: ref, phase: 'LEDGER', kindIndex: 0, listCursor: null, round: 0, startedAtMs: now, leaseUntilMs: 0, counters: ZERO_COUNTERS };
  return (await write(p, c.version, { v: 1, confirmation: c.state.confirmation, job, last: c.state.last })) === null ? fail('CONCURRENT_OPERATION', 'Another request changed the erasure state.', true) : { ok: true, started: true };
}

export async function continueErasure(p: ErasurePorts): Promise<Fail | RunResult> {
  const c = await cellOf(p); if (c === 'UNREADABLE') return fail('ERASURE_STATE_UNREADABLE', 'The erasure state could not be read. Try again shortly.', true);
  if (c.state.job === null) return fail('NO_ERASURE_IN_PROGRESS', 'There is no erasure in progress.');
  if (leaseHeld(c.state.job, p.clock.nowMs())) return fail('STEP_IN_PROGRESS', 'A step of this erasure is still running. Try again in a minute.', true);
  const job: OpenJob = { ...c.state.job, leaseUntilMs: p.clock.nowMs() + STEP_LEASE_MS };
  const v = await write(p, c.version, { ...c.state, job });   // claim the lease (CAS): of two concurrent resumers exactly one wins
  if (v === null) return fail('STEP_IN_PROGRESS', 'Another request is resuming this erasure. Try again shortly.', true);
  return runJob(p, job, v, []);
}

export async function erasureStatus(p: ErasurePorts): Promise<Fail | { ok: true; open: boolean; phase: JobPhase | null; round: number | null; counters: JobCounters | null; stepRunning: boolean; confirmationPending: boolean; last: { outcome: JobOutcome; counters: JobCounters } | null }> {
  const c = await cellOf(p); if (c === 'UNREADABLE') return fail('ERASURE_STATE_UNREADABLE', 'The erasure state could not be read. Try again shortly.', true);
  const s = c.state; const now = p.clock.nowMs();
  return { ok: true, open: s.job !== null, phase: s.job?.phase ?? null, round: s.job?.round ?? null, counters: s.job?.counters ?? null, stepRunning: s.job !== null && leaseHeld(s.job, now), confirmationPending: s.confirmation !== null && !confirmationExpired(s.confirmation, now), last: s.last ? { outcome: s.last.outcome, counters: s.last.counters } : null };
}

async function runJob(p: ErasurePorts, start: OpenJob, startVersion: number, auditOut: AuditEvent[]): Promise<Fail | RunResult> {
  let job = start; let version = startVersion; const deadline = p.clock.nowMs() + (p.budgetMs ?? 12_000); let pagesLeft = p.maxPages ?? 20;
  const target = { actorRef: job.targetRef };
  const persist = async (next: OpenJob): Promise<boolean> => {
    const c = await cellOf(p); if (c === 'UNREADABLE' || c.state.job === null || c.version !== version) return false;
    const v = await write(p, version, { ...c.state, job: next }); if (v === null) return false; version = v; job = next; return true;
  };
  const release = async (): Promise<void> => { await persist({ ...job, leaseUntilMs: 0 }); };
  const eraseDeps = (): { store: GovernanceStore; kv: ErasureKv; links: ActorLinkStore; nowMs: number; transform?: TransformPorts } => ({ store: p.store, kv: p.kv, links: p.links, nowMs: p.clock.nowMs(), ...(p.transform ? { transform: p.transform } : {}) });
  while (pagesLeft > 0 && p.clock.nowMs() < deadline) {
    if (job.phase !== 'VERIFY') {
      let cur: ErasureCursor = { phase: job.phase, kindIndex: job.kindIndex, listCursor: job.listCursor };
      const r = await eraseActorStep(eraseDeps(), target, cur, { maxPages: 1 });
      pagesLeft--; cur = r.cursor;
      let roleChanged = 0, roleConflicts = 0;
      if (cur.phase === 'DONE' && p.roles) { const rr = await scrubRoleLedger(p.roles, job.targetRef); roleChanged = rr.changed; roleConflicts = rr.conflicts; }
      if (cur.phase === 'DONE' && p.bindingKeys) { try { if (job.targetRef === null) await p.bindingKeys.destroyRoot(); else await p.bindingKeys.destroy(job.targetRef); } catch { roleConflicts++; } }   // R76F: the subject's binding key material is destroyed with the mapping
      let auditLinks = 0, auditConflicts = 0;
      if (cur.phase === 'DONE' && p.audit) { const ar = await p.audit.store.scrubAttribution(p.audit.tenantId, job.targetRef, `erasure-${job.jobId}`); auditLinks = ar.links + ar.pending; auditConflicts = ar.conflicts + (ar.unreadable ?? 0); }   // R76 AUDITLOG (an unparseable link cell could not be erased: counted as unresolved)
      if (cur.phase === 'DONE' && p.auditors) { const ar = await scrubAuditorLedger(p.auditors, job.targetRef); roleChanged += ar.changed; roleConflicts += ar.conflicts; }   // G20: the auditor-grant ledger is one cell, scrubbed the same way (the role ledger is one cell: scrubbed once, when the paged phases are done)
      if (cur.phase === 'DONE') { try { const an = await redactAckNotes(p.kv, new Date(p.clock.nowMs()).toISOString(), job.targetRef === null ? { mode: 'ALL_TEXT' } : { mode: 'MENTIONING', ref: job.targetRef }); roleChanged += an.redacted; roleConflicts += an.unreadable; } catch { roleConflicts++; } }   // R77 A10: a drift-acknowledgement note that names the erased pseudonym (ALL: every note) is redacted in place
      const next: OpenJob = { ...job, ...(cur.phase === 'DONE' ? { phase: 'VERIFY' as const, kindIndex: 0, listCursor: null } : { phase: cur.phase as JobPhase, kindIndex: cur.kindIndex, listCursor: cur.listCursor }),
        leaseUntilMs: p.clock.nowMs() + STEP_LEASE_MS, counters: addCounters(job.counters, { ledgerCellsScrubbed: r.report.ledgerCellsScrubbed, recordsUnattributed: r.report.recordsUnattributed + roleChanged, linksRemoved: r.report.linksRemoved + auditLinks, conflicts: r.report.conflicts + roleConflicts + auditConflicts, steps: 1 }) };
      if (!(await persist(next))) return fail('STEP_IN_PROGRESS', 'Another request took over this erasure. Check its status.', true);
      if (p.afterPage) await p.afterPage();
      continue;
    }
    // VERIFY: re-enumerate the WHOLE population for the erased reference
    const pop = await scanActorPopulation(p); const rem = countsFor(pop, job.targetRef);
    let outcome: JobOutcome | null = null;
    if (!pop.complete) outcome = 'NOT_FULLY_ENUMERATED';
    else if (erasable(rem) === 0) outcome = rem.payloadReferences > 0 ? 'INCOMPLETE' : 'VERIFIED';
    else if (job.round + 1 >= MAX_VERIFY_ROUNDS) outcome = 'INCOMPLETE';
    if (outcome === null) { if (!(await persist({ ...job, phase: 'LEDGER', kindIndex: 0, listCursor: ERASURE_START.listCursor, round: job.round + 1, leaseUntilMs: p.clock.nowMs() + STEP_LEASE_MS }))) return fail('STEP_IN_PROGRESS', 'Another request took over this erasure.', true); pagesLeft--; continue; }
    const c = await cellOf(p); if (c === 'UNREADABLE' || c.state.job === null || c.version !== version) return fail('STEP_IN_PROGRESS', 'Another request took over this erasure. Check its status.', true);
    const closed = closeJob({ ...c.state, job }, outcome, p.clock.nowMs());
    if ((await write(p, version, closed)) === null) return fail('STEP_IN_PROGRESS', 'Another request took over this erasure. Check its status.', true);
    const k = job.counters;
    const receipt = buildIdentityErasureReceipt({
      results: [], tally: { UNATTRIBUTED: k.recordsUnattributed, LEDGER_CELL_SCRUBBED: k.ledgerCellsScrubbed, LINK_REMOVED: k.linksRemoved }, linksBefore: null,
      linksAfter: pop.complete ? rem.links : null, recordsStillAttributedAfter: pop.complete ? rem.records : null, ledgerCellsStillAttributedAfter: pop.complete ? rem.ledgerCells : null,
      classStates: classStatesOf(pop.complete ? rem : null, pop.pendingMigrations),
      payloadReferencesAfter: pop.complete ? rem.payloadReferences : null, ...(p.roles ? { roleEntriesStillAttributedAfter: pop.complete ? rem.roleEntries : null } : {}), targetKind: job.targetKind, nowMs: p.clock.nowMs(),
    });
    return { ok: true, status: 'COMPLETED', outcome, unreadableRecords: pop.unreadableCells, counters: k, receipt, audit: [...auditOut, audit(p, 'IDENTITY_ERASURE_COMPLETED', outcome === 'VERIFIED' ? 'ALLOWED' : 'FAILED', job.jobId, outcome)] };
  }
  await release();   // bounded invocation: free the lease so the next CONTINUE (or the pump) resumes immediately
  return { ok: true, status: 'IN_PROGRESS', phase: job.phase, round: job.round, counters: job.counters, audit: auditOut };
}
