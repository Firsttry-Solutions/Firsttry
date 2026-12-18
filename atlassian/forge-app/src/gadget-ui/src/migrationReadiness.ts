/**
 * Migration readiness panel of the administrator gadget (R77 B12/B13/B16). LIMITED FEATURE, not a migration tool: it compares two inventory export files by NAME and shows a dry-run plan and a candidate id table.
 * Render and wiring only: every title, state word and sentence in the result is the server's (`display`); nothing is decided here. Text is always set as text; files are read in the browser and sent only to the
 * three read-only keys. Nothing is requested until the administrator chooses two files and presses a button. No timers.
 * States of the output area (data-ft-state): IDLE, LOADING, DISABLED (server switch OFF), REFUSED (file or request refused, in the server's words), ERROR (with retry), NOT_ASSESSABLE, ATTENTION, NO_GAPS, PLAN, REMAP.
 * Vocabulary follows the R77 CX state words (Observed, Check, Unknown, Not available, Partial, Not permitted), restated here so this slice does not depend on that unmerged branch.
 */
import { renderReview } from './components/ReviewPanel';

export type MrInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export interface MrDeps { readonly doc?: Document; readonly readFile?: (f: File) => Promise<string>; readonly download?: (name: string, text: string, type: string) => void }
/** Same figure as the resolver (MAX_DOCUMENT_BYTES, both files together). The Forge invocation payload limit is UNVERIFIED: the figure is deliberately the single-file cap the existing compare key already sends. */
export const MR_MAX_BYTES = 4 * 1024 * 1024;
export const NOT_COVERED = 'Not covered: this compares names in two exported inventory files. It does not read or move workflows, screens, field contexts and options, permission scheme grants, project keys, users, group members, issues, attachments, automation or apps (listed as Unknown in the result), it executes nothing, it is not the Jira Cloud Migration Assistant, and it cannot see failures inside Atlassian\'s migration.';
export const LIMIT_NOTE = `Each file is read here and sent to FirstTry. Both files together may not exceed ${MR_MAX_BYTES / (1024 * 1024)} MiB. This limit is conservative: the hosted Forge request limit has not been verified.`;
export const NO_GAPS_WORDS = 'No gaps were found in the datasets that could be compared. This is not a statement that a migration is ready or will succeed: every dataset listed as Unknown was not compared.';
const HEAD: Readonly<Record<string, string>> = { NOT_ASSESSABLE: 'Not assessable: none of the datasets could be compared.', ATTENTION_NEEDED: 'Check: gaps, conflicts or datasets that could not be compared were found. Open the details below.', NO_GAPS_IN_COMPARED_DATASETS: NO_GAPS_WORDS };
const LEGEND: ReadonlyArray<[string, string]> = [['✓ Observed', 'Read from the files at the time shown. It does not mean the whole site was read.'], ['! Check', 'Worth a look by a person; an indication, not a confirmed finding.'], ['? Unknown', 'Not established. Unknown is not a pass and not a fail.'], ['– Not available', 'Nothing was read for this item, so nothing can be said about it.']];
const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 8px 4px 0;';
const defaultRead = (f: File): Promise<string> => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('READ_FAILED')); r.readAsText(f); });
const say = (r: any, fb: string): string => String((r && ((r.message && r.message !== r.code ? r.message : null) || (Array.isArray(r.reasons) && r.reasons.length ? `${r.code}: ${r.reasons[0]}` : r.code))) || fb).slice(0, 300);

