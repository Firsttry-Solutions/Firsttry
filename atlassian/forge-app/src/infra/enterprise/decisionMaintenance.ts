/**
 * System-side maintenance of governed decisions (R66 Integration D): idempotent exception expiry and re-evaluation after a committed collection.
 * Scheduled / queue invocations have NO administrator authority, so these functions mint no AuthContext and record NO person (actor NONE); they only append
 * records (never mutate history) through the same ledger commit (one conditional transaction, head version CAS) as the authorised path.
 *
 *  - An EXPIRED record is an EXCEPTION record that supersedes the current one with revoked = true and revokeReasonCode EXCEPTION_EXPIRED. Its idempotency key is
 *    derived from the superseded record id, so a replay, a concurrent sweep or a resume after a kill writes it exactly once. Readers (view helpers below) keep
 *    reporting such an exception as EXPIRED and its risk as RISK_ACCEPTED_EXPIRED_OPEN: an expired exception never suppresses a risk, swept or not.
 *  - reevaluateAfterCollection: for items whose latest conclusive verification is VERIFIED, a fresh sufficient observation that shows the risk present appends
 *    VERIFICATION(REGRESSED) and reopens the remediation. Accepted risk is never converted to resolved (a vanished condition is only signalled). Insufficient evidence
 *    never writes a conclusive record: a possible regression is signalled with its reasons.
 */
import { SYSTEM_JOB_ACTOR } from '../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import { canonicalJson, parseUtcIso, sha256Hex } from '../../domain/enterprise/canonical';
import { appendRecord, createGovernanceRecord, deriveRecordId, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { effectiveRiskStatus, type ExceptionTerm, type FindingForStatus } from '../../domain/enterprise/exceptionStatus';
import type { CollectionContext } from '../../domain/enterprise/evidenceRef';
import {
  DEFAULT_DECISION_CONFIG, commitLedger, currentException, currentRemediation, evaluateVerification, exceptionFingerprint, exceptionLifecycle, headsOf, isoFromMs, latestConclusiveVerification, latestVerification,
  loadLedger, payloadOf, remediationFingerprint, validatorOpts, verificationFingerprint, verificationInputOf,
  type Ledger, type ExceptionPayload, type RemediationPayload, type VerificationPayload, type ExceptionLifecycle,
} from '../../domain/enterprise/decisions';
import { createOutcomeEvidencePort, createReviewItemPort, nextItemIds, SNAPSHOT_KEY, type DecisionRuntimeDeps } from './decisionPorts';

export const EXCEPTION_EXPIRED_CODE = 'EXCEPTION_EXPIRED';
const MAX_ATTEMPTS = 3;
export const SCAN_ITEMS_PER_CALL = 50;

export interface ReevaluationTrigger { readonly kind: string; readonly reviewItemId: string; readonly findingId: string; readonly projectId: string; readonly atUtc: string; readonly detail: readonly string[] }
export interface MaintenanceResult { scanned: number; applied: Array<{ reviewItemId: string; recordIds: string[] }>; alreadyApplied: number; unchanged: number; skipped: Array<{ reviewItemId: string; code: string }>; nextCursor: string | null; triggers: ReevaluationTrigger[]; audit: AuditEvent[] }

// ---- derived views that understand the system expiry record --------------------------------------------------------------------------------------

export const isSystemExpiry = (p: ExceptionPayload): boolean => p.revoked && p.revokeReasonCode === EXCEPTION_EXPIRED_CODE;
export function lifecycleOfException(p: ExceptionPayload, nowMs: number): ExceptionLifecycle { return isSystemExpiry(p) ? 'EXPIRED' : exceptionLifecycle(p, nowMs); }
/** Risk status of a finding over the ledger: exceptions closed by the system expiry still count as expired exceptions (never as "no exception, closed"). */
export function riskStatusWithExpiry(finding: FindingForStatus, records: readonly GovernanceRecord[], asOfUtc: string, verificationMaxAgeMs: number) {
  const terms: ExceptionTerm[] = headsOf(records, 'EXCEPTION').map((r) => ({ r, p: payloadOf<ExceptionPayload>(r) })).filter(({ p }) => !p.revoked || isSystemExpiry(p))
    .map(({ r, p }) => ({ exceptionId: r.recordId, findingId: p.findingId, projectId: p.projectId, acceptedAtUtc: p.startsAtUtc, expiresAtUtc: p.expiresAtUtc }));
  return effectiveRiskStatus(finding, terms, asOfUtc, verificationInputOf(records), { verificationMaxAgeMs });
}

// ---- audit -------------------------------------------------------------------------------------------------------------------------------------------

const audit = (kind: string, outcome: AuditEvent['outcome'], subjectRef: string, evidence: string | null, reason: string | null, atMs: number): AuditEvent => {
  const occurredAtUtc = isoFromMs(atMs);
  return { eventId: `ae_${sha256Hex(canonicalJson({ kind, outcome, subjectRef, occurredAtUtc, reason, evidence })).slice(0, 32)}`, occurredAtUtc, kind, actor: SYSTEM_JOB_ACTOR, capability: null, outcome, subjectRef, evidenceContentHash: evidence, reasonCode: reason };
};

/** Append `build(ledger)` records for one item with bounded retries on a head conflict. `build` returns null when nothing is to be done for the CURRENT ledger. */
export async function appendWithRetry(deps: DecisionRuntimeDeps, itemId: string, nowMs: number, build: (l: Ledger) => { records: GovernanceRecord[] } | { skip: string } | null): Promise<{ status: 'APPLIED'; ids: string[] } | { status: 'UNCHANGED' } | { status: 'SKIPPED'; code: string }> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const loaded = await loadLedger(deps.governance, { kind: 'ITEM', id: itemId });
    if (loaded.status === 'INVALID') return { status: 'SKIPPED', code: loaded.code };
    const ledger = loaded.ledger;
    const b = build(ledger);
    if (b === null) return { status: 'UNCHANGED' };
    if ('skip' in b) return { status: 'SKIPPED', code: b.skip };
    if (ledger.head && (parseUtcIso(ledger.head.lastAtUtc) as number) > nowMs) return { status: 'SKIPPED', code: 'CLOCK_REGRESSION' };
    const created: GovernanceRecord[] = [];
    for (const rec of b.records) {
      const ap = appendRecord([...ledger.records, ...created], rec, validatorOpts);
      if (ap.status !== 'APPENDED') return { status: 'SKIPPED', code: ap.status === 'REPLAY' ? 'ALREADY_APPLIED' : `APPEND_${ap.code}` };
      created.push(ap.record);
    }
    const c = await commitLedger(deps.governance, ledger, created, isoFromMs(nowMs));
    if (c.result.status === 'COMMITTED') return { status: 'APPLIED', ids: created.map((r) => r.recordId) };
    // CONFLICT: another writer won; re-read and decide again (the builder sees the winner's records, so an applied expiry is not written twice)
  }
  return { status: 'SKIPPED', code: 'VERSION_CONFLICT_RETRIES_EXHAUSTED' };
}

