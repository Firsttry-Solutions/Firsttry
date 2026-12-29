/**
 * Campaigns resolver module (R66 Integration C, E07): the Lane 3A campaign orchestration made REACHABLE through the enterprise registry.
 *
 *   export `campaignsModule` (flag OFF) / `createCampaignsModule(options)`; the coordinator adds it to modules.ts, a test registers it through `registerEnterpriseModules`.
 *   WRITES  ADMIN_LICENSED, capability MANAGE_CAMPAIGNS (paid): administrator first, then the licence, both inside the shared guard before this code runs. UNLICENSED = LICENSE_REQUIRED, zero writes.
 *   READS   ADMIN, capability VIEW_EVIDENCE (free floor): campaigns that already exist stay readable after a licence lapse (FEATURE_POLICY READ_STORED_EVIDENCE).
 * Inside a handler the request is turned into a SEALED shared AuthContext (tenant from the server-side context, actor through the injected `actors` port, administrator tri-state
 * from the injected permission probe, capabilities = exactly what the guard just authorised, sealed by the injected sealer) and the campaign service re-verifies it. The client
 * payload never supplies identity, role, licence or tenant.
 *
 * Identity: real actor identity persistence is NOT approved. The identity feature flag (`options.identityPersistence`, default OFF) gates every person-attributed write:
 * OFF means records and audit events carry NO actor, person-attributed assignment/approvers are refused with IDENTITY_PERSISTENCE_NOT_APPROVED, role-slot assignment works.
 * ON (tests, synthetic actors) the ActorRef comes from `deps.actors.derive(accountId)` only; raw account ids are never stored, logged or echoed.
 *
 * Audit: every mutation's audit events (ALLOWED and DENIED) are appended as create-only CAMPAIGN governance records (payloadType AUDIT_EVENT, deterministic id, so a replay
 * after a crash heals a lost event and never duplicates). Every mutation response carries `reevaluationTriggers` for the orchestrator (adaptive re-evaluation is signalled, not performed here).
 * Scheduled execution has no administrator authority: `advanceDueRecurrences` (for Integration B's scheduler) can only create DRAFT series instances, with no actor, under an entitlement check.
 */
import type { EnterpriseCall, EnterpriseDeps, EnterpriseHandler, EnterpriseKeyClassification, EnterpriseResolverModule } from '../registry';
import { fallbackText } from '../../../domain/enterprise/inventory/display';
import { denialEnvelope } from '../licensedAdminOnly';
import { issueAuthContext } from '../../../domain/enterprise/decisions/authz';
import { normalizeInstallation } from '../../../domain/enterprise/assurance/authorize';
import { ADMIN_CHECKS, ADMIN_CHECK_DENIAL, ADMIN_CHECK_FROM_PROBE, type AdminCheck, type AuditEvent, type AuthDenialReason, type Capability, type Clock, type EntitlementState } from '../../../domain/enterprise/sharedContracts';
import { createCampaignService, type DecisionSummaryProvider, type ServiceResult } from '../../../domain/enterprise/campaigns/service';
import { buildAuditRecord } from '../../../domain/enterprise/campaigns/payloads';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { recordKey, KEY_FAMILIES } from '../../../domain/enterprise/storageKeys';
import { isRateLimited, retryAfterOf, type KvStore } from '../../../domain/enterprise/kvPort';
import type { SodConfig } from '../../../domain/enterprise/policyDefaults';
import { createCampaignKv } from '../../../infra/enterprise/campaignKv';
import { createCompositeEvidenceReader, type EvidenceReader } from '../../../infra/enterprise/campaignEvidence';

export interface CampaignsModuleOptions {
  /** Identity feature flag, default OFF (identity persistence is not approved). */
  readonly identityPersistence?: boolean;
  readonly sod?: SodConfig;
  readonly evidence?: (deps: EnterpriseDeps) => EvidenceReader;
  /** Lane 3B decision summaries (Integration D's store); absent = no decisions exist yet. */
  readonly decisions?: (deps: EnterpriseDeps) => DecisionSummaryProvider;
}

