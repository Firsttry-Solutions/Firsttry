/**
 * Review toolbar (R68 objective 4000): a view picker (built-in and saved views, server-built), a save form (name plus review checkboxes from the server's catalogue), and buttons for the inventory
 * file, the before/after report and the file comparison. RENDER ONLY: names, review lists and limits come from the server; every action is an injected handler; text is set as text. Accessibility: a
 * fieldset with legends, labelled native controls (select, checkboxes, text input, file input, buttons), a polite status. Nothing is uploaded by the page itself.
 */
export interface ViewView { readonly name: string; readonly reviews: ReadonlyArray<{ readonly id: string; readonly key: string; readonly title: string }> }
export interface ViewsModel { readonly builtIn: readonly ViewView[]; readonly saved: readonly ViewView[]; readonly catalogue: ReadonlyArray<{ readonly id: string; readonly title: string }>; readonly seq: number }
export interface ToolbarHandlers { onShow(view: ViewView): void; onSave(name: string, reviewIds: string[], expectedSeq: number): void; onDownloadSnapshot(): void; onDownloadReport(): void; onCompareFile(text: string): void; onPlan(kind: string, name: string, action: string): void; onProject(key: string, asText: boolean): void; onSupport(): void; onReport(asJson: boolean, projectKeys: string[]): void; onSearch(query: string): void; onDocumentation(asJson: boolean): void; onExtended?(collect: boolean): void; onAttribution?(collect: boolean): void }
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 8px 4px 0;';
const isView = (v: unknown): v is ViewView => !!v && typeof v === 'object' && typeof (v as ViewView).name === 'string' && Array.isArray((v as ViewView).reviews) && (v as ViewView).reviews.every((r) => r && typeof r.id === 'string' && typeof r.key === 'string' && typeof r.title === 'string');
export const isViewsModel = (m: unknown): m is ViewsModel => !!m && typeof m === 'object' && Array.isArray((m as ViewsModel).builtIn) && (m as ViewsModel).builtIn.length > 0 && (m as ViewsModel).builtIn.every(isView)
  && Array.isArray((m as ViewsModel).saved) && (m as ViewsModel).saved.every(isView) && Array.isArray((m as ViewsModel).catalogue) && (m as ViewsModel).catalogue.every((c) => c && typeof c.id === 'string' && typeof c.title === 'string') && Number.isInteger((m as ViewsModel).seq);

