/**
 * Schedule runtime (R66 integration B): what the hourly scheduled trigger does. The trigger is a WAKE-UP and a safety net, never a unit of truth (SCALE 1.1): it decides
 * whether anything is due, admits at most one scheduled job per slot, wakes or expires jobs, and keeps the run ledger. It reads job records and the ledger only: it makes NO Jira
 * call and holds NO administrator authority (a scheduled invocation has no user).
 *
 * Order (each step pinned by a test):
 *   1. flags (one entity read). `collectionEnabled` false => KILL_SWITCH. `scheduleEnabled` false (the DEFAULT: an administrator opt-in) => NOT_OPTED_IN. Both return before any
 *      collection, job, ledger record, Jira call or optional feature (R76: only ESSENTIAL maintenance of data the installation already holds runs, see pumpMaintenance.ts).
 *   2. licence through the shared mapper (`scheduledRunGate`, server context only). UNLICENSED or UNKNOWN => zero Jira calls, zero jobs, and ONE SCHEDULE_RUN ledger record per UTC
 *      day (idempotent key: a second pump of the day collides create-only), <= 512 bytes. Whether a scheduled invocation carries `license` is UNVERIFIED: absent means unlicensed.
 *   3. deletion in progress => skip. 4. job upkeep: wake due or stalled scheduled jobs, expire jobs past their deadline, heal control claims (Lane 2 `planPump`).
 *   5. the installation's hashed slot: if due and not attempted, admit through `requestCollection` (kill switches, licence, deletion, active-job, create-only job id), write the
 *      slot's ledger record STARTED, and push the first wake. 6. ledger upkeep: a terminal job closes its slot (COMPLETE / FAILED), a stale STARTED becomes INTERRUPTED, a missed slot
 *      is recorded as SKIPPED(MISSED_SLOT); health (`analyzeRunLedger`) gates admission when the circuit breaker is open.
 * Slot configuration (frequency DAILY, kind SHALLOW) is the Lane 2 default: persisting a changed schedule needs a `schedule` control record name in the shared storage registry (requested).
 */
