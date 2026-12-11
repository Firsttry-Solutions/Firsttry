/**
 * R76f QUEUE / CONTINUATION POLICY (pure: no I/O, no clock, no @forge import). Premium queued work carries a DURABLE, SCOPED ORIGINAL AUTHORISATION minted when the pump admits the job under FRESH, active licence
 * evidence; the queue consumer (whose context may carry no licence at all: UNVERIFIED, docs/enterprise/FORGE_CONTRACT_R76.md) never authorises anything by itself and never treats an absent licence as permission.
 *
 *   class         meaning                                                                  decided by
 *   NEW_PREMIUM   starting premium work (a new scheduled run)                              the PUMP only (FRESH + active evidence); a consumer delivery can never be NEW_PREMIUM: no authorisation = refused
 *   CONTINUATION  bounded continuation of work the pump already authorised                  valid authorisation + same installation + same scope + inside the chain limit and the job deadline +
 *                                                                                          licence not an explicit lapse (a STALE, MISSING or UNAVAILABLE answer lets authorised work finish, bounded)
 *   RECOVERY      integrity-preserving completion: every dataset is already sealed and only the commit remains (no new reads, nothing new is collected)   allowed in EVERY licence state
 *   ESSENTIAL     maintenance of data the installation already holds (retention, draft recovery, privacy erasure, exception expiry)                         allowed in EVERY licence state
 * Refused whatever the class: another installation, a different operation scope, a binding that does not verify (replay of an authorisation copied onto another job, forged scope expansion), a terminal job.
 */
import { sha256Hex } from '../canonical';
import type { LicenceEvidence } from '../licenceFreshness';
import { COLLECTION_POLICY } from './policy';

export const QUEUED_WORK_CLASSES = ['NEW_PREMIUM', 'CONTINUATION', 'RECOVERY', 'ESSENTIAL'] as const;
export type QueuedWorkClass = typeof QUEUED_WORK_CLASSES[number];

export interface QueuedAuthorisation {
  readonly v: 1;
  readonly class: 'NEW_PREMIUM';
  readonly operation: 'SCHEDULED_COLLECTION';
  readonly collectionKind: 'SHALLOW' | 'FULL';
  /** Where the entitlement evidence came from when the work was authorised (provenance). */
  readonly evidenceSource: 'PLATFORM_CONTEXT' | 'APP_CONTEXT' | 'INSTALLATION_OBSERVATION';
  readonly authorisedAtMs: number;
  /** Maximum chain pushes (wake continuations) the job may consume under this authorisation. */
  readonly continuationLimit: number;
  /** sha256 over (tenant slot, schedule slot, kind, authorisedAtMs, limit): a copy on another job, installation or scope does not verify. */
  readonly binding: string;
}

