/** Minimal shared FirstTry Evidence components (header, empty state). Class based: no inline style attributes. Text is always set as text. */
import { PRODUCT_NAME } from './palette';
const mk = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

/** Page header: wordmark text (no logo image: no authoritative logo asset exists in this repository), optional context line. */
export function renderBrandHeader(opts: { context?: string; doc?: Document } = {}): HTMLElement {
  const doc = opts.doc ?? document; const h = mk(doc, 'header', 'ft-header'); h.setAttribute('data-ft-brand-header', '1');
  const inner = mk(doc, 'div', 'ft-header__inner');
  const word = mk(doc, 'span', 'ft-wordmark', PRODUCT_NAME); word.setAttribute('data-ft-wordmark', '1');
  inner.appendChild(word);
  if (opts.context) inner.appendChild(mk(doc, 'span', 'ft-header__context', opts.context));
  h.appendChild(inner); return h;
}
/** Empty state: says what is absent and what to do next; never implies that nothing exists. */
export function renderEmptyState(title: string, detail: string, doc: Document = document): HTMLElement {
  const e = mk(doc, 'section', 'ft-empty'); e.setAttribute('data-ft-empty', '1');
  e.append(mk(doc, 'h3', 'ft-empty__title', title), mk(doc, 'p', 'ft-empty__detail', detail)); return e;
}

/**
 * The legacy shared inline style strings (BTN, BTN_PRIMARY, SECTION, TABLE, CELL) become CSS classes when passed through a helper `el`. Anything else stays as it was. A style attribute is a
 * CSP risk on a host that does not allow inline styles (UNVERIFIED hosted), a class never is.
 */
const STYLE_TO_CLASS: Array<[RegExp, string]> = [
  [/^padding:6px 12px;border:1px solid var\(--ft-btn-border\);background:var\(--ft-btn-bg\);color:var\(--ft-btn-text\);/, 'ft-btn ft-btn--primary'],
  [/^padding:6px 12px;border:1px solid var\(--ft-btn-border\);background:var\(--ft-surface\);color:var\(--ft-link\);/, 'ft-btn'],
  [/^margin:12px 0;border:1px solid var\(--ft-border-strong\);border-radius:6px;padding:12px 14px;$/, 'ft-card'],
  [/^border-collapse:collapse;font-size:12px;width:100%;$/, 'ft-table'],
];
export function classForStyle(style: string): string | null { for (const [re, c] of STYLE_TO_CLASS) if (re.test(style)) return c; return null; }
/** Sets an attribute; a known legacy style string is applied as classes instead. */
export function setAttrOrClass(e: Element, k: string, v: string): void {
  if (/^(on|srcdoc$)/i.test(k)) return;   // an event-handler or srcdoc attribute is never set from a name that arrives as an argument
  if (k === 'style') { const c = classForStyle(v); if (c) { e.setAttribute('class', `${e.getAttribute('class') ? e.getAttribute('class') + ' ' : ''}${c}`); return; } }
  e.setAttribute(k, v);
}
