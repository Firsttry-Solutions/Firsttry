/**
 * Collection admission (contract C2 `requestCollection`): decides whether a manual or scheduled collection request becomes a job.
 *
 *   ACCEPTED | DUPLICATE | REFUSED_WAITING_QUOTA | REFUSED_COOLDOWN | REFUSED_DISABLED | REFUSED_DELETION_IN_PROGRESS
 *   (plus REFUSED_UNAUTHORISED, REFUSED_UNLICENSED, REFUSED_ACTIVE_JOB, REFUSED_INVALID)
 *
 * Order matters and is pinned by tests: validate input; (manual) authorise server-side with the AuthDecision contract BEFORE anything is read; return the existing
 * job for a duplicate (a double click or a duplicate scheduled invocation must get the SAME job, even if switches changed since); kill switches; deletion in
 * progress; licence (scheduled); quota wait or hourly cap (manual runs are refused while the installation waits for quota: SCALE AC8); cooldown (manual full);
 * claim the single active slot of the context kind with a compare-and-set; create the job record create-only.
 * A crash between the claim and the create leaves a DANGLING claim (claimant has no record or is terminal) that the next admission replaces. Nothing here is
 * idempotent only by luck: the job id is derived from its inputs, the claim and the create are both conditional writes.
 * No business decision is made in a UI: the caller passes server-derived facts (AuthDecision, EntitlementState, flags) and gets a value back.
 */
import { NO_ACTOR, type ActorRef } from '../actorRef';
import { sha256Hex, parseUtcIso } from '../canonical';
import type { AuditEvent, AuthDecision, Clock, EntitlementState } from '../sharedContracts';
import { createJobRecord, isTerminalState, type CollectionKind, type JobRecord, COLLECTION_KINDS } from './jobModel';
import { initialCheckpoint, type ProgressKey } from './checkpoint';
import { claimActive, noteManualFull, releaseActive, type InstallationControl } from './installationControl';
import { unreadableIsDead, type JobStore } from './jobStore';
import { COLLECTION_POLICY, SIZE_CLASS_POLICY, msOf, utcHourKey, type SizeClassName } from './policy';
import { hashedJitterMs } from './jitter';
import type { QueuedAuthorisation } from './queuedAuthorisation';

export interface ControlFlags { readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean; /** Administrator hourly point cap: can only LOWER the size-class safety cap (never raise it); null/absent = no administrator cap. */ readonly maxPointsPerHour?: number | null }
export interface DatasetPlanLite { readonly datasets: readonly ProgressKey[]; readonly notAttempted: ReadonlyArray<{ readonly kind: ProgressKey; readonly reason: string }> }

export type AdmissionRequest =
  | { readonly source: 'MANUAL'; readonly clientRequestId: string; readonly collectionKind: CollectionKind; readonly auth: AuthDecision; readonly actor: ActorRef }
  | { readonly source: 'SCHEDULED'; readonly scheduleKey: string; readonly slotStartUtc: string; readonly collectionKind: CollectionKind; readonly entitlement: EntitlementState; /** R76f: the original authorisation minted from FRESH active evidence; without it a scheduled job is never admitted (NEW_PREMIUM needs it). */ readonly authorisation: QueuedAuthorisation | null };

