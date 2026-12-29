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
  DEFAULT_DECISION_CONFIG, verificationRequirementOf, exceptionLifecycle, currentException, currentRemediation, evaluateVerification, isoFromMs, latestConclusiveVerification, latestVerification, loadLedger, payloadOf,
  remediationFingerprint, validateDecisionConfig, validatorOpts, verificationFingerprint,
  verificationModeOf, type DecisionConfig, type ExceptionPayload, type GovernanceStore, type RemediationPayload, type RemediationPriority, type VerificationPayload,
} from '../../domain/enterprise/decisions';
import { DEFAULT_POLICY_REF, assessIndependence, hasRiskAcceptance, involvedFromLedger, whyRequired, WHO_CANNOT_REVIEW, REVIEWER_TEXT, type Independence, type VerificationPolicyRef, type VerificationRequirement } from '../../domain/enterprise/verificationPolicy';
import type { ActorRef } from '../../domain/enterprise/actorRef';
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { isAlreadyExists } from '../kvlock';
import { appendWithRetry, passedOverNote, type CommittedRunRef } from './decisionMaintenance';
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

/**
 * The one marker that says "a person must verify this item": written only when policy requires human attestation and fresh evidence shows the finding gone. No VERIFICATION record exists then.
 * R76: it carries the ALREADY PREPARED machine evidence (the observed absence: snapshot id, hash, collection time) so the person is asked only for the remaining decision.
 */
export interface HumanVerificationNeed {
  readonly reviewItemId: string; readonly runId: string; readonly candidateSnapshotId: string; readonly markedAtUtc: string;
  readonly findingId?: string; readonly projectId?: string; readonly priority?: RemediationPriority | null;
  readonly evidence?: { readonly snapshotId: string; readonly contentHash: string; readonly collectedAtUtc: string };
}
export const HUMAN_LIST = Object.freeze({ MAX_MARKERS: 200, MAX_ITEMS: 50, MAX_REOBSERVE: 25 });
export type HumanVerificationState = 'AWAITING_ATTESTATION' | 'STALE_EVIDENCE';
/** One item of the list. Only ids, the finding id, the machine evidence reference and the single remaining decision: no Jira data, no text from the customer's Jira. */
export interface HumanVerificationItem {
  readonly reviewItemId: string; readonly findingId: string; readonly projectId: string; readonly priority: RemediationPriority | null; readonly state: HumanVerificationState;
  readonly evidence: { readonly snapshotId: string; readonly contentHash: string; readonly collectedAtUtc: string } | null;
  /** Prepared by FirstTry from stored evidence; never an attestation. */
  readonly preparedBy: 'MACHINE_OBSERVATION'; readonly markedAtUtc: string;
  readonly remainingDecision: string;
  /** R76b: the requirement under the policy in force, WHY independent review is needed, who cannot review, and (for the viewing person only) whether THEY can. No identities. */
  readonly requirement: { readonly humanRequired: boolean; readonly independenceRequired: boolean; readonly controlClass: string; readonly mandatory: boolean; readonly reasons: readonly string[] };
  readonly whyIndependent: string; readonly whoCannotReview: string;
  readonly reviewer: { readonly state: Independence | 'NOT_ASSESSED'; readonly text: string; /** Decided here: false when independent review is required and THIS viewer is not shown to be independent. */ readonly canAttest: boolean };
  /** Ledger head version read now: the existing submitVerification action needs it (optimistic concurrency); a change in between is a CONFLICT, never an overwrite. */
  readonly headVersion: number;
}
export interface HumanVerificationRead {
  readonly items: readonly HumanVerificationItem[];
  /** Items that are valid after revalidation (>= items.length when capped). */
  readonly total: number;
  /** True when the enumeration was not complete (marker scan cap, item cap, revalidation budget, unreadable ledgers, unavailable policy): the count is then a lower bound. */
  readonly incomplete: boolean; readonly incompleteReasons: readonly string[];
  /** Markers that were NOT listed after revalidation, by reason (counts only; no item references). */
  readonly dropped: Readonly<Record<string, number>>;
}
const REMAINING_DECISION = 'FirstTry observed the finding absent in stored evidence (this is a machine observation, not an attestation). The remaining decision is yours: attest the correction as an independent person.';

