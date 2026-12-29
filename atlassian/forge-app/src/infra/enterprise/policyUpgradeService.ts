/**
 * Evaluation-policy upgrade service (R76c): reads the installation's policy state, builds the notice and the shadow (advisory) evaluation WITHOUT writing, and records an
 * attributed acceptance or a decline. Storage reuse only (no new key family): the upgraded policy is a new immutable POLICY_VERSION entry of the customer's own policy id, the
 * selection is a new hash-linked selection entry (create-only, compare-and-set on the selection sequence), and the decision and the optional re-evaluation are POLICY_EVAL
 * governance records (create-only, idempotent, the actor outside the content hash so the existing erasure path unattributes them).
 *
 * NEVER: a historic selection, policy version or evaluation record is rewritten; an explicitly selected policy is replaced only by an explicit confirmation; a DEFAULT installation
 * gets no notice (it already follows the latest default); the advisory reads only evidence already stored (no collection, no Jira read, no new data purpose).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { policyVersionKey, KEY_FAMILIES, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { validatePolicyVersion, type PolicyVersion } from '../../domain/enterprise/policyVersion';
import { createSelection, selectionKey, type PolicySelection } from '../../domain/enterprise/policySelection';
import { createGovernanceRecord, deriveIdempotencyKey, deriveRecordId, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { sha256Hex, type JsonValue } from '../../domain/enterprise/canonical';
import { NO_ACTOR, type ActorRef } from '../../domain/enterprise/actorRef';
import { assessRisks, assessmentOf, RISK_TEXT, type RiskRuleId, type RiskSeverity, RISK_RULES } from '../../domain/enterprise/policy/riskRules';
import {
  ADVISORY_LABEL, ADVISORY_STATEMENT, REEVALUATION_EVENT, UPGRADE_DECISION_EVENT, buildDecisionPayload, buildUpgradeTarget, classifyPolicy, decisionKeyParts, diffPolicies, noticeStateOf, refOfPolicy, sameRuleContent,
  type NoticeState, type PolicyClassification, type PolicyDiff, type PolicyRef, type UpgradeDecision,
} from '../../domain/enterprise/policyUpgrade';
import { readCurrentSelection, resolveEvaluationPolicy, latestDefaultPolicy, type ResolvedEvaluationPolicy } from './evaluationPolicy';
import { deepDescriptor, latestRun } from './inventoryService';
import { isAlreadyExists } from '../kvlock';
import type { CommittedEvidenceDescriptor } from '../../domain/enterprise/drift/comparableSubset';

/**
 * Advisory (shadow) evaluation switch. DEFAULT ON. Justification: it evaluates data FirstTry already collected and stored for the same purpose (assessing this site's Jira permission
 * configuration for its administrators), reads nothing new, persists nothing, sends nothing out, and is shown only to administrators. No legal question is judged open on that basis; the
 * owner can still switch it off here (the notice and the diff stay, only the projected findings are withheld).
 */
export const SHADOW_ADVISORY_ENABLED_DEFAULT = true;
export const MAX_ADVISORY_FINDINGS = 100;
const MAX_VERSIONS_SCANNED = 200;

export interface UpgradeState {
  readonly classification: PolicyClassification;
  readonly selectionStatus: 'NONE' | 'INVALID' | 'OK';
  readonly selectionSeq: number | null;
  readonly selectionHash: string | null;
  readonly resolved: ResolvedEvaluationPolicy;
  readonly selection: PolicySelection | null;
  readonly latest: PolicyVersion;
  readonly diff: PolicyDiff | null;
  readonly notice: NoticeState;
  readonly declined: { readonly decidedAtUtc: string } | null;
  /** UNREADABLE: a stored decline record exists but is damaged, so whether this offer was declined is unknown (the offer is shown again). */
  readonly declineRecord?: 'UNREADABLE';
}

