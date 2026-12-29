/**
 * R74 pump steps (narrow system capabilities, wired into runPumpMaintenance; there is NO second scheduler):
 *   E  evaluateExceptionsStep   SYSTEM_EVALUATE_EXCEPTIONS  stored committed evidence -> Observation -> governance-by-exception ledger (evaluateAndPersist) -> bounded cleanup
 *   B  generateBriefingsStep    SYSTEM_GENERATE_BRIEFINGS   stored evidence + ledger -> immutable management briefing for the ADMIN audience (generateIfDue)
 *
 * Boundaries (all enforced here or by the step wrapper in pumpMaintenance.ts, each pinned by tests/runtime/acceptance/28_system_governance_pump.test.ts):
 *  - READ-ONLY, STORED DATA ONLY. Neither step makes a Jira call or reads anything viewer-restricted. Control verification here is EVIDENCE-BASED (the committed run's stored manifests and
 *    chunks, via descriptorOfRun + assessRisks). Viewer-specific Jira task visibility is never read by the system; a briefing holds only evidence-derived statements and is
 *    permission-filtered for each viewer at VIEW time by briefing/view.ts (viewBriefing / tierGatedViewer).
 *  - AUTHORITY. Each step checks its OWN sealed system capability before anything else; the capabilities are different, neither grants the other, neither is a user and neither
 *    impersonates one. The installation identity is the sealed context's tenant.
 *  - ENTITLEMENT. Both steps are PAID (SYSTEM_CAPABILITY_TIER below, PROPOSED, NOT APPROVED by the owner). The pump already applied scheduledRunGate before maintenance; each step
 *    re-checks the entitlement state it was handed (paidFeaturesAllowed) so a direct call is gated too. Unlicensed: nothing is read or written; existing ledger and briefings stay
 *    readable (free floor, see view.ts tierGatedViewer).
 *  - MONITORING OPT-IN. The pump only reaches maintenance when an administrator enabled scheduled collection (flags.scheduleEnabled). An optional per-feature `monitoringOptIn` port
 *    can narrow that further; absent, the pump opt-in is the authorisation.
 *  - POLICY. The escalation policy is the newest stored, validated, person-authorised version (exl:pol:). With none, the ledger is still evaluated but with an EPHEMERAL
 *    policy that can never escalate (never stored, authorised by nobody); escalation is therefore never asserted without an approved policy.
 *  - BOUNDED, IDEMPOTENT, RESUMABLE. One evaluateAndPersist call per pump (its own per-invocation bucket bound; KVS rate: pumps are >= 1 minute apart), the same observation is rebuilt
 *    deterministically on the next pump until COMMITTED; the ledger status check makes an already-applied run a 2-read no-op. The step runs under the shared ftlock lease fence.
 */
