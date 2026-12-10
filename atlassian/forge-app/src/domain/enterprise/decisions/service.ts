/**
 * DecisionService: orchestration of decisions, approvals, exceptions, remediation and verification over injected ports (storage, review items, campaign
 * sign-off, evidence observation, clock). It owns no I/O of its own, reads no ambient clock, makes no Jira call and has no Jira type in its interface: the
 * INITIAL architecture is strictly read-only against Jira (a human changes Jira; the app only re-observes).
 *
 * Every mutation follows one pipeline (`mutate`):
 *   1 authorise (server-side role slot; nothing is read from storage before ALLOW)  2 request validation (strict, bounded)  3 injected clock check
 *   4 load + re-validate the item ledger (fail closed)  5 idempotent replay (same key + same request returns the STORED record; same key + different
 *   request, or a different actor, is refused)  6 head-version compare-and-set (stale version = CONFLICT, nothing written)  7 clock regression check
 *   8 operation-specific rules (`prepare`)  9 build records through createGovernanceRecord/appendRecord (append-only, supersede pointers)
 *   10 ONE conditional transaction (records + head): the loser of a race writes nothing and gets CONFLICT (or REPLAY if the winner was the same request)
 *   11 AuditEvent values returned as data (no identifiers, no free text).
 * The mandatory adaptive re-evaluation (business condition, intervention mode/phase, priority, cadence, health) is a Lane 3A/orchestrator concern: every
 * APPLIED result carries `reevaluationTriggers` naming the significant change so the caller can route it (this module does not re-evaluate by itself).
 */
import { isSameActor, NO_ACTOR, type ActorRef } from '../actorRef';
import { containsDirectIdentifier } from '../actorRef';
import { refuseLabel } from '../freeText';
import { HEX64, parseUtcIso, sha256Hex, canonicalJson } from '../canonical';
import { isEvidenceSufficient, validateEvidenceRef } from '../evidenceRef';
import { appendRecord, createGovernanceRecord, deriveRecordId, validateIdempotencyKey, validateGovernanceRecord, type GovernanceRecord, type RecordKind, type SupersedesPointer } from '../governanceRecord';
import type { AuditEvent, Capability, Clock, Page, PageRequest } from '../sharedContracts';
import { recordKey } from '../storageKeys';
import { authorize, evaluateSeparation, evaluateSeparationIndexed, type AuthContext, type AuthVerifier } from './authz';
import type { DecisionConfig } from './config';
import { resolveDecisionConfig } from './config';
import {
  APPROVAL_OUTCOMES, DAY_MS, DECISION_OUTCOMES, ESCALATION_REASONS, EXCEPTION_SCOPE, LIMITS, PAYLOAD_VERSION, REMEDIATION_MANUAL_TRANSITIONS, REMEDIATION_PRIORITIES, REMEDIATION_STATUSES,
  isValidInstantMs, isoFromMs, type ApprovalOutcome, type DecisionOutcome, type RemediationPriority, type RemediationStatus,
} from './constants';
import {
  approvalsFor, currentDecision, currentException, currentRemediation, decisionContributors, decisionState, evaluateVerification, exceptionLifecycle, latestConclusiveVerification, latestVerification, payloadOf, samePolicy,
} from './derive';
import { buildItemStatus, buildOutcomeEvidenceRow, pageHistory, type HistoryEntryDto, type ItemStatusDto, type OutcomeEvidenceRow } from './history';
import { commitLedger, loadLedger, validatorOpts, type Ledger, type LedgerSubject } from './ledger';
import { validateJustification } from './justification';
import { DEFAULT_POLICY_REF, requirementOf } from '../verificationPolicyCore';
import { assessIndependence, hasRiskAcceptance, involvedFromLedger } from '../verificationIndependence';
import { policyParamsOfConfig } from './verificationMode';
import type { CampaignSignoffPort, CampaignSignoffView, GovernanceStore, OutcomeEvidencePort, ReviewItemPort, ReviewItemView } from './ports';
import {
  approvalFingerprint, decisionFingerprint, exceptionFingerprint, remediationFingerprint, verificationFingerprint,
  type ApprovalPayload, type DecisionPayload, type ExceptionPayload, type RemediationPayload, type VerificationPayload,
} from './payloads';

export interface DecisionServiceDeps {
  store: GovernanceStore; clock: Clock; /** Per-invocation verifier: sealer, expected tenant and invocation id (supplied by the caller; no module-level registry). */ auth: AuthVerifier; reviewItems: ReviewItemPort; campaigns: CampaignSignoffPort; evidence: OutcomeEvidencePort; config: DecisionConfig;
  /** R76b: person-made records REQUIRE their erasable actor link. Called BEFORE the ledger commit (never after): true = every needed link exists; false / throw = the mutation is REFUSED with ACTOR_LINK_WRITE_FAILED and nothing is committed (a crash after this call leaves an orphan link, never a record without one). Absent = no linking (domain tests only). */
  attribution?: AttributionPort;
}
/** `true` = every needed link exists; `false` = the link could not be written (retryable); `'PERSISTENCE_NOT_APPROVED'` (R76 IDENT) = the customer consent for storing a person reference is not (or no longer) in force: nothing is written and the mutation is refused with IDENTITY_PERSISTENCE_NOT_APPROVED. */
export type AttributionBindResult = boolean | 'PERSISTENCE_NOT_APPROVED';
export interface AttributionPort { bind(records: readonly GovernanceRecord[]): Promise<AttributionBindResult> }
export const ACTOR_LINK_WRITE_FAILED = 'ACTOR_LINK_WRITE_FAILED';
export type MutationStatus = 'APPLIED' | 'REPLAY' | 'CONFLICT' | 'REFUSED';
export interface MutationResult {
  status: MutationStatus;
  /** Fixed reason code for REFUSED and CONFLICT. */
  code: string | null;
  reasons: string[];
  /** The record this call is about (new, or the stored one on REPLAY). */
  primary: GovernanceRecord | null;
  /** Every record appended by this call. */
  records: GovernanceRecord[];
  /** Ledger head version after APPLIED / REPLAY; the current version on CONFLICT; null when unknown. */
  headVersion: number | null;
  warnings: string[];
  /** Audit events as data for the caller to emit; empty on REPLAY (no mutation happened). */
  audit: AuditEvent[];
  /** Significant change the caller must route into governed re-evaluation (empty unless APPLIED). */
  reevaluationTriggers: string[];
}
export interface ReadResult<T> { status: 'OK' | 'REFUSED'; code: string | null; reasons: string[]; data: T | null }

type Prepared =
  | { ok: false; code: string; reasons?: string[] }
  | { ok: true; steps: Array<(created: GovernanceRecord[]) => StepSpec>; evidenceContentHash: string | null; subjectRef: string; warnings?: string[]; triggers: string[] };
interface StepSpec { kind: RecordKind; idempotencyKey: string; payload: Record<string, unknown>; supersedes: SupersedesPointer | null }
interface PrepareCtx { ledger: Ledger; nowMs: number; nowIso: string; actor: ActorRef }
interface Spec {
  action: string; capability: Capability; auth: unknown; subject: LedgerSubject | null; idempotencyKey: unknown; expectedHeadVersion: unknown; requestErrors: string[]; warnings: string[];
  primaryKind: RecordKind; fingerprint: string | null; prepare: (c: PrepareCtx) => Promise<Prepared>;
}

