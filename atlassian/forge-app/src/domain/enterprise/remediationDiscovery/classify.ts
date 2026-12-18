/**
 * R75 section classification of ONE listed finding. Pure: no I/O, no Jira type. Every finding (reviewable or not) lands in EXACTLY ONE section; a finding that is not reviewable is NOT
 * automatically a customer decision: only a section that truly needs a person says so. Incomplete coverage is never hidden: each row carries its own coverage limitations.
 *
 *   TEMPORARY_FAILURE     a Jira read failed transiently (quota, 5xx, network): nothing was concluded; the next list retries automatically. No human action.
 *   HUMAN_DECISION_NEEDED a person must choose: confirm a suggested task, or reopen a review after Done-but-still-present / recurrence.
 *   INACCESSIBLE_EVIDENCE the evidence exists but this viewer cannot read it (hidden corrective task, project grants the collector could not read).
 *   CORRECTIVE_WORK_UNDERWAY a visible linked task is open, or Done and awaiting fresh evidence.
 *   INFORMATIONAL         fresh evidence confirms the finding is gone.
 *   INSUFFICIENT_EVIDENCE the evidence cannot support a review (legacy, truncated, incomplete dataset, missing project identity); re-collection is the remedy, not a decision.
 *   ACTIONABLE_DEFICIENCY a reviewable finding with no corrective task and nothing pending: corrective work should be started.
 */
export const REMEDIATION_SECTIONS = ['ACTIONABLE_DEFICIENCY', 'CORRECTIVE_WORK_UNDERWAY', 'HUMAN_DECISION_NEEDED', 'INSUFFICIENT_EVIDENCE', 'INACCESSIBLE_EVIDENCE', 'TEMPORARY_FAILURE', 'INFORMATIONAL'] as const;
export type RemediationSection = typeof REMEDIATION_SECTIONS[number];

/** Reason codes (campaign scope resolution) that mean "the collector could not READ the grants/project": inaccessible, not merely insufficient. */
const INACCESSIBLE_REASON = /^(PROJECT_GRANTS_NOT_READ|PROJECT_NOT_IN_EVIDENCE)$/;

/**
 * A review item's NOT_REVIEWABLE reasons mix two different things. EVIDENCE gaps (legacy/truncated/incomplete evidence, missing project identity, evidence not the bound evidence) limit what can be concluded.
 * PROCEDURAL states (not yet assigned to a reviewer, campaign not accepting decisions) say nothing about the evidence: the finding is still a real, actionable deficiency. Only the first kind is a coverage limit.
 */
const PROCEDURAL_REASON = /^(ITEM_NOT_ASSIGNED|CAMPAIGN_NOT_ACCEPTING_DECISIONS|REVIEWER_NOT_ASSIGNED)$/;
export const evidenceGapReasons = (reasons: readonly string[]): string[] => reasons.filter((r) => !PROCEDURAL_REASON.test(r));

export interface ClassifyInput {
  readonly notReviewableReasons: readonly string[];
  readonly state: string; readonly hiddenTaskMayExist: boolean; readonly hasVisibleTask: boolean;
  readonly checked: 'FULL' | 'LINKED' | 'SUGGESTIONS' | 'NOT_CHECKED'; readonly suggestionCount: number;
  readonly decisionNeeded: 'DECISION_REQUIRED' | 'CONFIRM_TASK' | 'REOPEN_REVIEW' | null;
  readonly reasons: readonly string[]; readonly searchComplete: boolean;
  /** The ledger's last event is a confirmed resolution of the active link (the list view derives no fresh verdict). */
  readonly ledgerResolved: boolean;
}
export interface Coverage { readonly level: 'COMPLETE' | 'LIMITED'; readonly limits: readonly string[] }
export interface Classified { readonly section: RemediationSection; readonly humanDecisionRequired: boolean; readonly coverage: Coverage; readonly recovery: 'NONE' | 'AUTOMATIC_RETRY' | 'RECOLLECT_EVIDENCE' | 'ACCESS_REQUIRED' }