import { authorityOfRef } from '../../domain/enterprise/collection/authority';
import { requireSeverity } from '../../domain/enterprise/severity';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock, EntitlementState, SystemCapability } from '../../domain/enterprise/sharedContracts';
import { paidFeaturesAllowed } from '../../domain/enterprise/entitlement';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { sha256Hex, canonicalJson, parseUtcIso } from '../../domain/enterprise/canonical';
import { isAlreadyExists } from '../kvlock';
import { acquireLeaseFence } from './leaseFence';
import { descriptorOfRun } from './collectionEvaluation';
import { resolveEvaluationPolicy } from './evaluationPolicy';
import { assessRisks, assessmentOf, RISK_RULE_IDS } from '../../domain/enterprise/policy/riskRules';
import { findingIdentityOf } from '../../resolvers/findingLifecycle';
import { DEFAULT_VERIFICATION_MAX_AGE_MS } from '../../domain/enterprise/exceptionStatus';
import { computeDrift } from '../../domain/enterprise/drift/driftEngine';
import type { CommittedEvidenceDescriptor } from '../../domain/enterprise/drift/comparableSubset';
import { collectGarbage, evaluateAndPersist, ledgerStatus, readExceptionsView, type LedgerStatus } from '../../domain/enterprise/exceptions/ledgerStore';
import { loadEscalationPolicy, loadHumanEscalations, type EscalationPolicy } from '../../domain/enterprise/exceptions/escalation';
import { comparisonOf, widenedProjectIds, MAX_OBSERVED_FINDINGS, type Observation, type ObservedFinding, type Severity } from '../../domain/enterprise/exceptions/findingLedger';
import { briefingDue, defaultBriefingRule } from '../../domain/enterprise/briefing/due';
import { generateIfDue, staticSystemAuthority, type PeriodMarker, type PeriodStore } from '../../domain/enterprise/briefing/scheduled';
import { createEvidenceReader } from './reportingReaders';
import { unavailable, UNAVAILABLE_CAMPAIGNS, UNAVAILABLE_DECISIONS, type EvidenceReader, type EvidenceSnapshotList } from '../../domain/enterprise/reporting/readerPorts';
import type { Briefing, RecordRef } from '../../domain/enterprise/briefing/types';
import type { BriefingReaders, BriefingStore, ExceptionsLedgerReader, LedgerOutput } from '../../domain/enterprise/briefing/ports';
import { passedOverNote, type CommittedRunRef } from './decisionMaintenance';

/** Result of a step body: a detail string (DONE), null (SKIPPED NOT_APPLICABLE) or an explicit skip reason (SKIPPED with that reason). */
export type StepBody = string | null | { readonly skip: string };

/** Tier and approval status of the new system capabilities. Both PAID; both PROPOSED and NOT APPROVED by the owner (R72). */
export const SYSTEM_CAPABILITY_TIER = Object.freeze({
  SYSTEM_EVALUATE_EXCEPTIONS: Object.freeze({ tier: 'PAID' as const, approval: 'PROPOSED_NOT_APPROVED' as const, feature: 'scheduled governance-by-exception evaluation' }),
  SYSTEM_GENERATE_BRIEFINGS: Object.freeze({ tier: 'PAID' as const, approval: 'PROPOSED_NOT_APPROVED' as const, feature: 'scheduled management-briefing generation' }),
}) satisfies Partial<Record<SystemCapability, unknown>>;

export interface GovernanceStepPorts {
  readonly kv: KvStore; readonly clock: Clock; readonly entitlement: EntitlementState;
  /** Optional per-feature monitoring opt-in; absent = the administrator's pump opt-in (the pump reached maintenance). false = nothing runs. */
  readonly monitoringOptIn?: () => Promise<boolean>;
  /** Replaceable evidence descriptor (default: the stored committed run, descriptorOfRun). */
  readonly describeRun?: (kv: KvStore, runId: string, nowIso: string) => Promise<CommittedEvidenceDescriptor | null>;
  readonly evidence?: EvidenceReader;
  /** Newest committed evidence run (pumpMaintenance.latestCommittedRun). */
  readonly latestRun: () => Promise<CommittedRunRef | null>;
  /** Newest COMMITTED job record (no readability probe): the cheap idle check. */
  readonly newestRunHint: () => Promise<{ runId: string; createdAtUtc: string } | null>;
  /** R76 optional: the revalidated list of items awaiting independent human verification (stored evidence + ledger; no Jira). Absent: the briefing section states NOT AVAILABLE. */
  readonly humanVerification?: BriefingReaders['humanVerification'];
}

const BRF = (): string => `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}brf:`;
const POL = (): string => `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}pol:`;
const iso = (ms: number): string => new Date(ms).toISOString();
const sortStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** R76c: an unknown or malformed severity is REJECTED (bounded SEVERITY_INVALID: the observation is not committed, so nothing is ledgered as resolved or as INFO), never coerced. */
const sevOf = (s: unknown): Severity => requireSeverity(s);