// ---- exception expiry -----------------------------------------------------------------------------------------------------------------------------------

/** Append the EXPIRED record for every exception due at `nowMs`. Idempotent under replay, concurrency and kill/resume; `nextCursor` non-null means call again. */
export async function expireDueExceptions(deps: DecisionRuntimeDeps, nowMs: number, opts: { cursor?: string | null; maxItems?: number } = {}): Promise<MaintenanceResult> {
  if (!Number.isInteger(nowMs) || nowMs < 0) throw new Error('INSTANT_INVALID');
  const out: MaintenanceResult = { scanned: 0, applied: [], alreadyApplied: 0, unchanged: 0, skipped: [], nextCursor: null, triggers: [], audit: [] };
  const page = await nextItemIds(deps.campaigns, opts.cursor ?? null, Math.min(opts.maxItems ?? SCAN_ITEMS_PER_CALL, SCAN_ITEMS_PER_CALL));
  out.nextCursor = page.next;
  for (const itemId of page.ids) {
    out.scanned++;
    const st: { v: 'DONE' | 'OTHER' } = { v: 'OTHER' };
    const tr: { v: ReevaluationTrigger | null } = { v: null };
    const r = await appendWithRetry(deps, itemId, nowMs, (ledger) => {
      const exc = currentException(ledger.records);
      if (!exc) return null;
      const p = payloadOf<ExceptionPayload>(exc);
      if (isSystemExpiry(p)) { st.v = 'DONE'; return null; }
      if (p.revoked) return null;
      if (nowMs < (parseUtcIso(p.expiresAtUtc) as number)) return null;
      const next: ExceptionPayload = { ...p, revoked: true, revokeReasonCode: EXCEPTION_EXPIRED_CODE, renewsRecordId: null, requestFingerprint: '' };
      next.requestFingerprint = exceptionFingerprint({ ...next, decisionRecordId: next.decision.recordId, approvalRecordId: next.approval.recordId });
      const rec = createGovernanceRecord({ kind: 'EXCEPTION', idempotencyKey: `sys.exp.${exc.recordId}`, createdAtUtc: isoFromMs(nowMs), actor: SYSTEM_JOB_ACTOR, payload: next as unknown as Record<string, unknown>, supersedes: { recordId: exc.recordId, contentHash: exc.contentHash } }, validatorOpts);
      if (!rec.ok) return { skip: 'RECORD_INVALID' };
      const risk = riskStatusWithExpiry({ findingId: p.findingId, projectId: p.projectId, observedIn: p.evidence }, [...ledger.records, rec.value], isoFromMs(nowMs), DEFAULT_DECISION_CONFIG.verificationMaxAgeMs);
      tr.v = { kind: 'EXCEPTION_EXPIRED', reviewItemId: itemId, findingId: p.findingId, projectId: p.projectId, atUtc: isoFromMs(nowMs), detail: [risk.status] };
      return { records: [rec.value] };
    });
    if (r.status === 'APPLIED') {
      out.applied.push({ reviewItemId: itemId, recordIds: r.ids });
      out.audit.push(audit('EXCEPTION_EXPIRE_SYSTEM', 'ALLOWED', r.ids[0], null, EXCEPTION_EXPIRED_CODE, nowMs));
      if (tr.v) out.triggers.push(tr.v);
    } else if (r.status === 'SKIPPED') {
      out.skipped.push({ reviewItemId: itemId, code: r.code });
      out.audit.push(audit('EXCEPTION_EXPIRE_SYSTEM', 'FAILED', itemId, null, r.code, nowMs));
    } else if (st.v === 'DONE') out.alreadyApplied++;
    else out.unchanged++;
  }
  return out;
}

