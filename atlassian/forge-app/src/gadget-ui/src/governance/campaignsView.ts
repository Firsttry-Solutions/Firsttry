/**
 * Review campaigns (R76f, workflows W3-W5 entry): create a campaign (template, scope, period, reviewers / approvers), see the campaigns, change a campaign's state, list its items and assign them.
 * RENDER AND CALL ONLY. The administrator check, the licence check, the identity-persistence refusal, every validation, the allowed state changes and the evidence the campaign binds to are the
 * server's (ft_camp*_v1, each re-authorised per call); this file shows the server's sentence for every refusal in its own visible state. Material actions ask for confirmation first; every
 * submit is single-flight and carries one idempotency key per distinct request, so a double press or a retry after a lost answer is a replay and never a second campaign.
 */
import { BTN, BTN_PRIMARY, FIELD, INPUT, confirmAction, dateOnly, el, explain, guardSubmit, keyHolder, resultLine, shortId, showState, startOfDayUtc, stateOf, formKind, str, type GovBus, type GovInvoke } from './common';

const GRANTS: ReadonlyArray<[string, string]> = [['PUBLIC', 'Anyone (public)'], ['ANY_LOGGED_IN', 'Any logged-in user'], ['GROUP', 'A group'], ['ROLE', 'A project role'], ['DIRECT_USER', 'A named user'], ['SITE_ADMIN_GROUPS', 'Site administrator groups']];
const FINDINGS: ReadonlyArray<[string, string]> = [['PUBLIC_PROJECT_ACCESS', 'Public project access'], ['ANY_LOGGED_IN_BROWSE', 'Any logged-in user can browse'], ['GROUP_PROJECT_ADMINISTRATION', 'A group administers a project'], ['OPEN_PROJECT_ADMINISTRATION', 'Open project administration'], ['DIRECT_USER_GRANTS', 'Direct user grants'], ['TEAM_MANAGED_INDICATIVE', 'Team-managed project (indicative)']];
const OUTCOMES: ReadonlyArray<[string, string]> = [['CONFIRM_ACCESS', 'Confirm access'], ['REVOKE_REQUESTED', 'Revoke requested'], ['ACCEPT_RISK', 'Accept risk'], ['REMEDIATION_PLANNED', 'Remediation planned'], ['FALSE_POSITIVE', 'False positive']];
const TRANSITIONS: ReadonlyArray<{ to: string; reason: string; label: string; verb: string }> = [
  { to: 'ACTIVE', reason: 'ACTIVATED', label: 'Activate', verb: 'Activate this campaign so reviewers can start' },
  { to: 'CLOSING', reason: 'CLOSE_REQUESTED', label: 'Start closing', verb: 'Start closing this campaign (no new decisions are expected)' },
  { to: 'COMPLETED', reason: 'COMPLETION_CRITERIA_MET', label: 'Mark complete', verb: 'Mark this campaign complete (the server checks the completion criteria)' },
  { to: 'CANCELLED', reason: 'CANCELLED_BY_ADMIN', label: 'Cancel campaign', verb: 'Cancel this campaign (it cannot be restarted; its records are kept)' },
];