export function classifyFinding(i: ClassifyInput): Classified {
  const limits: string[] = [];
  const gaps = evidenceGapReasons(i.notReviewableReasons);
  for (const r of gaps) limits.push(`EVIDENCE_${r}`);
  if (i.checked === 'NOT_CHECKED') limits.push('JIRA_NOT_CHECKED');
  if (i.checked === 'SUGGESTIONS') limits.push('JIRA_BATCH_SEARCH_ONLY');
  if (!i.searchComplete || i.reasons.includes('SEARCH_INCOMPLETE')) limits.push('JIRA_SEARCH_INCOMPLETE');
  for (const r of i.reasons) if (r.startsWith('SEARCH_UNAVAILABLE_')) limits.push(r);
  if (i.state === 'TASK_UNAVAILABLE') limits.push('TASK_READ_UNAVAILABLE');
  if (i.hiddenTaskMayExist) limits.push('TASK_NOT_VISIBLE_TO_YOU');
  const coverage: Coverage = { level: limits.length === 0 ? 'COMPLETE' : 'LIMITED', limits: [...new Set(limits)].sort() };
  const done = (section: RemediationSection, human: boolean, recovery: Classified['recovery']): Classified => ({ section, humanDecisionRequired: human, coverage, recovery });
  const failed = i.state === 'TASK_UNAVAILABLE' || i.reasons.some((r) => r.startsWith('SEARCH_UNAVAILABLE_'));
  if (failed && !i.hasVisibleTask && i.decisionNeeded !== 'CONFIRM_TASK' && i.decisionNeeded !== 'REOPEN_REVIEW') return done('TEMPORARY_FAILURE', false, 'AUTOMATIC_RETRY');
  if (i.decisionNeeded === 'REOPEN_REVIEW' || i.decisionNeeded === 'CONFIRM_TASK') return done('HUMAN_DECISION_NEEDED', true, 'NONE');
  if (i.hiddenTaskMayExist) return done('INACCESSIBLE_EVIDENCE', false, 'ACCESS_REQUIRED');
  if (i.state === 'CONFIRMED_RESOLVED' || i.ledgerResolved) return done('INFORMATIONAL', false, 'NONE');
  if (i.hasVisibleTask && (i.state === 'TASK_OPEN' || i.state === 'DONE_AWAITING_EVIDENCE')) return done('CORRECTIVE_WORK_UNDERWAY', false, 'NONE');
  if (gaps.length > 0) return gaps.some((r) => INACCESSIBLE_REASON.test(r)) ? done('INACCESSIBLE_EVIDENCE', false, 'ACCESS_REQUIRED') : done('INSUFFICIENT_EVIDENCE', false, 'RECOLLECT_EVIDENCE');
  return done('ACTIONABLE_DEFICIENCY', false, 'NONE');
}

