/**
 * Duplicate and unused configuration candidates with an explicit approvable proposal object (R77 OPINTEL, XP06). PURE. It consumes the report of the EXISTING deterministic health rules
 * (`evaluateConfigHealthRules`); it adds no second rule engine. What it adds is the step from a LEAD to a PROPOSAL, guarded by a safety gate that is stricter than the rules themselves.
 *
 * A candidate becomes an executable CLEAN_UP proposal only when EVERY gate check passes:
 *   RULE_IS_USAGE_RULE        the rule asserts non-use (a duplicate-name rule never does: equal names do not prove equal configuration)
 *   FINDING_IN_CURRENT        the rule is a FINDING in the current report (needed datasets COMPLETE)
 *   FINDING_IN_PREVIOUS       the same object was a FINDING in the previous report too (two successive captures; a one-off read is not enough)
 *   NOT_PROTECTED             the name is not a platform default and not on the owner's protected list
 * Otherwise the candidate is still reported, as a REVIEW_ONLY recommendation, with the failed checks named. Nothing is ever deleted here; a proposal is inert until approved by a different person
 * and executed by the separate governed-write lane. Use by automation, filters, boards, dashboards, apps and issues is NOT read, so even a passing gate is a candidate, never proof of non-use,
 * and the proposal says so. No saving is computed.
 */
