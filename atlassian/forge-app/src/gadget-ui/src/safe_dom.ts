/**
 * Safe DOM sink for the gadget UI.
 *
 * - HTML for display is built ONLY with the `html` tagged template. The static parts of the template (text written in the source) and the interpolated VALUES are kept apart: a value is never
 *   put into the string that is parsed. The parser sees the static markup with a numbered marker where each value goes; after parsing, every marker in a text node or an attribute value is
 *   replaced with the value itself as text (createTextNode / attribute value). So a value cannot become a tag, an attribute, an event handler or a comment, whatever characters it holds.
 * - Only a `SafeHtml` (made by `html`, recorded in a private registry) can reach the sink. The type makes a plain string a compile error WHERE THE FILE IS TYPE-CHECKED (the main page is
 *   not yet: listed as open work), and the sink checks at run time as well: a plain string, a look-alike object, `Object.create(SafeHtml.prototype)`, a call of `html` with an ordinary array,
 *   or a forged instance are all refused. A source check (tests/support/html_sinks.ts) also fails the build when code calls `html(...)` as a function or casts to SafeHtml.
 * - The sink does not assign innerHTML at all: the markup is parsed in an INERT document (DOMParser: no script runs, no resource loads, no handler fires) and rebuilt with createElement /
 *   createTextNode from an allow-list of tags and attributes (second layer: even markup written by us cannot carry a handler, an address or a style outside the short property list).
 * - Values that are only text should still be set with textContent (setTextContent) wherever the surrounding markup is fixed.
 */