/** Presentation order of the sections (a person's decision first, resolved last). */
export const SECTION_DISPLAY_ORDER: readonly RemediationSection[] = ['HUMAN_DECISION_NEEDED', 'ACTIONABLE_DEFICIENCY', 'CORRECTIVE_WORK_UNDERWAY', 'TEMPORARY_FAILURE', 'INACCESSIBLE_EVIDENCE', 'INSUFFICIENT_EVIDENCE', 'INFORMATIONAL'];
/** Server-decided wording (the gadget only draws it): section headings and the sentence for each coverage limit code. No identity, no task text. */
export const SECTION_TEXT: Readonly<Record<RemediationSection, { readonly heading: string; readonly detail: string }>> = {
  HUMAN_DECISION_NEEDED: { heading: 'Needs your decision', detail: 'A person must choose: confirm a suggested task, or reopen the review of a finding that came back.' },
  ACTIONABLE_DEFICIENCY: { heading: 'Needs corrective work', detail: 'No corrective task is linked and nothing is waiting on a decision. Corrective work can be started in Jira.' },
  CORRECTIVE_WORK_UNDERWAY: { heading: 'Corrective work underway', detail: 'A linked task is open, or Done and waiting for fresh evidence. A Done ticket is not proof of a fix.' },
  TEMPORARY_FAILURE: { heading: 'Could not be checked just now', detail: 'Jira could not be read. Nothing was concluded. FirstTry tries again the next time the list loads; no action is needed.' },
  INACCESSIBLE_EVIDENCE: { heading: 'Evidence you cannot access', detail: 'The evidence exists but you cannot read it. Someone with access, or a wider collection, is needed.' },
  INSUFFICIENT_EVIDENCE: { heading: 'Not enough evidence to review', detail: 'The collected evidence cannot support a review yet. A fresh evidence collection may fix this. No decision is needed from you.' },
  INFORMATIONAL: { heading: 'Resolved', detail: 'Fresh evidence shows these findings are gone.' },
};
const EVIDENCE_LIMIT: Readonly<Record<string, string>> = {
  LEGACY_EVIDENCE: 'The evidence comes from an older collection format.', HISTORY_TRUNCATED: 'The evidence history was truncated.', PROJECT_IDENTITY_MISSING: 'The affected project could not be identified.',
  ITEM_HAS_NO_PROJECT_IDENTITY: 'The affected project could not be identified.', PROJECT_GRANTS_NOT_READ: 'The project permissions could not be read.', PROJECT_NOT_IN_EVIDENCE: 'The project is not in the collected evidence.',
  SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE: 'The scheduled collection was incomplete for this purpose.', INVALID_EVIDENCE_REF: 'The evidence reference is not valid.', DECISION_EVIDENCE_NOT_THE_BOUND_EVIDENCE: 'The evidence is not the evidence this campaign is bound to.',
  ITEM_NOT_REVIEWABLE: 'The evidence is not sufficient for a review.',
};
const LIMIT_TEXT: Readonly<Record<string, string>> = {
  JIRA_NOT_CHECKED: 'Jira was not checked for this finding in this view.', JIRA_BATCH_SEARCH_ONLY: 'Only a quick Jira search was done. Use "Check this finding" for the full search.',
  JIRA_SEARCH_INCOMPLETE: 'The Jira search did not finish, so other tasks may exist.', TASK_READ_UNAVAILABLE: 'Jira could not be read just now.', TASK_NOT_VISIBLE_TO_YOU: 'A task exists that you cannot see.',
};
export function describeLimit(code: string): string {
  if (LIMIT_TEXT[code]) return LIMIT_TEXT[code];
  if (code.startsWith('SEARCH_UNAVAILABLE_')) return 'Jira could not be read just now.';
  if (code.startsWith('EVIDENCE_DATASET_NOT_COMPLETE:')) return `The ${code.slice('EVIDENCE_DATASET_NOT_COMPLETE:'.length)} data was not fully collected.`;
  if (code.startsWith('EVIDENCE_')) return EVIDENCE_LIMIT[code.slice('EVIDENCE_'.length)] ?? 'The evidence has a limitation.';
  return 'A limitation applies to this finding.';
}
export const describeLimits = (limits: readonly string[]): string[] => [...new Set(limits.map(describeLimit))];
/** The list-level coverage sentence: never hides an incomplete list. */
export function describeListCoverage(c: { campaignItems: number; listed: number; unreadable: number; vanishedOnPage: number; nonReviewable: number; complete: boolean; rowsWithLimitedCoverage: number; rowsOnPage: number }): string {
  const parts = [`${c.listed} of ${c.campaignItems} findings in this campaign are listed.`];
  if (c.unreadable > 0) parts.push(`${c.unreadable} could not be read and are not shown.`);
  if (c.vanishedOnPage > 0) parts.push(`${c.vanishedOnPage} changed while loading and are not shown.`);
  if (c.listed < c.campaignItems - c.unreadable) parts.push('The list is cut short: not every finding is shown.');
  if (c.nonReviewable > 0) parts.push(`${c.nonReviewable} have evidence gaps.`);
  if (c.rowsWithLimitedCoverage > 0) parts.push(`${c.rowsWithLimitedCoverage} of ${c.rowsOnPage} shown here have a coverage limit, stated on each finding.`);
  return parts.join(' ');
}
