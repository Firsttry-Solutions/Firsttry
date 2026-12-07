/**
 * Display models (R68 objective 4000): the server turns each review into ONE generic, render-only shape so the admin gadget contains no review logic. Every row carries a state word
 * (never colour alone), and UNKNOWN / NOT_AVAILABLE are first-class. Pure.
 */
export type RowState = 'OBSERVED' | 'ATTENTION' | 'UNKNOWN' | 'NOT_AVAILABLE';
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
      { heading: 'Groups', rows: [row('OBSERVED', `Seen in permission grants: ${h.groups.observedInGrants === null ? 'not evaluated' : h.groups.observedInGrants}`, h.groups.statement), row('UNKNOWN', 'Membership and use elsewhere', 'Not read.')] },
    ],
  };
}
export function snapshotDisplay(s: any): ReviewDisplay {
  const f = s.snapshot.fields, t = s.snapshot.trashedFields, c = s.candidates;
  return {
    id: 'inventory', title: `Field inventory, version ${s.seq}`, statement: c.statement,
    sections: [
      { heading: 'Coverage', rows: [row(f.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', `Fields: ${f.state}`, `${f.storedCount} stored of ${f.readCount} read${f.reason ? `. Reason: ${f.reason}` : ''}.`), row(t.state === 'COMPLETE' ? 'OBSERVED' : 'ATTENTION', `Trashed fields: ${t.state}`, `${t.readCount} read.`)] },
      { heading: `Possible duplicates (${c.duplicateNameCandidates.length})`, rows: cap(c.duplicateNameCandidates as any[], 25).map((d) => row('ATTENTION', `Same name and type: ${d.name}`, `Fields: ${d.fieldIds.join(', ')}. Redundancy is not established.`)) },
      { heading: `Observed on no screen (${c.noScreenCandidates.length})`, rows: cap(c.noScreenCandidates as any[], 25).map((x) => row('ATTENTION', `${x.name} (${x.id})`, `Use in automation, filters, apps and issues: UNKNOWN. Last used: ${x.lastUsedDate ?? x.lastUsed}.`)) },
      { heading: 'Not known', rows: [row('UNKNOWN', `Screen count not read for ${c.usageUnknown} field(s)`, 'They cannot be a candidate.')] },
    ],
  };
}