export function mountCampaigns(host: HTMLElement, invoke: GovInvoke, bus: GovBus): { reload(): void } {
  host.setAttribute('data-ft-campaigns', '1');
  const root = el('section', { 'aria-labelledby': 'ft-camp-title', style: 'margin:12px 0;' });
  root.appendChild(el('h3', { id: 'ft-camp-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Review campaigns'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 6px 0;' }, 'A campaign turns the stored evidence into review items for a chosen scope. Create one, activate it, assign the items, then record decisions, approvals and independent verifications below.'));
  const createBox = el('div', { 'data-ft-campaign-create': '1' }), tplBox = el('details', { 'data-ft-template-create': '1', style: 'margin:6px 0;' }), listBox = el('div', { 'data-ft-campaign-list': '1', 'aria-live': 'polite' }), itemsBox = el('div', { 'data-ft-campaign-items': '1', 'aria-live': 'polite' });
  root.append(createBox, tplBox, listBox, itemsBox); host.appendChild(root);

  let templates: Array<Record<string, any>> = []; let tplState: { state: ReturnType<typeof stateOf> | 'OK'; text: string } = { state: 'OK', text: '' };
  const createKeys = keyHolder('camp'), tplKeys = keyHolder('tpl');

  // ---- template + create form ------------------------------------------------------------------------------------------------------------------
  const checks = (name: string, opts: ReadonlyArray<[string, string]>, legend: string, checked: string[] = []): HTMLElement => {
    const fs = el('fieldset', { style: 'border:1px solid var(--ft-border);margin:6px 0;padding:4px 8px;max-width:420px;' }); fs.appendChild(el('legend', { style: 'font-size:12px;' }, legend));
    for (const [v, l] of opts) { const lab = el('label', { style: 'display:block;font-size:13px;' }); const cb = el('input', { type: 'checkbox', name, value: v }); if (checked.includes(v)) cb.checked = true; lab.append(cb, ` ${l}`); fs.appendChild(lab); }
    return fs;
  };
  const picked = (scope: HTMLElement, name: string): string[] => [...scope.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
  const field = (label: string, input: HTMLElement): HTMLElement => { const l = el('label', { style: FIELD }); l.append(label, input); return l; };

  const drawTemplates = (): void => {
    tplBox.replaceChildren(el('summary', { style: 'cursor:pointer;font-size:13px;' }, 'Create a campaign template'));
    const f = el('form', { novalidate: 'novalidate' });
    const id = el('input', { id: 'ft-tpl-id', type: 'text', style: INPUT, maxlength: '48', placeholder: 'quarterly-access-review' }), name = el('input', { id: 'ft-tpl-name', type: 'text', style: INPUT, maxlength: '120' });
    const ver = el('input', { id: 'ft-tpl-version', type: 'number', min: '1', max: '9999', value: '1', style: INPUT }), due = el('input', { id: 'ft-tpl-due', type: 'number', min: '1', max: '366', value: '14', style: INPUT });
    const cov = el('select', { id: 'ft-tpl-coverage', style: INPUT }); cov.append(el('option', { value: 'ALL_ITEMS_REVIEWABLE' }, 'Every item must be reviewable'), el('option', { value: 'REPORT_NOT_REVIEWABLE' }, 'List items that cannot be reviewed; do not block'));
    const min = el('input', { id: 'ft-tpl-min', type: 'number', min: '1', max: '1000', value: '1', style: INPUT });
    const appr = el('input', { id: 'ft-tpl-approval', type: 'checkbox' }); appr.checked = true;
    const al = el('label', { style: FIELD }); al.append(appr, ' Completion needs an approval');
    const submit = el('button', { type: 'submit', id: 'ft-tpl-submit', style: BTN }, 'Create template');
    f.append(field('Template id (letters, digits, dash)', id), field('Name', name), field('Version', ver), field('Days from start to due date', due), checks('tpl-outcome', OUTCOMES, 'Decisions that count as a finished review', ['ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE']), field('Coverage', cov), field('Minimum reviewable items', min), al, submit);
    const out = el('div'); tplBox.append(f, out);
    guardSubmit(submit, async () => {
      const t = { templateId: id.value.trim(), version: Number(ver.value), name: name.value.trim(), dueOffsetDays: Number(due.value), completion: { acceptableOutcomes: picked(f, 'tpl-outcome'), requireApproval: appr.checked, coverageRequirement: cov.value, minimumReviewableItems: Number(min.value) }, recurrence: null };
      if (t.templateId === '' || t.name === '' || t.completion.acceptableOutcomes.length === 0) { resultLine(out, 'INVALID', 'Enter a template id and a name and choose at least one decision outcome.'); return; }
      const ok = await confirmAction(tplBox, { title: `Create template ${t.templateId} version ${t.version}?`, lines: ['A template version cannot be edited afterwards; to change it you create a new version.', `Due ${t.dueOffsetDays} day(s) after the start. ${t.completion.requireApproval ? 'Approval is required.' : 'No approval is required.'}`], confirmLabel: 'Create template' });
      if (!ok) { resultLine(out, 'INVALID', 'Cancelled. Nothing was changed.'); return; }
      const r = await invoke('ft_campCreateTemplate_v1', { template: t });
      if (r && r.ok) { tplKeys.clear(); resultLine(out, 'OK', `Template ${t.templateId} version ${t.version} created.`); await loadTemplates(); return; }
      resultLine(out, formKind(r), explain(r, 'The template could not be created. Nothing was changed.'));
    }, out);
    f.addEventListener('submit', (e) => e.preventDefault());
  };

  const loadTemplates = async (): Promise<void> => {
    const r = await invoke('ft_campListTemplates_v1', { limit: 50 });
    if (r && r.ok && r.data && Array.isArray(r.data.items)) { templates = r.data.items; tplState = { state: 'OK', text: '' }; }
    else { templates = []; tplState = { state: stateOf(r), text: explain(r, 'The templates could not be loaded.') }; }
    drawCreate(); drawTemplates();
  };

  const drawCreate = (): void => {
    createBox.replaceChildren(el('h4', { style: 'margin:8px 0 2px 0;font-size:14px;' }, 'Create a review campaign'));
    if (tplState.state !== 'OK') { const s = el('div'); createBox.appendChild(s); showState(s, tplState.state as any, tplState.text, () => { void loadTemplates(); }); return; }
    const f = el('form', { novalidate: 'novalidate', 'data-ft-campaign-form': '1' });
    if (templates.length === 0) f.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: there is no campaign template. Create a template below first.'));
    const tpl = el('select', { id: 'ft-camp-template', style: INPUT }); for (const t of templates) tpl.appendChild(el('option', { value: `${str(t.templateId)}@${Number(t.version)}` }, `${str(t.name)} (${str(t.templateId)} v${Number(t.version)}, due after ${Number(t.dueOffsetDays)} days)`));
    const key = el('input', { id: 'ft-camp-key', type: 'text', style: INPUT, maxlength: '64', placeholder: 'q1-2027-access-review' });
    const start = el('input', { id: 'ft-camp-start', type: 'date', style: INPUT }), end = el('input', { id: 'ft-camp-end', type: 'date', style: INPUT });
    const all = el('input', { id: 'ft-camp-allprojects', type: 'checkbox' }); all.checked = true; const allL = el('label', { style: FIELD }); allL.append(all, ' All projects in the most recent usable evidence');
    const projects = el('input', { id: 'ft-camp-projects', type: 'text', style: INPUT, placeholder: 'Project ids, comma separated (for example 10000, 10001)' });
    const approvers = el('input', { id: 'ft-camp-approvers', type: 'text', style: INPUT, placeholder: 'Jira account ids of approvers, comma separated (optional)' });
    const note = el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Naming approvers records who is accountable. If recording people is switched off for this installation the server refuses and says so; assign role slots to items instead.');
    const submit = el('button', { type: 'submit', id: 'ft-camp-create', style: BTN_PRIMARY }, 'Create campaign');
    f.append(field('Template', tpl), field('Campaign name', key), field('Period start (UTC)', start), field('Period end (UTC)', end), allL, field('Or only these projects', projects), checks('grant', GRANTS, 'Who has access (grant kinds)', ['PUBLIC', 'ANY_LOGGED_IN']), checks('finding', FINDINGS, 'Findings to review', ['PUBLIC_PROJECT_ACCESS']), field('Approvers (reviewer selection)', approvers), note, submit);
    const out = el('div', { 'data-ft-campaign-result': '1' }); createBox.append(f, out);
    f.addEventListener('submit', (e) => e.preventDefault());
    guardSubmit(submit, async () => {
      const [templateId, version] = tpl.value.split('@');
      const ids = projects.value.split(',').map((x) => x.trim()).filter(Boolean);
      const ap = approvers.value.split(',').map((x) => x.trim()).filter(Boolean);
      const problems: string[] = [];
      if (!tpl.value) problems.push('choose a template'); if (key.value.trim() === '') problems.push('name the campaign'); if (!start.value || !end.value) problems.push('set the period start and end');
      if (!all.checked && ids.length === 0) problems.push('choose all projects or list project ids');
      if (picked(f, 'grant').length === 0 && picked(f, 'finding').length === 0) problems.push('choose at least one grant kind or finding');
      if (problems.length > 0) { resultLine(out, 'INVALID', `To create a campaign: ${problems.join('; ')}.`); return; }
      const payload: Record<string, unknown> = { campaignKey: key.value.trim(), template: { templateId, version: Number(version) }, scope: { projectIds: all.checked ? null : ids, grantKinds: picked(f, 'grant'), findingTypes: picked(f, 'finding') }, period: { startUtc: startOfDayUtc(start.value), endUtc: startOfDayUtc(end.value) } };
      if (ap.length > 0) payload.approvers = ap;
      const ok = await confirmAction(createBox, { title: `Create campaign ${key.value.trim()}?`, lines: [`Template ${templateId} v${version}. Period ${start.value} to ${end.value}.`, `Scope: ${all.checked ? 'all projects' : `${ids.length} project(s)`}; ${picked(f, 'grant').length} grant kind(s); ${picked(f, 'finding').length} finding type(s).`, ap.length > 0 ? `${ap.length} approver(s) will be recorded as accountable.` : 'No approvers named.', 'The campaign binds to the most recent usable stored evidence (a more recent collection that was passed over is named in the result). It cannot be edited afterwards; a new revision is needed to change it.'], confirmLabel: 'Create campaign' });
      if (!ok) { resultLine(out, 'INVALID', 'Cancelled. Nothing was created.'); return; }
      const r = await invoke('ft_campCreateCampaign_v1', { ...payload, requestId: createKeys.keyFor(payload) });
      if (!(r && r.ok && r.data && r.data.result)) { resultLine(out, formKind(r), explain(r, 'The campaign could not be created. Nothing was created.')); return; }
      const res = r.data.result as Record<string, any>; const mat = r.data.materialization as { materialized: number; total: number; complete: boolean } | undefined;
      createKeys.clear();
      const base = r.data.replay === true ? 'This campaign was already created with the same request; nothing new was written.' : `Campaign created (${shortId(res.campaignId)}).`;
      const fbNote = r.data.evidenceFallback && typeof r.data.evidenceFallback.notice === 'string' ? ` ${r.data.evidenceFallback.notice}` : '';   // an older collection was used because a more recent one cannot be used
      if (mat && !mat.complete) { resultLine(out, 'PARTIAL', `${base}${fbNote} ${mat.materialized} of ${mat.total} review items are prepared so far; press Continue preparing items.`); const more = el('button', { type: 'button', style: BTN, 'data-ft-continue-materialize': '1' }, 'Continue preparing items'); more.addEventListener('click', () => { void (async () => { const m = await invoke('ft_campMaterialize_v1', { campaignId: res.campaignId }); if (m && m.ok) { resultLine(out, 'OK', 'All review items are prepared.'); more.remove(); await loadList(); } else resultLine(out, formKind(m), explain(m, 'The items could not be prepared yet. Try again.')); })().catch(() => resultLine(out, 'ERROR', 'The items could not be prepared yet. Try again.')); }); out.appendChild(more); }
      else resultLine(out, fbNote ? 'PARTIAL' : 'OK', `${base}${mat ? ` ${mat.total} review item(s) prepared.` : ''}${fbNote}`);
      await loadList();
    }, out);
  };

  // ---- campaign list + state changes -------------------------------------------------------------------------------------------------------------
  let listCursor: string | null = null;
  const loadList = async (append = false): Promise<void> => {
    if (!append) { listCursor = null; showState(listBox, 'LOADING', 'Loading campaigns...'); }
    const r = await invoke('ft_campList_v1', append && listCursor ? { limit: 25, cursor: listCursor } : { limit: 25 });
    if (!(r && r.ok && r.data && Array.isArray(r.data.items))) { showState(listBox, stateOf(r), explain(r, 'The campaigns could not be loaded.'), () => { void loadList(); }); return; }
    const rows: Array<Record<string, any>> = r.data.items;
    if (!append) listBox.replaceChildren(el('h4', { style: 'margin:8px 0 2px 0;font-size:14px;' }, 'Campaigns'));
    if (rows.length === 0 && !append) { listBox.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: no campaign has been created.')); return; }
    listBox.querySelectorAll('[data-ft-more]').forEach((n) => n.remove());
    for (const c of rows) listBox.appendChild(campaignRow(c));
    listCursor = typeof r.data.nextCursor === 'string' ? r.data.nextCursor : null;
    if (listCursor) { const w = el('div', { 'data-ft-more': '1' }); w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;' }, 'Partial: more campaigns exist than are shown.')); const b = el('button', { type: 'button', style: BTN }, 'Show more campaigns'); b.addEventListener('click', () => { void loadList(true); }); w.appendChild(b); listBox.appendChild(w); }
  };

  const campaignRow = (c: Record<string, any>): HTMLElement => {
    const row = el('div', { 'data-campaign': str(c.campaignId), 'data-status': str(c.status), style: 'margin:8px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
    const ev = c.evidence && typeof c.evidence === 'object' ? c.evidence : {}; const cn = c.counts && typeof c.counts === 'object' ? c.counts : {};
    row.appendChild(el('h5', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${str(c.campaignKey)} · ${str(c.status)}${c.isPastDue ? ' · past due' : ''}`));
    row.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `Period ${dateOnly(c.period && c.period.startUtc)} to ${dateOnly(c.period && c.period.endUtc)}. ${Number(cn.itemCount) || 0} item(s): ${Number(cn.reviewableCount) || 0} reviewable, ${Number(cn.notReviewableCount) || 0} not reviewable. Evidence collected ${dateOnly(ev.collectedAtUtc)}, coverage ${str(ev.coverageOverall)}${ev.legacy ? ' (older format, indicative only)' : ''}.`));
    if (ev.coverageOverall && ev.coverageOverall !== 'COMPLETE') row.appendChild(el('p', { 'data-ft-state': 'PARTIAL', style: 'margin:0 0 4px 0;font-size:12px;' }, 'Partial: the evidence behind this campaign did not cover everything. Items the evidence cannot support are listed as not reviewable.'));
    const acts = el('div', { role: 'group', 'aria-label': 'Campaign actions' }); const out = el('div'); const keys = keyHolder('trn');
    const open = el('button', { type: 'button', style: BTN, 'data-ft-open-items': '1' }, 'Open items'); open.addEventListener('click', () => { void loadItems(c, null); }); acts.appendChild(open);
    for (const t of TRANSITIONS) {
      const b = el('button', { type: 'button', style: BTN, 'data-ft-transition': t.to }, t.label);
      guardSubmit(b, async () => {
        const ok = await confirmAction(row, { title: `${t.label}: ${str(c.campaignKey)}?`, lines: [t.verb + '.', 'Every change is recorded in the audit trail.'], confirmLabel: t.label });
        if (!ok) { resultLine(out, 'INVALID', 'Cancelled. Nothing was changed.'); return; }
        const body = { campaignId: c.campaignId, toStatus: t.to, reasonCode: t.reason, expectedVersion: c.version };
        const r = await invoke('ft_campTransition_v1', { ...body, requestId: keys.keyFor(body) });
        if (r && r.ok) { keys.clear(); resultLine(out, 'OK', `${str(c.campaignKey)} is now ${t.to.toLowerCase()}.`); await loadList(); return; }
        resultLine(out, formKind(r), explain(r, 'The change could not be made. Nothing was changed.'));
        if (stateOf(r) === 'STALE') await loadList();
      }, out);
      acts.appendChild(b);
    }
    row.append(acts, out);
    return row;
  };

  // ---- items of one campaign + assignment ----------------------------------------------------------------------------------------------------
  const loadItems = async (c: Record<string, any>, cursor: string | null): Promise<void> => {
    if (cursor === null) showState(itemsBox, 'LOADING', 'Loading items...');
    const r = await invoke('ft_campListItems_v1', cursor ? { campaignId: c.campaignId, limit: 25, cursor } : { campaignId: c.campaignId, limit: 25 });
    if (!(r && r.ok && r.data && Array.isArray(r.data.items))) { showState(itemsBox, stateOf(r), explain(r, 'The items could not be loaded.'), () => { void loadItems(c, cursor); }); return; }
    const items: Array<Record<string, any>> = r.data.items;
    if (cursor === null) { itemsBox.replaceChildren(el('h4', { style: 'margin:8px 0 2px 0;font-size:14px;' }, `Items of ${str(c.campaignKey)}`)); if (items.length === 0) { itemsBox.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: this campaign has no items you can see (the scope matched nothing, or items are still being prepared).')); return; } }
    itemsBox.querySelectorAll('[data-ft-more]').forEach((n) => n.remove());
    for (const it of items) itemsBox.appendChild(itemRow(c, it));
    if (typeof r.data.nextCursor === 'string') { const w = el('div', { 'data-ft-more': '1' }); w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;' }, 'Partial: more items exist than are shown.')); const b = el('button', { type: 'button', style: BTN }, 'Show more items'); const nc = r.data.nextCursor; b.addEventListener('click', () => { void loadItems(c, nc); }); w.appendChild(b); itemsBox.appendChild(w); }
  };

  const itemRow = (c: Record<string, any>, it: Record<string, any>): HTMLElement => {
    const row = el('div', { 'data-item': str(it.itemId), 'data-tier': str(it.tier), style: 'margin:6px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
    const a = it.assignee && typeof it.assignee === 'object' ? `${str(it.assignee.kind) === 'ROLE_SLOT' ? 'slot ' : 'person '}${str(it.assignee.ref, 24)}` : 'not assigned';
    const sup = it.evidenceSupport && typeof it.evidenceSupport === 'object' ? str(it.evidenceSupport.findingId, 60) : '';
    row.appendChild(el('h5', { style: 'margin:0 0 4px 0;font-size:13px;' }, `${sup || str(it.itemType)} · project ${str(it.projectId) || 'n/a'} · ${str(it.status)}${it.isOverdue ? ' · overdue' : ''}`));
    row.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, `Item ${shortId(it.itemId)} · ${a}${it.dueAtUtc ? ` · due ${dateOnly(it.dueAtUtc)}` : ''}${it.indicative ? ' · indicative only' : ''}`));
    if (it.reviewable === false) row.appendChild(el('p', { 'data-ft-state': 'PARTIAL', style: 'margin:0 0 4px 0;font-size:12px;' }, `Not reviewable on the stored evidence${Array.isArray(it.notReviewableReasons) && it.notReviewableReasons.length > 0 ? `: ${it.notReviewableReasons.filter((x: unknown) => typeof x === 'string').slice(0, 4).join(', ')}` : ''}.`));
    const acts = el('div', { role: 'group', 'aria-label': 'Item actions' }); const out = el('div');
    const review = el('button', { type: 'button', style: BTN, 'data-ft-review-item': '1' }, 'Review this item'); review.addEventListener('click', () => bus.select({ campaignId: str(c.campaignId, 80), campaign: c, item: it })); acts.appendChild(review);
    if (it.tier === 'FULL') {
      const as = el('button', { type: 'button', style: BTN, 'data-ft-assign-item': '1' }, 'Assign'); as.addEventListener('click', () => { if (row.querySelector('form')) return; assignForm(c, it, row); }); acts.appendChild(as);
    }
    row.append(acts, out); return row;
  };

  const assignForm = (c: Record<string, any>, it: Record<string, any>, row: HTMLElement): void => {
    const f = el('form', { novalidate: 'novalidate', 'data-ft-assign-form': '1' }); const keys = keyHolder('asg');
    const kind = el('select', { 'data-ft-assign-kind': '1', style: INPUT }); kind.append(el('option', { value: 'ROLE_SLOT' }, 'A role slot (no person is recorded)'), el('option', { value: 'ACTOR' }, 'A person (records who is accountable)'));
    const who = el('input', { 'data-ft-assign-who': '1', type: 'text', style: INPUT, placeholder: 'Role slot such as REVIEWER, or the reviewer\'s Jira account id' });
    const due = el('input', { 'data-ft-assign-due': '1', type: 'date', style: INPUT });
    const dueWhy = el('select', { 'data-ft-assign-due-why': '1', style: INPUT }); dueWhy.append(el('option', { value: 'DUE_DATE_EXTENDED' }, 'Due date extended'), el('option', { value: 'REVIEWER_UNAVAILABLE' }, 'Reviewer unavailable'), el('option', { value: 'SCOPE_CLARIFICATION' }, 'Scope clarification'));
    const go = el('button', { type: 'submit', style: BTN_PRIMARY }, 'Assign item'), cancel = el('button', { type: 'button', style: BTN }, 'Close'); cancel.addEventListener('click', () => f.remove());
    const out = el('div');
    f.append(field('Assign to', kind), field('Who', who), field('Due date (optional)', due), field('Reason for a due date', dueWhy), go, cancel, out); row.appendChild(f); f.addEventListener('submit', (e) => e.preventDefault());
    guardSubmit(go, async () => {
      const v = who.value.trim(); if (v === '') { resultLine(out, 'INVALID', 'Enter the role slot or the reviewer\'s account id.'); return; }
      const assignee = kind.value === 'ROLE_SLOT' ? { kind: 'ROLE_SLOT', slot: v.toUpperCase() } : { kind: 'ACTOR', accountId: v };
      const a: Record<string, unknown> = { itemId: it.itemId, assignee, expectedSeq: it.seq };
      if (due.value) { a.dueAtUtc = `${due.value}T00:00:00.000Z`; a.dueChangeReason = dueWhy.value; }
      const ok = await confirmAction(row, { title: `Assign item ${shortId(it.itemId)}?`, lines: [kind.value === 'ACTOR' ? 'A person is recorded as the accountable reviewer. If recording people is not enabled the server refuses.' : `The item goes to the ${v.toUpperCase()} slot.`, 'The previous assignment, if any, stays in the history.'], confirmLabel: 'Assign' });
      if (!ok) { resultLine(out, 'INVALID', 'Cancelled. Nothing was changed.'); return; }
      const body = { campaignId: c.campaignId, assignments: [a] };
      const r = await invoke('ft_campAssign_v1', { ...body, requestId: keys.keyFor(body) });
      const one = r && r.ok && r.data && r.data.result && Array.isArray(r.data.result.results) ? r.data.result.results[0] : null;
      if (one && one.ok) { keys.clear(); resultLine(out, 'OK', 'Assigned.'); await loadItems(c, null); return; }
      if (one) { resultLine(out, one.code === 'ITEM_SEQUENCE_CONFLICT' ? 'STALE' : stateOf({ ok: false, code: one.code }) === 'ERROR' ? 'INVALID' : stateOf({ ok: false, code: one.code }), explain({ ok: false, code: one.code }, 'The assignment was refused. Nothing was changed.')); if (one.code === 'ITEM_SEQUENCE_CONFLICT') await loadItems(c, null); return; }
      resultLine(out, formKind(r), explain(r, 'The assignment could not be made. Nothing was changed.'));
    }, out);
  };

  void loadTemplates().catch(() => { tplState = { state: 'ERROR', text: 'The templates could not be loaded.' }; drawCreate(); });
  void loadList().catch(() => showState(listBox, 'ERROR', 'The campaigns could not be loaded.', () => { void loadList(); }));
  return { reload: () => { void loadList().catch(() => showState(listBox, 'ERROR', 'The campaigns could not be loaded.', () => { void loadList(); })); } };
}