export interface AdmissionDeps {
  readonly store: JobStore;
  readonly clock: Clock;
  readonly tenantSlot: string;
  flags(): Promise<ControlFlags>;
  deletionInProgress(): Promise<boolean>;
  /** The coverage-aware plan for the context (planner.ts), computed server-side. */
  planFor(contextKind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', collectionKind: CollectionKind): DatasetPlanLite;
  sizeClass(): SizeClassName;
}

export type AdmissionResult =
  | { readonly status: 'ACCEPTED'; readonly job: JobRecord; readonly audit: AuditEvent }
  | { readonly status: 'DUPLICATE'; readonly job: JobRecord }
  | { readonly status: 'REFUSED_WAITING_QUOTA'; readonly resumeAfterMs: number }
  | { readonly status: 'REFUSED_COOLDOWN'; readonly nextAllowedAtMs: number }
  | { readonly status: 'REFUSED_DISABLED' }
  | { readonly status: 'REFUSED_DELETION_IN_PROGRESS' }
  | { readonly status: 'REFUSED_UNAUTHORISED'; readonly audit: AuditEvent }
  | { readonly status: 'REFUSED_UNLICENSED' }
  | { readonly status: 'REFUSED_ACTIVE_JOB'; readonly jobId: string }
  | { readonly status: 'REFUSED_INVALID'; readonly errors: string[] };

const CLIENT_REQUEST = /^[A-Za-z0-9._-]{8,64}$/;
const SCHEDULE_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const SLOT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function audit(kind: string, now: number, actor: ActorRef, outcome: AuditEvent['outcome'], reason: string | null, subject: string | null, capability: AuditEvent['capability']): AuditEvent {
  return { eventId: `evt_${sha256Hex(`${kind}|${subject ?? ''}|${now}|${outcome}|${reason ?? ''}`).slice(0, 32)}`, occurredAtUtc: new Date(now).toISOString(), kind, actor, capability, outcome, subjectRef: subject, evidenceContentHash: null, reasonCode: reason };
}

/** Read-only: the job that currently blocks a new job of this context kind, or null (no claim, our own claim, or a dangling claim: missing, terminal or corrupt claimant). */
async function activeBlocker(store: JobStore, control: InstallationControl, kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', jobId: string, nowMs: number): Promise<string | null> {
  const cur = control.active[kind];
  if (cur === null || cur === jobId) return null;
  const j = await store.inspectJob(cur);
  if (j.status === 'CORRUPT') return unreadableIsDead(j, cur, control, nowMs) ? null : cur;   // an unreadable job still holds its claim while its own row says its lease is live
  return j.status === 'OK' && !isTerminalState((j.job as JobRecord).state) ? cur : null;
}

/** Claim the active slot with a bounded compare-and-set loop; returns null when claimed (or already ours), else the blocking job id. */
async function claimSlot(store: JobStore, kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', jobId: string, nowMs: number): Promise<string | null> {
  for (let i = 0; i < 4; i++) {
    const control = await store.getControl();
    const cur = control.active[kind];
    let dangling = false;
    if (cur !== null && cur !== jobId) {
      // A claimant that is missing, terminal or CORRUPT (a record that fails validation can never progress) is dangling and is replaced.
      const j = await store.inspectJob(cur);
      dangling = j.status === 'CORRUPT' ? unreadableIsDead(j, cur, control, nowMs) : j.status !== 'OK' || isTerminalState((j.job as JobRecord).state);
    }
    const r = claimActive(control, kind, jobId, dangling);
    if (!r.ok) return r.heldBy ?? 'UNKNOWN';
    if (r.control === control) return null;
    const cas = await store.casControl(control.version, r.control);
    if (cas.ok) return null;
  }
  throw new Error('ADMISSION_CONTROL_CONTENTION');
}

/** Release the active slot of a terminal job (compare-and-set loop). A crash before this leaves a dangling claim that admission recovers. */
export async function releaseActiveSlot(store: JobStore, job: Pick<JobRecord, 'jobId' | 'contextKind'>): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const control = await store.getControl();
    const r = releaseActive(control, job.contextKind, job.jobId);
    if (r.ok && r.control === control) return;
    if (r.ok && (await store.casControl(control.version, r.control)).ok) return;
  }
  throw new Error('ADMISSION_CONTROL_CONTENTION');
}

