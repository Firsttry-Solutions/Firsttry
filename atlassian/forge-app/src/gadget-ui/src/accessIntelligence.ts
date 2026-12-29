/**
 * Access intelligence panel of the administrator gadget (R77 AI-1..AI-5). Render and wiring only: every call goes through the injected invoke (the gadget's safeInvoke), every title, state word, path and
 * disclosure is the server's (`display`), nothing is computed or claimed here, and text is always set as text. Input is checked only to save a round trip; the server validates again.
 * States of the output area (data-ft-state): IDLE, LOADING, READY, NOT_AVAILABLE (server says there is no stored evidence), UNAUTHORISED_OR_REFUSED (server refusal in its own words), ERROR (with a retry).
 * No timers and nothing is requested until the administrator asks.
 */
import { renderReview } from './components/ReviewPanel';

export type AiInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export interface AiDeps { readonly doc?: Document; readonly download?: (name: string, text: string, type: string) => void }
type State = 'IDLE' | 'LOADING' | 'READY' | 'NOT_AVAILABLE' | 'UNAUTHORISED_OR_REFUSED' | 'ERROR';
const LEAD: Readonly<Record<State, string>> = { IDLE: '', LOADING: 'Loading: ', READY: '', NOT_AVAILABLE: 'Not available: ', UNAUTHORISED_OR_REFUSED: 'Not available to you: ', ERROR: 'Error: ' };
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{1,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 8px 4px 0;';
const say = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : (r.reasons && r.reasons[0]) || r.code))) || fallback).slice(0, 400);

