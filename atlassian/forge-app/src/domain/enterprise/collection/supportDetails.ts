/**
 * Support details (R68, pain point P12): one plain-text block an administrator can attach to a support request, built only from facts the server already holds (checklist, switches, running and last
 * collections, how many saved versions exist). It contains no Jira content, no names, no account identifiers and no JQL. Pure.
 */
import type { Preflight } from './preflight';
import { displayToText, reasonText, type ReviewDisplay, type ReviewRow } from '../inventory/display';

export interface SupportInput {
  readonly generatedAtUtc: string; readonly preflight: Preflight;
  readonly flags: { readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean; readonly maxPointsPerHour: number | null };
  readonly jobs: ReadonlyArray<{ readonly state: string; readonly terminalReason: string | null; readonly collectionKind: string; readonly guidanceTitle: string; readonly unfinished: readonly string[] }>;
  readonly lastCommittedRunId: string | null; readonly snapshotCount: number;
  /** Newer committed runs that were passed over to find the readable one named above (run id and reason code only). */
  readonly newerRunsSkipped?: ReadonlyArray<{ readonly runId: string; readonly reason: string }>;
}
export const SUPPORT_STATEMENT = 'Attach this text to your support request. It holds settings and statuses only: no Jira content, names or account identifiers.';
const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
export function buildSupportDetails(i: SupportInput): { display: ReviewDisplay; text: string } {
  const display: ReviewDisplay = { id: 'support', title: 'Support details', statement: SUPPORT_STATEMENT, sections: [
    { heading: 'Checklist', rows: i.preflight.checks.map((c) => row(c.state === 'READY' ? 'OBSERVED' : c.state === 'ACTION_REQUIRED' ? 'ATTENTION' : 'UNKNOWN', c.title, c.nextStep ? `${c.detail} Next: ${c.nextStep}` : c.detail)) },
    { heading: 'Settings', rows: [row('OBSERVED', `Collection ${i.flags.collectionEnabled ? 'on' : 'off'}, scheduled collection ${i.flags.scheduleEnabled ? 'on' : 'off'}`, `Hourly request budget: ${i.flags.maxPointsPerHour === null ? 'default' : i.flags.maxPointsPerHour}.`)] },
    { heading: `Collections running (${i.jobs.length})`, rows: i.jobs.length > 0 ? i.jobs.map((j) => row('OBSERVED', `${j.collectionKind} collection: ${j.state}`, `${j.guidanceTitle}.${j.terminalReason ? ` Reason: ${j.terminalReason}.` : ''}${j.unfinished.length > 0 ? ` Not finished: ${j.unfinished.join(', ')}.` : ''}`)) : [row('OBSERVED', 'None running', 'No collection is running now.')] },
    { heading: 'Saved results', rows: [row(i.lastCommittedRunId ? ((i.newerRunsSkipped ?? []).length > 0 ? 'ATTENTION' : 'OBSERVED') : 'UNKNOWN', i.lastCommittedRunId ? `${(i.newerRunsSkipped ?? []).length > 0 ? 'Older saved collection shown' : 'Latest saved collection'}: ${i.lastCommittedRunId}` : 'No saved collection yet', `${i.snapshotCount} saved inventory version(s). Generated ${i.generatedAtUtc}.${(i.newerRunsSkipped ?? []).length > 0 ? ` More recent saved collection(s) NOT used: ${(i.newerRunsSkipped ?? []).slice(0, 5).map((x) => `${x.runId.slice(0, 12)} (${reasonText(x.reason)})`).join('; ')}.` : ''}`)] },
  ] };
  return { display, text: displayToText(display) };
}
