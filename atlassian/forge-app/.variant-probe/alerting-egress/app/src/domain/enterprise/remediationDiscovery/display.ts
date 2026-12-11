/**
 * Server-built display of a finding's corrective-task view (R72), in the shape the gadget's existing review panel renders (components/ReviewPanel.ts). Pure: every sentence is
 * decided here, the gadget only draws it. Task text (key, summary) appears ONLY because the service read the issue as the viewing user in this very request; the hidden-task row
 * carries no identity at all.
 */
import type { FindingTaskView } from './service';

export interface RemediationRow { readonly state: 'OBSERVED' | 'ATTENTION' | 'UNKNOWN' | 'NOT_AVAILABLE'; readonly label: string; readonly detail: string }
export interface RemediationDisplay { readonly id: 'remediation'; readonly title: string; readonly statement: string; readonly sections: ReadonlyArray<{ readonly heading: string; readonly rows: readonly RemediationRow[] }> }

const CATEGORY: Readonly<Record<string, string>> = { TODO: 'To do', IN_PROGRESS: 'In progress', DONE: 'Done', UNKNOWN: 'Unknown' };
const CONFIDENCE: Readonly<Record<string, string>> = { LINKED_EXPLICIT: 'named by a FirstTry marker', STRONG_AUTHORISED: 'strong match', PROBABLE: 'probable match', AMBIGUOUS: 'one of several possible matches', NONE: 'no match' };
const SIGNAL: Readonly<Record<string, string>> = {
  LITERAL_FINDING_ID: 'mentions the finding id', RESOURCE_TERM: 'names an affected resource', RESOURCE_TERM_x2: 'names two affected resources', LINKED_TO_RELATED: 'is linked to a matching task', LEXICAL_STRONG: 'similar wording', LEXICAL_WEAK: 'some similar wording',
  SAME_PROJECT: 'same project', ACTIONABLE_TYPE: 'a task-like issue type', CREATED_AFTER_OBSERVATION: 'created after the finding appeared', MARKER_PROPERTY: 'FirstTry marker', MARKER_LABEL: 'FirstTry label', MARKER_REMOTE_LINK: 'FirstTry link',
};
const STATE: Readonly<Record<string, string>> = {
  NO_LINK: 'No corrective task is linked yet.', TASK_OPEN: 'A linked task is open. The finding is not resolved until fresh evidence shows it.', TASK_NOT_VISIBLE: 'A linked task exists that you cannot see.', TASK_UNAVAILABLE: 'Jira could not be read just now. Nothing was concluded.',
  DONE_AWAITING_EVIDENCE: 'The linked task is marked Done. A Done ticket is not proof: the finding counts as resolved only after a fresh check shows it is gone.', CONFIRMED_RESOLVED: 'Fresh evidence shows the finding is gone.',
  DONE_BUT_STILL_PRESENT: 'The linked task is Done but the finding is still present. It should be reopened.', RECURRED: 'The finding came back after it was confirmed resolved.',
};
const NOTE: Readonly<Record<string, string>> = {
  SEARCH_INCOMPLETE: 'The search did not finish, so other tasks may exist. Nothing was linked on incomplete results.', STRONG_THRESHOLD_NOT_MET: 'One task looks likely but not certain, so a person must confirm it.',
  MULTIPLE_PLAUSIBLE_MATCHES: 'Several tasks could fit, so none was chosen for you.', ONLY_WEAK_MATCHES: 'Only weak matches were found, so none was chosen for you.', MULTIPLE_EXPLICIT_MARKERS: 'Several tasks name this finding, so none was chosen for you.',
  MARKER_EVIDENCE_HASH_MISMATCH: 'A task names this finding, but against different evidence, so it was not linked automatically. Check that it is the right one.',
  EXPLICIT_MARKER_CONFLICTS_WITH_CURRENT_LINK: 'Another task names this finding. Check which one is right.',
};
const signals = (codes: readonly string[]): string => { const t = codes.map((c) => SIGNAL[c]).filter((x): x is string => !!x); return t.length > 0 ? t.join(', ') : 'no detail'; };

export function buildRemediationDisplay(v: FindingTaskView): RemediationDisplay {
  const linked: RemediationRow[] = [];
  if (v.hiddenTaskMayExist) linked.push({ state: 'UNKNOWN', label: 'A corrective task may exist that you cannot see', detail: 'You do not have permission to view it in Jira, or it no longer exists. Nothing more is shown.' });
  else if (v.task) {
    const how = v.linkSource === 'AUTO_STRONG' ? `Linked automatically on a strong match (${signals(v.linkSignals)}). A person can reject it.` : v.linkSource === 'HUMAN_CONFIRMED' ? 'Linked after a person confirmed it.' : 'Linked because it carries a FirstTry marker.';
    linked.push({ state: v.task.statusCategory === 'DONE' ? 'ATTENTION' : 'OBSERVED', label: `${v.task.issueKey}: ${v.task.summary}`, detail: `Status: ${CATEGORY[v.task.statusCategory] ?? 'Unknown'}. ${how}` });
  }
  const progress: RemediationRow[] = [{ state: v.state === 'CONFIRMED_RESOLVED' ? 'OBSERVED' : v.state === 'NO_LINK' || v.state === 'TASK_UNAVAILABLE' ? 'UNKNOWN' : 'ATTENTION', label: 'Progress', detail: STATE[v.state] ?? 'Unknown state.' }];
  const suggestions: RemediationRow[] = v.candidates.map((c) => ({ state: 'ATTENTION' as const, label: `${c.issueKey}: ${c.summary}`, detail: `Status: ${CATEGORY[c.statusCategory] ?? 'Unknown'}. Looks like a ${CONFIDENCE[c.confidence] ?? 'possible match'} (${signals(c.reasons)}). Not linked: a person must confirm it.` }));
  const notes: RemediationRow[] = v.reasons.filter((r) => NOTE[r]).map((r) => ({ state: 'UNKNOWN' as const, label: 'Note', detail: NOTE[r] }));
  return {
    id: 'remediation', title: 'Corrective tasks for this finding',
    statement: 'FirstTry reads Jira as you and never creates, changes or links tickets there. Only tasks you can open in Jira are shown. A Done ticket is not proof of a fix.',
    sections: [{ heading: 'Linked task', rows: linked }, { heading: 'Progress', rows: progress }, { heading: 'Suggested tasks', rows: suggestions }, ...(notes.length > 0 ? [{ heading: 'Notes', rows: notes }] : [])],
  };
}