const MAX_ASSIGNMENTS_PER_CALL = 25;
const MAX_MATERIALISE_BATCHES_PER_CALL = 2;
/** KVS audit-period TTL is 365 days: a period longer than this could outlive its own records. */
const MAX_PERIOD_MS = 330 * 86_400_000;
const CAMPAIGN_ID = /^cmp_[0-9a-f]{32}$/, ITEM_ID = /^rvw_[0-9a-f]{32}$/, ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;

type Env = { ok: true; data: unknown; generatedAtUtc: string } | { ok: false; code: string; message: string; generatedAtUtc: string; detail?: string[]; retryable?: boolean; retryAfterSeconds?: number | null };

export const CAMPAIGN_RESOLVER_KEYS = Object.freeze({
  createTemplate: 'ft_campCreateTemplate_v1', createCampaign: 'ft_campCreateCampaign_v1', materialize: 'ft_campMaterialize_v1', transition: 'ft_campTransition_v1', assign: 'ft_campAssign_v1',
  revise: 'ft_campRevise_v1', advanceRecurrence: 'ft_campAdvanceRecurrence_v1',
  listTemplates: 'ft_campListTemplates_v1', get: 'ft_campGet_v1', list: 'ft_campList_v1', listItems: 'ft_campListItems_v1', progress: 'ft_campProgress_v1', completion: 'ft_campCompletion_v1', verifyIntegrity: 'ft_campVerifyIntegrity_v1',
});
const K = CAMPAIGN_RESOLVER_KEYS;
const WRITE: EnterpriseKeyClassification = { class: 'ADMIN_LICENSED', capability: 'MANAGE_CAMPAIGNS' };
const READ: EnterpriseKeyClassification = { class: 'ADMIN', capability: 'VIEW_EVIDENCE' };
const isoOf = (clock: Clock): string => new Date(clock.nowMs()).toISOString();
const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Reevaluation triggers (strings, as Lane 3B) for the orchestrator: the significant changes the mandatory adaptive rule names that a campaign mutation can cause. */
export function reevaluationTriggersFor(events: readonly AuditEvent[], data: unknown): string[] {
  const t = new Set<string>();
  for (const e of events) {
    if (e.outcome !== 'ALLOWED') continue;
    if (e.kind === 'CAMPAIGN_CREATED') t.add('REVIEW_SCOPE_CHANGED');
    if (e.kind === 'CAMPAIGN_ACTIVE') t.add('REVIEW_CADENCE_STARTED');
    if (e.kind === 'CAMPAIGN_CLOSING' || e.kind === 'CAMPAIGN_COMPLETED' || e.kind === 'CAMPAIGN_ACTIVE_REOPENED') t.add('REVIEW_STATE_CHANGED');
    if (e.kind === 'CAMPAIGN_CANCELLED') { t.add('REVIEW_STATE_CHANGED'); if (e.reasonCode === 'SUPERSEDED_BY_NEWER_EVIDENCE') t.add('NEW_EVIDENCE_REVISION'); }
    if (e.kind === 'ITEM_REASSIGNED') t.add('REVIEW_OWNER_CHANGED');
    if (e.reasonCode === 'REASSIGN_AFTER_DUE' || e.reasonCode === 'ASSIGNED_AFTER_DUE') t.add('REVIEW_ASSIGNED_AFTER_DUE');
  }
  const d = data as { notReviewableCount?: unknown; result?: { notReviewableCount?: unknown } } | null;
  const nr = d && typeof d === 'object' ? (d.notReviewableCount ?? d.result?.notReviewableCount) : undefined;
  if (typeof nr === 'number' && nr > 0) t.add('EVIDENCE_INSUFFICIENT_FOR_REVIEW');
  return [...t].sort();
}

/** Append audit events as create-only governance records. Returns how many were NEWLY written (a replayed event is already there). */
async function persistAudit(ckv: ReturnType<typeof createCampaignKv>, events: readonly AuditEvent[]): Promise<number> {
  let written = 0;
  for (const e of events) {
    if (e.outcome === 'FAILED') continue;     // a refusal changed nothing; it is returned to the caller, not stored
    const rec = buildAuditRecord(e, e.actor);
    if (!rec.ok) throw new Error(`AUDIT_RECORD_INVALID:${rec.errors[0]}`);
    if (await ckv.createIfAbsent(recordKey('CAMPAIGN', rec.value.recordId), canonicalJson(rec.value))) written++;
  }
  return written;
}

