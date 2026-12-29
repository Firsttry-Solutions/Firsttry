/**
 * storageModule (R66 Integration A): admin-only entry points that make the storage/publication/retention functions REACHABLE. Registered through registerEnterpriseModules (the
 * coordinator adds it to modules.ts); every call passes the shared guard first (administrator, central decision). All four keys are class ADMIN on FREE-floor capabilities
 * (stored-evidence status, deletion and retention are never paywalled). No business logic here beyond validation and composition of the services.
 *
 *  ft_storagePublishStatus_v1   VIEW_EVIDENCE    {runId}                              publication state + retention state (RETENTION_STATE_TEXT) + chain anchor state
 *  ft_storageRunRetention_v1    DELETE_EVIDENCE  {mode:'PLAN'|'EXECUTE', auditDays?, maxKeys?}   retention sweep plan / bounded fenced execution
 *  ft_storageDeleteRuns_v1      DELETE_EVIDENCE  {action:'PLAN'|'EXECUTE', runIds, typedConfirmation?}  run-scoped deletion with typed DELETE and a durable tombstone
 *  ft_storageReconcileDrafts_v1 COLLECT          {leaseWindowMs?}                      resume-or-abandon of stale DRAFT publications
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import type { StorageRuntime } from '../../../infra/enterprise/storageRuntime';
import { COLLECTION_POLICY } from '../../../domain/enterprise/collection/policy';
import { readPublicationState, type PublicationState } from '../../../domain/enterprise/publication';
import { readRunRetentionState } from '../../../services/enterprise/retentionState';
import { reconcileDrafts, deletionOpen } from '../../../services/enterprise/publicationService';
import { executeRetentionSweep } from '../../../infra/enterprise/retentionSweep';
import { readRunAnchor } from '../../../infra/enterprise/chainAdapter';
import { planRetentionSweep, enumerateRunKeys, deleteRuns } from '../../../domain/enterprise/runKeys';
import { createGovernanceRecord, deriveIdempotencyKey, deriveRecordId } from '../../../domain/enterprise/governanceRecord';
import { recordKey } from '../../../domain/enterprise/storageKeys';
import { sha256Hex } from '../../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

export interface StoragePorts { runtime(call: EnterpriseCall): StorageRuntime }

const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const noExtra = (p: Json, allowed: readonly string[]): string[] => Object.keys(p).filter((k) => !allowed.includes(k));
const ok = (call: EnterpriseCall, data: unknown) => ({ ok: true as const, data, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString() });
const bad = (call: EnterpriseCall, code: string, message: string, extra: Json = {}) => ({ ok: false as const, code, message, generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), ...extra });
const validRunId = (v: unknown): v is string => typeof v === 'string' && RUN_ID.test(v);

export function createStorageModule(ports?: StoragePorts): EnterpriseResolverModule {
  const runtimeOf = (call: EnterpriseCall): StorageRuntime => {
    if (ports) return ports.runtime(call);
    return (require('../../../infra/enterprise/storageRuntime') as typeof import('../../../infra/enterprise/storageRuntime')).createStorageRuntime(call.deps.clock);
  };
  const withFence = async <T>(rt: StorageRuntime, call: EnterpriseCall, purpose: string, fn: (fence: { token: number; check(): Promise<boolean> }) => Promise<T>): Promise<T | ReturnType<typeof bad>> => {
    const lease = await rt.acquire(purpose);
    if (lease.acquired === false) return bad(call, lease.reason === 'HELD' ? 'OPERATION_IN_PROGRESS' : 'LOCK_UNAVAILABLE', 'A collection or deletion is running, or the request could not be protected against one. Try again shortly.', { retryable: true });
    try { return await fn(lease.fence); } finally { await lease.release(); }
  };

  async function publishStatus(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['runId']).length > 0 || !validRunId(p.runId)) return bad(call, 'INVALID_INPUT', 'A valid runId is required.');
    const rt = runtimeOf(call);
    let state: PublicationState;
    try { state = await readPublicationState(p.runId, rt.kv, { maxReadUnits: COLLECTION_POLICY.kvReadBudgetPerMinute }); }
    catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'PRESENTATION_READ_TOO_LARGE') return bad(call, 'PRESENTATION_READ_TOO_LARGE', 'This run is too large to check in one step from this page. Its stored copy is verified when it is published.', { retryable: false });
      if (code === 'KV_READ_BUDGET') return bad(call, 'KV_READ_BUDGET', 'Storage reads for this installation are used up for this minute. Try again shortly.', { retryable: true });
      throw e;
    }
    const retention = await readRunRetentionState(p.runId, { kv: rt.kv, clock: rt.clock });
    const anchor = await readRunAnchor(p.runId, rt.kv, rt.clock);
    return ok(call, { runId: p.runId, phase: state.phase, presentable: state.presentable, verification: state.verification, retention: retention.found ? { state: retention.state, text: retention.text, datasets: retention.datasets, evidenceAsOfUtc: retention.evidenceAsOfUtc, representsCurrentPermissions: false } : { state: null, text: null }, anchor: { state: anchor.state, text: anchor.text, reasons: anchor.reasons, expiresAtUtc: anchor.expiresAtUtc } });
  }

  async function runRetention(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['mode', 'auditDays', 'maxKeys']).length > 0 || (p.mode !== 'PLAN' && p.mode !== 'EXECUTE')) return bad(call, 'INVALID_INPUT', 'mode must be PLAN or EXECUTE.');
    if (p.auditDays !== undefined && (!Number.isInteger(p.auditDays) || (p.auditDays as number) < 90 || (p.auditDays as number) > 365)) return bad(call, 'INVALID_INPUT', 'auditDays must be an integer from 90 to 365.');
    if (p.maxKeys !== undefined && (!Number.isInteger(p.maxKeys) || (p.maxKeys as number) < 1 || (p.maxKeys as number) > 1000)) return bad(call, 'INVALID_INPUT', 'maxKeys must be an integer from 1 to 1000.');
    const rt = runtimeOf(call); const policy = p.auditDays === undefined ? {} : { auditDays: p.auditDays as number };
    if (p.mode === 'PLAN') {
      const plan = await planRetentionSweep(rt.kv, rt.clock.nowMs(), policy);
      if (plan.status !== 'OK') return bad(call, plan.code, 'The retention policy is not valid.');
      return ok(call, { auditDays: plan.auditDays, rawExpiredRuns: plan.runs.filter((r) => r.expired === 'RAW').length, auditExpiredRuns: plan.runs.filter((r) => r.expired === 'AUDIT').length, expiredRecords: plan.records.length, legacySnapshotsLeftToLegacyPath: plan.legacy.length, scanTruncated: plan.scanTruncated });
    }
    return withFence(rt, call, 'enterprise-retention', async (fence) => {
      const r = await executeRetentionSweep(rt.kv, { fence, clock: rt.clock }, policy, { maxKeys: p.maxKeys as number | undefined });
      if (r.status === 'OK') return ok(call, { deleted: r.deleted, skipped: r.skipped.length, complete: r.complete, scanTruncated: r.scanTruncated, legacySnapshotsLeftToLegacyPath: r.legacyLeftToLegacyPath, audit: r.audit });
      if (r.status === 'RATE_LIMITED') return bad(call, 'RATE_LIMITED', 'Storage is rate limited. Run again to continue.', { deleted: r.deleted, retryAfterSeconds: r.retryAfterSeconds, retryable: true });
      return bad(call, r.code, 'The retention sweep was not run.');
    });
  }

  async function deleteRunsHandler(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['action', 'runIds', 'typedConfirmation']).length > 0 || (p.action !== 'PLAN' && p.action !== 'EXECUTE')) return bad(call, 'INVALID_INPUT', 'action must be PLAN or EXECUTE.');
    const ids = p.runIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(validRunId) || new Set(ids).size !== ids.length) return bad(call, 'INVALID_INPUT', 'runIds must be 1 to 100 distinct valid run ids.');
    const runIds = [...(ids as string[])].sort(); const rt = runtimeOf(call);
    if (p.action === 'PLAN') {
      const byFamily: Record<string, number> = {}; let keyCount = 0; let truncated = false;
      for (const id of runIds) { const e = await enumerateRunKeys(id, rt.kv); truncated = truncated || e.scanTruncated; for (const k of e.keys) { keyCount++; byFamily[k.familyId ?? 'OTHER'] = (byFamily[k.familyId ?? 'OTHER'] ?? 0) + 1; } }
      return ok(call, { runCount: runIds.length, keyCount, byFamily, scanTruncated: truncated, confirmWith: 'Send action EXECUTE with typedConfirmation "DELETE". Evidence packs you already downloaded are not affected.' });
    }
    if (p.typedConfirmation !== 'DELETE') return bad(call, 'CONFIRMATION_REQUIRED', 'Type DELETE to confirm.');
    if (await deletionOpen(rt.kv)) return bad(call, 'DELETION_IN_PROGRESS', 'A deletion of all stored evidence is in progress. Finish it first.');
    return withFence(rt, call, 'enterprise-delete-runs', async (fence) => {
      const digest = sha256Hex(`ft-deleteruns:v1:${runIds.join(',')}`);
      // durable, count-only tombstone BEFORE any delete (create-only: the same run list is the same record, so a repeat is a replay). It names no run id, so it is not run-bound.
      const created = createGovernanceRecord({ kind: 'SCHEDULE_RUN', idempotencyKey: deriveIdempotencyKey('SCHEDULE_RUN', ['runs-deleted', digest]), createdAtUtc: new Date(rt.clock.nowMs()).toISOString(), actor: NO_ACTOR, payload: { event: 'RUNS_DELETION_AUTHORISED', runCount: runIds.length, planDigest: digest } });
      if (!created.ok) return bad(call, 'TOMBSTONE_INVALID', 'The deletion record could not be created.', { details: created.errors });
      const key = recordKey('SCHEDULE_RUN', deriveRecordId('SCHEDULE_RUN', deriveIdempotencyKey('SCHEDULE_RUN', ['runs-deleted', digest])));
      if ((await rt.kv.get(key)) === undefined) { if (!(await fence.check())) return bad(call, 'STALE_FENCE', 'The operation lost its protection. Try again.', { retryable: true }); await rt.kv.set(key, created.value, { failIfExists: true }); }
      const r = await deleteRuns(runIds, rt.kv, { fence }, { maxKeys: 100, maxTranches: 20 });
      const audit: AuditEvent = { eventId: `ev_${sha256Hex(`EVIDENCE_RUNS_DELETED\n${digest}`).slice(0, 32)}`, occurredAtUtc: new Date(rt.clock.nowMs()).toISOString(), kind: 'EVIDENCE_RUNS_DELETED', actor: NO_ACTOR, capability: 'DELETE_EVIDENCE', outcome: r.status === 'DELETED_PROVEN' ? 'ALLOWED' : 'FAILED', subjectRef: null, evidenceContentHash: digest, reasonCode: r.status === 'DELETED_PROVEN' ? null : r.status };
      if (r.status === 'DELETED_PROVEN') return ok(call, { status: 'DELETED_PROVEN', deleted: r.deleted, runs: r.runs, audit: [audit] });
      if (r.status === 'PARTIAL') return ok(call, { status: 'PARTIAL', deleted: r.deleted, remaining: r.remaining.length, resumable: true, audit: [audit] });
      if (r.status === 'RATE_LIMITED') return bad(call, 'RATE_LIMITED', 'Storage is rate limited. Run again to continue.', { deleted: r.deleted, retryAfterSeconds: r.retryAfterSeconds, retryable: true });
      return bad(call, r.code, 'The deletion was not run.');
    });
  }

  async function reconcile(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request);
    if (noExtra(p, ['leaseWindowMs']).length > 0 || (p.leaseWindowMs !== undefined && (!Number.isInteger(p.leaseWindowMs) || (p.leaseWindowMs as number) < 60_000 || (p.leaseWindowMs as number) > 7 * 86_400_000))) return bad(call, 'INVALID_INPUT', 'leaseWindowMs must be an integer from 60000 to 604800000.');
    const rt = runtimeOf(call);
    return withFence(rt, call, 'enterprise-reconcile', async (fence) => {
      const r = await reconcileDrafts({ kv: rt.kv, fence, chain: rt.chain, clock: rt.clock }, { leaseWindowMs: (p.leaseWindowMs as number | undefined) ?? 3_600_000 });
      return ok(call, { scanned: r.scanned, finished: r.finished, abandoned: r.abandoned, withinLease: r.withinLease, unreadable: r.unreadable, refused: r.refused, stoppedBy: r.stoppedBy, nextCursor: r.nextCursor });
    });
  }

  return {
    name: 'storage',
    resolvers: { ft_storagePublishStatus_v1: publishStatus, ft_storageRunRetention_v1: runRetention, ft_storageDeleteRuns_v1: deleteRunsHandler, ft_storageReconcileDrafts_v1: reconcile },
    classification: {
      ft_storagePublishStatus_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_storageRunRetention_v1: { class: 'ADMIN', capability: 'DELETE_EVIDENCE' },
      ft_storageDeleteRuns_v1: { class: 'ADMIN', capability: 'DELETE_EVIDENCE' },
      ft_storageReconcileDrafts_v1: { class: 'ADMIN', capability: 'COLLECT' },
    },
  };
}

export const storageModule: EnterpriseResolverModule = createStorageModule();
