/**
 * Evaluation-policy upgrade (R76c), pure: no clock, no storage, no platform import.
 *
 * WHY: an installation that explicitly selected an evaluation policy version keeps evaluating the rules of THAT version (policySelection.ts). When the product's current
 * policy gains a rule (for example OPEN_PROJECT_ADMINISTRATION, CRITICAL), that installation silently lacks the check. This module computes, from two policy versions only:
 *   - the CLASSIFICATION of the installation (DEFAULT follows the latest policy; EXPLICIT keeps its selection; an unreadable selection is EXPLICIT_UNRESOLVED);
 *   - the DIFF of the rule sets by id (rules the selected version lacks, rules it has that the latest dropped, rule-version and severity differences, customised parameters);
 *   - the NOTICE state (NONE / AVAILABLE / DECLINED): a decline is bound to (selected policy entry, offered policy digest), so only a NEWER offered policy, or a different
 *     selection, brings the notice back;
 *   - the UPGRADE TARGET: the selected policy's own next version with the missing rules added at their default parameters. The customer's parameters are kept, a rule the
 *     customer tuned is never reset, and nothing here replaces the customer's policy: the target is a NEW immutable version that only an explicit, attributed confirmation selects.
 *   - the decision record payload (accept / decline) with the exact policy versions AND digests.
 * Severity is fixed per rule by the catalogue (riskRules.RISK_RULES), so a rule id has one severity; `severityChanges` is computed through an injected lookup so the diff stays correct
 * if the catalogue ever versions severity.
 */
import { canonicalJson, fail, sha256Hex, type JsonValue, type Validation } from './canonical';
import { createPolicyVersion, type PolicyVersion } from './policyVersion';
import { RISK_RULES, RISK_RULE_IDS, RISK_TEXT, type RiskRuleId, type RiskSeverity } from './policy/riskRules';

export const ADVISORY_LABEL = 'ADVISORY: not part of your selected policy version';
export const ADVISORY_STATEMENT = 'This advisory evaluates the rules your selected policy version does not include against evidence FirstTry has already collected. It is not part of your selected policy, is not counted in any formal total, export, campaign or escalation, and changes nothing unless you upgrade the policy.';
export const UPGRADE_DECISION_EVENT = 'POLICY_UPGRADE_DECISION';
export const REEVALUATION_EVENT = 'POLICY_REEVALUATION';

/** Plain-language summary of what each rule checks (a UI shows it; nothing decides from it). */
export const RULE_PLAIN_SUMMARY: Readonly<Record<RiskRuleId, string>> = Object.freeze({
  ANY_LOGGED_IN_BROWSE: 'Flags projects that every signed-in user can browse, so that you confirm every licensed user should see them.',
  DIRECT_USER_GRANTS: 'Flags projects where permissions are granted to individual users instead of groups or roles.',
  GROUP_PROJECT_ADMINISTRATION: 'Lists the groups that hold the Administer Projects permission, so that you confirm each is expected to.',
  OPEN_PROJECT_ADMINISTRATION: 'Flags projects where the Administer Projects permission is held by "Anyone" or by every signed-in user, which lets all of them change the project configuration.',
  PUBLIC_PROJECT_ACCESS: 'Flags projects whose contents can be browsed by anonymous users.',
  TEAM_MANAGED_INDICATIVE: 'Notes team-managed projects, whose permission data Atlassian does not document; indicative only.',
});

export interface RuleDescription { readonly ruleId: string; readonly ruleVersion: number; readonly severity: RiskSeverity | null; readonly title: string; readonly summary: string; readonly indicative: boolean }
export function describeRule(ruleId: string, ruleVersion: number): RuleDescription {
  const def = (RISK_RULE_IDS as readonly string[]).includes(ruleId) ? RISK_RULES[ruleId as RiskRuleId] : null;
  return { ruleId, ruleVersion, severity: def ? def.severity : null, title: def ? (RISK_TEXT[def.titleKey] ?? ruleId) : ruleId, summary: def ? RULE_PLAIN_SUMMARY[def.ruleId] : 'This rule is not part of the current catalogue.', indicative: def ? def.indicative : false };
}

