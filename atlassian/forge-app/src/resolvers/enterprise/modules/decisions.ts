/**
 * Enterprise resolver module `decisions` (R66 Integration D): decisions, approvals, exceptions, remediation and verified outcomes made reachable.
 * Registered by the coordinator (modules.ts); the central guard (registry) has ALREADY decided administrator + licence for the capability when a handler runs.
 *
 *  - Writes are ADMIN_LICENSED (REVIEW, APPROVE, MANAGE_EXCEPTIONS, MANAGE_REMEDIATION). Reads of existing records are ADMIN / VIEW_EVIDENCE (the never-paywalled
 *    "read stored evidence" floor): an unlicensed install can still read and export what exists, and writes nothing.
 *  - R67 DELEGATION: the writes are authorised by the ONE central sealed AuthContext (call.auth / call.verifier) the guard issued for this invocation: a verified Jira
 *    administrator, OR a person who is not an administrator but holds an active, administrator-granted role assignment for exactly the capability (reviewer, approver,
 *    exception manager, remediation manager). The handler never probes again and never mints its own context when the guard ran; the payload can carry no actor, role,
 *    capability or licence (strict readers refuse unknown fields). Role assignments are managed by ft_assignRole_v1 / ft_revokeRole_v1 (administrator only).
 *  - IDENTITY: persistence of a person-derived reference is NOT approved (IDENTITY_PERSISTENCE_APPROVED = false). With the flag OFF every person-attributed write is
 *    REFUSED with IDENTITY_PERSISTENCE_NOT_APPROVED before any storage access. A SYNTHETIC mode (explicit option, only accepts SYN_ account strings) exists for tests.
 *    Reads use a fixed non-person viewer reference that is never stored.
 *  - Role slots: an administrator holds every slot implicitly; a delegate holds exactly the slots of his stored assignments. Separation of duties is enforced on ActorRefs across ALL slots.
 * Ports not wired in EnterpriseDeps (`governance`, `campaigns`) make a handler throw ENTERPRISE_ADAPTER_NOT_WIRED:<port> (the guard turns it into the error envelope).
 */