export const ALLOWED_TAGS: ReadonlySet<string> = new Set(['DIV', 'SPAN', 'P', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'BR', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SMALL', 'DETAILS', 'SUMMARY', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'LABEL', 'SUB', 'SUP']);
export const ALLOWED_ATTRS: ReadonlySet<string> = new Set(['class', 'style', 'colspan', 'rowspan', 'title', 'role', 'aria-label', 'aria-live', 'open']);
const DROP_WITH_CONTENT: ReadonlySet<string> = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED', 'APPLET', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'AUDIO', 'VIDEO', 'IMG', 'A']);
/** The only style properties markup may carry (no position, no url(), no layout that can cover the page). */
export const ALLOWED_STYLE_PROPS: ReadonlySet<string> = new Set(['color', 'background-color', 'font-weight', 'font-size', 'font-style', 'text-align', 'opacity', 'margin', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right', 'padding', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'white-space', 'word-break', 'text-decoration', 'background', 'border-radius', 'font-family', 'max-height', 'overflow-y']);

export function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

type Segment = { s: string } | { v: string };   // static markup written in the source | a value (already turned into a string, never parsed)
const MINTED = new WeakSet<object>();             // every SafeHtml ever made by `html` (or EMPTY_HTML); nothing else is accepted by the sink
/** Markup that was built with `html`: static parts written in the source, and values kept apart as text. Cannot be constructed from a string. */
export class SafeHtml {
  /** @internal */ readonly segments: ReadonlyArray<Segment>;
  /** @internal */ constructor(segments: Segment[], key: symbol) {
    if (key !== KEY) throw new Error('SafeHtml can only be made with the html tagged template');
    this.segments = Object.freeze(segments.map((x) => Object.freeze({ ...x }))); MINTED.add(this); Object.freeze(this);
  }
  /** The value-free view: static text with escaped values (for logging only; the sink never uses it). */
  toString(): string { return this.segments.map((x) => ('s' in x ? x.s : esc(x.v))).join(''); }
}
const KEY = Symbol('safe-html');
export const EMPTY_HTML: SafeHtml = new SafeHtml([], KEY);
export const isSafeHtml = (x: unknown): x is SafeHtml => typeof x === 'object' && x !== null && MINTED.has(x);
/** A genuine template strings array: the engine freezes it and its `raw`. An ordinary array (html(['<img onerror=x>'])) is refused, and so is a plain array with a raw property that is not frozen. */
const isTemplateStrings = (p: unknown): p is TemplateStringsArray =>
  Array.isArray(p) && Object.isFrozen(p) && Array.isArray((p as unknown as { raw?: unknown }).raw) && Object.isFrozen((p as unknown as { raw: unknown }).raw) && (p as unknown as { raw: string[] }).raw.length === p.length && p.every((x) => typeof x === 'string');
/** Tagged template: static parts verbatim (kept apart), every interpolation kept apart as text; a SafeHtml (or an array of them) is inserted as is. */
export function html(parts: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  if (!isTemplateStrings(parts)) throw new Error('html must be used as a tagged template: html`...`');
  const seg: Segment[] = [];
  const addValue = (v: unknown): void => {
    if (isSafeHtml(v)) seg.push(...v.segments);
    else if (Array.isArray(v)) for (const x of v) addValue(x);
    else seg.push({ v: String(v ?? '') });
  };
  for (let i = 0; i < parts.length; i++) { if (parts[i]) seg.push({ s: parts[i] }); if (i < values.length) addValue(values[i]); }
  return new SafeHtml(seg, KEY);
}
/** A value used inside a class attribute: letters, digits, '-', '_' and spaces only; anything else becomes ''. */
export const safeClass = (v: unknown): string => { const s = String(v ?? ''); return /^[A-Za-z0-9_ -]{0,80}$/.test(s) ? s : ''; };

/** Plain `property: value;` declarations from the short property list only; no url(), expression(), @import, escapes, comments, brackets, quotes, or javascript: schemes. */
export function safeStyle(v: string): string | null {
  if (/[\\<>"'`]|\/\*|url\s*\(|expression\s*\(|@import|javascript:|behaviou?r\s*:|-moz-binding/i.test(v)) return null;
  const decls = v.split(';').map((d) => d.trim()).filter(Boolean);
  if (decls.length === 0) return null;
  for (const d of decls) {
    const m = /^([a-z-]+)\s*:\s*([#a-z0-9 .,%()-]+)$/i.exec(d);
    if (!m || !ALLOWED_STYLE_PROPS.has(m[1].toLowerCase())) return null;
    if (/\bvar\s*\(/i.test(m[2]) && !/^var\(--ft-[a-z0-9-]+\)$/i.test(m[2].trim())) return null;
  }
  return decls.join('; ');
}

const MAX_DEPTH = 64;
function convert(node: Node, doc: Document, fill: (t: string) => string, depth = 0): Node[] {
  if (node.nodeType === 3) return [doc.createTextNode(fill(node.nodeValue ?? ''))];
  if (node.nodeType !== 1) return [];
  if (depth > MAX_DEPTH) return [doc.createTextNode(fill(node.textContent ?? ''))];   // bounded recursion: very deep markup is flattened to its text
  const src = node as Element; const tag = src.tagName.toUpperCase();
  if (DROP_WITH_CONTENT.has(tag)) return [];
  const kids: Node[] = []; src.childNodes.forEach((c) => { kids.push(...convert(c, doc, fill, depth + 1)); });
  if (!ALLOWED_TAGS.has(tag)) return kids;
  const el = doc.createElement(tag.toLowerCase());
  for (const a of Array.from(src.attributes)) {
    const name = a.name.toLowerCase(); if (!ALLOWED_ATTRS.has(name)) continue;
    if (name === 'style') { const s = safeStyle(fill(a.value)); if (s) el.setAttribute('style', s); continue; }
    el.setAttribute(name, fill(a.value));
  }
  for (const k of kids) el.appendChild(k);
  return [el];
}

const MARK = /\uE000(\d+)\uE001/g;   // private-use characters: a value that contains one is replaced (below) so a value can never look like a marker
/** Replace the children of `target` with the rebuilt content of `markup`. Values are put in after parsing, as text. */
export function setSafeHtml(target: Element, markup: SafeHtml): void {
  if (!isSafeHtml(markup)) throw new Error('setSafeHtml needs SafeHtml (build it with the html tagged template)');
  const doc = target.ownerDocument; const vals: string[] = []; let template = '';
  for (const x of markup.segments) { if ('s' in x) template += x.s.replace(/[\uE000\uE001]/g, ''); else { template += '\uE000' + vals.length + '\uE001'; vals.push(x.v); } }
  const fill = (text: string): string => text.replace(MARK, (_m, i: string) => vals[Number(i)] ?? '');
  const parsed = new DOMParser().parseFromString('<!doctype html><html><body>' + template + '</body></html>', 'text/html');
  const out: Node[] = []; parsed.body.childNodes.forEach((n) => { out.push(...convert(n, doc, fill)); });
  while (target.firstChild) target.removeChild(target.firstChild);
  for (const n of out) target.appendChild(n);
}
/** Clear an element (no markup involved). */
export function clearElement(target: Element): void { while (target.firstChild) target.removeChild(target.firstChild); }

/** `<strong>label</strong> <code>value</code>` built with createElement/textContent (the value is text, never markup). tag null = plain text after the label. */
export function setLabelled(el: Element, label: string, value: string, tag: 'code' | 'span' | null = 'code'): void {
  const doc = el.ownerDocument; clearElement(el);
  const s = doc.createElement('strong'); s.textContent = label; el.appendChild(s); el.appendChild(doc.createTextNode(' '));
  if (tag) { const c = doc.createElement(tag); c.textContent = value; el.appendChild(c); } else el.appendChild(doc.createTextNode(value));
}