export const authorisationSchema = {
  type: 'object', additionalProperties: false, required: ['v', 'class', 'operation', 'collectionKind', 'evidenceSource', 'authorisedAtMs', 'continuationLimit', 'binding'],
  properties: {
    v: { const: 1 }, class: { const: 'NEW_PREMIUM' }, operation: { const: 'SCHEDULED_COLLECTION' }, collectionKind: { enum: ['SHALLOW', 'FULL'] },
    evidenceSource: { enum: ['PLATFORM_CONTEXT', 'APP_CONTEXT', 'INSTALLATION_OBSERVATION'] }, authorisedAtMs: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    continuationLimit: { type: 'integer', minimum: 0, maximum: 100_000 }, binding: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
} as const;

type Scope = { tenantSlot: string; slotStartUtc: string; collectionKind: string; authorisedAtMs: number; continuationLimit: number };
export const authorisationBinding = (s: Scope): string => sha256Hex(`ft-queued-authorisation:v1|${s.tenantSlot}|${s.slotStartUtc}|${s.collectionKind}|${s.authorisedAtMs}|${s.continuationLimit}`);

export type MintResult = { readonly ok: true; readonly value: QueuedAuthorisation } | { readonly ok: false; readonly reason: 'EVIDENCE_NOT_FRESH' | 'NOT_ENTITLED' | 'EVIDENCE_SOURCE_NONE' | 'EVIDENCE_SOURCE_TEST' };
/** NEW_PREMIUM: only FRESH evidence of an ACTIVE (LICENSED or TRIAL) entitlement from a real source mints an authorisation. */
export function mintOriginalAuthorisation(i: { evidence: LicenceEvidence; entitlement: { readonly state: string }; tenantSlot: string; slotStartUtc: string; collectionKind: 'SHALLOW' | 'FULL'; nowMs: number }): MintResult {
  if (i.evidence.status !== 'FRESH') return { ok: false, reason: 'EVIDENCE_NOT_FRESH' };
  if (i.evidence.source === 'NONE') return { ok: false, reason: 'EVIDENCE_SOURCE_NONE' };
  if (i.entitlement.state !== 'LICENSED' && i.entitlement.state !== 'TRIAL') return { ok: false, reason: 'NOT_ENTITLED' };
  if (i.evidence.source === 'TEST_INJECTION') return { ok: false, reason: 'EVIDENCE_SOURCE_TEST' };   // R77: an injected test licence never mints a durable authorisation
  const evidenceSource = i.evidence.source;
  const continuationLimit = COLLECTION_POLICY.maxChainPushes;
  return { ok: true, value: Object.freeze({ v: 1 as const, class: 'NEW_PREMIUM' as const, operation: 'SCHEDULED_COLLECTION' as const, collectionKind: i.collectionKind, evidenceSource, authorisedAtMs: i.nowMs, continuationLimit, binding: authorisationBinding({ tenantSlot: i.tenantSlot, slotStartUtc: i.slotStartUtc, collectionKind: i.collectionKind, authorisedAtMs: i.nowMs, continuationLimit }) }) };
}

export type QueuedDecisionCode =
  | 'ESSENTIAL_ALLOWED' | 'RECOVERY_ALLOWED' | 'CONTINUATION_ALLOWED'
  | 'REFUSED_TERMINAL' | 'REFUSED_INSTALLATION_MISMATCH' | 'REFUSED_NO_AUTHORISATION' | 'REFUSED_SCOPE_MISMATCH' | 'REFUSED_BINDING_INVALID' | 'REFUSED_CONTINUATION_LIMIT' | 'REFUSED_AUTHORISATION_EXPIRED'
  | 'REFUSED_LICENCE_INACTIVE' | 'REFUSED_LICENCE_EXPIRED' | 'REFUSED_LICENCE_MALFORMED' | 'REFUSED_LICENCE_UNDEFINED';
export interface QueuedDecision { readonly allowed: boolean; readonly workClass: QueuedWorkClass; readonly code: QueuedDecisionCode }
export interface QueuedJobFacts {
  readonly tenantSlot: string; readonly trigger: { readonly kind: string; readonly slotStartUtc?: string }; readonly collectionKind: string;
  readonly authorisation: unknown; readonly chainPushes: number; readonly deadlineAtMs: number; readonly terminal: boolean;
  /** Every dataset is already settled: only the commit of sealed evidence remains (RECOVERY). */
  readonly finished: boolean;
}
const LAPSE_CODE: Readonly<Record<string, QueuedDecisionCode>> = { INACTIVE: 'REFUSED_LICENCE_INACTIVE', EXPIRED: 'REFUSED_LICENCE_EXPIRED', MALFORMED_LICENSE: 'REFUSED_LICENCE_MALFORMED', LICENSE_UNDEFINED: 'REFUSED_LICENCE_UNDEFINED' };
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** Decision for one queue delivery of a durable scheduled job. `assessment` is the entitlement of the evidence obtained for THIS delivery (`classifyEntitlement` with the evidence status). */
export function decideQueuedWork(i: { readonly requested: 'JOB_WAKE' | 'ESSENTIAL_MAINTENANCE'; readonly installationSlot: string; readonly job: QueuedJobFacts | null; readonly nowMs: number; readonly assessment: { readonly state: string; readonly reason: string } }): QueuedDecision {
  if (i.requested === 'ESSENTIAL_MAINTENANCE') return { allowed: true, workClass: 'ESSENTIAL', code: 'ESSENTIAL_ALLOWED' };
  const j = i.job;
  const refuse = (workClass: QueuedWorkClass, code: QueuedDecisionCode): QueuedDecision => ({ allowed: false, workClass, code });
  if (j === null) return refuse('NEW_PREMIUM', 'REFUSED_NO_AUTHORISATION');
  if (j.tenantSlot !== i.installationSlot) return refuse('CONTINUATION', 'REFUSED_INSTALLATION_MISMATCH');
  if (j.terminal) return refuse('CONTINUATION', 'REFUSED_TERMINAL');
  const a = j.authorisation;
  const present = a !== undefined && a !== null;
  if (present) {
    const x = a as Partial<QueuedAuthorisation>;
    const shaped = typeof x === 'object' && x.v === 1 && x.class === 'NEW_PREMIUM' && x.operation === 'SCHEDULED_COLLECTION' && isInt(x.authorisedAtMs) && isInt(x.continuationLimit) && typeof x.binding === 'string' && typeof x.collectionKind === 'string';
    if (!shaped) return refuse('CONTINUATION', 'REFUSED_BINDING_INVALID');
    if (j.trigger.kind !== 'SCHEDULED' || x.collectionKind !== j.collectionKind) return refuse('CONTINUATION', 'REFUSED_SCOPE_MISMATCH');
    if (x.binding !== authorisationBinding({ tenantSlot: j.tenantSlot, slotStartUtc: String(j.trigger.slotStartUtc), collectionKind: j.collectionKind, authorisedAtMs: x.authorisedAtMs as number, continuationLimit: x.continuationLimit as number })) return refuse('CONTINUATION', 'REFUSED_BINDING_INVALID');
  }
  // RECOVERY: only the commit of already sealed evidence is left. Integrity-preserving, allowed in every licence state (and for a job that predates the authorisation field).
  if (j.finished) return { allowed: true, workClass: 'RECOVERY', code: 'RECOVERY_ALLOWED' };
  if (!present) return refuse('NEW_PREMIUM', 'REFUSED_NO_AUTHORISATION');   // a consumer never starts or continues premium work it holds no original authorisation for
  const x = a as QueuedAuthorisation;
  if (i.nowMs >= j.deadlineAtMs) return refuse('CONTINUATION', 'REFUSED_AUTHORISATION_EXPIRED');
  if (!isInt(j.chainPushes) || j.chainPushes > x.continuationLimit) return refuse('CONTINUATION', 'REFUSED_CONTINUATION_LIMIT');
  const lapse = LAPSE_CODE[i.assessment.reason];
  if (lapse !== undefined) return refuse('CONTINUATION', lapse);
  return { allowed: true, workClass: 'CONTINUATION', code: 'CONTINUATION_ALLOWED' };
}
