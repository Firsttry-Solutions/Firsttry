/**
 * Inventory snapshots, comparison and file check (R77 backlog A3; matrix XP02/XP17; pain points P04 CMJ cannot export or compare snapshots, P06 backup fear). READ-ONLY screens over three existing keys:
 * ft_listInventorySnapshots_v1 (stored versions), ft_diffInventory_v1 (two stored versions, bounded and paged per section by the server) and ft_verifyInventoryDocument_v1 (integrity check of an
 * exported inventory file). RENDER AND CALL ONLY: who may read, the licence class, validation limits, what is comparable and what a hash proves are the server's; every refusal is shown in the server's
 * words. No call here writes anything, so there is no confirmation step; the file check states that nothing is stored. Text is always set as text, never as HTML.
 */
import { BTN, BTN_PRIMARY, el, explain, showState, stateOf, str, type GovInvoke, type ViewState } from './common';

const MAX_FILE_BYTES = 4 * 1024 * 1024;   // the server's own limit (MAX_DOCUMENT_BYTES); checked here only to avoid sending a file that cannot be accepted
const SECTIONS: ReadonlyArray<[string, string]> = [['fields', 'Fields'], ['trashedFields', 'Trashed fields'], ['groups', 'Groups'], ['groupCatalogue', 'Group catalogue'], ['issueTypes', 'Issue types'], ['schemes', 'Permission schemes']];
const VERIFY_TEXT: Readonly<Record<string, string>> = {
  DOCUMENT_SHAPE_INVALID: 'The file is not an inventory export.', DOCUMENT_HASH_MISMATCH: 'The file was changed after it was exported (its content no longer matches its hash).', RECORD_INVALID: 'The record inside the file is not valid.',
  PAYLOAD_INVALID: 'The inventory inside the file is not valid.', LIST_MISSING: 'A list that the record refers to is missing from the file.', LIST_HASH_MISMATCH: 'A list in the file does not match the hash recorded for it.', TOO_LARGE: 'The file is larger than the 4 MB limit.',
};
const COVERAGE_TEXT: Readonly<Record<string, string>> = { COMPLETE: 'Complete: every section was read in full', PARTIAL: 'Partial: at least one section was not read in full or not read', LEGACY_COVERAGE_NOT_RECORDED: 'Coverage not recorded (stored before coverage was kept); treat as not proven complete' };
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function mountInventoryPanel(host: HTMLElement, invoke: GovInvoke): { reload(): void } {
  host.setAttribute('data-ft-inventory-panel', '1');
  const root = el('section', { 'aria-labelledby': 'ft-inv-title', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-inv-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Inventory snapshots and comparison'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'Read-only. These screens show what FirstTry observed and stored; they change nothing in Jira. A snapshot or exported file is an observation, not a backup: it lists names, ids and counts, and cannot recreate configuration, automation or app data, and this app has no way to apply it to Jira.'));
  const listHost = el('div', { 'data-ft-inv-list': '1' }), diffHost = el('div', { 'data-ft-inv-diff': '1' }), verHost = el('div', { 'data-ft-inv-verify': '1' });
  root.append(listHost, diffHost, verHost); host.appendChild(root);

  let seqs: number[] = [];
  const guard = async <T,>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };

  // ---- 1. stored versions ----
  const loadList = async (): Promise<void> => {
    showState(listHost, 'LOADING', 'Loading the stored inventory versions...');
    const r = await guard(() => invoke('ft_listInventorySnapshots_v1', {}));
    const rows = r && r.ok === true && r.data && Array.isArray(r.data.snapshots) ? (r.data.snapshots as Array<Record<string, any>>).filter((x) => Number.isInteger(x && x.seq)) : null;
    if (!rows) { showState(listHost, stateOf(r), explain(r, 'The stored versions could not be loaded.'), () => { void loadList(); }); renderPickers(); return; }
    seqs = rows.map((x) => Number(x.seq)).sort((a, b) => a - b);
    const w = el('div'); w.appendChild(el('h4', { style: 'margin:6px 0 2px 0;font-size:14px;' }, 'Stored inventory versions'));
    const invalid = num(r.data.invalidEntries);
    if (r.data.truncated === true || invalid > 0) w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `Partial: ${r.data.truncated === true ? 'the list of versions is cut off. ' : ''}${invalid > 0 ? `${invalid} stored version(s) failed their integrity check and are not listed. ` : ''}Versions not shown are not counted as absent.`));
    if (rows.length === 0) w.appendChild(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing here yet: no inventory version has been stored. Take a snapshot from the inventory toolbar; comparison needs two versions.'));
    else {
      const t = el('table', { 'aria-label': 'Stored inventory versions', style: 'border-collapse:collapse;font-size:12px;width:100%;' }), hr = el('tr');
      for (const h of ['Version', 'Stored (UTC)', 'Coverage', 'Content hash']) hr.appendChild(el('th', { scope: 'col', style: 'text-align:left;padding:4px 6px;border-bottom:1px solid var(--ft-border-strong);' }, h)); t.appendChild(el('thead')).appendChild(hr);
      const tb = el('tbody'); for (const x of [...rows].sort((a, b) => num(a.seq) - num(b.seq))) { const tr = el('tr', { 'data-ft-inv-version': String(num(x.seq)) }); for (const v of [String(num(x.seq)), str(x.createdAtUtc, 30), COVERAGE_TEXT[str(x.coverageLabel, 40)] ?? 'Coverage not recorded (stored before coverage was kept); treat as not proven complete', str(x.contentHash, 64).slice(0, 16)]) tr.appendChild(el('td', { style: 'padding:4px 6px;border-bottom:1px solid var(--ft-border-strong);vertical-align:top;' }, v)); tb.appendChild(tr); }
      t.appendChild(tb); w.appendChild(t);
    }
    const rf = el('button', { type: 'button', style: BTN }, 'Refresh versions'); rf.addEventListener('click', () => { void loadList(); }); w.appendChild(rf);
    listHost.replaceChildren(w); renderPickers();
  };

  // ---- 2. compare two stored versions ----
  const fromSel = el('select', { id: 'ft-inv-from', 'data-ft-inv-from': '1' }), toSel = el('select', { id: 'ft-inv-to', 'data-ft-inv-to': '1' });
  const cmpBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-inv-compare': '1' }, 'Compare'); const cmpOut = el('div', { 'aria-live': 'polite', 'data-ft-inv-result': '1' });
  const opt = (s: Element, n: number): void => { const o = el('option', { value: String(n) }, `Version ${n}`); s.appendChild(o); };
  const renderPickers = (): void => {
    const keepFrom = (fromSel as HTMLSelectElement).value, keepTo = (toSel as HTMLSelectElement).value;
    fromSel.replaceChildren(); toSel.replaceChildren(); for (const n of seqs) { opt(fromSel, n); opt(toSel, n); }
    if (seqs.length >= 2) { (fromSel as HTMLSelectElement).value = seqs.includes(Number(keepFrom)) ? keepFrom : String(seqs[seqs.length - 2]); (toSel as HTMLSelectElement).value = seqs.includes(Number(keepTo)) ? keepTo : String(seqs[seqs.length - 1]); }
    const few = seqs.length < 2; (cmpBtn as HTMLButtonElement).disabled = few; fromSel.toggleAttribute('disabled', few); toSel.toggleAttribute('disabled', few);
    if (few) cmpOut.replaceChildren(el('p', { 'data-ft-state': 'EMPTY', role: 'status', style: 'font-size:12px;' }, 'Nothing to compare yet: at least two stored versions are needed.'));
  };
  const picker = el('div', { role: 'group', 'aria-labelledby': 'ft-inv-cmp-title' });
  picker.appendChild(el('h4', { id: 'ft-inv-cmp-title', style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Compare two stored versions'));
  for (const [id, label, sel] of [['ft-inv-from', 'From (older)', fromSel], ['ft-inv-to', 'To (newer)', toSel]] as const) { const w = el('div', { style: 'display:inline-block;margin:2px 12px 2px 0;' }); w.appendChild(el('label', { for: id, style: 'display:block;font-size:13px;font-weight:600;' }, label)); w.appendChild(sel); picker.appendChild(w); }
  picker.append(cmpBtn, cmpOut); diffHost.appendChild(picker);

  const entryText = (e: Record<string, any>): string => {
    const kind = str(e.kind, 10), nm = str(e.name, 200);
    if (kind === 'CHANGED') return `Changed: ${str(e.id, 120)}${e.renamed ? ' (renamed: same id, new name)' : ''} - differs in ${(Array.isArray(e.changes) ? e.changes : []).map((c: unknown) => str(c, 40)).join(', ') || 'an attribute'}`;
    const rec = e.possibleRecreation && Array.isArray(e.possibleRecreation.counterpartIds) ? ` (candidate: same name as ${e.possibleRecreation.counterpartIds.map((c: unknown) => str(c, 60)).join(', ')}; not confirmed to be the same object)` : '';
    return `${kind === 'ADDED' ? 'Added' : 'Removed'}: ${nm} [${str(e.id, 120)}]${rec}`;
  };
  const listOf = (title: string, items: string[]): HTMLElement => { const d = el('div'); d.appendChild(el('p', { style: 'font-size:12px;font-weight:600;margin:4px 0 0 0;' }, title)); const ul = el('ul', { style: 'margin:2px 0 2px 18px;padding:0;font-size:12px;' }); for (const t of items) ul.appendChild(el('li', {}, t)); d.appendChild(ul); return d; };
  const legacyEntry = (kind: 'ADDED' | 'REMOVED', x: any): Record<string, any> => (typeof x === 'string' ? { kind, id: x, name: x } : { kind, id: x && x.id, name: x && x.name });

  const renderSection = (key: string, label: string, s: Record<string, any>, from: number, to: number): HTMLElement => {
    const w = el('div', { 'data-ft-inv-section': key, 'data-ft-state': s && s.status === 'COMPARED' ? 'READY' : 'NOT_COMPARABLE', style: 'margin:6px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
    w.appendChild(el('h5', { style: 'margin:0 0 2px 0;font-size:13px;' }, label));
    if (!s || s.status !== 'COMPARED') { w.appendChild(el('p', { role: 'status', style: 'font-size:12px;margin:2px 0;' }, `Not compared: ${str(s && s.reason, 80) || 'not complete on both sides'}. No change is inferred from missing data.`)); return w; }
    const c = s.counts || {};
    w.appendChild(el('p', { 'data-ft-inv-counts': '1', style: 'font-size:12px;margin:2px 0;' }, `${num(c.added)} added, ${num(c.removed)} removed, ${num(c.changed)} changed (${num(c.renamed)} renamed by id, ${num(c.possibleRecreations)} same-name removed+added candidate(s)).`));
    const body = el('div'); w.appendChild(body);
    const shown = (Array.isArray(s.added) ? s.added.length : 0) + (Array.isArray(s.removed) ? s.removed.length : 0) + (Array.isArray(s.changed) ? s.changed.length : 0);
    if (shown === 0) body.appendChild(el('p', { 'data-ft-state': 'EMPTY', style: 'font-size:12px;margin:2px 0;' }, 'No difference observed in this section.'));
    else { for (const [t, k, arr] of [['Added', 'ADDED', s.added], ['Removed', 'REMOVED', s.removed]] as const) if (Array.isArray(arr) && arr.length) body.appendChild(listOf(t, arr.map((x: any) => entryText(legacyEntry(k, x))))); if (Array.isArray(s.changed) && s.changed.length) body.appendChild(listOf('Changed', s.changed.map((x: any) => entryText({ kind: 'CHANGED', id: x.id, changes: x.changes, renamed: Array.isArray(x.changes) && x.changes.includes('name') })))); }
    if (s.truncated === true) {
      body.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, 'Partial: only the first entries of each list are shown here. Open the full list to page through every entry.'));
      const more = el('button', { type: 'button', 'data-ft-inv-open-all': key, style: BTN }, `Open full ${label.toLowerCase()} list`); more.addEventListener('click', () => { void pageSection(key, label, from, to, body, 'c1.0', true); }); body.appendChild(more);
    }
    if (s.semantic && Array.isArray(s.semantic.recreationCandidates) && s.semantic.recreationCandidates.length) body.appendChild(listOf(str(s.semantic.recreationLabel, 200) || 'Candidates', s.semantic.recreationCandidates.map((x: any) => `${str(x.name, 120)}: removed ${(x.removedIds || []).map((i: unknown) => str(i, 60)).join(', ')} / added ${(x.addedIds || []).map((i: unknown) => str(i, 60)).join(', ')}`)));
    return w;
  };

  const pageSection = async (key: string, label: string, from: number, to: number, into: HTMLElement, cursor: string, first: boolean): Promise<void> => {
    if (first) showState(into, 'LOADING', 'Loading the full list...');
    const r = await guard(() => invoke('ft_diffInventory_v1', { fromSeq: from, toSeq: to, section: key, limit: 50, cursor }));
    const page = r && r.ok === true && r.data && r.data.page && Array.isArray(r.data.page.items) ? r.data.page : null;
    if (!page) { showState(into, staleOr(r), explain(r, 'The list could not be loaded.'), () => { void pageSection(key, label, from, to, into, cursor, first); }); return; }
    let ul = into.querySelector<HTMLElement>(`[data-ft-inv-page-list="${key}"]`);
    if (first || !ul) { into.replaceChildren(el('p', { style: 'font-size:12px;margin:2px 0;' }, `${label}: ${num(page.total)} entr${num(page.total) === 1 ? 'y' : 'ies'} in order added, removed, changed.`)); ul = el('ul', { 'data-ft-inv-page-list': key, style: 'margin:2px 0 2px 18px;padding:0;font-size:12px;' }); into.appendChild(ul); }
    for (const e of page.items as Array<Record<string, any>>) ul.appendChild(el('li', { 'data-ft-inv-entry': str(e.kind, 10) }, entryText(e)));
    into.querySelectorAll('[data-ft-inv-next]').forEach((n) => n.remove());
    if (typeof page.nextCursor === 'string') { const nb = el('button', { type: 'button', 'data-ft-inv-next': key, style: BTN }, `Load more (${ul.childElementCount} of ${num(page.total)})`); nb.addEventListener('click', () => { nb.disabled = true; void pageSection(key, label, from, to, into, String(page.nextCursor), false); }); into.appendChild(nb); }
    else into.appendChild(el('p', { 'data-ft-inv-end': key, style: 'font-size:12px;margin:2px 0;' }, 'End of list.'));
  };
  /** SNAPSHOT_NOT_FOUND means the picked version is gone or was never stored: the screen is out of date, not the server wrong. */
  const staleOr = (r: any): ViewState => (r && r.code === 'SNAPSHOT_NOT_FOUND' ? 'STALE' : stateOf(r));

  const compare = async (): Promise<void> => {
    const from = Number((fromSel as HTMLSelectElement).value), to = Number((toSel as HTMLSelectElement).value);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from >= to) { showState(cmpOut, 'ERROR', 'Choose an older version in "From" and a newer one in "To".'); return; }
    showState(cmpOut, 'LOADING', `Comparing version ${from} with version ${to}...`); (cmpBtn as HTMLButtonElement).disabled = true;
    const r = await guard(() => invoke('ft_diffInventory_v1', { fromSeq: from, toSeq: to, limit: 50 })); (cmpBtn as HTMLButtonElement).disabled = seqs.length < 2;
    if (!(r && r.ok === true && r.data && typeof r.data === 'object' && r.data.fields)) {
      const st = staleOr(r); showState(cmpOut, st, st === 'STALE' ? 'One of the chosen versions is no longer stored. The list of versions was reloaded; choose again.' : explain(r, 'The comparison could not be made.'), st === 'ERROR' ? () => { void compare(); } : undefined);
      if (st === 'STALE') void loadList(); return;
    }
    const d = r.data; const w = el('div', { 'data-ft-state': 'READY' });
    w.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:4px 0;' }, `Version ${num(d.fromSeq)} compared with version ${num(d.toSeq)}.`));
    if (d.accounts && d.accounts.status === 'COMPARED' && d.accounts.delta) w.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Accounts (counts only): ${num(d.accounts.delta.total) >= 0 ? '+' : ''}${num(d.accounts.delta.total)} total, ${num(d.accounts.delta.active) >= 0 ? '+' : ''}${num(d.accounts.delta.active)} active, ${num(d.accounts.delta.inactive) >= 0 ? '+' : ''}${num(d.accounts.delta.inactive)} inactive.`));
    else w.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Accounts: not compared (not complete on both sides).'));
    const trunc = d.paging && Array.isArray(d.paging.truncatedSections) ? d.paging.truncatedSections.length : 0;
    if (trunc > 0) w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `Partial: ${trunc} section(s) have more entries than are shown; open the full list of each.`));
    for (const [key, label] of SECTIONS) w.appendChild(renderSection(key, label, d[key], from, to));
    w.appendChild(el('p', { 'data-ft-inv-statement': '1', style: 'font-size:12px;margin:4px 0;' }, str(d.statement, 500)));
    if (Array.isArray(d.notEvaluated) && d.notEvaluated.length) { const det = el('details', { 'data-ft-inv-not-evaluated': '1' }); det.appendChild(el('summary', { style: 'font-size:12px;cursor:pointer;' }, 'What this comparison does not evaluate')); det.appendChild(listOf('Not evaluated', d.notEvaluated.map((x: any) => `${str(x.what, 120)}: ${str(x.why, 240)}`))); w.appendChild(det); }
    w.appendChild(el('p', { style: 'font-size:11px;margin:2px 0;' }, `Comparison hash ${str(d.diffHash, 64).slice(0, 16)}`));
    cmpOut.replaceChildren(w);
  };
  cmpBtn.addEventListener('click', () => { void compare().catch(() => { showState(cmpOut, 'ERROR', 'The comparison did not complete.', () => { void compare(); }); (cmpBtn as HTMLButtonElement).disabled = seqs.length < 2; }); });

  // ---- 3. check an exported file ----
  const vForm = el('div', { role: 'group', 'aria-labelledby': 'ft-inv-ver-title' }); vForm.appendChild(el('h4', { id: 'ft-inv-ver-title', style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Check an exported inventory file'));
  vForm.appendChild(el('p', { id: 'ft-inv-ver-hint', style: 'font-size:12px;margin:0 0 4px 0;' }, 'Choose a file exported from the inventory toolbar. It is sent to FirstTry to be checked, and nothing is stored or changed. The check proves the file is internally consistent and unchanged since export; it does not prove who made it.'));
  vForm.appendChild(el('label', { for: 'ft-inv-file', style: 'display:block;font-size:13px;font-weight:600;' }, 'Inventory file (.json)'));
  const file = el('input', { type: 'file', id: 'ft-inv-file', accept: '.json,application/json', 'aria-describedby': 'ft-inv-ver-hint', 'data-ft-inv-file': '1' }); const vBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-inv-check': '1' }, 'Check file'); const vOut = el('div', { 'aria-live': 'polite', 'data-ft-inv-check-result': '1' });
  vForm.append(file, vBtn, vOut); verHost.appendChild(vForm);
  const readText = (f: File): Promise<string> => new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result ?? '')); fr.onerror = () => reject(new Error('read')); fr.readAsText(f); });
  const check = async (): Promise<void> => {
    const f = (file as HTMLInputElement).files && (file as HTMLInputElement).files![0];
    if (!f) { showState(vOut, 'ERROR', 'Choose a file first.'); return; }
    if (f.size > MAX_FILE_BYTES) { showState(vOut, 'ERROR', VERIFY_TEXT.TOO_LARGE); return; }
    showState(vOut, 'LOADING', 'Checking the file...'); (vBtn as HTMLButtonElement).disabled = true;
    try {
      let doc: unknown; try { doc = JSON.parse(await readText(f)); } catch { showState(vOut, 'ERROR', 'That file is not valid JSON, so it cannot be an inventory export. Nothing was sent.'); return; }
      const r = await guard(() => invoke('ft_verifyInventoryDocument_v1', { document: doc }));
      if (!(r && r.ok === true && r.data && typeof r.data.ok === 'boolean')) { const st = stateOf(r); showState(vOut, st, explain(r, 'The file could not be checked.'), st === 'ERROR' ? () => { void check(); } : undefined); return; }
      const d = r.data;
      if (d.ok === false) { const w = el('div', { 'data-ft-state': 'VERIFY_FAILED', role: 'alert' }); w.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:4px 0;' }, `Check failed: ${VERIFY_TEXT[str(d.code, 40)] ?? str(d.code, 40)}`)); if (str(d.detail, 60)) w.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Detail: ${str(d.detail, 60)}`)); w.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Do not rely on this file.')); vOut.replaceChildren(w); return; }
      const w = el('div', { 'data-ft-state': 'READY', role: 'status' });
      w.appendChild(el('p', { style: 'font-size:13px;font-weight:600;margin:4px 0;' }, 'Check passed: the file is internally consistent and unchanged since export.'));
      w.appendChild(el('p', { 'data-ft-inv-match': '1', style: 'font-size:12px;margin:2px 0;' }, Number.isInteger(d.matchesStoredVersion) ? `It matches stored version ${num(d.matchesStoredVersion)} on this site.` : 'It does not match any version stored on this site (it may come from another site, or the version was never stored here). That is not an error.'));
      w.appendChild(el('p', { style: 'font-size:11px;margin:2px 0;' }, `Record hash ${str(d.recordContentHash, 64).slice(0, 16)}`)); vOut.replaceChildren(w);
    } finally { (vBtn as HTMLButtonElement).disabled = false; }
  };
  vBtn.addEventListener('click', () => { void check().catch(() => { showState(vOut, 'ERROR', 'The check did not complete. Nothing was stored.'); (vBtn as HTMLButtonElement).disabled = false; }); });

  // ---- 4. migration readiness / post-migration check from two exported files (B12) ----
  const mHost = el('div', { 'data-ft-inv-migration': '1', role: 'group', 'aria-labelledby': 'ft-inv-mig-title' }); mHost.appendChild(el('h4', { id: 'ft-inv-mig-title', style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Migration readiness: compare two exported files'));
  mHost.appendChild(el('p', { id: 'ft-inv-mig-hint', style: 'font-size:12px;margin:0 0 4px 0;' }, 'Choose the file exported BEFORE (or from the source site) and the file exported AFTER (or from the target site). Both are checked first, then compared by name. Ids differ per site and are never matched; a shared name is a suggestion, not proof. Nothing is stored or changed.'));
  const mkFile = (id: string, label: string, attr: string): HTMLElement => { const w = el('div', { style: 'margin:2px 0;' }); w.appendChild(el('label', { for: id, style: 'display:block;font-size:13px;font-weight:600;' }, label)); w.appendChild(el('input', { type: 'file', id, accept: '.json,application/json', 'aria-describedby': 'ft-inv-mig-hint', [attr]: '1' })); return w; };
  const mSrc = mkFile('ft-inv-mig-src', 'File exported before / from the source site', 'data-ft-inv-mig-src'), mTgt = mkFile('ft-inv-mig-tgt', 'File exported after / from the target site', 'data-ft-inv-mig-tgt');
  const mBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-inv-mig-go': '1' }, 'Check readiness'); const mOut = el('div', { 'aria-live': 'polite', 'data-ft-inv-mig-result': '1' });
  mHost.append(mSrc, mTgt, mBtn, mOut); verHost.appendChild(mHost);
  const mig = async (): Promise<void> => {
    const fs = [mSrc, mTgt].map((w) => { const i = w.querySelector('input') as HTMLInputElement; return i.files && i.files[0]; });
    if (!fs[0] || !fs[1]) { showState(mOut, 'ERROR', 'Choose both files first.'); return; }
    if (fs[0].size + fs[1].size > MAX_FILE_BYTES) { showState(mOut, 'ERROR', 'The two files together are larger than the 4 MB limit.'); return; }
    showState(mOut, 'LOADING', 'Checking both files and comparing them...'); (mBtn as HTMLButtonElement).disabled = true;
    try {
      let a: unknown, b: unknown; try { a = JSON.parse(await readText(fs[0])); b = JSON.parse(await readText(fs[1])); } catch { showState(mOut, 'ERROR', 'A chosen file is not valid JSON, so it cannot be an inventory export. Nothing was sent.'); return; }
      const r = await guard(() => invoke('ft_compareInventoryDocument_v1', { document: a, targetDocument: b }));
      const rd = r && r.ok === true && r.data && r.data.readiness && Array.isArray(r.data.readiness.sections) ? r.data.readiness : null;
      if (!rd) {
        if (r && r.code === 'DOCUMENT_INVALID') { const which = Array.isArray(r.reasons) && r.reasons[0] === 'TARGET' ? 'The "after" file' : 'The "before" file'; const code = str(Array.isArray(r.reasons) ? r.reasons[r.reasons.length - 1] : '', 40); showState(mOut, 'ERROR', `${which} failed the check: ${VERIFY_TEXT[code] ?? (code || 'it is not a valid export')} Do not rely on it; nothing was compared.`); return; }
        const st = stateOf(r); showState(mOut, st, explain(r, 'The files could not be compared.'), st === 'ERROR' ? () => { void mig(); } : undefined); return;
      }
      const w = el('div', { 'data-ft-state': 'READY' }); const sm = rd.summary || {};
      w.appendChild(el('p', { 'data-ft-inv-mig-summary': '1', style: 'font-size:13px;font-weight:600;margin:4px 0;' }, `${num(sm.sectionsCompared)} section(s) compared, ${num(sm.sectionsNotComparable)} not comparable; ${num(sm.missingInTarget)} name(s) in the "before" file are missing in the "after" file; ${num(sm.ambiguousMappings)} ambiguous mapping(s).`));
      if (num(sm.sectionsNotComparable) > 0) w.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, 'Partial: a section that was not complete in either file is not compared; no result is inferred for it.'));
      for (const x of rd.sections as Array<Record<string, any>>) {
        const sec = el('div', { 'data-ft-inv-mig-section': str(x.dataset, 60), 'data-ft-state': x.state === 'COMPARED' ? 'READY' : 'NOT_COMPARABLE', style: 'margin:6px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
        sec.appendChild(el('h5', { style: 'margin:0 0 2px 0;font-size:13px;' }, str(x.dataset, 60)));
        if (x.state !== 'COMPARED') { sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Not compared: ${str(x.reason, 80)}. No result is inferred from missing data.`)); w.appendChild(sec); continue; }
        sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `${num(x.sourceCount)} before, ${num(x.targetCount)} after; ${num(x.matchedNames)} name(s) on both sides, ${num(x.missingInTargetCount)} missing after, ${num(x.unexpectedInTargetCount)} new after.`));
        if (Array.isArray(x.missingInTarget) && x.missingInTarget.length) sec.appendChild(listOf('Missing in the "after" file', x.missingInTarget.map((n: unknown) => str(n, 200))));
        const amb = (Array.isArray(x.suggestions) ? x.suggestions : []).filter((m: any) => m.mapping === 'AMBIGUOUS' || m.typeDiffers === true);
        if (amb.length) sec.appendChild(listOf('Check these name matches by hand', amb.map((m: any) => `${str(m.name, 120)}: ${m.mapping === 'AMBIGUOUS' ? 'several objects share this name' : 'same name but a different type'} (before ${(m.sourceIds || []).map((i: unknown) => str(i, 60)).join(', ')}; after ${(m.targetIds || []).map((i: unknown) => str(i, 60)).join(', ')})`)));
        if (x.truncated === true) sec.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, 'Partial: only the first 200 entries of each list are shown; the counts above are complete.'));
        w.appendChild(sec);
      }
      w.appendChild(el('p', { 'data-ft-inv-mig-statement': '1', style: 'font-size:12px;margin:4px 0;' }, str(rd.statement, 500)));
      if (Array.isArray(rd.notEvaluated) && rd.notEvaluated.length) { const det = el('details', { 'data-ft-inv-mig-not-evaluated': '1' }); det.appendChild(el('summary', { style: 'font-size:12px;cursor:pointer;' }, 'What this check does not evaluate')); det.appendChild(listOf('Not evaluated', rd.notEvaluated.map((x: any) => `${str(x.dataset, 120)}: ${str(x.missing, 240)}`))); w.appendChild(det); }
      mOut.replaceChildren(w);
    } finally { (mBtn as HTMLButtonElement).disabled = false; }
  };
  mBtn.addEventListener('click', () => { void mig().catch(() => { showState(mOut, 'ERROR', 'The check did not complete. Nothing was stored.'); (mBtn as HTMLButtonElement).disabled = false; }); });

  // ---- 5. where is this group used (CR-04) ----
  const gHost = el('div', { 'data-ft-inv-group': '1', role: 'group', 'aria-labelledby': 'ft-inv-grp-title' }); gHost.appendChild(el('h4', { id: 'ft-inv-grp-title', style: 'margin:10px 0 2px 0;font-size:14px;' }, 'Where is this group used?'));
  gHost.appendChild(el('p', { id: 'ft-inv-grp-hint', style: 'font-size:12px;margin:0 0 4px 0;' }, 'Read-only. Shows where the group appears in the permission schemes that were collected, and names the places that are not scanned. Run a full collection first.'));
  gHost.appendChild(el('label', { for: 'ft-inv-grp-name', style: 'display:block;font-size:13px;font-weight:600;' }, 'Group name (exact)'));
  const gIn = el('input', { type: 'text', id: 'ft-inv-grp-name', maxlength: '256', autocomplete: 'off', 'aria-describedby': 'ft-inv-grp-hint', 'data-ft-inv-group-name': '1', style: 'padding:4px 6px;border:1px solid var(--ft-border-strong);border-radius:3px;font-size:13px;max-width:320px;width:100%;box-sizing:border-box;' }); const gBtn = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-inv-group-go': '1' }, 'Show usage'); const gOut = el('div', { 'aria-live': 'polite', 'data-ft-inv-group-result': '1' });
  gHost.append(gIn, gBtn, gOut); verHost.appendChild(gHost);
  const groupGo = async (): Promise<void> => {
    const name = (gIn as HTMLInputElement).value.trim(); if (name.length < 1 || name.length > 256) { showState(gOut, 'ERROR', 'Enter the exact group name (1 to 256 characters).'); return; }
    showState(gOut, 'LOADING', 'Looking up the group...'); (gBtn as HTMLButtonElement).disabled = true;
    try {
      const r = await guard(() => invoke('ft_getDependencyImpact_v1', { kind: 'GROUP', name }));
      if (!(r && r.ok === true && r.data)) { const st = stateOf(r); showState(gOut, st, explain(r, 'The usage could not be loaded.'), st === 'ERROR' ? () => { void groupGo(); } : undefined); return; }
      const d = r.data; if (d.status !== 'OK' || !d.impact) { showState(gOut, 'UNAVAILABLE', 'No collected permission data yet. Run a full collection first; nothing is shown from missing data.'); return; }
      const u = d.impact.usage; const w = el('div', { 'data-ft-state': 'READY' });
      if (!u || !Array.isArray(u.surfaces)) { showState(gOut, 'ERROR', 'The usage view is not available.'); return; }
      for (const sf of u.surfaces as Array<Record<string, any>>) {
        const sec = el('div', { 'data-ft-inv-surface': str(sf.surface, 80), 'data-ft-state': sf.state === 'OBSERVED' ? 'READY' : 'PARTIAL', style: 'margin:6px 0;padding:6px;border:1px solid var(--ft-border);border-radius:3px;' });
        sec.appendChild(el('h5', { style: 'margin:0 0 2px 0;font-size:13px;' }, str(sf.surface, 80)));
        if (sf.state !== 'OBSERVED') sec.appendChild(el('p', { 'data-ft-state': 'PARTIAL', role: 'status', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `Incomplete: ${num(sf.projectsNotEvaluated)} project(s) could not be evaluated, so this list may be missing entries.`));
        if (num(sf.count) === 0) sec.appendChild(el('p', { 'data-ft-state': 'EMPTY', style: 'font-size:12px;margin:2px 0;' }, `Not found on this surface${sf.state === 'OBSERVED' ? '' : ' among the projects that were evaluated'}. That does not mean the group is unused elsewhere.`));
        else { sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `${num(sf.count)} grant(s) in ${num(sf.projectCount)} project(s) across ${num(sf.schemeCount)} scheme(s).`)); sec.appendChild(listOf('Grants', (sf.items as any[]).map((i) => `${str(i.permission, 12)}: project ${str(i.projectKey, 40)} (scheme ${str(i.schemeName, 120)}; path: ${str(i.via, 80) === 'direct' ? 'granted directly in the scheme' : `through ${str(i.via, 80).replace(/^role:/, 'project role ')}`})`))); if (sf.truncated === true) sec.appendChild(el('p', { 'data-ft-state': 'PARTIAL', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, 'Partial: only the first 100 are listed; the counts above are complete.')); }
        w.appendChild(sec);
      }
      w.appendChild(listOf(`Not scanned (${num(u.coverage && u.coverage.surfacesScanned)} of ${num(u.coverage && u.coverage.surfacesKnown)} known places were scanned)`, (Array.isArray(u.notScanned) ? u.notScanned : []).map((x: any) => `${str(x.surface, 120)}: ${str(x.why, 200)}`)));
      w.appendChild(el('p', { 'data-ft-inv-group-statement': '1', style: 'font-size:12px;margin:4px 0;' }, str(u.statement, 400))); gOut.replaceChildren(w);
    } finally { (gBtn as HTMLButtonElement).disabled = false; }
  };
  gBtn.addEventListener('click', () => { void groupGo().catch(() => { showState(gOut, 'ERROR', 'The lookup did not complete.'); (gBtn as HTMLButtonElement).disabled = false; }); });

  renderPickers(); void loadList().catch(() => showState(listHost, 'ERROR', 'The stored versions could not be loaded.', () => { void loadList(); }));
  return { reload: () => { void loadList(); } };
}