// ---- re-evaluation after a committed collection ---------------------------------------------------------------------------------------------------

export interface CommittedRunRef { readonly runId: string; readonly snapshotId: string; readonly createdAtUtc: string; readonly collectionContext: CollectionContext; /** More recent committed runs that were passed over (own records missing or invalid) with the reason: a step that works on this run says so in its note. */ readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }
/** ` passedOver=<run>:<reason>,…` when a more recent committed run was passed over, else empty: appended to a step's note so an older run is never worked on silently. */
export const passedOverNote = (run: { readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }> }): string => (run.newerRunsSkipped && run.newerRunsSkipped.length > 0 ? ` passedOver=${run.newerRunsSkipped.slice(0, 3).map((x) => `${x.runId.slice(0, 12)}:${x.reason}`).join(',')}${run.newerRunsSkipped.length > 3 ? `,+${run.newerRunsSkipped.length - 3}` : ''}` : '');
export async function reevaluateAfterCollection(deps: DecisionRuntimeDeps, run: CommittedRunRef, opts: { cursor?: string | null; maxItems?: number; verificationMaxAgeMs?: number } = {}): Promise<MaintenanceResult> {
  if (!run || !/^[A-Za-z0-9._-]{8,64}$/.test(run.runId) || !(SNAPSHOT_KEY.test(run.snapshotId) || (run.snapshotId === run.runId && /^[A-Za-z0-9._-]{8,64}$/.test(run.snapshotId))) || parseUtcIso(run.createdAtUtc) === null || (run.collectionContext !== 'ADMIN_INITIATED' && run.collectionContext !== 'SCHEDULED_APP')) throw new Error('COMMITTED_RUN_INVALID');
  const nowMs = deps.clock.nowMs();
  const maxAge = opts.verificationMaxAgeMs ?? DEFAULT_DECISION_CONFIG.verificationMaxAgeMs;
  const out: MaintenanceResult = { scanned: 0, applied: [], alreadyApplied: 0, unchanged: 0, skipped: [], nextCursor: null, triggers: [], audit: [] };
  const items = createReviewItemPort(deps.campaigns);
  const evidence = createOutcomeEvidencePort({ kv: deps.kv, clock: deps.clock, contextOf: (s) => (s === run.snapshotId ? run.collectionContext : null) });
  const page = await nextItemIds(deps.campaigns, opts.cursor ?? null, Math.min(opts.maxItems ?? SCAN_ITEMS_PER_CALL, SCAN_ITEMS_PER_CALL));
  out.nextCursor = page.next;
  for (const itemId of page.ids) {
    out.scanned++;
    const loaded = await loadLedger(deps.governance, { kind: 'ITEM', id: itemId });
    if (loaded.status === 'INVALID') { out.skipped.push({ reviewItemId: itemId, code: loaded.code }); continue; }
    const records = loaded.ledger.records;
    const prevRec = latestConclusiveVerification(records);
    const prev = prevRec ? payloadOf<VerificationPayload>(prevRec) : null;
    const exc = currentException(records);
    const excP = exc ? payloadOf<ExceptionPayload>(exc) : null;
    const wasVerified = !!prev && prev.outcome === 'VERIFIED';
    const accepted = !!excP && !excP.revoked && ['ACTIVE', 'REVIEW_DUE'].includes(exceptionLifecycle(excP, nowMs));
    if (!wasVerified && !accepted) { out.unchanged++; continue; }
    const item = await items.getReviewItem(itemId);
    if (!item) { out.skipped.push({ reviewItemId: itemId, code: 'ITEM_NOT_FOUND' }); continue; }
    const observation = await evidence.observe({ reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, baselineSnapshotId: item.observedIn.snapshotId, candidateSnapshotId: run.snapshotId });
    const verdict = evaluateVerification({ item, observation, prior: wasVerified ? prev : null, nowMs, maxAgeMs: maxAge });
    const trig = (kind: string, detail: readonly string[]) => out.triggers.push({ kind, reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, atUtc: isoFromMs(nowMs), detail });
    if (!wasVerified) {   // accepted risk stays accepted: a vanished condition is signalled, never converted to resolved
      if (verdict.outcome === 'VERIFIED') trig('ACCEPTED_RISK_CONDITION_ABSENT', []); else out.unchanged++;
      continue;
    }
    if (verdict.outcome === 'NOT_VERIFIABLE') {
      if (verdict.lifecycleState === 'RISK_REMAINS') trig('POSSIBLE_REGRESSION_EVIDENCE_INSUFFICIENT', verdict.reasonCodes); else out.unchanged++;
      continue;
    }
    if (verdict.outcome !== 'REGRESSED') { out.unchanged++; continue; }
    const baseKey = `sys.reg.${run.runId}.${itemId}`;
    const r = await appendWithRetry(deps, itemId, nowMs, (ledger) => {
      if (ledger.records.some((x) => x.recordId === deriveRecordId('VERIFICATION', baseKey))) return { skip: 'ALREADY_APPLIED' };
      const lastVer = latestVerification(ledger.records), conclusive = latestConclusiveVerification(ledger.records), remHead = currentRemediation(ledger.records);
      if (!conclusive || !lastVer) return { skip: 'NO_PRIOR_VERIFICATION' };
      const vp: VerificationPayload = {
        payloadVersion: 1, reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, candidateSnapshotId: run.snapshotId, outcome: 'REGRESSED', reasonCodes: [], lifecycleState: verdict.lifecycleState,
        observedIn: { snapshotId: item.observedIn.snapshotId, contentHash: item.observedIn.contentHash, collectedAtUtc: item.observedIn.collectedAtUtc }, evidence: verdict.evidence, policyVersion: item.policyVersion,
        priorVerification: { recordId: conclusive.recordId, contentHash: conclusive.contentHash }, remediation: remHead ? { recordId: remHead.recordId, contentHash: remHead.contentHash } : null,
        requestFingerprint: verificationFingerprint({ reviewItemId: itemId, candidateSnapshotId: run.snapshotId }),
      };
      const ver = createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: baseKey, createdAtUtc: isoFromMs(nowMs), actor: SYSTEM_JOB_ACTOR, payload: vp as unknown as Record<string, unknown>, supersedes: { recordId: lastVer.recordId, contentHash: lastVer.contentHash } }, validatorOpts);
      if (!ver.ok) return { skip: 'RECORD_INVALID' };
      const recs: GovernanceRecord[] = [ver.value];
      if (remHead) {
        const hp = payloadOf<RemediationPayload>(remHead);
        if (hp.status !== 'OPEN') {
          const p: RemediationPayload = { ...hp, sequence: ledger.records.filter((x) => x.kind === 'REMEDIATION').length + 1, status: 'OPEN', statusReasonCode: 'VERIFICATION_REGRESSED', verification: { recordId: ver.value.recordId, contentHash: ver.value.contentHash }, evidence: verdict.evidence ?? hp.evidence, requestFingerprint: '' };
          p.requestFingerprint = remediationFingerprint({ ...p, verificationRecordId: ver.value.recordId });
          const rem = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: `sec.${sha256Hex(`REMEDIATION\n${baseKey}`).slice(0, 40)}`, createdAtUtc: isoFromMs(nowMs), actor: SYSTEM_JOB_ACTOR, payload: p as unknown as Record<string, unknown>, supersedes: { recordId: remHead.recordId, contentHash: remHead.contentHash } }, validatorOpts);
          if (!rem.ok) return { skip: 'RECORD_INVALID' };
          recs.push(rem.value);
        }
      }
      return { records: recs };
    });
    if (r.status === 'APPLIED') {
      out.applied.push({ reviewItemId: itemId, recordIds: r.ids });
      out.audit.push(audit('VERIFICATION_REGRESSED_SYSTEM', 'ALLOWED', r.ids[0], verdict.evidence ? verdict.evidence.contentHash : null, 'VERIFICATION_REGRESSED', nowMs));
      trig('VERIFICATION_REGRESSED', []);
    } else if (r.status === 'SKIPPED' && r.code === 'ALREADY_APPLIED') out.alreadyApplied++;
    else if (r.status === 'SKIPPED') { out.skipped.push({ reviewItemId: itemId, code: r.code }); out.audit.push(audit('VERIFICATION_REGRESSED_SYSTEM', 'FAILED', itemId, null, r.code, nowMs)); }
    else out.unchanged++;
  }
  return out;
}
