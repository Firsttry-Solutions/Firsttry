/**
 * Governance by exception, part 2: the exceptions view (pure). Actionable items first, ordered by FIXED documented rules (no score); everything else is a count.
 * Order (group, then severity, then older first-seen, then identityKey):
 *   0 escalation required   1 WORSENED   2 EXCEPTION_EXPIRED_OPEN   3 NEW/RECURRED critical-class   4 other open critical-class (unchanged, improved, not evaluated)
 *   5 NEW/RECURRED other    6 NOT_EVALUATED other
 * Quiet (counted, not listed): UNCHANGED/IMPROVED non-critical, EXCEPTION_ACCEPTED not worsened, RESOLVED_OBSERVED. Passing controls are a count with a coverage statement only.
 */
import { severityOrderIndex } from '../severity';
import { isCriticalClass, type Ledger, type LedgerEntry, type LedgerState, type Severity } from './findingLedger';

export const EVIDENCE_NOT_COVERED = 'Covers only the Jira permission data FirstTry could read in the collection run: workflows, screens, automation and apps are not read, and who changed something is not known.';
export interface ViewItem {
  readonly identityKey: string; readonly findingId: string; readonly projectId: string; readonly state: LedgerState; readonly severity: Severity; readonly group: number; readonly escalation: boolean; /** Why it escalates (derived reasons; empty in the legacy mode). The item stays listed on every run while the condition lasts, whatever notification was sent. */ readonly escalationReasons: readonly string[];
  readonly explanation: string;
  readonly changedSince: { readonly kind: 'NEW' | 'CHANGED' | 'NO_CHANGE'; readonly from: { readonly state: LedgerState; readonly severity: Severity; readonly exposure: number } | null; readonly sinceUtc: string };
  readonly notCovered: readonly string[]; readonly occurrences: number; readonly firstSeenUtc: string;
}
export interface ExceptionsView {
  readonly actionable: readonly ViewItem[];
  readonly quiet: { readonly unchangedNonCritical: number; readonly improved: number; readonly exceptionAccepted: number; readonly resolvedObserved: number };
  readonly passing: { readonly count: number; readonly coverageStatement: string };
  readonly coverage: { readonly state: Ledger['coverage']['state']; readonly unknownScopes: readonly string[]; readonly shownExplicitly: true };
  readonly asOfUtc: string | null; readonly statement: string;
}
const TEXT: Record<LedgerState, string> = {
  NEW: 'First observed in the latest evidence.', UNCHANGED: 'Observed again with no material change.', WORSENED: 'Exposure or severity increased since the last observation, or an accepted risk got worse.',
  IMPROVED: 'Exposure or severity decreased in comparable evidence; the finding is still open.', RESOLVED_OBSERVED: 'Absent from fresh, comparable, complete evidence.', RECURRED: 'Observed again after having been observed as resolved.',
  EXCEPTION_ACCEPTED: 'Risk accepted under an active exception.', EXCEPTION_EXPIRED_OPEN: 'The exception expired or is gone and the risk is still open.', NOT_EVALUATED: 'Not evaluated in the latest run: the earlier severity is kept, nothing is assumed resolved.',
};
export const groupOf = (e: LedgerEntry): number => {
  const crit = isCriticalClass(e.severity);
  if (e.escalation) return 0; if (e.state === 'WORSENED') return 1; if (e.state === 'EXCEPTION_EXPIRED_OPEN') return 2;
  if (e.state === 'NEW' || e.state === 'RECURRED') return crit ? 3 : 5;
  if (e.state === 'NOT_EVALUATED') return crit ? 4 : 6;
  if ((e.state === 'UNCHANGED' || e.state === 'IMPROVED') && crit) return 4;
  return -1;                                                                              // quiet
};
/** One entry as a view item (shared by the full builder and the bounded paged readers, so a page item is byte-identical to the item of the full view). group -1 = a quiet entry (only paged scope ALL lists those). */
export function viewItemOf(e: LedgerEntry, g: number, unknownScopes: readonly string[]): ViewItem {
  const notCovered = [EVIDENCE_NOT_COVERED, ...e.limitationKeys, ...(e.state === 'NOT_EVALUATED' ? ['NOT_EVALUATED_IN_LATEST_RUN'] : []), ...unknownScopes.map(s => `COVERAGE_UNKNOWN:${s}`)];
  return {
    identityKey: e.identityKey, findingId: e.findingId, projectId: e.projectId, state: e.state, severity: e.severity, group: g, escalation: e.escalation, escalationReasons: e.escalationState?.reasons ?? [],
    explanation: `${e.findingId} on project ${e.projectId}, severity ${e.severity}: ${TEXT[e.state]}`,
    changedSince: e.lastChangedUtc === e.firstSeenUtc && !e.previous ? { kind: 'NEW', from: null, sinceUtc: e.lastChangedUtc } : e.previous && e.lastChangedUtc === e.lastObservedUtc ? { kind: 'CHANGED', from: { state: e.previous.state, severity: e.previous.severity, exposure: e.previous.exposure }, sinceUtc: e.lastChangedUtc } : { kind: 'NO_CHANGE', from: e.previous ? { state: e.previous.state, severity: e.previous.severity, exposure: e.previous.exposure } : null, sinceUtc: e.lastChangedUtc },
    notCovered, occurrences: e.occurrences, firstSeenUtc: e.firstSeenUtc,
  };
}
/** The fixed priority order of the view (group, severity, older first-seen, identityKey). */
export const compareViewItems = (a: Pick<ViewItem, 'group' | 'severity' | 'firstSeenUtc' | 'identityKey'>, b: Pick<ViewItem, 'group' | 'severity' | 'firstSeenUtc' | 'identityKey'>): number =>
  a.group - b.group || severityOrderIndex(a.severity) - severityOrderIndex(b.severity) || (a.firstSeenUtc < b.firstSeenUtc ? -1 : a.firstSeenUtc > b.firstSeenUtc ? 1 : 0) || (a.identityKey < b.identityKey ? -1 : a.identityKey > b.identityKey ? 1 : 0);
export function buildExceptionsView(ledger: Ledger): ExceptionsView {
  const items: ViewItem[] = [], quiet = { unchangedNonCritical: 0, improved: 0, exceptionAccepted: 0, resolvedObserved: 0 };
  for (const e of Object.values(ledger.entries)) {
    const g = groupOf(e);
    if (g < 0) { if (e.state === 'UNCHANGED') quiet.unchangedNonCritical++; else if (e.state === 'IMPROVED') quiet.improved++; else if (e.state === 'EXCEPTION_ACCEPTED') quiet.exceptionAccepted++; else quiet.resolvedObserved++; continue; }
    items.push(viewItemOf(e, g, ledger.coverage.unknownScopes));
  }
  items.sort(compareViewItems);
  const u = ledger.coverage.unknownScopes.length;
  return {
    actionable: items, quiet,
    passing: { count: ledger.passingCount, coverageStatement: `${ledger.passingCount} controls evaluated and passing; coverage ${ledger.coverage.state}${u ? `, ${u} scope(s) not evaluated and NOT counted as passing` : ''}. ${EVIDENCE_NOT_COVERED}` },
    coverage: { state: ledger.coverage.state, unknownScopes: ledger.coverage.unknownScopes, shownExplicitly: true }, asOfUtc: ledger.lastObservedAtUtc,
    statement: 'Items are ordered by fixed rules, not a score. Quiet items are counted, not listed. Absence of data is never reported as resolved or passing.',
  };
}