export function mountMigrationReadiness(host: HTMLElement, invoke: MrInvoke, deps: MrDeps = {}): { root: HTMLElement } {
  const doc = deps.doc ?? document; const readFile = deps.readFile ?? defaultRead;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
  const btn = (text: string, on: () => void): HTMLButtonElement => { const b = el('button', { type: 'button', style: BTN }, text); b.addEventListener('click', on); return b; };
  const root = el('section', { id: 'ft-migration-readiness-mount', 'aria-labelledby': 'ft-mr-title', 'data-ft-migration': '1', style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;' });
  root.appendChild(el('h3', { id: 'ft-mr-title', style: 'margin:0 0 4px 0;font-size:15px;' }, 'Migration readiness (limited, read only)'));
  root.appendChild(el('p', { style: 'margin:0 0 6px 0;font-size:12px;' }, 'Compare two inventory files exported with "Download inventory file" (one from the source site, one from the target site). Nothing in Jira is read or changed here.'));
  root.appendChild(el('p', { 'data-ft-not-covered': '1', style: 'margin:0 0 6px 0;font-size:12px;font-weight:600;' }, NOT_COVERED));
  root.appendChild(el('p', { id: 'ft-mr-limit', style: 'margin:0 0 6px 0;font-size:12px;' }, LIMIT_NOTE));
  const fs = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); fs.appendChild(el('legend', {}, 'Two inventory files'));
  const mk = (id: string, label: string): HTMLInputElement => { fs.appendChild(el('label', { for: id, style: 'margin-right:4px;' }, label)); const i = el('input', { id, type: 'file', accept: '.json,application/json', 'aria-describedby': 'ft-mr-limit', style: 'margin-right:12px;' }); fs.appendChild(i); return i; };
  const src = mk('ft-mr-source', 'Source site file: '); const tgt = mk('ft-mr-target', 'Target site file: ');
  root.appendChild(fs);
  const status = el('p', { role: 'status', 'aria-live': 'polite', style: 'margin:4px 0;font-size:12px;', 'data-ft-mr-status': '1' });
  const out = el('div', { 'data-ft-state': 'IDLE' }); const dl = el('div');
  let texts: { source: unknown; target: unknown } | null = null; let last: { key: string; args: Record<string, unknown> } | null = null;

  const setState = (state: string, text: string, retry?: () => void): void => {
    const p = el('p', { role: state === 'LOADING' ? 'status' : 'alert', 'data-ft-state': state, style: 'font-size:12px;margin:4px 0;' }, text);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p); dl.replaceChildren();
    if (retry && state === 'ERROR') out.appendChild(btn('Try again', () => { setState('LOADING', 'Comparing the two files...'); retry(); }));
  };
  const load = async (): Promise<{ source: unknown; target: unknown } | string> => {
    const a = src.files?.[0], b = tgt.files?.[0];
    if (!a || !b) return 'Choose both files first.';
    if (a.size + b.size > MR_MAX_BYTES) return `The two files together are ${((a.size + b.size) / (1024 * 1024)).toFixed(1)} MiB; the limit is ${MR_MAX_BYTES / (1024 * 1024)} MiB. Nothing was sent.`;
    try { const [x, y] = await Promise.all([readFile(a), readFile(b)]); return { source: JSON.parse(x), target: JSON.parse(y) }; } catch { return 'A file could not be read as an inventory file (it must be the JSON downloaded from FirstTry). Nothing was sent.'; }
  };
  const run = async (key: string, extra: Record<string, unknown> = {}): Promise<void> => {
    status.textContent = ''; setState('LOADING', 'Reading the files...');
    if (!texts || key === 'RELOAD') { const l = await load(); if (typeof l === 'string') { texts = null; setState('REFUSED', l); status.textContent = l; return; } texts = l; }
    const args = { source: texts.source, target: texts.target, ...extra }; last = { key, args };
    const again = (): void => { void send(key, args); };
    await send(key, args, again);
  };
  const send = async (key: string, args: Record<string, unknown>, again?: () => void): Promise<void> => {
    setState('LOADING', 'Comparing the two files...');
    let r: any; try { r = await invoke(key, args); } catch { setState('ERROR', 'Error: the request could not be completed.', () => { void send(key, args); }); return; }
    if (r && r.ok === false) { const transient = r.retryable === true || r.status === 'ERROR'; if (transient) setState('ERROR', `Error: ${say(r, 'The request could not be completed.')}`, () => { void send(key, args); }); else setState('REFUSED', `Not available: ${say(r, 'The request was refused.')}`); return; }
    const d = r && r.ok ? r.data : null;
    if (d && d.status === 'DISABLED') { setState('DISABLED', 'Not available: migration readiness is switched off for this installation (default). An administrator of the app can switch it on in the app settings. Nothing was compared.'); return; }
    const node = d ? renderReview(d.display) : null;
    if (!d || !node) { setState('ERROR', 'Error: the answer could not be read.', () => { void send(key, args); }); return; }
    const state = key === 'ft_getMigrationPlan_v1' ? 'PLAN' : key === 'ft_getMigrationIdRemap_v1' ? 'REMAP' : d.status === 'NO_GAPS_IN_COMPARED_DATASETS' ? 'NO_GAPS' : d.status === 'ATTENTION_NEEDED' ? 'ATTENTION' : 'NOT_ASSESSABLE';
    out.setAttribute('data-ft-state', state); out.replaceChildren();
    const headline = key === 'ft_getMigrationReadiness_v1' ? HEAD[d.status] : key === 'ft_getMigrationPlan_v1' ? 'Dry-run plan: nothing was changed and FirstTry has no way to change anything. A plan is not an instruction.' : 'Candidate id table: names matched one-to-one. It is not an equivalence; review before using any target id.';
    if (headline) out.appendChild(el('p', { role: 'status', 'data-ft-headline': '1', style: 'font-size:13px;font-weight:600;margin:4px 0;' }, headline));
    out.appendChild(node);
    const eqNode = key === 'ft_getMigrationPlan_v1' && d.equivalenceDisplay ? renderReview(d.equivalenceDisplay) : null;   // WS2 XP16: per-section equivalence plan (candidates only), server text
    if (eqNode) out.appendChild(eqNode);
    const lg = el('details', { 'data-ft-legend': '1', style: 'margin:4px 0 8px 0;font-size:12px;' }); lg.appendChild(el('summary', { style: 'cursor:pointer;min-height:24px;' }, 'What these states mean'));
    const dlist = el('dl'); for (const [t, m] of LEGEND) { dlist.appendChild(el('dt', { style: 'font-weight:600;' }, t)); dlist.appendChild(el('dd', { style: 'margin:0 0 4px 16px;' }, m)); } lg.appendChild(dlist); out.appendChild(lg);
    dl.replaceChildren(btn('Download this result (JSON)', () => (deps.download ?? browserDownload)(`firsttry-${key.replace(/^ft_get|_v1$/g, '').toLowerCase()}.json`, JSON.stringify(d, null, 2), 'application/json')));
    status.textContent = 'Shown below. A comparison of names, not a migration, a certification or a backup.'; void again;
  };
  const browserDownload = (name: string, text: string, type: string): void => { const u = URL.createObjectURL(new Blob([text], { type })); const a = doc.createElement('a'); a.href = u; a.download = name; a.click(); URL.revokeObjectURL(u); };
  src.addEventListener('change', () => { texts = null; }); tgt.addEventListener('change', () => { texts = null; });

  const bar = el('div'); bar.appendChild(btn('Readiness report', () => { void run('ft_getMigrationReadiness_v1'); })); bar.appendChild(btn('Dry-run plan', () => { void run('ft_getMigrationPlan_v1'); }));
  root.appendChild(bar);
  const rm = el('fieldset', { style: 'margin:6px 0;border:1px solid var(--ft-border-strong);border-radius:4px;padding:6px 10px;' }); rm.appendChild(el('legend', {}, 'Candidate id remap'));
  rm.appendChild(el('label', { for: 'ft-mr-ds' }, 'Dataset: ')); const ds = el('select', { id: 'ft-mr-ds' });
  for (const [v, t] of [['fields', 'Fields'], ['trashedFields', 'Trashed fields'], ['groupCatalogue', 'Groups'], ['issueTypes', 'Issue types'], ['schemes', 'Permission schemes'], ['workflows', 'Workflows (if present)'], ['workflowSchemes', 'Workflow schemes (if present)'], ['issueTypeSchemes', 'Issue type schemes (if present)'], ['screens', 'Screens (if present)'], ['screenSchemes', 'Screen schemes (if present)'], ['notificationSchemes', 'Notification schemes (if present)'], ['fieldContexts', 'Field contexts (if present)']]) ds.appendChild(el('option', { value: v }, t));
  rm.appendChild(ds); rm.appendChild(el('label', { for: 'ft-mr-ids', style: 'margin:0 4px 0 12px;' }, 'Source ids to look up (optional, comma separated, up to 100): ')); const ids = el('input', { id: 'ft-mr-ids', type: 'text', maxlength: '4000', style: 'width:20em;' }); rm.appendChild(ids);
  rm.appendChild(btn('Show id remap', () => {
    const list = ids.value.split(',').map((x) => x.trim()).filter(Boolean);
    if (list.length > 100 || list.some((x) => x.length > 256)) { ids.setAttribute('aria-invalid', 'true'); status.textContent = 'Enter at most 100 ids of up to 256 characters.'; ids.focus(); return; }
    ids.removeAttribute('aria-invalid'); void run('ft_getMigrationIdRemap_v1', list.length ? { lookup: { dataset: ds.value, ids: list } } : {});
  }));
  root.appendChild(rm); root.appendChild(status); root.appendChild(out); root.appendChild(dl);
  void last; host.appendChild(root); return { root };
}
