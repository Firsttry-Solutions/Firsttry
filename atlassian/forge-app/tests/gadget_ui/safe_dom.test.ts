// @vitest-environment jsdom
// The gadget UI's display sink: values are text (never markup); only SafeHtml reaches the sink; the rebuild keeps no handler, address, script or layout-covering style.
import { describe, it, expect } from 'vitest';
import { html, esc, safeClass, safeStyle, setSafeHtml, setLabelled, clearElement, SafeHtml, EMPTY_HTML, ALLOWED_STYLE_PROPS, isSafeHtml } from '../../src/gadget-ui/src/safe_dom';
import { buildCssFailurePanel } from '../../src/gadget-ui/src/render_panels';

const HOSTILE = [
  '<img src=x onerror=alert(1)>', '"><script>alert(2)</script>', "' onmouseover='alert(3)", '<a href="javascript:alert(4)">x</a>', '<svg onload=alert(5)>', '</div><div id="injected">',
  '<iframe srcdoc="<script>alert(6)</script>"></iframe>', '&lt;b&gt;', '`${alert(7)}`', '<style>*{position:fixed}</style>', '<div style="position:fixed;top:0;left:0;width:100%;height:100%">covers the page</div>',
];
const mount = () => { document.body.innerHTML = ''; const el = document.createElement('div'); document.body.appendChild(el); return el; };
const dangerous = (root: Element) => ({
  elements: [...root.querySelectorAll('script,img,svg,iframe,style,a,form,input,object,embed,link,meta,base')].map((e) => e.tagName),
  handlers: [...root.querySelectorAll('*')].flatMap((e) => [...e.attributes].filter((a) => /^on/i.test(a.name) || (/javascript:/i.test(a.value) && /^(href|src|action|formaction|xlink:href|data)$/i.test(a.name)) || a.name === 'srcdoc' || a.name === 'href' || a.name === 'src').map((a) => `${e.tagName}.${a.name}`)),
  ids: [...root.querySelectorAll('[id]')].map((e) => e.id),
  fixed: [...root.querySelectorAll('[style]')].filter((e) => /position|top|left|z-index|url\(/i.test(e.getAttribute('style') || '')).length,
});
const CLEAN = { elements: [], handlers: [], ids: [], fixed: 0 };

describe('html tagged template + setSafeHtml', () => {
  for (const v of HOSTILE) it(`value ${JSON.stringify(v).slice(0, 50)} is shown as text: no element, handler, id or style comes from it`, () => {
    const el = mount();
    setSafeHtml(el, html`<div class="a ${safeClass(v)}"><strong>${v}</strong> <span title="${v}">${v}</span></div><ul>${[v, v].map((x) => html`<li>${x}</li>`)}</ul>`);
    expect(dangerous(el)).toEqual(CLEAN);
    expect(el.querySelector('strong')!.textContent).toBe(v);            // literal text
    expect(el.querySelector('span')!.getAttribute('title')).toBe(v);    // an attribute value stays an attribute value
    expect(el.querySelectorAll('li').length).toBe(2);
  });
  it('a plain string cannot reach the sink, and a SafeHtml cannot be forged', () => {
    const el = mount();
    expect(() => setSafeHtml(el, '<b>x</b>' as unknown as SafeHtml)).toThrow(/needs SafeHtml/);
    expect(() => new (SafeHtml as any)('<b>x</b>', Symbol('guess'))).toThrow(/only be made with the html tagged template/);
    expect(el.childNodes.length).toBe(0);
  });
  it('EMPTY_HTML clears; clearElement clears; nested SafeHtml is inserted as markup, nested plain strings as text', () => {
    const el = mount(); setSafeHtml(el, html`<p>${html`<em>kept</em>`} ${'<em>text</em>'}</p>`);
    expect(el.querySelector('em')!.textContent).toBe('kept'); expect(el.querySelectorAll('em').length).toBe(1); expect(el.textContent).toContain('<em>text</em>');
    setSafeHtml(el, EMPTY_HTML); expect(el.childNodes.length).toBe(0); el.appendChild(document.createElement('i')); clearElement(el); expect(el.childNodes.length).toBe(0);
  });
  it('markup written in the source is rebuilt from the allow-list: handlers, addresses, scripts and unknown tags do not survive (second layer)', () => {
    const el = mount();
    setSafeHtml(el, html`<div class="x" onclick="alert(1)" id="i"><a href="javascript:alert(2)">link text</a><img src=x onerror=alert(3)><script>alert(4)</script><b>bold</b></div>`);
    expect(dangerous(el)).toEqual(CLEAN);
    expect(el.textContent).not.toContain('alert'); expect(el.querySelector('b')!.textContent).toBe('bold');
  });
  it('very deep markup is flattened (bounded recursion), not a stack overflow', () => {
    const el = mount(); const deep = html`${'<div>'.repeat(5000)}deep${'</div>'.repeat(5000)}`;
    expect(() => setSafeHtml(el, deep)).not.toThrow(); expect(el.textContent).toContain('deep');
  });
  it('esc and safeClass', () => {
    expect(esc(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;'); expect(esc(null)).toBe(''); expect(safeClass('ok-1 two_3')).toBe('ok-1 two_3'); expect(safeClass('a" onclick="x')).toBe(''); expect(safeClass('x'.repeat(200))).toBe('');
  });
});

describe('style attribute: a short property list, no position / url / escapes', () => {
  it('allowed declarations pass; position, z-index, url(), expression, escapes, comments and var() other than --ft-* do not', () => {
    expect(safeStyle('color: var(--ft-link); font-weight: 600')).toBe('color: var(--ft-link); font-weight: 600');
    expect(safeStyle('margin-top: 5px; font-size: 12px')).toBe('margin-top: 5px; font-size: 12px');
    expect(safeStyle('background: var(--ft-surface-subtle); font-family: monospace; max-height: 60px; overflow-y: auto; border-radius: 3px; padding: 6px 8px')).not.toBeNull();
    for (const bad of ['position: fixed', 'position:absolute;top:0', 'z-index: 99999', 'background-color: url(x)', 'color: expression(alert(1))', 'color: \\72 ed', 'color: red /* x */', 'color: var(--other)', 'width: 100%', 'height: 100vh', 'top: 0', 'display: none', 'color: red; position: fixed']) expect(safeStyle(bad), bad).toBeNull();
    expect([...ALLOWED_STYLE_PROPS].some((p) => /position|z-index|^top|^left|^width|^height|display|transform|^right|^bottom|float/.test(p))).toBe(false);
  });
  it('a hostile style attribute written into markup is dropped by the rebuild', () => {
    const el = mount(); setSafeHtml(el, html`<div style="position:fixed;top:0;left:0;width:100%;height:100%">covers</div><span style="color: red">ok</span>`);
    expect(el.querySelector('div')!.hasAttribute('style')).toBe(false); expect(el.querySelector('span')!.getAttribute('style')).toBe('color: red');
  });
});

describe('createElement / textContent helpers', () => {
  for (const v of HOSTILE) it(`setLabelled puts ${JSON.stringify(v).slice(0, 40)} in as text`, () => {
    const el = mount(); setLabelled(el, 'Error:', v, 'code'); expect(dangerous(el)).toEqual(CLEAN); expect(el.querySelector('code')!.textContent).toBe(v);
    setLabelled(el, 'Impact:', v, null); expect(el.querySelector('code')).toBeNull(); expect(el.textContent).toBe('Impact: ' + v);
  });
  for (const v of HOSTILE) it(`the CSS failure panel shows ${JSON.stringify(v).slice(0, 40)} as text`, () => {
    const el = mount(); el.appendChild(buildCssFailurePanel(document, v)); expect(dangerous(el)).toEqual(CLEAN); expect(el.querySelector('.muted')!.textContent).toBe('Diagnostics: ' + v);
  });
});

describe('values are kept apart from markup (the parser never sees a value)', () => {
  it('DOMParser.parseFromString receives only static markup with markers: no hostile value, in any position, is ever in the parsed string', async () => {
    const orig = DOMParser.prototype.parseFromString; const seen: string[] = [];
    DOMParser.prototype.parseFromString = function (this: DOMParser, s: string, t: DOMParserSupportedType) { seen.push(s); return orig.call(this, s, t); } as typeof orig;
    try {
      for (const v of HOSTILE) {
        const el = mount(); setSafeHtml(el, html`<div class="a ${safeClass(v)}" title="${v}"><b>${v}</b><ul>${[v].map((x) => html`<li>${x}</li>`)}</ul></div>`);
        expect(el.querySelector('b')!.textContent).toBe(v); expect(el.querySelector('div')!.getAttribute('title')).toBe(v);
      }
    } finally { DOMParser.prototype.parseFromString = orig; }
    expect(seen.length).toBe(HOSTILE.length);
    for (const s of seen) for (const v of HOSTILE) expect(s.includes(v), `parsed string contained ${JSON.stringify(v)}`).toBe(false);
  });
  it('a value that looks like a marker, holds private-use characters, or closes the element cannot change the structure', () => {
    const el = mount(); const sneaky = '\uE0000\uE001</b></div><script>x</script>\uE000';
    setSafeHtml(el, html`<div><b>${'first'}</b><i>${sneaky}</i></div>`);
    expect(el.querySelector('b')!.textContent).toBe('first'); expect(el.querySelector('i')!.textContent).toBe(sneaky); expect(el.querySelectorAll('script').length).toBe(0); expect(el.querySelectorAll('div').length).toBe(1);
  });
  it('marker characters written in the static part of a template are not taken for a marker (they cannot pull a value into the wrong place)', () => {
    const el = mount(); setSafeHtml(el, html`<b>\uE0000\uE001</b><i>${'real'}</i>`);
    expect(el.querySelector('b')!.textContent).not.toBe('real'); expect(el.querySelector('i')!.textContent).toBe('real');
  });
  it('a value in a style attribute still goes through the property list (checked after the value is put in)', () => {
    const el = mount(); setSafeHtml(el, html`<span style="color: ${'red'}">ok</span><span style="color: ${'red; position: fixed'}">bad</span>`);
    const [a, b] = Array.from(el.querySelectorAll('span')); expect(a.getAttribute('style')).toBe('color: red'); expect(b.hasAttribute('style')).toBe(false);
  });
  it('the markers do not leak: no marker character remains in the output', () => {
    const el = mount(); setSafeHtml(el, html`<p>${'a'}${'b'}</p><p title="${'t'}">${1}${null}${undefined}</p>`); expect(/[\uE000\uE001]/.test(el.innerHTML)).toBe(false); expect(el.textContent).toBe('ab1');
  });
});

describe('SafeHtml cannot be made another way', () => {
  const el = () => mount();
  it('html called as an ordinary function with an array or a string is refused (it only accepts a real template)', () => {
    expect(() => (html as any)(['<img src=x onerror=alert(1)>'])).toThrow(/tagged template/);
    expect(() => (html as any)('<b>x</b>')).toThrow(/tagged template/);
    expect(() => (html as any)(Object.assign(['<b>x</b>'], { raw: ['<b>x</b>'] }))).toThrow(/tagged template/);      // raw is not frozen
    expect(() => (html as any)(Object.freeze(['<b>x</b>']))).toThrow(/tagged template/);                           // frozen but no raw
    expect(() => (html as any)(undefined)).toThrow(/tagged template/);
  });
  it('Object.create(SafeHtml.prototype), a structural look-alike and a cast string are refused by the sink', () => {
    const forged = Object.create(SafeHtml.prototype); const alike = { segments: [{ s: '<img src=x onerror=alert(1)>' }], toString: () => '<img>' };
    for (const f of [forged, alike, '<b>x</b>', null, undefined, {}, 5]) { const e = el(); expect(() => setSafeHtml(e, f as any)).toThrow(/needs SafeHtml/); expect(e.childNodes.length).toBe(0); }
    expect(isSafeHtml(forged)).toBe(false); expect(isSafeHtml(html`<b>x</b>`)).toBe(true); expect(isSafeHtml(EMPTY_HTML)).toBe(true);
  });
  it('a SafeHtml and EMPTY_HTML are frozen: the segments cannot be changed after they are made', () => {
    const h = html`<b>${'x'}</b>`; expect(Object.isFrozen(h)).toBe(true); expect(Object.isFrozen(h.segments)).toBe(true); expect(Object.isFrozen(EMPTY_HTML)).toBe(true);
    expect(() => { 'use strict'; (h.segments as any).push({ s: '<img src=x onerror=alert(1)>' }); }).toThrow();
    expect(() => { 'use strict'; (h as any).segments = []; }).toThrow();
    const e = el(); setSafeHtml(e, h); expect(e.innerHTML).toBe('<b>x</b>');
  });
  it('the constructor needs the private key (a guess or a missing key throws)', () => {
    expect(() => new (SafeHtml as any)([{ s: '<b>' }], Symbol('guess'))).toThrow(/only be made/); expect(() => new (SafeHtml as any)([{ s: '<b>' }])).toThrow(/only be made/);
  });
});
