/**
 * R75 pump step V (narrow system capability SYSTEM_RECORD_OBSERVED_VERIFICATION; PAID; PROPOSED, NOT APPROVED by the owner): MACHINE-OBSERVED control correction.
 *
 * Owner decision (R75, items 10 and 11): where fresh, comparable, sufficient STORED evidence shows a finding with a corrective plan/link is now ABSENT, and policy does not require a person's
 * attestation, FirstTry records the OBSERVED correction itself (no customer click). Where policy requires independent human verification, the step records NOTHING and only marks that exactly
 * that one decision is needed. A machine record and a human attestation are never confusable: record mode MACHINE_OBSERVED with the SYSTEM_JOB actor (derived, see decisions/verificationMode.ts),
 * a distinct display label, and a machine record can never satisfy a policy that requires human attestation.
 *
 * Boundaries (each pinned by tests/runtime/acceptance/29_auto_verification.test.ts):
 *  - NO JIRA. Evidence is the committed run's stored snapshots, read through the same OutcomeEvidencePort the existing verification/refresh uses. A Jira task being Done is NEVER consulted: only evidence absence counts.
 *    Viewer-specific Jira task visibility (remediation discovery) stays a separate, viewer-authority read.
 *  - AUTHORITY. Own sealed system capability checked by the pump wrapper first; actor SYSTEM_JOB (not a person, equals nobody); no impersonation. Installation identity = the sealed context's tenant.
 *  - ENTITLEMENT. PAID (paidFeaturesAllowed on the state the pump handed over). Lapsed: nothing is read or written. Policy: DecisionConfig (verificationMaxAgeMs, verificationAttestation); policy unavailable/invalid = nothing.
 *  - EVIDENCE. evaluateVerification decides (sufficiency incl. COMPLETE datasets for the purpose, identity, freshness, newer than the item's baseline, new observation, classifier lifecycle).
 *    Stale / incomplete / missing / still-present evidence: nothing is written and nothing is asserted corrected.
 *  - IDEMPOTENT, BOUNDED, RESUMABLE. Record key derives from (item, baseline snapshot, candidate snapshot): a replay, concurrent pump or kill-and-resume writes one record. At most ITEMS_PER_PUMP items per
 *    invocation with a stored resume cursor and a create-only per-run done marker (namespace exl:ver:, EXCEPTION_LEDGER family: retention and delete-all already apply).
 *  - RECURRENCE. Existing pump step D (reevaluateAfterCollection) appends VERIFICATION(REGRESSED) superseding the earlier verification (machine or human) and reopens the remediation; nothing is deleted.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock, EntitlementState } from '../../domain/enterprise/sharedContracts';
import { paidFeaturesAllowed } from '../../domain/enterprise/entitlement';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { sha256Hex, parseUtcIso } from '../../domain/enterprise/canonical';
import { SYSTEM_JOB_ACTOR } from '../../domain/enterprise/actorRef';
import { createGovernanceRecord, deriveRecordId, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import {
  DEFAULT_DECISION_CONFIG, attestationRequirementOf, exceptionLifecycle, currentException, currentRemediation, evaluateVerification, isoFromMs, latestConclusiveVerification, latestVerification, loadLedger, payloadOf,
  remediationFingerprint, validateDecisionConfig, validatorOpts, verificationFingerprint,
  type DecisionConfig, type ExceptionPayload, type GovernanceStore, type RemediationPayload, type VerificationPayload,
} from '../../domain/enterprise/decisions';
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { isAlreadyExists } from '../kvlock';
import { appendWithRetry, type CommittedRunRef } from './decisionMaintenance';
import { createOutcomeEvidencePort, createReviewItemPort, nextItemIds, type CampaignRecordReader } from './decisionPorts';
import type { StepBody } from './systemGovernanceSteps';

export const SYSTEM_VERIFICATION_TIER = Object.freeze({ SYSTEM_RECORD_OBSERVED_VERIFICATION: Object.freeze({ tier: 'PAID' as const, approval: 'PROPOSED_NOT_APPROVED' as const, feature: 'automatic machine-observed control verification' }) });
export const ITEMS_PER_PUMP = 25;

export interface AutoVerificationPorts {
  readonly kv: KvStore; readonly clock: Clock; readonly entitlement: EntitlementState; readonly governance: GovernanceStore; readonly campaigns: CampaignRecordReader;
  /** Newest committed evidence run (pumpMaintenance.latestCommittedRun). */
  readonly latestRun: () => Promise<CommittedRunRef | null>;
  /** Current policy (default: the product defaults). null = unavailable or revoked: nothing is recorded. */
  readonly policy?: () => Promise<DecisionConfig | null>;
  readonly monitoringOptIn?: () => Promise<boolean>;
  /** Whether the item has a confirmed corrective task link besides a remediation plan (the stored link ledger; no Jira read). */
  readonly hasCorrectiveLink?: (reviewItemId: string) => Promise<boolean>;
}