const decisionRecordKey = (decision: UpgradeDecision, selectionHash: string, offeredHash: string): { key: string; recordId: string; idempotencyKey: string } => {
  const idempotencyKey = deriveIdempotencyKey('POLICY_EVAL', decisionKeyParts(decision, selectionHash, offeredHash));
  const recordId = deriveRecordId('POLICY_EVAL', idempotencyKey);
  return { key: recordKey('POLICY_EVAL', recordId), recordId, idempotencyKey };
};
type DecisionRead = { status: 'FOUND'; record: GovernanceRecord } | { status: 'ABSENT' } | { status: 'UNREADABLE'; code: 'DECISION_CELL_MALFORMED' | 'DECISION_RECORD_INVALID' };
/** A decision cell that exists but is not a valid record of this exact decision is UNREADABLE (never reported as "no decision"). */
async function readDecisionOutcome(kv: KvStore, decision: UpgradeDecision, selectionHash: string, offeredHash: string): Promise<DecisionRead> {
  const k = decisionRecordKey(decision, selectionHash, offeredHash);
  const cell = await kv.get(k.key); if (cell === undefined) return { status: 'ABSENT' };
  let raw: unknown = cell; if (typeof cell === 'string') { try { raw = JSON.parse(cell); } catch { return { status: 'UNREADABLE', code: 'DECISION_CELL_MALFORMED' }; } }   // R77 ATTR: an erased (unattributed) record is rewritten as a canonical JSON string
  const v = validateGovernanceRecord(raw);
  if (!v.ok || v.value.recordId !== k.recordId || v.value.kind !== 'POLICY_EVAL') return { status: 'UNREADABLE', code: 'DECISION_RECORD_INVALID' };
  const p = v.value.payload as { event?: unknown; decision?: unknown };
  return p.event === UPGRADE_DECISION_EVENT && p.decision === decision ? { status: 'FOUND', record: v.value } : { status: 'UNREADABLE', code: 'DECISION_RECORD_INVALID' };
}
async function readDecision(kv: KvStore, decision: UpgradeDecision, selectionHash: string, offeredHash: string): Promise<GovernanceRecord | null> {
  const o = await readDecisionOutcome(kv, decision, selectionHash, offeredHash); return o.status === 'FOUND' ? o.record : null;
}

/** Read-only. Never throws for an unreadable selection (that is EXPLICIT_UNRESOLVED, with the evaluation's own fallback reason). */
export async function readUpgradeState(kv: KvStore, latest: PolicyVersion = latestDefaultPolicy()): Promise<UpgradeState> {
  const cur = await readCurrentSelection(kv).catch(() => ({ status: 'INVALID' as const, reason: 'SELECTION_UNREADABLE' }));
  const resolved = await resolveEvaluationPolicy(kv);
  const classification = classifyPolicy({ selection: cur.status, source: resolved.source });
  const selection = cur.status === 'OK' ? cur.selection : null;
  if (classification !== 'EXPLICIT') return { classification, selectionStatus: cur.status, selectionSeq: selection?.seq ?? null, selectionHash: selection?.contentHash ?? null, resolved, selection, latest, diff: null, notice: 'NONE', declined: null };
  const diff = diffPolicies(resolved.policy, latest);
  const declineRead: DecisionRead = diff.upgradeAvailable && selection ? await readDecisionOutcome(kv, 'DECLINE', selection.contentHash, latest.contentHash) : { status: 'ABSENT' };
  const declined = declineRead.status === 'FOUND' ? { decidedAtUtc: declineRead.record.createdAtUtc } : null;
  return { classification, selectionStatus: 'OK', selectionSeq: selection?.seq ?? null, selectionHash: selection?.contentHash ?? null, resolved, selection, latest, diff, notice: noticeStateOf({ classification, diff, declinedThisOffer: declined !== null }), declined, ...(declineRead.status === 'UNREADABLE' ? { declineRecord: 'UNREADABLE' as const } : {}) };
}