import type { EntitlementState } from '../../domain/enterprise/sharedContracts';
import { SYSTEM_JOB_ACTOR } from '../../domain/enterprise/actorRef';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { createGovernanceRecord, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { lineageHeadKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { sha256Hex } from '../../domain/enterprise/canonical';
import type { AuditEvent, Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { classifyEntitlement, readLicenseFromRequest } from '../../domain/enterprise/entitlement';
import { normaliseLicenceEvidence, type LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { mintOriginalAuthorisation } from '../../domain/enterprise/collection/queuedAuthorisation';
import { clearLicenceContext, noteLicenceContext } from './pumpStatus';
import { scheduledRunGate, skippedUnlicensedLedgerEntry } from '../../domain/enterprise/assurance/licensing';
import { requestCollection, releaseActiveSlot, type AdmissionDeps, type DatasetPlanLite } from '../../domain/enterprise/collection/admission';
import { buildRunLedgerRecord, assignSlot, analyzeRunLedger, ledgerHeads, isSlotDue, latestSlotStart, slotIdOf, DEFAULT_SCHEDULE_CONFIG, LEDGER_VALIDATORS, type RunLedgerPayload, type SchedulerHealth } from '../../domain/enterprise/collection/scheduling';
import { COLLECTION_POLICY, DAY_MS, msOf, type CollectionPlatformLimits, type SizeClassName } from '../../domain/enterprise/collection/policy';
import { planPump, wakeFor, wakeDelaySeconds, type QueueAdapter, type WakeEvent } from '../../domain/enterprise/collection/queueAdapter';
import { transitionJob } from '../../domain/enterprise/collection/jobStateMachine';
import { healControl } from '../../domain/enterprise/collection/runner';
import { isTerminalState, type JobRecord } from '../../domain/enterprise/collection/jobModel';
import type { EntityJobStore } from './jobEntityStore';
import { unreadableIsDead } from '../../domain/enterprise/collection/jobStore';
import { isStoredSchemaIncompatible } from './jobEntityStore';
import { DEFAULT_FLAGS } from '../../domain/enterprise/collection/controlFlags';
import { isAlreadyExists } from '../kvlock';
import { featuresOf, type FeatureSwitches } from '../../domain/enterprise/collection/controlFlags';

export const SCHEDULE_KEY = 'collect-v1';
const LOOKBACK_SLOTS = 12;
const STARTED_STALE_AFTER_MS = COLLECTION_POLICY.scheduledMaxAgeMs + 6 * 3_600_000;

export interface ScheduleDeps {
  readonly store: EntityJobStore;
  readonly kv: KvStore;
  readonly clock: Clock;
  readonly queue: QueueAdapter;
  readonly limits: CollectionPlatformLimits;
  /** Opaque per-installation label (a hash, never a cloud id read from a request). */
  readonly tenantSlot: string;
  /** The `license` value of the server-side invocation context (UNVERIFIED that a scheduled context carries it). */
  readonly licenseRaw: unknown;
  /** R76f: REQUIRED licence evidence (value + freshness + provenance). There is no default: STALE / MISSING / UNAVAILABLE evidence admits no new run and runs no paid maintenance; only upkeep of already authorised jobs runs. */
  readonly licenceEvidence: LicenceEvidence;
  sizeClass(): SizeClassName;
  /** Kind of the scheduled job. Default SHALLOW (the shipped behaviour). FULL is for the harness proof of an unattended deep collection and is not wired in production. */
  readonly scheduleCollectionKind?: 'SHALLOW' | 'FULL';
  deletionInProgress(): Promise<boolean>;
  planFor(contextKind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', kind: 'SHALLOW' | 'FULL'): DatasetPlanLite;
  emitAudit?(e: AuditEvent): Promise<void>;
  /** R67: system maintenance run after job upkeep (publication drafts, exception expiry, re-evaluation, recurrences). Receives the entitlement the pump established. */
  maintenance?(entitlement: EntitlementState, mode?: MaintenanceMode): Promise<ReadonlyArray<{ step: string; status: string; detail: string }>>;
}
/** R76: what the administrator allowed this invocation. `optedIn: false` = the installation never opted in to scheduled monitoring (or the collection kill switch is on): ONLY essential maintenance may run. */
export interface MaintenanceMode { readonly optedIn: boolean; readonly features: FeatureSwitches }

export type PumpOutcomeName = 'KILL_SWITCH' | 'NOT_OPTED_IN' | 'UNLICENSED' | 'DELETION_IN_PROGRESS' | 'STORED_SCHEMA_INCOMPATIBLE' | 'RAN';
export interface SchedulePumpReport {
  readonly outcome: PumpOutcomeName;
  readonly woken: number;
  readonly expired: number;
  readonly admission: string | null;
  readonly slot: string | null;
  readonly health: SchedulerHealth | null;
  readonly ledgerRecords: number;
  readonly queueBlocked: boolean;
  readonly audit: AuditEvent[];
  readonly maintenance?: ReadonlyArray<{ step: string; status: string; detail: string }>;
  /** R76d: the scheduled context carried no licence value; paid scheduled work was skipped and the status record shows LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT (RECORD_FAILED = the disclosure itself could not be written; never hidden). */
  readonly licenceContext?: 'ABSENT_RECORDED' | 'ABSENT_UNCHANGED' | 'ABSENT_RECORD_FAILED';
  /** R76f: a licence value was seen in the scheduled context: the recorded condition was RECOVERED (cleared), or the recovery write failed (the condition stays visible and is retried next pump). */
  readonly licenceContextRecovery?: 'RECOVERED' | 'RECOVERY_FAILED';
  /** Job records this version cannot read (code only, one entry per record seen this run). They were skipped and never written; the run went on. */
  readonly unreadable?: ReadonlyArray<{ readonly code: string }>;
}
const report = (o: PumpOutcomeName, extra: Partial<SchedulePumpReport> = {}): SchedulePumpReport => ({ outcome: o, woken: 0, expired: 0, admission: null, slot: null, health: null, ledgerRecords: 0, queueBlocked: false, audit: [], ...extra });
const iso = (ms: number): string => new Date(ms).toISOString();

// ---- run ledger over the KvStore -------------------------------------------------------------------------------------------------------------------

const headId = (slot: string): string => `s_${sha256Hex(`${SCHEDULE_KEY}|${slot}`).slice(0, 32)}`;
interface Head { recordId: string; contentHash: string }

export class RunLedger {
  constructor(private readonly kv: KvStore, private readonly clock: Clock) {}
  private async readRecord(recordId: string): Promise<GovernanceRecord | null> {
    const v = await this.kv.get(recordKey('SCHEDULE_RUN', recordId));
    if (v === undefined) return null;
    const r = validateGovernanceRecord(v, { payloadValidators: LEDGER_VALIDATORS });
    return r.ok ? r.value : null;
  }
  /** The chain of one slot, newest first, followed through the `supersedes` pointers from the head pointer. */
  private headSlots: Set<string> | null = null;
  private readonly chains = new Map<string, GovernanceRecord[]>();   // per instance (one pump invocation): a slot chain is read once; an append of that slot drops it
  async chain(slot: string): Promise<GovernanceRecord[]> {
    const cached = this.chains.get(slot); if (cached) return cached;
    // One key listing tells which slots have a head; a slot without one is not read at all (an idle installation reads no head).
    if (this.headSlots === null) { const set = new Set<string>(); const prefix = lineageHeadKey('SCHEDULE_RUN', 'x').slice(0, -1); let cur: string | null = null; do { const pg = await this.kv.list(prefix, cur, 50); for (const k of pg.keys) set.add(k); cur = pg.nextCursor; } while (cur !== null); this.headSlots = set; }
    if (!this.headSlots.has(lineageHeadKey('SCHEDULE_RUN', headId(slot)))) { this.chains.set(slot, []); return []; }
    const head = (await this.kv.get(lineageHeadKey('SCHEDULE_RUN', headId(slot)))) as Head | undefined;
    const out: GovernanceRecord[] = [];
    let id: string | null = head?.recordId ?? null;
    for (let i = 0; id !== null && i < 12; i++) {
      const r = await this.readRecord(id);
      if (!r) break;
      out.push(r);
      id = r.supersedes ? r.supersedes.recordId : null;
    }
    this.chains.set(slot, out);
    return out;
  }
  async append(slot: string, status: RunLedgerPayload['status'], extra: { reason?: string | null; jobId?: string | null; runCompleteness?: 'COMPLETE' | 'PARTIAL' | null; collectionKind?: 'SHALLOW' | 'FULL' } = {}): Promise<GovernanceRecord | null> {
    this.chains.delete(slot);
    const prev = (await this.chain(slot))[0] ?? null;
    const built = buildRunLedgerRecord({ scheduleKey: SCHEDULE_KEY, slotStartUtc: slot, status, collectionKind: extra.collectionKind ?? 'SHALLOW', createdAtUtc: iso(msOf(this.clock)), reason: extra.reason ?? null, jobId: extra.jobId ?? null, runCompleteness: extra.runCompleteness ?? null, previous: prev });
    if (!built.ok) return null;   // an illegal status change (for example closing an already closed slot) writes nothing: the existing record stands
    const rec = built.value;
    try { await this.kv.set(recordKey('SCHEDULE_RUN', rec.recordId), rec, { ttl: ttlFor('SCHEDULE_RUN'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
    await this.kv.set(lineageHeadKey('SCHEDULE_RUN', headId(slot)), { recordId: rec.recordId, contentHash: rec.contentHash } satisfies Head, { ttl: ttlFor('LINEAGE_HEAD') });
    this.chains.delete(slot); this.headSlots?.add(lineageHeadKey('SCHEDULE_RUN', headId(slot)));
    return rec;
  }
  /** All records of the most recent `n` slots (for `analyzeRunLedger`). */
  async recent(nowMs: number, assignment: ReturnType<typeof assignSlot>, n: number): Promise<GovernanceRecord[]> {
    const out: GovernanceRecord[] = [];
    let probe = latestSlotStart(nowMs, assignment);
    for (let i = 0; i < n; i++, probe -= assignment.periodDays * DAY_MS) out.push(...(await this.chain(slotIdOf(probe))));
    return out;
  }
}

/**
 * R77 P08: the scheduled-run outcomes the ledger actually holds, for the period-coverage section. Every slot head is read (no tenant slot assignment is needed, so a wrong assignment can never invent
 * missing slots); `observedFromUtc` is the EARLIEST slot found (nothing is said about earlier time: records expire and a ledger starts when scheduling was enabled). More heads than `maxHeads` => null
 * (no statement). A record that cannot be read or has an unknown status THROWS: the caller reports a read failure, never a partial history.
 */
export async function readScheduledOutcomes(kv: KvStore, maxHeads = 400): Promise<{ observedFromUtc: string | null; slots: Array<{ slotStartUtc: string; status: string }> } | null> {
  const prefix = lineageHeadKey('SCHEDULE_RUN', 'x').slice(0, -1); const keys: string[] = []; let cur: string | null = null;
  do { const pg = await kv.list(prefix, cur, 50); keys.push(...pg.keys); cur = pg.nextCursor; if (keys.length > maxHeads) return null; } while (cur !== null);
  const slots: Array<{ slotStartUtc: string; status: string }> = [];
  for (const k of keys) {
    const head = await kv.get(k) as Head | undefined; if (!head || typeof head.recordId !== 'string') throw new Error('LEDGER_HEAD_UNREADABLE');
    const v = await kv.get(recordKey('SCHEDULE_RUN', head.recordId)); const r = v === undefined ? null : validateGovernanceRecord(v, { payloadValidators: LEDGER_VALIDATORS });
    if (!r || !r.ok) throw new Error('LEDGER_RECORD_UNREADABLE');
    const p = r.value.payload as unknown as RunLedgerPayload;
    if (!['PLANNED', 'STARTED', 'COMPLETE', 'FAILED', 'SKIPPED', 'INTERRUPTED'].includes(p.status) || parseUtcIso(p.slotStartUtc) === null) throw new Error('LEDGER_RECORD_UNSUPPORTED');
    slots.push({ slotStartUtc: p.slotStartUtc, status: p.status });
  }
  slots.sort((a, b) => (a.slotStartUtc < b.slotStartUtc ? -1 : 1));
  return { observedFromUtc: slots[0]?.slotStartUtc ?? null, slots };
}

/** One SKIPPED_UNLICENSED record per UTC day (the idempotency key makes a second write a replay). */
export async function writeSkippedUnlicensed(kv: KvStore, nowMs: number): Promise<'WRITTEN' | 'REPLAY'> {
  const e = skippedUnlicensedLedgerEntry(nowMs);
  const day = e.payload.day;
  const rec = createGovernanceRecord({ kind: e.kind, idempotencyKey: e.idempotencyKey, createdAtUtc: `${day}T00:00:00.000Z`, actor: SYSTEM_JOB_ACTOR, payload: { ...e.payload } });
  if (!rec.ok) throw new Error(`SKIP_RECORD_INVALID:${rec.errors[0]}`);
  try { await kv.set(recordKey('SCHEDULE_RUN', rec.value.recordId), rec.value, { ttl: ttlFor('SCHEDULE_RUN'), failIfExists: true }); return 'WRITTEN'; } catch (err) { if (!isAlreadyExists(err)) throw err; return 'REPLAY'; }
}

/** Closes the slot of a TERMINAL scheduled job in the ledger (COMPLETE or FAILED). Idempotent: an already closed slot writes nothing. */
export async function closeLedgerFor(ledger: RunLedger, job: JobRecord): Promise<boolean> {
  if (job.trigger.kind !== 'SCHEDULED' || !isTerminalState(job.state)) return false;
  const ok = job.state === 'COMMITTED';
  return (await ledger.append(job.trigger.slotStartUtc, ok ? 'COMPLETE' : 'FAILED', { jobId: job.jobId, reason: ok ? null : (job.terminalReason ?? 'FAILED').slice(0, 100), runCompleteness: ok ? (job.terminalReason === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL') : null, collectionKind: job.collectionKind })) !== null;
}

/** The newest COMPLETE run of the scheduled ledger other than `excludeJobId` (the previous comparable COMMITTED run of the same context). */
export async function previousCommittedRunId(ledger: RunLedger, nowMs: number, tenantSlot: string, excludeJobId: string): Promise<string | null> {
  const recs = await ledger.recent(nowMs, assignSlot(tenantSlot, DEFAULT_SCHEDULE_CONFIG.frequency), LOOKBACK_SLOTS);
  const done = recs.filter((r) => { const p = r.payload as unknown as RunLedgerPayload; return p.status === 'COMPLETE' && p.jobId !== null && p.jobId !== excludeJobId; }).sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : -1));
  return done.length > 0 ? ((done[0].payload as unknown as RunLedgerPayload).jobId as string) : null;
}

// ---- the pump ---------------------------------------------------------------------------------------------------------------------------------

export async function runScheduledPump(d: ScheduleDeps): Promise<SchedulePumpReport> {
  const now = msOf(d.clock);
  // REL-24: the ONE installation control record and the ONE flags record (no lifetime, never replaced) written by another version: start nothing and write nothing, say so (code only), and go on with the essential maintenance of what is already held (retention, expiry; export and delete-all never needed these records).
  let flags: Awaited<ReturnType<typeof d.store.getFlags>> = DEFAULT_FLAGS; let incompatible: string | null = null;
  try { flags = await d.store.getFlags(); } catch (e) { if (!isStoredSchemaIncompatible(e)) throw e; incompatible = /FLAGS/.test((e as Error).message) ? 'FLAGS_UNREADABLE_BY_THIS_VERSION' : 'CONTROL_UNREADABLE_BY_THIS_VERSION'; }
  const features = featuresOf(flags);
  // R76: a deletion in progress stops EVERYTHING that writes, including the licence-lapse ledger record and ALL maintenance (essential included), so it is checked before any of them.
  if (await d.deletionInProgress()) return report('DELETION_IN_PROGRESS');
  const evidence = normaliseLicenceEvidence(d.licenceEvidence);   // absent / malformed evidence is UNAVAILABLE, never FRESH
  const freshness = evidence.status;
  const assessment = classifyEntitlement(readLicenseFromRequest({ context: { license: evidence.raw } }), now, freshness);   // pure: no I/O
  // R76: an installation that never opted in (or whose collection kill switch is on) gets NO optional work: no collection, no Jira call, no job, no ledger record, no notification, no analysis. ESSENTIAL maintenance
  // (retention, recovery of interrupted publications, exception expiry, history anchoring: data it already holds) still runs, behind cheap idle probes, so stored evidence keeps being looked after.
  const essentialOnly = async (outcome: PumpOutcomeName): Promise<SchedulePumpReport> => { const maintenance = d.maintenance ? await d.maintenance(assessment.state, { optedIn: false, features }) : undefined; return report(outcome, maintenance ? { maintenance } : {}); };
  if (incompatible !== null) { const r0 = await essentialOnly('STORED_SCHEMA_INCOMPATIBLE'); return { ...r0, unreadable: [{ code: incompatible }] }; }
  if (!flags.collectionEnabled) return essentialOnly('KILL_SWITCH');
  if (!flags.scheduleEnabled) return essentialOnly('NOT_OPTED_IN');

  // R76f: a licence value in the scheduled context (any state) is the RECOVERY of LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT: one status read, a write only when the condition is recorded. A failure here leaves the condition visible.
  let recovery: SchedulePumpReport['licenceContextRecovery'];
  if (evidence.raw !== undefined) { try { recovery = (await clearLicenceContext(d.kv, now)) === 'RECOVERED' ? 'RECOVERED' : undefined; } catch { recovery = 'RECOVERY_FAILED'; } }   // the condition then simply stays unresolved and visible
  const gate = scheduledRunGate({ serverContext: { license: evidence.raw }, nowMs: now, observation: null, config: { lapseGraceMs: 0, transitionNoticeMs: 0 }, freshness });
  // R76: a stale-but-active licence (reason LICENCE_STALE) may continue previously authorised work but never starts new paid work (licenceFreshness.ts): the pump carries on below with
  // no new admission, and maintenance receives state UNKNOWN so every PAID step is skipped while the free-floor steps still run.
  // R76f: MISSING and UNAVAILABLE evidence take the UNLICENSED path below (no admission, no wake, one ledger record per day, LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT disclosed); only STALE keeps upkeep. A job the pump already
  // authorised is then neither woken nor expired by this pump until evidence returns (the consumer's own chain continues under its durable authorisation; the pump expires it at its deadline once evidence is back).
  const staleContinuation = !gate.run && assessment.reason === 'LICENCE_STALE';
  if (!gate.run && !staleContinuation) {
    await writeSkippedUnlicensed(d.kv, now);
    let licenceContext: SchedulePumpReport['licenceContext'];
    if (evidence.raw === undefined) { try { licenceContext = (await noteLicenceContext(d.kv, now)) === 'RECORDED' ? 'ABSENT_RECORDED' : 'ABSENT_UNCHANGED'; } catch { licenceContext = 'ABSENT_RECORD_FAILED'; } }
    // R76: licence lapse stops PAID work only. The free-floor integrity steps (history reconciliation, draft recovery, exception expiry) still run: runPumpMaintenance skips every PAID step on this state.
    // No collection is admitted, no job is woken, no Jira call is made on this path.
    const maintenance = d.maintenance ? await d.maintenance(assessment.state, { optedIn: true, features }) : undefined;
    return report('UNLICENSED', { ...(maintenance ? { maintenance } : {}), ...(licenceContext ? { licenceContext } : {}), ...(recovery ? { licenceContextRecovery: recovery } : {}) });
  }

  const audit: AuditEvent[] = [];
  let queueBlocked = false;
  const push = async (events: WakeEvent[], delay = 0): Promise<void> => {
    try { for (let i = 0; i < events.length; i += d.limits.queueEventsPerPush) await d.queue.push(events.slice(i, i + d.limits.queueEventsPerPush), delay > 0 ? { delayInSeconds: delay } : undefined); } catch (e) {
      if ((e as { code?: unknown })?.code === 'QUEUE_DEPENDENCY_NOT_APPROVED') { queueBlocked = true; return; }   // reported in the outcome (never silent); the job stays durable
      throw e;
    }
  };

  // 4. job upkeep (scheduled jobs only are woken: an administrator job needs an administrator driver; every job may expire)
  const jobs = await d.store.listActiveJobs(200);
  const events: WakeEvent[] = []; let expired = 0; const unreadable: Array<{ code: string }> = [];
  for (const a of planPump(jobs, now, 50)) {
    if (a.type === 'WAKE') { const j = jobs.find((x) => x.jobId === a.event.jobId); if (j && j.contextKind === 'SCHEDULED_APP') events.push(a.event); continue; }
    const insp = await d.store.inspectJob(a.jobId);
    if (insp.status === 'CORRUPT') { unreadable.push({ code: insp.code }); continue; }   // one unreadable record never stops the rest: skipped, named by its code only, never written
    const job = insp.status === 'OK' ? insp.job as JobRecord : null;
    if (job === null) continue;
    const r = transitionJob(job, { type: 'EXPIRE', nowMs: now, expectedSeq: job.seq });
    if (r.status !== 'APPLIED' || !(await d.store.casJob(job.seq, r.job)).ok) continue;
    audit.push(r.audit); expired++;
    if (d.emitAudit) await d.emitAudit(r.audit);
    await releaseActiveSlot(d.store, r.job);
  }
  await push(events);
  try { await healControl(d.store, now); } catch (e) { if (!isStoredSchemaIncompatible(e)) throw e; const r1 = await essentialOnly('STORED_SCHEMA_INCOMPATIBLE'); return { ...r1, unreadable: [{ code: 'CONTROL_UNREADABLE_BY_THIS_VERSION' }] }; }
  const maintenance = d.maintenance ? await d.maintenance(assessment.state, { optedIn: true, features }) : undefined;

  // 5/6. ledger upkeep, health, slot admission
  const ledger = new RunLedger(d.kv, d.clock);
  const assignment = assignSlot(d.tenantSlot, DEFAULT_SCHEDULE_CONFIG.frequency);
  let ledgerRecords = 0;
  const closeSlots = async (): Promise<void> => {
    let probe = latestSlotStart(now, assignment);
    for (let i = 0; i < LOOKBACK_SLOTS; i++, probe -= assignment.periodDays * DAY_MS) {
      const slot = slotIdOf(probe); const head = (await ledger.chain(slot))[0];
      const p = head ? (head.payload as unknown as RunLedgerPayload) : null;
      if (!p || (p.status !== 'STARTED' && p.status !== 'PLANNED') || p.jobId === null) continue;
      const insp = await d.store.inspectJob(p.jobId);
      if (insp.status === 'CORRUPT') {
        // An unreadable job is named once (its code only) and skipped; when its own row says it is over and the execution slot is no longer held for it, its slot closes as INTERRUPTED(JOB_UNREADABLE). The job record is never written.
        unreadable.push({ code: insp.code });
        if (p.status === 'STARTED' && unreadableIsDead(insp, p.jobId, await d.store.getControl(), now) && (await ledger.append(slot, 'INTERRUPTED', { reason: 'JOB_UNREADABLE', jobId: p.jobId }))) ledgerRecords++;
        continue;
      }
      const job = insp.status === 'OK' ? (insp.job as JobRecord) : null;
      if (job === null || !isTerminalState(job.state)) continue;
      if (await closeLedgerFor(ledger, job)) ledgerRecords++;
    }
  };
  await closeSlots();
  const records = await ledger.recent(now, assignment, LOOKBACK_SLOTS);
  const firstSlot = records.map((r) => parseUtcIso((r.payload as unknown as RunLedgerPayload).slotStartUtc) as number).sort((a, b) => a - b)[0];
  const enabledSinceMs = firstSlot ?? latestSlotStart(now, assignment);
  const config = { ...DEFAULT_SCHEDULE_CONFIG, enabled: true };
  const health = analyzeRunLedger({ records, config, assignment, nowMs: now, enabledSinceMs, entitlement: assessment.state, killSwitch: { collectionEnabled: flags.collectionEnabled, scheduleEnabled: flags.scheduleEnabled }, startedStaleAfterMs: STARTED_STALE_AFTER_MS });

  let admission: string | null = null; let slot: string | null = null;
  if (!staleContinuation && health.state !== 'BREAKER_OPEN' && health.state !== 'LEDGER_INVALID') {   // stale licence: no new run is admitted
    const heads = ledgerHeads(records).heads;
    const due = isSlotDue({ nowMs: now, assignment, heads, enabledSinceMs });
    slot = due.slotStartUtc;
    if (due.due) {
      const adm: AdmissionDeps = { store: d.store, clock: d.clock, tenantSlot: d.tenantSlot, flags: async () => ({ collectionEnabled: flags.collectionEnabled, scheduleEnabled: flags.scheduleEnabled }), deletionInProgress: d.deletionInProgress, planFor: d.planFor, sizeClass: d.sizeClass };
      const kind = d.scheduleCollectionKind ?? DEFAULT_SCHEDULE_CONFIG.collectionKind;
      const minted = mintOriginalAuthorisation({ evidence, entitlement: assessment, tenantSlot: d.tenantSlot, slotStartUtc: due.slotStartUtc, collectionKind: kind, nowMs: now });   // NEW_PREMIUM: FRESH active evidence only
      const res = await requestCollection(adm, { source: 'SCHEDULED', scheduleKey: SCHEDULE_KEY, slotStartUtc: due.slotStartUtc, collectionKind: kind, entitlement: assessment.state, authorisation: minted.ok ? minted.value : null });
      admission = res.status;
      if (res.status === 'ACCEPTED' || res.status === 'DUPLICATE') {
        const job: JobRecord = res.job;
        if (res.status === 'ACCEPTED') { audit.push(res.audit); if (d.emitAudit) await d.emitAudit(res.audit); }
        if (await ledger.append(due.slotStartUtc, 'STARTED', { jobId: job.jobId, collectionKind: job.collectionKind })) ledgerRecords++;
        if (!isTerminalState(job.state)) await push([wakeFor(job)], wakeDelaySeconds(job.resumeAfterMs, now, d.limits));
      }
    }
  }
  // Recommended ledger records (INTERRUPTED, MISSED_SLOT) are applied AFTER admission and never for the slot admitted now: a first run after opt-in must not be pre-empted by a MISSED record.
  for (const r of health.recommended) if (r.slotStartUtc !== slot && (await ledger.append(r.slotStartUtc, r.status, { reason: r.reason }))) ledgerRecords++;
  return report('RAN', { unreadable, woken: events.length, expired, admission, slot, health, ledgerRecords, queueBlocked, audit, ...(maintenance ? { maintenance } : {}), ...(recovery ? { licenceContextRecovery: recovery } : {}) });
}