const VER = (): string => `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}ver:`;
const doneKey = (runId: string): string => `${VER()}done:${runId}`;
const curKey = (runId: string): string => `${VER()}cur:${runId}`;
const needKey = (itemId: string): string => `${VER()}need:${itemId}`;
const isRate = (e: unknown): boolean => !!e && typeof e === 'object' && ((e as { code?: unknown }).code === 'RATE_LIMITED' || (e as { status?: unknown }).status === 429);

async function createOnce(kv: KvStore, key: string, value: unknown): Promise<boolean> {
  try { await kv.set(key, value, { ttl: ttlFor('EXCEPTION_LEDGER'), failIfExists: true }); return true; } catch (e) { if (isAlreadyExists(e)) return false; throw e; }
}

/** The one marker that says "a person must verify this item": written only when policy requires human attestation and fresh evidence shows the finding gone. No VERIFICATION record exists then. */
export interface HumanVerificationNeed { readonly reviewItemId: string; readonly runId: string; readonly candidateSnapshotId: string; readonly markedAtUtc: string }
/** Items still waiting for a person (one entry per item), re-checked against the ledger: a human attestation, a regression or a missing plan clears it. */
export async function listHumanVerificationNeeded(p: { kv: KvStore; governance: GovernanceStore; config?: DecisionConfig }): Promise<HumanVerificationNeed[]> {
  const out: HumanVerificationNeed[] = []; let cursor: string | null = null; let pages = 0;
  do {
    const page = await p.kv.list(`${VER()}need:`, cursor, 50); cursor = page.nextCursor;
    for (const k of page.keys) {
      const need = await p.kv.get(k) as HumanVerificationNeed | undefined; if (!need || typeof need.reviewItemId !== 'string') continue;
      const l = await loadLedger(p.governance, { kind: 'ITEM', id: need.reviewItemId }); if (l.status === 'INVALID') continue;
      const conclusive = latestConclusiveVerification(l.ledger.records);
      const humanDone = !!conclusive && payloadOf<VerificationPayload>(conclusive).outcome === 'VERIFIED' && conclusive.actor.kind === 'PSEUDONYM';
      const rem = currentRemediation(l.ledger.records);
      if (!humanDone && rem && payloadOf<RemediationPayload>(rem).status !== 'VERIFIED') out.push(need);
    }
  } while (cursor && ++pages < 20);
  return out;
}

type Tally = Record<string, number>;
const bump = (t: Tally, k: string): void => { t[k] = (t[k] ?? 0) + 1; };