async function gate(p: GovernanceStepPorts): Promise<{ skip: string } | null> {
  if (!paidFeaturesAllowed({ state: p.entitlement } as never)) return { skip: 'LICENCE_NOT_ACTIVE' };
  if (p.monitoringOptIn && (await p.monitoringOptIn()) !== true) return { skip: 'MONITORING_NOT_OPTED_IN' };
  return null;
}

/** Newest stored escalation policy (person-authorised, validated), or null. A bounded listing of the policy keys, then one read. */
async function newestEscalationPolicy(kv: KvStore): Promise<EscalationPolicy | null> {
  let best = 0; let cursor: string | null = null; let pages = 0;
  do {
    const page = await kv.list(POL(), cursor, 50); cursor = page.nextCursor;
    for (const k of page.keys) { const v = Number(k.slice(POL().length)); if (Number.isInteger(v) && v > best) best = v; }
  } while (cursor && ++pages < 20);
  return best > 0 ? loadEscalationPolicy(kv, best) : null;
}
/** Never stored, authorised by nobody, can never escalate: used only so the ledger can be evaluated when no authorised policy exists. */
const NO_ESCALATION_POLICY: EscalationPolicy = Object.freeze({ schemaVersion: 1, policyId: 'NO-APPROVED-POLICY', version: 1, authorisedBy: { kind: 'PSEUDONYM', ref: 'ap1_0000000000000000' }, authorisedAtUtc: '2000-01-01T00:00:00.000Z', severities: [], minExposure: null, deadlineWarnMs: null, recurrenceAtLeast: null, expiredExceptionSeverities: [], escalators: [] }) as unknown as EscalationPolicy;

