/**
 * SYNTHETIC-FIXTURE-DRIVEN. NOT WIRED. NOT A DELIVERED PRODUCT FEATURE.
 * DOM helpers for the enterprise governance view components (src/gadget-ui/src/enterprise). Text is always set with textContent: no markup is ever built from data.
 * These components are not imported by main.ts and are not part of the shipped bundle.
 */
export interface Attrs { [name: string]: string | number | boolean | undefined }

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, children: Array<Node | string | null | undefined> = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined) continue;
    e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
}

/** Layout only. Status is never carried by colour: every status has a text label and a symbol. */
export const STYLE = {
  section: 'margin:12px 0 18px 0;',
  grid: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;',
  tile: 'border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;',
  tileAttention: 'border:2px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;border-left-width:6px;',
  muted: 'font-size:12px;color:var(--ft-text-muted);',
  table: 'border-collapse:collapse;font-size:12px;width:100%;',
  cell: 'text-align:left;padding:4px 6px;border-bottom:1px solid var(--ft-border-strong);vertical-align:top;',
  button: 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;',
} as const;
