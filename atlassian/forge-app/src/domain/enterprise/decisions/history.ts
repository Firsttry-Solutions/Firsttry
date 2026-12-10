/**
 * Read models over an item's records: item status, paged decision history, and the outcome evidence row Lane 4 puts into packs. Pure functions.
 *
 * No identifiers leave this module: actors appear only as PACK-LOCAL labels ("Actor 1", "Reviewer 1", "Approver 1"; never the install-stable pseudonym, as
 * recommended in the assurance matrix 3.2), a boolean `separationVerified`, and the permanent separation flag. Free-text justification is not part of any
 * DTO here (it stays in the customer record, internal-only classification, X10).
 */
import { verificationModeOf, VERIFICATION_MODE_LABEL } from './verificationMode';
import { isSameActor, type ActorRef } from '../actorRef';
import { fail, type Validation } from '../canonical';
import type { EffectiveRisk, StatusOptions } from '../exceptionStatus';
import type { GovernanceRecord, RecordKind } from '../governanceRecord';
import { MAX_PAGE_LIMIT, type Page, type PageRequest } from '../sharedContracts';
import type { SeparationFlag } from './constants';
import {
  approvalsFor, currentDecision, currentException, currentRemediation, decisionState, exceptionLifecycle, itemRiskStatus, latestConclusiveVerification, latestVerification, payloadOf,
  remediationDerivedState, type DecisionState, type ExceptionLifecycle,
} from './derive';
import type { ReviewItemView } from './ports';
import type { ApprovalPayload, DecisionPayload, ExceptionPayload, PolicyRef, RemediationPayload, VerificationPayload } from './payloads';

// ---- pack-local actor labels -----------------------------------------------------------------------------------------------------------------------

/** "Actor n" by first appearance in append order, stable across pages. Unattributed records are labelled as such, never merged with an actor. */
export function actorLabels(records: readonly GovernanceRecord[]): Map<string, string> {
  const seen: ActorRef[] = [];
  const out = new Map<string, string>();
  for (const r of records) {
    if (r.actor.kind !== 'PSEUDONYM') { out.set(r.recordId, 'Unattributed'); continue; }
    let i = seen.findIndex(a => isSameActor(a, r.actor));
    if (i < 0) { seen.push(r.actor); i = seen.length - 1; }
    out.set(r.recordId, `Actor ${i + 1}`);
  }
  return out;
}

// ---- paged history -------------------------------------------------------------------------------------------------------------------------------

export interface HistoryEntryDto {
  sequence: number; recordId: string; kind: RecordKind; createdAtUtc: string; supersedesRecordId: string | null; contentHash: string; actorLabel: string;
  /** Outcome or status of the record (enum value), plus fixed reason codes where the record has them. */
  summary: { outcome: string | null; status: string | null; reasonCodes: string[]; separation: SeparationFlag | null; /** R75: only on VERIFICATION records. */ verificationMode?: string; verificationModeLabel?: string };
}
const CURSOR = /^c([0-9]{1,6})$/;
export const encodeCursor = (offset: number): string => `c${offset}`;

export function summaryOf(r: GovernanceRecord): HistoryEntryDto['summary'] {
  switch (r.kind) {
    case 'DECISION': return { outcome: payloadOf<DecisionPayload>(r).outcome, status: null, reasonCodes: [], separation: null };
    case 'APPROVAL': { const p = payloadOf<ApprovalPayload>(r); return { outcome: p.outcome, status: null, reasonCodes: p.reasonCode ? [p.reasonCode] : [], separation: p.separation }; }
    case 'EXCEPTION': { const p = payloadOf<ExceptionPayload>(r); return { outcome: p.revoked ? 'REVOKED' : 'GRANTED', status: null, reasonCodes: p.revokeReasonCode ? [p.revokeReasonCode] : [], separation: p.separation }; }
    case 'REMEDIATION': return { outcome: null, status: payloadOf<RemediationPayload>(r).status, reasonCodes: [], separation: null };
    case 'VERIFICATION': { const p = payloadOf<VerificationPayload>(r); return { outcome: p.outcome, status: null, reasonCodes: [...p.reasonCodes], separation: null, verificationMode: verificationModeOf(r), verificationModeLabel: VERIFICATION_MODE_LABEL[verificationModeOf(r)] }; }
    default: return { outcome: null, status: null, reasonCodes: [], separation: null };
  }
}