/** Returns null for a malformed model: nothing is rendered rather than something invented. `status` is the element the caller updates. */
export function renderReviewToolbar(m: unknown, h: ToolbarHandlers): { root: HTMLElement; status: HTMLElement } | null {
  if (!isViewsModel(m)) return null;
  const root = el('fieldset', { 'data-ft-review-toolbar': '1', style: 'margin:8px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;' });
  root.appendChild(el('legend', {}, 'Administrator reviews'));
  const views = [...m.builtIn, ...m.saved];
  const label = el('label', { for: 'ft-rt-view' }, 'View: '); const select = el('select', { id: 'ft-rt-view' });
  views.forEach((v, k) => { const o = el('option', { value: String(k) }, `${v.name}${k >= m.builtIn.length ? ' (saved)' : ''}`); select.appendChild(o); });
  const show = el('button', { type: 'button', style: BTN }, 'Show reviews'); show.addEventListener('click', () => h.onShow(views[Number(select.value)] ?? views[0]));
  root.append(label, select, show);
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:4px 0;font-size:12px;' });
  const save = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); save.appendChild(el('legend', {}, 'Save a view'));
  const nameLabel = el('label', { for: 'ft-rt-name' }, 'Name: '); const name = el('input', { id: 'ft-rt-name', type: 'text', maxlength: '40' });
  save.append(nameLabel, name);
  const boxes: Array<{ id: string; box: HTMLInputElement }> = [];
  for (const c of m.catalogue) { const w = el('label', { style: 'margin-left:10px;white-space:nowrap;' }); const b = el('input', { type: 'checkbox', value: c.id }); w.append(b, document.createTextNode(` ${c.title}`)); save.appendChild(w); boxes.push({ id: c.id, box: b }); }
  const saveBtn = el('button', { type: 'button', style: BTN }, 'Save view'); saveBtn.addEventListener('click', () => h.onSave(name.value.trim(), boxes.filter((x) => x.box.checked).map((x) => x.id), m.seq));
  save.appendChild(saveBtn); root.appendChild(save);
  const plan = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); plan.appendChild(el('legend', {}, 'Plan a change (dry run, nothing is changed)'));
  const kLabel = el('label', { for: 'ft-rt-pkind' }, 'Object: '); const kSel = el('select', { id: 'ft-rt-pkind' });
  for (const [v, t] of [['SCHEME', 'Permission scheme'], ['GROUP', 'Group'], ['ROLE', 'Project role'], ['FIELD', 'Field'], ['ISSUE_TYPE', 'Issue type']]) kSel.appendChild(el('option', { value: v }, t));
  const nLabel = el('label', { for: 'ft-rt-pname', style: 'margin-left:8px;' }, 'Name or id: '); const nIn = el('input', { id: 'ft-rt-pname', type: 'text', maxlength: '256' });
  const aLabel = el('label', { for: 'ft-rt-pact', style: 'margin-left:8px;' }, 'Change: '); const aSel = el('select', { id: 'ft-rt-pact' }); aSel.appendChild(el('option', { value: 'MODIFY' }, 'Modify')); aSel.appendChild(el('option', { value: 'REMOVE' }, 'Remove'));
  const pBtn = el('button', { type: 'button', style: BTN }, 'Show plan'); pBtn.addEventListener('click', () => h.onPlan(kSel.value, nIn.value.trim(), aSel.value));
  plan.append(kLabel, kSel, nLabel, nIn, aLabel, aSel, pBtn); root.appendChild(plan);
  const proj = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); proj.appendChild(el('legend', {}, 'Review one project'));
  const pkLabel = el('label', { for: 'ft-rt-pkey' }, 'Project key: '); const pkIn = el('input', { id: 'ft-rt-pkey', type: 'text', maxlength: '10', autocomplete: 'off', 'aria-describedby': 'ft-rt-pkey-help' });
  const pkHelp = el('span', { id: 'ft-rt-pkey-help', style: 'font-size:12px;margin-left:6px;' }, 'For example ABC. Letters, digits and underscore; starts with a letter.');
  const askProject = (asText: boolean) => { const k = pkIn.value.trim(); if (!/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(k)) { status.textContent = 'Enter a project key of 2 to 10 characters. It starts with a letter and uses letters, digits or underscore.'; pkIn.setAttribute('aria-invalid', 'true'); pkIn.focus(); return; } pkIn.removeAttribute('aria-invalid'); h.onProject(k, asText); };
  const pkBtn = el('button', { type: 'button', style: BTN }, 'Show project review'); pkBtn.addEventListener('click', () => askProject(false));
  const pkTxt = el('button', { type: 'button', style: BTN }, 'Download project review (text)'); pkTxt.addEventListener('click', () => askProject(true));
  pkIn.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); askProject(false); } });
  proj.append(pkLabel, pkIn, pkHelp, pkBtn, pkTxt); root.appendChild(proj);
  const dl = el('button', { type: 'button', style: BTN }, 'Download inventory file (JSON)'); dl.addEventListener('click', () => h.onDownloadSnapshot());
  const rp = el('button', { type: 'button', style: BTN }, 'Download before/after report (text)'); rp.addEventListener('click', () => h.onDownloadReport());
  const fl = el('label', { for: 'ft-rt-file' }, 'Compare with an inventory file from another site: '); const fi = el('input', { id: 'ft-rt-file', type: 'file', accept: 'application/json,.json' });
  fi.addEventListener('change', () => { const f = fi.files && fi.files[0]; if (!f) return; void f.text().then((t) => h.onCompareFile(t)); });
  const sp = el('button', { type: 'button', style: BTN }, 'Download support details (text)'); sp.addEventListener('click', () => h.onSupport());
  const rpt = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); rpt.appendChild(el('legend', {}, 'Access and configuration review report'));
  const rkLabel = el('label', { for: 'ft-rt-rkeys' }, 'Project keys to include (optional, up to 10, separated by commas or spaces): '); const rkIn = el('input', { id: 'ft-rt-rkeys', type: 'text', maxlength: '120', autocomplete: 'off' });
  const askReport = (asJson: boolean) => { const ks = rkIn.value.split(/[\s,]+/).filter(Boolean); if (ks.length > 10 || ks.some((k) => !/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(k))) { status.textContent = 'Project keys must be 2 to 10 characters, start with a letter, and there can be at most 10.'; rkIn.setAttribute('aria-invalid', 'true'); rkIn.focus(); return; } rkIn.removeAttribute('aria-invalid'); h.onReport(asJson, ks); };
  const rTxt = el('button', { type: 'button', style: BTN }, 'Download review report (text)'); rTxt.addEventListener('click', () => askReport(false));
  const rJson = el('button', { type: 'button', style: BTN }, 'Download review report (JSON)'); rJson.addEventListener('click', () => askReport(true));
  rpt.append(rkLabel, rkIn, rTxt, rJson); root.appendChild(rpt);
  const srch = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); srch.appendChild(el('legend', {}, 'Search and document the saved inventory'));
  const sLabel = el('label', { for: 'ft-rt-search' }, 'Search names or ids (2 to 100 characters): '); const sIn = el('input', { id: 'ft-rt-search', type: 'text', maxlength: '100', autocomplete: 'off' });
  const askSearch = () => { const q = sIn.value.trim(); if (q.length < 2 || q.length > 100) { status.textContent = 'Enter 2 to 100 characters to search.'; sIn.setAttribute('aria-invalid', 'true'); sIn.focus(); return; } sIn.removeAttribute('aria-invalid'); h.onSearch(q); };
  const sBtn = el('button', { type: 'button', style: BTN }, 'Search'); sBtn.addEventListener('click', () => askSearch());
  sIn.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); askSearch(); } });
  const dTxt = el('button', { type: 'button', style: BTN }, 'Download configuration documentation (text)'); dTxt.addEventListener('click', () => h.onDocumentation(false));
  const dJson = el('button', { type: 'button', style: BTN }, 'Download configuration documentation (JSON)'); dJson.addEventListener('click', () => h.onDocumentation(true));
  srch.append(sLabel, sIn, sBtn, dTxt, dJson); root.appendChild(srch);
  if (h.onExtended && h.onAttribution) {   // R77: shown on every build; the keys answer DISABLED / NOT_PERMITTED truthfully while the flags or scopes are absent
    const ext = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); ext.appendChild(el('legend', {}, 'Extended configuration datasets and change attribution'));
    const mk = (label: string, f: () => void) => { const b = el('button', { type: 'button', style: BTN }, label); b.addEventListener('click', f); return b; };
    ext.append(mk('Show extended dataset coverage', () => h.onExtended!(false)), mk('Read extended datasets now', () => h.onExtended!(true)), mk('Show who changed configuration', () => h.onAttribution!(false)), mk('Read Jira audit records now', () => h.onAttribution!(true)));
    root.appendChild(ext);
  }
  root.append(dl, rp, sp, el('br'), fl, fi, status);
  return { root, status };
}