/** The Observation of a committed run, from STORED evidence only. Deterministic for (run, evidence, policy): a resumed run rebuilds the same bytes. */
export async function buildObservation(i: { kv: KvStore; clock: Clock; run: { runId: string; createdAtUtc: string }; stale: boolean; previousRunId: string | null; describe: NonNullable<GovernanceStepPorts['describeRun']> }): Promise<{ obs: Observation; stale: boolean } | null> {
  const nowMs = i.clock.nowMs(); const nowIso = iso(nowMs);
  const cur = await i.describe(i.kv, i.run.runId, nowIso);
  if (!cur) return null;
  const resolved = await resolveEvaluationPolicy(i.kv);
  const risk = assessRisks(resolved.policy, assessmentOf(cur));
  const stale = i.stale;
  let comparison: Observation['comparison'] = 'NOT_COMPARABLE'; let widened: string[] = [];
  if (!stale && i.previousRunId !== null && i.previousRunId !== i.run.runId) {
    const prev = await i.describe(i.kv, i.previousRunId, nowIso);
    if (prev && prev.ref.collectionContext === cur.ref.collectionContext && authorityOfRef(prev.ref) === authorityOfRef(cur.ref)) { const d = computeDrift(prev, cur); comparison = comparisonOf(d); widened = widenedProjectIds(d); }
  }
  const evaluatedRules = risk.evaluation.results.filter((r) => r.outcome !== 'NOT_EVALUATED').map((r) => r.ruleId).filter((r) => (RISK_RULE_IDS as readonly string[]).includes(r));
  let scopes = evaluatedRules.flatMap((rule) => risk.evaluatedProjectIds.map((pid) => findingIdentityOf(rule, pid))).sort(sortStr);
  let findings: ObservedFinding[] = risk.findings.map((f) => ({ findingId: f.ruleId, projectId: f.projectId, severity: sevOf(f.severity), exposure: f.detail.length, facts: { detail: [...f.detail], indicative: f.indicative }, deadlineUtc: null, limitationKeys: [...f.limitationKeys] }));
  // R76d degraded mode: more findings than one observation may carry (MAX_OBSERVED_FINDINGS) are NOT refused any more. The highest-severity, highest-exposure findings (ties by identity) are evaluated; the scope of every
  // finding left out is removed from the evaluated scopes (it can therefore never be ledgered as resolved or passing) and the observation is disclosed as PARTIAL with the bounded limitation FINDINGS_TRUNCATED:<omitted>.
  let omitted = 0;
  if (findings.length > MAX_OBSERVED_FINDINGS) {
    const rank: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };
    const ordered = [...findings].sort((x, y) => (rank[y.severity] ?? 0) - (rank[x.severity] ?? 0) || y.exposure - x.exposure || sortStr(findingIdentityOf(x.findingId, x.projectId), findingIdentityOf(y.findingId, y.projectId)));
    const dropped = new Set(ordered.slice(MAX_OBSERVED_FINDINGS).map((f) => findingIdentityOf(f.findingId, f.projectId)));
    omitted = dropped.size; findings = ordered.slice(0, MAX_OBSERVED_FINDINGS); scopes = scopes.filter((x) => !dropped.has(x));
  }
  const passing = Math.max(0, scopes.length - findings.length);
  const overall = cur.ref.coverage.overall;
  let level: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' = overall === 'COMPLETE' ? 'COMPLETE' : overall === 'PARTIAL' ? 'PARTIAL' : 'UNKNOWN';
  const unknown: string[] = risk.notEvaluated.map((n) => `rule:${n.ruleId}`);
  if (risk.projectsNotEvaluated.length > 0) unknown.push(`projects:${risk.projectsNotEvaluated.length}`);
  if (omitted > 0) { unknown.push(`FINDINGS_TRUNCATED:${omitted}`); if (level === 'COMPLETE') level = 'PARTIAL'; }
  if (evaluatedRules.length === 0) level = 'UNKNOWN';                                   // nothing could be evaluated: never "all clear"
  else if (unknown.length > 0 && level === 'COMPLETE') level = 'PARTIAL';
  if (stale) { level = 'UNKNOWN'; unknown.push('STALE_EVIDENCE'); }
  // A stale re-observation of an already-applied run is a NEW observation (different run id, observed now): the ledger records the degradation, claims nothing fresh and resolves nothing.
  const obs: Observation = {
    runId: stale ? `${i.run.runId}~stale` : i.run.runId, observedAtUtc: stale ? nowIso : cur.ref.collectedAtUtc, evidence: cur.ref, comparison: stale ? 'NOT_COMPARABLE' : comparison,
    coverage: { state: level, unknownScopes: [...new Set(unknown)].sort(sortStr).slice(0, 50) }, evaluatedScopes: stale ? [] : scopes, findings: stale ? [] : findings, passingCount: stale ? 0 : passing, ...(widened.length > 0 ? { widenedProjectIds: widened } : {}),
  };
  return { obs, stale };
}

