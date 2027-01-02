/**
 * Enterprise resolver module: collection start, job status, collection status/freshness, collection flags (R66 integration B). Exported as `collectionModule`; the coordinator wires it into
 * `modules.ts`. Every handler runs only after the central guard allowed the call (administrator verified server-side; the paid key additionally needs a licence).
 *
 *   ft_startCollectionJob_v1       ADMIN         COLLECT   admission through `requestCollection` (idempotent on clientRequestId, refused while WAITING_QUOTA / cooldown / kill switch /
 *                                                          deletion), then the job is DRIVEN here in the administrator's own invocation (15 s budget) and the status is returned. A job
 *                                                          that needs more time is continued by calling again with the same clientRequestId (a duplicate returns the same job).
 *   ft_getCollectionJobStatus_v1   ADMIN         VIEW_EVIDENCE   state, progress per dataset, resume time, points, last error code of one job.
 *   ft_getCollectionStatus_v1      ADMIN         VIEW_EVIDENCE   per-dataset coverage and freshness of the last committed scheduled run, scheduler health (last success, failures, next expected run),
 *                                                          quota wait, flags, indicators. A stale or partial state never reads as complete.
 *   ft_getFirstResultChecklist_v1   ADMIN         VIEW_EVIDENCE   (FREE floor, stored-evidence read after a lapse) the five-step first-value checklist (installed, first collection, look through findings, first export, check offline), each step marked OBSERVED (stored state) or YOUR_STEP (never marked done); no request to the site, nothing stored.
 *   ft_setCollectionFlags_v1       ADMIN_LICENSED CONFIGURE kill switches, the schedule opt-in (default OFF) and (R76) the per-feature monitoring switches `features`, version compare-and-set, audited.
 *                                                          ft_getCollectionStatus_v1 also returns `monitoring` (server-built switch catalogue and the pump's per-step failure status).
 * Actors are NONE in every audit event: persisting an identity is not approved (the job record carries no actor either).
 */
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { resolveLicenceEvidence } from '../../../domain/enterprise/licenceFreshness';
import { classifyEntitlement, readLicenseSnapshot } from '../../../domain/enterprise/entitlement';
import { requestCollection } from '../../../domain/enterprise/collection/admission';
import { changeFlags } from '../../../domain/enterprise/collection/controlFlags';
import { buildPreflight } from '../../../domain/enterprise/collection/preflight';
import { buildSupportDetails } from '../../../domain/enterprise/collection/supportDetails';
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { buildFirstRunGuide } from '../../../domain/enterprise/collection/firstRun';
import { buildFirstResultChecklist } from '../../../domain/enterprise/collection/firstResult';
import { deepRun, latestRun } from '../../../infra/enterprise/inventoryService';
import { listIndex } from '../../../infra/enterprise/inventoryStore';
import { toJobStatus, collectionStatusView } from '../../../domain/enterprise/collection/status';
import { analyzeRunLedger, assignSlot, DEFAULT_SCHEDULE_CONFIG, latestSlotStart } from '../../../domain/enterprise/collection/scheduling';
import { defaultStalenessRules } from '../../../domain/enterprise/collection/planner';
import { DAY_MS } from '../../../domain/enterprise/collection/policy';
import { isTerminalState, type JobRecord } from '../../../domain/enterprise/collection/jobModel';
import { wakeFor } from '../../../domain/enterprise/collection/queueAdapter';
import type { QueueAdapter } from '../../../domain/enterprise/collection/queueAdapter';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { buildCollectionRuntime, type CollectionPorts } from '../../../infra/enterprise/collectionRuntime';
import { RunLedger, SCHEDULE_KEY } from '../../../infra/enterprise/scheduleRuntime';
import { coverageRecordsOfRun } from '../../../infra/enterprise/collectionEvaluation';
import { attempt } from '../../../shared/outcome';
import { isInvalidVersion, isSingleRecordUnreadable, isStoredSchemaIncompatible } from '../../../infra/enterprise/jobEntityStore';
import { latestCommittedRun } from '../../../infra/enterprise/pumpMaintenance';
import type { RunLedgerPayload } from '../../../domain/enterprise/collection/scheduling';
import { healthConditionsOf, monitoringView, readPumpStatus } from '../../../infra/enterprise/pumpStatus';
import { buildMonitoringHealth } from '../../../domain/enterprise/collection/monitoringHealth';
import { licenceDenialCode } from '../../../domain/enterprise/licenceLapsePolicy';
import { licenceStateClassOf } from '../../../domain/enterprise/collection/monitoringConfigPolicy';
import { featuresOf } from '../../../domain/enterprise/collection/controlFlags';