const ruleLine = (r: PolicyDiff['added'][number]) => ({ ruleId: r.ruleId, ruleVersion: r.ruleVersion, severity: r.severity, title: r.title, summary: r.summary, indicative: r.indicative });
/** The bounded, plain-language notice (what an administrator sees first). No evidence is read. */
export function noticeView(st: UpgradeState) {
  return {
    classification: st.classification,
    noticeState: st.notice,
    selected: { source: st.resolved.source, ...refOfPolicy(st.resolved.policy), selectionSeq: st.selectionSeq, selectionHash: st.selectionHash, fallbackReason: st.resolved.fallbackReason },
    latest: refOfPolicy(st.latest),
    missingRules: st.diff ? st.diff.added.map(ruleLine) : [],
    droppedRules: st.diff ? st.diff.removed.map(ruleLine) : [],
    versionChanges: st.diff ? [...st.diff.versionChanges] : [],
    severityChanges: st.diff ? [...st.diff.severityChanges] : [],
    customisedRuleIds: st.diff ? [...st.diff.customisedRuleIds] : [],
    declinedAtUtc: st.declined ? st.declined.decidedAtUtc : null,
    declineRecordStatus: st.declineRecord ?? null,   // UNREADABLE: a damaged stored decline; the offer is shown again
    summary: summaryText(st),
  };
}
function summaryText(st: UpgradeState): string {
  if (st.classification === 'DEFAULT') return 'This installation follows the latest FirstTry evaluation policy; no selection of an older version exists.';
  if (st.classification === 'EXPLICIT_UNRESOLVED') return 'A policy selection exists but could not be verified, so the latest FirstTry policy is evaluated and the reason is recorded. No upgrade is offered until the selection is valid.';
  if (!st.diff || !st.diff.upgradeAvailable) return 'Your selected evaluation policy version contains every rule of the latest FirstTry policy.';
  const crit = st.diff.added.filter((r) => r.severity === 'CRITICAL').length;
  return `Your selected evaluation policy version lacks ${st.diff.added.length} security check(s) of the latest FirstTry policy${crit > 0 ? `, including ${crit} rated CRITICAL` : ''}. Nothing changes until you confirm an upgrade.`;
}

// ---- shadow (advisory) evaluation ----------------------------------------------------------------------------------------------------------------------

export interface AdvisoryDeps { loadDescriptor?: (kv: KvStore, nowIso: string) => Promise<{ runId: string; descriptor: CommittedEvidenceDescriptor; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> } | { reason: string; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> }>; enabled?: boolean }
async function defaultLoad(kv: KvStore, nowIso: string): Promise<{ runId: string; descriptor: CommittedEvidenceDescriptor; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> } | { reason: string; newerRunsSkipped?: ReadonlyArray<{ runId: string; reason: string }> }> {
  const r = await latestRun(kv, true);
  if (r.status === 'NONE') return { reason: r.reason, newerRunsSkipped: r.newerRunsSkipped };
  const runId = r.snap.probe.rec.runId;
  const d = await deepDescriptor(kv, runId, nowIso);
  return d ? { runId, descriptor: d, newerRunsSkipped: r.newerRunsSkipped } : { reason: 'RUN_NOT_READABLE', newerRunsSkipped: r.newerRunsSkipped };
}

/**
 * Evaluates ONLY the rules the selected version lacks (or holds at another rule version) against the newest stored evidence that has permission data, by the same pure evaluators as
 * the formal evaluation. Writes nothing. The result is labelled and separate: it is never counted in a formal total and never reaches a campaign, the finding ledger or an escalation.
 */
