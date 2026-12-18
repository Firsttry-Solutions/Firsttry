/**
 * Management briefing reader (R76d): shows the newest stored briefing exactly as the server re-authorised it for the CURRENT viewer, and offers its portable download. RENDER ONLY: sections,
 * statements, evidence references and the "not covered" sentences arrive from ft_getBriefing_v1; a statement the viewer may no longer see is counted by the server (omittedForViewer) and
 * said here. NOT_FOUND / DENIED / INTEGRITY_FAILURE render the server's sentence and nothing of the stored text. Text only, no markup, no timer; a polite live status announces results.
 */
export interface BriefingHandlers { onDownload(briefingId: string): void; onRefresh(): void }
const ID = /^brf-[a-z_]{1,24}-i\d{6}$/;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const str = (v: unknown, n = 600): string => (typeof v === 'string' ? v.slice(0, n) : '');
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const btn = (label: string): HTMLButtonElement => el('button', { type: 'button', style: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;' }, label);

export function renderBriefing(data: unknown, h: BriefingHandlers): { root: HTMLElement; status: HTMLElement } | null {
  const d = data && typeof data === 'object' ? data as Record<string, any> : null;
  if (!d || typeof d.status !== 'string') return null;
  const root = el('section', { 'aria-labelledby': 'ft-brf-title', 'data-ft-briefing': String(d.status).slice(0, 20), style: 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-brf-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Management briefing'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-brf-status': '1', style: 'font-size:12px;margin:4px 0;' });
  const refresh = btn('Reload briefing'); refresh.addEventListener('click', () => { status.textContent = 'Reloading...'; h.onRefresh(); });
  const b = d.briefing && typeof d.briefing === 'object' ? d.briefing as Record<string, any> : null;
  if (d.status !== 'OK' || !b || !ID.test(String(b.briefingId))) { root.append(el('p', { style: 'font-size:13px;margin:4px 0;' }, str(d.text) || 'The briefing could not be shown.'), refresh, status); return { root, status }; }
  root.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Version ${Number(b.version) || 0}, generated ${str(b.generatedAtUtc, 40)}, content hash ${str(b.contentHash, 64).slice(0, 16)}... Shown as your access allows today.`));
  if (Number(b.omittedForViewer) > 0) root.appendChild(el('p', { 'data-ft-brf-omitted': '1', style: 'font-size:12px;font-weight:600;margin:2px 0;' }, `${Number(b.omittedForViewer)} statement(s) of the stored briefing are not shown because your current access does not include them.`));
  for (const s of arr(b.sections)) {
    if (!s || typeof s !== 'object') continue;
    const sec = el('div', { 'data-ft-section': str(s.id, 40), style: 'margin:8px 0;' });
    sec.appendChild(el('h4', { style: 'margin:0 0 2px 0;font-size:13px;' }, str(s.title, 120)));
    if (s.status !== 'OK') sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, str(s.notAvailableText) || 'Not part of this briefing.'));
    const ul = el('ul', { style: 'margin:2px 0 2px 18px;padding:0;font-size:13px;' });
    for (const t of arr(s.statements)) if (t && typeof t === 'object') ul.appendChild(el('li', {}, `${str(t.text)} [evidence: ${arr(t.evidence).slice(0, 3).map((e) => `${str(e && e.recordId, 60)}@${str(e && e.contentHash, 12)}`).join(', ')}]`));
    if (ul.childElementCount) sec.appendChild(ul);
    if (Number(s.notShown) > 0) sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `${Number(s.notShown)} more not shown (capped).`));
    const nc = arr(s.notCovered).map((x) => str(x, 300)).filter(Boolean);
    if (nc.length) sec.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Not covered: ${nc.join(' ')}`));
    root.appendChild(sec);
  }
  const dl = btn('Download briefing (zip)'); dl.addEventListener('click', () => { status.textContent = 'Preparing the download...'; h.onDownload(String(b.briefingId)); });
  root.append(dl, refresh, status);
  return { root, status };
}