export type CollectionPortsProvider = (request: unknown, call: EnterpriseCall) => CollectionPorts;
/** An administrator job is driven in this invocation; nothing may wake the (app-only) consumer for it. */
const noWake: QueueAdapter = { push: async () => ({ eventIds: [] }) };
const now = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const bad = (c: EnterpriseCall, code: string, message: string) => ({ ok: false as const, code, message, generatedAtUtc: now(c) });
/**
 * R77-L4: the answer for a stored record written by a NEWER schema (persistent, not an outage). Same envelope shape the gadget renders for refusals (status ERROR, bounded debugCode), with an honest reason, `retryable: false` and recovery guidance.
 * Nothing is read from or written to the record; it is left exactly as found. The internal reason (which record, which field) is not disclosed.
 */
export const STORED_SCHEMA_INCOMPATIBLE = Object.freeze({
  code: 'STORED_SCHEMA_INCOMPATIBLE' as const,
  reason: 'The stored settings or collection control record were written by a newer version of this app, so this version cannot read them. This is not a temporary outage: trying again will not help. Your stored evidence is unchanged.',
  nextStep: 'An administrator can update the app to the latest version (Settings > Apps > Manage apps), or contact support with the time of the attempt. Do not delete data to fix this.',
});
/** REL-24: the ONE control record and the ONE settings record written by another version can never make a handler throw: each collection handler answers with the typed, non-retryable STORED_SCHEMA_INCOMPATIBLE and touches nothing. */
const guardStored = <T extends Record<string, EnterpriseHandler>>(h: T): T => Object.fromEntries(Object.entries(h).map(([n, fn]) => [n, (async (request: unknown, call: EnterpriseCall) => { try { return await (fn as EnterpriseHandler)(request as never, call); } catch (e) { if (isStoredSchemaIncompatible(e)) return schemaIncompatible(call, e); if (isSingleRecordUnreadable(e)) return recordUnreadable(call); throw e; } }) as EnterpriseHandler])) as T;
/** REL-24: either single record is there but not valid, and no newer version is the known cause. Lasting, so never worded as an outage, and no advice to update: support has to look at it. */
const recordUnreadable = (c: EnterpriseCall) => ({ ok: false as const, status: 'ERROR' as const, reason: 'The stored collection settings or control record cannot be read, so no collection starts. This is not a temporary outage: trying again will not help. Your stored evidence is unchanged.', debugCode: 'STORED_RECORD_UNREADABLE', retryable: false, nextStep: 'Contact support with the time of the attempt. Do not delete data to fix this.', generatedAtUtc: now(c) });
const INVALID_VERSION_ANSWER = Object.freeze({
  reason: 'The stored settings or collection control record has a version number that is not valid: a newer version of this app may have written it, or the record is damaged. This is not a temporary outage: trying again will not help. Your stored evidence is unchanged.',
  nextStep: 'An administrator can update the app to the latest version (Settings > Apps > Manage apps). If that does not help, contact support with the time of the attempt. Do not delete data to fix this.',
});
/** REL-24: a newer number is answered as before; a number that is present but not usable gets ONE answer that does not claim it is newer (same code, same recovery guidance). */
const schemaIncompatible = (c: EnterpriseCall, e?: unknown) => ({ ok: false as const, status: 'ERROR' as const, code: STORED_SCHEMA_INCOMPATIBLE.code, reason: isInvalidVersion(e) ? INVALID_VERSION_ANSWER.reason : STORED_SCHEMA_INCOMPATIBLE.reason, debugCode: STORED_SCHEMA_INCOMPATIBLE.code, retryable: false, nextStep: isInvalidVersion(e) ? INVALID_VERSION_ANSWER.nextStep : STORED_SCHEMA_INCOMPATIBLE.nextStep, generatedAtUtc: now(c) });
/** The saved audit trail (bounded read: 5 pages of 100): SEEN only when an ALLOWED evidence-export-opened event is present; NOT_SEEN otherwise (never read as "not done": the trail may be absent or only partly kept); UNREADABLE when it cannot be read. Reads storage only. */
async function exportSeen(call: EnterpriseCall): Promise<'SEEN' | 'NOT_SEEN' | 'UNREADABLE'> {
  if (!call.deps.audit || !call.auth) return 'NOT_SEEN';
  try {
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const pg = await call.deps.audit.page({ tenantId: call.auth.tenantId, cursor, limit: 100 });
      if ('status' in pg) return 'UNREADABLE';
      if (pg.records.some((r) => r.kind === 'EVIDENCE_EXPORT_OPENED' && r.outcome === 'ALLOWED')) return 'SEEN';
      if (pg.nextCursor === null) return 'NOT_SEEN';
      cursor = pg.nextCursor;
    }
  } catch { return 'UNREADABLE'; }
  return 'NOT_SEEN';
}
const good = <T,>(c: EnterpriseCall, data: T) => ({ ok: true as const, data, generatedAtUtc: now(c) });
/** R76f: the invocation's entitlement assessment from the SERVER-SIDE licence port (the same evidence the central guard decided on), with its freshness. Never from the payload. */
const assessmentOf = async (request: unknown, call: EnterpriseCall) => { const ev = await resolveLicenceEvidence(call.deps.license, request); return classifyEntitlement(readLicenseSnapshot(ev.raw), call.deps.clock.nowMs(), ev.status); };
const input = (r: unknown): Record<string, unknown> => { const x = r !== null && typeof r === 'object' ? (r as { payload?: unknown }).payload : undefined; return x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {}; };

