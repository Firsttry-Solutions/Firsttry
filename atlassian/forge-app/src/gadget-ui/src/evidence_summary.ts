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

export function renderEvidenceSummary(state: any): HTMLElement {
  const root = el('section', 'margin:12px 0 18px 0;');
  root.id = 'ft-evidence-summary';
  const s = state.evidenceSummary;
  const collectedIso = s?.collectedAtUtc ?? state.createdAtUtc;
  const ageMs = collectedIso ? Date.now() - new Date(collectedIso).getTime() : NaN;
  const days = isNaN(ageMs) ? null : Math.floor(ageMs / 86400000);
  const current = days !== null && days <= 7;

  // 1. headline
  const head = el('div', 'padding:12px 14px;border-radius:6px;border:1px solid ' + (current ? '#b7ddb0' : '#f0d58a') + ';background:' + (current ? '#f1faef' : '#fff8e1') + ';');
  head.appendChild(el('div', 'font-size:16px;font-weight:700;color:#172b4d;', `Evidence collected ${formatUtc(collectedIso)}`));
  head.appendChild(el('div', 'font-size:13px;color:#42526e;margin-top:4px;', days === null ? 'Collection time unknown.' : current ? (days === 0 ? 'Current: collected today.' : `Current: collected ${days} day${days === 1 ? '' : 's'} ago.`) : `Out of date: collected ${days} days ago. Select Refresh now to collect again.`));
  root.appendChild(head);

  if (!s || s.outdated) {
    root.appendChild(el('p', 'font-size:13px;color:#8a6d00;margin:10px 0;', 'This snapshot was collected by an earlier version and has no summary or exportable pack. Select Refresh now to collect a current snapshot.'));
    return root;
  }

  // 2. readiness (replaces a numeric score: a number would imply an assurance measure that is not supported)
  const ready = el('div', 'margin-top:12px;');
  ready.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Evidence readiness'));
  const list = el('ul', 'margin:0;padding-left:18px;font-size:13px;color:#172b4d;line-height:1.6;');
  const notEvaluated = Object.values(s.evaluation).filter(v => v === 'NOT_EVALUATED' || v === 'NOT_AVAILABLE').length;
  const items: string[] = [
    `Collected: yes. ${s.accounts.total} accounts and ${s.projects.total} projects, read completely (all pages).`,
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
  if (ag && ag.status === 'NOT_EVALUATED') attn.appendChild(el('p', 'font-size:13px;color:#8a6d00;margin:0 0 8px 0;', `Access grants could not be evaluated (${ag.reason}). No access findings are shown: that is unknown, not clear. Ask a Jira administrator with permission to read permission schemes to select Refresh now.`));
  if (ag && ag.status === 'PARTIAL') attn.appendChild(el('p', 'font-size:13px;color:#8a6d00;margin:0 0 8px 0;', `Partly evaluated: ${ag.reason}`));
  const shown = (ag?.findings || []).filter((f: any) => f.severity !== 'INFO');
  if (shown.length === 0 && att.length === 0 && (!ag || ag.status !== 'NOT_EVALUATED')) attn.appendChild(el('p', 'font-size:13px;color:#42526e;margin:0;', 'No findings were raised by the checks that were evaluated.'));
  for (const f of shown) {
    const card = el('details', 'border:1px solid #dfe1e6;border-radius:4px;margin:0 0 8px 0;padding:8px 10px;font-size:13px;');
    (card as HTMLDetailsElement).open = f.severity === 'HIGH';
    card.appendChild(el('summary', 'cursor:pointer;font-weight:600;color:' + (f.severity === 'HIGH' ? '#bf2600' : '#8a6d00') + ';', `${f.severity}: ${f.title} (${f.appliesTo.length} project${f.appliesTo.length === 1 ? '' : 's'})`));
    const body = el('div', 'margin-top:6px;line-height:1.5;color:#172b4d;');
    [['Detected', f.detected], ['Applies to', f.appliesTo.join(', ')], ['Why', f.why], ['Evidence', f.evidence.join('; ')], ['Limits', f.limitations.join(' ')], ['Investigate', f.investigate], ['Resolved?', 'Select Refresh now after changing the permission scheme: the next assessment shows whether this finding is gone.']]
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
    ['Group', 'Project', 'Permission', 'Via'].forEach(x => hr.appendChild(el('th', 'text-align:left;padding:5px 8px;border-bottom:2px solid #dfe1e6;', x)));
    t.appendChild(hr);
    ag.groupProjectAccess.slice(0, 25).forEach((r: any) => { const tr = document.createElement('tr'); tr.style.borderBottom = '1px solid #ebecf0'; [r.group, r.projectKey, r.permission === 'ADMINISTER_PROJECTS' ? 'Administer' : 'Browse', r.via].forEach(x => tr.appendChild(el('td', 'padding:5px 8px;', String(x)))); t.appendChild(tr); });
    w.appendChild(t); gp.appendChild(w);
    gp.appendChild(el('p', 'font-size:12px;color:#5e6c84;margin:6px 0 0 0;', (ag.groupProjectAccessTotal ?? 0) > 25 ? `First 25 of ${ag.groupProjectAccessTotal} grants. The full table is group_project_access.csv in the evidence pack.` : 'The same table is group_project_access.csv in the evidence pack.'));
    root.appendChild(gp);
  }

  // 4. what was evaluated
  const ev = el('div', 'margin-top:12px;');
  ev.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'What was checked'));
  const wrap = el('div', 'overflow-x:auto;');
  const table = el('table', 'border-collapse:collapse;font-size:12px;width:100%;min-width:260px;');
  for (const [k, v] of Object.entries(s.evaluation)) {
    const tr = document.createElement('tr');
    tr.style.borderBottom = '1px solid #ebecf0';
    const status = String(v);
    const ok = status === 'EVALUATED' || status === 'EVALUATED_BY_GROUP_NAME' || status === 'PARTIAL';
    tr.appendChild(el('td', 'padding:6px 8px;font-weight:600;vertical-align:top;', STATUS_NAME[k] || k));
    tr.appendChild(el('td', 'padding:6px 8px;white-space:nowrap;vertical-align:top;color:' + (ok ? '#2e7d32' : '#8a6d00') + ';', (ok ? '✓ ' : '○ ') + (STATUS_LABEL[status] || status)));
    tr.appendChild(el('td', 'padding:6px 8px;color:#5e6c84;vertical-align:top;', STATUS_WHY[k] || ''));
    table.appendChild(tr);
  }
  wrap.appendChild(table);
  ev.appendChild(wrap);
  root.appendChild(ev);

  // 5. changes since previous
  if (state.comparison && state.comparison.deltas) {
    const cmp = el('div', 'margin-top:12px;');
    cmp.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Changes since the previous snapshot'));
    const d = state.comparison.deltas;
    const fmt = (n: number | null) => n === null ? 'n/a' : (n > 0 ? '+' + n : String(n));
    cmp.appendChild(el('p', 'font-size:13px;margin:0;color:#172b4d;', `Compared with ${formatUtc(state.comparison.older)}: accounts ${fmt(d.totalUsers)}, customer accounts ${fmt(d.customerAccounts)}, app accounts ${fmt(d.appAccounts)}, projects ${fmt(d.projects)}, administrator-group members ${fmt(d.globalAdminCount)}. This compares counts only; it is not a baseline drift analysis.`));
    const cf = state.comparison.findings;
    if (cf) {
      const nice = (k: string) => k.replace(':', ' on ');
      cmp.appendChild(el('p', 'font-size:13px;margin:6px 0 0 0;color:#172b4d;', `Recheck of access findings: ${cf.resolved.length} resolved, ${cf.new.length} new, ${cf.stillPresent} still present.`));
      if (cf.resolved.length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:#2e7d32;', 'Resolved: ' + cf.resolved.map(nice).join(', ')));
      if (cf.new.length) cmp.appendChild(el('p', 'font-size:12px;margin:2px 0 0 0;color:#bf2600;', 'New: ' + cf.new.map(nice).join(', ')));
    } else cmp.appendChild(el('p', 'font-size:12px;margin:6px 0 0 0;color:#5e6c84;', 'Finding-by-finding recheck needs two assessments that both evaluated access grants.'));
    root.appendChild(cmp);
  }

  // 6. history
  const hist = state.snapshotHistory || [];
  if (hist.length > 0) {
    const h = el('div', 'margin-top:12px;');
    h.appendChild(el('h2', 'font-size:14px;margin:0 0 6px 0;', 'Snapshots'));
    const w = el('div', 'overflow-x:auto;');
    const t = el('table', 'border-collapse:collapse;font-size:12px;width:100%;min-width:300px;');
    const hr = document.createElement('tr');
    ['Collected', 'Accounts', 'Projects', 'Pack'].forEach(x => hr.appendChild(el('th', 'text-align:left;padding:6px 8px;border-bottom:2px solid #dfe1e6;', x)));
    t.appendChild(hr);
    hist.forEach((e: any, i: number) => {
      const tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid #ebecf0';
      tr.appendChild(el('td', 'padding:6px 8px;white-space:nowrap;', formatUtc(e.createdAtUtc) + (i === 0 ? ' (latest)' : '')));
      tr.appendChild(el('td', 'padding:6px 8px;', String(e.totalUsers)));
      tr.appendChild(el('td', 'padding:6px 8px;', String(e.projects)));
      const td = document.createElement('td'); td.style.padding = '6px 8px';
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ft-history-export-btn'; b.setAttribute('data-snapshot-id', String(e.snapshotId)); b.textContent = 'Download pack';
      b.style.cssText = 'padding:4px 10px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:12px;min-height:28px;';
      td.appendChild(b); tr.appendChild(td);
      t.appendChild(tr);
    });
    w.appendChild(t); h.appendChild(w);
    h.appendChild(el('p', 'font-size:12px;color:#5e6c84;margin:6px 0 0 0;', 'Only snapshots collected by this version can be exported as a pack.'));
    const st = el('p', 'font-size:12px;margin:6px 0 0 0;', ''); st.id = 'ft-history-export-status'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
    h.appendChild(st);
    root.appendChild(h);
  }

  // 7. limitations
  const lim = el('details', 'margin-top:12px;font-size:12px;color:#42526e;');
  lim.appendChild(el('summary', 'cursor:pointer;font-weight:600;', 'Scope and limitations of this evidence'));
  const ul = el('ul', 'margin:6px 0 0 0;padding-left:18px;line-height:1.5;');
  (s.limitations || []).forEach((t: string) => ul.appendChild(el('li', '', t)));
  lim.appendChild(ul);
  root.appendChild(lim);
  return root;
}
