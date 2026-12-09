/**
 * Review panel (R68 objective 4000, slices 2-5): renders ONE server-built review display (effective access, hygiene, field inventory). RENDER ONLY: every title, state word, label and
 * sentence arrives from the server (domain/enterprise/inventory/display); nothing is computed, filtered or claimed here. Text is set as text. Accessibility: labelled region, a heading
 * per section, a list per section, each row led by a state word plus a symbol (never colour alone), UNKNOWN and NOT_AVAILABLE shown as plainly as OBSERVED.
 */
export interface ReviewRowView { readonly state: string; readonly label: string; readonly detail: string }
export interface ReviewDisplayView { readonly id: string; readonly title: string; readonly statement: string; readonly sections: ReadonlyArray<{ readonly heading: string; readonly rows: readonly ReviewRowView[] }> }

import { STATE_WORDS as STATE, renderStateLegend } from './stateExplain';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const isRow = (r: unknown): r is ReviewRowView => !!r && typeof r === 'object' && typeof (r as ReviewRowView).label === 'string' && typeof (r as ReviewRowView).detail === 'string' && Object.prototype.hasOwnProperty.call(STATE, (r as ReviewRowView).state);
const isView = (v: unknown): v is ReviewDisplayView => !!v && typeof v === 'object' && typeof (v as ReviewDisplayView).id === 'string' && /^[a-z]{1,20}$/.test((v as ReviewDisplayView).id) && typeof (v as ReviewDisplayView).title === 'string'
  && typeof (v as ReviewDisplayView).statement === 'string' && Array.isArray((v as ReviewDisplayView).sections) && (v as ReviewDisplayView).sections.length > 0
  && (v as ReviewDisplayView).sections.every((s) => !!s && typeof s.heading === 'string' && Array.isArray(s.rows) && s.rows.every(isRow));

/** Returns null for a malformed display: nothing is rendered rather than something invented. */
export function renderReview(v: unknown): HTMLElement | null {
  if (!isView(v)) return null;
  const tid = `ft-rv-${v.id}-title`;
  const root = el('section', { 'aria-labelledby': tid, 'data-ft-review': v.id, style: 'margin:12px 0;border:2px solid #8993a4;border-left-width:6px;border-radius:6px;padding:12px 14px;', tabindex: '-1' });
  root.appendChild(el('h3', { id: tid, style: 'margin:0 0 6px 0;font-size:15px;' }, v.title));
  if (v.statement) root.appendChild(el('p', { style: 'margin:0 0 8px 0;font-size:12px;color:#42526e;' }, v.statement));
  const legend = renderStateLegend(v.sections.flatMap((s) => s.rows.map((r) => r.state)));
  if (legend) root.appendChild(legend);
  v.sections.forEach((s, i) => {
    const hid = `${tid}-s${i}`;
    root.appendChild(el('h4', { id: hid, style: 'margin:8px 0 4px 0;font-size:13px;' }, s.heading));
    if (s.rows.length === 0) { root.appendChild(el('p', { style: 'margin:0;font-size:12px;' }, 'None observed. This is not a statement that none exist: see the notes above for what was not read.')); return; }
    const ul = el('ul', { 'aria-labelledby': hid, style: 'margin:0 0 4px 18px;padding:0;' });
    for (const r of s.rows) {
      const li = el('li', { 'data-ft-state': r.state, style: 'margin:0 0 4px 0;' }); const st = STATE[r.state];
      li.appendChild(el('strong', {}, `${st.symbol} ${st.text}: ${r.label}`)); li.appendChild(el('div', { style: 'font-size:12px;' }, r.detail)); ul.appendChild(li);
    }
    root.appendChild(ul);
  });
  return root;
}