/** Bounded page of the ledger in append order. A malformed cursor or limit is refused; limit is capped by the shared MAX_PAGE_LIMIT contract. */
export function pageHistory(records: readonly GovernanceRecord[], req: PageRequest): Validation<Page<HistoryEntryDto>> {
  if (!req || typeof req !== 'object' || !Number.isInteger(req.limit) || req.limit < 1 || req.limit > MAX_PAGE_LIMIT) return fail('PAGE_LIMIT_INVALID');
  let offset = 0;
  if (req.cursor !== null && req.cursor !== undefined) {
    const m = typeof req.cursor === 'string' ? CURSOR.exec(req.cursor) : null;
    if (!m) return fail('PAGE_CURSOR_INVALID');
    offset = Number(m[1]);
    if (offset > records.length) return fail('PAGE_CURSOR_OUT_OF_RANGE');
  }
  const labels = actorLabels(records);
  const slice = records.slice(offset, offset + req.limit);
  const items = slice.map((r, i): HistoryEntryDto => ({
    sequence: offset + i + 1, recordId: r.recordId, kind: r.kind, createdAtUtc: r.createdAtUtc, supersedesRecordId: r.supersedes ? r.supersedes.recordId : null,
    contentHash: r.contentHash, actorLabel: labels.get(r.recordId) as string, summary: summaryOf(r),
  }));
  const end = offset + slice.length;
  return { ok: true, value: { items, nextCursor: end < records.length ? encodeCursor(end) : null, total: records.length, truncated: false } };
}

// ---- item status ---------------------------------------------------------------------------------------------------------------------------------

export interface ItemStatusDto {
  reviewItemId: string; findingId: string; projectId: string; asOfUtc: string; riskStatus: EffectiveRisk['status']; riskReasons: string[];
  decision: { recordId: string; outcome: string; state: DecisionState } | null;
  exception: { recordId: string; lifecycle: ExceptionLifecycle; startsAtUtc: string; expiresAtUtc: string; reviewByUtc: string } | null;
  remediation: { recordId: string; state: string; deadlineUtc: string; priority: string; ownerSlot: string; instructionsKey: string } | null;
  verification: { recordId: string; outcome: string; reasonCodes: string[]; /** R75: how it was established, with its display label (never confusable). */ mode: string; modeLabel: string } | null;
  recordCount: number;
}

export function buildItemStatus(item: ReviewItemView, records: readonly GovernanceRecord[], nowMs: number, asOfUtc: string, options?: StatusOptions): ItemStatusDto {
  const risk = itemRiskStatus(item, records, asOfUtc, options);
  const dec = currentDecision(records), exc = currentException(records), rem = currentRemediation(records), ver = latestVerification(records);
  return {
    reviewItemId: item.reviewItemId, findingId: item.findingId, projectId: item.projectId, asOfUtc, riskStatus: risk.status, riskReasons: risk.reasons,
    decision: dec ? { recordId: dec.recordId, outcome: payloadOf<DecisionPayload>(dec).outcome, state: decisionState(records, dec) } : null,
    exception: exc ? { recordId: exc.recordId, lifecycle: exceptionLifecycle(payloadOf<ExceptionPayload>(exc), nowMs), startsAtUtc: payloadOf<ExceptionPayload>(exc).startsAtUtc, expiresAtUtc: payloadOf<ExceptionPayload>(exc).expiresAtUtc, reviewByUtc: payloadOf<ExceptionPayload>(exc).reviewByUtc } : null,
    remediation: rem ? (() => { const p = payloadOf<RemediationPayload>(rem); return { recordId: rem.recordId, state: remediationDerivedState(p, nowMs), deadlineUtc: p.deadlineUtc, priority: p.priority, ownerSlot: p.ownerSlot, instructionsKey: p.instructionsKey }; })() : null,
    verification: ver ? { recordId: ver.recordId, outcome: payloadOf<VerificationPayload>(ver).outcome, reasonCodes: [...payloadOf<VerificationPayload>(ver).reasonCodes], mode: verificationModeOf(ver), modeLabel: VERIFICATION_MODE_LABEL[verificationModeOf(ver)] } : null,
    recordCount: records.length,
  };
}

// ---- outcome evidence row (Lane 4 pack contract) ---------------------------------------------------------------------------------------------------