/** E. Evaluate the newest committed run into the finding ledger. */
export async function evaluateExceptionsStep(p: GovernanceStepPorts): Promise<StepBody> {
  const g = await gate(p); if (g) return g;
  const describe = p.describeRun ?? descriptorOfRun;
  const staleAt = (createdAtUtc: string): boolean => !(p.clock.nowMs() - (parseUtcIso(createdAtUtc) as number) <= DEFAULT_VERIFICATION_MAX_AGE_MS);
  const idSeenBy = (r: { runId: string; createdAtUtc: string }): string => (staleAt(r.createdAtUtc) ? `${r.runId}~stale` : r.runId);
  // Idle path (nothing new): the newest committed job record (shared, memoised job scan: no readability probe) and the 2-read ledger status. Garbage left by a big commit is cleaned a few times a day, bounded.
  const hint = await p.newestRunHint(); if (hint === null) return { skip: 'NO_COMMITTED_EVIDENCE' };
  const st: LedgerStatus = await ledgerStatus(p.kv);
  if (st.runId === idSeenBy(hint)) {
    if (Math.floor(p.clock.nowMs() / 3_600_000) % 6 === 0) await collectGarbage(p.kv);   // nothing here needs the lease: it only deletes keys older than the current ledger version
    return `UP_TO_DATE run=${st.runId} entries=${st.entryCount}`;
  }
  const run = await p.latestRun(); if (run === null) return { skip: 'NO_READABLE_EVIDENCE' };   // the newest job's manifests are gone; an older readable run is evaluated when it is the newest readable one
  const stale = staleAt(run.createdAtUtc); const wantId = idSeenBy(run);
  if (st.runId === wantId) return `UP_TO_DATE run=${st.runId} entries=${st.entryCount}${passedOverNote(run)}`;
  const lease = await acquireLeaseFence('pump-exceptions', p.clock); if (!lease.acquired) return { skip: 'LEASE_HELD' };
  try {
    const built = await buildObservation({ kv: p.kv, clock: p.clock, run, stale, previousRunId: st.runId === null ? null : st.runId.replace(/~stale$/, ''), describe });
    if (built === null) return { skip: 'EVIDENCE_NOT_READABLE' };
    const authorised = await newestEscalationPolicy(p.kv);
    const policy = authorised ?? NO_ESCALATION_POLICY;
    const humans = authorised ? await loadHumanEscalations(p.kv, authorised) : new Map();
    // The ledger's own commit is atomic and create-only (one writer can create version n+1; a racing writer gets CONCURRENT_UPDATE), so the shared lease is held as a MUTEX (against collection, deletion and
    // other pumps) and no per-write fence check is added: it would cost a lease read per write and is not what makes the commit safe.
    const r = await evaluateAndPersist({ kv: p.kv, ctx: { policy, humanEscalations: humans } }, built.obs);
    const policyNote = authorised ? `policy=v${authorised.version}` : 'policy=NONE(no escalation)';
    switch (r.status) {
      case 'COMMITTED': await collectGarbage(p.kv); return `COMMITTED run=${built.obs.runId} v=${r.version} candidates=${r.candidates.length} ${policyNote}${built.stale ? ' STALE' : ''}${passedOverNote(run)}`;
      case 'IDEMPOTENT_REPLAY': return `UP_TO_DATE run=${built.obs.runId}${passedOverNote(run)}`;
      case 'IN_PROGRESS': return `IN_PROGRESS run=${built.obs.runId} processed=${r.bucketsProcessed} remaining=${r.bucketsRemaining} (resumes next pump)`;
      case 'RATE_LIMITED': return `RATE_LIMITED run=${built.obs.runId} retryAfterSec=${r.retryAfterSec ?? 'unknown'} (resumes next pump)`;
      case 'FENCE_LOST': return { skip: 'FENCE_LOST' };
      default: throw new Error(`LEDGER_${r.status}${r.reasons.length ? ':' + r.reasons[0] : ''}`);   // reported FAILED in the summary, never swallowed
    }
  } finally { await lease.release(); }
}

// ---- briefing storage (create-only; sub-namespace `brf:` of the EXCEPTION_LEDGER family, so retention and delete-all already cover it) ------------------------------------------------

const pad6 = (n: number): string => String(n).padStart(6, '0');
async function putOnce(kv: KvStore, key: string, value: unknown): Promise<'CREATED' | 'EXISTS'> {
  try { await kv.set(key, value, { ttl: ttlFor('EXCEPTION_LEDGER'), failIfExists: true }); return 'CREATED'; } catch (e) { if (isAlreadyExists(e)) return 'EXISTS'; throw e; }
}
async function newestKey(kv: KvStore, prefix: string): Promise<string | null> {
  let best: string | null = null; let cursor: string | null = null; let pages = 0;
  do { const page = await kv.list(prefix, cursor, 50); cursor = page.nextCursor; for (const k of page.keys) if (best === null || k > best) best = k; } while (cursor && ++pages < 40);
  return best;
}
export function createKvBriefingStore(kv: KvStore): BriefingStore {
  const keyOf = (id: string): string => `${BRF()}b:${id}`;
  return {
    async create(b: Briefing) {
      const r = await putOnce(kv, keyOf(b.briefingId), b);
      if (r === 'CREATED') return 'CREATED';
      const cur = await kv.get(keyOf(b.briefingId)) as Briefing | undefined;
      return cur && cur.contentHash === b.contentHash ? 'EXISTS' : 'CONFLICT';
    },
    async get(id: string) { if (!/^brf-[a-z_]{1,24}-i\d{6}$/.test(id)) return null; return ((await kv.get(keyOf(id))) as Briefing | undefined) ?? null; },
    async latest(audienceKey: string) { const k = await newestKey(kv, `${BRF()}b:brf-${audienceKey}-i`); return k ? (((await kv.get(k)) as Briefing | undefined) ?? null) : null; },
  };
}
export function createKvPeriodStore(kv: KvStore): PeriodStore {
  return {
    async last(audienceKey: string) { const k = await newestKey(kv, `${BRF()}p:${audienceKey}:`); return k ? (((await kv.get(k)) as PeriodMarker | undefined) ?? null) : null; },
    async commit(audienceKey: string, m: PeriodMarker) { return (await putOnce(kv, `${BRF()}p:${audienceKey}:${pad6(m.index)}`, m)) === 'CREATED' ? 'COMMITTED' : 'EXISTS'; },
  };
}