import { evaluateCompliance, hasRiskAcceptance } from '../../../domain/enterprise/verificationPolicy';
import { currentVerificationPolicy } from '../../../infra/enterprise/verificationPolicy';
import { randomUUID } from 'node:crypto';
import type { EnterpriseDeps, EnterpriseHandler, EnterpriseResolverModule, EnterpriseCall } from '../registry';
import { denialEnvelope } from '../licensedAdminOnly';
import { authorityNotice, authorityOfRef } from '../../../domain/enterprise/collection/authority';
import { readerKindOfCall } from '../../../infra/enterprise/disclosureGuard';
import { ADMIN_CHECK_DENIAL, ADMIN_CHECK_FROM_PROBE, ADMIN_IMPLIED_ROLES, type AuthContext, type AuthVerifier, type AdminCheck, type Capability, type AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { actorLogLabel, derivePseudonym, parseActorRef, type ActorRef } from '../../../domain/enterprise/actorRef';
import { IDENTITY_PERSISTENCE_APPROVED } from '../../../domain/enterprise/assurance/privacyAssessment';
import type { AttributionPort as AttributionReadPort } from '../../../domain/enterprise/campaigns/attributionView';
import { normalizeInstallation, type SeparationOutcome } from '../../../domain/enterprise/assurance/authorize';
import {
  DEFAULT_DECISION_CONFIG, DecisionService, latestConclusiveVerification, verificationRequirementOf, type VerificationPayload, evaluateSeparation, evaluateSeparationIndexed, issueAuthContext, loadLedger, payloadOf, currentDecision, currentException, currentRemediation, decisionContributors,
  remediationDerivedState, isoFromMs, ACTOR_LINK_WRITE_FAILED, type AttributionPort, type DecisionConfig, type MutationResult, type ReadResult, type ExceptionPayload, type RemediationPayload, type ApprovalPayload,
} from '../../../domain/enterprise/decisions';
import { planGrant, planRevoke, type RoleAssignmentEntry } from '../../../domain/enterprise/roleAssignments';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { buildActorLink } from '../../../domain/enterprise/actorLink';
import { persistenceStillAllowed } from '../../../infra/enterprise/identityConsentStore';
import { createActorLinkStore } from '../../../infra/enterprise/actorLinkStore';
import { MAX_PAGE_LIMIT } from '../../../domain/enterprise/sharedContracts';
import type { GovernanceRecord } from '../../../domain/enterprise/governanceRecord';
import { createCampaignSignoffPort, createOutcomeEvidencePort, createReviewItemPort, nextItemIds, type CampaignRecordReader, type DecisionRuntimeDeps } from '../../../infra/enterprise/decisionPorts';
import { EXCEPTION_EXPIRED_CODE, SCAN_ITEMS_PER_CALL, isSystemExpiry, lifecycleOfException, riskStatusWithExpiry } from '../../../infra/enterprise/decisionMaintenance';
import type { GovernanceStore } from '../../../domain/enterprise/decisions';

export { expireDueExceptions, reevaluateAfterCollection, type CommittedRunRef, type MaintenanceResult, type ReevaluationTrigger } from '../../../infra/enterprise/decisionMaintenance';
export { createForgeGovernanceStore } from '../../../infra/enterprise/governanceStore';

/** EnterpriseDeps plus the two ports Integration D needs (the coordinator / F supply them; absent = fail closed). */
export type DecisionsDeps = EnterpriseDeps & { readonly governance?: GovernanceStore; readonly campaigns?: CampaignRecordReader };

/**
 * S1b: a VERIFIED outcome is shown with the authority of the evidence it rests on. Qualification never grants: a reader that is not a verified administrator never receives the outcome
 * or the evidence citation of a record whose collection authority is unknown (a delegated role is not an authority to disclose it); a not-attested basis is labelled for every reader.
 * Mutates the read model in place; stored records are never rewritten.
 */
export function qualifyVerificationForReader(data: any, records: readonly GovernanceRecord[], reader: string): void {
  if (!data || !data.verification || data.verification.outcome !== 'VERIFIED') return;
  const rec = records.find((x) => x.recordId === data.verification.recordId);
  const ev = rec ? payloadOf<VerificationPayload>(rec).evidence : null;
  const authority = ev ? authorityOfRef(ev) : 'LEGACY_UNKNOWN';
  if (authority !== 'LEGACY_UNKNOWN' && authority !== 'INVOKING_USER_UNVERIFIED') return;
  data.verificationAuthority = authority; data.authorityNotice = authorityNotice(authority);
  if (authority === 'LEGACY_UNKNOWN' && reader !== 'VERIFIED_ADMIN') {
    data.verification = { ...data.verification, outcome: 'NOT_DISCLOSED_AUTHORITY_UNKNOWN', reasonCodes: [], evidenceSnapshotId: null, evidenceContentHash: null, evidenceCollectedAtUtc: null };
  }
}

export const SYNTHETIC_ACCOUNT_PREFIX = 'SYN_';
/** Fixed non-person reference used only for read contexts; never stored, never derived from an account. */
export const VIEWER_ACTOR: ActorRef = parseActorRef({ kind: 'PSEUDONYM', ref: 'ap1_0000000000000000' }).value as ActorRef;
export type IdentityMode = { mode: 'FLAG'; enabled?: () => boolean } | { mode: 'SYNTHETIC'; hmac: { hmacSha256Hex(m: string): string } };
export interface DecisionsModuleOptions {
  identity?: IdentityMode;
  config?: (deps: DecisionsDeps) => Promise<DecisionConfig> | DecisionConfig;
  emitAudit?: (events: readonly AuditEvent[]) => void;
  onReevaluation?: (triggers: readonly string[], itemId: string) => void;
  newInvocationId?: () => string;
}

type Envelope = Record<string, unknown>;
const now = (d: DecisionsDeps) => d.clock.nowMs();
const stamp = (d: DecisionsDeps) => isoFromMs(now(d));
const refuse = (d: DecisionsDeps, code: string, reasons: string[] = []): Envelope => ({ ok: false, code, message: code, reasons, generatedAtUtc: stamp(d) });
/** The installation's attribution reader (null when the deployment has no attribution secrets / the provider throws): keyed assignees are then UNAVAILABLE, never legacy. */
/** Explicit UNAVAILABLE state of the attribution reader (callers refuse keyed assignees; never legacy). */
const UNAVAILABLE_READER: AttributionReadPort | null = null;
function attributionReader(d: DecisionsDeps, tenantId: string): AttributionReadPort | null {
  let reader: AttributionReadPort | null = null; let failed = false;
  try { reader = d.attribution ? d.attribution(tenantId) : null; } catch (e) { failed = true; console.error(JSON.stringify({ marker: '[FT_DECISIONS_ATTRIBUTION_PROVIDER_FAILED]', errorName: e instanceof Error ? e.name : 'NON_ERROR' })); }
  return failed ? UNAVAILABLE_READER : reader;   // a failed provider is reported above and is UNAVAILABLE, never legacy
}
const plain = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v)) ? (v as Record<string, unknown>) : null);
const unwired = (port: string): never => { throw new Error(`ENTERPRISE_ADAPTER_NOT_WIRED:${port}`); };

function runtime(d: DecisionsDeps): DecisionRuntimeDeps & { governance: GovernanceStore; campaigns: CampaignRecordReader } {
  return { kv: d.kv, clock: d.clock, governance: d.governance ?? unwired('governance'), campaigns: d.campaigns ?? unwired('campaigns') };
}