const ID_PART = /^[A-Za-z0-9_.-]{1,64}$/;
const ITEM_ID = /^rvw_[0-9a-f]{32}$/;
const CAMPAIGN_ID = /^cmp_[0-9a-f]{32}$/;
const REC_ID = /^[a-z]{2,4}_[0-9a-f]{32}$/;
const CODE = /^[A-Z][A-Z0-9_]{2,59}$/;
const OWNER_SLOT = /^[a-z][a-z0-9_-]{1,40}$/;
const INSTRUCTIONS_KEY = /^[a-z][a-z0-9._-]{2,80}$/;
const SNAPSHOT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_IDEMPOTENCY_KEY_LENGTH = 120;

export const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null) ? (v as Record<string, unknown>) : null);
/** Strict request reader: unknown fields are errors (so an `actor`, `roles` or `license` field smuggled into a request is refused, never ignored). */
function reader(req: unknown, allowed: readonly string[], errors: string[]): Record<string, unknown> {
  const r = asRecord(req);
  if (!r) { errors.push('REQUEST_NOT_AN_OBJECT'); return {}; }
  for (const k of Object.keys(r)) if (!allowed.includes(k)) errors.push('REQUEST_UNKNOWN_FIELD');
  return r;
}
const str = (r: Record<string, unknown>, k: string, re: RegExp, code: string, errors: string[]): string => { const v = r[k]; if (typeof v === 'string' && re.test(v)) return v; errors.push(code); return ''; };
const utcField = (r: Record<string, unknown>, k: string, code: string, errors: string[]): string => { const v = r[k]; if (typeof v === 'string' && parseUtcIso(v) !== null) return v; errors.push(code); return ''; };

export class DecisionService {
  private readonly d: DecisionServiceDeps;
  constructor(deps: DecisionServiceDeps) {
    if (!deps || !deps.store || !deps.clock || !deps.reviewItems || !deps.campaigns || !deps.evidence || !deps.auth || !deps.auth.sealer || typeof deps.auth.sealer.seal !== 'function') throw new Error('DECISION_SERVICE_DEPENDENCY_MISSING');
    const c = resolveDecisionConfig(deps.config);
    if (!c.ok) throw new Error('DECISION_CONFIG_INVALID');
    this.d = { ...deps, config: c.value };
  }

  // ==== public mutations ========================================================================================================================