export function mountAccessIntelligence(host: HTMLElement, invoke: AiInvoke, deps: AiDeps = {}): { root: HTMLElement } {
  const doc = deps.doc ?? document;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
  const field = (legend: string): HTMLFieldSetElement => { const f = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); f.appendChild(el('legend', {}, legend)); return f; };
  const labelled = (id: string, label: string, attrs: Record<string, string> = {}): [HTMLLabelElement, HTMLInputElement] => [el('label', { for: id, style: 'margin-right:4px;' }, label), el('input', { id, type: 'text', autocomplete: 'off', ...attrs })];
  const btn = (text: string, on: () => void): HTMLButtonElement => { const b = el('button', { type: 'button', style: BTN }, text); b.addEventListener('click', on); return b; };

  const root = el('section', { id: 'ft-access-intel-mount', 'aria-labelledby': 'ft-ai-title', 'data-ft-access-intel': '1', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;' });
  root.appendChild(el('h3', { id: 'ft-ai-title', style: 'margin:0 0 4px 0;font-size:15px;' }, 'Access intelligence'));
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;color:var(--ft-text-muted);' }, 'Read from the collections FirstTry has already stored. Nothing is collected or changed here. Group membership, issue-level security and app permissions are not read, and who changed a setting is unknown.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:4px 0;font-size:12px;', 'data-ft-ai-status': '1' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite' });
  const more = el('div');

  let last: { view: 'ACCESS' | 'ASOF' | 'COMPARE' | 'UTILISATION'; args: Record<string, unknown> } | null = null;
  const setState = (state: State, text: string, retry?: () => void): void => {
    const p = el('p', { role: state === 'LOADING' ? 'status' : 'alert', 'data-ft-state': state, style: 'font-size:12px;margin:4px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p); more.replaceChildren();
    if (retry && state === 'ERROR') { const b = btn('Try again', () => { setState('LOADING', 'Loading...'); retry(); }); out.appendChild(b); }
  };
  /** Runs one view: a malformed or missing answer is an ERROR with retry, never an empty list. */
  const run = async (view: NonNullable<typeof last>['view'], key: string, args: Record<string, unknown>, paging?: (data: any) => void): Promise<void> => {
    const again = () => { void run(view, key, args, paging); };
    setState('LOADING', 'Reading the stored collections...');
    let r: any;
    try { r = await invoke(key, args); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
    if (r && r.ok === false) { const transient = r.retryable === true || r.status === 'ERROR'; if (transient) setState('ERROR', say(r, 'The request could not be completed.'), again); else setState('UNAUTHORISED_OR_REFUSED', say(r, 'The request was refused.')); return; }
    const node = r && r.ok && r.data ? renderReview(r.data.display) : null;
    if (!node) { setState('ERROR', 'The answer could not be read.', again); return; }
    const na = r.data.status === 'NOT_AVAILABLE' || r.data.status === 'CURSOR_REFUSED' || (view === 'COMPARE' && r.data.status !== 'COMPARED') || (view === 'UTILISATION' && Array.isArray(r.data.series) && r.data.series.length === 0);
    out.setAttribute('data-ft-state', na ? 'NOT_AVAILABLE' : 'READY'); out.replaceChildren(node); more.replaceChildren();
    if (!na) last = { view, args: view === 'ACCESS' || view === 'COMPARE' ? stripPaging(args) : args };
    if (paging) paging(r.data);
    status.textContent = na ? 'Nothing to show from the stored collections for this request. See the reasons below.' : 'Shown below. It is a read of stored collections, not a certification.';
  };
  const stripPaging = (a: Record<string, unknown>): Record<string, unknown> => { const { cursor, offset, ...rest } = a; void cursor; void offset; return rest; };

  // ---- AI-1 effective access ----
  const acc = field('Effective access (who can reach a project, through which grant)');
  const lensL = el('label', { for: 'ft-ai-lens' }, 'View by: '); const lens = el('select', { id: 'ft-ai-lens' });
  for (const [v, t] of [['PROJECT', 'Project'], ['GROUP', 'Group'], ['GROUPS', 'Groups I name (a person\'s groups)']]) lens.appendChild(el('option', { value: v }, t));
  const [nameL, name] = labelled('ft-ai-name', 'Project key, group name, or group names separated by commas: ', { maxlength: '1000', 'aria-describedby': 'ft-ai-name-help' });
  const nameHelp = el('span', { id: 'ft-ai-name-help', style: 'font-size:12px;margin-left:6px;' }, 'Group names are matched as written; up to 20.');
  const askAccess = (cursor?: string): void => {
    const v = name.value.trim(); let args: Record<string, unknown>;
    if (lens.value === 'PROJECT') { if (!KEY_RE.test(v)) { bad(name, 'Enter a project key of 2 to 10 characters. It starts with a letter and uses letters, digits or underscore.'); return; } args = { lens: 'PROJECT', key: v }; }
    else if (lens.value === 'GROUP') { if (v.length === 0 || v.length > 255) { bad(name, 'Enter one group name (up to 255 characters).'); return; } args = { lens: 'GROUP', group: v }; }
    else { const names = v.split(',').map((x) => x.trim()).filter(Boolean); if (names.length === 0 || names.length > 20 || names.some((x) => x.length > 255)) { bad(name, 'Enter 1 to 20 group names separated by commas.'); return; } args = { lens: 'GROUPS', groups: names }; }
    ok(name); void run('ACCESS', 'ft_getEffectiveAccess_v1', cursor ? { ...args, cursor } : args, (d) => { if (d && typeof d.nextCursor === 'string') more.replaceChildren(btn('Next page of grant paths', () => askAccess(d.nextCursor))); });
  };
  const bad = (i: HTMLInputElement, t: string): void => { status.textContent = t; i.setAttribute('aria-invalid', 'true'); i.focus(); };
  const ok = (i: HTMLInputElement): void => { i.removeAttribute('aria-invalid'); };
  name.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); askAccess(); } });
  acc.append(lensL, lens, doc.createTextNode(' '), nameL, name, nameHelp, btn('Show access', () => askAccess()));

  // ---- AI-2 point in time ----
  const pit = field('Access on a date (from the collections that were stored)');
  const [pkL, pk] = labelled('ft-ai-pitkey', 'Project key: ', { maxlength: '10' });
  const dateL = el('label', { for: 'ft-ai-date', style: 'margin-left:8px;' }, 'Date (UTC): '); const date = el('input', { id: 'ft-ai-date', type: 'date' });
  pit.append(pkL, pk, dateL, date, btn('Show access on this date', () => {
    if (!KEY_RE.test(pk.value.trim())) { bad(pk, 'Enter a project key of 2 to 10 characters. It starts with a letter.'); return; } ok(pk);
    if (!DATE_RE.test(date.value)) { bad(date, 'Choose a date.'); return; } ok(date);
    void run('ASOF', 'ft_getAccessAsOf_v1', { key: pk.value.trim(), date: date.value });
  }));

  // ---- AI-3/AI-4 before and after ----
  const cmp = field('Access configuration before and after (who made a change is unknown)');
  const fromL = el('label', { for: 'ft-ai-from' }, 'From collection: '); const from = el('select', { id: 'ft-ai-from' });
  const toL = el('label', { for: 'ft-ai-to', style: 'margin-left:8px;' }, 'To collection: '); const to = el('select', { id: 'ft-ai-to' });
  const fillRuns = (runs: unknown): void => {
    if (!Array.isArray(runs)) return; const ok2 = runs.filter((r) => r && typeof r.runId === 'string' && typeof r.collectedAtUtc === 'string').slice(0, 20);
    const keep = { from: from.value, to: to.value };   // a refill after any answer must not undo the administrator's choice
    for (const s of [from, to]) { s.replaceChildren(); for (const r of ok2) s.appendChild(el('option', { value: r.runId }, `${r.collectedAtUtc} (${String(r.runId).slice(0, 8)})`)); }
    if (ok2.length > 1) { from.selectedIndex = 1; to.selectedIndex = 0; }
    if (ok2.some((r) => r.runId === keep.from) && ok2.some((r) => r.runId === keep.to)) { from.value = keep.from; to.value = keep.to; }
  };
  const compare = (args: Record<string, unknown>): void => { void run('COMPARE', 'ft_compareAccessConfig_v1', args, (d) => { fillRuns(d && d.runs); if (d && Number.isInteger(d.nextOffset)) more.replaceChildren(btn('Next page of changes', () => compare({ ...args, offset: d.nextOffset }))); }); };
  cmp.append(btn('Compare the two most recent usable collections', () => compare({})), doc.createElement('br'), fromL, from, toL, to, btn('Compare the selected collections', () => {
    if (!from.value || !to.value || from.value === to.value) { status.textContent = 'Compare the two most recent usable collections first, then choose two different collections (an older one in From).'; return; }
    compare({ fromRunId: from.value, toRunId: to.value });
  }));

  // ---- AI-5 utilisation ----
  const util = field('Accounts and licence utilisation (counts only)');
  util.appendChild(btn('Show account utilisation', () => { void run('UTILISATION', 'ft_getUtilisationReview_v1', {}); }));

  // ---- export of the last shown view ----
  const exp = field('Download the view that is shown');
  const download = (text: string, name2: string, type: string): void => { if (deps.download) deps.download(name2, text, type); else { const url = URL.createObjectURL(new Blob([text], { type })); const a = el('a', { href: url, download: name2 }); doc.body.appendChild(a); a.click(); doc.body.removeChild(a); URL.revokeObjectURL(url); } };
  const doExport = (asJson: boolean): void => { void (async () => {
    if (!last) { status.textContent = 'Show a view first, then download it.'; return; }
    let r: any; try { r = await invoke('ft_exportAccessIntelligence_v1', { view: last.view, ...last.args }); } catch { status.textContent = 'The download could not be prepared.'; return; }
    if (!(r && r.ok && r.data && typeof r.data.text === 'string' && r.data.document)) { status.textContent = say(r, 'The download could not be prepared.'); return; }
    if (asJson) download(JSON.stringify(r.data.document), `${String(r.data.filename)}.json`, 'application/json'); else download(String(r.data.text), `${String(r.data.filename)}.txt`, 'text/plain');
    status.textContent = 'Downloaded. The file carries a content hash and lists what was not read. It is not a certification or a backup.';
  })(); };
  exp.append(btn('Download (text)', () => doExport(false)), btn('Download (JSON)', () => doExport(true)));

  root.append(acc, pit, cmp, util, exp, status, out, more);
  host.appendChild(root);
  return { root };
}