export async function shadowEvaluate(kv: KvStore, st: UpgradeState, nowIso: string, deps: AdvisoryDeps = {}) {
  const head = { label: ADVISORY_LABEL, statement: ADVISORY_STATEMENT, countedInFormalTotals: false as const, enteringCampaignsOrEscalation: false as const, historicEvaluationsRewritten: false as const };
  if (st.classification !== 'EXPLICIT' || !st.diff || !st.diff.upgradeAvailable) return { ...head, status: 'NOT_APPLICABLE' as const, reason: 'NO_UPGRADE_AVAILABLE', rules: [], findings: [], findingsTotal: 0, findingsBySeverity: {}, evidence: null };
  if ((deps.enabled ?? SHADOW_ADVISORY_ENABLED_DEFAULT) !== true) return { ...head, status: 'DISABLED' as const, reason: 'ADVISORY_SWITCHED_OFF', rules: [], findings: [], findingsTotal: 0, findingsBySeverity: {}, evidence: null };
  const advisoryIds = new Set([...st.diff.added.map((r) => r.ruleId), ...st.diff.versionChanges.map((r) => r.ruleId)]);
  let loaded: Awaited<ReturnType<NonNullable<AdvisoryDeps['loadDescriptor']>>>;
  try { loaded = await (deps.loadDescriptor ?? defaultLoad)(kv, nowIso); } catch { loaded = { reason: 'EVIDENCE_UNREADABLE' }; }
  if ('reason' in loaded) return { ...head, status: 'NOT_AVAILABLE' as const, reason: loaded.reason, rules: [], findings: [], findingsTotal: 0, findingsBySeverity: {}, evidence: null, newerRunsSkipped: loaded.newerRunsSkipped ?? [] };
  const assessment = assessmentOf(loaded.descriptor);
  const risk = assessRisks(st.latest, assessment);
  const rules = risk.evaluation.results.filter((r) => advisoryIds.has(r.ruleId)).map((r) => ({ ruleId: r.ruleId, severity: (RISK_RULES[r.ruleId as RiskRuleId]?.severity ?? null) as RiskSeverity | null, outcome: r.outcome, reason: r.reason }));
  const all = risk.findings.filter((f) => advisoryIds.has(f.ruleId));
  const bySeverity: Record<string, number> = {}; for (const f of all) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
  const findings = all.slice(0, MAX_ADVISORY_FINDINGS).map((f) => ({ ruleId: f.ruleId, severity: f.severity, title: RISK_TEXT[f.titleKey] ?? f.ruleId, projectId: f.projectId, keyLabel: f.keyLabel, detail: [...f.detail], limitations: f.limitationKeys.map((k) => RISK_TEXT[k] ?? k) }));
  const ev = loaded.descriptor.ref;
  return {
    ...head, status: 'EVALUATED' as const, reason: null, rules, findings, findingsTotal: all.length, findingsBySeverity: bySeverity, findingsTruncated: all.length > findings.length,
    projectsNotEvaluated: risk.projectsNotEvaluated.length,
    evidence: { runId: loaded.runId, snapshotId: ev.snapshotId, contentHash: ev.contentHash, collectedAtUtc: ev.collectedAtUtc, newerRunsSkipped: loaded.newerRunsSkipped ?? [] },
    basis: { selectedPolicy: refOfPolicy(st.resolved.policy), latestPolicy: refOfPolicy(st.latest), shadowEvaluationHash: risk.evaluation.evaluationHash },
  };
}

export async function previewView(kv: KvStore, nowIso: string, deps: AdvisoryDeps = {}, latest?: PolicyVersion) {
  const st = await readUpgradeState(kv, latest);
  return { notice: noticeView(st), advisory: await shadowEvaluate(kv, st, nowIso, deps), mutated: false as const };
}

// ---- decision (accept / decline) -----------------------------------------------------------------------------------------------------------------------

export type DecideResult =
  | { status: 'APPLIED' | 'REPLAY'; decision: UpgradeDecision; selectionSeq: number | null; selectionHash: string | null; policy: PolicyRef | null; from: PolicyRef; addedRuleIds: string[]; decisionRecordId: string; reassessment: Reassessment | null; reevaluationTriggers: string[] }
  | { status: 'REFUSED' | 'CONFLICT'; code: string; reasons: string[] };