/** Persist audit for events produced outside a request (the scheduler path). */
export async function appendCampaignAudit(kv: KvStore, events: readonly AuditEvent[]): Promise<number> { return persistAudit(createCampaignKv(kv), events); }

export interface AdvanceDeps {
  readonly kv: KvStore; readonly clock: Clock; readonly evidence: EvidenceReader;
  /** Entitlement the scheduler established (LICENSED or TRIAL). Anything else: nothing is written. */
  readonly entitlement: EntitlementState;
  readonly cursor?: string | null; readonly maxCampaigns?: number;
}
export interface AdvanceSummary {
  readonly status: 'DONE' | 'LICENSE_REQUIRED' | 'EVIDENCE_NOT_AVAILABLE';
  readonly examined: number; readonly created: Array<{ index: number; campaignId: string; replay: boolean }>;
  readonly upToDate: number; readonly failed: Array<{ campaignId: string; code: string }>; readonly nextCursor: string | null; readonly auditWritten: number; readonly reevaluationTriggers: string[]; readonly reason?: string; readonly evidenceNewerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }>;
}
/**
 * Scheduler entry (Integration B calls it; nothing here schedules anything): materialise every due next instance of every recurring series, idempotently. NO administrator
 * authority exists in a scheduled invocation: only DRAFT instances implied by series an administrator already created are made, with no actor recorded, and only when
 * `entitlement` is LICENSED or TRIAL (else zero writes). Bounded per call (`maxCampaigns`, default 50, at most 100); continue with `nextCursor`.
 */
export async function advanceDueRecurrences(deps: AdvanceDeps): Promise<AdvanceSummary> {
  const empty = (status: AdvanceSummary['status'], reason?: string): AdvanceSummary => ({ status, examined: 0, created: [], upToDate: 0, failed: [], nextCursor: null, auditWritten: 0, reevaluationTriggers: [], ...(reason ? { reason } : {}) });
  if (!deps || !deps.kv || !deps.clock || !deps.evidence) throw new Error('ADVANCE_DEPS_INVALID');
  if (deps.entitlement !== 'LICENSED' && deps.entitlement !== 'TRIAL') return empty('LICENSE_REQUIRED');
  const max = deps.maxCampaigns ?? 50;
  if (!Number.isInteger(max) || max < 1 || max > 100) throw new Error('ADVANCE_MAX_INVALID');
  const ckv = createCampaignKv(deps.kv);
  const svc = createCampaignService({ kv: ckv, clock: deps.clock, identityPersistence: false });
  const prefix = `${KEY_FAMILIES.LINEAGE_HEAD.prefix}campaign:`;
  const listed = await ckv.listKeys(prefix, deps.cursor ?? null, max);
  // Idle path: with no campaign there is nothing to advance, so the newest evidence is not read at all (it is the expensive part of an idle pump).
  if (listed.keys.length === 0) return { status: 'DONE', examined: 0, created: [], upToDate: 0, failed: [], nextCursor: listed.next, auditWritten: 0, reevaluationTriggers: [] };
  const ev = await deps.evidence.latest(deps.clock.nowMs());
  if (ev.status !== 'OK') return { ...empty('EVIDENCE_NOT_AVAILABLE', ev.reason), ...((ev.newerRunsSkipped?.length ?? 0) > 0 ? { evidenceNewerRunsSkipped: ev.newerRunsSkipped } : {}) };
  const created: AdvanceSummary['created'] = []; const failed: AdvanceSummary['failed'] = []; const events: AuditEvent[] = []; let upToDate = 0;
  for (const k of listed.keys) {
    const campaignId = k.slice(prefix.length);
    const r: ServiceResult<any> = await svc.advanceRecurrence({ system: { entitlement: deps.entitlement } }, campaignId, ev.descriptor);
    if (r.ok) {
      const d = r.data as { status: string; campaignId?: string; index?: number };
      if (d.status === 'CREATED') { events.push(...r.audit); created.push({ index: d.index as number, campaignId: d.campaignId as string, replay: r.replay === true }); } else upToDate++;
    } else if (r.code === 'IDEMPOTENCY_KEY_CONFLICT') upToDate++;      // the next instance already exists bound to other evidence: nothing to create
    else failed.push({ campaignId, code: r.code as string });
  }
  const auditWritten = await persistAudit(ckv, events);
  return { status: 'DONE', examined: listed.keys.length, created: created.filter(c => !c.replay), upToDate: upToDate + created.filter(c => c.replay).length, failed, nextCursor: listed.next, auditWritten, reevaluationTriggers: reevaluationTriggersFor(events, null), ...((ev.newerRunsSkipped?.length ?? 0) > 0 ? { evidenceNewerRunsSkipped: ev.newerRunsSkipped } : {}) };
}