/** Ledger reader over the committed exception ledger (view outputs only: ids, state, severity; never summaries or issue identities). Unavailable when no ledger exists. */
export function createLedgerReader(kv: KvStore, behindEvidence: () => Promise<boolean>): { reader: ExceptionsLedgerReader; refOf: () => Promise<RecordRef | null> } {
  const refFor = async (): Promise<RecordRef | null> => {
    const st = await ledgerStatus(kv); if (st.runId === null) return null;
    return { recordId: `exl-${sha256Hex(st.runId).slice(0, 24)}`, contentHash: sha256Hex(canonicalJson({ runId: st.runId, version: st.version, observedAtUtc: st.observedAtUtc, entryCount: st.entryCount })) };
  };
  return {
    refOf: refFor,
    reader: {
      async exceptions() {
        const ref = await refFor(); const v = ref ? await readExceptionsView(kv) : null;
        if (!ref || !v) return unavailable('NOT_COLLECTED');
        const behind = await behindEvidence();
        const rank = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2 } as const;
        const state = behind && rank[v.coverage.state] < 1 ? 'PARTIAL' : v.coverage.state;
        const value: LedgerOutput = {
          items: v.actionable.map((x) => ({ findingId: x.findingId, projectId: x.projectId, state: x.state, severity: x.severity, group: x.group, escalation: x.escalation, changed: x.changedSince.kind !== 'NO_CHANGE', evidence: ref })),
          quietTotal: v.quiet.unchangedNonCritical + v.quiet.improved + v.quiet.exceptionAccepted + v.quiet.resolvedObserved, coverageState: state, unknownScopeCount: v.coverage.unknownScopes.length + (behind ? 1 : 0), ledgerRef: ref,
        };
        return { available: true as const, value };
      },
    },
  };
}