/**
 * Items still waiting for a person, REVALIDATED NOW (nothing is trusted from the marker alone): a human attestation, a missing plan, a recurrence in newer stored evidence, a policy that no longer
 * requires a person, an accepted risk, a stale observation (state STALE_EVIDENCE, not approvable) and an unreadable ledger all change or remove the entry. Stored evidence and ledger only: NO Jira read.
 * Viewer authority (who may see which project) is applied by the caller; this function returns ids and machine evidence references only. Incomplete enumeration is disclosed, never silent.
 */
export async function readHumanVerificationList(p: { kv: KvStore; governance: GovernanceStore; campaigns?: CampaignRecordReader; clock: Clock; /** The viewing person's trusted actor ref (server-derived); absent = independence not assessed for a viewer. */ viewer?: ActorRef; policy?: () => Promise<DecisionConfig | null>; latestRun?: () => Promise<CommittedRunRef | null>; hasCorrectiveLink?: (reviewItemId: string) => Promise<boolean> }): Promise<HumanVerificationRead> {
  const dropped: Record<string, number> = {}; const drop = (k: string): void => { dropped[k] = (dropped[k] ?? 0) + 1; };
  const reasons = new Set<string>();
  const raw = p.policy ? await p.policy() : DEFAULT_DECISION_CONFIG;
  const pol = raw === null ? null : validateDecisionConfig(raw);
  if (!pol || !pol.ok) return { items: [], total: 0, incomplete: true, incompleteReasons: ['POLICY_UNAVAILABLE'], dropped };   // nothing is approvable without a valid policy
  const config = pol.value; const nowMs = p.clock.nowMs();
  const run = p.latestRun ? await p.latestRun() : null;
  const evidence = run && p.campaigns ? createOutcomeEvidencePort({ kv: p.kv, clock: p.clock, contextOf: (sid) => (sid === run.snapshotId ? run.collectionContext : null) }) : null;
  const items = p.campaigns ? createReviewItemPort(p.campaigns) : null;
  const out: HumanVerificationItem[] = []; let valid = 0, scanned = 0, reobserved = 0; let cursor: string | null = null; let more = false;
  scan: do {
    const page = await p.kv.list(`${VER()}need:`, cursor, 50); cursor = page.nextCursor;
    for (const k of page.keys) {
      if (scanned++ >= HUMAN_LIST.MAX_MARKERS) { more = true; break scan; }
      const need = await p.kv.get(k) as HumanVerificationNeed | undefined;
      if (!need || typeof need.reviewItemId !== 'string') { drop('MARKER_UNREADABLE'); continue; }
      const l = await loadLedger(p.governance, { kind: 'ITEM', id: need.reviewItemId });
      if (l.status === 'INVALID') { drop('LEDGER_UNREADABLE'); reasons.add('LEDGER_UNREADABLE'); continue; }
      const records = l.ledger.records;
      const conclusive = latestConclusiveVerification(records); const cp = conclusive ? payloadOf<VerificationPayload>(conclusive) : null;
      if (cp && cp.outcome === 'VERIFIED' && conclusive && verificationModeOf(conclusive).startsWith('HUMAN_ATTESTED')) { drop('ALREADY_ATTESTED'); continue; }
      if (cp && (cp.outcome === 'REGRESSED' || cp.outcome === 'STILL_PRESENT')) { drop('RECURRED'); continue; }
      const rem = currentRemediation(records); const remP = rem ? payloadOf<RemediationPayload>(rem) : null;
      if (!remP && !(p.hasCorrectiveLink && await p.hasCorrectiveLink(need.reviewItemId))) { drop('NO_CORRECTIVE_PLAN'); continue; }
      if (remP && remP.status === 'VERIFIED') { drop('ALREADY_VERIFIED'); continue; }   // (a machine record under an older policy: the policy check below does not resurrect it)
      const exc = currentException(records); const excP = exc ? payloadOf<ExceptionPayload>(exc) : null;
      if (excP && !excP.revoked && ['ACTIVE', 'REVIEW_DUE'].includes(exceptionLifecycle(excP, nowMs))) { drop('ACCEPTED_RISK'); continue; }
      const priority = remP ? remP.priority : null; const findingId = need.findingId ?? '';
      const requirement = verificationRequirementOf(config, priority, findingId, hasRiskAcceptance(records));
      if (!requirement.humanRequired) { drop('POLICY_NOW_MACHINE_ALLOWED'); continue; }   // the policy changed: the pump decides next run, never a person's click
      // recurrence: newer committed evidence than the marker's run is re-observed (stored evidence only); the finding present again is not "needed"
      let ev = need.evidence ?? null;
      if (run && evidence && items && run.runId !== need.runId) {
        if (reobserved >= HUMAN_LIST.MAX_REOBSERVE) { drop('NOT_REVALIDATED'); reasons.add('REVALIDATION_BUDGET'); continue; }
        reobserved++;
        const item = await items.getReviewItem(need.reviewItemId); if (!item) { drop('ITEM_NOT_FOUND'); continue; }
        const obs = await evidence.observe({ reviewItemId: need.reviewItemId, findingId: item.findingId, projectId: item.projectId, baselineSnapshotId: item.observedIn.snapshotId, candidateSnapshotId: run.snapshotId });
        const v = evaluateVerification({ item, observation: obs, prior: null, nowMs, maxAgeMs: config.verificationMaxAgeMs });
        if (v.outcome === 'STILL_PRESENT' || v.outcome === 'REGRESSED') { drop('RECURRED'); continue; }
        if (v.outcome === 'VERIFIED' && v.evidence) ev = { snapshotId: v.evidence.snapshotId, contentHash: v.evidence.contentHash, collectedAtUtc: v.evidence.collectedAtUtc };   // newer fresh absence replaces the marker's
      }
      const collected = ev ? parseUtcIso(ev.collectedAtUtc) : null;
      const fresh = collected !== null && Number.isFinite(collected) && collected <= nowMs && nowMs - collected <= config.verificationMaxAgeMs;
      valid++;
      const viewerState: Independence | 'NOT_ASSESSED' = p.viewer ? assessIndependence(p.viewer, involvedFromLedger(records)).result : 'NOT_ASSESSED';
      if (out.length < HUMAN_LIST.MAX_ITEMS) out.push({ reviewItemId: need.reviewItemId, findingId, projectId: need.projectId ?? 'SITE', priority, state: fresh ? 'AWAITING_ATTESTATION' : 'STALE_EVIDENCE', evidence: ev, preparedBy: 'MACHINE_OBSERVATION', markedAtUtc: need.markedAtUtc, headVersion: l.ledger.version,
        requirement: { humanRequired: requirement.humanRequired, independenceRequired: requirement.independenceRequired, controlClass: requirement.controlClass, mandatory: requirement.mandatory, reasons: requirement.reasons },
        whyIndependent: whyRequired(requirement), whoCannotReview: requirement.independenceRequired ? WHO_CANNOT_REVIEW : '', reviewer: { state: requirement.independenceRequired ? viewerState : 'NOT_ASSESSED', text: requirement.independenceRequired ? REVIEWER_TEXT[viewerState] : '', canAttest: !requirement.independenceRequired || viewerState === 'INDEPENDENT' },
        remainingDecision: fresh ? REMAINING_DECISION : 'The prepared evidence is no longer fresh: it cannot be attested. The next collection prepares fresh evidence; nothing is asked of you now.' });
    }
  } while (cursor);
  if (more) reasons.add('MARKER_SCAN_CAP');
  if (valid > out.length) reasons.add('ITEM_CAP');
  return { items: out, total: valid, incomplete: reasons.size > 0, incompleteReasons: [...reasons].sort(), dropped };
}
/** Items still waiting for a person (legacy shape; revalidated against the ledger, the default policy and stored evidence). */
export async function listHumanVerificationNeeded(p: { kv: KvStore; governance: GovernanceStore; clock: Clock; config?: DecisionConfig }): Promise<HumanVerificationNeed[]> {
  const r = await readHumanVerificationList({ kv: p.kv, governance: p.governance, clock: p.clock, ...(p.config ? { policy: async () => p.config as DecisionConfig } : {}) });
  const ids = new Set(r.items.map((i) => i.reviewItemId)); const out: HumanVerificationNeed[] = [];
  for (const i of r.items) if (ids.has(i.reviewItemId)) out.push({ reviewItemId: i.reviewItemId, runId: '', candidateSnapshotId: i.evidence?.snapshotId ?? '', markedAtUtc: i.markedAtUtc });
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
  const config = pol.value; const pref: VerificationPolicyRef = config.verificationAttestation?.policyRef ?? DEFAULT_POLICY_REF;
  if ((await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;   // idle: no review item exists
  const run = await p.latestRun(); if (run === null) return { skip: 'NO_COMMITTED_EVIDENCE' };
  const nowMs = p.clock.nowMs(); const created = parseUtcIso(run.createdAtUtc) as number;
  if (!(nowMs - created <= config.verificationMaxAgeMs)) return { skip: `UNVERIFIED_STALE run=${run.runId}${passedOverNote(run)}` };   // never assert corrected from stale evidence
  if (await p.kv.get(doneKey(run.runId)) !== undefined) return `UP_TO_DATE run=${run.runId}${passedOverNote(run)}`;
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
    const requirement = verificationRequirementOf(config, remP ? remP.priority : null, item.findingId, hasRiskAcceptance(records));
    if (requirement.humanRequired) {
      const need: HumanVerificationNeed = { reviewItemId: itemId, runId: run.runId, candidateSnapshotId: run.snapshotId, markedAtUtc: isoFromMs(nowMs), findingId: item.findingId, projectId: item.projectId, priority: remP ? remP.priority : null,
        ...(verdict.evidence ? { evidence: { snapshotId: verdict.evidence.snapshotId, contentHash: verdict.evidence.contentHash, collectedAtUtc: verdict.evidence.collectedAtUtc } } : {}) };
      const have = await p.kv.get(needKey(itemId)) as HumanVerificationNeed | undefined;
      if (!have || have.candidateSnapshotId !== need.candidateSnapshotId || have.evidence === undefined) await p.kv.set(needKey(itemId), need, { ttl: ttlFor('EXCEPTION_LEDGER') });   // one marker per item, no record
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
          verificationPolicy: { source: pref.source, policyId: pref.policyId, version: pref.version, contentHash: pref.contentHash, humanRequired: requirement.humanRequired, independenceRequired: requirement.independenceRequired, controlClass: requirement.controlClass },   // R76b: historical policy attribution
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
    } catch (e) { if (isRate(e)) return `RATE_LIMITED run=${run.runId}${passedOverNote(run)} (nothing half committed; resumes next pump)`; throw e; }
    if (r.status === 'APPLIED') bump(t, 'MACHINE_VERIFIED');
    else if (r.status === 'SKIPPED' && (r.code === 'ALREADY_APPLIED' || r.code === 'ALREADY_VERIFIED')) bump(t, r.code);
    else if (r.status === 'SKIPPED') { bump(t, `SKIPPED_${r.code}`); if (r.code === 'VERSION_CONFLICT_RETRIES_EXHAUSTED') transient = true; } else bump(t, 'UNCHANGED');
  }
  if (transient) return `PARTIAL run=${run.runId}${passedOverNote(run)} ${fmt(t)} (page re-run next pump)`;
  if (page.next === null) { await createOnce(p.kv, doneKey(run.runId), { runId: run.runId, doneAtUtc: isoFromMs(nowMs) }); await p.kv.delete(curKey(run.runId)); }
  else await p.kv.set(curKey(run.runId), { cursor: page.next }, { ttl: ttlFor('EXCEPTION_LEDGER') });
  return `${page.next === null ? 'COMPLETE' : 'MORE'} run=${run.runId}${passedOverNote(run)} ${fmt(t)}`;
}
const fmt = (t: Tally): string => Object.keys(t).sort().map((k) => `${k}=${t[k]}`).join(' ') || 'items=0';