export interface PolicyRef { readonly policyId: string; readonly version: number; readonly contentHash: string }
export const refOfPolicy = (p: PolicyVersion): PolicyRef => ({ policyId: p.policyId, version: p.version, contentHash: p.contentHash });

// ---- classification -------------------------------------------------------------------------------------------------------------------------------

export type PolicyClassification = 'DEFAULT' | 'EXPLICIT' | 'EXPLICIT_UNRESOLVED';
/**
 * DEFAULT: no selection is stored; the installation follows the latest default policy and receives new rules with the product.
 * EXPLICIT: a selection is stored (CONSERVATIVE: every stored selection counts as an explicit customer choice, including those that exist from before this classification) and it resolves.
 * EXPLICIT_UNRESOLVED: a selection exists but is unreadable, invalid, missing or its policy hash differs, so the evaluation falls back to the default and says why; no upgrade is offered
 * for it (there is no verified selected version to diff).
 */
export function classifyPolicy(input: { selection: 'NONE' | 'INVALID' | 'OK'; source: 'DEFAULT' | 'AUTHORED' }): PolicyClassification {
  if (input.selection === 'NONE') return 'DEFAULT';
  return input.selection === 'OK' && input.source === 'AUTHORED' ? 'EXPLICIT' : 'EXPLICIT_UNRESOLVED';
}

// ---- diff -----------------------------------------------------------------------------------------------------------------------------------------------

export interface PolicyDiff {
  /** Rules of the latest policy the selected version does not contain. */
  readonly added: readonly RuleDescription[];
  /** Rules of the selected version the latest policy no longer contains (kept out of the upgrade target). */
  readonly removed: readonly RuleDescription[];
  readonly versionChanges: ReadonlyArray<{ readonly ruleId: string; readonly from: number; readonly to: number }>;
  readonly severityChanges: ReadonlyArray<{ readonly ruleId: string; readonly from: RiskSeverity | null; readonly to: RiskSeverity | null }>;
  /** Shared rules whose parameters differ from the latest: informational; the customer's parameters are KEPT by an upgrade. */
  readonly customisedRuleIds: readonly string[];
  readonly upgradeAvailable: boolean;
}
export type SeverityLookup = (ruleId: string, ruleVersion: number) => RiskSeverity | null;
export const catalogueSeverity: SeverityLookup = (ruleId) => ((RISK_RULE_IDS as readonly string[]).includes(ruleId) ? RISK_RULES[ruleId as RiskRuleId].severity : null);
const byId = (rs: readonly { ruleId: string }[]) => new Map(rs.map((r) => [r.ruleId, r]));
export function diffPolicies(selected: PolicyVersion, latest: PolicyVersion, severityOf: SeverityLookup = catalogueSeverity): PolicyDiff {
  const sel = byId(selected.rules) as Map<string, PolicyVersion['rules'][number]>; const lat = byId(latest.rules) as Map<string, PolicyVersion['rules'][number]>;
  const added = latest.rules.filter((r) => !sel.has(r.ruleId)).map((r) => describeRule(r.ruleId, r.ruleVersion));
  const removed = selected.rules.filter((r) => !lat.has(r.ruleId)).map((r) => describeRule(r.ruleId, r.ruleVersion));
  const versionChanges: Array<{ ruleId: string; from: number; to: number }> = []; const severityChanges: Array<{ ruleId: string; from: RiskSeverity | null; to: RiskSeverity | null }> = []; const customised: string[] = [];
  for (const r of selected.rules) {
    const l = lat.get(r.ruleId); if (!l) continue;
    if (l.ruleVersion !== r.ruleVersion) versionChanges.push({ ruleId: r.ruleId, from: r.ruleVersion, to: l.ruleVersion });
    const a = severityOf(r.ruleId, r.ruleVersion), b = severityOf(l.ruleId, l.ruleVersion);
    if (a !== b) severityChanges.push({ ruleId: r.ruleId, from: a, to: b });
    if (canonicalJson(r.parameters) !== canonicalJson(l.parameters)) customised.push(r.ruleId);
  }
  return { added, removed, versionChanges, severityChanges, customisedRuleIds: customised, upgradeAvailable: added.length > 0 || removed.length > 0 || versionChanges.length > 0 };
}