/** B. Generate the weekly ADMIN-audience briefing when due. Evidence and ledger only; governance-record sections state NOT AVAILABLE (their record refs are not verifiable by this adapter). */
export async function generateBriefingsStep(p: GovernanceStepPorts): Promise<StepBody> {
  const g = await gate(p); if (g) return g;
  const nowMs = p.clock.nowMs();
  const anchorKey = `${BRF()}anchor`;
  let anchor = await p.kv.get(anchorKey) as { anchorUtc?: string } | undefined;
  if (!anchor || typeof anchor.anchorUtc !== 'string') {   // first enabled pump: the weekly cadence starts at the beginning of that UTC day (create-only: a racing writer keeps the first)
    await putOnce(p.kv, anchorKey, { anchorUtc: iso(Math.floor(nowMs / 86_400_000) * 86_400_000) });
    anchor = await p.kv.get(anchorKey) as { anchorUtc?: string } | undefined;
  }
  if (!anchor || typeof anchor.anchorUtc !== 'string') throw new Error('BRIEFING_ANCHOR_UNAVAILABLE');
  // Idle path (nothing due, nothing stored-but-uncommitted): the newest period marker and a key listing only; the stored briefing and the evidence are not read.
  const rule = defaultBriefingRule(anchor.anchorUtc);
  const lastMarkerKey = await newestKey(p.kv, `${BRF()}p:admin:`); const lastMarker = lastMarkerKey ? ((await p.kv.get(lastMarkerKey)) as PeriodMarker | undefined) ?? null : null;
  const newestStored = await newestKey(p.kv, `${BRF()}b:brf-admin-i`); const storedIndex = newestStored ? Number(newestStored.slice(-6)) : -1;
  if (storedIndex <= (lastMarker?.index ?? -1)) {
    const due = briefingDue(rule, iso(nowMs), lastMarker ? { index: lastMarker.index, createdAtUtc: lastMarker.committedAtUtc } : null);
    if (due.status === 'UP_TO_DATE' || due.status === 'NOT_YET_DUE') return `UP_TO_DATE ${due.status}`;
  }
  const evidence = p.evidence ?? createEvidenceReader({ kv: p.kv, clock: p.clock });
  let snapCache: Promise<EvidenceSnapshotList> | null = null;
  const cachedEvidence: EvidenceReader = { ...evidence, recentSnapshots: (n: number) => (snapCache ??= evidence.recentSnapshots(n)) };
  const behindEvidence = async (): Promise<boolean> => { const run = await p.latestRun(); const st = await ledgerStatus(p.kv); return run !== null && st.runId !== null && st.runId.replace(/~stale$/, '') !== run.runId; };
  const ledger = createLedgerReader(p.kv, behindEvidence);
  const snapshotRefs = async (): Promise<Set<string>> => new Set((await cachedEvidence.recentSnapshots(6)).snapshots.map((s) => `${s.ref.snapshotId}|${s.ref.contentHash}`));
  const readers: BriefingReaders = {
    evidence: cachedEvidence,
    campaigns: UNAVAILABLE_CAMPAIGNS, decisions: UNAVAILABLE_DECISIONS,   // governance-record readers are not wired here: their sections state NOT AVAILABLE (never zero)
    automatic: { actions: async () => unavailable() },
    // A statement is made only from a (record id, hash) pair that matches a record the system can read NOW: committed evidence snapshots and the committed ledger. Governance-record refs are not
    // verifiable by this adapter, so their statements are dropped and counted (never asserted unverified).
    verifier: { verify: async (r: RecordRef) => { const lr = await ledger.refOf(); if (lr && r.recordId === lr.recordId && r.contentHash === lr.contentHash) return true; return (await snapshotRefs()).has(`${r.recordId}|${r.contentHash}`); } },
    ledger: ledger.reader,
    ...(p.humanVerification ? { humanVerification: p.humanVerification } : {}),
  };
  const r = await generateIfDue({
    audience: { kind: 'ADMIN', roleSlot: null }, rule, clock: { nowUtc: () => iso(p.clock.nowMs()) }, periods: createKvPeriodStore(p.kv), briefings: createKvBriefingStore(p.kv),
    readers, authority: staticSystemAuthority, entitlement: { generationAllowed: async () => paidFeaturesAllowed({ state: p.entitlement } as never) },
  });
  if (r.status === 'GENERATED') return `GENERATED ${r.briefingId} skipped=${r.skippedCount}`;
  if (r.status === 'RECOVERED') return `RECOVERED ${r.briefingId}`;
  if (r.status === 'UP_TO_DATE' || r.status === 'NOT_YET_DUE') return `UP_TO_DATE ${r.status}`;
  if (r.status === 'SKIPPED_UNLICENSED') return { skip: 'LICENCE_NOT_ACTIVE' };
  if (r.status === 'STORE_CONFLICT') return 'STORE_CONFLICT another run created this period first; its marker is committed by the next pump (create-only: nothing was overwritten)';
  throw new Error(`BRIEFING_${r.status}`);
}