async function adminCheck(d: DecisionsDeps): Promise<AdminCheck> {
  let out: unknown; let failed = false;
  try { out = await d.permissions.administrator(); } catch (e) { failed = true; /* AUDIT-ALLOW: return error status (CHECK_FAILED) below */ console.error(JSON.stringify({ marker: '[FT_DECISIONS_ADMIN_PROBE_FAILED]', errorName: e instanceof Error ? e.name : 'NON_ERROR' })); }
  if (failed) return 'CHECK_FAILED';   // return error status: reported above; an explicit state, a failed probe is never an allow
  return (typeof out === 'string' && ADMIN_CHECK_FROM_PROBE[out as 'GRANTED']) || 'MALFORMED';
}

export function createDecisionsModule(opts: DecisionsModuleOptions = {}): EnterpriseResolverModule {
  const identity: IdentityMode = opts.identity ?? { mode: 'FLAG' };
  const newInvocationId = opts.newInvocationId ?? (() => randomUUID());
  const emit = opts.emitAudit ?? ((events: readonly AuditEvent[]) => { for (const e of events) console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef, actor: actorLogLabel(e.actor) })); });
  const configOf = async (d: DecisionsDeps) => (opts.config ? await opts.config(d) : ((await currentVerificationPolicy(d.kv)) ?? DEFAULT_DECISION_CONFIG));   // R76b: the installation's verification policy (DEFAULT or strictest fallback disclosed on each record)

  /** Person-attributed actor, or a refusal envelope. Nothing is read or written before this returns. */
  function writerActor(d: DecisionsDeps, request: unknown): { actor: ActorRef } | { refusal: Envelope } {
    const accountId = plain(plain(request)?.context)?.accountId;
    if (identity.mode === 'SYNTHETIC') {
      if (typeof accountId !== 'string' || !accountId.startsWith(SYNTHETIC_ACCOUNT_PREFIX)) return { refusal: refuse(d, 'SYNTHETIC_IDENTITY_REQUIRED') };
      return { actor: derivePseudonym(accountId, identity.hmac) };
    }
    if (!(identity.enabled ? identity.enabled() : IDENTITY_PERSISTENCE_APPROVED)) return { refusal: refuse(d, 'IDENTITY_PERSISTENCE_NOT_APPROVED') };
    if (typeof accountId !== 'string' || accountId === '' || accountId === 'unknown') return { refusal: refuse(d, 'NO_IDENTITY') };
    return { actor: d.actors.derive(accountId) };
  }

  /** Fresh admin check + sealed context. Returns the service and the auth, or an envelope. */
  async function session(d: DecisionsDeps, request: unknown, capability: Capability, write: boolean, call?: EnterpriseCall) {
    const ctx = plain(plain(request)?.context);
    const tenantId = ctx ? normalizeInstallation(ctx.cloudId) : null;
    if (!tenantId) return { envelope: refuse(d, 'TENANT_CONTEXT_MISSING') };
    let actor: ActorRef = VIEWER_ACTOR;
    // R67: when the central guard ran (call.attribution / call.authz present) the stored actor and the verified administrator come from IT: no second probe, no second identity derivation.
    if (write && call?.attribution) { if (!call.attribution.persistable) return { envelope: refuse(d, 'IDENTITY_PERSISTENCE_NOT_APPROVED') }; actor = call.attribution.storedActor; }
    else if (write) { const w = writerActor(d, request); if ('refusal' in w) return { envelope: w.refusal }; actor = w.actor; }
    const gov = runtime(d);
    let auth: AuthContext; let verifier: AuthVerifier;
    if (call?.auth && call.verifier) {
      // THE central context of this invocation (administrator or delegate): one contract, no second probe, no second issuance.
      auth = call.auth; verifier = call.verifier;
    } else {
      // Module used without the registry guard (its own tests only): same contract, issued here from a fresh administrator check.
      const check = await adminCheck(d);
      if (check !== 'VERIFIED_ADMIN') return { envelope: denialEnvelope(ADMIN_CHECK_DENIAL[check] as never) as unknown as Envelope };
      const sealer = d.sealer();
      const invocationId = newInvocationId();
      const issued = issueAuthContext({ tenantId, invocationId, actor, adminCheck: check, roles: [...ADMIN_IMPLIED_ROLES], capabilities: [capability], issuedAtMs: now(d) }, sealer);
      if (issued.ok === false) return { envelope: denialEnvelope(issued.reason) as unknown as Envelope };
      auth = issued.context; verifier = { sealer, tenantId, invocationId };
    }
    const config = await configOf(d);
    const svc = new DecisionService({
      store: gov.governance, clock: d.clock, auth: verifier, config,
      reviewItems: createReviewItemPort(gov.campaigns, capability === 'REVIEW' ? { enforceAssignee: actor, attribution: attributionReader(d, tenantId) } : {}),
      campaigns: createCampaignSignoffPort(gov.campaigns, gov.governance, attributionReader(d, tenantId)), evidence: createOutcomeEvidencePort({ kv: d.kv, clock: d.clock }),
      attribution: attributionPort(d),
    });
    return { svc, auth, gov, config };
  }

  const recordsDto = (rs: readonly GovernanceRecord[]) => rs.map((r) => ({ recordId: r.recordId, kind: r.kind, contentHash: r.contentHash, createdAtUtc: r.createdAtUtc, supersedesRecordId: r.supersedes ? r.supersedes.recordId : null }));
  /** R68 (ID-1) / R76b: one erasable link per person-made record, create-only (a replay writes nothing new; the first link and its nonce stand, but only for the same pseudonym). Throws when a link
   *  cannot be established; the caller turns that into a REFUSED, retryable result, never a success. Records whose actor is not a person (SYSTEM_JOB / NONE, e.g. after erasure) need and get none. */
  async function putLinks(d: DecisionsDeps, records: readonly GovernanceRecord[]): Promise<void> {
    const store = createActorLinkStore(d.kv); const sealer = d.sealer();
    for (const rec of records) {
      if (rec.actor.kind !== 'PSEUDONYM') continue;
      const l = buildActorLink(rec.recordId, rec.actor, sealer.seal(`actlink-nonce:v1|${rec.recordId}`).slice(0, 32));
      if (!l) throw new Error('ACTOR_LINK_INVALID');
      if ((await store.put(l)) === 'EXISTS') { const cur = await store.get(rec.recordId); if (!cur || cur.actorRef !== l.actorRef) throw new Error('ACTOR_LINK_CONFLICT'); }
    }
  }
  /** Written BEFORE the ledger commit by DecisionService (order proof: tests/runtime/attributionAtomicity.test.ts). A failure is logged by code and surfaces as ACTOR_LINK_WRITE_FAILED. */
  function attributionPort(d: DecisionsDeps): AttributionPort {
    return { async bind(records) {
      // R76 IDENT: the customer consent is re-read at the LAST moment before the commit. A withdrawal that landed after this invocation was authorised refuses the write (nothing committed, no link written).
      if (records.some((r) => r.actor.kind === 'PSEUDONYM') && !(await persistenceStillAllowed(d))) return 'PERSISTENCE_NOT_APPROVED';
      try { await putLinks(d, records); return true; } catch { console.error(JSON.stringify({ marker: '[FT_ACTOR_LINK_WRITE_FAILED]', errorCode: ACTOR_LINK_WRITE_FAILED })); return false; }
    } };
  }
  const linkFailureEnvelope = (d: DecisionsDeps): Envelope => ({ ok: false, code: ACTOR_LINK_WRITE_FAILED, message: 'Not recorded: the link to the accountable person could not be saved, so nothing was changed. Please try again.', reasons: [], status: 'REFUSED', retryable: true, generatedAtUtc: stamp(d) });
  function mutationEnvelope(d: DecisionsDeps, r: MutationResult, itemId: string): Envelope {
    if (r.audit.length > 0) emit(r.audit);
    if (r.status === 'APPLIED' || r.status === 'REPLAY') {
      if (r.reevaluationTriggers.length > 0 && opts.onReevaluation) opts.onReevaluation(r.reevaluationTriggers, itemId);
      return { ok: true, generatedAtUtc: stamp(d), data: { status: r.status, primaryRecordId: r.primary ? r.primary.recordId : null, primaryContentHash: r.primary ? r.primary.contentHash : null, records: recordsDto(r.records), headVersion: r.headVersion, warnings: r.warnings, reevaluationTriggers: r.reevaluationTriggers, auditEventIds: r.audit.map((a) => a.eventId) } };
    }
    if (r.code === ACTOR_LINK_WRITE_FAILED) return linkFailureEnvelope(d);
    return { ok: false, code: r.code ?? r.status, message: r.code ?? r.status, reasons: r.reasons, status: r.status, headVersion: r.headVersion, retryable: r.status === 'CONFLICT', generatedAtUtc: stamp(d) };
  }

  const itemOf = (payload: Record<string, unknown> | null, k: string) => (payload && typeof payload[k] === 'string' ? (payload[k] as string) : '');
  type Method = 'recordDecision' | 'recordApproval' | 'createException' | 'revokeException' | 'saveRemediation' | 'submitVerification';
  const write = (capability: Capability, method: Method, idField: string, prepare?: (p: Record<string, unknown>) => Record<string, unknown> | string): EnterpriseHandler => async (request, call) => {
    const d = call.deps as DecisionsDeps;
    const payload = plain(plain(request)?.payload);
    if (!payload) return refuse(d, 'REQUEST_INVALID', ['REQUEST_NOT_AN_OBJECT']);
    const s = await session(d, request, capability, true, call);
    if ('envelope' in s) return s.envelope;
    let body = payload;
    if (prepare) { const p = prepare(payload); if (typeof p === 'string') return refuse(d, 'REQUEST_INVALID', [p]); body = p; }
    const result = await (s.svc[method] as (a: unknown, b: unknown) => Promise<MutationResult>)(s.auth, body);
    // R76b: a REPLAY of a record whose person link is missing (committed before the link-first ordering, or after a TTL lapse) heals it here, idempotently. An ERASED record has actor NONE and is skipped, so an
    // erased identity is never recreated; a failed heal is a REFUSED retryable result, not a success.
    if (result.status === 'REPLAY' && result.primary && await persistenceStillAllowed(d)) { try { await putLinks(d, [result.primary]); } catch { console.error(JSON.stringify({ marker: '[FT_ACTOR_LINK_WRITE_FAILED]', errorCode: ACTOR_LINK_WRITE_FAILED })); return linkFailureEnvelope(d); } }
    return mutationEnvelope(d, result, itemOf(payload, idField));
  };

  // ---- reads --------------------------------------------------------------------------------------------------------------------------------------
  const readItem = (pick: 'status' | 'row'): EnterpriseHandler => async (request, call) => {
    const d = call.deps as DecisionsDeps;
    const payload = plain(plain(request)?.payload);
    if (!payload || Object.keys(payload).some((k) => k !== 'reviewItemId')) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    const s = await session(d, request, 'VIEW_AUDIT_HISTORY', false, call);
    if ('envelope' in s) return s.envelope;
    const id = payload.reviewItemId;
    const r: ReadResult<any> = pick === 'status' ? await s.svc.getItemStatus(s.auth, id) : await s.svc.getOutcomeEvidenceRow(s.auth, id);
    if (r.status !== 'OK' || !r.data) return refuse(d, r.code ?? 'READ_REFUSED', r.reasons);
    // overlay: a system-expired exception is EXPIRED and its risk stays RISK_ACCEPTED_EXPIRED_OPEN
    const l = await loadLedger(s.gov.governance, { kind: 'ITEM', id: id as string });
    if (l.status === 'OK') r.data.headVersion = l.ledger.version;   // R76f: the version a following write must expect (the gadget sends it back; a stale value is refused as a conflict)
    if (l.status === 'OK') {
      const exc = currentException(l.ledger.records);
      if (exc && isSystemExpiry(payloadOf<ExceptionPayload>(exc)) && r.data.exception) {
        const p = payloadOf<ExceptionPayload>(exc);
        r.data.exception.lifecycle = 'EXPIRED';
        r.data.riskStatus = riskStatusWithExpiry({ findingId: p.findingId, projectId: p.projectId, observedIn: p.evidence }, l.ledger.records, isoFromMs(now(d)), s.config.verificationMaxAgeMs).status;
        if (r.data.riskReasons) r.data.riskReasons = [...new Set([...r.data.riskReasons, EXCEPTION_EXPIRED_CODE])].sort();
      }
    }
    if (pick === 'row' && l.status === 'OK') {   // R76b: historical vs CURRENT policy compliance of the latest conclusive verification (derived now, never stored as "compliant")
      const conclusive = latestConclusiveVerification(l.ledger.records);
      if (conclusive && payloadOf<VerificationPayload>(conclusive).outcome === 'VERIFIED') {
        const remHead = currentRemediation(l.ledger.records); const vp = payloadOf<VerificationPayload>(conclusive);
        r.data.verificationCompliance = evaluateCompliance(conclusive, verificationRequirementOf(s.config, remHead ? payloadOf<RemediationPayload>(remHead).priority : null, vp.findingId, hasRiskAcceptance(l.ledger.records)));
      }
    }
    if (l.status === 'OK') qualifyVerificationForReader(r.data, l.ledger.records, readerKindOfCall({ authz: call.authz, auth: call.auth, auditor: call.auditor, capability: 'VIEW_AUDIT_HISTORY' }));
    return { ok: true, generatedAtUtc: stamp(d), data: r.data };
  };
  const pageRequest = (payload: Record<string, unknown>, extra: string[]): { cursor: string | null; limit: number; extra: Record<string, unknown> } | string => {
    if (Object.keys(payload).some((k) => !['cursor', 'limit', ...extra].includes(k))) return 'REQUEST_UNKNOWN_FIELD';
    const limit = payload.limit === undefined ? 25 : payload.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) return 'PAGE_LIMIT_INVALID';
    if (payload.cursor !== undefined && payload.cursor !== null && typeof payload.cursor !== 'string') return 'PAGE_CURSOR_INVALID';
    return { cursor: (payload.cursor as string | null | undefined) ?? null, limit, extra: payload };
  };
  const queryHistory: EnterpriseHandler = async (request, call) => {
    const d = call.deps as DecisionsDeps;
    const payload = plain(plain(request)?.payload);
    const pr = payload ? pageRequest(payload, ['reviewItemId']) : 'REQUEST_NOT_AN_OBJECT';
    if (typeof pr === 'string') return refuse(d, 'REQUEST_INVALID', [pr]);
    const s = await session(d, request, 'VIEW_AUDIT_HISTORY', false, call);
    if ('envelope' in s) return s.envelope;
    const r = await s.svc.queryHistory(s.auth, payload!.reviewItemId, { cursor: pr.cursor, limit: pr.limit });
    return r.status === 'OK' ? { ok: true, generatedAtUtc: stamp(d), data: r.data } : refuse(d, r.code ?? 'READ_REFUSED', r.reasons);
  };

  /** Bounded scan over all items: rows for items with a ledger; an invalid ledger is a visible row, never dropped. */
  const scan = (name: 'exceptions' | 'remediation'): EnterpriseHandler => async (request, call) => {
    const d = call.deps as DecisionsDeps;
    const payload = plain(plain(request)?.payload);
    const pr = payload ? pageRequest(payload, name === 'remediation' ? ['state'] : []) : 'REQUEST_NOT_AN_OBJECT';
    if (typeof pr === 'string') return refuse(d, 'REQUEST_INVALID', [pr]);
    const stateFilter = pr.extra.state;
    if (stateFilter !== undefined && !['OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION', 'VERIFIED', 'FAILED_VERIFICATION', 'OVERDUE'].includes(stateFilter as string)) return refuse(d, 'REQUEST_INVALID', ['STATE_FILTER_INVALID']);
    const s = await session(d, request, 'VIEW_AUDIT_HISTORY', false, call);
    if ('envelope' in s) return s.envelope;
    const t = now(d), asOf = isoFromMs(t);
    const rows: Record<string, unknown>[] = [];
    let cursor = pr.cursor, scanned = 0, invalid = 0, complete = false;
    while (rows.length < pr.limit && scanned < SCAN_ITEMS_PER_CALL) {
      const page = await nextItemIds(s.gov.campaigns, cursor, Math.min(10, SCAN_ITEMS_PER_CALL - scanned));
      for (const id of page.ids) {
        scanned++;
        const l = await loadLedger(s.gov.governance, { kind: 'ITEM', id });
        if (l.status === 'INVALID') { invalid++; rows.push({ reviewItemId: id, ledgerStatus: 'INVALID', code: l.code }); continue; }
        const row = name === 'exceptions' ? exceptionRow(id, l.ledger.records, t, asOf, s.config) : remediationRow(id, l.ledger.records, t);
        if (row && (stateFilter === undefined || row.state === stateFilter)) rows.push(row);
      }
      cursor = page.next;
      if (cursor === null) { complete = true; break; }
    }
    return { ok: true, generatedAtUtc: stamp(d), data: { page: { items: rows, nextCursor: cursor, total: null, truncated: false }, scan: { itemsScanned: scanned, invalidLedgers: invalid, complete } } };
  };

  // ---- role assignments (administrator only) ---------------------------------------------------------------------------------------------------------
  /** Grant or revoke a delegated role slot. Administrator + licence were decided by the guard; the stored ledger is written with a compare-and-set (retry on a lost race); a repeated requestId is a REPLAY. */
  const roleWrite = (kind: 'grant' | 'revoke'): EnterpriseHandler => async (request, call) => {
    const d = call.deps as DecisionsDeps;
    const payload = plain(plain(request)?.payload);
    const allowed = kind === 'grant' ? ['requestId', 'accountId', 'slot', 'durationDays'] : ['requestId', 'accountId', 'slot'];
    if (!payload || Object.keys(payload).some((k) => !allowed.includes(k))) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    if (typeof payload.accountId !== 'string' || !/^[A-Za-z0-9:_.-]{1,128}$/.test(payload.accountId)) return refuse(d, 'REQUEST_INVALID', ['ACCOUNT_INVALID']);
    if (!d.roles) return refuse(d, 'ROLE_STORE_UNAVAILABLE');
    if (!call.attribution || !call.attribution.persistable) return refuse(d, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
    const by = call.attribution.storedActor;
    const target = d.actors.derive(payload.accountId, true);   // call.attribution.persistable was verified above
    const sod = (await configOf(d)).sod;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ledger = await d.roles.read();
      const t = now(d);
      const plan = kind === 'grant'
        ? planGrant(ledger, { requestId: payload.requestId as string, actor: target, slot: payload.slot, durationDays: payload.durationDays }, by, t, sod)
        : planRevoke(ledger, { requestId: payload.requestId as string, actor: target, slot: payload.slot }, by, t);
      if (plan.status === 'REFUSED') return refuse(d, 'REQUEST_REFUSED', [plan.code]);
      const view = (e: RoleAssignmentEntry, status: string, version: number) => ({ ok: true, generatedAtUtc: stamp(d), data: { status, assignmentId: e.assignmentId, slot: e.slot, grantedAtUtc: isoFromMs(e.grantedAtMs), expiresAtUtc: isoFromMs(e.expiresAtMs), revoked: e.revokedAtMs !== null, ledgerVersion: version } });
      if (plan.status === 'REPLAY') return view(plan.entry, 'REPLAY', ledger.version);
      const cas = await d.roles.compareAndSet(ledger.version, plan.ledger);
      if (cas.ok === false) continue;   // lost the race: re-read and re-plan (an identical request already applied becomes a REPLAY)
      const body = { kind: kind === 'grant' ? 'ROLE_ASSIGNED' : 'ROLE_REVOKED', occurredAtUtc: isoFromMs(t), assignmentId: plan.entry.assignmentId, slot: plan.entry.slot, version: plan.ledger.version };
      const event: AuditEvent = { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc: body.occurredAtUtc, kind: body.kind, actor: by, capability: 'CONFIGURE', outcome: 'ALLOWED', subjectRef: plan.entry.assignmentId, evidenceContentHash: null, reasonCode: plan.entry.slot };
      emit([event]);
      if (opts.onReevaluation) opts.onReevaluation(['REVIEW_OWNER_CHANGED'], plan.entry.assignmentId);   // adaptive rule: who may review/approve changed
      return { ...view(plan.entry, 'APPLIED', plan.ledger.version), data: { ...view(plan.entry, 'APPLIED', plan.ledger.version).data, auditEventIds: [event.eventId] } };
    }
    return { ok: false, code: 'CONFLICT', message: 'CONFLICT', reasons: [], status: 'CONFLICT', retryable: true, generatedAtUtc: stamp(d) };
  };

  const handlers: Record<string, EnterpriseHandler> = {
    ft_assignRole_v1: roleWrite('grant'),
    ft_revokeRole_v1: roleWrite('revoke'),
    ft_recordDecision_v1: write('REVIEW', 'recordDecision', 'reviewItemId'),
    ft_recordApproval_v1: write('APPROVE', 'recordApproval', 'subjectId'),
    ft_createException_v1: write('MANAGE_EXCEPTIONS', 'createException', 'reviewItemId', (p) => ('renewsExceptionRecordId' in p ? 'RENEWAL_USES_RENEW_RESOLVER' : p)),
    ft_renewException_v1: write('MANAGE_EXCEPTIONS', 'createException', 'reviewItemId', (p) => (typeof p.renewsExceptionRecordId === 'string' ? p : 'RENEWS_RECORD_ID_REQUIRED')),
    ft_revokeException_v1: write('MANAGE_EXCEPTIONS', 'revokeException', 'reviewItemId'),
    ft_saveRemediation_v1: write('MANAGE_REMEDIATION', 'saveRemediation', 'reviewItemId'),
    ft_submitVerification_v1: write('MANAGE_REMEDIATION', 'submitVerification', 'reviewItemId'),
    ft_getExceptionRegister_v1: scan('exceptions'),
    ft_listRemediation_v1: scan('remediation'),
    ft_getItemStatus_v1: readItem('status'),
    ft_queryHistory_v1: queryHistory,
    ft_getOutcomeEvidenceRow_v1: readItem('row'),
  };
  const LIC = (capability: Capability) => ({ class: 'ADMIN_LICENSED' as const, capability });
  const READ = { class: 'ADMIN' as const, capability: 'VIEW_EVIDENCE' as Capability };
  return {
    name: 'decisions', resolvers: handlers,
    classification: {
      ft_assignRole_v1: LIC('CONFIGURE'), ft_revokeRole_v1: LIC('CONFIGURE'),
      ft_recordDecision_v1: LIC('REVIEW'), ft_recordApproval_v1: LIC('APPROVE'), ft_createException_v1: LIC('MANAGE_EXCEPTIONS'), ft_renewException_v1: LIC('MANAGE_EXCEPTIONS'), ft_revokeException_v1: LIC('MANAGE_EXCEPTIONS'),
      ft_saveRemediation_v1: LIC('MANAGE_REMEDIATION'), ft_submitVerification_v1: LIC('MANAGE_REMEDIATION'),
      ft_getExceptionRegister_v1: READ, ft_listRemediation_v1: READ, ft_getItemStatus_v1: READ, ft_queryHistory_v1: READ, ft_getOutcomeEvidenceRow_v1: READ,
    },
  };
}