export const OUTCOME_EVIDENCE_ROW_VERSION = 1 as const;
export interface OutcomeEvidenceRow {
  rowVersion: typeof OUTCOME_EVIDENCE_ROW_VERSION; asOfUtc: string; findingId: string; projectId: string; policyVersion: PolicyRef;
  baselineEvidence: { snapshotId: string; contentHash: string; collectedAtUtc: string };
  decision: { recordId: string; contentHash: string; outcome: string; state: DecisionState; decidedAtUtc: string; reviewerLabel: string } | null;
  approval: { recordId: string; contentHash: string; outcome: string; approvedAtUtc: string; approverLabel: string; separation: SeparationFlag; separationVerified: boolean; independentApprovalEstablished: boolean } | null;
  exception: { recordId: string; contentHash: string; lifecycle: ExceptionLifecycle; startsAtUtc: string; expiresAtUtc: string; reviewByUtc: string; separation: SeparationFlag; independentApprovalEstablished: boolean } | null;
  remediation: { recordId: string; contentHash: string; state: string; deadlineUtc: string; priority: string } | null;
  verification: { recordId: string; contentHash: string; outcome: string; reasonCodes: string[]; evidenceSnapshotId: string | null; evidenceContentHash: string | null; evidenceCollectedAtUtc: string | null } | null;
  riskStatus: EffectiveRisk['status'];
  /** Permanent disclosure (product flag, not a compliance claim): true only when an approval exists and every approval/exception record in force was made by an actor separated from the reviewers. */
  independentApprovalEstablished: boolean;
  /** Chain of record ids and hashes this row is derived from, so a verifier can check every claim against the records. */
  records: Array<{ recordId: string; kind: RecordKind; contentHash: string }>;
  /** Classification: justification text is excluded from packs (internal-only). */
  justificationIncluded: false;
}

/** One pack row for an item: what a reader needs to check the outcome, with labels instead of identities and no free text. */
export function buildOutcomeEvidenceRow(item: ReviewItemView, records: readonly GovernanceRecord[], nowMs: number, asOfUtc: string, options?: StatusOptions): OutcomeEvidenceRow {
  const dec = currentDecision(records), exc = currentException(records), rem = currentRemediation(records), ver = latestConclusiveVerification(records) ?? latestVerification(records);
  const approval = dec ? approvalsFor(records, dec.recordId).filter(a => payloadOf<ApprovalPayload>(a).outcome === 'APPROVED')[0] ?? null : null;
  const risk = itemRiskStatus(item, records, asOfUtc, options);
  const ev = ver ? payloadOf<VerificationPayload>(ver).evidence : null;
  return {
    rowVersion: OUTCOME_EVIDENCE_ROW_VERSION, asOfUtc, findingId: item.findingId, projectId: item.projectId, policyVersion: item.policyVersion,
    baselineEvidence: { snapshotId: item.observedIn.snapshotId, contentHash: item.observedIn.contentHash, collectedAtUtc: item.observedIn.collectedAtUtc },
    decision: dec ? { recordId: dec.recordId, contentHash: dec.contentHash, outcome: payloadOf<DecisionPayload>(dec).outcome, state: decisionState(records, dec), decidedAtUtc: dec.createdAtUtc, reviewerLabel: 'Reviewer 1' } : null,
    approval: approval ? (() => { const p = payloadOf<ApprovalPayload>(approval); return { recordId: approval.recordId, contentHash: approval.contentHash, outcome: p.outcome, approvedAtUtc: approval.createdAtUtc, approverLabel: 'Approver 1', separation: p.separation, separationVerified: p.separation === 'SEPARATED', independentApprovalEstablished: p.independentApprovalEstablished }; })() : null,
    exception: exc ? (() => { const p = payloadOf<ExceptionPayload>(exc); return { recordId: exc.recordId, contentHash: exc.contentHash, lifecycle: exceptionLifecycle(p, nowMs), startsAtUtc: p.startsAtUtc, expiresAtUtc: p.expiresAtUtc, reviewByUtc: p.reviewByUtc, separation: p.separation, independentApprovalEstablished: p.independentApprovalEstablished }; })() : null,
    remediation: rem ? (() => { const p = payloadOf<RemediationPayload>(rem); return { recordId: rem.recordId, contentHash: rem.contentHash, state: remediationDerivedState(p, nowMs), deadlineUtc: p.deadlineUtc, priority: p.priority }; })() : null,
    verification: ver ? (() => { const p = payloadOf<VerificationPayload>(ver); return { recordId: ver.recordId, contentHash: ver.contentHash, outcome: p.outcome, reasonCodes: [...p.reasonCodes], evidenceSnapshotId: ev ? ev.snapshotId : null, evidenceContentHash: ev ? ev.contentHash : null, evidenceCollectedAtUtc: ev ? ev.collectedAtUtc : null }; })() : null,
    riskStatus: risk.status,
    independentApprovalEstablished: !!approval && payloadOf<ApprovalPayload>(approval).independentApprovalEstablished && (!exc || payloadOf<ExceptionPayload>(exc).independentApprovalEstablished),
    records: records.map(r => ({ recordId: r.recordId, kind: r.kind, contentHash: r.contentHash })),
    justificationIncluded: false,
  };
}