export function createCampaignsModule(options: CampaignsModuleOptions = {}): EnterpriseResolverModule {
  const identityOn = options.identityPersistence === true;   // R67 production registration passes `identityPersistence: true`; the registry still refuses person-attributed writes while the flag is OFF

  const now = (deps: EnterpriseDeps): string => isoOf(deps.clock);
  const okEnv = (deps: EnterpriseDeps, data: unknown): Env => ({ ok: true, data, generatedAtUtc: now(deps) });
  const failEnv = (deps: EnterpriseDeps, code: string, detail: string[] = [], extra: Partial<Extract<Env, { ok: false }>> = {}): Env => ({ ok: false, code, message: 'The request was refused.', generatedAtUtc: now(deps), ...(detail.length ? { detail } : {}), ...extra });
  const denial = (r: AuthDenialReason): unknown => denialEnvelope(r);

  type Prepared = { /** R76 IDENT: this invocation may store a person reference (customer consent or pilot flag, decided by the central guard; true when the module runs without the guard, in its own tests only). */ persistable: boolean; deps: EnterpriseDeps; payload: Record<string, unknown>; svc: ReturnType<typeof createCampaignService>; ckv: ReturnType<typeof createCampaignKv>; ctx: any; reader: EvidenceReader };

  /** Request -> sealed context + service. A non-administrator or failed check mints nothing (the denial/retryable envelope of the shared guard vocabulary). */
  async function prepare(request: unknown, call: EnterpriseCall, allowed: readonly string[]): Promise<{ ok: true; p: Prepared } | { ok: false; env: unknown }> {
    const deps = call.deps;
    const r = plain(request) ? request : {};
    const payload = r.payload === undefined ? {} : r.payload;
    if (!plain(payload)) return { ok: false, env: failEnv(deps, 'INPUT_INVALID', ['PAYLOAD_NOT_AN_OBJECT']) };
    const extra = Object.keys(payload).filter(k => !allowed.includes(k));
    if (extra.length > 0) return { ok: false, env: failEnv(deps, 'INPUT_INVALID', [`UNKNOWN_FIELD:${extra[0].slice(0, 40)}`]) };
    const c = plain(r.context) ? r.context : {};
    const given = [c.cloudId, c.installContext].filter(x => x !== undefined).map(normalizeInstallation);
    const tenantId = given.length > 0 && given.every(x => x !== null && x === given[0]) ? given[0] : null;
    if (tenantId === null) return { ok: false, env: denial('TENANT_MISMATCH') };
    if (typeof c.accountId !== 'string' || !ACCOUNT_INPUT.test(c.accountId)) return { ok: false, env: denial('NO_IDENTITY') };
    // R67: the central guard already verified the administrator (call.authz); a second probe is only made when the module runs without the guard (its own tests).
    const probe = call.authz ? (call.authz.adminCheck === 'VERIFIED_ADMIN' ? 'GRANTED' : 'DENIED') : await deps.permissions.administrator();
    const adminCheck: AdminCheck = (ADMIN_CHECK_FROM_PROBE as Record<string, AdminCheck>)[probe as string] ?? 'MALFORMED';
    if (!(ADMIN_CHECKS as readonly string[]).includes(adminCheck) || adminCheck !== 'VERIFIED_ADMIN') return { ok: false, env: denial((ADMIN_CHECK_DENIAL[adminCheck] ?? 'MALFORMED_PERMISSION_RESPONSE') as AuthDenialReason) };
    // R67: a person-attributed write stores ONLY the guard's storedActor (persistable); reads and ephemeral contexts use the authorisation actor and store nothing.
    const actor = call.attribution ? (call.attribution.persistable ? call.attribution.storedActor : (call.auth?.actor ?? call.attribution.storedActor)) : deps.actors.derive(c.accountId);
    const nowMs = deps.clock.nowMs();
    const invocationId = `inv-${sha256Hex(canonicalJson({ tenantId, nowMs, key: call.key, h: sha256Hex(canonicalJson(payload)) })).slice(0, 32)}`;
    const sealer = deps.sealer();
    const caps: Capability[] = [...new Set<Capability>(['VIEW_EVIDENCE', call.capability])];
    const issued = issueAuthContext({ tenantId, invocationId, actor, adminCheck, roles: [], capabilities: caps, issuedAtMs: nowMs }, sealer);
    if (!issued.ok) return { ok: false, env: denial(issued.reason) };
    const ckv = createCampaignKv(deps.kv);
    const svc = createCampaignService({ kv: ckv, clock: deps.clock, verifier: { sealer, tenantId, invocationId }, sod: options.sod, identityPersistence: identityOn, ...(deps.attribution ? (() => { const a = deps.attribution(tenantId); return a ? { attribution: a } : {}; })() : {}), decisions: options.decisions?.(deps) });
    const reader = options.evidence ? options.evidence(deps) : createCompositeEvidenceReader(deps.kv);
    return { ok: true, p: { persistable: call.attribution ? call.attribution.persistable === true : true, deps, payload, svc, ckv, ctx: issued.context, reader } };
  }

  /** Service result to envelope; mutations persist their audit events first. */
  async function finish(p: Prepared, res: ServiceResult<unknown>, mutation: boolean, extraData: Record<string, unknown> = {}): Promise<Env> {
    const auditWritten = mutation || res.audit.some(a => a.outcome === 'DENIED') ? await persistAudit(p.ckv, res.audit) : 0;
    if (!res.ok) return failEnv(p.deps, res.code as string, res.detail ?? [], { retryable: res.code === 'VERSION_CONFLICT' || res.code === 'CONFLICT' || res.code === 'ITEM_SEQUENCE_CONFLICT' });
    const data = res.data as unknown;
    if (!mutation) return okEnv(p.deps, data);
    const fb = (p as { evidenceFallback?: unknown }).evidenceFallback;
    return okEnv(p.deps, { result: data, replay: res.replay === true, audit: res.audit, auditWritten, reevaluationTriggers: reevaluationTriggersFor(res.audit, data), ...(fb ? { evidenceFallback: fb } : {}), ...extraData });
  }

  /** Platform rate limits become an explicit retryable envelope; every other error (including a platform kill) propagates to the guard. */
  const guarded = (allowed: readonly string[], body: (p: Prepared) => Promise<Env>): EnterpriseHandler => async (request, call) => {
    try {
      const prep = await prepare(request, call, allowed);
      if (prep.ok === false) return prep.env;
      return await body((prep as { ok: true; p: Prepared }).p);
    } catch (e) {
      if (isRateLimited(e)) return failEnv(call.deps, 'RATE_LIMITED', [], { retryable: true, retryAfterSeconds: retryAfterOf(e) });
      throw e;
    }
  };

  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const campaignIdOf = (p: Prepared): string | null => { const id = str(p.payload.campaignId); return id !== null && CAMPAIGN_ID.test(id) ? id : null; };
  const pageOf = (p: Prepared): { cursor: string | null; limit: number } | null => {
    const c = p.payload.cursor ?? null; const l = p.payload.limit ?? 25;
    return (c === null || (typeof c === 'string' && c.length <= 64)) && typeof l === 'number' && Number.isInteger(l) ? { cursor: c as string | null, limit: l } : null;
  };
  const bad = (p: Prepared, ...d: string[]): Env => failEnv(p.deps, 'INPUT_INVALID', d);

  async function readEvidence(p: Prepared, snapshotId: unknown): Promise<{ ok: true; descriptor: any } | { ok: false; env: Env }> {
    if (snapshotId !== undefined && typeof snapshotId !== 'string') return { ok: false, env: bad(p, 'SNAPSHOT_ID_INVALID') };
    const r = snapshotId === undefined ? await p.reader.latest(p.deps.clock.nowMs()) : await p.reader.bySnapshotId(snapshotId as string, p.deps.clock.nowMs());
    if (r.status === 'OK' && snapshotId === undefined && (r.newerRunsSkipped?.length ?? 0) > 0) {
      const f = { runId: r.descriptor.evidenceRef.snapshotId as string, collectedAtUtc: r.descriptor.evidenceRef.collectedAtUtc as string, skipped: r.newerRunsSkipped as Array<{ runId: string; reason: string }> };
      // the collection the campaign is bound to, its date and age, and each more recent collection passed over with its reason in plain words
      (p as { evidenceFallback?: unknown }).evidenceFallback = { shownSnapshotId: f.runId, shownCollectedAtUtc: f.collectedAtUtc, newerRunsSkipped: f.skipped, notice: fallbackText(f, p.deps.clock.nowMs()) };
    }
    return r.status === 'OK' ? { ok: true, descriptor: r.descriptor } : { ok: false, env: failEnv(p.deps, 'EVIDENCE_NOT_AVAILABLE', [r.reason]) };
  }

  async function materialiseBatches(p: Prepared, id: string, descriptor: unknown, audit: AuditEvent[]): Promise<{ materialized: number; total: number; complete: boolean } | { error: ServiceResult<unknown> }> {
    let last = { materialized: 0, total: 0, complete: false };
    for (let i = 0; i < MAX_MATERIALISE_BATCHES_PER_CALL; i++) {
      const m = await p.svc.materializeItems(p.ctx, id, descriptor, 25);
      audit.push(...m.audit);
      if (!m.ok) return { error: m };
      last = m.data as typeof last;
      if (last.complete) break;
    }
    return last;
  }

  const handlers: Record<string, EnterpriseHandler> = {
    [K.createTemplate]: guarded(['template'], async p => finish(p, await p.svc.createTemplate(p.ctx, p.payload.template), true)),

    [K.listTemplates]: guarded(['cursor', 'limit'], async p => { const pg = pageOf(p); return pg ? finish(p, await p.svc.listTemplates(p.ctx, pg), false) : bad(p, 'PAGE_INVALID'); }),

    [K.createCampaign]: guarded(['campaignKey', 'template', 'scope', 'period', 'series', 'approvers', 'requestId', 'descriptorSnapshotId', 'expectedEvidenceHash'], async p => {
      const pl = p.payload;
      const approvers = pl.approvers === undefined ? [] : pl.approvers;
      if (!Array.isArray(approvers) || approvers.length > 20 || approvers.some(a => typeof a !== 'string' || !ACCOUNT_INPUT.test(a))) return bad(p, 'APPROVERS_INVALID');
      if (approvers.length > 0 && (!identityOn || !p.persistable)) return failEnv(p.deps, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
      const period = pl.period;
      if (period !== undefined) {
        const s = plain(period) ? Date.parse(String(period.startUtc)) : NaN, e = plain(period) ? Date.parse(String(period.endUtc)) : NaN;
        if (Number.isFinite(s) && Number.isFinite(e) && e - s > MAX_PERIOD_MS) return failEnv(p.deps, 'PERIOD_EXCEEDS_RETENTION', ['maximum 330 days']);
      }
      const ev = await readEvidence(p, pl.descriptorSnapshotId); if (ev.ok === false) return ev.env;
      const refs = identityOn ? approvers.map(a => p.deps.actors.derive(a as string, p.persistable).ref as string) : [];
      if (refs.some(r => typeof r !== 'string')) return failEnv(p.deps, 'IDENTITY_PERSISTENCE_NOT_APPROVED', ['APPROVER_REFERENCE_UNAVAILABLE']);   // never a null reference inside a hashed payload
      const created = await p.svc.createCampaign(p.ctx, { campaignKey: pl.campaignKey as string, template: pl.template as any, scope: pl.scope, descriptor: (ev as { descriptor: unknown }).descriptor, period: pl.period as any, series: pl.series as any, approvers: refs, requestId: pl.requestId as string, expectedEvidenceHash: pl.expectedEvidenceHash as string | undefined });
      const audit: AuditEvent[] = [...created.audit];
      if (!created.ok) return finish(p, created, true);
      const id = (created.data as { campaignId: string }).campaignId;
      const mat = await materialiseBatches(p, id, ev.descriptor, audit);
      const merged: ServiceResult<unknown> = { ...created, audit };
      if ('error' in mat) return finish(p, { ...mat.error, audit }, true);
      return finish(p, merged, true, { materialization: mat });
    }),

    [K.materialize]: guarded(['campaignId'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const c = await p.svc.getCampaign(p.ctx, id); if (!c.ok) return finish(p, c, false);
      const ev = await readEvidence(p, (c.data as { evidence: { snapshotId: string } }).evidence.snapshotId); if (ev.ok === false) return ev.env;
      const audit: AuditEvent[] = [];
      const mat = await materialiseBatches(p, id, ev.descriptor, audit);
      if ('error' in mat) return finish(p, { ...mat.error, audit }, true);
      return finish(p, { ok: true, data: mat, audit }, true);
    }),

    [K.transition]: guarded(['campaignId', 'toStatus', 'reasonCode', 'requestId', 'expectedVersion'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const res = await p.svc.transitionCampaign(p.ctx, id, { toStatus: p.payload.toStatus as any, reasonCode: p.payload.reasonCode as string, requestId: p.payload.requestId as string, expectedVersion: p.payload.expectedVersion as number });
      let recurrence: unknown = null;
      if (res.ok && (res.data as { status?: string }).status === 'COMPLETED') {
        // "When the previous completes": try to materialise the next instance; a failure is reported, never hidden, and never undoes the completion.
        const ev = await p.reader.latest(p.deps.clock.nowMs());
        if (ev.status !== 'OK') recurrence = { status: 'NOT_ATTEMPTED', reason: ev.reason };
        else {
          const adv = await p.svc.advanceRecurrence({ auth: p.ctx }, id, ev.descriptor);
          res.audit.push(...adv.audit);
          recurrence = adv.ok ? adv.data : { status: 'FAILED', code: adv.code };
        }
      }
      return finish(p, res, true, { recurrence });
    }),

    [K.advanceRecurrence]: guarded(['campaignId'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const ev = await readEvidence(p, undefined); if (ev.ok === false) return ev.env;
      return finish(p, await p.svc.advanceRecurrence({ auth: p.ctx }, id, ev.descriptor), true);
    }),

    [K.assign]: guarded(['campaignId', 'assignments', 'requestId'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const rid = str(p.payload.requestId); if (rid === null || !/^[A-Za-z0-9._:-]{8,100}$/.test(rid)) return bad(p, 'REQUEST_ID_INVALID');
      const list = p.payload.assignments;
      if (!Array.isArray(list) || list.length < 1 || list.length > MAX_ASSIGNMENTS_PER_CALL || list.some(a => !plain(a))) return bad(p, 'ASSIGNMENTS_INVALID');
      const audit: AuditEvent[] = []; const results: Array<Record<string, unknown>> = [];
      for (const a of list as Array<Record<string, any>>) {
        const itemId = str(a.itemId);
        if (itemId === null || !ITEM_ID.test(itemId) || !plain(a.assignee) || !Number.isInteger(a.expectedSeq)) { results.push({ itemId, ok: false, code: 'INPUT_INVALID' }); continue; }
        let assignee: { kind: 'ACTOR' | 'ROLE_SLOT'; ref: string };
        if (a.assignee.kind === 'ROLE_SLOT' && typeof a.assignee.slot === 'string') assignee = { kind: 'ROLE_SLOT', ref: a.assignee.slot };
        else if (a.assignee.kind === 'ACTOR' && typeof a.assignee.accountId === 'string' && ACCOUNT_INPUT.test(a.assignee.accountId)) {
          if (!identityOn || !p.persistable) { results.push({ itemId, ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); continue; }
          const ref = p.deps.actors.derive(a.assignee.accountId, p.persistable).ref;
          if (typeof ref !== 'string') { results.push({ itemId, ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); continue; }   // never a null reference inside a hashed payload
          assignee = { kind: 'ACTOR', ref };
        } else { results.push({ itemId, ok: false, code: 'INPUT_INVALID' }); continue; }
        const r = await p.svc.assignItem(p.ctx, id, itemId, { requestId: `a-${sha256Hex(`${rid}|${itemId}`).slice(0, 40)}`, assignee, expectedSeq: a.expectedSeq, reasonCode: a.reasonCode, dueAtUtc: a.dueAtUtc, dueChangeReason: a.dueChangeReason });
        audit.push(...r.audit);
        results.push(r.ok ? { itemId, ok: true, seq: (r.data as { seq: number }).seq, replay: r.replay === true } : { itemId, ok: false, code: r.code, retryable: r.code === 'ITEM_SEQUENCE_CONFLICT' });
      }
      return finish(p, { ok: true, data: { results }, audit }, true);
    }),

    [K.revise]: guarded(['campaignId', 'requestId', 'descriptorSnapshotId', 'expectedEvidenceHash'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const ev = await readEvidence(p, p.payload.descriptorSnapshotId); if (ev.ok === false) return ev.env;
      return finish(p, await p.svc.reviseCampaignForNewEvidence(p.ctx, id, { descriptor: ev.descriptor, requestId: p.payload.requestId as string, expectedEvidenceHash: p.payload.expectedEvidenceHash as string | undefined }), true);
    }),

    [K.get]: guarded(['campaignId'], async p => { const id = campaignIdOf(p); return id ? finish(p, await p.svc.getCampaign(p.ctx, id), false) : bad(p, 'CAMPAIGN_ID_INVALID'); }),
    [K.list]: guarded(['cursor', 'limit'], async p => { const pg = pageOf(p); return pg ? finish(p, await p.svc.listCampaigns(p.ctx, pg), false) : bad(p, 'PAGE_INVALID'); }),
    [K.listItems]: guarded(['campaignId', 'cursor', 'limit'], async p => { const id = campaignIdOf(p), pg = pageOf(p); return id && pg ? finish(p, await p.svc.listItems(p.ctx, id, pg), false) : bad(p, 'INPUT_INVALID'); }),
    [K.progress]: guarded(['campaignId'], async p => { const id = campaignIdOf(p); return id ? finish(p, await p.svc.getProgress(p.ctx, id), false) : bad(p, 'CAMPAIGN_ID_INVALID'); }),
    [K.completion]: guarded(['campaignId'], async p => {
      const id = campaignIdOf(p); if (!id) return bad(p, 'CAMPAIGN_ID_INVALID');
      const r = await p.svc.getProgress(p.ctx, id);
      if (!r.ok) return finish(p, r, false);
      const d = r.data as { campaignId: string; status: string; version: number; asOfUtc: string; itemCount: number; completion: unknown };
      return okEnv(p.deps, { campaignId: d.campaignId, status: d.status, version: d.version, asOfUtc: d.asOfUtc, itemCount: d.itemCount, completion: d.completion });
    }),
    [K.verifyIntegrity]: guarded(['campaignId', 'expectedEvidenceHash'], async p => { const id = campaignIdOf(p); return id ? finish(p, await p.svc.verifyCampaign(p.ctx, id, { expectedEvidenceHash: p.payload.expectedEvidenceHash as string | undefined }), false) : bad(p, 'CAMPAIGN_ID_INVALID'); }),
  };

  const classification: Record<string, EnterpriseKeyClassification> = {};
  for (const k of Object.keys(handlers)) classification[k] = ([K.createTemplate, K.createCampaign, K.materialize, K.transition, K.assign, K.revise, K.advanceRecurrence] as string[]).includes(k) ? WRITE : READ;
  return { name: 'campaigns', resolvers: Object.freeze(handlers), classification: Object.freeze(classification) };
}

/** The module as registered by default: identity persistence flag OFF. */
export const campaignsModule: EnterpriseResolverModule = createCampaignsModule();