export function createCollectionModule(provider: CollectionPortsProvider): EnterpriseResolverModule {
  const startJob: EnterpriseHandler = async (request, call) => {
    const body = input(request);
    if (Object.keys(body).some((k) => k !== 'clientRequestId' && k !== 'collectionKind')) return bad(call, 'INVALID_INPUT', 'Unknown field.');
    const kind = body.collectionKind === undefined ? 'SHALLOW' : body.collectionKind;
    if (kind !== 'SHALLOW' && kind !== 'FULL') return bad(call, 'INVALID_INPUT', 'collectionKind must be SHALLOW or FULL.');
    const ports = provider(request, call);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    // The guard allowed this call for COLLECT before the handler ran (central, server-side); the decision value the admission contract wants is that same allow.
    const res = await requestCollection(rt.admission('ADMIN_INITIATED'), { source: 'MANUAL', clientRequestId: String(body.clientRequestId ?? ''), collectionKind: kind, auth: { allow: true, capability: 'COLLECT' }, actor: NO_ACTOR });
    if (res.status === 'REFUSED_INVALID') return bad(call, 'INVALID_INPUT', res.errors.join(','));
    if (res.status === 'ACCEPTED' || res.status === 'DUPLICATE') {
      if (res.status === 'ACCEPTED' && ports.emitAudit) await ports.emitAudit(res.audit);
      let job = res.job; let driven: string | null = null;
      if (!isTerminalState(job.state)) {
        const rep = await rt.runner.handleWake(wakeFor(job));
        driven = rep.outcome;
        job = (await rt.store.getJob(job.jobId)) ?? job;
      }
      return good(call, { status: res.status, driven, continuation: isTerminalState(job.state) ? null : 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID', job: toJobStatus(job, call.deps.clock.nowMs()), audit: res.status === 'ACCEPTED' ? res.audit : null });
    }
    return good(call, { status: res.status, ...('resumeAfterMs' in res ? { resumeAfterMs: res.resumeAfterMs } : {}), ...('nextAllowedAtMs' in res ? { nextAllowedAtMs: res.nextAllowedAtMs } : {}), ...('jobId' in res ? { jobId: res.jobId } : {}) });
  };

  const jobStatus: EnterpriseHandler = async (request, call) => {
    const id = input(request).jobId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(id)) return bad(call, 'INVALID_INPUT', 'jobId is invalid.');
    const rt = buildCollectionRuntime(provider(request, call), { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    const j = await rt.store.inspectJob(id);
    if (j.status === 'MISSING') return bad(call, 'NOT_FOUND', 'No such job.');
    if (j.status === 'CORRUPT') return bad(call, 'JOB_RECORD_CORRUPT', 'The stored job record failed validation.');
    return good(call, toJobStatus(j.job as never, call.deps.clock.nowMs()));
  };

  const status: EnterpriseHandler = async (request, call) => {
    const ports = provider(request, call);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    const nowMs = call.deps.clock.nowMs();
    let flags: Awaited<ReturnType<typeof rt.store.getFlags>>;
    try { flags = await rt.store.getFlags(); } catch (e) { if (isStoredSchemaIncompatible(e)) return schemaIncompatible(call, e); throw e; }   // R77-L4
    const control = await rt.store.getControl();
    const ledger = new RunLedger(ports.kv, ports.clock);
    const assignment = assignSlot(ports.tenantSlot, DEFAULT_SCHEDULE_CONFIG.frequency);
    const records = await ledger.recent(nowMs, assignment, 12);
    const lastDone = records.filter((r) => (r.payload as unknown as RunLedgerPayload).status === 'COMPLETE').sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : -1))[0];
    const lastRunId = lastDone ? ((lastDone.payload as unknown as RunLedgerPayload).jobId as string) : null;
    const assessment = await assessmentOf(request, call);
    const entitlement = assessment.state;
    const first = records.map((r) => Date.parse((r.payload as unknown as RunLedgerPayload).slotStartUtc)).sort((a, b) => a - b)[0];
    const health = flags.scheduleEnabled ? analyzeRunLedger({ records, config: { ...DEFAULT_SCHEDULE_CONFIG, enabled: true }, assignment, nowMs, enabledSinceMs: first ?? latestSlotStart(nowMs, assignment), entitlement, killSwitch: { collectionEnabled: flags.collectionEnabled, scheduleEnabled: flags.scheduleEnabled }, startedStaleAfterMs: 78 * 3_600_000 }) : null;
    const activeJobs = await rt.store.listActiveJobs(20);
    let firstReadMs: number | null = null;
    if (lastRunId) {
      const done = await attempt('FIRST_READ_JOB', () => rt.store.getJob(lastRunId));
      if (done.ok && done.value) { const t = Object.values(done.value.checkpoint.datasets).map((d) => d.firstReadAtMs).filter((n): n is number => typeof n === 'number'); firstReadMs = t.length > 0 ? Math.min(...t) : null; }
    }
    const view = collectionStatusView({ firstReadMs, records: lastRunId ? await coverageRecordsOfRun(ports.kv, lastRunId) : [], rules: defaultStalenessRules(DAY_MS, 7 * DAY_MS), nowMs, scheduler: health, control, quotaWaitResumeAfterMs: activeJobs.filter((j) => j.state === 'WAITING_QUOTA' && j.resumeAfterMs !== null).map((j) => j.resumeAfterMs as number) });
    const active = activeJobs.map((j) => toJobStatus(j, nowMs));
    const pumpStatus = await readPumpStatus(ports.kv);
    // R76f: the explicit health state (never "healthy" while any condition is unresolved). "Ever opted in" is inferred from stored evidence (a recorded run or a non-essential pump step), as the flags record has no opt-in history.
    const everOptedIn = flags.scheduleEnabled || records.length > 0 || Object.keys(pumpStatus.steps).length > 0;
    const monHealth = buildMonitoringHealth({ nowMs, scheduleEnabled: flags.scheduleEnabled, collectionEnabled: flags.collectionEnabled, everOptedIn, licence: licenceStateClassOf(assessment), scheduler: view.scheduler, evidenceStale: view.indicators.includes('STALE'), ledgerRecordCount: records.length, conditions: healthConditionsOf(pumpStatus) });
    return good(call, { view, scheduleKey: SCHEDULE_KEY, flags: { collectionEnabled: flags.collectionEnabled, scheduleEnabled: flags.scheduleEnabled, maxPointsPerHour: flags.maxPointsPerHour, version: flags.version, features: featuresOf(flags) }, monitoring: { ...monitoringView(flags, pumpStatus, nowMs), health: monHealth }, lastSuccessAtUtc: health?.lastSuccessAtUtc ?? null, consecutiveFailures: health?.consecutiveFailures ?? 0, nextExpectedSlotUtc: health?.nextExpectedSlotUtc ?? null, schedulerState: health?.state ?? 'DISABLED', activeJobs: active, lastCommittedRunId: lastRunId });
  };

  /** First-run preflight (UX-002): derived from the status this module already computes plus the central guard's verified facts; reads no Jira data. */
  const preflight: EnterpriseHandler = async (request, call) => {
    const st = await status(request, call) as { ok: boolean; data?: { flags: { collectionEnabled: boolean; scheduleEnabled: boolean }; activeJobs: unknown[]; lastCommittedRunId: string | null; view: { indicators: readonly string[]; datasets?: readonly unknown[] } } };
    if (!st.ok || !st.data) return st;
    const d = st.data;
    // R77 D1: the status view is built from the scheduled-run ledger only, so a manual (administrator) collection left it empty. The newest committed run of ANY context is read from storage (no Jira call) so the per-kind readability is not shown as "not tested" after a collection.
    let datasets = d.view.datasets; let hasRun = d.lastCommittedRunId !== null;
    if (!hasRun) {
      let latest: Awaited<ReturnType<typeof latestCommittedRun>> | null = null;
      try { latest = await latestCommittedRun(call.deps.kv); } catch {
        // AUDIT-ALLOW: a failed read of the newest committed run leaves the preflight on the scheduled-run status already computed above; no run is claimed
        latest = null;
      }
      if (latest) { hasRun = true; datasets = collectionStatusView({ records: await coverageRecordsOfRun(call.deps.kv, latest.runId), rules: defaultStalenessRules(DAY_MS, 7 * DAY_MS), nowMs: call.deps.clock.nowMs(), scheduler: null, control: null }).datasets; }
    }
    return good(call, buildPreflight({ adminVerified: call.authz ? call.authz.adminCheck === 'VERIFIED_ADMIN' : null, entitlement: call.authz?.entitlement ?? null, collectionEnabled: d.flags.collectionEnabled, scheduleEnabled: d.flags.scheduleEnabled, activeJobCount: d.activeJobs.length, indicators: d.view.indicators, hasCommittedRun: hasRun, datasets, licensingEnabled: call.deps.licensingEnabled === true }));
  };

  /** First-run guide (UX-002): install -> preflight -> collect -> review -> export, from the preflight and the committed evidence. Reads no Jira data. */
  const firstRun: EnterpriseHandler = async (request, call) => {
    const pf = await preflight(request, call) as { ok: boolean; data?: Parameters<typeof buildFirstRunGuide>[0]['preflight'] } & Record<string, unknown>;
    if (!pf.ok || !pf.data) return pf;
    const st = await status(request, call) as { ok: boolean; data?: { activeJobs: unknown[] } };
    const deep = await deepRun(call.deps.kv);
    const snaps = (await listIndex(call.deps.kv)).entries.length;
    // the collection the export and the steps are based on is the run really used; a more recent one that was passed over is named (withFallbackDisclosure)
    const evidence = { runId: deep.status === 'OK' ? deep.runId : null, collectedAtUtc: deep.status === 'OK' ? deep.collectedAtUtc : null, newerRunsSkipped: deep.newerRunsSkipped };
    return good(call, withFallbackDisclosure({ ...buildFirstRunGuide({ preflight: pf.data, activeJobCount: st.data ? st.data.activeJobs.length : 0, hasDeepRun: deep.status === 'OK', snapshotCount: snaps }), exportRunId: deep.status === 'OK' ? deep.runId : null, evidence }, call.deps.clock.nowMs()));
  };

  /** FirstResult checklist (time to first value): the first-run guide re-expressed as five steps, each marked OBSERVED (stored state) or YOUR_STEP. Reads no Jira data, nothing stored, no personal data. FREE floor. */
  const firstResultChecklist: EnterpriseHandler = async (request, call) => {
    if (Object.keys(((request as { payload?: Record<string, unknown> } | null)?.payload) ?? {}).length > 0) return { ok: false as const, code: 'REQUEST_INVALID', message: 'REQUEST_INVALID', reasons: ['REQUEST_UNKNOWN_FIELD'], generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() };
    const g = await firstRun(request, call) as { ok: boolean; data?: Parameters<typeof buildFirstResultChecklist>[0] & { exportRunId: string | null } } & Record<string, unknown>;
    if (!g.ok || !g.data) return g;
    const seen = await exportSeen(call);
    const ev = (g.data as unknown as { evidence?: unknown }).evidence;
    return good(call, withFallbackDisclosure({ ...buildFirstResultChecklist(g.data, { exportOpened: seen === 'SEEN' }), exportEvidence: seen, exportRunId: g.data.exportRunId, ...(ev ? { evidence: ev } : {}) }, call.deps.clock.nowMs()));
  };

  /** Support details (P12): checklist, settings, running collections and saved results as plain text for a support request. Reads no Jira data and no Jira content. */
  const support: EnterpriseHandler = async (request, call) => {
    const pf = await preflight(request, call) as { ok: boolean; data?: Parameters<typeof buildSupportDetails>[0]['preflight'] };
    const st = await status(request, call) as { ok: boolean; data?: { flags: { collectionEnabled: boolean; scheduleEnabled: boolean; maxPointsPerHour: number | null }; activeJobs: Array<{ state: string; terminalReason: string | null; collectionKind: string; guidance: { title: string }; progress: Array<{ dataset: string; status: string }> }>; lastCommittedRunId: string | null } };
    if (!pf.ok || !pf.data || !st.ok || !st.data) return pf.ok ? st : pf;
    const d = st.data; const snaps = (await listIndex(call.deps.kv)).entries.length; const latest = await latestRun(call.deps.kv, false);
    const v = buildSupportDetails({ generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), preflight: pf.data, flags: d.flags, lastCommittedRunId: latest.status === 'OK' ? latest.snap.probe.rec.runId : d.lastCommittedRunId, snapshotCount: snaps, newerRunsSkipped: latest.newerRunsSkipped,
      jobs: d.activeJobs.map((j) => ({ state: j.state, terminalReason: j.terminalReason, collectionKind: j.collectionKind, guidanceTitle: j.guidance.title, unfinished: j.progress.filter((p) => p.status !== 'SEALED').map((p) => `${p.dataset} (${p.status})`) })) });
    return good(call, v);
  };

  const setFlags: EnterpriseHandler = async (request, call) => {
    const ports = provider(request, call);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    let current: Awaited<ReturnType<typeof rt.store.getFlags>>;
    try { current = await rt.store.getFlags(); } catch (e) { if (isStoredSchemaIncompatible(e)) return schemaIncompatible(call, e); throw e; }   // R77-L4
    // R76f: the licence assessment (with its freshness) decides only whether a change ACTIVATES premium monitoring; reductions are allowed in any state (monitoringConfigPolicy.ts).
    const licence = await assessmentOf(request, call);
    const r = changeFlags(input(request), { current, sizeClass: ports.sizeClass ? ports.sizeClass() : 'small', auth: { allow: true, capability: 'CONFIGURE' }, actor: NO_ACTOR, nowMs: call.deps.clock.nowMs(), licence });
    if (r.status === 'REJECTED') {
      if (r.audit && ports.emitAudit) await ports.emitAudit(r.audit);   // a denied activation / safeguard attempt is audited
      const code = r.errors.includes('VERSION_CONFLICT') ? 'VERSION_CONFLICT' : r.errors.includes('PREMIUM_ACTIVATION_REQUIRES_ENTITLEMENT') ? 'LICENSE_REQUIRED' : r.errors.includes('MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED') ? 'MANDATORY_SAFEGUARD' : 'INVALID_INPUT';
      return { ...bad(call, code, code === 'LICENSE_REQUIRED' ? 'Turning scheduled monitoring or an optional feature ON needs an active, up-to-date licence. Switching things OFF is always allowed.' : r.errors.join(',')), ...(code === 'LICENSE_REQUIRED' ? { status: 'LICENSE_REQUIRED' as const, licenceCode: licenceDenialCode(licence), nextStep: 'An administrator can check the app subscription in Jira Settings > Apps > Manage apps. Switching monitoring or optional features OFF works without a licence.' } : {}), audit: r.audit };
    }
    const cas = await rt.store.casFlags(current.version, r.flags);
    if (!cas.ok) return bad(call, 'VERSION_CONFLICT', 'The flags changed meanwhile.');
    if (ports.emitAudit) await ports.emitAudit(r.audit);
    return good(call, { flags: r.flags, audit: r.audit });
  };

  /**
   * CORRECTIVE (stranded administrator job). Durable continuation that does not depend on the browser holding the original clientRequestId: the installation's ACTIVE administrator job is found
   * in the stored control record and driven exactly like a duplicate ft_startCollectionJob_v1 (same runner, same lease, same quota governor, same checkpoints). The central guard has already
   * authorised COLLECT for THIS caller; a caller who lost the privilege never reaches this handler. A wait that has not elapsed is reported, not driven (no repeated invocations).
   */
  const resumeJob: EnterpriseHandler = async (request, call) => {
    if (Object.keys(input(request)).length > 0) return bad(call, 'INVALID_INPUT', 'No input is accepted.');
    const ports = provider(request, call);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    const id = (await rt.store.getControl()).active.ADMIN_INITIATED;
    if (id === null) return good(call, { status: 'NO_ACTIVE_JOB', job: null, continuation: null });
    const insp = await rt.store.inspectJob(id);
    if (insp.status === 'MISSING') return good(call, { status: 'NO_ACTIVE_JOB', job: null, continuation: null });
    if (insp.status === 'CORRUPT') return bad(call, 'JOB_RECORD_CORRUPT', 'The stored job record failed validation.');
    let job = insp.job as JobRecord;
    if (job.tenantSlot !== ports.tenantSlot) return bad(call, 'NOT_FOUND', 'No such job.');
    if (isTerminalState(job.state)) return good(call, { status: 'NO_ACTIVE_JOB', job: toJobStatus(job, call.deps.clock.nowMs()), continuation: null });
    const now = call.deps.clock.nowMs();
    if (now >= job.deadlineAtMs) {
      const ex = await rt.runner.expireIfDue(job.jobId);
      if (ex.expired && ports.emitAudit) for (const a of ex.audit) await ports.emitAudit(a);
      job = (await rt.store.getJob(job.jobId)) ?? job;
      if (isTerminalState(job.state)) return good(call, { status: 'EXPIRED', job: toJobStatus(job, now), continuation: null });
    }
    if ((job.state === 'WAITING_QUOTA' || job.state === 'RETRYING' || job.state === 'QUEUED') && job.resumeAfterMs !== null && now < job.resumeAfterMs) {
      return good(call, { status: 'WAITING', resumeAfterMs: job.resumeAfterMs, driven: null, continuation: null, job: toJobStatus(job, now) });
    }
    const rep = await rt.runner.handleWake(wakeFor(job));
    job = (await rt.store.getJob(job.jobId)) ?? job;
    return good(call, { status: 'RESUMED', driven: rep.outcome, continuation: isTerminalState(job.state) ? null : 'CALL_RESUME_AGAIN', job: toJobStatus(job, call.deps.clock.nowMs()) });
  };

  /** CORRECTIVE: the administrator's controlled terminal path. Only the installation's own ACTIVE administrator job can be named; committed evidence is untouched; a live lease refuses. */
  const abandonJob: EnterpriseHandler = async (request, call) => {
    const body = input(request);
    if (Object.keys(body).some((k) => k !== 'jobId' && k !== 'confirm')) return bad(call, 'INVALID_INPUT', 'Unknown field.');
    if (typeof body.jobId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(body.jobId)) return bad(call, 'INVALID_INPUT', 'jobId is invalid.');
    if (body.confirm !== true) return bad(call, 'INVALID_INPUT', 'confirm must be true.');
    const ports = provider(request, call);
    const rt = buildCollectionRuntime(ports, { budgetKind: 'ADMIN_UI', contextKind: 'ADMIN_INITIATED', wakeQueue: noWake });
    const active = (await rt.store.getControl()).active.ADMIN_INITIATED;
    if (active !== body.jobId) return bad(call, 'NOT_FOUND', 'No such active collection.');
    const insp = await rt.store.inspectJob(body.jobId);
    if (insp.status === 'OK' && (insp.job as JobRecord).tenantSlot !== ports.tenantSlot) return bad(call, 'NOT_FOUND', 'No such active collection.');
    const res = await rt.runner.abandonByAdministrator(body.jobId, { allow: true, capability: 'COLLECT' });
    if (ports.emitAudit) for (const a of res.audit) await ports.emitAudit(a);
    let job: JobRecord | null = null; let jobReadFailed = false;
    try { job = await rt.store.getJob(body.jobId); } catch { jobReadFailed = true; }   // the abandonment itself is already decided and audited; the read-back is reported as failed, not hidden
    return good(call, { status: res.outcome, ...(res.code ? { code: res.code } : {}), ...(jobReadFailed ? { jobReadFailed: true } : {}), job: job ? toJobStatus(job, call.deps.clock.nowMs()) : null });
  };

  return {
    name: 'collection',
    resolvers: guardStored({ ft_startCollectionJob_v1: startJob, ft_resumeCollectionJob_v1: resumeJob, ft_abandonCollectionJob_v1: abandonJob, ft_getCollectionJobStatus_v1: jobStatus, ft_getCollectionStatus_v1: status, ft_getCollectionPreflight_v1: preflight, ft_getFirstRunGuide_v1: firstRun, ft_getFirstResultChecklist_v1: firstResultChecklist, ft_getSupportDetails_v1: support, ft_setCollectionFlags_v1: setFlags }),
    classification: {
      ft_startCollectionJob_v1: { class: 'ADMIN', capability: 'COLLECT' },
      ft_resumeCollectionJob_v1: { class: 'ADMIN', capability: 'COLLECT' },
      ft_abandonCollectionJob_v1: { class: 'ADMIN', capability: 'COLLECT' },
      ft_getCollectionJobStatus_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getCollectionStatus_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getCollectionPreflight_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getFirstRunGuide_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getFirstResultChecklist_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getSupportDetails_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_setCollectionFlags_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
    },
  };
}

/** Production provider: Forge ports for the invocation plus the administrator's project listing (loaded lazily; the only `asUser` of the plane). */
const forgeProvider: CollectionPortsProvider = (request) => {
  const ctx = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  const ports = (require('../../../infra/enterprise/collectionForge') as typeof import('../../../infra/enterprise/collectionForge')).forgeCollectionPorts(ctx);
  const admin = (require('../../../infra/enterprise/collectionForgeAdmin') as typeof import('../../../infra/enterprise/collectionForgeAdmin')).forgeAdminProjectPort();
  const adminGrants = (require('../../../infra/enterprise/collectionForgeAdmin') as typeof import('../../../infra/enterprise/collectionForgeAdmin')).forgeAdminGrantsPort();
  return { ...ports, adminListing: admin, adminGrants };
};
export const collectionModule: EnterpriseResolverModule = createCollectionModule(forgeProvider);