function exceptionRow(id: string, records: readonly GovernanceRecord[], nowMs: number, asOf: string, config: DecisionConfig): Record<string, unknown> | null {
  const exc = currentException(records);
  if (!exc) return null;
  const p = payloadOf<ExceptionPayload>(exc);
  const lifecycle = lifecycleOfException(p, nowMs);
  const chain: string[] = []; let cur: GovernanceRecord | undefined = exc;
  while (cur && cur.supersedes) { cur = records.find((r) => r.recordId === cur!.supersedes!.recordId); if (cur) chain.push(cur.recordId); }
  const risk = riskStatusWithExpiry({ findingId: p.findingId, projectId: p.projectId, observedIn: p.evidence }, records, asOf, config.verificationMaxAgeMs).status;
  const status = lifecycle === 'REVOKED' ? 'REVOKED' : lifecycle === 'EXPIRED' ? (risk === 'RESOLVED_VERIFIED' ? 'EXPIRED' : 'ACCEPTED_EXPIRED_OPEN') : lifecycle === 'NOT_YET_IN_FORCE' ? 'NOT_YET_IN_FORCE' : 'ACTIVE';
  const apr = records.find((r) => r.recordId === p.approval.recordId);
  return {
    reviewItemId: id, ledgerStatus: 'OK', state: status, lifecycle, scope: p.scope, findingId: p.findingId, projectId: p.projectId, exceptionRecordId: exc.recordId, startsAtUtc: p.startsAtUtc, expiresAtUtc: p.expiresAtUtc, reviewByUtc: p.reviewByUtc,
    approverRole: 'APPROVER', approvalOutcome: apr ? payloadOf<ApprovalPayload>(apr).outcome : null, separation: p.separation, independentApprovalEstablished: p.independentApprovalEstablished,
    renewalCount: chain.filter((c) => { const r = records.find((x) => x.recordId === c); return !!r && r.kind === 'EXCEPTION' && !payloadOf<ExceptionPayload>(r).revoked; }).length, previousExceptionRecordIds: chain.slice(0, 10), riskStatus: risk,
    expiredBySystem: isSystemExpiry(p), revokeReasonCode: p.revokeReasonCode,
  };
}
function remediationRow(id: string, records: readonly GovernanceRecord[], nowMs: number): Record<string, unknown> | null {
  const rem = currentRemediation(records);
  if (!rem) return null;
  const p = payloadOf<RemediationPayload>(rem);
  return { reviewItemId: id, ledgerStatus: 'OK', state: remediationDerivedState(p, nowMs), storedStatus: p.status, recordId: rem.recordId, ownerSlot: p.ownerSlot, deadlineUtc: p.deadlineUtc, priority: p.priority, instructionsKey: p.instructionsKey, findingId: p.findingId, projectId: p.projectId };
}