// ---- notice ---------------------------------------------------------------------------------------------------------------------------------------------

export type NoticeState = 'NONE' | 'AVAILABLE' | 'DECLINED';
/** NONE for a DEFAULT or unresolved installation or an up-to-date policy; DECLINED when the customer declined exactly this offer for exactly this selection (not shown again until a NEWER offer). */
export function noticeStateOf(i: { classification: PolicyClassification; diff: PolicyDiff; declinedThisOffer: boolean }): NoticeState {
  if (i.classification !== 'EXPLICIT' || !i.diff.upgradeAvailable) return 'NONE';
  return i.declinedThisOffer ? 'DECLINED' : 'AVAILABLE';
}

// ---- upgrade target -------------------------------------------------------------------------------------------------------------------------------------

/**
 * The selected policy's next version: rules of the latest policy; for a rule the selected version already holds, ITS parameters (customer tuning kept) at the latest rule version;
 * new rules at the latest default parameters. `previous` is the highest stored version of the policy id (so the chain stays linked); the rule base is `selected`.
 */
export function buildUpgradeTarget(selected: PolicyVersion, latest: PolicyVersion, previous: PolicyVersion, createdAtUtc: string): Validation<PolicyVersion> {
  if (previous.policyId !== selected.policyId) return fail('PREVIOUS_POLICY_MISMATCH');
  const sel = byId(selected.rules) as Map<string, PolicyVersion['rules'][number]>;
  const rules = latest.rules.map((l) => ({ ruleId: l.ruleId, ruleVersion: l.ruleVersion, parameters: (sel.get(l.ruleId)?.parameters ?? l.parameters) as { [k: string]: JsonValue } }));
  return createPolicyVersion({ policyId: selected.policyId, createdAtUtc, rules }, previous);
}
/** Same rules and parameters, ignoring creation time, version number and chain (used to recognise an already created target on a retry). */
export const sameRuleContent = (a: PolicyVersion, b: PolicyVersion): boolean => a.policyId === b.policyId && canonicalJson(a.rules) === canonicalJson(b.rules);

// ---- decision record ------------------------------------------------------------------------------------------------------------------------------------

export type UpgradeDecision = 'ACCEPT' | 'DECLINE';
/** Idempotency parts of the decision record: one per (decision, selection entry, offered digest). Short hash: governance idempotency keys are limited to 128 characters. */
export const decisionKeyParts = (decision: UpgradeDecision, selectionHash: string, offeredHash: string): readonly string[] => ['upgrade', decision.toLowerCase(), sha256Hex(`${selectionHash}:${offeredHash}`).slice(0, 40)];

export interface UpgradeDecisionPayload {
  event: typeof UPGRADE_DECISION_EVENT; decision: UpgradeDecision; selectionSeq: number; selectionHash: string;
  fromPolicy: PolicyRef; offeredPolicy: PolicyRef; targetPolicy: PolicyRef | null; addedRuleIds: string[]; removedRuleIds: string[]; resultingSelectionSeq: number | null;
}
export function buildDecisionPayload(i: { decision: UpgradeDecision; selectionSeq: number; selectionHash: string; from: PolicyVersion; offered: PolicyVersion; target: PolicyVersion | null; diff: PolicyDiff; resultingSelectionSeq: number | null }): UpgradeDecisionPayload {
  return {
    event: UPGRADE_DECISION_EVENT, decision: i.decision, selectionSeq: i.selectionSeq, selectionHash: i.selectionHash, fromPolicy: refOfPolicy(i.from), offeredPolicy: refOfPolicy(i.offered),
    targetPolicy: i.target ? refOfPolicy(i.target) : null, addedRuleIds: i.diff.added.map((r) => r.ruleId), removedRuleIds: i.diff.removed.map((r) => r.ruleId), resultingSelectionSeq: i.resultingSelectionSeq,
  };
}
