/**
 * Server-built display models of the access intelligence views (R77). Render-only data for the existing generic review panel: every row has a state word, UNKNOWN / NOT_AVAILABLE are first-class, and nothing
 * here claims more than the stored evidence shows. Pure.
 */
import type { ReviewDisplay, ReviewRow, ReviewSection, RowState } from '../inventory/display';
import type { AccessCoverage, LayerState } from './accessCoverage';
import { INACTIVE_DEFINITION, UTILISATION_UNKNOWNS, reconcile, trendOf, type RunPoint } from './utilisation';

const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
const NA = (id: string, title: string, reason: string, statement = ''): ReviewDisplay => ({ id, title, statement, sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'Not available', `Reason: ${reason}.`)] }] });
const disclosure = (items: ReadonlyArray<{ layer: string; reason: string }>): ReviewSection => ({ heading: 'Not evaluated', rows: items.map((x) => row('UNKNOWN', x.layer, x.reason)) });
const WHO_UNKNOWN = 'Who made a change: UNKNOWN. The Jira audit log is not read, so no change is attributed to a person.';

export function accessMatrixDisplay(r: any): ReviewDisplay {
  const id = 'accessmatrix', title = 'Effective access (from stored collection)';
  if (r.status === 'NOT_AVAILABLE') return { ...NA(id, title, r.reason, 'Run a full collection first. Nothing is shown rather than an empty result that could be mistaken for no access.'), sections: [...NA(id, title, r.reason).sections, disclosure(r.notEvaluated)] };
  if (r.status === 'CURSOR_REFUSED') return NA(id, title, r.reason);
  const head: ReviewRow[] = [
    row('OBSERVED', `Collection ${r.evidence.runId}`, `Collected ${r.evidence.collectedAtUtc}. Projects evaluated ${r.coverage.projectsEvaluated}; NOT evaluated ${r.coverage.projectsNotEvaluated}${r.coverage.projectsNotEvaluated ? ` (${Object.entries(r.coverage.notEvaluatedByReason).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}. Status ${r.status}.`),
  ];
  if (r.projectState === 'NOT_EVALUATED_IN_THIS_RUN') head.push(row('UNKNOWN', `Project ${r.query.key} was not evaluated`, 'It is not in the evaluated list of this collection (hidden from the collecting administrator, or its permissions could not be read). This is NOT a statement that nobody has access.'));
  if (r.lens !== 'PROJECT') {
    head.push(row(r.matchedGroups.length ? 'OBSERVED' : 'UNKNOWN', `Groups matched in grants: ${r.matchedGroups.length ? r.matchedGroups.join(', ') : 'none'}`, r.unmatchedGroups.length ? `Not found in any evaluated grant: ${r.unmatchedGroups.join(', ')}. This is not proof the group has no access: grants outside the evaluated projects are not known.` : 'Every named group appears in at least one grant.'));
    head.push(row('UNKNOWN', 'Who is in these groups', 'Group membership is not stored. This view shows what the named groups can reach, not which people can reach it.'));
  }
  const rows = (r.rows as any[]).map((x) => row(x.applies === 'YES' ? 'OBSERVED' : 'UNKNOWN', `${x.projectKey}: ${x.permission === 'BROWSE_PROJECTS' ? 'Browse' : 'Administer'}`, `${x.path}.${x.applies === 'YES' ? '' : ' Whether this covers the person asked about is undetermined.'}`));
  return { id, title, statement: `${r.rowsTotal} grant path(s); showing ${r.rows.length}${r.nextCursor ? '; more pages available' : ''}. Not a certification and not a statement about what a person can open.`,
    sections: [{ heading: 'Coverage', rows: head }, { heading: `Grant paths (${r.rows.length} of ${r.rowsTotal})`, rows: rows.length ? rows : [row(r.status === 'NOT_EVALUATED' ? 'NOT_AVAILABLE' : 'UNKNOWN', 'No grant path found', 'An empty list is not an all-clear: see Coverage and Not evaluated.')] }, disclosure(r.notEvaluated)] };
}

export function accessAsOfDisplay(r: any): ReviewDisplay {
  const id = 'accessasof', title = `Project access on ${r.date} (from stored collections)`;
  const sideRows = (s: any, name: string): ReviewRow[] => !s ? [] : s.notEvaluated ? [row('UNKNOWN', `${name}: ${s.collectedAtUtc}`, 'The project was not evaluated in this collection.')] : [row('OBSERVED', `${name}: collection ${s.runId} at ${s.collectedAtUtc}`, `${s.rowsTotal} grant path(s). ${(s.rows as any[]).slice(0, 12).map((x) => x.path).join(' | ')}${s.rowsTotal > 12 ? ' | ...' : ''}`)];
  const state: RowState = r.certainty === 'NONE' ? 'UNKNOWN' : r.certainty === 'OBSERVED' ? 'OBSERVED' : 'ATTENTION';
  const sections: ReviewSection[] = [
    { heading: 'Answer', rows: [row(state, `${r.projectKey} on ${r.date}: ${r.verdict.replace(/_/g, ' ').toLowerCase()}`, r.statement)] },
    { heading: 'Observations used', rows: [...sideRows(r.sides.before, r.sides.after ? 'Before' : 'Observation'), ...sideRows(r.sides.after, 'After'), ...(r.basis.length === 0 ? [row('NOT_AVAILABLE', 'No observation', 'No retained collection could be used.')] : [])] },
    { heading: 'Retention and gaps', rows: [row('OBSERVED', `Retention default ${r.retention.defaultDays} days`, `Deep collections retained: ${r.retention.deepRunsRetained}; oldest ${r.retention.oldestRetainedDeepRunUtc ?? 'none'}. Gap before the date: ${r.gapBeforeDays === null ? 'n/a' : `${r.gapBeforeDays} day(s)`}; gap after: ${r.gapAfterDays === null ? 'n/a' : `${r.gapAfterDays} day(s)`}.`),
      ...(r.retention.historyTruncated || r.retention.unreadableRuns ? [row('ATTENTION', 'History incomplete', `${r.retention.unreadableRuns} collection(s) could not be read; older history may be incomplete.`)] : [])] },
  ];
  if (r.attribution) sections.push({ heading: 'Who changed it', rows: [row('UNKNOWN', 'Attribution: unknown (no audit source)', WHO_UNKNOWN)] });
  sections.push(disclosure(r.notEvaluated));
  return { id, title, statement: (r.limitations as string[]).slice(0, 2).join(' '), sections };
}

export function accessChangeDisplay(r: any): ReviewDisplay {
  const id = 'accesschange', title = 'Access configuration: before and after';
  const runs = (r.runs ?? []) as any[];
  if (r.status === 'NOT_AVAILABLE' || r.status === 'RUN_NOT_FOUND' || r.status === 'RANGE_INVALID' || r.status === 'NOT_COMPARABLE') return { ...NA(id, title, r.reason, 'Two retained deep collections of the same kind are needed.'), sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No comparison', `Reason: ${r.reason}.`)] }, { heading: 'Retained deep collections', rows: runs.map((x) => row('OBSERVED', x.runId, `${x.collectedAtUtc} (${x.context})`)) }] };
  const items = (r.items as any[]).map((x) => ({ x, st: (x.direction === 'WIDENED' ? 'ATTENTION' : 'OBSERVED') as RowState }));
  return { id, title, statement: `Between collections ${r.from.collectedAtUtc} and ${r.to.collectedAtUtc}. ${WHO_UNKNOWN}`,
    sections: [
      { heading: 'Summary', rows: [row('OBSERVED', `${r.itemsTotal} change(s)`, `Added ${r.summary.added}, removed ${r.summary.removed}, changed ${r.summary.changed}; widened ${r.summary.widened}, narrowed ${r.summary.narrowed}. The change happened at some moment between the two collection times.`)] },
      { heading: `Changes (${r.items.length} of ${r.itemsTotal})`, rows: items.length ? items.map(({ x, st }) => row(st, `${x.projectKey ?? x.projectId ?? 'site'}: ${x.change.toLowerCase()} ${x.entity.replace(/_/g, ' ').toLowerCase()}${x.permission ? ` (${x.permission === 'BROWSE_PROJECTS' ? 'browse' : 'administer'})` : ''}${x.subject ? ` ${x.subject}` : ''}`, `Direction: ${String(x.direction).toLowerCase()}. Who: unknown (no audit source).`)) : [row('OBSERVED', 'No change observed', 'The two collections hold identical access configuration for what the app can read.')] },
      ...(r.notices?.length ? [{ heading: 'Not comparable parts', rows: (r.notices as any[]).map((n) => row('UNKNOWN', `${n.category}: ${n.code}`, n.projectId ? `Project ${n.projectId}` : 'Site level')) }] : []),
    ] };
}

export function utilisationDisplay(v: { series: RunPoint[]; unreadableRuns: number; historyTruncated: boolean }): ReviewDisplay {
  const id = 'utilisation', title = 'Accounts and licence utilisation (counts only)';
  if (v.series.length === 0) return NA(id, title, 'NO_READABLE_COMMITTED_RUN', INACTIVE_DEFINITION);
  const last = v.series[v.series.length - 1], c = last.counts, rec = reconcile(c), tr = trendOf(v.series);
  const t = (k: 'atlassian' | 'customer' | 'app' | 'other') => `${k} ${c.byType[k]} (active ${c.activeByType[k]})`;
  return { id, title, statement: `${INACTIVE_DEFINITION} No savings figure is made.`,
    sections: [
      { heading: 'Latest collection', rows: [row(last.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', `Accounts ${c.total}: active ${c.active}, inactive ${c.inactive}`, `Collection ${last.runId} at ${last.collectedAtUtc}. Coverage ${last.state}${last.state === 'COMPLETE' ? '' : ': counts may be lower than the real number of accounts'}. By type: ${t('atlassian')}, ${t('customer')}, ${t('app')}, ${t('other')}.`),
        row(rec.ok ? 'OBSERVED' : 'ATTENTION', rec.ok ? 'Counts reconcile' : 'Counts do not reconcile', rec.lines.join('; ')),
        row('UNKNOWN', 'Accounts that look unused', 'Last-active data is not read: the inactive count is deactivated accounts, not unused accounts.')] },
      { heading: `Over retained collections (${v.series.length})`, rows: [...v.series.map((p) => row(p.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', p.collectedAtUtc, `total ${p.counts.total}, active ${p.counts.active}, inactive ${p.counts.inactive}; coverage ${p.state}`)), row(tr.inactiveChange === null ? 'UNKNOWN' : 'OBSERVED', tr.inactiveChange === null ? 'Change not stated' : `Inactive ${tr.inactiveChange >= 0 ? '+' : ''}${tr.inactiveChange}, total ${tr.totalChange! >= 0 ? '+' : ''}${tr.totalChange}`, tr.basis)] },
      { heading: 'Not available with the current scopes', rows: UTILISATION_UNKNOWNS.map((u) => row('UNKNOWN', u.datum, u.reason)) },
      ...(v.unreadableRuns || v.historyTruncated ? [{ heading: 'History', rows: [row('ATTENTION', 'Some collections could not be read', `${v.unreadableRuns} collection(s) skipped (expired or failed verification).`)] }] : []),
    ] };
}

const LAYER_ROW: Readonly<Record<LayerState, RowState>> = { EVALUATED: 'OBSERVED', PARTIAL: 'PARTIAL', NOT_COLLECTED: 'NOT_AVAILABLE', NOT_PERMITTED: 'NOT_PERMITTED', NOT_READ: 'UNKNOWN', UNREADABLE: 'UNKNOWN' };
const LAYER_WORD: Readonly<Record<LayerState, string>> = { EVALUATED: 'evaluated', PARTIAL: 'partly read', NOT_COLLECTED: 'not collected', NOT_PERMITTED: 'not permitted', NOT_READ: 'not read', UNREADABLE: 'unreadable' };

/** Coverage of effective access and the completeness of its history (XP07 / F03 / F06 / G17). Server-built; every layer carries its state word and none is ever worded as "no access". */
export function accessCoverageDisplay(r: AccessCoverage): ReviewDisplay {
  const id = 'accesscoverage', title = 'Effective-access coverage and history';
  if (r.status === 'NOT_AVAILABLE') return { id, title, statement: r.statement, sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'Not available', `Reason: ${r.reason}. Nothing is shown rather than an empty result that could be mistaken for no access.`)] }, { heading: 'Layers', rows: r.layers.map((l) => row(LAYER_ROW[l.state], `${l.label}: ${LAYER_WORD[l.state]}`, l.detail)) }] };
  const h = r.history;
  const overall = row(r.overall === 'COMPLETE' ? 'OBSERVED' : 'PARTIAL', `Overall: ${r.overall.toLowerCase()}`, r.overall === 'COMPLETE' ? 'Every layer was evaluated.' : `${r.layers.filter((l) => l.state !== 'EVALUATED').length} of ${r.layers.length} layers were not evaluated completely. Effective access is therefore NOT fully known: read each layer below.`);
  const newest = r.latest ? [row('OBSERVED', `Newest readable collection ${r.latest.runId.slice(0, 12)}`, `Collected ${r.latest.collectedAtUtc}. Projects evaluated ${r.latest.projectsEvaluated}; not evaluated ${r.latest.projectsNotEvaluated}.`)] : [row('UNKNOWN', 'No readable collection', 'The stored collections that hold the permission datasets could not be read.')];
  const hs: RowState = h.state === 'OBSERVED_SERIES' || h.state === 'SINGLE_OBSERVATION' ? 'OBSERVED' : h.state === 'NONE' ? 'NOT_AVAILABLE' : 'PARTIAL';
  const hist: ReviewRow[] = [row(hs, `History: ${h.state.replace(/_/g, ' ').toLowerCase()}`, `${h.runsRead} deep collection(s) read${h.oldestUtc ? `, ${h.oldestUtc} to ${h.newestUtc}` : ''}; retention default ${h.retentionDays} days.${h.unreadable ? ` ${h.unreadable} could not be read.` : ''}${h.truncated ? ' Older collections exist or could not be listed.' : ''}${h.nonDeepRuns ? ` ${h.nonDeepRuns} collection(s) without permission datasets are not part of this history.` : ''} ${h.statement}`)];
  for (const p of h.pairs) hist.push(p.comparability === 'COMPARABLE' ? row('OBSERVED', `Comparable: ${p.fromUtc} to ${p.toUtc}`, 'Both collections read every project\'s grants completely, so a before-and-after comparison is meaningful.') : row('PARTIAL', `Not comparable: ${p.fromUtc} to ${p.toUtc}`, `Reason: ${p.reasons.join(', ').replace(/_/g, ' ').toLowerCase()}. A comparison of these two would not show every change; it is not a statement that nothing changed.`));
  return { id, title, statement: r.statement, sections: [{ heading: 'Overall', rows: [overall, ...newest] }, { heading: `Layers (${r.layers.length})`, rows: r.layers.map((l) => row(LAYER_ROW[l.state], `${l.label}: ${LAYER_WORD[l.state]}`, l.detail)) }, { heading: 'History', rows: hist }] };
}