import type { ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import type { HealthRulesReport, RuleResult } from '../inventory/configHealthRules';
import { isFail, buildRecommendation, type Recommendation } from './controlEngine';

export const MAX_CANDIDATES = 25;
export const USAGE_RULES: ReadonlySet<string> = new Set(['HR-SCREEN-SCHEME-NO-ISSUETYPE-SCREEN-SCHEME', 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT']);
export const GATE_CHECKS = ['RULE_IS_USAGE_RULE', 'FINDING_IN_CURRENT', 'FINDING_IN_PREVIOUS', 'NOT_PROTECTED'] as const;
export type GateCheck = typeof GATE_CHECKS[number];
const DUPLICATE_RULE = /^HR-DUP-/;
const DATASET_OF_RULE: Readonly<Record<string, string>> = Object.freeze({
  'HR-SCREEN-SCHEME-NO-ISSUETYPE-SCREEN-SCHEME': 'screenSchemes', 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT': 'workflows', 'HR-DUP-WORKFLOW-NAME': 'workflows', 'HR-DUP-WORKFLOW-SCHEME-NAME': 'workflowSchemes',
  'HR-DUP-ISSUETYPE-SCHEME-NAME': 'issueTypeSchemes', 'HR-DUP-SCREEN-NAME': 'screens', 'HR-DUP-SCREEN-SCHEME-NAME': 'screenSchemes', 'HR-DUP-NOTIFICATION-SCHEME-NAME': 'notificationSchemes',
});
export const PROPOSAL_LIMITATION = 'Use by automation rules, filters, boards, dashboards, apps and issue data is not read. A candidate is a lead; a passing safety gate does not prove the object is unused or redundant. No saving is computed.';
const PLATFORM_DEFAULT = /^system\b|\bdefault\b/i;

export interface GateResult { readonly check: GateCheck; readonly passed: boolean }
export interface CleanUpProposal {
  readonly schema: 'ft.opintel.cleanup-proposal@1';
  readonly candidateClass: 'UNUSED_LEAD' | 'DUPLICATE_NAME_LEAD';
  readonly ruleId: string; readonly dataset: string; readonly target: { readonly id: string; readonly name: string };
  readonly safetyGate: { readonly passed: boolean; readonly checks: readonly GateResult[]; readonly failed: readonly GateCheck[] };
  readonly requiresApproval: true; readonly executes: 'NEVER_BY_THIS_MODULE'; readonly savingClaimed: false;
  readonly recommendation: Recommendation; readonly proposalDigest: string;
}
export interface CleanUpOutcome {
  readonly status: 'PROPOSED' | 'NO_CANDIDATES' | 'NOT_EVALUATED';
  readonly proposals: readonly CleanUpProposal[]; readonly omitted: number;
  readonly refused: ReadonlyArray<{ readonly code: string; readonly id: string }>; readonly unevaluatedRules: readonly string[];
  readonly executableCount: number; readonly reviewOnlyCount: number; readonly statement: string;
}
export const CLEANUP_STATEMENT = 'These are candidates for review, derived from stored configuration lists. Nothing was deleted or changed and no saving is claimed. Only candidates that passed every safety check are executable proposals, and those still need approval by a different person and execution by the separate governed-write lane.';

export interface CleanUpInput {
  readonly current: HealthRulesReport | null; readonly previous: HealthRulesReport | null;
  readonly protectedIds?: readonly string[]; readonly proposedBy: ActorRef; readonly nowUtc: string; readonly ttlDays?: number;
}
const findingIds = (r: RuleResult | undefined): Set<string> => new Set(r && r.state === 'FINDING' ? r.items.map((x) => x.id) : []);

export function proposeCleanUp(i: CleanUpInput): CleanUpOutcome {
  if (i.current === null) return { status: 'NOT_EVALUATED', proposals: [], omitted: 0, refused: [], unevaluatedRules: [], executableCount: 0, reviewOnlyCount: 0, statement: CLEANUP_STATEMENT };
  const prevById = new Map((i.previous?.rules ?? []).map((r) => [r.ruleId, r]));
  const protectedSet = new Set(i.protectedIds ?? []);
  const evidenceHash = i.current.rulesHash;
  const proposals: CleanUpProposal[] = []; const refused: Array<{ code: string; id: string }> = []; const unevaluated: string[] = []; let omitted = 0;
  for (const rule of i.current.rules) {
    const isDup = DUPLICATE_RULE.test(rule.ruleId), isUsage = USAGE_RULES.has(rule.ruleId);
    if (!isDup && !isUsage) continue;
    if (rule.state !== 'FINDING') { if (rule.state === 'UNKNOWN' || rule.state === 'NOT_COMPARABLE') unevaluated.push(rule.ruleId); continue; }
    const prevIds = findingIds(prevById.get(rule.ruleId)); const dataset = DATASET_OF_RULE[rule.ruleId] ?? 'unknown';
    for (const it of rule.items) {
      if (proposals.length >= MAX_CANDIDATES) { omitted++; continue; }
      const checks: GateResult[] = [
        { check: 'RULE_IS_USAGE_RULE', passed: isUsage }, { check: 'FINDING_IN_CURRENT', passed: true }, { check: 'FINDING_IN_PREVIOUS', passed: prevIds.has(it.id) },
        { check: 'NOT_PROTECTED', passed: !protectedSet.has(it.id) && !PLATFORM_DEFAULT.test(it.name) },
      ];
      const failed = checks.filter((c) => !c.passed).map((c) => c.check); const passed = failed.length === 0;
      const r = buildRecommendation({ kind: 'CLEAN_UP_CANDIDATE', intent: passed ? 'CLEAN_UP' : 'REVIEW_ONLY', subject: { section: dataset, id: it.id, name: it.name },
        basis: { source: 'DUPLICATE_UNUSED', evidenceHash, fromRef: i.previous ? `rules:${i.previous.rulesHash.slice(0, 16)}` : null, toRef: `rules:${evidenceHash.slice(0, 16)}` },
        rationale: passed ? `${rule.title}: ${it.name} (${it.id}) was a finding in two successive captures and passed every safety check.` : `${rule.title}: ${it.name} (${it.id}); not proposed for clean-up (${failed.join(', ')}).`,
        evidence: [`rule ${rule.ruleId}`, `rulesHash ${evidenceHash}`], limitations: [rule.basis, PROPOSAL_LIMITATION], proposedBy: i.proposedBy, nowUtc: i.nowUtc, ...(i.ttlDays !== undefined ? { ttlDays: i.ttlDays } : {}) });
      if (isFail(r)) { refused.push({ code: r.code, id: it.id.slice(0, 100) }); continue; }
      const body = { rec: r.rec.recId, ruleId: rule.ruleId, checks };
      proposals.push({ schema: 'ft.opintel.cleanup-proposal@1', candidateClass: isUsage ? 'UNUSED_LEAD' : 'DUPLICATE_NAME_LEAD', ruleId: rule.ruleId, dataset, target: { id: it.id, name: it.name },
        safetyGate: { passed, checks, failed }, requiresApproval: true, executes: 'NEVER_BY_THIS_MODULE', savingClaimed: false, recommendation: r.rec, proposalDigest: sha256Hex(canonicalJson(body)) });
    }
  }
  const executableCount = proposals.filter((p) => p.recommendation.proposal.executable).length;
  return { status: proposals.length > 0 ? 'PROPOSED' : unevaluated.length > 0 ? 'NOT_EVALUATED' : 'NO_CANDIDATES', proposals, omitted, refused, unevaluatedRules: unevaluated, executableCount, reviewOnlyCount: proposals.length - executableCount, statement: CLEANUP_STATEMENT };
}
