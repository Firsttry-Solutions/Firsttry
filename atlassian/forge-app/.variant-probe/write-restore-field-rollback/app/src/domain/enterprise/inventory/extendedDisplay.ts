/** Render-only display models for the extended datasets and the change attribution (R77). Pure; same generic shape as the other reviews so the gadget holds no logic. */
import type { ReviewDisplay, ReviewRow, RowState } from './display';
import type { ExtendedCoverageDto } from './extendedDatasets';
import type { ChangeAttribution } from '../changeAttribution';

const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
export function extendedCoverageDisplay(d: ExtendedCoverageDto & { auditRecordSource?: string }): ReviewDisplay {
  return {
    id: 'extended', title: 'Extended configuration datasets', statement: d.flagEnabled ? d.statement : 'Reading the extended datasets is switched off. Nothing below is known about your site.',
    sections: [
      { heading: 'Datasets', rows: d.datasets.map((x) => row(x.state === 'COMPLETE' ? 'OBSERVED' : x.state === 'PARTIAL' ? 'ATTENTION' : x.state === 'NOT_PERMITTED' ? 'NOT_AVAILABLE' : 'UNKNOWN', `${x.label}: ${x.state}${x.readCount !== null ? ` (${x.readCount} read${x.unreadable > 0 ? `, ${x.unreadable} unreadable` : ''})` : ''}`, `${x.statement}${x.state === 'NOT_PERMITTED' ? ` Permission still needed: ${x.missingScopes.join(', ')}.` : ''}`)) },
      { heading: 'Change attribution source', rows: [row(d.auditRecordSource === 'ENABLED' ? 'OBSERVED' : 'UNKNOWN', `Jira audit records: ${d.auditRecordSource === 'ENABLED' ? 'enabled' : 'switched off'}`, 'See "Who changed configuration" for its coverage.')] },
    ],
  };
}
export function attributionDisplay(a: ChangeAttribution): ReviewDisplay {
  const rows: ReviewRow[] = [row(a.state === 'COMPLETE_WINDOW' ? 'OBSERVED' : a.state === 'PARTIAL' ? 'ATTENTION' : a.state === 'NOT_PERMITTED' ? 'NOT_AVAILABLE' : 'UNKNOWN', `Coverage: ${a.state}${a.reason ? ` (${a.reason})` : ''}`, `${a.statement}${a.window ? ` Window: ${a.window.fromUtc} to ${a.window.toUtc}.` : ''}`)];
  for (const c of a.categoriesSeen) rows.push(row('OBSERVED', `${c.category}: ${c.count} record(s)`, 'Counted in the coverage window.'));
  return {
    id: 'attribution', title: 'Who changed configuration', statement: a.notSeen.join(' '),
    sections: [{ heading: 'Coverage', rows }, { heading: `Recent changes (${a.entries.length} of ${a.eventsSeen})`, rows: a.entries.slice(0, 25).map((e) => row('OBSERVED', `${e.createdUtc.slice(0, 16).replace('T', ' ')} ${e.category}: ${e.summary}`, `By ${e.actor.kind === 'PSEUDONYM' ? 'person ' + e.actor.ref.slice(4, 10) + ' (coded label, not a name)' : 'an author that is not identified'}.`)) }],
  };
}