export async function autoVerificationStep(p: AutoVerificationPorts): Promise<StepBody> {
  if (!paidFeaturesAllowed({ state: p.entitlement } as never)) return { skip: 'LICENCE_NOT_ACTIVE' };
  if (p.monitoringOptIn && (await p.monitoringOptIn()) !== true) return { skip: 'MONITORING_NOT_OPTED_IN' };
  const raw = p.policy ? await p.policy() : DEFAULT_DECISION_CONFIG;
  if (raw === null) return { skip: 'POLICY_UNAVAILABLE' };
  const pol = validateDecisionConfig(raw); if (!pol.ok) return { skip: 'POLICY_INVALID' };
  const config = pol.value;
  if ((await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;   // idle: no review item exists
  const run = await p.latestRun(); if (run === null) return { skip: 'NO_COMMITTED_EVIDENCE' };
  const nowMs = p.clock.nowMs(); const created = parseUtcIso(run.createdAtUtc) as number;
  if (!(nowMs - created <= config.verificationMaxAgeMs)) return { skip: `UNVERIFIED_STALE run=${run.runId}` };   // never assert corrected from stale evidence
  if (await p.kv.get(doneKey(run.runId)) !== undefined) return `UP_TO_DATE run=${run.runId}`;
  const cur = await p.kv.get(curKey(run.runId)) as { cursor?: string | null } | undefined;
  const page = await nextItemIds(p.campaigns, typeof cur?.cursor === 'string' ? cur.cursor : null, ITEMS_PER_PUMP);
  const items = createReviewItemPort(p.campaigns);
  const evidence = createOutcomeEvidencePort({ kv: p.kv, clock: p.clock, contextOf: (s) => (s === run.snapshotId ? run.collectionContext : null) });
  const deps = { kv: p.kv, clock: p.clock, governance: p.governance, campaigns: p.campaigns };
  const t: Tally = {}; let transient = false;
  for (const itemId of page.ids) {
    const l = await loadLedger(p.governance, { kind: 'ITEM', id: itemId });
    if (l.status === 'INVALID') { bump(t, 'LEDGER_INVALID'); continue; }
    const records = l.ledger.records;
    const rem = currentRemediation(records); const remP = rem ? payloadOf<RemediationPayload>(rem) : null;
    if (!remP && !(p.hasCorrectiveLink && await p.hasCorrectiveLink(itemId))) { bump(t, 'NO_CORRECTIVE_PLAN'); continue; }
    const conclusive = latestConclusiveVerification(records); const prior = conclusive ? payloadOf<VerificationPayload>(conclusive) : null;
    if ((remP && remP.status === 'VERIFIED') || (prior && prior.outcome === 'VERIFIED')) { bump(t, 'ALREADY_VERIFIED'); continue; }   // a later recurrence is step D's REGRESSED, which supersedes
    const exc = currentException(records); const excP = exc ? payloadOf<ExceptionPayload>(exc) : null;
    if (excP && !excP.revoked && ['ACTIVE', 'REVIEW_DUE'].includes(exceptionLifecycle(excP, nowMs))) { bump(t, 'ACCEPTED_RISK'); continue; }   // accepted risk is never converted to resolved
    const item = await items.getReviewItem(itemId); if (!item) { bump(t, 'ITEM_NOT_FOUND'); continue; }
    const baseKey = `sys.obs.${sha256Hex(`${itemId}|${item.observedIn.snapshotId}|${run.snapshotId}`).slice(0, 40)}`;
    if (records.some((r) => r.recordId === deriveRecordId('VERIFICATION', baseKey))) { bump(t, 'ALREADY_RECORDED'); continue; }
    const observation = await evidence.observe({ reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, baselineSnapshotId: item.observedIn.snapshotId, candidateSnapshotId: run.snapshotId });
    const verdict = evaluateVerification({ item, observation, prior: null, nowMs, maxAgeMs: config.verificationMaxAgeMs });
    if (verdict.outcome !== 'VERIFIED') {
      const why = verdict.reasonCodes;
      bump(t, verdict.outcome === 'STILL_PRESENT' || verdict.outcome === 'REGRESSED' ? 'STILL_PRESENT' : why.includes('EVIDENCE_STALE') ? 'UNVERIFIED_STALE' : why.some((c) => /^DATASET_NOT_COMPLETE|COVERAGE|EVIDENCE_(LEGACY|TRUNCATED)|PROJECT_IDENTITY|SCHEDULED_APP_INCOMPLETE/.test(c)) ? 'UNVERIFIED_INCOMPLETE' : 'UNVERIFIED');
      continue;
    }
    if (attestationRequirementOf(config, remP ? remP.priority : null) === 'HUMAN_REQUIRED') {
      const need: HumanVerificationNeed = { reviewItemId: itemId, runId: run.runId, candidateSnapshotId: run.snapshotId, markedAtUtc: isoFromMs(nowMs) };
      const have = await p.kv.get(needKey(itemId)) as HumanVerificationNeed | undefined;
      if (!have || have.candidateSnapshotId !== need.candidateSnapshotId) await p.kv.set(needKey(itemId), need, { ttl: ttlFor('EXCEPTION_LEDGER') });   // one marker per item, no record
      bump(t, 'HUMAN_VERIFICATION_NEEDED'); continue;
    }
    let r;
    try {
      r = await appendWithRetry(deps, itemId, nowMs, (ledger) => {
        if (ledger.records.some((x) => x.recordId === deriveRecordId('VERIFICATION', baseKey))) return { skip: 'ALREADY_APPLIED' };
        const lc = latestConclusiveVerification(ledger.records);
        if (lc && payloadOf<VerificationPayload>(lc).outcome === 'VERIFIED') return { skip: 'ALREADY_VERIFIED' };   // a person (or another pump) verified meanwhile: never overwritten by a machine record
        const lastVer = latestVerification(ledger.records), remHead = currentRemediation(ledger.records);
        const vp: VerificationPayload = {
          payloadVersion: 1, reviewItemId: itemId, findingId: item.findingId, projectId: item.projectId, candidateSnapshotId: run.snapshotId, outcome: 'VERIFIED', reasonCodes: [], lifecycleState: 'RESOLVED_VERIFIED',
          observedIn: { snapshotId: item.observedIn.snapshotId, contentHash: item.observedIn.contentHash, collectedAtUtc: item.observedIn.collectedAtUtc }, evidence: verdict.evidence, policyVersion: item.policyVersion,
          priorVerification: lc ? { recordId: lc.recordId, contentHash: lc.contentHash } : null, remediation: remHead ? { recordId: remHead.recordId, contentHash: remHead.contentHash } : null,
          requestFingerprint: verificationFingerprint({ reviewItemId: itemId, candidateSnapshotId: run.snapshotId }), verificationMode: 'MACHINE_OBSERVED',
        };
        const ver = createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: baseKey, createdAtUtc: isoFromMs(nowMs), actor: SYSTEM_JOB_ACTOR, payload: vp as unknown as Record<string, unknown>, supersedes: lastVer ? { recordId: lastVer.recordId, contentHash: lastVer.contentHash } : null }, validatorOpts);
        if (!ver.ok) return { skip: 'RECORD_INVALID' };
        const recs: GovernanceRecord[] = [ver.value];
        if (remHead) {
          const hp = payloadOf<RemediationPayload>(remHead);
          if (hp.status !== 'VERIFIED') {
            const rp: RemediationPayload = { ...hp, sequence: ledger.records.filter((x) => x.kind === 'REMEDIATION').length + 1, status: 'VERIFIED', statusReasonCode: 'VERIFICATION_VERIFIED_MACHINE_OBSERVED', verification: { recordId: ver.value.recordId, contentHash: ver.value.contentHash }, evidence: verdict.evidence ?? hp.evidence, requestFingerprint: '' };
            rp.requestFingerprint = remediationFingerprint({ ...rp, verificationRecordId: ver.value.recordId });
            const rem2 = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: `sec.${sha256Hex(`REMEDIATION\n${baseKey}`).slice(0, 40)}`, createdAtUtc: isoFromMs(nowMs), actor: SYSTEM_JOB_ACTOR, payload: rp as unknown as Record<string, unknown>, supersedes: { recordId: remHead.recordId, contentHash: remHead.contentHash } }, validatorOpts);
            if (!rem2.ok) return { skip: 'RECORD_INVALID' };
            recs.push(rem2.value);
          }
        }
        return { records: recs };
      });
    } catch (e) { if (isRate(e)) return `RATE_LIMITED run=${run.runId} (nothing half committed; resumes next pump)`; throw e; }
    if (r.status === 'APPLIED') bump(t, 'MACHINE_VERIFIED');
    else if (r.status === 'SKIPPED' && (r.code === 'ALREADY_APPLIED' || r.code === 'ALREADY_VERIFIED')) bump(t, r.code);
    else if (r.status === 'SKIPPED') { bump(t, `SKIPPED_${r.code}`); if (r.code === 'VERSION_CONFLICT_RETRIES_EXHAUSTED') transient = true; } else bump(t, 'UNCHANGED');
  }
  if (transient) return `PARTIAL run=${run.runId} ${fmt(t)} (page re-run next pump)`;
  if (page.next === null) { await createOnce(p.kv, doneKey(run.runId), { runId: run.runId, doneAtUtc: isoFromMs(nowMs) }); await p.kv.delete(curKey(run.runId)); }
  else await p.kv.set(curKey(run.runId), { cursor: page.next }, { ttl: ttlFor('EXCEPTION_LEDGER') });
  return `${page.next === null ? 'COMPLETE' : 'MORE'} run=${run.runId} ${fmt(t)}`;
}
const fmt = (t: Tally): string => Object.keys(t).sort().map((k) => `${k}=${t[k]}`).join(' ') || 'items=0';
