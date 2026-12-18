/**
 * Display models (R68 objective 4000): the server turns each review into ONE generic, render-only shape so the admin gadget contains no review logic. Every row carries a state word
 * (never colour alone), and UNKNOWN / NOT_AVAILABLE are first-class. Pure.
 */
export type RowState = 'OBSERVED' | 'ATTENTION' | 'UNKNOWN' | 'NOT_AVAILABLE' | 'PARTIAL' | 'NOT_PERMITTED';   // PARTIAL / NOT_PERMITTED: the explicit states the gadget's stateExplain vocabulary renders (R77 CX)
export interface ReviewRow { readonly state: RowState; readonly label: string; readonly detail: string }
export interface ReviewSection { readonly heading: string; readonly rows: readonly ReviewRow[] }
export interface ReviewDisplay { readonly id: string; readonly title: string; readonly statement: string; readonly sections: readonly ReviewSection[] }
const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
const cap = <T,>(a: readonly T[], n: number): T[] => a.slice(0, n);

export function accessDisplay(r: any): ReviewDisplay {
  if (r.status === 'NOT_AVAILABLE') return { id: 'access', title: 'Effective access review', statement: (r.limitations ?? []).join(' '), sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No deep evidence', `Reason: ${r.reason}. Run a full collection first.`)] }] };
  return {
    id: 'access', title: 'Effective access review', statement: (r.limitations ?? []).slice(0, 3).join(' '),
    sections: [
      { heading: 'Coverage', rows: [row('OBSERVED', `Projects evaluated: ${r.coverage.projectsEvaluated}`, `Not evaluated: ${r.coverage.projectsNotEvaluated}. Status: ${r.status}.`), row('OBSERVED', 'Evidence', `Run ${r.evidence.runId}. ${r.evidence.export}`)] },
      { heading: `Findings (${r.summary.findingsShown} of ${r.summary.findingsTotal})`, rows: cap(r.findings as any[], 25).map((f) => row('ATTENTION', `${f.severity}: ${f.title}`, `${f.detected} Projects: ${f.projectCount}.`)) },
    ],
  };
}
export function hygieneDisplay(h: any): ReviewDisplay {
  if (h.status === 'NOT_AVAILABLE') return { id: 'hygiene', title: 'Group and account hygiene', statement: '', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No committed collection', `Reason: ${h.reason}.`)] }] };
  return {
    id: 'hygiene', title: 'Group and account hygiene', statement: h.accounts.statement,
    sections: [
      { heading: 'Accounts', rows: [row('OBSERVED', `Total ${h.accounts.total}: active ${h.accounts.active}, inactive ${h.accounts.inactive}`, `Coverage: ${h.accounts.state}. By type: ${Object.entries(h.accounts.byType).map(([k, v]) => `${k} ${v}`).join(', ')}.`), row('UNKNOWN', 'Last activity', 'Not read; an active account may be unused.')] },
      { heading: 'What user and licence data is available with the current scopes', rows: ACCOUNT_DATA_SOURCES.map((x) => row(x.state === 'AVAILABLE' ? 'OBSERVED' : 'UNKNOWN', `${x.datum}: ${x.state === 'AVAILABLE' ? 'read' : x.state === 'NOT_COLLECTED' ? 'not collected' : 'unknown'}`, x.note)) },
      { heading: 'Groups', rows: [row('OBSERVED', `Seen in permission grants: ${h.groups.observedInGrants === null ? 'not evaluated' : h.groups.observedInGrants}`, h.groups.statement), row('UNKNOWN', 'Membership and use elsewhere', 'Not read.')] },
    ],
  };
}
export function snapshotDisplay(s: any): ReviewDisplay {
  const f = s.snapshot.fields, t = s.snapshot.trashedFields, c = s.candidates;
  if (c === null) return { id: 'inventory', title: `Field inventory, version ${s.seq}`, statement: '', sections: [{ heading: 'Lists', rows: [row('NOT_AVAILABLE', 'Field lists not available', `State: ${s.listsState}. The stored lists expire with raw evidence (90 days) or failed verification; the version record and its hashes remain.`)] }] };
  return {
    id: 'inventory', title: `Field inventory, version ${s.seq}`, statement: c.statement,
    sections: [
      { heading: 'Coverage', rows: [row(f.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', `Fields: ${f.state}`, `${f.readCount} read${f.reason ? `. Reason: ${f.reason}` : ''}.`), row(t.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', `Trashed fields: ${t.state}`, `${t.readCount} read.`)] },
      { heading: `Possible duplicates (${c.duplicateNameCandidates.length})`, rows: cap(c.duplicateNameCandidates as any[], 25).map((d) => row('ATTENTION', `Same name and type: ${d.name}`, `Fields: ${d.fieldIds.join(', ')}. Redundancy is not established.`)) },
      { heading: `Observed on no screen (${c.noScreenCandidates.length})`, rows: cap(c.noScreenCandidates as any[], 25).map((x) => row('ATTENTION', `${x.name} (${x.id})`, `Use in automation, filters, apps and issues: UNKNOWN. Last used: ${x.lastUsedDate ?? x.lastUsed}.`)) },
      { heading: 'Not known', rows: [row('UNKNOWN', `Screen count not read for ${c.usageUnknown} field(s)`, 'They cannot be a candidate.')] },
      ...catalogSections(s),
      ...(s.change ? [changeSection(s.change)] : []),
    ],
  };
}

export function dependencyDisplay(d: any): ReviewDisplay {
  if (d.status === 'NOT_AVAILABLE') return { id: 'dependencies', title: 'Dependencies', statement: '', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No deep evidence', `Reason: ${d.reason}. Run a full collection first.`)] }] };
  if (d.impact) return { id: 'dependencies', title: `Impact of ${d.impact.kind.toLowerCase()} ${d.impact.name}`, statement: d.impact.statement, sections: [{ heading: `Projects affected (${d.impact.projectCount})`, rows: d.impact.found ? [row('OBSERVED', `${d.impact.projectCount} project(s)`, d.impact.projectKeys.join(', ') + (d.impact.truncated ? ' (list cut)' : ''))] : [row('UNKNOWN', 'Not seen in the collected permissions', 'It may still exist or be used elsewhere.')] }] };
  const sec = (heading: string, rs: readonly any[]): ReviewSection => ({ heading, rows: cap(rs, 15).map((r) => row('OBSERVED', `${r.name}: ${r.projectCount} project(s)`, `e.g. ${r.sampleProjectKeys.join(', ')}`)) });
  return { id: 'dependencies', title: 'Dependencies (permissions only)', statement: d.view.statement, sections: [sec(`Permission schemes (${d.view.totals.schemes})`, d.view.schemes), sec(`Groups granted (${d.view.totals.groups})`, d.view.groups), sec(`Project roles (${d.view.totals.roles})`, d.view.roles),
    ...(d.schemeUse ? [{ heading: 'Permission schemes with no project', rows: [d.schemeUse.notAssignedCandidates === null
      ? row('UNKNOWN', `${d.schemeUse.read} scheme(s) read, ${d.schemeUse.assignedToEvaluatedProjects} used by a project we could read`, `${d.schemeUse.projectsNotEvaluated} project(s) could not be read, so a scheme that looks unused may be used by one of them.`)
      : row(d.schemeUse.notAssignedCandidates > 0 ? 'ATTENTION' : 'OBSERVED', `${d.schemeUse.notAssignedCandidates} scheme(s) not used by any project we read`, `${d.schemeUse.read} read, ${d.schemeUse.assignedToEvaluatedProjects} in use. A lead only: check each in Jira before removing anything. Names are not listed here.`)] }] : [])] };
}
export function driftDisplay(d: any): ReviewDisplay {
  const sched: ReviewSection = { heading: `Scheduled comparisons (${d.scheduled?.total ?? 0})`, rows: d.scheduled && d.scheduled.records.length > 0
    ? cap(d.scheduled.records as any[], 5).map((x) => row(x.status === 'COMPARED' ? 'OBSERVED' : 'UNKNOWN', `${x.status} at ${x.createdAtUtc}`, `Run ${x.runId} against ${x.previousRunId}. ${x.status === 'NOT_COMPARABLE' ? 'No change is inferred.' : ''}`))
    : [row('NOT_AVAILABLE', 'No scheduled comparison recorded', 'Switch scheduled collection on in the collection settings; it is opt-in.')] };
  const note: ReviewSection = { heading: 'Scope of scheduled monitoring', rows: [row('UNKNOWN', 'Permission grants are not monitored on a schedule', d.scheduled?.note ?? '')] };
  if (d.status === 'NOT_AVAILABLE') return { id: 'drift', title: 'Change between collections', statement: '', sections: [{ heading: 'On-demand comparison', rows: [row('NOT_AVAILABLE', 'Not enough evidence', `Reason: ${d.reason}. Two full collections of the same kind are needed.`)] }, sched, note] };
  if (d.status === 'NOT_COMPARABLE') return { id: 'drift', title: 'Change between collections', statement: (d.limitations ?? []).join(' '), sections: [{ heading: 'On-demand comparison', rows: [row('UNKNOWN', 'Not comparable', `No change is inferred. ${d.notices.map((n: any) => n.code).join(', ')}`)] }, sched, note] };
  return { id: 'drift', title: 'Change between collections', statement: (d.limitations ?? []).join(' '), sections: [
    { heading: 'On-demand comparison', rows: [row('OBSERVED', `Added ${d.summary.added}, removed ${d.summary.removed}, changed ${d.summary.changed}`, `Widened ${d.summary.widened}, narrowed ${d.summary.narrowed}. From ${d.from.collectedAtUtc} to ${d.to.collectedAtUtc}.`)] },
    { heading: `Changes (${d.itemsShown} of ${d.itemsTotal})`, rows: cap(d.items as any[], 25).map((x) => row(x.direction === 'WIDENED' ? 'ATTENTION' : 'OBSERVED', `${x.change} ${x.entity}`, `Project ${x.projectId ?? '-'}${x.permission ? `, ${x.permission}` : ''}${x.subject ? `, ${x.subject}` : ''}`)) },
    sched, note,
  ] };
}
export function healthDisplay(h: any): ReviewDisplay {
  return { id: 'health', title: 'Configuration health work queue', statement: h.statement, sections: [
    { heading: `Work queue (${h.items.length} of ${h.itemsTotal})`, rows: h.items.map((i: any) => row(i.basis === 'UNKNOWN' ? 'UNKNOWN' : i.priority === 'P1' ? 'ATTENTION' : 'OBSERVED', `${i.priority} ${i.title}`, `${i.why} Next: ${i.nextStep}`)) },
    { heading: 'Financial candidates', rows: [row(h.financial.inactiveAccountsObserved === null ? 'UNKNOWN' : 'OBSERVED', `Inactive accounts (state): ${h.financial.inactiveAccountsObserved ?? 'not available'}`, 'Candidates for a licence review only.'), row('UNKNOWN', 'Estimated savings', h.financial.reason)] },
    { heading: 'How this queue is ordered', rows: [row('OBSERVED', 'Ordering basis', h.orderingBasis ?? 'Fixed rule, no score.')] },
  ] };
}

function changeSection(d: any): ReviewSection {
  if (d.fields.status !== 'COMPARED') return { heading: `Change since version ${d.fromSeq}`, rows: [row('UNKNOWN', 'Not comparable', `${d.fields.reason}. No change is inferred. ${d.statement}`)] };
  const f = d.fields;
  return { heading: `Change since version ${d.fromSeq}`, rows: [
    row('OBSERVED', `Fields added ${f.added.length}, removed ${f.removed.length}, changed ${f.changed.length}`, d.statement),
    ...cap(f.added as any[], 10).map((x) => row('OBSERVED', `Added: ${x.name} (${x.id})`, 'Who added it is not known.')),
    ...cap(f.removed as any[], 10).map((x) => row('ATTENTION', `Removed: ${x.name} (${x.id})`, 'Who removed it is not known.')),
    ...cap(f.changed as any[], 10).map((x) => row('OBSERVED', `Changed: ${x.id}`, x.changes.join(', '))),
    ...([['Groups', d.groupCatalogue], ['Issue types', d.issueTypes], ['Permission schemes', d.schemes]] as Array<[string, any]>).flatMap(([label, x]) => (x && x.status === 'COMPARED'
      ? [row('OBSERVED', `${label}: added ${x.added.length}, removed ${x.removed.length}, changed ${x.changed.length}`, 'Who changed them is not known.'), ...cap(x.changed as any[], 5).map((c) => row('OBSERVED', `${label} changed: ${c.id}`, c.changes.join(', ')))]
      : [row('UNKNOWN', `${label}: not comparable`, String(x?.reason ?? 'Not in one of the versions.'))])),
  ] };
}

import { ACCOUNT_DATA_SOURCES, UNAVAILABLE_SOURCES } from './inventory';
function catalogSections(s: any): ReviewSection[] {
  const c = s.snapshot.catalogs; const cc = s.catalogCandidates;
  const out: ReviewSection[] = [];
  if (!c) return [{ heading: 'Groups, issue types and schemes', rows: [row('UNKNOWN', 'Not in this version', 'Take a new snapshot to include them.')] }];
  const st = (x: any) => (x.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION') as RowState;
  out.push({ heading: 'Catalogue coverage', rows: [
    row(st(c.groupCatalogue), `Groups: ${c.groupCatalogue.state}`, `${c.groupCatalogue.readCount} read${c.groupCatalogue.reason ? `. Reason: ${c.groupCatalogue.reason}` : ''}. Membership: UNKNOWN.`),
    row(st(c.issueTypes), `Issue types: ${c.issueTypes.state}`, `${c.issueTypes.readCount} read${c.issueTypes.reason ? `. Reason: ${c.issueTypes.reason}` : ''}.`),
    row(st(c.schemes), `Permission schemes: ${c.schemes.state}`, `${c.schemes.items.length} seen in the newest full collection${c.schemes.reason ? `. Reason: ${c.schemes.reason}` : ''}.`) ] });
  if (cc) {
    out.push({ heading: `Groups not seen in permission grants (${cc.groupsNotInGrants === null ? 'not available' : cc.groupsNotInGrants.length})`, rows: cc.groupsNotInGrants === null ? [row('UNKNOWN', 'Cannot be listed', 'Needs the group catalogue and an evaluated full collection.')] : cap(cc.groupsNotInGrants as any[], 25).map((g) => row('ATTENTION', g.name, 'Membership and use elsewhere: UNKNOWN. Not a finding.')) });
    out.push({ heading: `Issue types sharing a name (${cc.duplicateIssueTypes.length})`, rows: cap(cc.duplicateIssueTypes as any[], 25).map((d) => row('ATTENTION', d.name, `Types: ${d.ids.join(', ')}. May be intended.`)) });
  }
  out.push({ heading: 'Not readable with the current scopes', rows: UNAVAILABLE_SOURCES.map((u) => row('UNKNOWN', u.dataset, `Missing source: ${u.missing}.`)) });
  return out;
}

import type { CompareResult } from './transfer';
export function compareDisplay(c: CompareResult, meta: { sourceSeq: number; targetSeq: number }): ReviewDisplay {
  return { id: 'migration', title: 'Readiness comparison with an exported inventory', statement: c.statement, sections: [
    { heading: `Compared: exported version ${meta.sourceSeq} against this site's version ${meta.targetSeq}`, rows: c.sections.map((s) => (s.state === 'COMPARED'
      ? row('OBSERVED', `${s.dataset}: ${s.sourceCount} in the file, ${s.targetCount} here`, `Names on both sides (candidates to map, not equivalent): ${s.nameCandidates.length}. Only in the file: ${s.onlyInSourceNames}. Only here: ${s.onlyInTargetNames}.`)
      : row('UNKNOWN', `${s.dataset}: not comparable`, `${s.reason}. No statement is made.`))) },
    { heading: 'Name candidates (first 25 of each dataset)', rows: c.sections.flatMap((s) => cap(s.nameCandidates as any[], 25).map((n) => row('ATTENTION', `${s.dataset}: ${n.name}`, `File ids ${n.sourceIds.join(', ')}; here ${n.targetIds.join(', ')}. Not matched: ids are per site.`))) },
    { heading: 'Not compared (not readable with the current scopes)', rows: c.unknown.map((u) => row('UNKNOWN', u.dataset, `Missing source: ${u.missing}.`)) },
  ] };
}
export function verifyDisplay(v: { ok: boolean; code?: string; detail?: string | null; matchesStoredVersion?: number | null; recordContentHash?: string }): ReviewDisplay {
  return { id: 'verify', title: 'Inventory file check', statement: 'The check re-derives the record hash, the list hashes and the file hash. It proves the file is intact and equals a version stored here; it does not make the file a backup and the app cannot restore it.',
    sections: [{ heading: 'Result', rows: v.ok
      ? [row('OBSERVED', 'The file is intact', `Record ${String(v.recordContentHash).slice(0, 16)}... ${v.matchesStoredVersion ? `equals stored version ${v.matchesStoredVersion}.` : 'does not equal a version stored on this site (for example it came from another site or the version expired).'}`)]
      : [row('ATTENTION', 'The file failed the check', `Reason: ${v.code}${v.detail ? ` (${v.detail})` : ''}. Do not rely on it.`)] }] };
}

/** D09: the wider sections as rows. The evidence state word leads every label; INFERRED is never shown as OBSERVED. */
const WIDE_ROW_STATE: Readonly<Record<string, RowState>> = Object.freeze({ OBSERVED: 'OBSERVED', INFERRED: 'UNKNOWN', INCOMPLETE: 'PARTIAL', UNAVAILABLE: 'NOT_AVAILABLE', UNSUPPORTED: 'NOT_AVAILABLE' });
export function wideSection(wide: ReadonlyArray<{ id: string; state: string; summary: string; reasons: readonly string[] }>): ReviewSection {
  return { heading: 'Wider view: what each kind of change is based on', rows: wide.map((w) => row(WIDE_ROW_STATE[w.state] ?? 'UNKNOWN', `${w.state}: ${w.id.toLowerCase().replace(/_/g, ' ')}`, `${w.summary}${w.reasons.length ? ` (${w.reasons.slice(0, 3).join('; ')})` : ''}`)) };
}
export function snapshotChangeDisplay(d: any, m: { fromSeq: number; toSeq: number; fromAtUtc: string; toAtUtc: string }, wide?: ReadonlyArray<{ id: string; state: string; summary: string; reasons: readonly string[] }>): ReviewDisplay {
  const sec2 = changeSection({ ...d, fromSeq: m.fromSeq });
  const acc = d.accounts.status === 'COMPARED' ? row('OBSERVED', `Accounts: total ${d.accounts.delta.total}, active ${d.accounts.delta.active}, inactive ${d.accounts.delta.inactive} (change)`, 'Counts only; which accounts changed is not stored.') : row('UNKNOWN', 'Accounts: not comparable', String(d.accounts.reason));
  return { id: 'change', title: `Before and after: version ${m.fromSeq} to ${m.toSeq}`, statement: d.statement, sections: [{ heading: `${m.fromAtUtc} to ${m.toAtUtc}`, rows: [acc] }, sec2, ...(wide ? [wideSection(wide)] : [])] };
}

import type { ChangePlan, LicenceView } from './changePlan';
export function planDisplay(p: ChangePlan): ReviewDisplay {
  return { id: 'plan', title: `Change plan (dry run): ${p.request.action.toLowerCase()} ${p.request.kind.toLowerCase()} ${p.request.name}`, statement: p.statement, sections: [
    { heading: `Status: ${p.status}${p.reason ? ` (${p.reason})` : ''}`, rows: [row('OBSERVED', 'Execution: none', 'No change is made by this plan, and FirstTry has no write permission.')] },
    { heading: 'Affected according to the collected evidence', rows: p.affected.length > 0 ? p.affected.map((x) => row('OBSERVED', x.label, x.detail)) : [row('UNKNOWN', 'Nothing could be listed', 'See the unknowns below.')] },
    { heading: 'Not known', rows: p.unknown.map((x) => row('UNKNOWN', x.label, x.detail)) },
    { heading: 'Before you start', rows: p.beforeYouStart.map((x) => row('ATTENTION', x, 'Done by you.')) },
    { heading: 'Reversibility', rows: [row('UNKNOWN', 'Undo is not provided or verified', p.reversibility)] },
    { heading: 'Suggested order (for you to do in Jira)', rows: p.steps.map((x, k) => row('OBSERVED', `${k + 1}. ${x}`, '')) },
  ] };
}
export function licenceDisplay(v: LicenceView | { status: 'NOT_AVAILABLE'; reason: string }): ReviewDisplay {
  if (v.status !== 'OK') return { id: 'licence', title: 'Licence review candidates', statement: '', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No committed collection', `Reason: ${v.reason}.`)] }] };
  return { id: 'licence', title: 'Licence review candidates', statement: v.statement, sections: [
    { heading: 'Accounts by state (observed)', rows: [row('OBSERVED', `Total ${v.totals.accounts}: active ${v.totals.active}, inactive state ${v.totals.inactive}`, 'Counts only; accounts are not listed.'), ...v.byType.map((t) => row('OBSERVED', `Type ${t.type}: ${t.total}`, 'Account type as Jira reports it.'))] },
    { heading: 'Candidates', rows: [v.totals.inactive > 0 ? row('ATTENTION', `${v.totals.inactive} account(s) in the inactive state`, 'A place to start a licence review in Jira user management. Not a finding and not proof of non-use.') : row('OBSERVED', 'No account in the inactive state', 'This does not show that all active accounts are in use.')] },
    { heading: 'Not known', rows: v.unknown.map((x) => row('UNKNOWN', x.label, x.detail)) },
  ] };
}

import { SHARING_NEXT, SHARING_STATEMENT, type SharingSection } from './sharing';
const sharingSection = (s: SharingSection, noun: string): ReviewSection[] => {
  const state: RowState = s.state === 'COMPLETE' ? 'OBSERVED' : s.state === 'NOT_READ' ? 'NOT_AVAILABLE' : 'UNKNOWN';
  const sc = s.byScope;
  return [
    { heading: `${noun} seen by this administrator`, rows: [
      row(state, `${s.read} read${s.totalReported === null ? '' : ` of ${s.totalReported} reported`}. Read status: ${s.state}`, s.reason ? `Stopped because: ${s.reason}. The rest were not read.` : s.unreadable > 0 ? `${s.unreadable} could not be understood and are not counted.` : 'The list ended normally. Items this administrator cannot see are still not included.'),
      row('OBSERVED', `Private ${sc.PRIVATE}, everyone ${sc.ALL_USERS}, group ${sc.GROUP}, project ${sc.PROJECT}, project role ${sc.PROJECT_ROLE}, person ${sc.USER}`, 'An item shared in more than one way is counted in each.'),
    ] },
    ...(s.sharedWithAllUsers.length > 0 ? [{ heading: `${noun} shared with all users (${s.sharedWithAllUsers.length} shown)`, rows: s.sharedWithAllUsers.map((x) => row('ATTENTION', `${x.name} (${x.id})`, 'Anyone with access to the site can open it. Check that this is intended.')) }] : []),
    ...(s.ownerNotActive.length > 0 ? [{ heading: `${noun} whose owner account is not active (${s.ownerNotActive.length} shown)`, rows: s.ownerNotActive.map((x) => row('ATTENTION', `${x.name} (${x.id})`, 'Nobody may maintain it. A lead only.')) }] : []),
    { heading: `${noun}: what duplicate detection does not check`, rows: [row('UNKNOWN', 'Same query (JQL) or same content', 'Not checked: the query text is not stored, so two items with different names but the same query are not found, and two with the same name may differ.'), row('UNKNOWN', 'Which group an item is shared with', 'Not stored: only the kind of sharing is kept (group, project, role), so a group cannot be traced to its filters and dashboards here.')] },
    ...(s.duplicateNames.length > 0 ? [{ heading: `${noun} sharing a name (${s.duplicateNames.length} shown)`, rows: s.duplicateNames.map((d) => row('ATTENTION', d.name, `Ids: ${d.ids.join(', ')}. Same name only; they may differ.`)) }] : []),
  ];
};
export function sharingDisplay(v: { filters: SharingSection; dashboards: SharingSection }): ReviewDisplay {
  return { id: 'sharing', title: 'Filters and dashboards', statement: SHARING_STATEMENT, sections: [
    ...sharingSection(v.filters, 'Filters'), ...sharingSection(v.dashboards, 'Dashboards'),
    { heading: 'Not read', rows: [row('UNKNOWN', 'Use, last run, subscriptions, JQL, owners', 'Not read, so nothing is called unused.'), row('OBSERVED', 'Next step', SHARING_NEXT)] },
  ] };
}
export function projectReviewDisplay(v: any): ReviewDisplay {
  const title = 'Project configuration review';
  if (v.status === 'NOT_AVAILABLE') return { id: 'project', title, statement: '', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'No deep evidence', `Reason: ${v.reason}. Run a full collection as an administrator first.`)] }] };
  if (v.status === 'PROJECT_NOT_EVALUATED') return { id: 'project', title, statement: '', sections: [{ heading: `Project ${v.key}`, rows: [row('UNKNOWN', 'Not in the newest deep collection', `${v.projectsEvaluated} projects were evaluated and ${v.projectsNotEvaluated} could not be. This project is either missing, not visible to the collection, or not evaluated. No access is implied either way.`)] }] };
  const acc = (a: any, what: string) => row('OBSERVED', `${what}: ${a.anyone ? 'anyone (no login), ' : ''}${a.anyLoggedIn ? 'any signed-in user, ' : ''}${a.groups.length} group grants, ${a.roles.length} roles, ${a.directUserGrants} direct people`, a.groups.length > 0 ? `Groups: ${a.groups.slice(0, 10).map((g: any) => g.name).join(', ')}.` : 'No group grants observed.');
  return { id: 'project', title, statement: 'Seen in the newest saved full collection only. Anything not listed was not read.', sections: [
    { heading: `${v.project.name} (${v.project.key})`, rows: [row('OBSERVED', `Permission scheme: ${v.project.schemeName}`, `Project style: ${v.project.style}.`), acc(v.browse, 'Who can browse'), acc(v.administer, 'Who can administer')] },
    { heading: 'Findings for this project', rows: v.findings.length > 0 ? v.findings.map((f: any) => row('ATTENTION', `${f.severity}: ${f.title}`, `${f.detected} ${f.investigate}`)) : [row('OBSERVED', 'No finding raised for this project', 'The checks that ran found nothing. It is not an assurance about checks that did not run.')] },
    { heading: 'Not read for this project', rows: [row('UNKNOWN', 'Workflow, screens, fields, notification and issue security schemes', 'Not collected in this build.'), row('UNKNOWN', 'Group membership', 'Not read, so who is in a granted group is not known.'), row('OBSERVED', 'Evidence', `Run ${v.evidence.runId}, collected ${v.evidence.collectedAtUtc}.`)] },
  ] };
}

/** Plain text of any review display, for pasting into a ticket or a document. State words are kept so nothing is read as certain that is not. */
export function displayToText(d: ReviewDisplay): string {
  return [d.title, '', d.statement, ...d.sections.flatMap((s) => ['', s.heading, ...s.rows.map((r) => `- [${r.state}] ${r.label}. ${r.detail}`)])].filter((l, i, a) => !(l === '' && (i === 0 || a[i - 1] === ''))).join('\n');
}

/** R77 A14 (C10): the same visibility disclosure on every review that reads project evidence. FirstTry reads only the projects the collecting administrator can list: a project that cannot be listed is not counted anywhere, so the count of hidden projects is UNKNOWN, never zero. `notEvaluated` is the number of LISTED projects whose permission data could not be read (null = not applicable to this view). */
export const VISIBILITY_DISCLOSURE_LABEL = 'Projects you cannot see are not covered';
export const VISIBILITY_DISCLOSURE_DETAIL = 'This review covers the projects the collecting administrator can list. Projects hidden from that administrator are not listed, so their number is UNKNOWN (not zero) and they are not part of any statement here.';
export function withVisibility(d: ReviewDisplay, notEvaluated: number | null): ReviewDisplay {
  const rows: ReviewRow[] = [row('UNKNOWN', VISIBILITY_DISCLOSURE_LABEL, VISIBILITY_DISCLOSURE_DETAIL)];
  if (notEvaluated !== null) rows.unshift(row(notEvaluated > 0 ? 'ATTENTION' : 'OBSERVED', `Listed projects not evaluated: ${notEvaluated}`, notEvaluated > 0 ? 'Their permission data could not be read in the run; they are named by reason in the coverage section.' : 'Every listed project was evaluated.'));
  return { ...d, sections: [...d.sections, { heading: 'Coverage of projects', rows }] };
}
