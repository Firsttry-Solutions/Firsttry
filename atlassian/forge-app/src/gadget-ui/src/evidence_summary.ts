/**
 * Customer-facing evidence summary (first thing shown once evidence exists). DOM only; all values come from the backend response.
 * Answers: has evidence been collected, is it current, what was evaluated, what needs attention, what is unverified, can I download a pack.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatUtc(iso: string | null | undefined): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'unknown';
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

function el(tag: string, css: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.style.cssText = css;
  if (text !== undefined) e.textContent = text;
  return e;
}

const STATUS_LABEL: Record<string, string> = {
  EVALUATED: 'Evaluated', PARTIAL: 'Partly evaluated', EVALUATED_BY_GROUP_NAME: 'Evaluated (by group name, approximate)', NOT_EVALUATED: 'Not evaluated', NOT_AVAILABLE: 'Not available in this release',
};
const STATUS_WHY: Record<string, string> = {
  accountTypeBreakdown: 'Accounts by type (Atlassian, customer, app).',
  administrators: 'Members of administrator groups, found by group name.',
  publicProjectAccess: 'Anonymous ("Anyone") Browse Projects grants in permission schemes.',
  groupToProjectAccess: 'Which groups can browse or administer which projects, directly or through project roles.',
  customerAccountOrganisationalAffiliation: 'Customer accounts cannot be tied to an organisation from this data.',
  permissionSchemes: 'Permission-scheme grants, read as the Jira administrator who collected the evidence.',
  driftAgainstBaseline: 'Baseline and drift analysis are not part of this release.',
};
const STATUS_NAME: Record<string, string> = {
  accountTypeBreakdown: 'Account types', administrators: 'Administrator groups', publicProjectAccess: 'Public project access', groupToProjectAccess: 'Group-to-project access', customerAccountOrganisationalAffiliation: 'Customer account affiliation', permissionSchemes: 'Permission schemes', driftAgainstBaseline: 'Drift against a baseline',
};

const COVERAGE_NAME: Record<string, string> = { accounts: 'Accounts', projects: 'Projects', projectSchemeMapping: 'Project-to-scheme mapping', projectRoles: 'Project roles', permissionSchemes: 'Permission schemes' };
const COVERAGE_DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'];

export function renderEvidenceSummary(state: any): HTMLElement {
  const root = el('section', 'margin:12px 0 18px 0;');
  root.id = 'ft-evidence-summary';
  const s = state.evidenceSummary;
  const collectedIso = s?.collectedAtUtc ?? state.createdAtUtc;
  const ageMs = collectedIso ? Date.now() - new Date(collectedIso).getTime() : NaN;
  const days = isNaN(ageMs) ? null : Math.floor(ageMs / 86400000);
  const current = days !== null && days <= 7;
  const cov = s?.coverage;                               // computed by the collector; absent only on summaries from a build without coverage
  const covComplete = !!cov && !cov.legacy && cov.overall === 'COMPLETE';

  // 1. headline
  const head = el('div', 'padding:12px 14px;border-radius:6px;border:1px solid ' + (current ? '#b7ddb0' : '#f0d58a') + ';background:' + (current ? '#f1faef' : 'var(--ft-warning-bg)') + ';');
  head.appendChild(el('div', 'font-size:16px;font-weight:700;color:var(--ft-text);', `Evidence collected ${formatUtc(collectedIso)}`));
  head.appendChild(el('div', 'font-size:13px;color:var(--ft-text-muted);margin-top:4px;', days === null ? 'Collection time unknown.' : current ? (days === 0 ? 'Current: collected today.' : `Current: collected ${days} day${days === 1 ? '' : 's'} ago.`) : `Out of date: collected ${days} days ago. Select Refresh now to collect again.`));
  root.appendChild(head);

  if (s?.restricted) {
    root.appendChild(el('p', 'font-size:13px;color:var(--ft-text-muted);margin:10px 0;', 'The evidence summary is available to Jira administrators. Ask a Jira administrator to review it.'));
    return root;
  }
  if (!s || s.outdated) {
    root.appendChild(el('p', 'font-size:13px;color:var(--ft-warning);margin:10px 0;', 'This snapshot was collected by an earlier version and has no summary or exportable pack. Select Refresh now to collect a current snapshot.'));
    return root;
  }

  // 1b. coverage notice: shown whenever any dataset is not COMPLETE (or the snapshot predates coverage). An empty findings list is never an all-clear then.
  if (cov && !covComplete) {
    const note = el('div', 'margin-top:10px;padding:10px 14px;border-radius:6px;border:1px solid #f0d58a;background:var(--ft-warning-bg);font-size:13px;color:var(--ft-text);');
    note.setAttribute('role', 'status');
    note.appendChild(el('div', 'font-weight:700;', cov.legacy ? 'Coverage is not complete: legacy snapshot' : 'Coverage is not complete'));
    note.appendChild(el('div', 'margin-top:4px;', cov.legacy ? `${cov.statement}. Select Refresh now to collect a snapshot whose coverage is checked.` : 'Some of the site was not read or could not be confirmed as read. This is not an all-clear: an empty findings list says nothing about the parts that were not read.'));
    if (!cov.legacy) {
      const ul = el('ul', 'margin:6px 0 0 0;padding-left:18px;line-height:1.5;');
      COVERAGE_DATASETS.filter(k => cov[k] && cov[k].state !== 'COMPLETE').forEach(k => ul.appendChild(el('li', '', `${COVERAGE_NAME[k]}: ${cov[k].state} - ${cov[k].summary}`)));
      note.appendChild(ul);
    }
    root.appendChild(note);
  }
  // The basis, the read times and what a paged read cannot exclude are shown for EVERY dataset, complete or not (the same statements are in coverage.csv, report.pdf and the sharded summary)
  if (cov && !cov.legacy) {
    const basisBox = el('div', 'margin-top:8px;font-size:12px;color:var(--ft-text-muted);');
    basisBox.setAttribute('data-ft', 'coverage-basis');
    basisBox.appendChild(el('div', 'font-weight:700;', 'Coverage basis and read times'));
    const bl = el('ul', 'margin:4px 0 0 0;padding-left:18px;line-height:1.5;');
    COVERAGE_DATASETS.filter(k => cov[k]).forEach(k => bl.appendChild(el('li', '', `${COVERAGE_NAME[k]}: ${cov[k].summary}`)));
    basisBox.appendChild(bl); root.appendChild(basisBox);
  }

  // 2. readiness (replaces a numeric score: a number would imply an assurance measure that is not supported)
  const ready = el('div', 'margin-top:12px;');
  ready.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Evidence readiness'));
  const list = el('ul', 'margin:0;padding-left:18px;font-size:13px;color:var(--ft-text);line-height:1.6;');
  const notEvaluated = Object.values(s.evaluation).filter(v => v === 'NOT_EVALUATED' || v === 'NOT_AVAILABLE').length;
  const items: string[] = [
    !cov ? `Collected: yes. ${s.accounts.total} accounts and ${s.projects.total} projects. Coverage could not be determined for this snapshot.`
      : cov.legacy ? `Collected: yes. ${s.accounts.total} accounts and ${s.projects.total} projects. ${cov.statement}.`
      : covComplete ? `Collected: yes. ${s.accounts.total} accounts and ${s.projects.total} projects. Coverage: complete for the datasets listed under What was checked. Accounts are those Jira's user search returns to the app; archived and deleted projects are not covered.`
      : `Collected: yes, with incomplete coverage. ${s.accounts.total} accounts and ${s.projects.total} projects were read; see the coverage notice below.`,
    `Verified: the integrity chain links ${state.chainVerified === true ? 'were verified (links only)' : state.chainVerified === false ? 'FAILED verification' : 'could not be verified'}. A downloaded pack can be checked offline with the verifier it contains.`,
    `Not evaluated: ${notEvaluated} checks (listed below). They are unknown, not passed and not failed.`,
    `Export: an evidence pack (PDF report, CSV tables, structured data, per-file hashes) can be downloaded by a Jira administrator.`,
  ];
  items.forEach(t => list.appendChild(el('li', '', t)));
  ready.appendChild(list);
  root.appendChild(ready);

  // 3. needs attention: access findings (what, where, why, evidence, limits, what to investigate) then other observations
  const attn = el('div', 'margin-top:12px;');
  attn.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Findings that need attention'));
  const ag = s.accessGrants;
  const grantIds = new Set((ag?.findings || []).map((f: any) => f.id));
  const att = (s.observations || []).filter((o: any) => o.severity === 'ATTENTION' && !grantIds.has(o.id));
  if (ag && ag.status === 'NOT_EVALUATED') attn.appendChild(el('p', 'font-size:13px;color:var(--ft-warning);margin:0 0 8px 0;', `Access grants could not be evaluated (${ag.reason}). No access findings are shown: that is unknown, not clear. Ask a Jira administrator with permission to read permission schemes to select Refresh now.`));
  if (ag && ag.status === 'PARTIAL') attn.appendChild(el('p', 'font-size:13px;color:var(--ft-warning);margin:0 0 8px 0;', `Partly evaluated: ${ag.reason}`));
  const shown = (ag?.findings || []).filter((f: any) => f.severity !== 'INFO');
  if (shown.length === 0 && att.length === 0 && covComplete && (!ag || ag.status !== 'NOT_EVALUATED')) attn.appendChild(el('p', 'font-size:13px;color:var(--ft-text-muted);margin:0;', 'No findings were raised by the checks that were evaluated.'));
  for (const f of shown) {
    const card = el('details', 'border:1px solid var(--ft-border);border-radius:4px;margin:0 0 8px 0;padding:8px 10px;font-size:13px;');
    (card as HTMLDetailsElement).open = f.severity === 'CRITICAL' || f.severity === 'HIGH';
    card.appendChild(el('summary', 'cursor:pointer;font-weight:600;color:' + (f.severity === 'CRITICAL' || f.severity === 'HIGH' ? 'var(--ft-danger)' : 'var(--ft-warning)') + ';', `${f.severity}: ${f.title} (${f.appliesTo.length} project${f.appliesTo.length === 1 ? '' : 's'})`));
    const body = el('div', 'margin-top:6px;line-height:1.5;color:var(--ft-text);');
    [['Detected', f.detected], ['Applies to', f.appliesTo.join(', ')], ['Why', f.why], ['Evidence', f.evidence.join('; ')], ['Limits', f.limitations.join(' ')], ['Investigate', f.investigate], ['Resolved?', 'Select Refresh now after changing the permission scheme: the next assessment reports this finding as resolved only if the project was read again and the risky grant is gone. A project that is no longer visible is not counted as resolved.']]
      .forEach(([k, v]) => { const p = el('p', 'margin:2px 0;'); p.appendChild(el('strong', '', k + ': ')); p.appendChild(document.createTextNode(String(v))); body.appendChild(p); });
    card.appendChild(body); attn.appendChild(card);
  }
  if (att.length) { const ul = el('ul', 'margin:0;padding-left:18px;font-size:13px;line-height:1.6;'); att.forEach((o: any) => ul.appendChild(el('li', '', o.text))); attn.appendChild(ul); }
  root.appendChild(attn);

  // 3b. which groups can reach which projects
  if (ag && ag.groupProjectAccess && ag.groupProjectAccess.length) {
    const gp = el('details', 'margin-top:12px;');
    gp.appendChild(el('summary', 'cursor:pointer;font-weight:600;font-size:14px;', `Groups and the projects they can reach (${ag.groupProjectAccessTotal ?? ag.groupProjectAccess.length} grants)`));
    const w = el('div', 'overflow-x:auto;');
    const t = el('table', 'border-collapse:collapse;font-size:12px;width:100%;min-width:320px;');
    const hr = document.createElement('tr');
    ['Group', 'Project', 'Permission', 'Via'].forEach(x => hr.appendChild(el('th', 'text-align:left;padding:5px 8px;border-bottom:2px solid var(--ft-border);', x)));
    t.appendChild(hr);
    ag.groupProjectAccess.slice(0, 25).forEach((r: any) => { const tr = document.createElement('tr'); tr.style.borderBottom = '1px solid var(--ft-surface-subtle)'; [r.group, r.projectKey, r.permission === 'ADMINISTER_PROJECTS' ? 'Administer' : 'Browse', r.via].forEach(x => tr.appendChild(el('td', 'padding:5px 8px;', String(x)))); t.appendChild(tr); });
    w.appendChild(t); gp.appendChild(w);
    gp.appendChild(el('p', 'font-size:12px;color:var(--ft-text-muted);margin:6px 0 0 0;', (ag.groupProjectAccessTotal ?? 0) > 25 ? `First 25 of ${ag.groupProjectAccessTotal} grants. The full table is group_project_access.csv in the evidence pack.` : 'The same table is group_project_access.csv in the evidence pack.'));
    root.appendChild(gp);
  }

  // 4. what was evaluated
  const ev = el('div', 'margin-top:12px;');
  ev.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'What was checked'));
  const wrap = el('div', '');
  for (const [k, v] of Object.entries(s.evaluation)) {
    const status = String(v);
    const ok = status === 'EVALUATED' || status === 'EVALUATED_BY_GROUP_NAME' || status === 'PARTIAL';
    const row = el('div', 'padding:6px 0;border-bottom:1px solid var(--ft-surface-subtle);');
    const top = el('div', 'display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;');
    top.appendChild(el('span', 'font-weight:600;font-size:13px;', STATUS_NAME[k] || k));
    top.appendChild(el('span', 'font-size:12px;color:' + (ok ? 'var(--ft-success)' : 'var(--ft-warning)') + ';', (ok ? '✓ ' : '○ ') + (STATUS_LABEL[status] || status)));
    row.appendChild(top);
    row.appendChild(el('div', 'font-size:12px;color:var(--ft-text-muted);', STATUS_WHY[k] || ''));
    wrap.appendChild(row);
  }
  ev.appendChild(wrap);
  root.appendChild(ev);

  // 5. changes since previous
  if (state.comparison && state.comparison.deltas) {
    const cmp = el('div', 'margin-top:12px;');
    cmp.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Changes since the previous snapshot'));
    const d = state.comparison.deltas;
    const fmt = (n: number | null) => n === null ? 'n/a' : (n > 0 ? '+' + n : String(n));
    cmp.appendChild(el('p', 'font-size:13px;margin:0;color:var(--ft-text);', `Compared with ${formatUtc(state.comparison.older)}: accounts ${fmt(d.totalUsers)}, customer accounts ${fmt(d.customerAccounts)}, app accounts ${fmt(d.appAccounts)}, projects ${fmt(d.projects)}, administrator-group members ${fmt(d.globalAdminCount)}. This compares counts only; it is not a baseline drift analysis.`));
    if (state.comparison.projectSetChanged === true) cmp.appendChild(el('p', 'font-size:12px;margin:6px 0 0 0;color:var(--ft-warning);', 'The set of projects the app could read changed between the two assessments, so the project count is not comparable one-to-one.'));
    const cf = state.comparison.findings;
    if (cf) {
      const nice = (k: string) => k.replace(':', ' on ');
      const reasonText: Record<string, string> = {
        EARLIER_HISTORY_TRUNCATED: 'the stored list of earlier findings was truncated at 300 entries',
        MISSING_PROJECT_IDENTITY: 'some earlier findings have no recorded project identity',
        NEWER_EVIDENCE_UNAVAILABLE: 'the later snapshot could not be read for this comparison',
        NEWER_EVIDENCE_INSUFFICIENT: 'the later snapshot does not have verified coverage and project identity for every project',
      };
      const n = (x: any) => (Array.isArray(x) ? x.length : 0);
      const extra = [
        n(cf.notVisible) ? `${n(cf.notVisible)} not visible to the app in the newer assessment (not counted as resolved)` : '',
        n(cf.verificationFailed) ? `${n(cf.verificationFailed)} could not be verified (the project could not be read)` : '',
        n(cf.coverageIncomplete) ? `${n(cf.coverageIncomplete)} earlier finding(s) could not be verified${cf.incompleteComparison === true ? ' and are withheld' : ' (coverage of the newer assessment is not established)'}` : '',
      ].filter(Boolean).join(', ');
      if (cf.incompleteComparison === true) {
        // Incomplete comparison: no resolved or new claim; the persistence count is a lower bound; the reason is disclosed.
        const why = (cf.incompleteReasons || []).map((r: string) => reasonText[r] || r).join('; ');
        cmp.appendChild(el('p', 'font-size:13px;margin:6px 0 0 0;color:var(--ft-warning);', `Recheck of access findings is incomplete: ${why || 'the comparison could not be completed'}. At least ${cf.stillPresent} still present${extra ? ', ' + extra : ''}. No resolved or new findings are reported from this comparison.`));
      } else {
        cmp.appendChild(el('p', 'font-size:13px;margin:6px 0 0 0;color:var(--ft-text);', `Recheck of access findings: ${cf.resolved.length} verified as resolved, ${cf.new.length} new, ${cf.stillPresent} still present${extra ? ', ' + extra : ''}.`));
      }
      if (cf.resolved.length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:var(--ft-success);', 'Verified as resolved: ' + cf.resolved.map(nice).join(', ')));
      if ((cf.notVisible || []).length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:var(--ft-warning);', 'Not visible (not resolved): ' + cf.notVisible.map(nice).join(', ')));
      if ((cf.verificationFailed || []).length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:var(--ft-warning);', 'Could not be verified: ' + cf.verificationFailed.map(nice).join(', ')));
      if (cf.new.length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:var(--ft-danger);', 'New: ' + cf.new.map(nice).join(', ')));
    } else cmp.appendChild(el('p', 'font-size:12px;margin:6px 0 0 0;color:var(--ft-text-muted);', 'Finding-by-finding recheck needs an earlier assessment that evaluated access grants.'));
    root.appendChild(cmp);
  }

  // 6. history
  const hist = state.snapshotHistory || [];
  if (hist.length > 0) {
    const h = el('div', 'margin-top:12px;');
    h.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Snapshots'));
    const w = el('div', '');
    hist.forEach((e: any, i: number) => {
      const row = el('div', 'display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--ft-surface-subtle);font-size:13px;');
      const info = el('div', '');
      info.appendChild(el('div', 'font-weight:600;', formatUtc(e.createdAtUtc) + (i === 0 ? ' (latest)' : '')));
      info.appendChild(el('div', 'font-size:12px;color:var(--ft-text-muted);', `${e.totalUsers} accounts, ${e.projects} projects, coverage: ${typeof e.coverage === 'string' ? e.coverage.toLowerCase() : 'legacy, not verified'}`));
      row.appendChild(info);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ft-history-export-btn'; b.setAttribute('data-snapshot-id', String(e.snapshotId)); b.textContent = 'Download pack';
      b.style.cssText = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:12px;min-height:32px;';
      row.appendChild(b);
      w.appendChild(row);
    });
    h.appendChild(w);
    h.appendChild(el('p', 'font-size:12px;color:var(--ft-text-muted);margin:6px 0 0 0;', 'Only snapshots collected by this version can be exported as a pack.'));
    const st = el('p', 'font-size:12px;margin:6px 0 0 0;', ''); st.id = 'ft-history-export-status'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
    h.appendChild(st);
    root.appendChild(h);
  }

  // 7. limitations
  const lim = el('details', 'margin-top:12px;font-size:12px;color:var(--ft-text-muted);');
  lim.appendChild(el('summary', 'cursor:pointer;font-weight:600;', 'Scope and limitations of this evidence'));
  const ul = el('ul', 'margin:6px 0 0 0;padding-left:18px;line-height:1.5;');
  (s.limitations || []).forEach((t: string) => ul.appendChild(el('li', '', t)));
  lim.appendChild(ul);
  root.appendChild(lim);
  return root;
}
