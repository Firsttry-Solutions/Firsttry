/** Render-only display of the changes-since-review view (same generic shape as the other reviews). Every row carries a state word; UNKNOWN and NOT_AVAILABLE are first-class. Pure. */
import { withVisibility, type ReviewDisplay, type ReviewRow, type RowState } from '../inventory/display';
const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });

export function changesDisplay(v: any): ReviewDisplay { return withVisibility(changesDisplayBase(v), null); }
function changesDisplayBase(v: any): ReviewDisplay {
  const title = 'Changes since last review';
  if (v.status === 'NOT_AVAILABLE') return { id: 'changes', title, statement: '', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No comparison available', `Reason: ${v.reason}. No change is inferred.${v.note ? ' ' + v.note : ''}`)] }] };
  if (v.status === 'BASELINE_IS_NEWEST') return { id: 'changes', title, statement: '', sections: [{ heading: 'Status', rows: [row('UNKNOWN', 'Baseline is the most recent usable collection', v.statement)] }] };
  const label = v.basis === 'BASELINE' ? `since the designated baseline (version ${v.baseline.seq})` : 'between the two most recent usable collections (no baseline designated)';
  const head = row('OBSERVED', `${v.from.collectedAtUtc} to ${v.to.collectedAtUtc}`, `Changes ${label}. Observed between the two collection times only; ${v.attribution.note}`);
  if (v.status === 'NOT_COMPARABLE') return { id: 'changes', title, statement: v.attribution.note, sections: [{ heading: 'Comparison', rows: [head, row('UNKNOWN', 'Not comparable', `No change is inferred. ${v.noticesTotal} notice(s).`)] }, { heading: 'Not evaluated', rows: (v.notEvaluated as string[]).map((n) => row('UNKNOWN', n, '')) }] };
  const s = v.summary;
  const ack = v.acknowledgement.state === 'ACKNOWLEDGED' ? row('OBSERVED', `Acknowledged: ${v.acknowledgement.reasonCode}`, `${v.acknowledgement.acknowledgedAtUtc}${v.acknowledgement.note ? ` Note: ${v.acknowledgement.note}` : ''}`) : v.acknowledgement.state === 'EARLIER_SET_ACKNOWLEDGED_SET_CHANGED' ? row('ATTENTION', 'Changed again since the last acknowledgement', 'An earlier change set was acknowledged; this one is different and needs review.') : row('OBSERVED', 'Not acknowledged', '');
  return { id: 'changes', title, statement: v.emptyStatement ?? v.attribution.note, sections: [
    { heading: 'Comparison', rows: [head, row(s.truncated ? 'UNKNOWN' : 'OBSERVED', `Permission-relevant changes ${s.permissionRelevant}: widened ${s.widened}, narrowed ${s.narrowed}`, `Other changes not listed ${s.otherChangesNotListed}. Engine omitted ${s.engineOmittedItems}.`), ack] },
    { heading: `Changes (${v.items.length} shown from ${v.offset})`, rows: v.itemsHiddenAsAcknowledged ? [row('OBSERVED', 'Acknowledged', 'Hidden because this change set was acknowledged; it reappears if the configuration changes again.')] : (v.items as any[]).map((x) => row(x.direction === 'WIDENED' ? 'ATTENTION' : 'OBSERVED', `${x.change} ${x.entity} (${x.direction})`, `Project ${x.projectId ?? '-'}${x.permission ? `, ${x.permission}` : ''}${x.subject ? `, ${x.subject}` : ''}. Who: ${x.attribution}.`)) },
    { heading: 'Not evaluated', rows: (v.notEvaluated as string[]).map((n) => row('UNKNOWN', n, '')) },
  ] };
}