export async function requestCollection(deps: AdmissionDeps, req: AdmissionRequest): Promise<AdmissionResult> {
  const now = msOf(deps.clock);
  if (!req || (req.source !== 'MANUAL' && req.source !== 'SCHEDULED') || !COLLECTION_KINDS.includes(req.collectionKind)) return { status: 'REFUSED_INVALID', errors: ['REQUEST_SHAPE'] };
  const errors: string[] = [];
  if (req.source === 'MANUAL') {
    if (typeof req.clientRequestId !== 'string' || !CLIENT_REQUEST.test(req.clientRequestId)) errors.push('CLIENT_REQUEST_ID_INVALID');
  } else {
    if (typeof req.scheduleKey !== 'string' || !SCHEDULE_KEY.test(req.scheduleKey)) errors.push('SCHEDULE_KEY_INVALID');
    if (typeof req.slotStartUtc !== 'string' || !SLOT.test(req.slotStartUtc) || parseUtcIso(req.slotStartUtc) === null) errors.push('SLOT_START_INVALID');
  }
  if (errors.length > 0) return { status: 'REFUSED_INVALID', errors };

  // 1. Authorisation comes first, from the server-derived decision only. A denial is audited; nothing else is read.
  if (req.source === 'MANUAL') {
    const a = req.auth;
    if (!a || a.allow !== true || a.capability !== 'COLLECT') {
      const reason = a && a.allow === false ? (a as { reason: string }).reason : 'NO_IDENTITY';
      return { status: 'REFUSED_UNAUTHORISED', audit: audit('COLLECTION_REQUEST_DENIED', now, req.actor ?? NO_ACTOR, 'DENIED', reason, null, 'COLLECT') };
    }
  }
  const contextKind = req.source === 'MANUAL' ? 'ADMIN_INITIATED' : 'SCHEDULED_APP';
  const plan = deps.planFor(contextKind, req.collectionKind);
  const trigger = req.source === 'MANUAL' ? ({ kind: 'MANUAL', clientRequestId: req.clientRequestId } as const) : ({ kind: 'SCHEDULED', scheduleKey: req.scheduleKey, slotStartUtc: req.slotStartUtc } as const);
  const build = createJobRecord({
    tenantSlot: deps.tenantSlot, trigger, collectionKind: req.collectionKind, nowMs: now, plan,
    checkpoint: (jobId, planHash) => initialCheckpoint(jobId, planHash, { collect: plan.datasets, notAttempted: plan.notAttempted }),
    startAfterMs: req.source === 'SCHEDULED' ? now + hashedJitterMs(deps.tenantSlot, `start:${req.slotStartUtc}`, COLLECTION_POLICY.startJitterMaxMs) : undefined,
    ...(req.source === 'SCHEDULED' && req.authorisation ? { authorisation: req.authorisation } : {}),
  });
  if (!build.ok) return { status: 'REFUSED_INVALID', errors: build.errors ?? ['JOB_BUILD_FAILED'] };
  const candidate = build.value;

  // 2. Duplicate: the same inputs map to the same job id. Return the stored job even if it is terminal or switches changed since.
  const existing = await deps.store.inspectJob(candidate.jobId);
  if (existing.status === 'CORRUPT') return { status: 'REFUSED_INVALID', errors: ['EXISTING_JOB_RECORD_CORRUPT'] };
  if (existing.status === 'OK') return { status: 'DUPLICATE', job: existing.job as JobRecord };

  // 3. Kill switches, deletion, licence.
  const flags = await deps.flags();
  if (!flags.collectionEnabled || (req.source === 'SCHEDULED' && !flags.scheduleEnabled)) return { status: 'REFUSED_DISABLED' };
  if (await deps.deletionInProgress()) return { status: 'REFUSED_DELETION_IN_PROGRESS' };
  if (req.source === 'SCHEDULED' && ((req.entitlement !== 'LICENSED' && req.entitlement !== 'TRIAL') || !req.authorisation)) return { status: 'REFUSED_UNLICENSED' };

  // 4. Quota: a manual run is refused while the installation waits for quota or has spent its hour (the administrator sees the resume time).
  const control: InstallationControl = await deps.store.getControl();
  // An already running collection of this context is the most useful answer, so it is reported before quota and cooldown (the claim below re-checks it atomically).
  const running = await activeBlocker(deps.store, control, contextKind, candidate.jobId, now);
  if (running !== null) return { status: 'REFUSED_ACTIVE_JOB', jobId: running };
  if (req.source === 'MANUAL') {
    if (now < control.quota.stopUntilMs) return { status: 'REFUSED_WAITING_QUOTA', resumeAfterMs: control.quota.stopUntilMs };
    const policy = SIZE_CLASS_POLICY[deps.sizeClass()];
    if (control.quota.windowKey === utcHourKey(now) && control.quota.pointsSpent >= policy.hourlyPointCap) {
      return { status: 'REFUSED_WAITING_QUOTA', resumeAfterMs: (Math.floor(now / 3_600_000) + 1) * 3_600_000 };
    }
    if (req.collectionKind === 'FULL' && policy.manualFullCooldownMs !== null && control.lastManualFullAtMs !== null && now < control.lastManualFullAtMs + policy.manualFullCooldownMs) {
      return { status: 'REFUSED_COOLDOWN', nextAllowedAtMs: control.lastManualFullAtMs + policy.manualFullCooldownMs };
    }
  }

  // 5. Single active job per context kind, then the create-only write.
  const blocker = await claimSlot(deps.store, contextKind, candidate.jobId, now);
  if (blocker !== null) return { status: 'REFUSED_ACTIVE_JOB', jobId: blocker };
  const created = await deps.store.createJob(candidate);
  if (!created.created) return { status: 'DUPLICATE', job: created.existing };
  if (req.source === 'MANUAL' && req.collectionKind === 'FULL') {
    for (let i = 0; i < 4; i++) {
      const c = await deps.store.getControl();
      const r = noteManualFull(c, now);
      if (r.ok && (await deps.store.casControl(c.version, r.control)).ok) break;
    }
  }
  return { status: 'ACCEPTED', job: candidate, audit: audit('JOB_ADMITTED', now, req.source === 'MANUAL' ? req.actor : NO_ACTOR, 'ALLOWED', null, candidate.jobId, req.source === 'MANUAL' ? 'COLLECT' : null) };
}