/**
 * The Lane 5 separation hook for APPROVE (deps.authorize binds it): ask the domain whether this actor may approve this subject. Fails to UNKNOWN (refused) on anything unreadable.
 * Returns DIFFERENT_ACTOR also when the single-administrator opt-in permits it (the record then carries the permanent SINGLE_ADMIN flag).
 */
export async function approvalSeparationCheck(d: DecisionsDeps, payload: unknown, actor: ActorRef, config: DecisionConfig = DEFAULT_DECISION_CONFIG, request?: unknown): Promise<SeparationOutcome> {
  const p = plain(payload);
  if (!p || (p.subjectKind !== 'ITEM' && p.subjectKind !== 'CAMPAIGN') || typeof p.subjectId !== 'string') return 'UNKNOWN';
  const gov = runtime(d);
  const contributors: ActorRef[] = [];
  if (p.subjectKind === 'ITEM') {
    const l = await loadLedger(gov.governance, { kind: 'ITEM', id: p.subjectId });
    if (l.status === 'INVALID' || !currentDecision(l.ledger.records)) return 'UNKNOWN';
    contributors.push(...decisionContributors(l.ledger.records));
  } else {
    const tenant = normalizeInstallation(plain(plain(request)?.context)?.cloudId);   // no tenant context -> no port -> keyed assignees UNAVAILABLE -> UNKNOWN (refused)
    const v = await createCampaignSignoffPort(gov.campaigns, gov.governance, tenant ? attributionReader(d, tenant) : null).getCampaignSignoff(p.subjectId, actor);
    if (!v || v.attributionUnavailable === true) return 'UNKNOWN';
    if (v.contributorIndex) {   // R77 FUTUREINT: bounded index answer; the same verdict as the scan
      const ix = evaluateSeparationIndexed(actor, v.contributorIndex, config.sod);
      return ix.allow ? 'DIFFERENT_ACTOR' : ix.reason === 'NO_IDENTITY' ? 'UNKNOWN' : 'SAME_ACTOR';
    }
    contributors.push(...v.reviewerActors);
    if (contributors.length === 0) return 'UNKNOWN';
  }
  const v = evaluateSeparation(actor, contributors, config.sod);
  return v.allow ? 'DIFFERENT_ACTOR' : v.reason === 'NO_IDENTITY' ? 'UNKNOWN' : 'SAME_ACTOR';
}

export const decisionsModule: EnterpriseResolverModule = createDecisionsModule();