export type Reassessment = { status: 'RECORDED' | 'REPLAY'; evaluationHash: string; findings: number; findingsBySeverity: Record<string, number>; runId: string; recordId: string } | { status: 'NOT_AVAILABLE' | 'FAILED'; reason: string };
const refuse = (code: string, reasons: string[] = []): DecideResult => ({ status: 'REFUSED', code, reasons });
const conflict = (code: string, reasons: string[] = []): DecideResult => ({ status: 'CONFLICT', code, reasons });
async function putOnce(kv: KvStore, key: string, value: unknown, family: 'POLICY_EVAL' | 'POLICY_VERSION'): Promise<'WRITTEN' | 'EXISTS'> {
  try { await kv.set(key, value, { ttl: ttlFor(family), failIfExists: true }); return 'WRITTEN'; } catch (e) { if (!isAlreadyExists(e) && (await kv.get(key)) === undefined) throw e; return 'EXISTS'; }
}
/** Highest stored version of a policy id (bounded). */
async function highestVersion(kv: KvStore, policyId: string): Promise<PolicyVersion | null> {
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${policyId}:`; const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length < MAX_VERSIONS_SCANNED);
  let best: PolicyVersion | null = null;
  for (const k of keys.sort()) { const v = validatePolicyVersion(await kv.get(k)); if (v.ok && (best === null || v.value.version > best.version)) best = v.value; }
  return best;
}

export interface DecideInput {
  kv: KvStore; nowIso: string; decision: UpgradeDecision; expectedSelection: number; offeredPolicyHash: string;
  /** The stored actor: the person's pseudonym when persistence is approved and the caller is a verified person, else NO_ACTOR (decline only; accept is refused earlier). */
  actor: ActorRef;
  /** Writes the erasable actor link of a person-made record BEFORE the record (throws when it cannot). */
  bindActor: (rec: GovernanceRecord) => Promise<void>;
  advisory?: AdvisoryDeps;
  /** Test seam: the offered policy (default: the latest default policy of this build). */
  latest?: PolicyVersion;
}

export async function decideUpgrade(i: DecideInput): Promise<DecideResult> {
  const st = await readUpgradeState(i.kv, i.latest);
  if (st.classification === 'DEFAULT') return refuse('NO_EXPLICIT_SELECTION', ['FOLLOWS_LATEST_DEFAULT']);
  if (st.classification !== 'EXPLICIT' || !st.selection || !st.diff) return refuse('SELECTION_NOT_VERIFIED', [st.resolved.fallbackReason ?? 'SELECTION_INVALID']);
  const sel = st.selection; const from = refOfPolicy(st.resolved.policy);
  if (sel.seq !== i.expectedSelection) {
    // Replay of an accepted upgrade: the selection advanced by exactly one entry and the recorded acceptance of the previous entry names the current policy.
    if (i.decision === 'ACCEPT' && sel.seq === i.expectedSelection + 1 && sel.previous !== null && sel.previous.seq === i.expectedSelection) {
      const rec = await readDecision(i.kv, 'ACCEPT', sel.previous.contentHash, i.offeredPolicyHash);
      const p = rec ? (rec.payload as unknown as { targetPolicy: PolicyRef | null; fromPolicy: PolicyRef; addedRuleIds: string[] }) : null;
      if (rec && p && p.targetPolicy && p.targetPolicy.contentHash === sel.policyContentHash) return { status: 'REPLAY', decision: 'ACCEPT', selectionSeq: sel.seq, selectionHash: sel.contentHash, policy: p.targetPolicy, from: p.fromPolicy, addedRuleIds: p.addedRuleIds, decisionRecordId: rec.recordId, reassessment: null, reevaluationTriggers: [] };
    }
    return conflict('CONFLICT', ['SELECTION_CHANGED']);
  }
  if (st.latest.contentHash !== i.offeredPolicyHash) return conflict('CONFLICT', ['OFFER_CHANGED']);
  if (!st.diff.upgradeAvailable) return refuse('NO_UPGRADE_AVAILABLE');
  const dk = decisionRecordKey(i.decision, sel.contentHash, st.latest.contentHash);

  if (i.decision === 'DECLINE') {
    const payload = buildDecisionPayload({ decision: 'DECLINE', selectionSeq: sel.seq, selectionHash: sel.contentHash, from: st.resolved.policy, offered: st.latest, target: null, diff: st.diff, resultingSelectionSeq: null });
    const rec = createGovernanceRecord({ kind: 'POLICY_EVAL', idempotencyKey: dk.idempotencyKey, createdAtUtc: i.nowIso, actor: i.actor, payload: payload as never });
    if (!rec.ok) return refuse('RECORD_INVALID', [...rec.errors]);
    const existing = await readDecision(i.kv, 'DECLINE', sel.contentHash, st.latest.contentHash);
    if (existing) return { status: 'REPLAY', decision: 'DECLINE', selectionSeq: sel.seq, selectionHash: sel.contentHash, policy: null, from, addedRuleIds: st.diff.added.map((r) => r.ruleId), decisionRecordId: existing.recordId, reassessment: null, reevaluationTriggers: [] };
    try { await i.bindActor(rec.value); } catch { return refuse('ACTOR_LINK_WRITE_FAILED'); }
    await putOnce(i.kv, dk.key, rec.value, 'POLICY_EVAL');
    return { status: 'APPLIED', decision: 'DECLINE', selectionSeq: sel.seq, selectionHash: sel.contentHash, policy: null, from, addedRuleIds: st.diff.added.map((r) => r.ruleId), decisionRecordId: rec.value.recordId, reassessment: null, reevaluationTriggers: [] };
  }

  // ACCEPT: 1. the new immutable policy version (create-only; a retry recognises its own), 2. the selection entry (compare-and-set on the sequence), 3. the attributed decision record, 4. the reassessment.
  const highest = await highestVersion(i.kv, st.resolved.policy.policyId);
  if (!highest) return refuse('SELECTED_POLICY_UNAVAILABLE');
  const built = buildUpgradeTarget(st.resolved.policy, st.latest, highest, i.nowIso);
  if (built.ok === false) return refuse('REQUEST_REFUSED', [...built.errors]);
  let target = built.value;
  const tkey = policyVersionKey(target.policyId, target.version);
  if ((await putOnce(i.kv, tkey, target, 'POLICY_VERSION')) === 'EXISTS') {
    const ex = validatePolicyVersion(await i.kv.get(tkey));
    if (!ex.ok || !sameRuleContent(ex.value, target)) return conflict('CONFLICT', ['VERSION_ALREADY_EXISTS_WITH_OTHER_CONTENT']);
    target = ex.value;
  }
  const next = createSelection({ seq: sel.seq + 1, policyId: target.policyId, policyVersion: target.version, policyContentHash: target.contentHash, selectedAtUtc: i.nowIso }, sel);
  if (next.ok === false) return refuse('REQUEST_REFUSED', [...next.errors]);
  let newSel: PolicySelection = next.value;
  if ((await putOnce(i.kv, selectionKey(newSel.seq), newSel, 'POLICY_VERSION')) === 'EXISTS') {
    const again = await readCurrentSelection(i.kv);
    if (!(again.status === 'OK' && again.selection.seq === newSel.seq && again.selection.policyId === target.policyId && again.selection.policyContentHash === target.contentHash)) return conflict('CONFLICT', ['SELECTION_CHANGED']);
    newSel = again.selection;   // another administrator confirmed the same upgrade first: this call completes the same outcome (idempotent)
  }
  const payload = buildDecisionPayload({ decision: 'ACCEPT', selectionSeq: sel.seq, selectionHash: sel.contentHash, from: st.resolved.policy, offered: st.latest, target, diff: st.diff, resultingSelectionSeq: newSel.seq });
  const rec = createGovernanceRecord({ kind: 'POLICY_EVAL', idempotencyKey: dk.idempotencyKey, createdAtUtc: i.nowIso, actor: i.actor, payload: payload as never });
  if (!rec.ok) return refuse('RECORD_INVALID', [...rec.errors]);
  let recorded: 'WRITTEN' | 'EXISTS' = 'EXISTS';
  if ((await readDecision(i.kv, 'ACCEPT', sel.contentHash, st.latest.contentHash)) === null) {
    try { await i.bindActor(rec.value); await putOnce(i.kv, dk.key, rec.value, 'POLICY_EVAL'); recorded = 'WRITTEN'; } catch {
      // A concurrent confirmation may have bound its own actor and written the record first: then this call is its replay; otherwise the selection stands and a retry completes the record.
      if ((await readDecision(i.kv, 'ACCEPT', sel.contentHash, st.latest.contentHash)) === null) return refuse('ACTOR_LINK_WRITE_FAILED', ['SELECTION_ALREADY_APPLIED_RETRY_COMPLETES_THE_RECORD']);
    }
  }
  const reassessment = await reassess(i.kv, i.nowIso, target, newSel, i.advisory);
  return { status: recorded === 'WRITTEN' ? 'APPLIED' : 'REPLAY', decision: 'ACCEPT', selectionSeq: newSel.seq, selectionHash: newSel.contentHash, policy: refOfPolicy(target), from, addedRuleIds: st.diff.added.map((r) => r.ruleId), decisionRecordId: dk.recordId, reassessment, reevaluationTriggers: ['POLICY_CHANGED'] };
}

/**
 * Re-evaluation of the newest stored evidence under the NEW policy, recorded as a NEW POLICY_EVAL record (event POLICY_REEVALUATION, its own idempotency key). Historic evaluation records
 * are never touched. Not available without stored permission evidence (no collection is started): the next collection is evaluated under the new policy by the normal path.
 */
export async function reassess(kv: KvStore, nowIso: string, policy: PolicyVersion, selection: PolicySelection, deps: AdvisoryDeps = {}): Promise<Reassessment> {
  try {
    const loaded = await (deps.loadDescriptor ?? defaultLoad)(kv, nowIso);
    if ('reason' in loaded) return { status: 'NOT_AVAILABLE', reason: loaded.reason };
    const risk = assessRisks(policy, assessmentOf(loaded.descriptor));
    const bySev: Record<string, number> = {}; for (const f of risk.findings) bySev[f.severity] = (bySev[f.severity] ?? 0) + 1;
    const idem = deriveIdempotencyKey('POLICY_EVAL', ['reeval', sha256Hex(`${loaded.runId}:${selection.contentHash}`).slice(0, 40)]);
    const rec = createGovernanceRecord({
      kind: 'POLICY_EVAL', idempotencyKey: idem, createdAtUtc: nowIso, actor: NO_ACTOR,
      payload: {
        event: REEVALUATION_EVENT, runId: loaded.runId, evidenceBasis: 'STORED_PERMISSION_EVIDENCE', policyId: policy.policyId, policyVersion: policy.version, policyHash: policy.contentHash, policySource: 'AUTHORED',
        policySelectionSeq: selection.seq, policySelectionHash: selection.contentHash, evaluationHash: risk.evaluation.evaluationHash, assessmentHash: risk.evaluation.assessmentHash,
        ruleStatuses: risk.evaluation.results.map((r) => ({ ruleId: r.ruleId, outcome: r.outcome, reason: r.reason })), findings: risk.findings.length, findingsBySeverity: bySev, notEvaluated: risk.notEvaluated.length,
        projectsNotEvaluated: risk.projectsNotEvaluated.length, replacesHistoricEvaluations: false,
      } as { [k: string]: JsonValue },
    });
    if (!rec.ok) return { status: 'FAILED', reason: `RECORD_INVALID:${rec.errors[0]}` };
    const w = await putOnce(kv, recordKey('POLICY_EVAL', rec.value.recordId), rec.value, 'POLICY_EVAL');
    return { status: w === 'WRITTEN' ? 'RECORDED' : 'REPLAY', evaluationHash: risk.evaluation.evaluationHash, findings: risk.findings.length, findingsBySeverity: bySev, runId: loaded.runId, recordId: rec.value.recordId };
  } catch { return { status: 'FAILED', reason: 'REASSESSMENT_NOT_COMPLETED' }; }
}