  /** Review decision (kind DECISION), bound to the item's evidence reference, project ID identity and the policy version the item was evaluated under. */
  recordDecision(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = []; const warnings: string[] = [];
    const r = reader(req, ['reviewItemId', 'findingId', 'projectId', 'outcome', 'justification', 'expectedEvidenceContentHash', 'proposedExpiresAtUtc', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const reviewItemId = str(r, 'reviewItemId', ITEM_ID, 'REVIEW_ITEM_ID_INVALID', errors), findingId = str(r, 'findingId', ID_PART, 'FINDING_ID_INVALID', errors), projectId = str(r, 'projectId', ID_PART, 'PROJECT_ID_INVALID', errors);
    const outcome = r.outcome as DecisionOutcome;
    if (!DECISION_OUTCOMES.includes(outcome)) errors.push('DECISION_OUTCOME_INVALID');
    const j = validateJustification(r.justification); if (!j.ok) errors.push(...j.errors); else warnings.push(...j.warnings);
    const expectedHash = str(r, 'expectedEvidenceContentHash', HEX64, 'EXPECTED_EVIDENCE_HASH_INVALID', errors);
    const proposed = r.proposedExpiresAtUtc === undefined || r.proposedExpiresAtUtc === null ? null : (typeof r.proposedExpiresAtUtc === 'string' && parseUtcIso(r.proposedExpiresAtUtc) !== null ? r.proposedExpiresAtUtc : (errors.push('PROPOSED_EXPIRY_INVALID'), null));
    if (outcome === 'ACCEPT_RISK' && proposed === null && !errors.includes('PROPOSED_EXPIRY_INVALID')) errors.push('EXPIRY_REQUIRED_FOR_ACCEPT_RISK');
    if (outcome !== 'ACCEPT_RISK' && proposed !== null) errors.push('EXPIRY_ONLY_FOR_ACCEPT_RISK');
    const text = j.ok ? (j.text as string) : '';
    const fingerprint = errors.length === 0 ? decisionFingerprint({ reviewItemId, findingId, projectId, outcome, justification: text, evidenceContentHash: expectedHash, proposedExpiresAtUtc: proposed }) : null;
    return this.mutate({
      action: 'DECISION_RECORD', capability: 'REVIEW', auth, subject: { kind: 'ITEM', id: reviewItemId }, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings, primaryKind: 'DECISION', fingerprint,
      prepare: async (c) => {
        const item = await this.loadItem(reviewItemId); if (item.ok === false) return item;
        const gate = this.itemGate(item.item, findingId, projectId, true); if (gate) return gate;
        if (item.item.observedIn.contentHash !== expectedHash) return { ok: false, code: 'EVIDENCE_CHANGED' };
        if (outcome === 'ACCEPT_RISK') {
          const t = parseUtcIso(proposed) as number;
          if (t <= c.nowMs) return { ok: false, code: 'EXPIRY_NOT_IN_FUTURE' };
          if (t - c.nowMs > Math.min(this.d.config.exceptionMaxDurationDays, LIMITS.EXCEPTION_ABSOLUTE_MAX_DAYS) * DAY_MS) return { ok: false, code: 'EXPIRY_EXCEEDS_MAXIMUM' };
        }
        const exc = currentException(c.ledger.records);
        if (exc && ['ACTIVE', 'REVIEW_DUE', 'NOT_YET_IN_FORCE'].includes(exceptionLifecycle(payloadOf<ExceptionPayload>(exc), c.nowMs))) return { ok: false, code: 'DECISION_BLOCKED_BY_ACTIVE_EXCEPTION' };
        const head = currentDecision(c.ledger.records);
        const payload: DecisionPayload = {
          payloadVersion: PAYLOAD_VERSION, reviewItemId, findingId, projectId, sequence: c.ledger.records.filter(x => x.kind === 'DECISION').length + 1, outcome, justification: text,
          evidence: item.item.observedIn, policyVersion: item.item.policyVersion, proposedExpiresAtUtc: proposed, requestFingerprint: fingerprint as string,
        };
        return { ok: true, evidenceContentHash: expectedHash, subjectRef: reviewItemId, triggers: [`DECISION_${outcome}`], steps: [() => ({ kind: 'DECISION', idempotencyKey: this.key(r), payload: payload as unknown as Record<string, unknown>, supersedes: head ? { recordId: head.recordId, contentHash: head.contentHash } : null })] };
      },
    });
  }

  /** Approval, rejection or escalation (kind APPROVAL) of a decision or of a campaign sign-off, by an actor separated from every reviewer. */
  recordApproval(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = [];
    const r = reader(req, ['subjectKind', 'subjectId', 'targetRecordId', 'targetContentHash', 'outcome', 'reasonCode', 'reason', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const subjectKind = r.subjectKind === 'ITEM' || r.subjectKind === 'CAMPAIGN' ? r.subjectKind : (errors.push('SUBJECT_KIND_INVALID'), 'ITEM' as const);
    const subjectId = str(r, 'subjectId', subjectKind === 'ITEM' ? ITEM_ID : CAMPAIGN_ID, 'SUBJECT_ID_INVALID', errors);
    const targetRecordId = str(r, 'targetRecordId', REC_ID, 'TARGET_RECORD_ID_INVALID', errors), targetContentHash = str(r, 'targetContentHash', HEX64, 'TARGET_CONTENT_HASH_INVALID', errors);
    const outcome = r.outcome as ApprovalOutcome; if (!APPROVAL_OUTCOMES.includes(outcome)) errors.push('APPROVAL_OUTCOME_INVALID');
    let reasonCode: string | null = null, reason: string | null = null;
    if (outcome === 'ESCALATED') { if (typeof r.reasonCode === 'string' && (ESCALATION_REASONS as readonly string[]).includes(r.reasonCode)) reasonCode = r.reasonCode; else errors.push('ESCALATION_REASON_REQUIRED'); if (r.reason !== undefined && r.reason !== null) errors.push('REASON_TEXT_ONLY_FOR_REJECTION'); }
    else { if (r.reasonCode !== undefined && r.reasonCode !== null) errors.push('REASON_CODE_ONLY_FOR_ESCALATION'); }
    if (outcome === 'REJECTED') { const j = validateJustification(r.reason); if (j.ok) reason = j.text as string; else errors.push(...j.errors.map(e => e.replace('JUSTIFICATION', 'REJECTION_REASON'))); }
    else if (outcome === 'APPROVED' && r.reason !== undefined && r.reason !== null) errors.push('REASON_TEXT_ONLY_FOR_REJECTION');
    const target = { kind: subjectKind === 'ITEM' ? 'DECISION' as const : 'CAMPAIGN_SIGNOFF' as const, recordId: targetRecordId, contentHash: targetContentHash };
    const reviewItemId = subjectKind === 'ITEM' ? subjectId : null, campaignId = subjectKind === 'CAMPAIGN' ? subjectId : null;
    const fingerprint = errors.length === 0 ? approvalFingerprint({ outcome, target, reviewItemId, campaignId, reasonCode, reason }) : null;
    return this.mutate({
      action: 'APPROVAL_RECORD', capability: 'APPROVE', auth, subject: errors.length === 0 || subjectId !== '' ? { kind: subjectKind, id: subjectId } : null, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings: [], primaryKind: 'APPROVAL', fingerprint,
      prepare: async (c) => {
        let contributors: readonly ActorRef[]; let indexed: CampaignSignoffView['contributorIndex'] | null = null;
        let evidenceHash: string | null = null;
        if (subjectKind === 'ITEM') {
          const item = await this.loadItem(subjectId); if (item.ok === false) return item;
          if (outcome === 'APPROVED' && item.item.state !== 'REVIEWABLE') return { ok: false, code: 'ITEM_NOT_REVIEWABLE', reasons: [...item.item.notReviewableReasons] };
          const head = currentDecision(c.ledger.records);
          if (!head || head.recordId !== targetRecordId) return { ok: false, code: c.ledger.records.some(x => x.recordId === targetRecordId && x.kind === 'DECISION') ? 'TARGET_SUPERSEDED' : 'TARGET_NOT_FOUND' };
          if (head.contentHash !== targetContentHash) return { ok: false, code: 'TARGET_HASH_MISMATCH' };
          contributors = decisionContributors(c.ledger.records);
          evidenceHash = item.item.observedIn.contentHash;
        } else {
          const view = await this.d.campaigns.getCampaignSignoff(subjectId, c.actor);
          if (!view) return { ok: false, code: 'CAMPAIGN_NOT_FOUND' };
          if (view.attributionUnavailable === true) return { ok: false, code: 'ASSIGNEE_ATTRIBUTION_UNAVAILABLE' };
          if (view.campaignId !== subjectId || view.recordId !== subjectId || view.contentHash !== targetContentHash || targetRecordId !== subjectId) return { ok: false, code: 'TARGET_HASH_MISMATCH' };
          if (view.state !== 'OPEN_FOR_SIGNOFF' && outcome === 'APPROVED') return { ok: false, code: 'CAMPAIGN_NOT_OPEN_FOR_SIGNOFF' };
          contributors = view.reviewerActors; indexed = view.contributorIndex ?? null;
        }
        if (approvalsFor(c.ledger.records, targetRecordId).some(a => ['APPROVED', 'REJECTED'].includes(payloadOf<ApprovalPayload>(a).outcome))) return { ok: false, code: 'TARGET_ALREADY_FINAL' };
        let separation: ApprovalPayload['separation'] = 'NOT_APPLICABLE';
        if (outcome === 'APPROVED') {
          const v = indexed ? evaluateSeparationIndexed(c.actor, indexed, this.d.config.sod) : evaluateSeparation(c.actor, contributors, this.d.config.sod);
          if (v.allow === false) return { ok: false, code: 'SEPARATION_OF_DUTIES_VIOLATION', reasons: [v.reason as string] };
          separation = v.separation as ApprovalPayload['separation'];
        }
        const payload: ApprovalPayload = { payloadVersion: PAYLOAD_VERSION, outcome, target, reviewItemId, campaignId, reasonCode, reason, separation, independentApprovalEstablished: separation === 'SEPARATED', requestFingerprint: fingerprint as string };
        return { ok: true, evidenceContentHash: evidenceHash, subjectRef: targetRecordId, triggers: [`APPROVAL_${outcome}`], steps: [() => ({ kind: 'APPROVAL', idempotencyKey: this.key(r), payload: payload as unknown as Record<string, unknown>, supersedes: null })] };
      },
    });
  }

  /** Accepted-risk exception (kind EXCEPTION) with a MANDATORY expiry within the configured maximum. A renewal is a NEW record superseding the previous one. */
  createException(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = []; const warnings: string[] = [];
    const r = reader(req, ['reviewItemId', 'decisionRecordId', 'approvalRecordId', 'justification', 'expiresAtUtc', 'reviewByUtc', 'renewsExceptionRecordId', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const reviewItemId = str(r, 'reviewItemId', ITEM_ID, 'REVIEW_ITEM_ID_INVALID', errors), decisionRecordId = str(r, 'decisionRecordId', /^dec_[0-9a-f]{32}$/, 'DECISION_RECORD_ID_INVALID', errors), approvalRecordId = str(r, 'approvalRecordId', /^apr_[0-9a-f]{32}$/, 'APPROVAL_RECORD_ID_INVALID', errors);
    const j = validateJustification(r.justification); if (!j.ok) errors.push(...j.errors); else warnings.push(...j.warnings);
    const expiresAtUtc = r.expiresAtUtc === undefined || r.expiresAtUtc === null ? (errors.push('EXPIRY_REQUIRED'), '') : utcField(r, 'expiresAtUtc', 'EXPIRY_INVALID', errors);
    const reviewByUtc = r.reviewByUtc === undefined || r.reviewByUtc === null ? (errors.push('REVIEW_DATE_REQUIRED'), '') : utcField(r, 'reviewByUtc', 'REVIEW_DATE_INVALID', errors);
    const renews = r.renewsExceptionRecordId === undefined || r.renewsExceptionRecordId === null ? null : (typeof r.renewsExceptionRecordId === 'string' && /^exc_[0-9a-f]{32}$/.test(r.renewsExceptionRecordId) ? r.renewsExceptionRecordId : (errors.push('RENEWS_RECORD_ID_INVALID'), null));
    const text = j.ok ? (j.text as string) : '';
    const fingerprintOf = (f: string, p: string) => exceptionFingerprint({ reviewItemId, findingId: f, projectId: p, decisionRecordId, approvalRecordId, justification: text, expiresAtUtc, reviewByUtc, renewsRecordId: renews, revoked: false, revokeReasonCode: null });
    return this.mutate({
      action: 'EXCEPTION_CREATE', capability: 'MANAGE_EXCEPTIONS', auth, subject: ITEM_ID.test(reviewItemId) ? { kind: 'ITEM', id: reviewItemId } : null, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings, primaryKind: 'EXCEPTION',
      // The fingerprint needs finding and project, which are item-derived; they are part of the item identity and therefore fixed by reviewItemId. A replay compares the stored payload's fingerprint
      // computed from the same request fields, with the stored finding/project, so it is evaluated against the item in `prepare`; here the request-only digest is used for replay.
      fingerprint: errors.length === 0 ? sha256Hex(canonicalJson({ k: 'EXCEPTION_REQ', reviewItemId, decisionRecordId, approvalRecordId, justification: text, expiresAtUtc, reviewByUtc, renews })) : null,
      prepare: async (c) => {
        const item = await this.loadItem(reviewItemId); if (item.ok === false) return item;
        const gate = this.itemGate(item.item, item.item.findingId, item.item.projectId, true); if (gate) return gate;
        const dec = c.ledger.records.find(x => x.recordId === decisionRecordId && x.kind === 'DECISION');
        const head = currentDecision(c.ledger.records);
        if (!dec) return { ok: false, code: 'DECISION_NOT_FOUND' };
        if (!head || head.recordId !== dec.recordId) return { ok: false, code: 'DECISION_NOT_CURRENT' };
        const dp = payloadOf<DecisionPayload>(dec);
        if (dp.outcome !== 'ACCEPT_RISK') return { ok: false, code: 'DECISION_NOT_ACCEPT_RISK' };
        const apr = c.ledger.records.find(x => x.recordId === approvalRecordId && x.kind === 'APPROVAL');
        if (!apr) return { ok: false, code: 'APPROVAL_NOT_FOUND' };
        const ap = payloadOf<ApprovalPayload>(apr);
        if (ap.outcome !== 'APPROVED' || ap.target.recordId !== dec.recordId || ap.target.contentHash !== dec.contentHash) return { ok: false, code: 'APPROVAL_DOES_NOT_COVER_DECISION' };
        if (decisionState(c.ledger.records, dec) !== 'APPROVED') return { ok: false, code: 'DECISION_NOT_APPROVED' };
        const exp = parseUtcIso(expiresAtUtc) as number, rev = parseUtcIso(reviewByUtc) as number;
        if (exp <= c.nowMs) return { ok: false, code: 'EXPIRY_NOT_IN_FUTURE' };
        if (exp - c.nowMs > Math.min(this.d.config.exceptionMaxDurationDays, LIMITS.EXCEPTION_ABSOLUTE_MAX_DAYS) * DAY_MS) return { ok: false, code: 'EXPIRY_EXCEEDS_MAXIMUM' };
        if (dp.proposedExpiresAtUtc === null || exp > (parseUtcIso(dp.proposedExpiresAtUtc) as number)) return { ok: false, code: 'EXPIRY_EXCEEDS_APPROVED_PROPOSAL' };
        if (rev <= c.nowMs || rev > exp) return { ok: false, code: 'REVIEW_DATE_OUT_OF_RANGE' };
        if (rev - c.nowMs > this.d.config.exceptionMaxReviewIntervalDays * DAY_MS) return { ok: false, code: 'REVIEW_INTERVAL_EXCEEDS_MAXIMUM' };
        const prev = currentException(c.ledger.records);
        if (prev) {
          const pp = payloadOf<ExceptionPayload>(prev);
          if (!pp.revoked && renews !== prev.recordId) return { ok: false, code: renews === null ? 'EXCEPTION_EXISTS_USE_RENEWAL' : 'RENEWAL_TARGET_NOT_CURRENT' };
          if (renews !== null && renews !== prev.recordId) return { ok: false, code: 'RENEWAL_TARGET_NOT_CURRENT' };
          if (pp.decision.recordId === dec.recordId) return { ok: false, code: 'RENEWAL_REQUIRES_NEW_DECISION' };
        } else if (renews !== null) return { ok: false, code: 'RENEWAL_TARGET_NOT_FOUND' };
        const payload: ExceptionPayload = {
          payloadVersion: PAYLOAD_VERSION, reviewItemId, findingId: item.item.findingId, projectId: item.item.projectId, scope: EXCEPTION_SCOPE,
          decision: { recordId: dec.recordId, contentHash: dec.contentHash }, approval: { recordId: apr.recordId, contentHash: apr.contentHash }, separation: ap.separation as 'SEPARATED' | 'SINGLE_ADMIN', independentApprovalEstablished: ap.separation === 'SEPARATED',
          justification: text, startsAtUtc: c.nowIso, expiresAtUtc, reviewByUtc, renewsRecordId: renews, revoked: false, revokeReasonCode: null,
          evidence: item.item.observedIn, policyVersion: item.item.policyVersion, requestFingerprint: fingerprintOf(item.item.findingId, item.item.projectId),
        };
        return { ok: true, evidenceContentHash: item.item.observedIn.contentHash, subjectRef: reviewItemId, triggers: [prev ? 'EXCEPTION_RENEWED' : 'EXCEPTION_GRANTED'], steps: [() => ({ kind: 'EXCEPTION', idempotencyKey: this.key(r), payload: payload as unknown as Record<string, unknown>, supersedes: prev ? { recordId: prev.recordId, contentHash: prev.contentHash } : null })] };
      },
    });
  }

  /** End an exception early: a NEW record superseding the current one with revoked = true. The earlier record is untouched. */
  revokeException(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = [];
    const r = reader(req, ['reviewItemId', 'exceptionRecordId', 'reasonCode', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const reviewItemId = str(r, 'reviewItemId', ITEM_ID, 'REVIEW_ITEM_ID_INVALID', errors), exceptionRecordId = str(r, 'exceptionRecordId', /^exc_[0-9a-f]{32}$/, 'EXCEPTION_RECORD_ID_INVALID', errors), reasonCode = str(r, 'reasonCode', CODE, 'REASON_CODE_INVALID', errors);
    return this.mutate({
      action: 'EXCEPTION_REVOKE', capability: 'MANAGE_EXCEPTIONS', auth, subject: ITEM_ID.test(reviewItemId) ? { kind: 'ITEM', id: reviewItemId } : null, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings: [], primaryKind: 'EXCEPTION', fingerprint: errors.length === 0 ? sha256Hex(canonicalJson({ k: 'EXCEPTION_REVOKE_REQ', reviewItemId, exceptionRecordId, reasonCode })) : null,
      prepare: async (c) => {
        const prev = currentException(c.ledger.records);
        if (!prev || prev.recordId !== exceptionRecordId) return { ok: false, code: 'EXCEPTION_NOT_CURRENT' };
        const pp = payloadOf<ExceptionPayload>(prev);
        if (pp.revoked) return { ok: false, code: 'EXCEPTION_ALREADY_REVOKED' };
        const next: ExceptionPayload = { ...pp, revoked: true, revokeReasonCode: reasonCode, renewsRecordId: null, requestFingerprint: '' };
        next.requestFingerprint = exceptionFingerprint({ ...next, decisionRecordId: next.decision.recordId, approvalRecordId: next.approval.recordId });
        return { ok: true, evidenceContentHash: pp.evidence.contentHash, subjectRef: reviewItemId, triggers: ['EXCEPTION_REVOKED'], steps: [() => ({ kind: 'EXCEPTION', idempotencyKey: this.key(r), payload: next as unknown as Record<string, unknown>, supersedes: { recordId: prev.recordId, contentHash: prev.contentHash } })] };
      },
    });
  }

  /** Create or update a remediation record (kind REMEDIATION): ownership slot (a role label, never a person), deadline, priority, instructions text key. No Jira call exists. */
  saveRemediation(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = [];
    const r = reader(req, ['reviewItemId', 'status', 'ownerSlot', 'deadlineUtc', 'priority', 'instructionsKey', 'statusReasonCode', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const reviewItemId = str(r, 'reviewItemId', ITEM_ID, 'REVIEW_ITEM_ID_INVALID', errors);
    const status = r.status as RemediationStatus;
    if (r.status === 'OVERDUE') errors.push('REMEDIATION_OVERDUE_IS_DERIVED');
    else if (!REMEDIATION_STATUSES.includes(status)) errors.push('REMEDIATION_STATUS_INVALID');
    else if (status === 'VERIFIED' || status === 'FAILED_VERIFICATION') errors.push('REMEDIATION_STATUS_ONLY_VIA_VERIFICATION');
    const ownerSlot = str(r, 'ownerSlot', OWNER_SLOT, 'OWNER_SLOT_INVALID', errors);
    if (ownerSlot !== '' && (containsDirectIdentifier(ownerSlot) || refuseLabel(ownerSlot, 41) !== null)) errors.push('OWNER_SLOT_INVALID');   // R76 PRIV3: + pseudonym shape
    const deadlineUtc = utcField(r, 'deadlineUtc', 'DEADLINE_INVALID', errors);
    const priority = r.priority as RemediationPriority; if (!REMEDIATION_PRIORITIES.includes(priority)) errors.push('PRIORITY_INVALID');
    const instructionsKey = str(r, 'instructionsKey', INSTRUCTIONS_KEY, 'INSTRUCTIONS_KEY_INVALID', errors);
    if (instructionsKey !== '' && (containsDirectIdentifier(instructionsKey) || refuseLabel(instructionsKey, 81) !== null)) errors.push('INSTRUCTIONS_KEY_INVALID');
    const statusReasonCode = r.statusReasonCode === undefined || r.statusReasonCode === null ? null : (typeof r.statusReasonCode === 'string' && CODE.test(r.statusReasonCode) ? r.statusReasonCode : (errors.push('STATUS_REASON_CODE_INVALID'), null));
    return this.mutate({
      action: 'REMEDIATION_SAVE', capability: 'MANAGE_REMEDIATION', auth, subject: ITEM_ID.test(reviewItemId) ? { kind: 'ITEM', id: reviewItemId } : null, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings: [], primaryKind: 'REMEDIATION',
      fingerprint: errors.length === 0 ? sha256Hex(canonicalJson({ k: 'REMEDIATION_REQ', reviewItemId, status, ownerSlot, deadlineUtc, priority, instructionsKey, statusReasonCode })) : null,
      prepare: async (c) => {
        const item = await this.loadItem(reviewItemId); if (item.ok === false) return item;
        const evidence = validateEvidenceRef(item.item.observedIn); if (!evidence.ok) return { ok: false, code: 'ITEM_EVIDENCE_INVALID' };
        const head = currentRemediation(c.ledger.records);
        const deadline = parseUtcIso(deadlineUtc) as number;
        let decisionRef: { recordId: string; contentHash: string };
        if (!head) {
          const dec = currentDecision(c.ledger.records);
          if (!dec || payloadOf<DecisionPayload>(dec).outcome !== 'REMEDIATION_PLANNED') return { ok: false, code: 'REMEDIATION_REQUIRES_PLANNED_DECISION' };
          if (status !== 'OPEN') return { ok: false, code: 'REMEDIATION_INITIAL_STATUS_MUST_BE_OPEN' };
          decisionRef = { recordId: dec.recordId, contentHash: dec.contentHash };
          if (deadline <= c.nowMs) return { ok: false, code: 'DEADLINE_IN_PAST' };
          if (deadline - c.nowMs > this.d.config.remediationMaxDays * DAY_MS) return { ok: false, code: 'DEADLINE_EXCEEDS_MAXIMUM' };
        } else {
          const hp = payloadOf<RemediationPayload>(head);
          decisionRef = hp.decision;
          if (hp.status === 'VERIFIED') return { ok: false, code: 'REMEDIATION_ALREADY_VERIFIED' };
          const same = hp.status === status;
          const unchanged = same && hp.ownerSlot === ownerSlot && hp.deadlineUtc === deadlineUtc && hp.priority === priority && hp.instructionsKey === instructionsKey;
          if (unchanged) return { ok: false, code: 'REMEDIATION_NO_CHANGE' };
          if (!same && !REMEDIATION_MANUAL_TRANSITIONS[hp.status].includes(status)) return { ok: false, code: 'REMEDIATION_TRANSITION_NOT_ALLOWED', reasons: [`${hp.status}_TO_${status}`] };
          if (hp.deadlineUtc !== deadlineUtc) {
            if (deadline <= c.nowMs) return { ok: false, code: 'DEADLINE_IN_PAST' };
            if (deadline - c.nowMs > this.d.config.remediationMaxDays * DAY_MS) return { ok: false, code: 'DEADLINE_EXCEEDS_MAXIMUM' };
          }
        }
        const sevDays = this.d.config.remediationDeadlineDaysBySeverity[priority];
        if (sevDays !== undefined && deadline - c.nowMs > sevDays * DAY_MS && (!head || payloadOf<RemediationPayload>(head).deadlineUtc !== deadlineUtc)) return { ok: false, code: 'DEADLINE_EXCEEDS_SEVERITY_MAXIMUM' };
        const payload: RemediationPayload = {
          payloadVersion: PAYLOAD_VERSION, reviewItemId, findingId: item.item.findingId, projectId: item.item.projectId, sequence: c.ledger.records.filter(x => x.kind === 'REMEDIATION').length + 1, status, ownerSlot, deadlineUtc, priority, instructionsKey,
          decision: decisionRef, statusReasonCode, verification: null, evidence: item.item.observedIn, policyVersion: item.item.policyVersion,
          requestFingerprint: remediationFingerprint({ reviewItemId, findingId: item.item.findingId, projectId: item.item.projectId, status, ownerSlot, deadlineUtc, priority, instructionsKey, statusReasonCode, verificationRecordId: null }),
        };
        return { ok: true, evidenceContentHash: item.item.observedIn.contentHash, subjectRef: reviewItemId, triggers: [head ? 'REMEDIATION_UPDATED' : 'REMEDIATION_PLANNED'], steps: [() => ({ kind: 'REMEDIATION', idempotencyKey: this.key(r), payload: payload as unknown as Record<string, unknown>, supersedes: head ? { recordId: head.recordId, contentHash: head.contentHash } : null })] };
      },
    });
  }

  /**
   * Verification (kind VERIFICATION) against a candidate snapshot. The observation comes from the OutcomeEvidencePort (server side), never from the request.
   * A VERIFIED outcome needs sufficient, fresh, identity-matched evidence showing the risky condition gone; anything else is NOT_VERIFIABLE with reason codes.
   * A conclusive outcome also appends the matching REMEDIATION record in the same transaction (VERIFIED, FAILED_VERIFICATION, or reopened OPEN on REGRESSED).
   */
  submitVerification(auth: unknown, req: unknown): Promise<MutationResult> {
    const errors: string[] = [];
    const r = reader(req, ['reviewItemId', 'candidateSnapshotId', 'expectedHeadVersion', 'idempotencyKey'], errors);
    const reviewItemId = str(r, 'reviewItemId', ITEM_ID, 'REVIEW_ITEM_ID_INVALID', errors), candidateSnapshotId = str(r, 'candidateSnapshotId', SNAPSHOT_ID, 'CANDIDATE_SNAPSHOT_ID_INVALID', errors);
    return this.mutate({
      action: 'VERIFICATION_RECORD', capability: 'MANAGE_REMEDIATION', auth, subject: ITEM_ID.test(reviewItemId) ? { kind: 'ITEM', id: reviewItemId } : null, idempotencyKey: r.idempotencyKey, expectedHeadVersion: r.expectedHeadVersion,
      requestErrors: errors, warnings: [], primaryKind: 'VERIFICATION', fingerprint: errors.length === 0 ? verificationFingerprint({ reviewItemId, candidateSnapshotId }) : null,
      prepare: async (c) => {
        const item = await this.loadItem(reviewItemId); if (item.ok === false) return item;
        const observation = await this.d.evidence.observe({ reviewItemId, findingId: item.item.findingId, projectId: item.item.projectId, baselineSnapshotId: item.item.observedIn.snapshotId, candidateSnapshotId });
        const priorRec = latestConclusiveVerification(c.ledger.records);
        const prior = priorRec ? payloadOf<VerificationPayload>(priorRec) : null;
        const verdict = evaluateVerification({ item: item.item, observation, prior, nowMs: c.nowMs, maxAgeMs: this.d.config.verificationMaxAgeMs });
        const lastVer = latestVerification(c.ledger.records);
        const remHead = currentRemediation(c.ledger.records);
        const baseKey = this.key(r);
        // R76b: the attesting person's INDEPENDENCE (trusted ledger identity refs only) is judged against the installation's policy for THIS finding; a verified outcome that policy requires to be independent is refused otherwise
        const req = requirementOf(policyParamsOfConfig(this.d.config), { priority: remHead ? payloadOf<RemediationPayload>(remHead).priority : null, findingId: item.item.findingId, riskAcceptanceOnRecord: hasRiskAcceptance(c.ledger.records) });
        const ind = assessIndependence(c.actor, involvedFromLedger(c.ledger.records));
        if (verdict.outcome === 'VERIFIED' && req.independenceRequired && ind.result !== 'INDEPENDENT') return { ok: false, code: ind.result === 'SELF_REVIEW' ? 'SELF_REVIEW_NOT_INDEPENDENT' : 'INDEPENDENCE_UNDETERMINABLE', reasons: [...ind.reasons] };
        const ref = this.d.config.verificationAttestation?.policyRef ?? DEFAULT_POLICY_REF;
        const verPayload = (remRef: { recordId: string; contentHash: string } | null): VerificationPayload => ({
          payloadVersion: PAYLOAD_VERSION, reviewItemId, findingId: item.item.findingId, projectId: item.item.projectId, candidateSnapshotId, outcome: verdict.outcome, reasonCodes: verdict.reasonCodes, lifecycleState: verdict.lifecycleState,
          observedIn: { snapshotId: item.item.observedIn.snapshotId, contentHash: item.item.observedIn.contentHash, collectedAtUtc: item.item.observedIn.collectedAtUtc },
          evidence: verdict.evidence, policyVersion: item.item.policyVersion, priorVerification: priorRec ? { recordId: priorRec.recordId, contentHash: priorRec.contentHash } : null, remediation: remRef,
          requestFingerprint: verificationFingerprint({ reviewItemId, candidateSnapshotId }), verificationMode: 'HUMAN_ATTESTED',   // R76: hashed, erasure-safe action class
          verificationPolicy: { source: ref.source, policyId: ref.policyId, version: ref.version, contentHash: ref.contentHash, humanRequired: req.humanRequired, independenceRequired: req.independenceRequired, controlClass: req.controlClass }, reviewerIndependence: ind.result,
        });
        const steps: Array<(created: GovernanceRecord[]) => StepSpec> = [() => ({ kind: 'VERIFICATION', idempotencyKey: baseKey, payload: verPayload(remHead ? { recordId: remHead.recordId, contentHash: remHead.contentHash } : null) as unknown as Record<string, unknown>, supersedes: lastVer ? { recordId: lastVer.recordId, contentHash: lastVer.contentHash } : null })];
        const triggers = [`VERIFICATION_${verdict.outcome}`];
        if (remHead && verdict.outcome !== 'NOT_VERIFIABLE') {
          const hp = payloadOf<RemediationPayload>(remHead);
          const next: RemediationStatus = verdict.outcome === 'VERIFIED' ? 'VERIFIED' : verdict.outcome === 'STILL_PRESENT' ? 'FAILED_VERIFICATION' : 'OPEN';
          if (next !== hp.status) {
            steps.push(created => {
              const ver = created[0];
              const p: RemediationPayload = { ...hp, sequence: c.ledger.records.filter(x => x.kind === 'REMEDIATION').length + 1, status: next, statusReasonCode: `VERIFICATION_${verdict.outcome}`, verification: { recordId: ver.recordId, contentHash: ver.contentHash }, evidence: verdict.evidence ?? hp.evidence, requestFingerprint: '' };
              p.requestFingerprint = remediationFingerprint({ ...p, verificationRecordId: ver.recordId });
              return { kind: 'REMEDIATION', idempotencyKey: `sec.${sha256Hex(`REMEDIATION\n${baseKey}`).slice(0, 40)}`, payload: p as unknown as Record<string, unknown>, supersedes: { recordId: remHead.recordId, contentHash: remHead.contentHash } };
            });
          }
        }
        return { ok: true, evidenceContentHash: verdict.evidence ? verdict.evidence.contentHash : item.item.observedIn.contentHash, subjectRef: reviewItemId, triggers, steps };
      },
    });
  }

  // ==== reads ===================================================================================================================================

  async getItemStatus(auth: unknown, reviewItemId: unknown): Promise<ReadResult<ItemStatusDto>> {
    const g = await this.readGate(auth, reviewItemId); if (g.ok === false) return g.result;
    const now = this.d.clock.nowMs(); if (!isValidInstantMs(now)) return refusedRead('CLOCK_INVALID');
    const item = await this.loadItem(g.id); if (item.ok === false) return refusedRead(item.code);
    return { status: 'OK', code: null, reasons: [], data: buildItemStatus(item.item, g.ledger.records, now, isoFromMs(now), { verificationMaxAgeMs: this.d.config.verificationMaxAgeMs }) };
  }

  async queryHistory(auth: unknown, reviewItemId: unknown, page: PageRequest): Promise<ReadResult<Page<HistoryEntryDto>>> {
    const g = await this.readGate(auth, reviewItemId); if (g.ok === false) return g.result;
    const p = pageHistory(g.ledger.records, page);
    return p.ok ? { status: 'OK', code: null, reasons: [], data: p.value } : refusedRead('PAGE_REQUEST_INVALID', p.errors);
  }

  async getOutcomeEvidenceRow(auth: unknown, reviewItemId: unknown): Promise<ReadResult<OutcomeEvidenceRow>> {
    const g = await this.readGate(auth, reviewItemId); if (g.ok === false) return g.result;
    const now = this.d.clock.nowMs(); if (!isValidInstantMs(now)) return refusedRead('CLOCK_INVALID');
    const item = await this.loadItem(g.id); if (item.ok === false) return refusedRead(item.code);
    return { status: 'OK', code: null, reasons: [], data: buildOutcomeEvidenceRow(item.item, g.ledger.records, now, isoFromMs(now), { verificationMaxAgeMs: this.d.config.verificationMaxAgeMs }) };
  }

  // ==== internals ===============================================================================================================================

  private key(r: Record<string, unknown>): string { return r.idempotencyKey as string; }

  private async readGate(auth: unknown, reviewItemId: unknown): Promise<{ ok: true; id: string; ledger: Ledger } | { ok: false; result: ReadResult<never> }> {
    const a = authorize(auth, 'VIEW_AUDIT_HISTORY', this.d.auth, this.d.clock.nowMs());
    if (a.allow === false) return { ok: false, result: refusedRead('AUTH_DENIED', [a.reason]) };
    if (typeof reviewItemId !== 'string' || !ITEM_ID.test(reviewItemId)) return { ok: false, result: refusedRead('REVIEW_ITEM_ID_INVALID') };
    const l = await loadLedger(this.d.store, { kind: 'ITEM', id: reviewItemId });
    if (l.status === 'INVALID') return { ok: false, result: refusedRead(l.code) };
    return { ok: true, id: reviewItemId, ledger: l.ledger };
  }

  private async loadItem(reviewItemId: string): Promise<{ ok: true; item: ReviewItemView } | { ok: false; code: string; reasons?: string[] }> {
    const item = await this.d.reviewItems.getReviewItem(reviewItemId);
    if (!item || item.reviewItemId !== reviewItemId) return { ok: false, code: 'ITEM_NOT_FOUND' };
    return { ok: true, item };
  }

  /** Gate shared by decision and exception creation: item reviewable, identity matches (project ID, never key), evidence sufficient for a decision baseline. */
  private itemGate(item: ReviewItemView, findingId: string, projectId: string, needReviewable: boolean): { ok: false; code: string; reasons?: string[] } | null {
    if (needReviewable && item.state !== 'REVIEWABLE') return { ok: false, code: 'ITEM_NOT_REVIEWABLE', reasons: [...item.notReviewableReasons] };
    if (item.findingId !== findingId || item.projectId !== projectId) return { ok: false, code: 'ITEM_IDENTITY_MISMATCH' };
    const s = isEvidenceSufficient(item.observedIn, 'BASELINE_FOR_DECISION');
    if (!s.sufficient) return { ok: false, code: 'EVIDENCE_INSUFFICIENT_FOR_DECISION', reasons: s.reasons.map(x => (x.dataset ? `${x.code}:${x.dataset}` : x.code)) };
    return null;
  }

  private auditEvent(actor: ActorRef, action: string, capability: Capability | null, outcome: AuditEvent['outcome'], subjectRef: string | null, evidenceHash: string | null, reasonCode: string | null, atMs: number | null): AuditEvent {
    const occurredAtUtc = atMs !== null && isValidInstantMs(atMs) ? isoFromMs(atMs) : isoFromMs(0);
    const eventId = `ae_${sha256Hex(canonicalJson({ action, outcome, subjectRef, occurredAtUtc, reasonCode, evidenceHash })).slice(0, 32)}`;
    return { eventId, occurredAtUtc, kind: action, actor, capability, outcome, subjectRef, evidenceContentHash: evidenceHash, reasonCode };
  }

  private async mutate(s: Spec): Promise<MutationResult> {
    const empty = (status: MutationStatus, code: string | null, reasons: string[], audit: AuditEvent[], extra: Partial<MutationResult> = {}): MutationResult => ({ status, code, reasons, primary: null, records: [], headVersion: null, warnings: [], audit, reevaluationTriggers: [], ...extra });
    let actor: ActorRef = NO_ACTOR;
    const nowRaw = this.d.clock.nowMs();
    const atMs = isValidInstantMs(nowRaw) ? nowRaw : null;
    const refuse = (code: string, reasons: string[] = [], outcome: AuditEvent['outcome'] = 'FAILED', subject: string | null = s.subject ? s.subject.id : null, evidence: string | null = null): MutationResult =>
      empty('REFUSED', code, reasons, [this.auditEvent(actor, s.action, s.capability, outcome, subject, evidence, code, atMs)]);

    // 0 injected clock: authority lifetime is judged against it
    if (atMs === null) return refuse('CLOCK_INVALID');
    // 1 authorise (provenance seal, tenant, invocation, lifetime, capability, role slot): nothing is read from storage or from any port before ALLOW
    const a = authorize(s.auth, s.capability, this.d.auth, atMs);
    if (a.allow === false) return refuse('AUTH_DENIED', [a.reason as string], 'DENIED');
    const ctx = s.auth as AuthContext;
    actor = ctx.actor;
    // 2 request validation
    const keyOk = typeof s.idempotencyKey === 'string' && validateIdempotencyKey(s.idempotencyKey) && (s.idempotencyKey as string).length <= MAX_IDEMPOTENCY_KEY_LENGTH;
    const errors = [...s.requestErrors];
    if (!keyOk) errors.push('IDEMPOTENCY_KEY_INVALID');
    if (!Number.isInteger(s.expectedHeadVersion) || (s.expectedHeadVersion as number) < 0 || (s.expectedHeadVersion as number) > 1_000_000) errors.push('EXPECTED_HEAD_VERSION_INVALID');
    if (!s.subject || errors.length > 0 || s.fingerprint === null) return refuse('REQUEST_INVALID', [...new Set(errors)].sort(), 'FAILED', null);
    const nowIso = isoFromMs(atMs);
    // 4 ledger
    const loaded = await loadLedger(this.d.store, s.subject);
    if (loaded.status === 'INVALID') return refuse(loaded.code);
    const ledger = loaded.ledger;
    const key = s.idempotencyKey as string;
    // 5 replay
    const recordId = deriveRecordId(s.primaryKind, key);
    const stored = ledger.records.find(r => r.recordId === recordId);
    if (stored) return this.replayOrConflict(stored, s, ctx.actor, ledger.version);
    const elsewhere = await this.d.store.get(recordKey(s.primaryKind, recordId));
    if (elsewhere) return refuse('IDEMPOTENCY_KEY_CONFLICT');
    // 6 compare-and-set on the ledger head version
    if (ledger.version !== s.expectedHeadVersion) return empty('CONFLICT', 'VERSION_CONFLICT', [], [this.auditEvent(ctx.actor, s.action, s.capability, 'FAILED', s.subject.id, null, 'VERSION_CONFLICT', atMs)], { headVersion: ledger.version });
    // 7 clock regression
    if (ledger.head && (parseUtcIso(ledger.head.lastAtUtc) as number) > atMs) return refuse('CLOCK_REGRESSION');
    if (ledger.head && ledger.head.entries.length + 2 > LIMITS.LEDGER_MAX_RECORDS) return refuse('LEDGER_FULL');
    // 8 operation rules
    const prepared = await s.prepare({ ledger, nowMs: atMs, nowIso, actor: ctx.actor });
    if (prepared.ok === false) return refuse(prepared.code, prepared.reasons ?? []);
    // 9 build records (append-only decision from Lane 1)
    const created: GovernanceRecord[] = [];
    for (const build of prepared.steps) {
      const spec = build(created);
      const rec = createGovernanceRecord({ kind: spec.kind, idempotencyKey: spec.idempotencyKey, createdAtUtc: nowIso, actor: ctx.actor, payload: spec.payload, supersedes: spec.supersedes }, validatorOpts);
      if (rec.ok === false) return refuse('RECORD_INVALID', rec.errors.slice(0, 5), 'FAILED', s.subject.id, prepared.evidenceContentHash);
      const ap = appendRecord([...ledger.records, ...created], rec.value, validatorOpts);
      if (ap.status !== 'APPENDED') return refuse(ap.status === 'REPLAY' ? 'IDEMPOTENCY_KEY_CONFLICT' : `APPEND_${ap.code}`, [], 'FAILED', s.subject.id, prepared.evidenceContentHash);
      created.push(ap.record);
    }
    // 9b R76b: the actor link is written BEFORE the commit. Its failure refuses the whole mutation (nothing committed, retryable); it is never a success with a missing link.
    if (this.d.attribution) {
      let linked: AttributionBindResult = false;
      try { linked = await this.d.attribution.bind(created); } catch { linked = false; }
      if (linked === 'PERSISTENCE_NOT_APPROVED') return refuse('IDENTITY_PERSISTENCE_NOT_APPROVED', [], 'FAILED', s.subject.id, prepared.evidenceContentHash);
      if (linked !== true) return refuse(ACTOR_LINK_WRITE_FAILED, [], 'FAILED', s.subject.id, prepared.evidenceContentHash);
    }
    // 10 one conditional transaction
    const commit = await commitLedger(this.d.store, ledger, created, nowIso);
    if (commit.result.status === 'CONFLICT') {
      const again = await this.d.store.get(recordKey(s.primaryKind, recordId));
      if (again) {
        const v = validateGovernanceRecord(JSON.parse(again.value), validatorOpts);
        if (v.ok) { const r = this.replayOrConflict(v.value, s, ctx.actor, null); if (r.status === 'REPLAY') return r; }
      }
      const fresh = await loadLedger(this.d.store, s.subject);
      return empty('CONFLICT', 'VERSION_CONFLICT', [], [this.auditEvent(ctx.actor, s.action, s.capability, 'FAILED', s.subject.id, prepared.evidenceContentHash, 'VERSION_CONFLICT', atMs)], { headVersion: fresh.status === 'OK' ? fresh.ledger.version : null });
    }
    // 11 audit as data
    return {
      status: 'APPLIED', code: null, reasons: [], primary: created[0], records: created, headVersion: commit.head.version, warnings: [...s.warnings],
      audit: created.map(r => this.auditEvent(ctx.actor, `${s.action}${r === created[0] ? '' : '.DERIVED'}`, s.capability, 'ALLOWED', r.recordId, prepared.evidenceContentHash, null, atMs)),
      reevaluationTriggers: prepared.triggers,
    };
  }

  /** Same key: the STORED record is returned iff the request fingerprint matches and the actor is the same (or the stored actor was erased); otherwise it is a conflict. */
  private replayOrConflict(stored: GovernanceRecord, s: Spec, actor: ActorRef, version: number | null): MutationResult {
    const sameRequest = stored.kind === s.primaryKind && this.fingerprintOfStored(stored) === s.fingerprint;
    const sameActor = stored.actor.kind !== 'PSEUDONYM' || isSameActor(stored.actor, actor);
    if (sameRequest && sameActor) return { status: 'REPLAY', code: null, reasons: [], primary: stored, records: [], headVersion: version, warnings: [], audit: [], reevaluationTriggers: [] };
    return { status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT', reasons: [], primary: null, records: [], headVersion: version, warnings: [], audit: [this.auditEvent(actor, s.action, s.capability, 'FAILED', s.subject ? s.subject.id : null, null, 'IDEMPOTENCY_KEY_CONFLICT', this.d.clock.nowMs())], reevaluationTriggers: [] };
  }

  /** Request-only digest recomputed from a STORED record, so a replay is judged on what the caller asked for, never on server-derived fields (EXCEPTION and REMEDIATION payload fingerprints cover those). */
  private fingerprintOfStored(r: GovernanceRecord): string | null {
    switch (r.kind) {
      case 'DECISION': case 'APPROVAL': case 'VERIFICATION': return (r.payload as { requestFingerprint: string }).requestFingerprint;
      case 'EXCEPTION': {
        const p = payloadOf<ExceptionPayload>(r);
        return p.revoked
          ? sha256Hex(canonicalJson({ k: 'EXCEPTION_REVOKE_REQ', reviewItemId: p.reviewItemId, exceptionRecordId: r.supersedes ? r.supersedes.recordId : '', reasonCode: p.revokeReasonCode }))
          : sha256Hex(canonicalJson({ k: 'EXCEPTION_REQ', reviewItemId: p.reviewItemId, decisionRecordId: p.decision.recordId, approvalRecordId: p.approval.recordId, justification: p.justification, expiresAtUtc: p.expiresAtUtc, reviewByUtc: p.reviewByUtc, renews: p.renewsRecordId }));
      }
      case 'REMEDIATION': {
        const p = payloadOf<RemediationPayload>(r);
        return sha256Hex(canonicalJson({ k: 'REMEDIATION_REQ', reviewItemId: p.reviewItemId, status: p.status, ownerSlot: p.ownerSlot, deadlineUtc: p.deadlineUtc, priority: p.priority, instructionsKey: p.instructionsKey, statusReasonCode: p.statusReasonCode }));
      }
      default: return null;
    }
  }
}

const refusedRead = <T = never>(code: string, reasons: string[] = []): ReadResult<T> => ({ status: 'REFUSED', code, reasons, data: null });
